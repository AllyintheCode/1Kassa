import { Body, Controller, Get, Injectable, Module, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { ClsService } from 'nestjs-cls';
import { z } from 'zod';
import { purchaseInvoiceSchema, purchaseOrderSchema, purchaseReturnSchema, receiveSchema } from '@birkassa/contracts';
import { D, roundMoney } from '@birkassa/money';
import { AuditService } from '../audit/audit.service';
import type { AppCls } from '../common/context';
import { RequirePermissions } from '../common/decorators';
import { Paged } from '../common/envelope';
import { Errors } from '../common/errors';
import { ZodPipe } from '../common/zod.pipe';
import type { Tx } from '../prisma/prisma.service';
import { TenantDb } from '../prisma/tenant-db.service';
import { InventoryModule, StockPosting } from './inventory.module';
import { TaxModule, TaxResolver } from './tax.module';
import { currentUserId, dateOnly, dec, isoDate, m2, nextNumber, p4, paging, q3, unprocessable, variantLabel } from './shared';

const listQuery = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(200).default(50),
  q: z.string().trim().max(100).optional(),
  supplierId: z.string().uuid().optional(),
  status: z.string().optional(),
});
type ListQuery = z.infer<typeof listQuery>;
type LineIn = { variantId: string; quantity: string; unitPrice: string };

@Injectable()
export class ProcurementService {
  constructor(
    private readonly db: TenantDb,
    private readonly audit: AuditService,
    private readonly cls: ClsService<AppCls>,
    private readonly stock: StockPosting,
    private readonly tax: TaxResolver,
  ) {}

  private async assertVariants(tx: Tx, lines: Array<{ variantId: string }>) {
    const ids = [...new Set(lines.map((l) => l.variantId))];
    const found = await tx.productVariant.findMany({ where: { id: { in: ids } }, include: { product: true } });
    if (found.length !== ids.length) throw Errors.badRequest('INVALID_VARIANT', 'Məhsullardan biri tapılmadı');
    return new Map(found.map((v) => [v.id, v]));
  }

  // ---------------------------------------------------------------- purchase orders
  async listOrders(q: ListQuery) {
    return this.db.run(async (tx) => {
      const where: Prisma.PurchaseOrderWhereInput = {
        ...(q.supplierId ? { supplierId: q.supplierId } : {}),
        ...(q.status ? { status: q.status as never } : {}),
        ...(q.q ? { OR: [{ number: { contains: q.q, mode: 'insensitive' } }, { supplier: { name: { contains: q.q, mode: 'insensitive' } } }] } : {}),
      };
      const [total, rows] = await Promise.all([
        tx.purchaseOrder.count({ where }),
        tx.purchaseOrder.findMany({ where, orderBy: { createdAt: 'desc' }, ...paging(q), include: { supplier: true, _count: { select: { lines: true } } } }),
      ]);
      return new Paged(
        rows.map((o) => ({ id: o.id, number: o.number, status: o.status, supplier: { id: o.supplier.id, name: o.supplier.name }, orderDate: isoDate(o.orderDate), expectedDate: isoDate(o.expectedDate), totalAmount: m2(o.totalAmount), lineCount: o._count.lines })),
        q.page,
        q.pageSize,
        total,
      );
    });
  }

