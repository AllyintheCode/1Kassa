import { Body, Controller, Get, Injectable, Module, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import type { Prisma, StockDocumentType, StockMovementType } from '@prisma/client';
import { ClsService } from 'nestjs-cls';
import { z } from 'zod';
import { stockDocumentSchema, stocktakeCountsSchema, stocktakeSchema, warehouseSchema } from '@birkassa/contracts';
import { D } from '@birkassa/money';
import { AuditService } from '../audit/audit.service';
import type { AppCls } from '../common/context';
import { RequirePermissions } from '../common/decorators';
import { Paged } from '../common/envelope';
import { Errors } from '../common/errors';
import { ZodPipe } from '../common/zod.pipe';
import type { Tx } from '../prisma/prisma.service';
import { TenantDb } from '../prisma/tenant-db.service';
import { InventoryEngine, type EngineLine } from './inventory.engine';
import { assertInScope, branchFilter, currentUserId, dateOnly, dec, isoDate, m2, mapUnique, nextNumber, p4n, paging, q3, q3n, unprocessable, variantLabel } from './shared';

const PREFIX: Record<StockDocumentType, string> = {
  GOODS_RECEIPT: 'GR',
  GOODS_ISSUE: 'GI',
  TRANSFER: 'TR',
  ADJUSTMENT: 'ADJ',
  WRITE_OFF: 'WO',
  CUSTOMER_RETURN: 'CR',
  SUPPLIER_RETURN: 'SR',
  STOCKTAKE: 'STK',
  SALE: 'SA',
};
const MANUAL_TYPES: StockDocumentType[] = ['GOODS_RECEIPT', 'GOODS_ISSUE', 'TRANSFER', 'ADJUSTMENT', 'WRITE_OFF'];
const CREATE_PERMISSION: Record<string, string> = {
  GOODS_RECEIPT: 'inventory.receive',
  GOODS_ISSUE: 'inventory.issue',
  TRANSFER: 'inventory.transfer',
  ADJUSTMENT: 'inventory.adjust',
  WRITE_OFF: 'inventory.writeoff',
};

const listQuery = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(200).default(50),
  q: z.string().trim().max(100).optional(),
  warehouseId: z.string().uuid().optional(),
  variantId: z.string().uuid().optional(),
  type: z.string().optional(),
  status: z.enum(['DRAFT', 'POSTED', 'CANCELLED', 'REVERSED']).optional(),
  lowOnly: z.coerce.boolean().default(false),
});
type ListQuery = z.infer<typeof listQuery>;

/** Shared helper used by procurement & sales to create and post a system stock document in one step. */
@Injectable()
export class StockPosting {
  constructor(
    private readonly engine: InventoryEngine,
    private readonly cls: ClsService<AppCls>,
  ) {}

  async postSystemDocument(
    tx: Tx,
    companyId: string,
    doc: { type: StockDocumentType; warehouseId: string; reason?: string; saleId?: string; purchaseOrderId?: string; purchaseInvoiceId?: string },
    lines: EngineLine[],
  ) {
    const userId = currentUserId(this.cls);
    const now = new Date();
    const sd = await tx.stockDocument.create({
      data: {
        companyId,
        type: doc.type,
        number: await nextNumber(tx, companyId, `STOCK_${doc.type}`, PREFIX[doc.type]),
        status: 'POSTED',
        warehouseId: doc.warehouseId,
        saleId: doc.saleId ?? null,
        purchaseOrderId: doc.purchaseOrderId ?? null,
        purchaseInvoiceId: doc.purchaseInvoiceId ?? null,
        reason: doc.reason ?? null,
        documentDate: now,
        postedAt: now,
        postedById: userId,
        createdById: userId,
        lines: { create: lines.map((l) => ({ variantId: l.variantId, quantity: l.quantity.abs().toFixed(3), unitCost: l.unitCost?.toFixed(6) ?? null })) },
      },
    });
    const results = await this.engine.post(tx, { companyId, userId, stockDocumentId: sd.id, occurredAt: now }, lines);
    return { document: sd, results };
  }
}

@Injectable()
export class InventoryService {
  constructor(
    private readonly db: TenantDb,
    private readonly engine: InventoryEngine,
    private readonly audit: AuditService,
    private readonly cls: ClsService<AppCls>,
  ) {}

