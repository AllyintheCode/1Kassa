import { Global, Injectable, Module, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { Prisma, PrismaClient } from '@prisma/client';
import { env } from '../config/env';

export type Tx = Prisma.TransactionClient;

export interface DbContext {
  companyId?: string | null;
  userId?: string | null;
}

/**
 * Connects as the restricted role `erp_app` (no BYPASSRLS).
 * Tenant tables are only visible inside withContext(), which sets the
 * transaction-local settings read by the RLS policies.
 */
@Injectable()
export class PrismaService extends PrismaClient implements OnModuleInit, OnModuleDestroy {
  constructor() {
    super({ datasources: { db: { url: env.DATABASE_URL } } });
  }

  async onModuleInit(): Promise<void> {
    await this.$connect();
  }

  async onModuleDestroy(): Promise<void> {
    await this.$disconnect();
  }

  withContext<T>(
    ctx: DbContext,
    fn: (tx: Tx) => Promise<T>,
    options?: { isolationLevel?: Prisma.TransactionIsolationLevel },
  ): Promise<T> {
    return this.$transaction(
      async (tx) => {
        await tx.$queryRaw`SELECT set_config('app.company_id', ${ctx.companyId ?? ''}, true) AS c,
                                  set_config('app.user_id', ${ctx.userId ?? ''}, true) AS u`;
        return fn(tx);
      },
      // Generous limits: a managed database (Neon) may need a cold start and adds network latency.
      { maxWait: 15_000, timeout: 30_000, ...options },
    );
  }
}

@Global()
@Module({ providers: [PrismaService], exports: [PrismaService] })
export class PrismaModule {}