  async getOrder(id: string) {
    return this.db.run(async (tx) => {
      const o = await tx.purchaseOrder.findFirst({
        where: { id },
        include: {
          supplier: true,
          lines: { include: { variant: { include: { product: { include: { unit: true } } } } } },
          receipts: { orderBy: { createdAt: 'asc' } },
          invoices: { orderBy: { createdAt: 'asc' } },
        },
      });
      if (!o) throw Errors.notFound('PO_NOT_FOUND', 'Satınalma sifarişi tapılmadı');
      const wh = await tx.warehouse.findFirst({ where: { id: o.warehouseId } });
      return {
        id: o.id,
        number: o.number,
        status: o.status,
        supplier: { id: o.supplier.id, name: o.supplier.name },
        warehouse: wh ? { id: wh.id, name: wh.name } : null,
        orderDate: isoDate(o.orderDate),
        expectedDate: isoDate(o.expectedDate),
        note: o.note,
        totalAmount: m2(o.totalAmount),
        lines: o.lines.map((l) => ({
          id: l.id,
          variantId: l.variantId,
          name: variantLabel(l.variant),
          sku: l.variant.sku,
          unit: l.variant.product.unit.code,
          quantity: q3(l.quantity),
          receivedQty: q3(l.receivedQty),
          unitPrice: p4(l.unitPrice),
          amount: roundMoney(dec(l.quantity).mul(dec(l.unitPrice))).toFixed(2),
        })),
        receipts: o.receipts.map((r) => ({ id: r.id, number: r.number, postedAt: r.postedAt?.toISOString() ?? null })),
        invoices: o.invoices.map((i) => ({ id: i.id, number: i.number, status: i.status, totalAmount: m2(i.totalAmount) })),
      };
    });
  }

  private orderTotal(lines: LineIn[]) {
    return lines.reduce((a, l) => a.plus(roundMoney(dec(l.quantity).mul(dec(l.unitPrice)))), new D(0)).toFixed(2);
  }

  async createOrder(input: z.infer<typeof purchaseOrderSchema>) {
    const id = await this.db.run(async (tx) => {
      if (!(await tx.supplier.findFirst({ where: { id: input.supplierId, status: 'ACTIVE' } }))) throw Errors.badRequest('INVALID_SUPPLIER', 'Aktiv təchizatçı tapılmadı');
      if (!(await tx.warehouse.findFirst({ where: { id: input.warehouseId } }))) throw Errors.badRequest('INVALID_WAREHOUSE', 'Anbar tapılmadı');
      await this.assertVariants(tx, input.lines);
      const o = await tx.purchaseOrder.create({
        data: {
          companyId: this.db.companyId,
          number: await nextNumber(tx, this.db.companyId, 'PURCHASE_ORDER', 'PO'),
          supplierId: input.supplierId,
          warehouseId: input.warehouseId,
          orderDate: dateOnly(input.orderDate),
          expectedDate: input.expectedDate ? dateOnly(input.expectedDate) : null,
          note: input.note ?? null,
          totalAmount: this.orderTotal(input.lines),
          createdById: currentUserId(this.cls),
          lines: { create: input.lines.map((l) => ({ variantId: l.variantId, quantity: l.quantity, unitPrice: l.unitPrice })) },
        },
      });
      await this.audit.record(tx, { action: 'purchase_order.created', module: 'procurement', entityType: 'PurchaseOrder', entityId: o.id, after: input });
      return o.id;
    });
    return this.getOrder(id);
  }

  async updateOrder(id: string, input: z.infer<typeof purchaseOrderSchema>) {
    await this.db.run(async (tx) => {
      const o = await tx.purchaseOrder.findFirst({ where: { id } });
      if (!o) throw Errors.notFound('PO_NOT_FOUND', 'Satınalma sifarişi tapılmadı');
      if (o.status !== 'DRAFT') throw Errors.conflict('INVALID_STATUS', 'Yalnız qaralama sifariş dəyişdirilə bilər');
      await this.assertVariants(tx, input.lines);
      await tx.purchaseOrderLine.deleteMany({ where: { purchaseOrderId: id } });
      await tx.purchaseOrder.update({
        where: { id },
        data: {
          supplierId: input.supplierId,
          warehouseId: input.warehouseId,
          orderDate: dateOnly(input.orderDate),
          expectedDate: input.expectedDate ? dateOnly(input.expectedDate) : null,
          note: input.note ?? null,
          totalAmount: this.orderTotal(input.lines),
          lines: { create: input.lines.map((l) => ({ variantId: l.variantId, quantity: l.quantity, unitPrice: l.unitPrice })) },
        },
      });
      await this.audit.record(tx, { action: 'purchase_order.updated', module: 'procurement', entityType: 'PurchaseOrder', entityId: id, after: input });
    });
    return this.getOrder(id);
  }