  private async warehouse(tx: Tx, id: string) {
    const w = await tx.warehouse.findFirst({ where: { id } });
    if (!w) throw Errors.notFound('WAREHOUSE_NOT_FOUND', 'Anbar tapılmadı');
    assertInScope(this.db.branchScope, w.branchId, 'Anbar');
    return w;
  }

  private docWhere(): Prisma.StockDocumentWhereInput {
    const ids = this.db.branchScope;
    return ids ? { warehouse: { branchId: { in: ids } } } : {};
  }

  async balances(q: ListQuery) {
    return this.db.run(async (tx) => {
      const where: Prisma.StockBalanceWhereInput = {
        ...(q.warehouseId ? { warehouseId: q.warehouseId } : {}),
        ...(this.db.branchScope ? { warehouse: { branchId: { in: this.db.branchScope } } } : {}),
        ...(q.q
          ? {
              variant: {
                OR: [
                  { sku: { contains: q.q, mode: 'insensitive' } },
                  { product: { name: { contains: q.q, mode: 'insensitive' } } },
                  { barcodes: { some: { barcode: q.q } } },
                ],
              },
            }
          : {}),
        NOT: { quantity: 0, totalCost: 0 },
      };
      const rows = await tx.stockBalance.findMany({
        where,
        include: { warehouse: true, variant: { include: { product: { include: { unit: true } } } } },
        orderBy: [{ variant: { product: { name: 'asc' } } }],
      });
      const mapped = rows
        .map((b) => {
          const min = b.variant.product.minStock;
          return {
            id: b.id,
            warehouse: { id: b.warehouse.id, name: b.warehouse.name, code: b.warehouse.code },
            variantId: b.variantId,
            name: variantLabel(b.variant),
            sku: b.variant.sku,
            unit: b.variant.product.unit.code,
            quantity: q3(b.quantity),
            avgCost: dec(b.avgCost).toFixed(4),
            totalCost: m2(b.totalCost),
            minStock: q3n(min),
            low: min != null && dec(b.quantity).lt(dec(min)),
          };
        })
        .filter((r) => !q.lowOnly || r.low);
      const totalValue = mapped.reduce((a, r) => a.plus(r.totalCost), new D(0)).toFixed(2);
      const page = mapped.slice((q.page - 1) * q.pageSize, q.page * q.pageSize);
      return { items: page, total: mapped.length, totalValue, page: q.page, pageSize: q.pageSize };
    });
  }

  async movements(q: ListQuery) {
    return this.db.run(async (tx) => {
      const where: Prisma.StockMovementWhereInput = {
        ...(q.warehouseId ? { warehouseId: q.warehouseId } : {}),
        ...(q.variantId ? { variantId: q.variantId } : {}),
        ...(this.db.branchScope ? { warehouse: { branchId: { in: this.db.branchScope } } } : {}),
      };
      const [total, rows] = await Promise.all([
        tx.stockMovement.count({ where }),
        tx.stockMovement.findMany({
          where,
          orderBy: { createdAt: 'desc' },
          ...paging(q),
          include: { warehouse: true, variant: { include: { product: true } }, document: true },
        }),
      ]);
      return new Paged(
        rows.map((m) => ({
          id: m.id,
          type: m.type,
          occurredAt: m.occurredAt.toISOString(),
          warehouse: m.warehouse.name,
          name: variantLabel(m.variant),
          sku: m.variant.sku,
          quantity: q3(m.quantity),
          unitCost: dec(m.unitCost).toFixed(4),
          totalCost: m2(m.totalCost),
          balanceAfter: q3(m.balanceAfter),
          document: { id: m.document.id, number: m.document.number, type: m.document.type },
          negativeOverride: m.negativeOverride,
        })),
        q.page,
        q.pageSize,
        total,
      );
    });
  }

  async listDocuments(q: ListQuery) {
    return this.db.run(async (tx) => {
      const where: Prisma.StockDocumentWhereInput = {
        ...this.docWhere(),
        ...(q.type ? { type: q.type as StockDocumentType } : {}),
        ...(q.status ? { status: q.status } : {}),
        ...(q.warehouseId ? { warehouseId: q.warehouseId } : {}),
        ...(q.q ? { number: { contains: q.q, mode: 'insensitive' } } : {}),
      };
      const [total, rows] = await Promise.all([
        tx.stockDocument.count({ where }),
        tx.stockDocument.findMany({ where, orderBy: { createdAt: 'desc' }, ...paging(q), include: { warehouse: true, targetWarehouse: true, _count: { select: { lines: true } } } }),
      ]);
      return new Paged(
        rows.map((d) => ({
          id: d.id,
          type: d.type,
          number: d.number,
          status: d.status,
          documentDate: isoDate(d.documentDate),
          warehouse: d.warehouse.name,
          targetWarehouse: d.targetWarehouse?.name ?? null,
          reason: d.reason,
          lineCount: d._count.lines,
          postedAt: d.postedAt?.toISOString() ?? null,
        })),
        q.page,
        q.pageSize,
        total,
      );
    });
  }

