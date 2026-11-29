import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import { PrismaClient } from '@prisma/client';
import request from 'supertest';
import type { Server } from 'node:http';
import { randomUUID } from 'node:crypto';
import { AppModule } from '../src/app.module';
import { hashPassword } from '../src/auth/password';
import { configureApp } from '../src/bootstrap';
import { seedSystemData, systemRoleId } from '../prisma/seed-core';

/** End-to-end business flow for phases 3–5 against a real PostgreSQL (RLS, locks, triggers active). */
const PASSWORD = 'Erp-Test-Password-1!';
let app: NestExpressApplication;
let http: Server;
let admin: PrismaClient;
let token = '';
const ids = {} as { [k: string]: string };

async function companyWithOwner(email: string, name: string, costing: 'WEIGHTED_AVERAGE' | 'FIFO') {
  const company = await admin.company.create({ data: { name, legalName: `${name} MMC`, costingMethod: costing } });
  const branch = await admin.branch.create({ data: { companyId: company.id, code: 'MAIN', name: 'Əsas' } });
  const user = await admin.user.create({ data: { email, fullName: 'ERP Owner', passwordHash: await hashPassword(PASSWORD, process.env.PASSWORD_PEPPER!), status: 'ACTIVE' } });
  const m = await admin.userCompany.create({ data: { userId: user.id, companyId: company.id } });
  await admin.userRoleAssignment.create({ data: { userCompanyId: m.id, roleId: await systemRoleId(admin, 'company_owner'), branchId: null } });
  return { companyId: company.id, branchId: branch.id };
}

async function loginAs(email: string) {
  const r = await request(http).post('/api/v1/auth/login').send({ email, password: PASSWORD });
  expect(r.status).toBe(200);
  return r.body.data.accessToken as string;
}

let company = '';
const call = (method: 'get' | 'post' | 'patch', path: string, body?: object, headers: Record<string, string> = {}) => {
  let req = request(http)[method](`/api/v1${path}`).set('Authorization', `Bearer ${token}`).set('X-Company-Id', company);
  for (const [k, v] of Object.entries(headers)) req = req.set(k, v);
  return body ? req.send(body) : req;
};
const ok = async (p: request.Test, status = [200, 201]) => {
  const r = await p;
  if (!status.includes(r.status)) throw new Error(`${r.status} ${JSON.stringify(r.body)}`);
  return r.body.data;
};
const checkout = (body: object, key = randomUUID()) => call('post', '/pos/checkout', body, { 'Idempotency-Key': key });
const stockOf = async (variantId: string | undefined) => (await admin.stockBalance.findFirst({ where: { variantId: variantId!, warehouseId: ids.wh! } }))?.quantity.toString() ?? '0';

beforeAll(async () => {
  admin = new PrismaClient({ datasources: { db: { url: process.env.TEST_ADMIN_DATABASE_URL } } });
  await seedSystemData(admin);
  const c = await companyWithOwner('erp-owner@test.az', 'ERP Company', 'WEIGHTED_AVERAGE');
  company = c.companyId;
  ids.branch = c.branchId;
  const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
  app = moduleRef.createNestApplication<NestExpressApplication>({ logger: false });
  configureApp(app);
  await app.init();
  http = app.getHttpServer() as Server;
  token = await loginAs('erp-owner@test.az');
});

afterAll(async () => {
  await app?.close();
  await admin?.$disconnect();
});

