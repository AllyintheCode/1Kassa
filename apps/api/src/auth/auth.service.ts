import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import type { LoginInput, MeDto } from '@birkassa/contracts';
import type { User } from '@prisma/client';
import { AuditService } from '../audit/audit.service';
import { env } from '../config/env';
import { AppError, Errors } from '../common/errors';
import type { AccessTokenPayload } from '../common/guards';
import { PrismaService } from '../prisma/prisma.service';
import { dummyHash, verifyPassword } from './password';

const MAX_FAILED_LOGINS = 5;
const LOCK_MINUTES = 15;

export interface ClientMeta {
  ip?: string;
  userAgent?: string;
}

export interface IssuedTokens {
  accessToken: string;
  expiresIn: number;
  refreshToken: string;
  refreshExpiresAt: Date;
  user: MeDto;
}

const sha256 = (v: string) => createHash('sha256').update(v).digest('hex');
const sessionInvalid = () => Errors.unauthorized('REFRESH_INVALID', 'Sessiya etibarsızdır, yenidən daxil olun');

@Injectable()
export class AuthService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly jwt: JwtService,
    private readonly audit: AuditService,
  ) {}

  async login(input: LoginInput, meta: ClientMeta): Promise<IssuedTokens> {
    const invalid = () => Errors.unauthorized('INVALID_CREDENTIALS', 'E-poçt və ya şifrə yanlışdır');
    const user = await this.prisma.user.findUnique({ where: { email: input.email } });

    if (!user) {
      await verifyPassword(await dummyHash(env.PASSWORD_PEPPER), input.password, env.PASSWORD_PEPPER);
      await this.recordAttempt(null, input.email, false, 'UNKNOWN_EMAIL', meta);
      throw invalid();
    }
    if (user.lockedUntil && user.lockedUntil > new Date()) {
      await this.recordAttempt(user, input.email, false, 'LOCKED', meta);
      throw new AppError(423, 'ACCOUNT_LOCKED', 'Hesab çoxsaylı uğursuz cəhdlərə görə müvəqqəti bloklanıb. Bir az sonra yenidən cəhd edin.');
    }

    const ok = await verifyPassword(user.passwordHash, input.password, env.PASSWORD_PEPPER);
    if (!ok) {
      const updated = await this.prisma.user.update({
        where: { id: user.id },
        data: { failedLoginCount: { increment: 1 } },
        select: { failedLoginCount: true },
      });
      if (updated.failedLoginCount >= MAX_FAILED_LOGINS) {
        await this.prisma.user.update({
          where: { id: user.id },
          data: { failedLoginCount: 0, lockedUntil: new Date(Date.now() + LOCK_MINUTES * 60_000) },
        });
        await this.audit.record(this.prisma, {
          action: 'auth.account_locked', module: 'auth', entityType: 'User', entityId: user.id, companyId: null, userId: user.id,
        });
      }
      await this.recordAttempt(user, input.email, false, 'BAD_PASSWORD', meta);
      throw invalid();
    }

    if (user.status === 'PENDING_VERIFICATION') throw Errors.forbidden('EMAIL_NOT_VERIFIED', 'E-poçt ünvanı təsdiqlənməyib');
    if (user.status !== 'ACTIVE') throw Errors.forbidden('ACCOUNT_DISABLED', 'Hesab deaktiv edilib');

    await this.prisma.user.update({
      where: { id: user.id },
      data: { failedLoginCount: 0, lockedUntil: null, lastLoginAt: new Date() },
    });
    await this.recordAttempt(user, input.email, true, null, meta);
    return this.issue(user.id, randomUUID(), meta);
  }

  /** Rotates the refresh token. Re-use of an already rotated token revokes the whole session family. */
  async refresh(refreshToken: string, meta: ClientMeta): Promise<IssuedTokens> {
    const session = await this.prisma.session.findUnique({ where: { refreshTokenHash: sha256(refreshToken) } });
    if (!session) throw sessionInvalid();

    if (session.revokedAt) {
      if (session.revokeReason === 'rotated') {
        await this.revokeFamily(session.familyId, 'reuse_detected');
        await this.audit.record(this.prisma, {
          action: 'auth.refresh_reuse_detected', module: 'auth', entityType: 'Session', entityId: session.familyId, companyId: null, userId: session.userId,
        });
      }
      throw sessionInvalid();
    }
    if (session.expiresAt <= new Date()) throw Errors.unauthorized('REFRESH_EXPIRED', 'Sessiyanın vaxtı bitib, yenidən daxil olun');

    // Atomic claim: only one concurrent refresh can rotate this token.
    const claimed = await this.prisma.session.updateMany({
      where: { id: session.id, revokedAt: null },
      data: { revokedAt: new Date(), rotatedAt: new Date(), revokeReason: 'rotated' },
    });
    if (claimed.count === 0) {
      await this.revokeFamily(session.familyId, 'reuse_detected');
      throw sessionInvalid();
    }
    const user = await this.prisma.user.findUniqueOrThrow({ where: { id: session.userId } });
    if (user.status !== 'ACTIVE') throw Errors.forbidden('ACCOUNT_DISABLED', 'Hesab deaktiv edilib');
    return this.issue(user.id, session.familyId, meta);
  }

  async logout(refreshToken: string | undefined): Promise<void> {
    if (!refreshToken) return;
    const session = await this.prisma.session.findUnique({ where: { refreshTokenHash: sha256(refreshToken) } });
    if (!session) return;
    await this.revokeFamily(session.familyId, 'logout');
    await this.audit.record(this.prisma, {
      action: 'auth.logout', module: 'auth', entityType: 'Session', entityId: session.familyId, companyId: null, userId: session.userId,
    });
  }

  async me(userId: string): Promise<MeDto> {
    const user = await this.prisma.user.findUniqueOrThrow({ where: { id: userId } });
    const memberships = await this.prisma.withContext({ userId }, (tx) =>
      tx.userCompany.findMany({
        where: { userId, status: 'ACTIVE', company: { status: 'ACTIVE' } },
        include: { company: { select: { id: true, name: true, status: true } } },
        orderBy: { company: { name: 'asc' } },
      }),
    );
    return {
      id: user.id,
      email: user.email,
      fullName: user.fullName,
      isPlatformAdmin: user.isPlatformAdmin,
      memberships: memberships.map((m) => ({ companyId: m.company.id, companyName: m.company.name, status: m.company.status })),
    };
  }

  private async issue(userId: string, familyId: string, meta: ClientMeta): Promise<IssuedTokens> {
    const refreshToken = randomBytes(32).toString('base64url');
    const refreshExpiresAt = new Date(Date.now() + env.REFRESH_TOKEN_TTL_DAYS * 86_400_000);
    const session = await this.prisma.session.create({
      data: {
        userId,
        familyId,
        refreshTokenHash: sha256(refreshToken),
        userAgent: meta.userAgent?.slice(0, 500) ?? null,
        ip: meta.ip ?? null,
        expiresAt: refreshExpiresAt,
      },
    });
    const payload: AccessTokenPayload = { sub: userId, sid: session.id };
    const accessToken = await this.jwt.signAsync(payload);
    return { accessToken, expiresIn: env.ACCESS_TOKEN_TTL_SECONDS, refreshToken, refreshExpiresAt, user: await this.me(userId) };
  }

  private async revokeFamily(familyId: string, reason: 'logout' | 'reuse_detected'): Promise<void> {
    const now = new Date();
    await this.prisma.$transaction([
      this.prisma.session.updateMany({ where: { familyId, revokedAt: null }, data: { revokedAt: now } }),
      this.prisma.session.updateMany({ where: { familyId }, data: { revokeReason: reason } }),
    ]);
  }

  private async recordAttempt(user: User | null, email: string, success: boolean, reason: string | null, meta: ClientMeta): Promise<void> {
    await this.prisma.loginAttempt.create({
      data: { userId: user?.id ?? null, email, ip: meta.ip ?? null, userAgent: meta.userAgent?.slice(0, 500) ?? null, success, reason },
    });
    await this.audit.record(this.prisma, {
      action: success ? 'auth.login_succeeded' : 'auth.login_failed',
      module: 'auth',
      entityType: 'User',
      entityId: user?.id,
      after: reason ? { reason } : undefined,
      companyId: null,
      userId: user?.id ?? null,
    });
  }
}
