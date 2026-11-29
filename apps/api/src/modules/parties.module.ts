import { Body, Controller, Get, Injectable, Module, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { ClsService } from 'nestjs-cls';
import { z } from 'zod';
import { customerSchema, partyPaymentSchema, supplierSchema } from '@birkassa/contracts';
import { D, type DecimalValue } from '@birkassa/money';
import { AuditService } from '../audit/audit.service';
import type { AppCls } from '../common/context';
import { RequirePermissions } from '../common/decorators';
import { Paged } from '../common/envelope';
import { Errors } from '../common/errors';
import { ZodPipe } from '../common/zod.pipe';
import type { Tx } from '../prisma/prisma.service';
import { TenantDb } from '../prisma/tenant-db.service';
import { addCashTx } from './cash.module';
import { currentUserId, dec, isoDate, m2, m2n, mapUnique, paging, unprocessable } from './shared';

const listQuery = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(200).default(50),
  q: z.string().trim().max(100).optional(),
  debtOnly: z.coerce.boolean().default(false),
});
type ListQuery = z.infer<typeof listQuery>;

/** Supplier payable = opening + posted invoices − posted returns − outgoing payments. */
export async function supplierBalances(tx: Tx, ids: string[]): Promise<Map<string, DecimalValue>> {
  const [sup, inv, pay] = await Promise.all([
    tx.supplier.findMany({ where: { id: { in: ids } }, select: { id: true, openingBalance: true } }),
    tx.purchaseInvoice.groupBy({ by: ['supplierId', 'isReturn'], where: { supplierId: { in: ids }, status: 'POSTED' }, _sum: { totalAmount: true } }),
    tx.payment.groupBy({ by: ['supplierId'], where: { supplierId: { in: ids }, direction: 'OUTGOING', status: 'POSTED' }, _sum: { amount: true } }),
  ]);
  const map = new Map(sup.map((s) => [s.id, dec(s.openingBalance)]));
  for (const r of inv) map.set(r.supplierId, map.get(r.supplierId)!.plus(r.isReturn ? dec(r._sum.totalAmount).neg() : dec(r._sum.totalAmount)));
  for (const r of pay) if (r.supplierId) map.set(r.supplierId, map.get(r.supplierId)!.minus(dec(r._sum.amount)));
  return map;
}

/** Customer receivable = opening + credit sales − credit refunds − customer payments. */
export async function customerBalances(tx: Tx, ids: string[]): Promise<Map<string, DecimalValue>> {
  const [cus, rows] = await Promise.all([
    tx.customer.findMany({ where: { id: { in: ids } }, select: { id: true, openingBalance: true } }),
    tx.payment.groupBy({ by: ['customerId', 'method', 'direction'], where: { customerId: { in: ids }, status: 'POSTED' }, _sum: { amount: true } }),
  ]);
  const map = new Map(cus.map((c) => [c.id, dec(c.openingBalance)]));
  for (const r of rows) {
    if (!r.customerId) continue;
    const a = dec(r._sum.amount);
    const cur = map.get(r.customerId)!;
    if (r.method === 'CREDIT') map.set(r.customerId, r.direction === 'INCOMING' ? cur.plus(a) : cur.minus(a));
    else if (r.direction === 'INCOMING') map.set(r.customerId, cur.minus(a));
  }
  return map;
}

@Injectable()
export class PartiesService {
  constructor(
    private readonly db: TenantDb,
    private readonly audit: AuditService,
    private readonly cls: ClsService<AppCls>,
  ) {}

  private search(q?: string) {
    return q
      ? { OR: [{ name: { contains: q, mode: 'insensitive' as const } }, { code: { contains: q, mode: 'insensitive' as const } }, { voen: { startsWith: q } }, { phone: { contains: q } }] }
      : {};
  }

  async listSuppliers(q: ListQuery) {
    return this.db.run(async (tx) => {
      const where: Prisma.SupplierWhereInput = this.search(q.q);
      const all = await tx.supplier.findMany({ where, orderBy: { name: 'asc' } });
      const bal = await supplierBalances(tx, all.map((s) => s.id));
      const rows = all.map((s) => ({ ...supplierDto(s), balance: bal.get(s.id)!.toFixed(2) })).filter((s) => !q.debtOnly || Number(s.balance) > 0);
      return new Paged(rows.slice((q.page - 1) * q.pageSize, q.page * q.pageSize), q.page, q.pageSize, rows.length);
    });
  }