describe('phase 3 — catalog & tax', () => {
  it('sets up tax, units, warehouse, products', async () => {
    const cat = await ok(call('post', '/tax/categories', { code: 'VAT18', name: 'ƏDV 18%' }));
    ids.taxCat = cat.id;
    const rate = await ok(call('post', `/tax/categories/${cat.id}/rates`, { kind: 'VAT', name: 'ƏDV 18%', rate: '18', fiscalTaxCode: '4', validFrom: '2026-01-01' }));
    ids.rate = rate.id;
    expect(rate.approved).toBe(false);
    const bad = await call('post', `/tax/categories/${cat.id}/rates`, { kind: 'VAT', name: 'x', rate: '18', fiscalTaxCode: '7', validFrom: '2026-01-01' });
    expect(bad.status).toBe(400);

    const units = await ok(call('get', '/units'));
    ids.pcs = units.find((u: { code: string }) => u.code === 'pcs').id;
    ids.kg = units.find((u: { code: string }) => u.code === 'kg').id;
    ids.wh = (await ok(call('post', '/warehouses', { branchId: ids.branch, code: 'WH1', name: 'Anbar 1' }))).id;
    ids.wh2 = (await ok(call('post', '/warehouses', { branchId: ids.branch, code: 'WH2', name: 'Anbar 2' }))).id;

    const p = await ok(call('post', '/products', { sku: 'COLA', name: 'Kola 1 L', unitId: ids.pcs, taxCategoryId: cat.id, salePrice: '2.36', purchasePrice: '1.50', barcodes: ['4761111111111'] }));
    ids.cola = p.variants[0].id;
    const dup = await call('post', '/products', { sku: 'COLA2', name: 'X', unitId: ids.pcs, taxCategoryId: cat.id, salePrice: '1', barcodes: ['4761111111111'] });
    expect(dup.status).toBe(409);
    expect(dup.body.error.code).toBe('BARCODE_EXISTS');
    ids.apple = (await ok(call('post', '/products', { sku: 'ALMA', name: 'Alma', unitId: ids.kg, taxCategoryId: cat.id, salePrice: '2.50' }))).variants[0].id;
    ids.service = (await ok(call('post', '/products', { type: 'SERVICE', sku: 'SRV', name: 'Quraşdırma', unitId: ids.pcs, taxCategoryId: cat.id, salePrice: '10' }))).variants[0].id;
    ids.last = (await ok(call('post', '/products', { sku: 'LAST', name: 'Son ədəd', unitId: ids.pcs, taxCategoryId: cat.id, salePrice: '5' }))).variants[0].id;
    const cat2 = await ok(call('post', '/tax/categories', { code: 'PENDING', name: 'Təsdiqlənməmiş' }));
    await ok(call('post', `/tax/categories/${cat2.id}/rates`, { kind: 'VAT', name: 'Təsdiqsiz', rate: '18', validFrom: '2026-01-01' }));
    ids.notax = (await ok(call('post', '/products', { type: 'SERVICE', sku: 'NOTAX', name: 'Vergisiz', unitId: ids.pcs, taxCategoryId: cat2.id, salePrice: '1' }))).variants[0].id;
  });

  it('records price history on price change and finds items by barcode', async () => {
    const product = await admin.productVariant.findUniqueOrThrow({ where: { id: ids.cola } });
    await ok(call('patch', `/products/${product.productId}`, { salePrice: '2.50' }));
    expect(await admin.priceHistory.count({ where: { variantId: ids.cola } })).toBe(1);
    await ok(call('patch', `/products/${product.productId}`, { salePrice: '2.36' }));
    const found = await ok(call('get', '/products/lookup?code=4761111111111'));
    expect(found.variantId).toBe(ids.cola);
  });

  it('imports products from CSV atomically', async () => {
    const bad = await call('post', '/products/import', { csv: 'sku;name;salePrice;taxCategory\nIMP1;Import 1;1.00;VAT18\nIMP2;Import 2;abc;VAT18' });
    expect(bad.status).toBe(422);
    expect(await admin.product.count({ where: { sku: 'IMP1' } })).toBe(0);
    const good = await ok(call('post', '/products/import', { csv: 'sku;name;salePrice;taxCategory;barcode\nIMP1;Import 1;1.00;VAT18;4769999000001\nIMP2;Import 2;2,50;VAT18;' }));
    expect(good).toEqual({ created: 2, updated: 0 });
  });
});