  async setOrderStatus(id: string, action: 'approve' | 'cancel' | 'close') {
    await this.db.run(async (tx) => {
      const o = await tx.purchaseOrder.findFirst({ where: { id } });
      if (!o) throw Errors.notFound('PO_NOT_FOUND', 'Satınalma sifarişi tapılmadı');
      const allowed = { approve: ['DRAFT'], cancel: ['DRAFT', 'APPROVED'], close: ['PARTIALLY_RECEIVED'] }[action];
      if (!allowed.includes(o.status)) throw Errors.conflict('INVALID_STATUS', 'Bu statusda əməliyyat mümkün deyil');
      const status = { approve: 'APPROVED', cancel: 'CANCELLED', close: 'CLOSED' }[action] as 'APPROVED' | 'CANCELLED' | 'CLOSED';
      await tx.purchaseOrder.update({ where: { id }, data: { status, ...(action === 'approve' ? { approvedById: currentUserId(this.cls) } : {}) } });
      await this.audit.record(tx, { action: `purchase_order.${action}`, module: 'procurement', entityType: 'PurchaseOrder', entityId: id, before: { status: o.status }, after: { status } });
    });
    return this.getOrder(id);
  }

  /** Partial or full receipt: posts a GOODS_RECEIPT at the ordered unit price. Inventory changes only here. */
  async receive(id: string, input: z.infer<typeof receiveSchema>) {
    await this.db.run(async (tx) => {
      const o = await tx.purchaseOrder.findFirst({ where: { id }, include: { lines: true } });
      if (!o) throw Errors.notFound('PO_NOT_FOUND', 'Satınalma sifarişi tapılmadı');
      if (!['APPROVED', 'PARTIALLY_RECEIVED'].includes(o.status)) throw Errors.conflict('INVALID_STATUS', 'Mal yalnız təsdiqlənmiş sifariş üzrə qəbul edilə bilər');
      const lines = input.lines.map((r) => {
        const l = o.lines.find((x) => x.id === r.lineId);
        if (!l) throw Errors.badRequest('INVALID_LINE', 'Sifariş sətri tapılmadı');
        const remaining = dec(l.quantity).minus(dec(l.receivedQty));
        if (dec(r.quantity).gt(remaining)) throw unprocessable('OVER_RECEIPT', `Qəbul miqdarı qalıqdan çoxdur (qalıq ${remaining.toFixed(3)})`);
        return { line: l, qty: dec(r.quantity) };
      });
      await this.stock.postSystemDocument(
        tx,
        this.db.companyId,
        { type: 'GOODS_RECEIPT', warehouseId: o.warehouseId, purchaseOrderId: o.id, reason: `Sifariş ${o.number}` },
        lines.map((x) => ({ warehouseId: o.warehouseId, variantId: x.line.variantId, quantity: x.qty, unitCost: dec(x.line.unitPrice), type: 'RECEIPT' as const })),
      );
      for (const x of lines) await tx.purchaseOrderLine.update({ where: { id: x.line.id }, data: { receivedQty: { increment: x.qty.toFixed(3) } } });
      const after = await tx.purchaseOrderLine.findMany({ where: { purchaseOrderId: id } });
      const complete = after.every((l) => dec(l.receivedQty).gte(dec(l.quantity)));
      await tx.purchaseOrder.update({ where: { id }, data: { status: complete ? 'RECEIVED' : 'PARTIALLY_RECEIVED' } });
      await this.audit.record(tx, { action: 'purchase_order.received', module: 'procurement', entityType: 'PurchaseOrder', entityId: id, after: input });
    });
    return this.getOrder(id);
  }

