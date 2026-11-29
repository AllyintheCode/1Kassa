import { Global, Injectable, Module } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { ClsService } from 'nestjs-cls';
import type { AppCls } from '../common/context';
import { PrismaService, type Tx } from './prisma.service';

/** Runs work inside the active company's RLS context (set by TenantGuard). */
@Injectable()
export class TenantDb {
  constructor(
    private readonly prisma: PrismaService,
    private readonly cls: ClsService<AppCls>,
  ) {}

  get companyId(): string {
    const id = this.cls.get('companyId');
    if (!id) throw new Error('Tenant context missing: route must be tenant-scoped');
    return id;
  }

  /** null = all branches; otherwise the branch ids the user is limited to. */
  get branchScope(): string[] | null {
    return this.cls.get('branchIds') ?? null;
  }

  run<T>(fn: (tx: Tx) => Promise<T>, options?: { isolationLevel?: Prisma.TransactionIsolationLevel }): Promise<T> {
    return this.prisma.withContext({ companyId: this.companyId, userId: this.cls.get('userId') ?? null }, fn, options);
  }
}

@Global()
@Module({ providers: [TenantDb], exports: [TenantDb] })
export class TenantDbModule {}