describe('phase 4 — inventory & procurement', () => {
  it('receives goods and values them at weighted average', async () => {
    for (const [qty, cost] of [['10', '2.00'], ['10', '3.00']]) {
      const doc = await ok(call('post', '/stock-documents', { type: 'GOODS_RECEIPT', warehouseId: ids.wh, documentDate: '2026-11-30', lines: [{ variantId: ids.cola, quantity: qty, unitCost: cost }] }));
      expect(doc.status).toBe('DRAFT');
      await ok(call('post', `/stock-documents/${doc.id}/post`));
    }
    const bal = await admin.stockBalance.findFirstOrThrow({ where: { variantId: ids.cola, warehouseId: ids.wh } });
    expect(bal.quantity.toString()).toBe('20');
    expect(bal.avgCost.toFixed(2)).toBe('2.50');
    const apple = await ok(call('post', '/stock-documents', { type: 'GOODS_RECEIPT', warehouseId: ids.wh, documentDate: '2026-11-30', lines: [{ variantId: ids.apple, quantity: '5.500', unitCost: '1.20' }, { variantId: ids.last, quantity: '1', unitCost: '3' }] }));
    await ok(call('post', `/stock-documents/${apple.id}/post`));
  });

  it('refuses to issue more than on hand and to stock a service', async () => {
    const doc = await ok(call('post', '/stock-documents', { type: 'WRITE_OFF', warehouseId: ids.wh, documentDate: '2026-11-30', lines: [{ variantId: ids.cola, quantity: '999' }] }));
    const r = await call('post', `/stock-documents/${doc.id}/post`);
    expect(r.status).toBe(422);
    expect(r.body.error.code).toBe('STOCK_INSUFFICIENT');
    const svc = await ok(call('post', '/stock-documents', { type: 'GOODS_RECEIPT', warehouseId: ids.wh, documentDate: '2026-11-30', lines: [{ variantId: ids.service, quantity: '1', unitCost: '1' }] }));
    expect((await call('post', `/stock-documents/${svc.id}/post`)).body.error.code).toBe('NOT_STOCK_ITEM');
  });

  it('transfers stock between warehouses at cost and can reverse it', async () => {
    const t = await ok(call('post', '/stock-documents', { type: 'TRANSFER', warehouseId: ids.wh, targetWarehouseId: ids.wh2, documentDate: '2026-11-30', lines: [{ variantId: ids.cola, quantity: '4' }] }));
    const posted = await ok(call('post', `/stock-documents/${t.id}/post`));
    expect(posted.movements.map((m: { type: string; totalCost: string }) => [m.type, m.totalCost])).toEqual([['TRANSFER_OUT', '-10.00'], ['TRANSFER_IN', '10.00']]);
    await ok(call('post', `/stock-documents/${t.id}/reverse`));
    expect(await stockOf(ids.cola)).toBe('20');
    expect((await admin.stockBalance.findFirstOrThrow({ where: { variantId: ids.cola, warehouseId: ids.wh2 } })).quantity.toString()).toBe('0');
  });

  it('stock movements are immutable', async () => {
    await expect(admin.$executeRawUnsafe(`UPDATE stock_movements SET quantity = 1`)).rejects.toThrow(/append-only/);
  });

  it('purchase order: approve, partial receipts, over-receipt blocked', async () => {
    ids.supplier = (await ok(call('post', '/suppliers', { code: 'S1', name: 'Təchizatçı 1' }))).id;
    const po = await ok(call('post', '/purchase-orders', { supplierId: ids.supplier, warehouseId: ids.wh, orderDate: '2026-11-30', lines: [{ variantId: ids.cola, quantity: '5', unitPrice: '2.50' }] }));
    expect((await call('post', `/purchase-orders/${po.id}/receive`, { lines: [{ lineId: po.lines[0].id, quantity: '1' }] })).status).toBe(409);
    await ok(call('post', `/purchase-orders/${po.id}/approve`));
    const partial = await ok(call('post', `/purchase-orders/${po.id}/receive`, { lines: [{ lineId: po.lines[0].id, quantity: '3' }] }));
    expect(partial.status).toBe('PARTIALLY_RECEIVED');
    const over = await call('post', `/purchase-orders/${po.id}/receive`, { lines: [{ lineId: po.lines[0].id, quantity: '3' }] });
    expect(over.body.error.code).toBe('OVER_RECEIPT');
    const done = await ok(call('post', `/purchase-orders/${po.id}/receive`, { lines: [{ lineId: po.lines[0].id, quantity: '2' }] }));
    expect(done.status).toBe('RECEIVED');
    expect(await stockOf(ids.cola)).toBe('25');
  });

  it('purchase invoice adds VAT, receives stock and creates supplier debt; payment needs cash', async () => {
    await ok(call('post', `/tax/rates/${ids.rate}/approve`));
    const inv = await ok(call('post', '/purchase-invoices', { supplierId: ids.supplier, warehouseId: ids.wh, invoiceDate: '2026-11-30', lines: [{ variantId: ids.cola, quantity: '4', unitPrice: '2.50' }] }));
    expect([inv.netAmount, inv.taxAmount, inv.totalAmount]).toEqual(['10.00', '1.80', '11.80']);
    await ok(call('post', `/purchase-invoices/${inv.id}/post`));
    expect(await stockOf(ids.cola)).toBe('29');
    ids.invoice = inv.id;

    const safe = await ok(call('post', '/cash-accounts', { type: 'CASH_SAFE', name: 'Seyf' }));
    const bank = await ok(call('post', '/cash-accounts', { type: 'BANK', name: 'Bank' }));
    const noCash = await call('post', `/suppliers/${ids.supplier}/payments`, { amount: '5', method: 'CASH', cashAccountId: safe.id, purchaseInvoiceId: inv.id });
    expect(noCash.body.error.code).toBe('CASH_INSUFFICIENT');
    await ok(call('post', `/suppliers/${ids.supplier}/payments`, { amount: '5', method: 'BANK_TRANSFER', cashAccountId: bank.id, purchaseInvoiceId: inv.id }));
    const st = await ok(call('get', `/suppliers/${ids.supplier}/statement`));
    expect(st.closingBalance).toBe('6.80');

    const ret = await ok(call('post', `/purchase-invoices/${inv.id}/returns`, { warehouseId: ids.wh, lines: [{ variantId: ids.cola, quantity: '1' }] }));
    expect(ret.totalAmount).toBe('2.95');
    expect(await stockOf(ids.cola)).toBe('28');
    const tooMany = await call('post', `/purchase-invoices/${inv.id}/returns`, { warehouseId: ids.wh, lines: [{ variantId: ids.cola, quantity: '4' }] });
    expect(tooMany.body.error.code).toBe('RETURN_EXCEEDS');
  });

  it('stocktake sets the balance to the counted quantity', async () => {
    const st = await ok(call('post', '/stocktakes', { warehouseId: ids.wh }));
    const line = st.lines.find((l: { variantId: string }) => l.variantId === ids.apple);
    await ok(call('patch', `/stocktakes/${st.id}/counts`, { counts: [{ lineId: line.id, countedQty: '5.250' }] }));
    const done = await ok(call('post', `/stocktakes/${st.id}/complete`));
    expect(done.status).toBe('POSTED');
    expect(await stockOf(ids.apple)).toBe('5.25');
  });
});