  // ---------------------------------------------------------------- invoices
  async listInvoices(q: ListQuery) {
    return this.db.run(async (tx) => {
      const where: Prisma.PurchaseInvoiceWhereInput = {
        ...(q.supplierId ? { supplierId: q.supplierId } : {}),
        ...(q.status ? { status: q.status as never } : {}),
        ...(q.q ? { OR: [{ number: { contains: q.q, mode: 'insensitive' } }, { supplierInvoiceNo: { contains: q.q, mode: 'insensitive' } }, { supplier: { name: { contains: q.q, mode: 'insensitive' } } }] } : {}),
      };
      const [total, rows] = await Promise.all([
        tx.purchaseInvoice.count({ where }),
        tx.purchaseInvoice.findMany({ where, orderBy: { createdAt: 'desc' }, ...paging(q), include: { supplier: true, parent: true } }),
      ]);
      return new Paged(
        rows.map((i) => ({
          id: i.id,
          number: i.number,
          supplierInvoiceNo: i.supplierInvoiceNo,
          isReturn: i.isReturn,
          parentNumber: i.parent?.number ?? null,
          status: i.status,
          supplier: { id: i.supplier.id, name: i.supplier.name },
          invoiceDate: isoDate(i.invoiceDate),
          dueDate: isoDate(i.dueDate),
          netAmount: m2(i.netAmount),
          taxAmount: m2(i.taxAmount),
          totalAmount: m2(i.totalAmount),
          paidAmount: m2(i.paidAmount),
        })),
        q.page,
        q.pageSize,
        total,
      );
    });
  }

  async getInvoice(id: string) {
    return this.db.run(async (tx) => {
      const i = await tx.purchaseInvoice.findFirst({
        where: { id },
        include: { supplier: true, purchaseOrder: true, parent: true, returns: true, lines: { include: { variant: { include: { product: { include: { unit: true } } } } } }, stockDocuments: true },
      });
      if (!i) throw Errors.notFound('INVOICE_NOT_FOUND', 'Qaimə tapılmadı');
      return {
        id: i.id,
        number: i.number,
        supplierInvoiceNo: i.supplierInvoiceNo,
        isReturn: i.isReturn,
        status: i.status,
        supplier: { id: i.supplier.id, name: i.supplier.name },
        purchaseOrder: i.purchaseOrder ? { id: i.purchaseOrder.id, number: i.purchaseOrder.number } : null,
        parent: i.parent ? { id: i.parent.id, number: i.parent.number } : null,
        returns: i.returns.map((r) => ({ id: r.id, number: r.number, totalAmount: m2(r.totalAmount) })),
        warehouseId: i.warehouseId,
        invoiceDate: isoDate(i.invoiceDate),
        dueDate: isoDate(i.dueDate),
        netAmount: m2(i.netAmount),
        taxAmount: m2(i.taxAmount),
        totalAmount: m2(i.totalAmount),
        paidAmount: m2(i.paidAmount),
        stockDocuments: i.stockDocuments.map((d) => ({ id: d.id, number: d.number, type: d.type })),
        lines: i.lines.map((l) => ({
          id: l.id,
          variantId: l.variantId,
          name: variantLabel(l.variant),
          unit: l.variant.product.unit.code,
          quantity: q3(l.quantity),
          unitPrice: p4(l.unitPrice),
          netAmount: m2(l.netAmount),
          taxRate: dec(l.taxRate).toFixed(2),
          taxAmount: m2(l.taxAmount),
          totalAmount: m2(l.totalAmount),
        })),
      };
    });
  }