  async getDocument(id: string) {
    return this.db.run(async (tx) => {
      const d = await tx.stockDocument.findFirst({
        where: { id, ...this.docWhere() },
        include: {
          warehouse: true,
          targetWarehouse: true,
          lines: { include: { variant: { include: { product: { include: { unit: true } } } } } },
          movements: { include: { warehouse: true, variant: { include: { product: true } } }, orderBy: { createdAt: 'asc' } },
        },
      });
      if (!d) throw Errors.notFound('DOCUMENT_NOT_FOUND', 'Sənəd tapılmadı');
      return {
        id: d.id,
        type: d.type,
        number: d.number,
        status: d.status,
        documentDate: isoDate(d.documentDate),
        reason: d.reason,
        warehouse: { id: d.warehouse.id, name: d.warehouse.name },
        targetWarehouse: d.targetWarehouse ? { id: d.targetWarehouse.id, name: d.targetWarehouse.name } : null,
        lines: d.lines.map((l) => ({ id: l.id, variantId: l.variantId, name: variantLabel(l.variant), sku: l.variant.sku, unit: l.variant.product.unit.code, quantity: q3(l.quantity), unitCost: p4n(l.unitCost) })),
        movements: d.movements.map((m) => ({
          id: m.id,
          type: m.type,
          warehouse: m.warehouse.name,
          name: variantLabel(m.variant),
          quantity: q3(m.quantity),
          unitCost: dec(m.unitCost).toFixed(4),
          totalCost: m2(m.totalCost),
          balanceAfter: q3(m.balanceAfter),
        })),
      };
    });
  }

  async createDocument(input: z.infer<typeof stockDocumentSchema>) {
    const perm = CREATE_PERMISSION[input.type]!;
    if (!this.cls.get('permissions')?.has(perm)) throw Errors.forbidden('FORBIDDEN_PERMISSION', `Bu əməliyyat üçün icazəniz yoxdur (${perm})`);
    const id = await this.db.run(async (tx) => {
      await this.warehouse(tx, input.warehouseId);
      if (input.targetWarehouseId) await this.warehouse(tx, input.targetWarehouseId);
      const userId = currentUserId(this.cls);
      const d = await tx.stockDocument.create({
        data: {
          companyId: this.db.companyId,
          type: input.type,
          number: await nextNumber(tx, this.db.companyId, `STOCK_${input.type}`, PREFIX[input.type]),
          warehouseId: input.warehouseId,
          targetWarehouseId: input.type === 'TRANSFER' ? input.targetWarehouseId! : null,
          documentDate: dateOnly(input.documentDate),
          reason: input.reason ?? null,
          createdById: userId,
          lines: { create: input.lines.map((l) => ({ variantId: l.variantId, quantity: l.quantity, unitCost: l.unitCost ?? null })) },
        },
      });
      await this.audit.record(tx, { action: 'stock_document.created', module: 'inventory', entityType: 'StockDocument', entityId: d.id, after: input });
      return d.id;
    });
    return this.getDocument(id);
  }

