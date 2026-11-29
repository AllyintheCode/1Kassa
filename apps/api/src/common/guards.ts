import { CanActivate, ExecutionContext, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import { ClsService } from 'nestjs-cls';
import type { Request } from 'express';
import { PrismaService } from '../prisma/prisma.service';
import { RbacService } from '../rbac/rbac.service';
import type { AppCls } from './context';
import { IS_PUBLIC, NO_TENANT, REQUIRED_PERMISSIONS } from './decorators';
import { Errors } from './errors';

export interface AccessTokenPayload {
  sub: string;
  sid: string;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function flag(reflector: Reflector, key: string, ctx: ExecutionContext): boolean {
  return reflector.getAllAndOverride<boolean>(key, [ctx.getHandler(), ctx.getClass()]) === true;
}

/** 1) Verifies the access token and that its session is still valid. */
@Injectable()
export class AuthGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly jwt: JwtService,
    private readonly prisma: PrismaService,
    private readonly cls: ClsService<AppCls>,
  ) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    if (flag(this.reflector, IS_PUBLIC, ctx)) return true;
    const req = ctx.switchToHttp().getRequest<Request>();
    const header = req.headers.authorization;
    if (!header?.startsWith('Bearer ')) throw Errors.unauthorized();

    let payload: AccessTokenPayload;
    try {
      payload = await this.jwt.verifyAsync<AccessTokenPayload>(header.slice(7), { algorithms: ['HS256'] });
    } catch {
      throw Errors.unauthorized('TOKEN_INVALID', 'Sessiyanın vaxtı bitib, yenidən daxil olun');
    }

    const session = await this.prisma.session.findUnique({
      where: { id: payload.sid },
      select: { userId: true, revokeReason: true, expiresAt: true, user: { select: { status: true } } },
    });
    // 'rotated' sessions stay valid for their already-issued access tokens; any other revocation ends them.
    const revoked = session?.revokeReason != null && session.revokeReason !== 'rotated';
    if (!session || session.userId !== payload.sub || revoked || session.expiresAt <= new Date() || session.user.status !== 'ACTIVE') {
      throw Errors.unauthorized('SESSION_INVALID', 'Sessiya etibarsızdır, yenidən daxil olun');
    }
    this.cls.set('userId', payload.sub);
    this.cls.set('sessionId', payload.sid);
    return true;
  }
}

/** 2) Resolves the active company from X-Company-Id and loads permissions server-side. */
@Injectable()
export class TenantGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly rbac: RbacService,
    private readonly cls: ClsService<AppCls>,
  ) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    if (flag(this.reflector, IS_PUBLIC, ctx) || flag(this.reflector, NO_TENANT, ctx)) return true;
    const req = ctx.switchToHttp().getRequest<Request>();
    const companyId = req.headers['x-company-id'];
    if (typeof companyId !== 'string' || !UUID_RE.test(companyId)) {
      throw Errors.badRequest('COMPANY_HEADER_REQUIRED', 'Aktiv şirkət seçilməyib (X-Company-Id)');
    }
    const userId = this.cls.get('userId');
    if (!userId) throw Errors.unauthorized();
    const access = await this.rbac.resolve(userId, companyId);
    if (!access) throw Errors.forbidden('NOT_A_MEMBER', 'Bu şirkətə çıxışınız yoxdur');
    this.cls.set('companyId', companyId);
    this.cls.set('userCompanyId', access.userCompanyId);
    this.cls.set('permissions', new Set(access.permissions));
    this.cls.set('branchIds', access.branchIds);
    return true;
  }
}

/** 3) Checks @RequirePermissions against the server-loaded permission set. */
@Injectable()
export class PermissionsGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly cls: ClsService<AppCls>,
  ) {}

  canActivate(ctx: ExecutionContext): boolean {
    const required = this.reflector.getAllAndOverride<string[]>(REQUIRED_PERMISSIONS, [ctx.getHandler(), ctx.getClass()]);
    if (!required?.length) return true;
    const granted = this.cls.get('permissions') ?? new Set<string>();
    const missing = required.filter((p) => !granted.has(p));
    if (missing.length) throw Errors.forbidden('FORBIDDEN_PERMISSION', `Bu əməliyyat üçün icazəniz yoxdur (${missing.join(', ')})`);
    return true;
  }
}