  /** Purchase prices are entered VAT-exclusive; input VAT is added from the product's approved VAT rate (assumption, Q-A-6). */
  private async priceLines(tx: Tx, lines: LineIn[]) {
    const variants = await this.assertVariants(tx, lines);
    const cats = [...variants.values()].map((v) => v.product.taxCategoryId);
    const rates = await this.tax.require(tx, cats, new Map([...variants.values()].map((v) => [v.product.taxCategoryId, v.product.name])));
    return lines.map((l) => {
      const v = variants.get(l.variantId)!;
      const r = rates.get(v.product.taxCategoryId)!;
      const rate = r.kind === 'VAT' ? dec(r.rate) : new D(0);
      const net = roundMoney(dec(l.quantity).mul(dec(l.unitPrice)));
      const tax = roundMoney(net.mul(rate).div(100));
      return { variantId: l.variantId, quantity: l.quantity, unitPrice: l.unitPrice, netAmount: net.toFixed(2), taxRateId: r.id, taxRate: rate.toFixed(4), taxAmount: tax.toFixed(2), totalAmount: net.plus(tax).toFixed(2) };
    });
  }

  async createInvoice(input: z.infer<typeof purchaseInvoiceSchema>) {
    const id = await this.db.run(async (tx) => {
      if (!(await tx.supplier.findFirst({ where: { id: input.supplierId } }))) throw Errors.badRequest('INVALID_SUPPLIER', 'Təchizatçı tapılmadı');
      if (input.purchaseOrderId) {
        const po = await tx.purchaseOrder.findFirst({ where: { id: input.purchaseOrderId } });
        if (!po || po.supplierId !== input.supplierId) throw Errors.badRequest('INVALID_PO', 'Sifariş bu təchizatçıya aid deyil');
      }
      if (input.warehouseId && input.purchaseOrderId) throw Errors.badRequest('WAREHOUSE_WITH_PO', 'Sifarişli qaimədə mal sifariş üzrə qəbul edilir; anbar seçməyin');
      const lines = await this.priceLines(tx, input.lines);
      const sum = (k: 'netAmount' | 'taxAmount' | 'totalAmount') => lines.reduce((a, l) => a.plus(l[k]), new D(0)).toFixed(2);
      const inv = await tx.purchaseInvoice.create({
        data: {
          companyId: this.db.companyId,
          number: await nextNumber(tx, this.db.companyId, 'PURCHASE_INVOICE', 'PI'),
          supplierInvoiceNo: input.supplierInvoiceNo ?? null,
          supplierId: input.supplierId,
          purchaseOrderId: input.purchaseOrderId ?? null,
          warehouseId: input.warehouseId ?? null,
          invoiceDate: dateOnly(input.invoiceDate),
          dueDate: input.dueDate ? dateOnly(input.dueDate) : null,
          netAmount: sum('netAmount'),
          taxAmount: sum('taxAmount'),
          totalAmount: sum('totalAmount'),
          createdById: currentUserId(this.cls),
          lines: { create: lines },
        },
      });
      await this.audit.record(tx, { action: 'purchase_invoice.created', module: 'procurement', entityType: 'PurchaseInvoice', entityId: inv.id, after: input });
      return inv.id;
    });
    return this.getInvoice(id);
  }

  async postInvoice(id: string) {
    await this.db.run(async (tx) => {
      const inv = await tx.purchaseInvoice.findFirst({ where: { id }, include: { lines: true } });
      if (!inv) throw Errors.notFound('INVOICE_NOT_FOUND', 'Qaimə tapılmadı');
      if (inv.status !== 'DRAFT') throw Errors.conflict('INVALID_STATUS', 'Yalnız qaralama qaimə keçirilə bilər');
      if (inv.warehouseId) {
        await this.stock.postSystemDocument(
          tx,
          this.db.companyId,
          { type: 'GOODS_RECEIPT', warehouseId: inv.warehouseId, purchaseInvoiceId: inv.id, reason: `Qaimə ${inv.number}` },
          inv.lines.map((l) => ({ warehouseId: inv.warehouseId!, variantId: l.variantId, quantity: dec(l.quantity), unitCost: dec(l.unitPrice), type: 'RECEIPT' as const })),
        );
      }
      await tx.purchaseInvoice.update({ where: { id }, data: { status: 'POSTED' } });
      await this.audit.record(tx, { action: 'purchase_invoice.posted', module: 'procurement', entityType: 'PurchaseInvoice', entityId: id, after: { number: inv.number, total: m2(inv.totalAmount) } });
    });
    return this.getInvoice(id);
  }