  async postDocument(id: string) {
    await this.db.run(async (tx) => {
      const d = await tx.stockDocument.findFirst({ where: { id, ...this.docWhere() }, include: { lines: true } });
      if (!d) throw Errors.notFound('DOCUMENT_NOT_FOUND', 'Sənəd tapılmadı');
      if (d.status !== 'DRAFT') throw Errors.conflict('INVALID_STATUS', 'Yalnız qaralama sənəd keçirilə bilər');
      if (!MANUAL_TYPES.includes(d.type)) throw unprocessable('SYSTEM_DOCUMENT', 'Bu sənəd növü avtomatik keçirilir');
      const userId = currentUserId(this.cls);
      const ctx = { companyId: this.db.companyId, userId, stockDocumentId: d.id, occurredAt: d.documentDate };
      const sign = (t: StockDocumentType) => (t === 'GOODS_RECEIPT' ? 1 : -1);
      const typeOf: Partial<Record<StockDocumentType, StockMovementType>> = { GOODS_RECEIPT: 'RECEIPT', GOODS_ISSUE: 'ISSUE', WRITE_OFF: 'WRITE_OFF' };

      if (d.type === 'TRANSFER') {
        const out = await this.engine.post(
          tx,
          ctx,
          d.lines.map((l) => ({ warehouseId: d.warehouseId, variantId: l.variantId, quantity: dec(l.quantity).neg(), type: 'TRANSFER_OUT' as const })),
        );
        await this.engine.post(
          tx,
          ctx,
          d.lines.map((l, i) => ({ warehouseId: d.targetWarehouseId!, variantId: l.variantId, quantity: dec(l.quantity), unitCost: out[i]!.unitCost, type: 'TRANSFER_IN' as const })),
        );
      } else if (d.type === 'ADJUSTMENT') {
        await this.engine.post(
          tx,
          ctx,
          d.lines.map((l) => {
            const q = dec(l.quantity);
            return { warehouseId: d.warehouseId, variantId: l.variantId, quantity: q, unitCost: l.unitCost ? dec(l.unitCost) : undefined, type: q.isPositive() ? 'ADJUSTMENT_IN' : 'ADJUSTMENT_OUT' };
          }),
        );
      } else {
        await this.engine.post(
          tx,
          ctx,
          d.lines.map((l) => ({
            warehouseId: d.warehouseId,
            variantId: l.variantId,
            quantity: dec(l.quantity).mul(sign(d.type)),
            unitCost: l.unitCost ? dec(l.unitCost) : undefined,
            type: typeOf[d.type]!,
          })),
        );
      }
      await tx.stockDocument.update({ where: { id }, data: { status: 'POSTED', postedAt: new Date(), postedById: userId } });
      await this.audit.record(tx, { action: 'stock_document.posted', module: 'inventory', entityType: 'StockDocument', entityId: id, after: { number: d.number, type: d.type } });
    });
    return this.getDocument(id);
  }

  /** Storno: opposite movements at the original cost; FIFO receipts must still be fully on hand. */
  async reverseDocument(id: string) {
    await this.db.run(async (tx) => {
      const d = await tx.stockDocument.findFirst({ where: { id, ...this.docWhere() }, include: { movements: { where: { reversalOfId: null }, orderBy: { createdAt: 'asc' } } } });
      if (!d) throw Errors.notFound('DOCUMENT_NOT_FOUND', 'Sənəd tapılmadı');
      if (d.status !== 'POSTED') throw Errors.conflict('INVALID_STATUS', 'Yalnız keçirilmiş sənəd storno edilə bilər');
      if (!MANUAL_TYPES.includes(d.type)) throw unprocessable('SYSTEM_DOCUMENT', 'Bu sənəd əsas sənəd (satış/qaimə) vasitəsilə ləğv olunur');
      const ordered = [...d.movements.filter((m) => dec(m.quantity).isPositive()), ...d.movements.filter((m) => dec(m.quantity).isNegative())];
      await this.engine.post(
        tx,
        { companyId: this.db.companyId, userId: currentUserId(this.cls), stockDocumentId: d.id, occurredAt: new Date() },
        ordered.map((m) => ({
          warehouseId: m.warehouseId,
          variantId: m.variantId,
          quantity: dec(m.quantity).neg(),
          unitCost: dec(m.unitCost),
          type: 'REVERSAL' as const,
          reversalOfId: m.id,
          consumeLayerOfMovementId: dec(m.quantity).isPositive() ? m.id : undefined,
        })),
      );
      await tx.stockDocument.update({ where: { id }, data: { status: 'REVERSED' } });
      await this.audit.record(tx, { action: 'stock_document.reversed', module: 'inventory', entityType: 'StockDocument', entityId: id, after: { number: d.number } });
    });
    return this.getDocument(id);
  }