  async listCustomers(q: ListQuery) {
    return this.db.run(async (tx) => {
      const where: Prisma.CustomerWhereInput = this.search(q.q);
      const all = await tx.customer.findMany({ where, orderBy: { name: 'asc' } });
      const bal = await customerBalances(tx, all.map((c) => c.id));
      const rows = all.map((c) => ({ ...customerDto(c), balance: bal.get(c.id)!.toFixed(2) })).filter((c) => !q.debtOnly || Number(c.balance) > 0);
      return new Paged(rows.slice((q.page - 1) * q.pageSize, q.page * q.pageSize), q.page, q.pageSize, rows.length);
    });
  }

  saveSupplier(id: string | null, input: Partial<z.infer<typeof supplierSchema>>) {
    return mapUnique(
      () =>
        this.db.run(async (tx) => {
          const before = id ? await tx.supplier.findFirst({ where: { id } }) : null;
          if (id && !before) throw Errors.notFound('SUPPLIER_NOT_FOUND', 'Təchizatçı tapılmadı');
          const data = { ...input, openingBalance: input.openingBalance };
          const s = before
            ? await tx.supplier.update({ where: { id: before.id }, data })
            : await tx.supplier.create({ data: { ...(data as z.infer<typeof supplierSchema>), companyId: this.db.companyId } });
          await this.audit.record(tx, { action: before ? 'supplier.updated' : 'supplier.created', module: 'suppliers', entityType: 'Supplier', entityId: s.id, before: before ? supplierDto(before) : undefined, after: supplierDto(s) });
          return supplierDto(s);
        }),
      'SUPPLIER_CODE_EXISTS',
      'Bu kodla təchizatçı artıq mövcuddur',
    );
  }

  saveCustomer(id: string | null, input: Partial<z.infer<typeof customerSchema>>) {
    if (input.creditLimit !== undefined && !this.cls.get('permissions')?.has('customers.credit_limit') && input.creditLimit !== null) {
      throw Errors.forbidden('FORBIDDEN_PERMISSION', 'Kredit limitini dəyişmək üçün icazəniz yoxdur (customers.credit_limit)');
    }
    return mapUnique(
      () =>
        this.db.run(async (tx) => {
          const before = id ? await tx.customer.findFirst({ where: { id } }) : null;
          if (id && !before) throw Errors.notFound('CUSTOMER_NOT_FOUND', 'Müştəri tapılmadı');
          const c = before
            ? await tx.customer.update({ where: { id: before.id }, data: input })
            : await tx.customer.create({ data: { ...(input as z.infer<typeof customerSchema>), companyId: this.db.companyId } });
          await this.audit.record(tx, { action: before ? 'customer.updated' : 'customer.created', module: 'customers', entityType: 'Customer', entityId: c.id, before: before ? customerDto(before) : undefined, after: customerDto(c) });
          return customerDto(c);
        }),
      'CUSTOMER_CODE_EXISTS',
      'Bu kodla müştəri artıq mövcuddur',
    );
  }

  /** Chronological statement with running balance. */
  async supplierStatement(id: string) {
    return this.db.run(async (tx) => {
      const s = await tx.supplier.findFirst({ where: { id } });
      if (!s) throw Errors.notFound('SUPPLIER_NOT_FOUND', 'Təchizatçı tapılmadı');
      const [invoices, payments] = await Promise.all([
        tx.purchaseInvoice.findMany({ where: { supplierId: id, status: 'POSTED' } }),
        tx.payment.findMany({ where: { supplierId: id, direction: 'OUTGOING', status: 'POSTED' } }),
      ]);
      const entries = [
        ...invoices.map((i) => ({ date: i.invoiceDate, type: i.isReturn ? 'RETURN' : 'INVOICE', reference: i.number, amount: i.isReturn ? dec(i.totalAmount).neg() : dec(i.totalAmount) })),
        ...payments.map((p) => ({ date: p.paidAt, type: 'PAYMENT', reference: p.method, amount: dec(p.amount).neg() })),
      ];
      return statement(supplierDto(s), dec(s.openingBalance), entries);
    });
  }