describe('phase 5 — POS, payments, returns, cash', () => {
  let register: { id: string; cashAccountId: string };
  const line = (variantId: string | undefined, quantity: string, extra: object = {}) => ({ variantId, quantity, ...extra });

  it('requires an open shift and an approved tax rate', async () => {
    register = await ok(call('post', '/cash-registers', { branchId: ids.branch, warehouseId: ids.wh, code: 'K1', name: 'Kassa 1' }));
    const noShift = await checkout({ cashRegisterId: register.id, lines: [line(ids.cola, '1')], payments: [{ method: 'CASH', amount: '5' }] });
    expect(noShift.body.error.code).toBe('SHIFT_NOT_OPEN');
    await ok(call('post', '/cash-shifts/open', { cashRegisterId: register.id, openingCash: '0' }));
    expect((await call('post', '/cash-shifts/open', { cashRegisterId: register.id, openingCash: '0' })).body.error.code).toBe('SHIFT_ALREADY_OPEN');
    const noTax = await checkout({ cashRegisterId: register.id, lines: [line(ids.notax, '1')], payments: [{ method: 'CASH', amount: '5' }] });
    expect(noTax.body.error.code).toBe('TAX_RATE_NOT_APPROVED');
  });

  it('sells with VAT extraction, change, cost and cash posting', async () => {
    const key = randomUUID();
    const body = { cashRegisterId: register.id, lines: [line(ids.cola, '2'), line(ids.apple, '1.250'), line(ids.service, '1')], payments: [{ method: 'CASH', amount: '20' }] };
    const r = await checkout(body, key);
    expect(r.status).toBe(201);
    const sale = r.body.data;
    // 2×2.36 + round(1.25×2.50) + 10 = 4.72 + 3.13 + 10 = 17.85
    expect(sale.total).toBe('17.85');
    expect(sale.change).toBe('2.15');
    expect(sale.taxTotal).toBe('2.73'); // 0.72 + 0.48 + 1.53 (18/118 extracted per line)
    expect(sale.fiscalStatus).toBe('PENDING');
    expect(sale.lines[0].costAmount).toBe('5.00');
    expect(await stockOf(ids.cola)).toBe('26');
    const cash = await admin.cashTransaction.aggregate({ where: { cashAccountId: register.cashAccountId }, _sum: { amount: true } });
    expect(cash._sum.amount?.toFixed(2)).toBe('17.85');

    // idempotent replay returns the same sale; reusing the key with other data is rejected
    const again = await checkout(body, key);
    expect(again.body.data.id).toBe(sale.id);
    expect(await admin.sale.count({ where: { companyId: company, kind: 'SALE' } })).toBe(1);
    expect((await checkout({ ...body, note: 'other' }, key)).body.error.code).toBe('IDEMPOTENCY_KEY_REUSED');
    ids.sale = sale.id;
    ids.saleColaLine = sale.lines[0].id;
  });

  it('rejects fractional quantity for piece goods and underpayment', async () => {
    expect((await checkout({ cashRegisterId: register.id, lines: [line(ids.cola, '0.5')], payments: [{ method: 'CASH', amount: '5' }] })).body.error.code).toBe('INVALID_QUANTITY');
    expect((await checkout({ cashRegisterId: register.id, lines: [line(ids.cola, '1')], payments: [{ method: 'CASH', amount: '1' }] })).body.error.code).toBe('UNDERPAID');
  });

  it('only one of two concurrent sales of the last unit succeeds', async () => {
    const body = { cashRegisterId: register.id, lines: [line(ids.last, '1')], payments: [{ method: 'CARD', amount: '5' }] };
    const [a, b] = await Promise.all([checkout(body), checkout(body)]);
    expect([a.status, b.status].sort()).toEqual([201, 422]);
    expect(await stockOf(ids.last)).toBe('0');
  });

  it('returns: cash-paid sale only refundable in cash; partial return restores stock and cash', async () => {
    const card = await call('post', `/sales/${ids.sale}/returns`, { refundMethod: 'CARD', reason: 'test', lines: [{ saleLineId: ids.saleColaLine, quantity: '1' }] });
    expect(card.body.error.code).toBe('CASH_REFUND_ONLY');
    const ret = await ok(call('post', `/sales/${ids.sale}/returns`, { refundMethod: 'CASH', reason: 'Müştəri imtina etdi', lines: [{ saleLineId: ids.saleColaLine, quantity: '1' }] }));
    expect(ret.total).toBe('2.36');
    expect(await stockOf(ids.cola)).toBe('27');
    const over = await call('post', `/sales/${ids.sale}/returns`, { refundMethod: 'CASH', reason: 'Səhv', lines: [{ saleLineId: ids.saleColaLine, quantity: '2' }] });
    expect(over.body.error.code).toBe('RETURN_EXCEEDS');
    const sale = await ok(call('get', `/sales/${ids.sale}`));
    expect(sale.lines[0].returnedQty).toBe('1.000');
  });

  it('credit sales respect the customer credit limit; customer payments reduce debt', async () => {
    const cust = await ok(call('post', '/customers', { code: 'C1', name: 'Nisyə müştəri', creditLimit: '5.00' }));
    const over = await checkout({ cashRegisterId: register.id, customerId: cust.id, lines: [line(ids.cola, '3')], payments: [{ method: 'CREDIT', amount: '7.08' }] });
    expect(over.body.error.code).toBe('CREDIT_LIMIT_EXCEEDED');
    expect((await checkout({ cashRegisterId: register.id, lines: [line(ids.cola, '1')], payments: [{ method: 'CREDIT', amount: '2.36' }] })).body.error.code).toBe('CUSTOMER_REQUIRED');
    const s = await checkout({ cashRegisterId: register.id, customerId: cust.id, lines: [line(ids.cola, '2')], payments: [{ method: 'CREDIT', amount: '4.72' }] });
    expect(s.status).toBe(201);
    await ok(call('post', `/customers/${cust.id}/payments`, { amount: '2.00', method: 'CASH', cashAccountId: register.cashAccountId }));
    const st = await ok(call('get', `/customers/${cust.id}/statement`));
    expect(st.closingBalance).toBe('2.72');
  });

  it('closes the shift with the expected cash and reports the difference', async () => {
    const shift = await admin.cashShift.findFirstOrThrow({ where: { cashRegisterId: register.id, status: 'OPEN' } });
    const summary = await ok(call('get', `/cash-shifts/${shift.id}`));
    expect(summary.expectedCash).toBe('17.49'); // 17.85 − 2.36 refund + 2.00 customer payment
    const closed = await ok(call('post', `/cash-shifts/${shift.id}/close`, { countedCash: '17.00' }));
    expect(closed.difference).toBe('-0.49');
  });

  it('dashboard reflects real posted sales', async () => {
    const d = await ok(call('get', '/dashboard/summary'));
    expect(d.today.netSales).toBe('25.21'); // 17.85 + 5.00 (card) + 4.72 (credit) − 2.36 (return)
    expect(d.unfiscalizedSales).toBeGreaterThan(0);
  });
});