  async cancelDocument(id: string) {
    return this.db.run(async (tx) => {
      const d = await tx.stockDocument.findFirst({ where: { id, ...this.docWhere() } });
      if (!d) throw Errors.notFound('DOCUMENT_NOT_FOUND', 'Sənəd tapılmadı');
      if (d.status !== 'DRAFT') throw Errors.conflict('INVALID_STATUS', 'Yalnız qaralama ləğv edilə bilər');
      await tx.stockDocument.update({ where: { id }, data: { status: 'CANCELLED' } });
      await this.audit.record(tx, { action: 'stock_document.cancelled', module: 'inventory', entityType: 'StockDocument', entityId: id });
      return { success: true };
    });
  }

  // ---------------- stocktake
  async listStocktakes(q: ListQuery) {
    return this.db.run(async (tx) => {
      const where: Prisma.StocktakeWhereInput = this.db.branchScope ? { warehouse: { branchId: { in: this.db.branchScope } } } : {};
      const [total, rows] = await Promise.all([
        tx.stocktake.count({ where }),
        tx.stocktake.findMany({ where, orderBy: { createdAt: 'desc' }, ...paging(q), include: { warehouse: true, _count: { select: { lines: true } } } }),
      ]);
      return new Paged(
        rows.map((s) => ({ id: s.id, number: s.number, status: s.status, warehouse: s.warehouse.name, startedAt: s.startedAt.toISOString(), completedAt: s.completedAt?.toISOString() ?? null, lineCount: s._count.lines })),
        q.page,
        q.pageSize,
        total,
      );
    });
  }

  async getStocktake(id: string) {
    return this.db.run(async (tx) => {
      const s = await tx.stocktake.findFirst({
        where: { id },
        include: { warehouse: true, lines: { include: { variant: { include: { product: { include: { unit: true } } } } }, orderBy: { variant: { product: { name: 'asc' } } } } },
      });
      if (!s) throw Errors.notFound('STOCKTAKE_NOT_FOUND', 'İnventarizasiya tapılmadı');
      assertInScope(this.db.branchScope, s.warehouse.branchId, 'İnventarizasiya');
      return {
        id: s.id,
        number: s.number,
        status: s.status,
        warehouse: { id: s.warehouse.id, name: s.warehouse.name },
        startedAt: s.startedAt.toISOString(),
        completedAt: s.completedAt?.toISOString() ?? null,
        adjustmentDocumentId: s.adjustmentDocumentId,
        lines: s.lines.map((l) => ({
          id: l.id,
          variantId: l.variantId,
          name: variantLabel(l.variant),
          sku: l.variant.sku,
          unit: l.variant.product.unit.code,
          expectedQty: q3(l.expectedQty),
          countedQty: q3n(l.countedQty),
          difference: l.countedQty == null ? null : q3(dec(l.countedQty).minus(dec(l.expectedQty))),
        })),
      };
    });
  }

  async createStocktake(input: z.infer<typeof stocktakeSchema>) {
    const id = await this.db.run(async (tx) => {
      await this.warehouse(tx, input.warehouseId);
      const variants = await tx.productVariant.findMany({
        where: { status: 'ACTIVE', product: { status: 'ACTIVE', trackStock: true, type: 'GOODS', ...(input.categoryId ? { categoryId: input.categoryId } : {}) } },
        include: { stockBalances: { where: { warehouseId: input.warehouseId } } },
      });
      const s = await tx.stocktake.create({
        data: {
          companyId: this.db.companyId,
          warehouseId: input.warehouseId,
          number: await nextNumber(tx, this.db.companyId, 'STOCKTAKE', 'INV'),
          startedAt: new Date(),
          createdById: currentUserId(this.cls),
          lines: { create: variants.map((v) => ({ variantId: v.id, expectedQty: v.stockBalances[0]?.quantity ?? 0 })) },
        },
      });
      await this.audit.record(tx, { action: 'stocktake.started', module: 'inventory', entityType: 'Stocktake', entityId: s.id, after: { lines: variants.length } });
      return s.id;
    });
    return this.getStocktake(id);
  }

  async saveCounts(id: string, input: z.infer<typeof stocktakeCountsSchema>) {
    await this.db.run(async (tx) => {
      const s = await tx.stocktake.findFirst({ where: { id } });
      if (!s) throw Errors.notFound('STOCKTAKE_NOT_FOUND', 'İnventarizasiya tapılmadı');
      if (s.status !== 'DRAFT') throw Errors.conflict('INVALID_STATUS', 'İnventarizasiya artıq tamamlanıb');
      for (const c of input.counts) {
        if (c.countedQty != null && Number(c.countedQty) < 0) throw Errors.badRequest('INVALID_COUNT', 'Sayılmış miqdar mənfi ola bilməz');
        await tx.stocktakeLine.updateMany({ where: { id: c.lineId, stocktakeId: id }, data: { countedQty: c.countedQty } });
      }
    });
    return this.getStocktake(id);
  }