  /** Supplier return: posted credit note + stock issue (PURCHASE_RETURN) from the chosen warehouse. */
  async returnInvoice(id: string, input: z.infer<typeof purchaseReturnSchema>) {
    const returnId = await this.db.run(async (tx) => {
      const inv = await tx.purchaseInvoice.findFirst({ where: { id }, include: { lines: true, returns: { include: { lines: true } } } });
      if (!inv) throw Errors.notFound('INVOICE_NOT_FOUND', 'Qaimə tapılmadı');
      if (inv.status !== 'POSTED' || inv.isReturn) throw Errors.conflict('INVALID_STATUS', 'Qaytarma yalnız keçirilmiş alış qaiməsi üzrə mümkündür');
      if (!(await tx.warehouse.findFirst({ where: { id: input.warehouseId } }))) throw Errors.badRequest('INVALID_WAREHOUSE', 'Anbar tapılmadı');
      const lines = input.lines.map((r) => {
        const orig = inv.lines.find((l) => l.variantId === r.variantId);
        if (!orig) throw Errors.badRequest('NOT_ON_INVOICE', 'Məhsul bu qaimədə yoxdur');
        const bought = inv.lines.filter((l) => l.variantId === r.variantId).reduce((a, l) => a.plus(dec(l.quantity)), new D(0));
        const returned = inv.returns.filter((x) => x.status === 'POSTED').flatMap((x) => x.lines).filter((l) => l.variantId === r.variantId).reduce((a, l) => a.plus(dec(l.quantity)), new D(0));
        if (dec(r.quantity).gt(bought.minus(returned))) throw unprocessable('RETURN_EXCEEDS', `Qaytarıla bilən miqdar ${bought.minus(returned).toFixed(3)}-dir`);
        const net = roundMoney(dec(r.quantity).mul(dec(orig.unitPrice)));
        const tax = roundMoney(net.mul(dec(orig.taxRate)).div(100));
        return { variantId: r.variantId, quantity: r.quantity, unitPrice: p4(orig.unitPrice), netAmount: net.toFixed(2), taxRateId: orig.taxRateId, taxRate: dec(orig.taxRate).toFixed(4), taxAmount: tax.toFixed(2), totalAmount: net.plus(tax).toFixed(2) };
      });
      const sum = (k: 'netAmount' | 'taxAmount' | 'totalAmount') => lines.reduce((a, l) => a.plus(l[k]), new D(0)).toFixed(2);
      const ret = await tx.purchaseInvoice.create({
        data: {
          companyId: this.db.companyId,
          number: await nextNumber(tx, this.db.companyId, 'PURCHASE_RETURN', 'PR'),
          supplierId: inv.supplierId,
          isReturn: true,
          parentInvoiceId: inv.id,
          warehouseId: input.warehouseId,
          status: 'POSTED',
          invoiceDate: new Date(),
          netAmount: sum('netAmount'),
          taxAmount: sum('taxAmount'),
          totalAmount: sum('totalAmount'),
          createdById: currentUserId(this.cls),
          lines: { create: lines },
        },
      });
      await this.stock.postSystemDocument(
        tx,
        this.db.companyId,
        { type: 'SUPPLIER_RETURN', warehouseId: input.warehouseId, purchaseInvoiceId: ret.id, reason: input.reason ?? `Qaytarma ${inv.number}` },
        input.lines.map((l) => ({ warehouseId: input.warehouseId, variantId: l.variantId, quantity: dec(l.quantity).neg(), type: 'PURCHASE_RETURN' as const })),
      );
      await this.audit.record(tx, { action: 'purchase_invoice.returned', module: 'procurement', entityType: 'PurchaseInvoice', entityId: ret.id, after: { original: inv.number, ...input } });
      return ret.id;
    });
    return this.getInvoice(returnId);
  }
}

