import { createHash } from 'node:crypto';
import { Body, Controller, Get, Headers, HttpCode, Injectable, Module, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { Prisma, type IdempotencyRecord, type PaymentMethod } from '@prisma/client';
import { ClsService } from 'nestjs-cls';
import { z } from 'zod';
import { checkoutSchema, saleReturnSchema, salesQuerySchema, type CheckoutInput } from '@birkassa/contracts';
import { D, marginTax, priceDocument, PricingError, roundMoney, settlePayments, type DecimalValue, type TaxKindName } from '@birkassa/money';
import { AuditService } from '../audit/audit.service';
import type { AppCls } from '../common/context';
import { RequirePermissions } from '../common/decorators';
import { Paged } from '../common/envelope';
import { AppError, Errors } from '../common/errors';
import { ZodPipe } from '../common/zod.pipe';
import type { Tx } from '../prisma/prisma.service';
import { TenantDb } from '../prisma/tenant-db.service';
import { addCashTx } from './cash.module';
import { InventoryModule, StockPosting } from './inventory.module';
import { customerBalances } from './parties.module';
import { assertInScope, currentUserId, dec, isUniqueViolation, m2, nextNumber, p4, paging, q3, unprocessable, variantLabel } from './shared';
import { TaxModule, TaxResolver } from './tax.module';

/** Discount above this share of the line/document gross needs sales.discount_override. */
const DISCOUNT_OVERRIDE_PERCENT = 20;

const saleInclude = {
  lines: { include: { taxes: true, variant: { include: { product: { include: { unit: true } } } } }, orderBy: { lineNo: 'asc' as const } },
  payments: { orderBy: { createdAt: 'asc' as const } },
  customer: true,
  cashRegister: true,
  parentSale: { select: { id: true, number: true } },
  returns: { select: { id: true, number: true, total: true, status: true, saleDate: true }, orderBy: { createdAt: 'asc' as const } },
} satisfies Prisma.SaleInclude;
type SaleFull = Prisma.SaleGetPayload<{ include: typeof saleInclude }>;

@Injectable()
export class SalesService {
  constructor(
    private readonly db: TenantDb,
    private readonly audit: AuditService,
    private readonly cls: ClsService<AppCls>,
    private readonly stock: StockPosting,
    private readonly tax: TaxResolver,
  ) {}

  private can(p: string) {
    return this.cls.get('permissions')?.has(p) ?? false;
  }

  private async returnedByLine(tx: Tx, saleId: string) {
    const rows = await tx.saleLine.findMany({ where: { sale: { parentSaleId: saleId, status: 'COMPLETED' } }, include: { taxes: true } });
    const map = new Map<string, { qty: DecimalValue; net: DecimalValue; gross: DecimalValue; tax: DecimalValue; cost: DecimalValue }>();
    for (const r of rows) {
      if (!r.parentLineId) continue;
      const cur = map.get(r.parentLineId) ?? { qty: new D(0), net: new D(0), gross: new D(0), tax: new D(0), cost: new D(0) };
      map.set(r.parentLineId, {
        qty: cur.qty.plus(dec(r.quantity)),
        net: cur.net.plus(dec(r.netAmount)),
        gross: cur.gross.plus(dec(r.grossAmount)),
        tax: cur.tax.plus(r.taxes.reduce((a, t) => a.plus(dec(t.taxAmount)), new D(0))),
        cost: cur.cost.plus(dec(r.costAmount)),
      });
    }
    return map;
  }

  async dto(tx: Tx, id: string, change?: string) {
    const s: SaleFull | null = await tx.sale.findFirst({ where: { id }, include: saleInclude });
    if (!s) throw Errors.notFound('SALE_NOT_FOUND', 'Satış tapılmadı');
    assertInScope(this.db.branchScope, s.branchId, 'Satış');
    const returned = s.kind === 'SALE' ? await this.returnedByLine(tx, s.id) : new Map();
    return {
      id: s.id,
      number: s.number,
      kind: s.kind,
      channel: s.channel,
      status: s.status,
      paymentStatus: s.paymentStatus,
      inventoryStatus: s.inventoryStatus,
      fiscalStatus: s.fiscalStatus,
      saleDate: s.saleDate.toISOString(),
      cashierName: s.cashierName,
      register: s.cashRegister ? { id: s.cashRegister.id, code: s.cashRegister.code, name: s.cashRegister.name } : null,
      customer: s.customer ? { id: s.customer.id, name: s.customer.name, code: s.customer.code } : null,
      parentSale: s.parentSale,
      note: s.note,
      subtotal: m2(s.subtotal),
      discountTotal: m2(s.discountTotal),
      taxTotal: m2(s.taxTotal),
      total: m2(s.total),
      change: change ?? null,
      lines: s.lines.map((l) => ({
        id: l.id,
        lineNo: l.lineNo,
        variantId: l.variantId,
        name: l.nameSnapshot,
        barcode: l.barcodeSnapshot,
        unit: l.variant.product.unit.code,
        quantity: q3(l.quantity),
        unitPrice: p4(l.unitPrice),
        grossAmount: m2(l.grossAmount),
        discountAmount: m2(l.discountAmount),
        netAmount: m2(l.netAmount),
        costAmount: l.costAmount ? m2(l.costAmount) : null,
        returnedQty: q3(returned.get(l.id)?.qty ?? 0),
        taxes: l.taxes.map((t) => ({ kind: t.kind, rate: dec(t.rate).toFixed(2), fiscalTaxCode: t.fiscalTaxCode, taxAmount: m2(t.taxAmount) })),
      })),
      payments: s.payments.map((p) => ({ id: p.id, direction: p.direction, method: p.method, amount: m2(p.amount), rrn: p.rrn, authCode: p.authCode })),
      returns: s.returns.map((r) => ({ id: r.id, number: r.number, total: m2(r.total), date: r.saleDate.toISOString() })),
    };
  }

  // ---------------------------------------------------------------- checkout
  async checkout(input: CheckoutInput, key: string | undefined) {
    if (!key || !/^[A-Za-z0-9_-]{8,128}$/.test(key)) throw Errors.badRequest('IDEMPOTENCY_KEY_REQUIRED', 'Idempotency-Key başlığı tələb olunur');
    const hash = createHash('sha256').update(JSON.stringify(input)).digest('hex');
    const where = { companyId_key: { companyId: this.db.companyId, key } };
    const replay = (r: IdempotencyRecord) => {
      if (r.requestHash !== hash) throw Errors.conflict('IDEMPOTENCY_KEY_REUSED', 'Bu sorğu açarı başqa məlumatla artıq istifadə olunub');
      if (!r.responseBody) throw Errors.conflict('REQUEST_IN_PROGRESS', 'Eyni satış hələ emal olunur');
      return r.responseBody as unknown;
    };
    const existing = await this.db.run((tx) => tx.idempotencyRecord.findUnique({ where }));
    if (existing) return replay(existing);
    try {
      return await this.db.run(async (tx) => {
        await tx.idempotencyRecord.create({ data: { companyId: this.db.companyId, key, requestHash: hash, expiresAt: new Date(Date.now() + 86_400_000) } });
        const result = await this.doCheckout(tx, input);
        await tx.idempotencyRecord.update({ where, data: { statusCode: 201, responseBody: result as unknown as Prisma.InputJsonValue } });
        return result;
      });
    } catch (e) {
      if (isUniqueViolation(e)) {
        const again = await this.db.run((tx) => tx.idempotencyRecord.findUnique({ where }));
        if (again) return replay(again);
      }
      if (e instanceof PricingError) throw new AppError(400, e.code, e.message);
      throw e;
    }
  }

  private async doCheckout(tx: Tx, input: CheckoutInput) {
    const companyId = this.db.companyId;
    const userId = currentUserId(this.cls);
    const reg = await tx.cashRegister.findFirst({ where: { id: input.cashRegisterId } });
    if (!reg) throw Errors.notFound('REGISTER_NOT_FOUND', 'Kassa tapılmadı');
    assertInScope(this.db.branchScope, reg.branchId, 'Kassa');
    if (reg.status !== 'ACTIVE') throw unprocessable('REGISTER_INACTIVE', 'Kassa aktiv deyil');
    const shift = await tx.cashShift.findFirst({ where: { cashRegisterId: reg.id, status: 'OPEN' } });
    if (!shift) throw unprocessable('SHIFT_NOT_OPEN', 'Kassada açıq növbə yoxdur. Əvvəlcə növbəni açın.');
    const customer = input.customerId ? await tx.customer.findFirst({ where: { id: input.customerId, status: 'ACTIVE' } }) : null;
    if (input.customerId && !customer) throw Errors.badRequest('INVALID_CUSTOMER', 'Müştəri tapılmadı');

    const variants = await tx.productVariant.findMany({
      where: { id: { in: [...new Set(input.lines.map((l) => l.variantId))] } },
      include: { product: { include: { unit: true } }, barcodes: { orderBy: { isPrimary: 'desc' }, take: 1 } },
    });
    const vmap = new Map(variants.map((v) => [v.id, v]));
    for (const l of input.lines) {
      const v = vmap.get(l.variantId);
      if (!v || v.status !== 'ACTIVE' || v.product.status !== 'ACTIVE') throw Errors.badRequest('INVALID_ITEM', 'Səbətdəki məhsullardan biri satışda deyil');
      const decimals = (l.quantity.split('.')[1] ?? '').replace(/0+$/, '').length;
      if (decimals > v.product.unit.decimals) throw Errors.badRequest('INVALID_QUANTITY', `"${variantLabel(v)}" üçün kəsr miqdar qəbul edilmir (${v.product.unit.name})`);
    }
    const rates = await this.tax.require(tx, variants.map((v) => v.product.taxCategoryId), new Map(variants.map((v) => [v.product.taxCategoryId, v.product.name])));

    let discounted = false;
    const lineInputs = input.lines.map((l) => {
      const v = vmap.get(l.variantId)!;
      const listPrice = dec(v.salePrice);
      if (l.unitPrice != null && !dec(l.unitPrice).eq(listPrice) && !this.can('sales.price_override')) {
        throw Errors.forbidden('FORBIDDEN_PERMISSION', 'Qiyməti dəyişmək üçün icazəniz yoxdur (sales.price_override)');
      }
      if (l.discountAmount && dec(l.discountAmount).gt(0)) discounted = true;
      const r = rates.get(v.product.taxCategoryId)!;
      return { quantity: l.quantity, unitPrice: l.unitPrice ?? listPrice.toFixed(4), discountAmount: l.discountAmount ?? '0', taxRate: r.rate.toString(), taxKind: r.kind as TaxKindName };
    });
    if (discounted && !this.can('sales.discount')) throw Errors.forbidden('FORBIDDEN_PERMISSION', 'Endirim etmək üçün icazəniz yoxdur (sales.discount)');
    const priced = priceDocument(lineInputs, true);
    if (dec(priced.discountTotal).gt(dec(priced.subtotal).mul(DISCOUNT_OVERRIDE_PERCENT).div(100)) && !this.can('sales.discount_override')) {
      throw Errors.forbidden('FORBIDDEN_PERMISSION', `${DISCOUNT_OVERRIDE_PERCENT}%-dən çox endirim üçün menecer icazəsi lazımdır (sales.discount_override)`);
    }

    const settled = settlePayments(priced.total, input.payments.map((p) => ({ method: p.method, amount: p.amount })));
    const credit = settled.applied.find((p) => p.method === 'CREDIT');
    if (credit) {
      if (!customer) throw unprocessable('CUSTOMER_REQUIRED', 'Nisyə satış üçün müştəri seçilməlidir');
      if (customer.creditLimit != null) {
        const balance = (await customerBalances(tx, [customer.id])).get(customer.id)!;
        if (balance.plus(credit.amount).gt(dec(customer.creditLimit))) {
          throw unprocessable('CREDIT_LIMIT_EXCEEDED', `Kredit limiti aşılır: borc ${balance.toFixed(2)} ₼, limit ${m2(customer.creditLimit)} ₼`);
        }
      }
    }
    if (settled.applied.some((p) => p.method === 'CASH') && !reg.cashAccountId) throw unprocessable('NO_CASH_ACCOUNT', 'Kassanın nağd hesabı yoxdur');

    const user = await tx.user.findUniqueOrThrow({ where: { id: userId }, select: { fullName: true } });
    const now = new Date();
    const sale = await tx.sale.create({
      data: {
        companyId,
        branchId: reg.branchId,
        warehouseId: reg.warehouseId,
        cashRegisterId: reg.id,
        cashShiftId: shift.id,
        kind: 'SALE',
        channel: 'POS',
        number: await nextNumber(tx, companyId, 'SALE', 'S'),
        customerId: customer?.id ?? null,
        cashierId: this.cls.get('userCompanyId')!,
        cashierName: user.fullName,
        status: 'COMPLETED',
        paymentStatus: 'PAID',
        // Fiscal integration arrives in Phase 6; until then POS sales are recorded as NOT yet fiscalized.
        fiscalStatus: 'PENDING',
        vatInclusive: true,
        subtotal: priced.subtotal,
        discountTotal: priced.discountTotal,
        taxTotal: priced.taxTotal,
        total: priced.total,
        note: input.note ?? null,
        saleDate: now,
        completedAt: now,
        lines: {
          create: priced.lines.map((pl, i) => {
            const src = input.lines[i]!;
            const v = vmap.get(src.variantId)!;
            const r = rates.get(v.product.taxCategoryId)!;
            return {
              lineNo: i + 1,
              variantId: v.id,
              nameSnapshot: variantLabel(v),
              barcodeSnapshot: v.barcodes[0]?.barcode ?? null,
              unitFiscalCode: v.product.unit.fiscalUnitCode,
              markingCodes: [],
              quantity: pl.quantity,
              unitPrice: pl.unitPrice,
              grossAmount: pl.grossAmount,
              discountAmount: pl.discountAmount,
              netAmount: pl.netAmount,
              taxes: { create: [{ taxRateId: r.id, kind: r.kind, rate: r.rate, fiscalTaxCode: r.fiscalTaxCode, taxableBase: pl.netAmount, taxAmount: pl.taxAmount }] },
            };
          }),
        },
      },
      include: { lines: { include: { taxes: true }, orderBy: { lineNo: 'asc' } } },
    });

    const stockLines = sale.lines.filter((l) => {
      const p = vmap.get(l.variantId)!.product;
      return p.trackStock && p.type === 'GOODS';
    });
    let taxTotal = dec(priced.taxTotal);
    if (stockLines.length) {
      const { results } = await this.stock.postSystemDocument(
        tx,
        companyId,
        { type: 'SALE', warehouseId: reg.warehouseId, saleId: sale.id, reason: `Satış ${sale.number}` },
        stockLines.map((l) => ({ warehouseId: reg.warehouseId, variantId: l.variantId, quantity: dec(l.quantity).neg(), type: 'SALE' as const })),
      );
      for (const [i, l] of stockLines.entries()) {
        const cost = results[i]!.totalCost;
        const t = l.taxes[0]!;
        if (t.kind === 'TRADE_MARGIN') {
          const mt = marginTax(l.netAmount.toString(), cost.toFixed(2), t.rate.toString());
          await tx.saleLine.update({ where: { id: l.id }, data: { costAmount: cost.toFixed(2), marginSum: mt.marginSum } });
          await tx.saleLineTax.update({ where: { id: t.id }, data: { taxableBase: mt.marginSum, taxAmount: mt.taxAmount } });
          taxTotal = taxTotal.plus(mt.taxAmount);
        } else {
          await tx.saleLine.update({ where: { id: l.id }, data: { costAmount: cost.toFixed(2) } });
        }
      }
    }
    await tx.sale.update({ where: { id: sale.id }, data: { inventoryStatus: 'POSTED', taxTotal: taxTotal.toFixed(2) } });

    const card = input.payments.find((p) => p.method === 'CARD');
    for (const p of settled.applied) {
      const pay = await tx.payment.create({
        data: {
          companyId,
          direction: 'INCOMING',
          method: p.method as PaymentMethod,
          amount: p.amount,
          saleId: sale.id,
          customerId: customer?.id ?? null,
          cashAccountId: p.method === 'CASH' ? reg.cashAccountId : null,
          rrn: p.method === 'CARD' ? (card?.rrn ?? null) : null,
          authCode: p.method === 'CARD' ? (card?.authCode ?? null) : null,
          paidAt: now,
          createdById: userId,
        },
      });
      if (p.method === 'CASH') {
        await addCashTx(tx, { companyId, cashAccountId: reg.cashAccountId!, type: 'SALE_RECEIPT', amount: dec(p.amount), sourceType: 'SALE', sourceId: sale.id, paymentId: pay.id, userId });
      }
    }
    await this.audit.record(tx, { action: 'sale.completed', module: 'sales', entityType: 'Sale', entityId: sale.id, after: { number: sale.number, total: priced.total, payments: settled.applied, change: settled.change } });
    return this.dto(tx, sale.id, settled.change);
  }

  // ---------------------------------------------------------------- returns
  async createReturn(saleId: string, input: z.infer<typeof saleReturnSchema>) {
    return this.db.run(async (tx) => {
      const companyId = this.db.companyId;
      const userId = currentUserId(this.cls);
      const sale = await tx.sale.findFirst({ where: { id: saleId }, include: { lines: { include: { taxes: true, variant: { include: { product: true } } } }, payments: true } });
      if (!sale) throw Errors.notFound('SALE_NOT_FOUND', 'Satış tapılmadı');
      assertInScope(this.db.branchScope, sale.branchId, 'Satış');
      if (sale.kind !== 'SALE' || sale.status !== 'COMPLETED') throw Errors.conflict('INVALID_STATUS', 'Qaytarma yalnız tamamlanmış satış üzrə mümkündür');
      const reg = sale.cashRegisterId ? await tx.cashRegister.findFirst({ where: { id: sale.cashRegisterId } }) : null;
      const shift = reg ? await tx.cashShift.findFirst({ where: { cashRegisterId: reg.id, status: 'OPEN' } }) : null;
      if (!reg || !shift) throw unprocessable('SHIFT_NOT_OPEN', 'Satışın kassasında açıq növbə olmalıdır');

      const methods = new Set(sale.payments.filter((p) => p.direction === 'INCOMING').map((p) => p.method));
      if (methods.size === 1 && methods.has('CASH') && input.refundMethod !== 'CASH') {
        throw unprocessable('CASH_REFUND_ONLY', 'Nağd ödənilmiş satış yalnız nağd qaytarıla bilər');
      }
      if (input.refundMethod === 'CREDIT' && !sale.customerId) throw unprocessable('CUSTOMER_REQUIRED', 'Nisyə qaytarma üçün satışda müştəri olmalıdır');

      const done = await this.returnedByLine(tx, sale.id);
      const lines = input.lines.map((r) => {
        const o = sale.lines.find((l) => l.id === r.saleLineId);
        if (!o) throw Errors.badRequest('INVALID_LINE', 'Satış sətri tapılmadı');
        const prev = done.get(o.id);
        const remaining = dec(o.quantity).minus(prev?.qty ?? 0);
        const qty = dec(r.quantity);
        if (qty.gt(remaining)) throw unprocessable('RETURN_EXCEEDS', `"${o.nameSnapshot}" üçün qaytarıla bilən miqdar ${remaining.toFixed(3)}-dir`);
        const full = qty.eq(remaining);
        const ratio = qty.div(dec(o.quantity));
        const origTax = o.taxes.reduce((a, t) => a.plus(dec(t.taxAmount)), new D(0));
        // The last return of a line takes the exact remainder, so totals never drift by a qəpik.
        const part = (orig: DecimalValue, already: DecimalValue | undefined) => (full ? orig.minus(already ?? 0) : roundMoney(orig.mul(ratio)));
        return {
          o,
          qty,
          gross: part(dec(o.grossAmount), prev?.gross),
          net: part(dec(o.netAmount), prev?.net),
          tax: part(origTax, prev?.tax),
          cost: o.costAmount ? part(dec(o.costAmount), prev?.cost) : null,
        };
      });
      const total = lines.reduce((a, l) => a.plus(l.net), new D(0));
      const ret = await tx.sale.create({
        data: {
          companyId,
          branchId: sale.branchId,
          warehouseId: sale.warehouseId,
          cashRegisterId: reg.id,
          cashShiftId: shift.id,
          kind: 'RETURN',
          channel: sale.channel,
          parentSaleId: sale.id,
          number: await nextNumber(tx, companyId, 'SALE_RETURN', 'R'),
          customerId: sale.customerId,
          cashierId: this.cls.get('userCompanyId')!,
          cashierName: (await tx.user.findUniqueOrThrow({ where: { id: userId }, select: { fullName: true } })).fullName,
          status: 'COMPLETED',
          paymentStatus: 'REFUNDED',
          fiscalStatus: 'PENDING',
          subtotal: lines.reduce((a, l) => a.plus(l.gross), new D(0)).toFixed(2),
          discountTotal: lines.reduce((a, l) => a.plus(l.gross.minus(l.net)), new D(0)).toFixed(2),
          taxTotal: lines.reduce((a, l) => a.plus(l.tax), new D(0)).toFixed(2),
          total: total.toFixed(2),
          note: input.reason,
          saleDate: new Date(),
          completedAt: new Date(),
          lines: {
            create: lines.map((l, i) => ({
              lineNo: i + 1,
              variantId: l.o.variantId,
              parentLineId: l.o.id,
              nameSnapshot: l.o.nameSnapshot,
              barcodeSnapshot: l.o.barcodeSnapshot,
              unitFiscalCode: l.o.unitFiscalCode,
              markingCodes: [],
              quantity: l.qty.toFixed(3),
              unitPrice: l.o.unitPrice,
              grossAmount: l.gross.toFixed(2),
              discountAmount: l.gross.minus(l.net).toFixed(2),
              netAmount: l.net.toFixed(2),
              costAmount: l.cost?.toFixed(2) ?? null,
              taxes: { create: l.o.taxes.slice(0, 1).map((t) => ({ taxRateId: t.taxRateId, kind: t.kind, rate: t.rate, fiscalTaxCode: t.fiscalTaxCode, taxableBase: l.net.toFixed(2), taxAmount: l.tax.toFixed(2) })) },
            })),
          },
        },
      });

      const back = lines.filter((l) => l.cost && l.o.variant.product.trackStock && l.o.variant.product.type === 'GOODS');
      if (back.length) {
        await this.stock.postSystemDocument(
          tx,
          companyId,
          { type: 'CUSTOMER_RETURN', warehouseId: sale.warehouseId, saleId: ret.id, reason: `Qaytarma ${ret.number} (${sale.number})` },
          back.map((l) => ({ warehouseId: sale.warehouseId, variantId: l.o.variantId, quantity: l.qty, unitCost: l.cost!.div(l.qty).toDecimalPlaces(6), type: 'SALE_RETURN' as const })),
        );
      }
      await tx.sale.update({ where: { id: ret.id }, data: { inventoryStatus: 'POSTED' } });

      const pay = await tx.payment.create({
        data: {
          companyId,
          direction: 'OUTGOING',
          method: input.refundMethod,
          amount: total.toFixed(2),
          saleId: ret.id,
          customerId: sale.customerId,
          cashAccountId: input.refundMethod === 'CASH' ? reg.cashAccountId : null,
          paidAt: new Date(),
          createdById: userId,
        },
      });
      if (input.refundMethod === 'CASH') {
        await addCashTx(tx, { companyId, cashAccountId: reg.cashAccountId!, type: 'REFUND', amount: total.neg(), sourceType: 'SALE_RETURN', sourceId: ret.id, paymentId: pay.id, userId });
      }
      const after = await this.returnedByLine(tx, sale.id);
      const fully = sale.lines.every((l) => dec(after.get(l.id)?.qty ?? 0).gte(dec(l.quantity)));
      if (fully) await tx.sale.update({ where: { id: sale.id }, data: { paymentStatus: 'REFUNDED' } });
      await this.audit.record(tx, { action: 'sale.returned', module: 'sales', entityType: 'Sale', entityId: ret.id, after: { original: sale.number, total: total.toFixed(2), ...input } });
      return this.dto(tx, ret.id);
    });
  }

  async list(q: z.infer<typeof salesQuerySchema>) {
    return this.db.run(async (tx) => {
      const scope = this.db.branchScope;
      const where: Prisma.SaleWhereInput = {
        ...(scope ? { branchId: { in: scope } } : {}),
        ...(q.kind ? { kind: q.kind } : {}),
        ...(q.cashRegisterId ? { cashRegisterId: q.cashRegisterId } : {}),
        ...(q.customerId ? { customerId: q.customerId } : {}),
        ...(q.q ? { OR: [{ number: { contains: q.q, mode: 'insensitive' } }, { customer: { name: { contains: q.q, mode: 'insensitive' } } }] } : {}),
        ...(q.dateFrom || q.dateTo
          ? { saleDate: { ...(q.dateFrom ? { gte: new Date(`${q.dateFrom}T00:00:00+04:00`) } : {}), ...(q.dateTo ? { lt: new Date(new Date(`${q.dateTo}T00:00:00+04:00`).getTime() + 86_400_000) } : {}) } }
          : {}),
      };
      const [total, agg, rows] = await Promise.all([
        tx.sale.count({ where }),
        tx.sale.groupBy({ by: ['kind'], where: { ...where, status: 'COMPLETED' }, _sum: { total: true } }),
        tx.sale.findMany({ where, orderBy: { saleDate: 'desc' }, ...paging(q), include: { customer: true, cashRegister: true, payments: true } }),
      ]);
      const sum = (k: 'SALE' | 'RETURN') => m2(agg.find((a) => a.kind === k)?._sum.total ?? 0);
      return {
        items: rows.map((s) => ({
          id: s.id,
          number: s.number,
          kind: s.kind,
          status: s.status,
          paymentStatus: s.paymentStatus,
          fiscalStatus: s.fiscalStatus,
          saleDate: s.saleDate.toISOString(),
          customer: s.customer?.name ?? null,
          register: s.cashRegister?.code ?? null,
          cashierName: s.cashierName,
          total: m2(s.total),
          methods: [...new Set(s.payments.map((p) => p.method))],
        })),
        total,
        page: q.page,
        pageSize: q.pageSize,
        totals: { sales: sum('SALE'), returns: sum('RETURN') },
      };
    });
  }

  get(id: string) {
    return this.db.run((tx) => this.dto(tx, id));
  }
}

@Controller()
export class SalesController {
  constructor(private readonly sales: SalesService) {}

  @Post('pos/checkout')
  @HttpCode(201)
  @RequirePermissions('pos.sell', 'sales.create')
  checkout(@Body(new ZodPipe(checkoutSchema)) body: CheckoutInput, @Headers('idempotency-key') key?: string) {
    return this.sales.checkout(body, key);
  }

  @Get('sales')
  @RequirePermissions('sales.read')
  list(@Query(new ZodPipe(salesQuerySchema)) q: z.infer<typeof salesQuerySchema>) {
    return this.sales.list(q);
  }

  @Get('sales/:id')
  @RequirePermissions('sales.read')
  get(@Param('id', new ParseUUIDPipe()) id: string) {
    return this.sales.get(id);
  }

  @Post('sales/:id/returns')
  @RequirePermissions('sales.refund')
  createReturn(@Param('id', new ParseUUIDPipe()) id: string, @Body(new ZodPipe(saleReturnSchema)) body: z.infer<typeof saleReturnSchema>) {
    return this.sales.createReturn(id, body);
  }
}

@Module({ imports: [InventoryModule, TaxModule], controllers: [SalesController], providers: [SalesService] })
export class SalesModule {}