describe('FIFO costing', () => {
  it('issues the oldest layers first', async () => {
    const f = await companyWithOwner('fifo-owner@test.az', 'FIFO Company', 'FIFO');
    const prevCompany = company;
    const prevToken = token;
    company = f.companyId;
    token = await loginAs('fifo-owner@test.az');
    try {
      const cat = await ok(call('post', '/tax/categories', { code: 'V', name: 'V' }));
      const unit = (await ok(call('get', '/units'))).find((u: { code: string }) => u.code === 'pcs').id;
      const v = (await ok(call('post', '/products', { sku: 'F1', name: 'FIFO mal', unitId: unit, taxCategoryId: cat.id, salePrice: '9' }))).variants[0].id;
      const wh = (await ok(call('post', '/warehouses', { branchId: f.branchId, code: 'F', name: 'F' }))).id;
      for (const [q, c] of [['5', '2'], ['5', '3']]) {
        const d = await ok(call('post', '/stock-documents', { type: 'GOODS_RECEIPT', warehouseId: wh, documentDate: '2026-11-30', lines: [{ variantId: v, quantity: q, unitCost: c }] }));
        await ok(call('post', `/stock-documents/${d.id}/post`));
      }
      const issue = await ok(call('post', '/stock-documents', { type: 'GOODS_ISSUE', warehouseId: wh, documentDate: '2026-11-30', lines: [{ variantId: v, quantity: '6' }] }));
      const posted = await ok(call('post', `/stock-documents/${issue.id}/post`));
      expect(posted.movements[0].totalCost).toBe('-13.00');
      // the first receipt is fully consumed, so it can no longer be reversed
      const first = await admin.stockDocument.findFirstOrThrow({ where: { companyId: f.companyId, type: 'GOODS_RECEIPT' }, orderBy: { createdAt: 'asc' } });
      expect((await call('post', `/stock-documents/${first.id}/reverse`)).body.error.code).toBe('REVERSAL_NOT_POSSIBLE');
    } finally {
      company = prevCompany;
      token = prevToken;
    }
  });
});
