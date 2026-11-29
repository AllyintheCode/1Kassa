import { randomUUID } from 'node:crypto';
import { Module } from '@nestjs/common';
import { APP_FILTER, APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { JwtModule } from '@nestjs/jwt';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import { ClsModule } from 'nestjs-cls';
import { LoggerModule } from 'nestjs-pino';
import type { Request } from 'express';
import { AuditModule } from './audit/audit.module';
import { AuthModule } from './auth/auth.module';
import { BranchesModule } from './branches/branches.module';
import { EnvelopeInterceptor } from './common/envelope';
import { AllExceptionsFilter } from './common/exception.filter';
import { AuthGuard, PermissionsGuard, TenantGuard } from './common/guards';
import { CompaniesModule } from './companies/companies.module';
import { env } from './config/env';
import { HealthModule } from './health/health.module';
import { PrismaModule } from './prisma/prisma.service';
import { TenantDbModule } from './prisma/tenant-db.service';
import { RbacModule } from './rbac/rbac.service';
import { CashModule } from './modules/cash.module';
import { CatalogModule } from './modules/catalog.module';
import { DashboardModule } from './modules/dashboard.module';
import { InventoryModule } from './modules/inventory.module';
import { PartiesModule } from './modules/parties.module';
import { ProcurementModule } from './modules/procurement.module';
import { SalesModule } from './modules/sales.module';
import { TaxModule } from './modules/tax.module';

const correlationIds = new WeakMap<object, string>();

/** One correlation id per request, shared by logs, CLS and the response envelope. */
export const correlationIdOf = (req: Request): string => {
  const cached = correlationIds.get(req);
  if (cached) return cached;
  const h = req.headers['x-correlation-id'];
  const id = typeof h === 'string' && /^[A-Za-z0-9._-]{8,64}$/.test(h) ? h : randomUUID();
  correlationIds.set(req, id);
  return id;
};

@Module({
  imports: [
    ClsModule.forRoot({
      global: true,
      middleware: {
        mount: true,
        generateId: true,
        idGenerator: (req: Request) => correlationIdOf(req),
        setup: (cls, req: Request) => {
          cls.set('ip', req.ip);
          cls.set('userAgent', req.headers['user-agent']);
        },
      },
    }),
    LoggerModule.forRoot({
      pinoHttp: {
        level: env.NODE_ENV === 'test' ? 'silent' : 'info',
        genReqId: (req) => correlationIdOf(req as unknown as Request),
        redact: {
          paths: ['req.headers.authorization', 'req.headers.cookie', 'res.headers["set-cookie"]', '*.password', '*.merchantId', '*.pincode'],
          censor: '[REDACTED]',
        },
        autoLogging: { ignore: (req) => (req.url ?? '').includes('/health') },
        ...(env.NODE_ENV === 'development' ? { transport: { target: 'pino-pretty', options: { singleLine: true } } } : {}),
      },
    }),
    ThrottlerModule.forRoot([{ ttl: 60_000, limit: 300 }]),
    JwtModule.register({
      global: true,
      secret: env.JWT_ACCESS_SECRET,
      signOptions: { algorithm: 'HS256', expiresIn: env.ACCESS_TOKEN_TTL_SECONDS },
    }),
    PrismaModule,
    TenantDbModule,
    AuditModule,
    RbacModule,
    AuthModule,
    CompaniesModule,
    BranchesModule,
    HealthModule,
    TaxModule,
    CatalogModule,
    InventoryModule,
    PartiesModule,
    ProcurementModule,
    CashModule,
    SalesModule,
    DashboardModule,
  ],
  providers: [
    // Order matters: rate limit → authenticate → resolve tenant → check permissions.
    { provide: APP_GUARD, useClass: ThrottlerGuard },
    { provide: APP_GUARD, useClass: AuthGuard },
    { provide: APP_GUARD, useClass: TenantGuard },
    { provide: APP_GUARD, useClass: PermissionsGuard },
    { provide: APP_FILTER, useClass: AllExceptionsFilter },
    { provide: APP_INTERCEPTOR, useClass: EnvelopeInterceptor },
  ],
})
export class AppModule {}