  async customerStatement(id: string) {
    return this.db.run(async (tx) => {
      const c = await tx.customer.findFirst({ where: { id } });
      if (!c) throw Errors.notFound('CUSTOMER_NOT_FOUND', 'Müştəri tapılmadı');
      const payments = await tx.payment.findMany({ where: { customerId: id, status: 'POSTED' }, include: { sale: { select: { number: true } } } });
      const entries = payments
        .filter((p) => p.method === 'CREDIT' || p.direction === 'INCOMING')
        .map((p) => ({
          date: p.paidAt,
          type: p.method === 'CREDIT' ? (p.direction === 'INCOMING' ? 'CREDIT_SALE' : 'CREDIT_REFUND') : 'PAYMENT',
          reference: p.sale?.number ?? p.method,
          amount: p.method === 'CREDIT' && p.direction === 'INCOMING' ? dec(p.amount) : dec(p.amount).neg(),
        }));
      return statement(customerDto(c), dec(c.openingBalance), entries);
    });
  }

  supplierPayment(id: string, input: z.infer<typeof partyPaymentSchema>) {
    return this.db.run(async (tx) => {
      const s = await tx.supplier.findFirst({ where: { id } });
      if (!s) throw Errors.notFound('SUPPLIER_NOT_FOUND', 'Təchizatçı tapılmadı');
      const amount = dec(input.amount);
      if (input.purchaseInvoiceId) {
        const inv = await tx.purchaseInvoice.findFirst({ where: { id: input.purchaseInvoiceId, supplierId: id } });
        if (!inv || inv.status !== 'POSTED' || inv.isReturn) throw Errors.badRequest('INVALID_INVOICE', 'Keçirilmiş alış qaiməsi tapılmadı');
        const remaining = dec(inv.totalAmount).minus(dec(inv.paidAmount));
        if (amount.gt(remaining)) throw unprocessable('OVERPAYMENT', `Qaimə üzrə qalıq borc ${remaining.toFixed(2)} ₼-dir`);
        await tx.purchaseInvoice.update({ where: { id: inv.id }, data: { paidAmount: { increment: amount.toFixed(2) } } });
      }
      const userId = currentUserId(this.cls);
      const p = await tx.payment.create({
        data: { companyId: this.db.companyId, direction: 'OUTGOING', method: input.method, amount: amount.toFixed(2), supplierId: id, purchaseInvoiceId: input.purchaseInvoiceId ?? null, cashAccountId: input.cashAccountId, paidAt: new Date(), createdById: userId },
      });
      await addCashTx(tx, { companyId: this.db.companyId, cashAccountId: input.cashAccountId, type: 'SUPPLIER_PAYMENT', amount: amount.neg(), sourceType: 'SUPPLIER', sourceId: id, paymentId: p.id, userId, note: input.note });
      await this.audit.record(tx, { action: 'supplier.payment', module: 'payments', entityType: 'Payment', entityId: p.id, after: { supplier: s.name, ...input } });
      return { id: p.id, amount: m2(p.amount) };
    });
  }

  customerPayment(id: string, input: z.infer<typeof partyPaymentSchema>) {
    return this.db.run(async (tx) => {
      const c = await tx.customer.findFirst({ where: { id } });
      if (!c) throw Errors.notFound('CUSTOMER_NOT_FOUND', 'Müştəri tapılmadı');
      const amount = dec(input.amount);
      const userId = currentUserId(this.cls);
      const p = await tx.payment.create({
        data: { companyId: this.db.companyId, direction: 'INCOMING', method: input.method, amount: amount.toFixed(2), customerId: id, cashAccountId: input.cashAccountId, paidAt: new Date(), createdById: userId },
      });
      await addCashTx(tx, { companyId: this.db.companyId, cashAccountId: input.cashAccountId, type: 'CUSTOMER_PAYMENT', amount, sourceType: 'CUSTOMER', sourceId: id, paymentId: p.id, userId, note: input.note });
      await this.audit.record(tx, { action: 'customer.payment', module: 'payments', entityType: 'Payment', entityId: p.id, after: { customer: c.name, ...input } });
      return { id: p.id, amount: m2(p.amount) };
    });
  }
}

