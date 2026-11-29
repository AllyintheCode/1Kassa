import { Injectable } from '@nestjs/common';
import type { Prisma, StockMovementType } from '@prisma/client';
import { D, fifoConsume, fifoLayerRemaining, wacIssue, wacReceive, type DecimalValue, type FifoResult } from '@birkassa/money';
import { AuditService } from '../audit/audit.service';
import type { Tx } from '../prisma/prisma.service';
import { dec, unprocessable, variantLabel } from './shared';

export interface EngineLine {
  warehouseId: string;
  variantId: string;
  /** signed: + inbound, − outbound */
  quantity: DecimalValue;
  /** required for inbound receipts; defaults to the current average otherwise */
  unitCost?: DecimalValue;
  type: StockMovementType;
  reversalOfId?: string;
  /** FIFO reversal of a receipt: consume exactly that receipt's layer */
  consumeLayerOfMovementId?: string;
}

export interface EngineResult {
  movementId: string;
  unitCost: DecimalValue;
  /** absolute cost of the movement, 2 dp */
  totalCost: DecimalValue;
}

interface BalanceState {
  id: string;
  qty: DecimalValue;
  avg: DecimalValue;
  total: DecimalValue;
}

/**
 * The ONLY code path that changes stock. Every change writes an immutable StockMovement and
 * updates the StockBalance projection under a row lock (SELECT … FOR UPDATE, deterministic order).
 * Must run inside the caller's tenant transaction.
 */
@Injectable()
export class InventoryEngine {
  constructor(private readonly audit: AuditService) {}