@Controller()
export class ProcurementController {
  constructor(private readonly p: ProcurementService) {}

  @Get('purchase-orders')
  @RequirePermissions('procurement.read')
  orders(@Query(new ZodPipe(listQuery)) q: ListQuery) {
    return this.p.listOrders(q);
  }

  @Get('purchase-orders/:id')
  @RequirePermissions('procurement.read')
  order(@Param('id', new ParseUUIDPipe()) id: string) {
    return this.p.getOrder(id);
  }

  @Post('purchase-orders')
  @RequirePermissions('procurement.create')
  createOrder(@Body(new ZodPipe(purchaseOrderSchema)) body: z.infer<typeof purchaseOrderSchema>) {
    return this.p.createOrder(body);
  }

  @Patch('purchase-orders/:id')
  @RequirePermissions('procurement.create')
  updateOrder(@Param('id', new ParseUUIDPipe()) id: string, @Body(new ZodPipe(purchaseOrderSchema)) body: z.infer<typeof purchaseOrderSchema>) {
    return this.p.updateOrder(id, body);
  }

  @Post('purchase-orders/:id/approve')
  @RequirePermissions('procurement.approve')
  approve(@Param('id', new ParseUUIDPipe()) id: string) {
    return this.p.setOrderStatus(id, 'approve');
  }

  @Post('purchase-orders/:id/cancel')
  @RequirePermissions('procurement.create')
  cancel(@Param('id', new ParseUUIDPipe()) id: string) {
    return this.p.setOrderStatus(id, 'cancel');
  }

  @Post('purchase-orders/:id/close')
  @RequirePermissions('procurement.approve')
  close(@Param('id', new ParseUUIDPipe()) id: string) {
    return this.p.setOrderStatus(id, 'close');
  }

  @Post('purchase-orders/:id/receive')
  @RequirePermissions('inventory.receive')
  receive(@Param('id', new ParseUUIDPipe()) id: string, @Body(new ZodPipe(receiveSchema)) body: z.infer<typeof receiveSchema>) {
    return this.p.receive(id, body);
  }

  @Get('purchase-invoices')
  @RequirePermissions('procurement.read')
  invoices(@Query(new ZodPipe(listQuery)) q: ListQuery) {
    return this.p.listInvoices(q);
  }

  @Get('purchase-invoices/:id')
  @RequirePermissions('procurement.read')
  invoice(@Param('id', new ParseUUIDPipe()) id: string) {
    return this.p.getInvoice(id);
  }

  @Post('purchase-invoices')
  @RequirePermissions('procurement.invoice')
  createInvoice(@Body(new ZodPipe(purchaseInvoiceSchema)) body: z.infer<typeof purchaseInvoiceSchema>) {
    return this.p.createInvoice(body);
  }

  @Post('purchase-invoices/:id/post')
  @RequirePermissions('procurement.invoice')
  postInvoice(@Param('id', new ParseUUIDPipe()) id: string) {
    return this.p.postInvoice(id);
  }

  @Post('purchase-invoices/:id/returns')
  @RequirePermissions('procurement.invoice', 'inventory.issue')
  returnInvoice(@Param('id', new ParseUUIDPipe()) id: string, @Body(new ZodPipe(purchaseReturnSchema)) body: z.infer<typeof purchaseReturnSchema>) {
    return this.p.returnInvoice(id, body);
  }
}

@Module({ imports: [InventoryModule, TaxModule], controllers: [ProcurementController], providers: [ProcurementService] })
export class ProcurementModule {}
