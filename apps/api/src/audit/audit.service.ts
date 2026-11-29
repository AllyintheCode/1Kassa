import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { ClsService } from 'nestjs-cls';
import type { AppCls } from '../common/context';
import type { Tx } from '../prisma/prisma.service';

export interface AuditEntry {
  action: string;
  module: string;
  entityType?: string;
  entityId?: string;
  before?: unknown;
  after?: unknown;
  /** Defaults to the active company; pass null for platform-level events (e.g. login). */
  companyId?: string | null;
  userId?: string | null;
}

const toJson = (v: unknown): Prisma.InputJsonValue | undefined =>
  v === undefined || v === null ? undefined : (JSON.parse(JSON.stringify(v)) as Prisma.InputJsonValue);

/** Writes append-only audit records inside the caller's transaction. */
@Injectable()
export class AuditService {
  constructor(private readonly cls: ClsService<AppCls>) {}

  async record(tx: Tx, entry: AuditEntry): Promise<void> {
    const active = this.cls.isActive();
    // createMany issues INSERT without RETURNING: platform events (companyId NULL) are writable
    // but intentionally not readable by any tenant, so INSERT ... RETURNING would fail RLS.
    await tx.auditLog.createMany({
      data: {
        companyId: entry.companyId === undefined ? ((active && this.cls.get('companyId')) || null) : entry.companyId,
        userId: entry.userId === undefined ? ((active && this.cls.get('userId')) || null) : entry.userId,
        action: entry.action,
        module: entry.module,
        entityType: entry.entityType ?? null,
        entityId: entry.entityId ?? null,
        before: toJson(entry.before),
        after: toJson(entry.after),
        ip: (active && this.cls.get('ip')) || null,
        userAgent: ((active && this.cls.get('userAgent')) || '').slice(0, 500) || null,
        correlationId: active ? this.cls.getId() : null,
      },
    });
  }
}