function statement<T>(party: T, opening: DecimalValue, entries: Array<{ date: Date; type: string; reference: string; amount: DecimalValue }>) {
  let running = opening;
  const rows = entries
    .sort((a, b) => a.date.getTime() - b.date.getTime())
    .map((e) => {
      running = running.plus(e.amount);
      return { date: e.date.toISOString(), type: e.type, reference: e.reference, amount: e.amount.toFixed(2), balance: running.toFixed(2) };
    });
  return { party, openingBalance: opening.toFixed(2), entries: rows, closingBalance: running.toFixed(2) };
}

type SupplierRow = Prisma.SupplierGetPayload<object>;
type CustomerRow = Prisma.CustomerGetPayload<object>;
const supplierDto = (s: SupplierRow) => ({
  id: s.id,
  code: s.code,
  name: s.name,
  voen: s.voen,
  contactPerson: s.contactPerson,
  phone: s.phone,
  email: s.email,
  address: s.address,
  paymentTermDays: s.paymentTermDays,
  openingBalance: m2(s.openingBalance),
  status: s.status,
});
const customerDto = (c: CustomerRow) => ({
  id: c.id,
  code: c.code,
  type: c.type,
  name: c.name,
  voen: c.voen,
  phone: c.phone,
  email: c.email,
  address: c.address,
  creditLimit: m2n(c.creditLimit),
  openingBalance: m2(c.openingBalance),
  status: c.status,
  createdAt: isoDate(c.createdAt),
});

@Controller()
export class PartiesController {
  constructor(private readonly parties: PartiesService) {}

  @Get('suppliers')
  @RequirePermissions('suppliers.read')
  suppliers(@Query(new ZodPipe(listQuery)) q: ListQuery) {
    return this.parties.listSuppliers(q);
  }

  @Post('suppliers')
  @RequirePermissions('suppliers.manage')
  createSupplier(@Body(new ZodPipe(supplierSchema)) body: z.infer<typeof supplierSchema>) {
    return this.parties.saveSupplier(null, body);
  }

  @Patch('suppliers/:id')
  @RequirePermissions('suppliers.manage')
  updateSupplier(@Param('id', new ParseUUIDPipe()) id: string, @Body(new ZodPipe(supplierSchema.partial())) body: Partial<z.infer<typeof supplierSchema>>) {
    return this.parties.saveSupplier(id, body);
  }

  @Get('suppliers/:id/statement')
  @RequirePermissions('suppliers.read')
  supplierStatement(@Param('id', new ParseUUIDPipe()) id: string) {
    return this.parties.supplierStatement(id);
  }

  @Post('suppliers/:id/payments')
  @RequirePermissions('payments.create')
  supplierPayment(@Param('id', new ParseUUIDPipe()) id: string, @Body(new ZodPipe(partyPaymentSchema)) body: z.infer<typeof partyPaymentSchema>) {
    return this.parties.supplierPayment(id, body);
  }

  @Get('customers')
  @RequirePermissions('customers.read')
  customers(@Query(new ZodPipe(listQuery)) q: ListQuery) {
    return this.parties.listCustomers(q);
  }

  @Post('customers')
  @RequirePermissions('customers.manage')
  createCustomer(@Body(new ZodPipe(customerSchema)) body: z.infer<typeof customerSchema>) {
    return this.parties.saveCustomer(null, body);
  }

  @Patch('customers/:id')
  @RequirePermissions('customers.manage')
  updateCustomer(@Param('id', new ParseUUIDPipe()) id: string, @Body(new ZodPipe(customerSchema.partial())) body: Partial<z.infer<typeof customerSchema>>) {
    return this.parties.saveCustomer(id, body);
  }

  @Get('customers/:id/statement')
  @RequirePermissions('customers.read')
  customerStatement(@Param('id', new ParseUUIDPipe()) id: string) {
    return this.parties.customerStatement(id);
  }

  @Post('customers/:id/payments')
  @RequirePermissions('payments.create')
  customerPayment(@Param('id', new ParseUUIDPipe()) id: string, @Body(new ZodPipe(partyPaymentSchema)) body: z.infer<typeof partyPaymentSchema>) {
    return this.parties.customerPayment(id, body);
  }
}

@Module({ controllers: [PartiesController], providers: [PartiesService] })
export class PartiesModule {}