  async post(
    tx: Tx,
    p: { companyId: string; userId: string; stockDocumentId: string; occurredAt: Date },
    lines: EngineLine[],
  ): Promise<EngineResult[]> {
    if (!lines.length) return [];
    const company = await tx.company.findUniqueOrThrow({ where: { id: p.companyId }, select: { costingMethod: true, allowNegativeStock: true } });
    const fifo = company.costingMethod === 'FIFO';

    const variants = await tx.productVariant.findMany({
      where: { id: { in: [...new Set(lines.map((l) => l.variantId))] } },
      select: { id: true, name: true, product: { select: { name: true, trackStock: true, type: true } } },
    });
    const vmap = new Map(variants.map((v) => [v.id, v]));
    for (const l of lines) {
      const v = vmap.get(l.variantId);
      if (!v) throw unprocessable('VARIANT_NOT_FOUND', 'Məhsul tapılmadı');
      if (!v.product.trackStock || v.product.type !== 'GOODS') throw unprocessable('NOT_STOCK_ITEM', `"${variantLabel(v)}" anbar uçotu aparılan mal deyil`);
      if (l.quantity.isZero()) throw unprocessable('ZERO_QUANTITY', 'Miqdar sıfır ola bilməz');
    }

    // Lock balances in a deterministic order to avoid deadlocks between concurrent postings.
    const keys = [...new Set(lines.map((l) => `${l.warehouseId}|${l.variantId}`))].sort();
    const state = new Map<string, BalanceState>();
    for (const key of keys) {
      const [w, v] = key.split('|') as [string, string];
      await tx.$executeRaw`INSERT INTO stock_balances (id, "companyId", "warehouseId", "variantId", "updatedAt")
        VALUES (gen_random_uuid(), ${p.companyId}::uuid, ${w}::uuid, ${v}::uuid, now())
        ON CONFLICT ("warehouseId", "variantId") DO NOTHING`;
      const rows = await tx.$queryRaw<Array<{ id: string; quantity: Prisma.Decimal; avgCost: Prisma.Decimal; totalCost: Prisma.Decimal }>>`
        SELECT id, quantity, "avgCost", "totalCost" FROM stock_balances
        WHERE "warehouseId" = ${w}::uuid AND "variantId" = ${v}::uuid FOR UPDATE`;
      const r = rows[0]!;
      state.set(key, { id: r.id, qty: dec(r.quantity), avg: dec(r.avgCost), total: dec(r.totalCost) });
    }

    const results: EngineResult[] = [];
    for (const l of lines) {
      const s = state.get(`${l.warehouseId}|${l.variantId}`)!;
      const label = variantLabel(vmap.get(l.variantId)!);
      const qty = l.quantity.abs();
      const inbound = l.quantity.isPositive();
      let unitCost: DecimalValue;
      let cost: DecimalValue;
      let consumptions: FifoResult['consumptions'] = [];
      const newQty = inbound ? s.qty.plus(qty) : s.qty.minus(qty);

      if (inbound) {
        unitCost = (l.unitCost ?? s.avg).toDecimalPlaces(6);
        cost = qty.mul(unitCost);
      } else {
        if (newQty.isNegative() && !company.allowNegativeStock && !(fifo && l.consumeLayerOfMovementId)) {
          throw unprocessable('STOCK_INSUFFICIENT', `Anbarda kifayət qədər qalıq yoxdur: ${label} (qalıq ${s.qty.toFixed(3)}, tələb ${qty.toFixed(3)})`);
        }
        if (fifo) {
          const layers = await tx.costLayer.findMany({
            where: l.consumeLayerOfMovementId ? { sourceMovementId: l.consumeLayerOfMovementId } : { stockBalanceId: s.id, remainingQuantity: { gt: 0 } },
            // tie-break by posting order: same-day receipts must be consumed in the order they were posted
            orderBy: [{ receivedAt: 'asc' }, { sourceMovement: { createdAt: 'asc' } }],
          });
          const res = fifoConsume(layers.map((x) => ({ id: x.id, remaining: dec(x.remainingQuantity), unitCost: dec(x.unitCost) })), qty, s.avg);
          if (l.consumeLayerOfMovementId && res.shortfall.isPositive()) {
            throw unprocessable('REVERSAL_NOT_POSSIBLE', `"${label}" artıq satılıb/istifadə olunub; mədaxili storno etmək mümkün deyil`);
          }
          if (newQty.isNegative() && !company.allowNegativeStock) {
            throw unprocessable('STOCK_INSUFFICIENT', `Anbarda kifayət qədər qalıq yoxdur: ${label} (qalıq ${s.qty.toFixed(3)}, tələb ${qty.toFixed(3)})`);
          }
          consumptions = res.consumptions;
          cost = res.totalCost;
          unitCost = cost.div(qty).toDecimalPlaces(6);
        } else {
          unitCost = s.avg;
          cost = qty.mul(unitCost);
        }
      }

      // New balance valuation
      if (fifo) {
        const total = newQty.isZero() ? new D(0) : inbound ? s.total.plus(cost) : s.total.minus(cost);
        s.avg = newQty.isPositive() ? total.div(newQty).toDecimalPlaces(6) : inbound ? unitCost : s.avg;
        s.total = total;
      } else {
        const next = inbound ? wacReceive({ quantity: s.qty, avgCost: s.avg }, qty, unitCost) : wacIssue({ quantity: s.qty, avgCost: s.avg }, qty).state;
        s.avg = next.avgCost;
        s.total = newQty.mul(s.avg);
      }
      const prevQty = s.qty;
      s.qty = newQty;

      const negative = !inbound && newQty.isNegative();
      const mv = await tx.stockMovement.create({
        data: {
          companyId: p.companyId,
          warehouseId: l.warehouseId,
          variantId: l.variantId,
          type: l.type,
          quantity: l.quantity.toFixed(3),
          unitCost: unitCost.toFixed(6),
          totalCost: (inbound ? cost : cost.neg()).toFixed(2),
          balanceAfter: newQty.toFixed(3),
          stockDocumentId: p.stockDocumentId,
          reversalOfId: l.reversalOfId ?? null,
          negativeOverride: negative,
          occurredAt: p.occurredAt,
          createdById: p.userId,
        },
      });

      if (fifo) {
        if (inbound) {
          await tx.costLayer.create({
            data: {
              companyId: p.companyId,
              stockBalanceId: s.id,
              sourceMovementId: mv.id,
              receivedAt: p.occurredAt,
              originalQuantity: qty.toFixed(3),
              remainingQuantity: fifoLayerRemaining(prevQty, qty).toFixed(3),
              unitCost: unitCost.toFixed(6),
            },
          });
        } else {
          for (const c of consumptions) {
            await tx.costLayer.update({ where: { id: c.layerId }, data: { remainingQuantity: { decrement: c.quantity.toFixed(3) } } });
            await tx.costLayerConsumption.create({ data: { costLayerId: c.layerId, movementId: mv.id, quantity: c.quantity.toFixed(3), unitCost: c.unitCost.toFixed(6) } });
          }
        }
      }

      if (negative) {
        await this.audit.record(tx, {
          action: 'inventory.negative_stock',
          module: 'inventory',
          entityType: 'StockMovement',
          entityId: mv.id,
          after: { item: label, balanceAfter: newQty.toFixed(3), warehouseId: l.warehouseId },
        });
      }
      results.push({ movementId: mv.id, unitCost, totalCost: cost.toDecimalPlaces(2) });
    }

    for (const s of state.values()) {
      await tx.stockBalance.update({
        where: { id: s.id },
        data: { quantity: s.qty.toFixed(3), avgCost: s.avg.toFixed(6), totalCost: s.total.toFixed(2), version: { increment: 1 } },
      });
    }
    return results;
  }
}