  /** Sets the balance to the counted quantity via a posted ADJUSTMENT document (uncounted lines are ignored). */
  async completeStocktake(id: string) {
    await this.db.run(async (tx) => {
      const s = await tx.stocktake.findFirst({ where: { id }, include: { lines: { where: { countedQty: { not: null } } } } });
      if (!s) throw Errors.notFound('STOCKTAKE_NOT_FOUND', 'İnventarizasiya tapılmadı');
      if (s.status !== 'DRAFT') throw Errors.conflict('INVALID_STATUS', 'İnventarizasiya artıq tamamlanıb');
      const balances = await tx.stockBalance.findMany({ where: { warehouseId: s.warehouseId, variantId: { in: s.lines.map((l) => l.variantId) } } });
      const current = new Map(balances.map((b) => [b.variantId, dec(b.quantity)]));
      const diffs = s.lines
        .map((l) => ({ variantId: l.variantId, diff: dec(l.countedQty).minus(current.get(l.variantId) ?? new D(0)) }))
        .filter((x) => !x.diff.isZero());
      let adjustmentDocumentId: string | null = null;
      if (diffs.length) {
        const userId = currentUserId(this.cls);
        const doc = await tx.stockDocument.create({
          data: {
            companyId: this.db.companyId,
            type: 'STOCKTAKE',
            number: await nextNumber(tx, this.db.companyId, 'STOCK_STOCKTAKE', 'STK'),
            status: 'POSTED',
            warehouseId: s.warehouseId,
            reason: `İnventarizasiya ${s.number}`,
            documentDate: new Date(),
            postedAt: new Date(),
            postedById: userId,
            createdById: userId,
            lines: { create: diffs.map((x) => ({ variantId: x.variantId, quantity: x.diff.toFixed(3) })) },
          },
        });
        await this.engine.post(
          tx,
          { companyId: this.db.companyId, userId, stockDocumentId: doc.id, occurredAt: new Date() },
          diffs.map((x) => ({ warehouseId: s.warehouseId, variantId: x.variantId, quantity: x.diff, type: x.diff.isPositive() ? 'ADJUSTMENT_IN' : 'ADJUSTMENT_OUT' })),
        );
        adjustmentDocumentId = doc.id;
      }
      await tx.stocktake.update({ where: { id }, data: { status: 'POSTED', completedAt: new Date(), adjustmentDocumentId } });
      await this.audit.record(tx, { action: 'stocktake.completed', module: 'inventory', entityType: 'Stocktake', entityId: id, after: { adjustedLines: diffs.length } });
    });
    return this.getStocktake(id);
  }
}

@Controller()
export class InventoryController {
  constructor(
    private readonly inv: InventoryService,
    private readonly db: TenantDb,
    private readonly audit: AuditService,
  ) {}

  @Get('warehouses')
  @RequirePermissions('warehouses.read')
  warehouses() {
    return this.db.run(async (tx) =>
      (await tx.warehouse.findMany({ where: branchFilter(this.db.branchScope), orderBy: { code: 'asc' }, include: { branch: true } })).map((w) => ({
        id: w.id,
        code: w.code,
        name: w.name,
        address: w.address,
        status: w.status,
        branch: { id: w.branch.id, name: w.branch.name },
      })),
    );
  }

  @Post('warehouses')
  @RequirePermissions('warehouses.manage')
  createWarehouse(@Body(new ZodPipe(warehouseSchema)) body: z.infer<typeof warehouseSchema>) {
    assertInScope(this.db.branchScope, body.branchId, 'Filial');
    return mapUnique(
      () =>
        this.db.run(async (tx) => {
          if (!(await tx.branch.findFirst({ where: { id: body.branchId } }))) throw Errors.badRequest('INVALID_BRANCH', 'Filial tapılmadı');
          const w = await tx.warehouse.create({ data: { companyId: this.db.companyId, branchId: body.branchId, code: body.code, name: body.name, address: body.address ?? null } });
          await this.audit.record(tx, { action: 'warehouse.created', module: 'inventory', entityType: 'Warehouse', entityId: w.id, after: body });
          return w;
        }),
      'WAREHOUSE_CODE_EXISTS',
      'Bu kodla anbar artıq mövcuddur',
    );
  }

