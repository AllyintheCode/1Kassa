import { Controller, Get, Query } from '@nestjs/common';
import { listQuerySchema, type AuditLogDto, type ListQuery } from '@birkassa/contracts';
import { RequirePermissions } from '../common/decorators';
import { Paged } from '../common/envelope';
import { ZodPipe } from '../common/zod.pipe';
import { PrismaService } from '../prisma/prisma.service';
import { TenantDb } from '../prisma/tenant-db.service';

@Controller('audit-logs')
export class AuditController {
  constructor(
    private readonly db: TenantDb,
    private readonly prisma: PrismaService,
  ) {}

  @Get()
  @RequirePermissions('audit.read')
  async list(@Query(new ZodPipe(listQuerySchema)) q: ListQuery): Promise<Paged<AuditLogDto>> {
    const where = q.q
      ? { OR: [{ action: { contains: q.q, mode: 'insensitive' as const } }, { module: { contains: q.q, mode: 'insensitive' as const } }] }
      : {};
    const [total, rows] = await this.db.run((tx) =>
      Promise.all([
        tx.auditLog.count({ where }),
        tx.auditLog.findMany({ where, orderBy: { createdAt: 'desc' }, skip: (q.page - 1) * q.pageSize, take: q.pageSize }),
      ]),
    );
    const userIds = [...new Set(rows.map((r) => r.userId).filter((x): x is string => !!x))];
    const users = userIds.length
      ? await this.prisma.user.findMany({ where: { id: { in: userIds } }, select: { id: true, fullName: true } })
      : [];
    const names = new Map(users.map((u) => [u.id, u.fullName]));
    return new Paged(
      rows.map((r) => ({
        id: r.id,
        action: r.action,
        module: r.module,
        entityType: r.entityType,
        entityId: r.entityId,
        userId: r.userId,
        userName: r.userId ? (names.get(r.userId) ?? null) : null,
        before: r.before,
        after: r.after,
        ip: r.ip,
        correlationId: r.correlationId,
        createdAt: r.createdAt.toISOString(),
      })),
      q.page,
      q.pageSize,
      total,
    );
  }
}
