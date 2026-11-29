import { Body, Controller, Get, HttpCode, Post, Req, Res } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { ClsService } from 'nestjs-cls';
import type { Request, Response } from 'express';
import { loginSchema, type EffectivePermissionsDto, type LoginInput, type LoginResultDto, type MeDto } from '@birkassa/contracts';
import { env } from '../config/env';
import type { AppCls } from '../common/context';
import { NoTenant, Public } from '../common/decorators';
import { Errors } from '../common/errors';
import { ZodPipe } from '../common/zod.pipe';
import { AuthService, type IssuedTokens } from './auth.service';

export const REFRESH_COOKIE = 'bk_rt';
const COOKIE_PATH = '/api/v1/auth';

@Controller('auth')
export class AuthController {
  constructor(
    private readonly auth: AuthService,
    private readonly cls: ClsService<AppCls>,
  ) {}

  @Public()
  @Throttle({ default: { limit: env.LOGIN_RATE_LIMIT_PER_MIN, ttl: 60_000 } })
  @Post('login')
  @HttpCode(200)
  async login(
    @Body(new ZodPipe(loginSchema)) body: LoginInput,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<LoginResultDto> {
    return this.respond(res, await this.auth.login(body, this.meta(req)));
  }

  @Public()
  @Post('refresh')
  @HttpCode(200)
  async refresh(@Req() req: Request, @Res({ passthrough: true }) res: Response): Promise<LoginResultDto> {
    this.checkOrigin(req);
    const token = this.cookie(req);
    if (!token) throw Errors.unauthorized('REFRESH_MISSING', 'Sessiya tapılmadı, yenidən daxil olun');
    try {
      return this.respond(res, await this.auth.refresh(token, this.meta(req)));
    } catch (e) {
      res.clearCookie(REFRESH_COOKIE, { path: COOKIE_PATH });
      throw e;
    }
  }

  @Public()
  @Post('logout')
  @HttpCode(200)
  async logout(@Req() req: Request, @Res({ passthrough: true }) res: Response): Promise<{ success: true }> {
    this.checkOrigin(req);
    await this.auth.logout(this.cookie(req));
    res.clearCookie(REFRESH_COOKIE, { path: COOKIE_PATH });
    return { success: true };
  }

  @NoTenant()
  @Get('me')
  me(): Promise<MeDto> {
    return this.auth.me(this.cls.get('userId')!);
  }

  /** Effective permissions in the active company (X-Company-Id). */
  @Get('me/permissions')
  permissions(): EffectivePermissionsDto {
    return {
      companyId: this.cls.get('companyId')!,
      permissions: [...(this.cls.get('permissions') ?? [])].sort(),
      branchIds: this.cls.get('branchIds') ?? null,
    };
  }

  private respond(res: Response, t: IssuedTokens): LoginResultDto {
    res.cookie(REFRESH_COOKIE, t.refreshToken, {
      httpOnly: true,
      secure: env.NODE_ENV === 'production',
      sameSite: 'strict',
      path: COOKIE_PATH,
      expires: t.refreshExpiresAt,
    });
    return { accessToken: t.accessToken, expiresIn: t.expiresIn, user: t.user };
  }

  private cookie(req: Request): string | undefined {
    const v = (req.cookies as Record<string, unknown> | undefined)?.[REFRESH_COOKIE];
    return typeof v === 'string' && v.length > 0 ? v : undefined;
  }

  /** CSRF defence for cookie-authenticated endpoints (in addition to SameSite=Strict). */
  private checkOrigin(req: Request): void {
    const origin = req.headers.origin;
    if (origin && origin !== env.WEB_ORIGIN) throw Errors.forbidden('ORIGIN_NOT_ALLOWED', 'Sorğu mənbəyi qəbul edilmir');
  }

  private meta(req: Request) {
    return { ip: req.ip, userAgent: req.headers['user-agent'] };
  }
}