  @Patch('warehouses/:id')
  @RequirePermissions('warehouses.manage')
  updateWarehouse(@Param('id', new ParseUUIDPipe()) id: string, @Body(new ZodPipe(warehouseSchema.partial())) body: Partial<z.infer<typeof warehouseSchema>>) {
    return mapUnique(
      () =>
        this.db.run(async (tx) => {
          const before = await tx.warehouse.findFirst({ where: { id, ...branchFilter(this.db.branchScope) } });
          if (!before) throw Errors.notFound('WAREHOUSE_NOT_FOUND', 'Anbar tapılmadı');
          const w = await tx.warehouse.update({ where: { id }, data: { code: body.code, name: body.name, address: body.address, status: body.status } });
          await this.audit.record(tx, { action: 'warehouse.updated', module: 'inventory', entityType: 'Warehouse', entityId: id, before, after: body });
          return w;
        }),
      'WAREHOUSE_CODE_EXISTS',
      'Bu kodla anbar artıq mövcuddur',
    );
  }

  @Get('inventory/balances')
  @RequirePermissions('inventory.read')
  balances(@Query(new ZodPipe(listQuery)) q: ListQuery) {
    return this.inv.balances(q);
  }

  @Get('inventory/movements')
  @RequirePermissions('inventory.read')
  movements(@Query(new ZodPipe(listQuery)) q: ListQuery) {
    return this.inv.movements(q);
  }

  @Get('stock-documents')
  @RequirePermissions('inventory.read')
  documents(@Query(new ZodPipe(listQuery)) q: ListQuery) {
    return this.inv.listDocuments(q);
  }

  @Get('stock-documents/:id')
  @RequirePermissions('inventory.read')
  document(@Param('id', new ParseUUIDPipe()) id: string) {
    return this.inv.getDocument(id);
  }

  /** Per-type permission is checked in the service (receive/issue/transfer/adjust/writeoff). */
  @Post('stock-documents')
  @RequirePermissions('inventory.read')
  createDocument(@Body(new ZodPipe(stockDocumentSchema)) body: z.infer<typeof stockDocumentSchema>) {
    return this.inv.createDocument(body);
  }

  @Post('stock-documents/:id/post')
  @RequirePermissions('inventory.post')
  post(@Param('id', new ParseUUIDPipe()) id: string) {
    return this.inv.postDocument(id);
  }

  @Post('stock-documents/:id/reverse')
  @RequirePermissions('inventory.reverse')
  reverse(@Param('id', new ParseUUIDPipe()) id: string) {
    return this.inv.reverseDocument(id);
  }

  @Post('stock-documents/:id/cancel')
  @RequirePermissions('inventory.post')
  cancel(@Param('id', new ParseUUIDPipe()) id: string) {
    return this.inv.cancelDocument(id);
  }

  @Get('stocktakes')
  @RequirePermissions('inventory.read')
  stocktakes(@Query(new ZodPipe(listQuery)) q: ListQuery) {
    return this.inv.listStocktakes(q);
  }

  @Get('stocktakes/:id')
  @RequirePermissions('inventory.read')
  stocktake(@Param('id', new ParseUUIDPipe()) id: string) {
    return this.inv.getStocktake(id);
  }

  @Post('stocktakes')
  @RequirePermissions('inventory.stocktake')
  createStocktake(@Body(new ZodPipe(stocktakeSchema)) body: z.infer<typeof stocktakeSchema>) {
    return this.inv.createStocktake(body);
  }

  @Patch('stocktakes/:id/counts')
  @RequirePermissions('inventory.stocktake')
  counts(@Param('id', new ParseUUIDPipe()) id: string, @Body(new ZodPipe(stocktakeCountsSchema)) body: z.infer<typeof stocktakeCountsSchema>) {
    return this.inv.saveCounts(id, body);
  }

  @Post('stocktakes/:id/complete')
  @RequirePermissions('inventory.stocktake', 'inventory.adjust')
  complete(@Param('id', new ParseUUIDPipe()) id: string) {
    return this.inv.completeStocktake(id);
  }
}

@Module({
  controllers: [InventoryController],
  providers: [InventoryEngine, InventoryService, StockPosting],
  exports: [InventoryEngine, StockPosting],
})
export class InventoryModule {}
