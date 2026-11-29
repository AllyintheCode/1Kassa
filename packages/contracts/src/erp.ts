import { z } from 'zod';
import { recordStatusSchema, voenSchema } from './schemas';

/** Decimal values travel as strings (never JSON floats). */
const decimal = (dp: number, msg = 'Rəqəm düzgün deyil') =>
  z
    .union([z.string(), z.number()])
    .transform((v) => String(v).trim().replace(',', '.'))
    .refine((v) => new RegExp(`^-?\\d{1,13}(\\.\\d{1,${dp}})?$`).test(v), msg);
export const moneySchema = decimal(2, 'Məbləğ düzgün deyil (maks. 2 onluq)').refine((v) => !v.startsWith('-'), 'Mənfi ola bilməz');
export const priceSchema = decimal(4, 'Qiymət düzgün deyil (maks. 4 onluq)').refine((v) => !v.startsWith('-'), 'Mənfi ola bilməz');
export const qtySchema = decimal(3, 'Miqdar düzgün deyil (maks. 3 onluq)').refine((v) => Number(v) > 0, 'Miqdar müsbət olmalıdır');
export const signedQtySchema = decimal(3, 'Miqdar düzgün deyil').refine((v) => Number(v) !== 0, 'Miqdar sıfır ola bilməz');
const opt = <T extends z.ZodTypeAny>(s: T) => s.nullable().optional();
const uuid = z.string().uuid();
const text = (max: number) => z.string().trim().max(max);
const dateStr = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Tarix YYYY-AA-GG formatında olmalıdır');

// ------------------------------------------------------------------ catalog
export const createUnitSchema = z.object({
  code: z.string().trim().min(1).max(16),
  name: z.string().trim().min(1).max(50),
  decimals: z.number().int().min(0).max(3).default(0),
  fiscalUnitCode: opt(z.enum(['0', '1', '2', '3', '4', '5'])),
});
export const categorySchema = z.object({ name: z.string().trim().min(1).max(120), parentId: opt(uuid), status: recordStatusSchema.optional() });
export const brandSchema = z.object({ name: z.string().trim().min(1).max(120) });

export const productSchema = z.object({
  type: z.enum(['GOODS', 'SERVICE']).default('GOODS'),
  sku: z.string().trim().min(1).max(64),
  name: z.string().trim().min(1, 'Ad tələb olunur').max(300),
  description: opt(text(2000)),
  categoryId: opt(uuid),
  brandId: opt(uuid),
  unitId: uuid,
  taxCategoryId: uuid,
  classifierCode: opt(text(64)),
  trackStock: z.boolean().default(true),
  requiresMarking: z.boolean().default(false),
  minStock: opt(qtySchema),
  maxStock: opt(qtySchema),
  purchasePrice: opt(priceSchema),
  salePrice: priceSchema,
  wholesalePrice: opt(priceSchema),
  barcodes: z.array(z.string().trim().min(3).max(64)).max(20).default([]),
  status: recordStatusSchema.optional(),
});
export type ProductInput = z.infer<typeof productSchema>;
export const updateProductSchema = productSchema.partial();

export const variantSchema = z.object({
  sku: z.string().trim().min(1).max(64),
  name: z.string().trim().min(1).max(200),
  attributes: z.record(z.string()).optional(),
  purchasePrice: opt(priceSchema),
  salePrice: priceSchema,
  wholesalePrice: opt(priceSchema),
  barcodes: z.array(z.string().trim().min(3).max(64)).max(20).default([]),
  status: recordStatusSchema.optional(),
});
export const updateVariantSchema = variantSchema.partial();

export const productImportSchema = z.object({ csv: z.string().min(1).max(5_000_000) });

// ------------------------------------------------------------------ tax
export const taxCategorySchema = z.object({ code: z.string().trim().min(1).max(32), name: z.string().trim().min(1).max(120) });
export const taxKindSchema = z.enum(['VAT', 'VAT_EXEMPT', 'SIMPLIFIED', 'TRADE_MARGIN', 'OTHER']);
const FISCAL_CODE_KINDS: Record<string, string[]> = { '4': ['VAT'], '6': ['VAT_EXEMPT'], '1': ['SIMPLIFIED'], '3': ['SIMPLIFIED'], '7': ['TRADE_MARGIN'] };
export const taxRateSchema = z
  .object({
    kind: taxKindSchema,
    name: z.string().trim().min(1).max(120),
    rate: decimal(4).refine((v) => Number(v) >= 0 && Number(v) <= 100, '0–100 arası olmalıdır'),
    fiscalTaxCode: opt(z.enum(['4', '6', '1', '3', '7'])),
    validFrom: dateStr,
  })
  .refine((r) => !r.fiscalTaxCode || (FISCAL_CODE_KINDS[r.fiscalTaxCode] ?? []).includes(r.kind), {
    message: 'SmartOne vergi kodu vergi növünə uyğun deyil',
    path: ['fiscalTaxCode'],
  });

// ------------------------------------------------------------------ parties
const partyBase = {
  code: z.string().trim().min(1).max(32),
  name: z.string().trim().min(1, 'Ad tələb olunur').max(300),
  voen: opt(voenSchema),
  phone: opt(text(50)),
  email: opt(z.string().trim().email('E-poçt düzgün deyil')),
  address: opt(text(500)),
  openingBalance: moneySchema.optional(),
  status: recordStatusSchema.optional(),
};
export const supplierSchema = z.object({ ...partyBase, contactPerson: opt(text(200)), paymentTermDays: opt(z.number().int().min(0).max(365)) });
export const customerSchema = z.object({ ...partyBase, type: z.enum(['INDIVIDUAL', 'LEGAL_ENTITY']).default('INDIVIDUAL'), creditLimit: opt(moneySchema) });

export const partyPaymentSchema = z.object({
  amount: moneySchema.refine((v) => Number(v) > 0, 'Məbləğ müsbət olmalıdır'),
  method: z.enum(['CASH', 'CARD', 'BANK_TRANSFER']),
  cashAccountId: uuid,
  purchaseInvoiceId: opt(uuid),
  note: opt(text(500)),
});

// ------------------------------------------------------------------ inventory
export const warehouseSchema = z.object({
  branchId: uuid,
  code: z.string().trim().min(1).max(20),
  name: z.string().trim().min(1).max(200),
  address: opt(text(500)),
  status: recordStatusSchema.optional(),
});
export const stockDocumentSchema = z
  .object({
    type: z.enum(['GOODS_RECEIPT', 'GOODS_ISSUE', 'TRANSFER', 'ADJUSTMENT', 'WRITE_OFF']),
    warehouseId: uuid,
    targetWarehouseId: opt(uuid),
    documentDate: dateStr,
    reason: opt(text(500)),
    lines: z
      .array(z.object({ variantId: uuid, quantity: signedQtySchema, unitCost: opt(priceSchema) }))
      .min(1, 'Ən azı bir sətir olmalıdır')
      .max(1000),
  })
  .superRefine((d, ctx) => {
    if (d.type === 'TRANSFER' && (!d.targetWarehouseId || d.targetWarehouseId === d.warehouseId))
      ctx.addIssue({ code: 'custom', path: ['targetWarehouseId'], message: 'Fərqli hədəf anbar seçin' });
    d.lines.forEach((l, i) => {
      if (d.type !== 'ADJUSTMENT' && Number(l.quantity) < 0) ctx.addIssue({ code: 'custom', path: ['lines', i, 'quantity'], message: 'Miqdar müsbət olmalıdır' });
      if (d.type === 'GOODS_RECEIPT' && !l.unitCost) ctx.addIssue({ code: 'custom', path: ['lines', i, 'unitCost'], message: 'Maya dəyəri tələb olunur' });
    });
  });
export const stocktakeSchema = z.object({ warehouseId: uuid, categoryId: opt(uuid) });
export const stocktakeCountsSchema = z.object({ counts: z.array(z.object({ lineId: uuid, countedQty: decimal(3).nullable() })).max(5000) });

// ------------------------------------------------------------------ procurement
const purchaseLine = z.object({ variantId: uuid, quantity: qtySchema, unitPrice: priceSchema });
export const purchaseOrderSchema = z.object({
  supplierId: uuid,
  warehouseId: uuid,
  orderDate: dateStr,
  expectedDate: opt(dateStr),
  note: opt(text(1000)),
  lines: z.array(purchaseLine).min(1).max(1000),
});
export const receiveSchema = z.object({ lines: z.array(z.object({ lineId: uuid, quantity: qtySchema })).min(1) });
export const purchaseInvoiceSchema = z.object({
  supplierId: uuid,
  purchaseOrderId: opt(uuid),
  warehouseId: opt(uuid),
  supplierInvoiceNo: opt(text(64)),
  invoiceDate: dateStr,
  dueDate: opt(dateStr),
  lines: z.array(purchaseLine).min(1).max(1000),
});
export const purchaseReturnSchema = z.object({
  warehouseId: uuid,
  reason: opt(text(500)),
  lines: z.array(z.object({ variantId: uuid, quantity: qtySchema })).min(1),
});

// ------------------------------------------------------------------ cash
export const cashRegisterSchema = z.object({
  branchId: uuid,
  warehouseId: uuid,
  code: z.string().trim().min(1).max(20),
  name: z.string().trim().min(1).max(200),
  status: recordStatusSchema.optional(),
});
export const cashAccountSchema = z.object({
  type: z.enum(['CASH_SAFE', 'BANK']),
  name: z.string().trim().min(1).max(200),
  branchId: opt(uuid),
  bankName: opt(text(200)),
  iban: opt(z.string().trim().regex(/^AZ\d{2}[A-Z0-9]{24}$/, 'IBAN formatı: AZ + 26 simvol')),
});
export const cashMovementSchema = z.object({
  type: z.enum(['DEPOSIT', 'WITHDRAWAL', 'EXPENSE', 'OTHER_INCOME']),
  amount: moneySchema.refine((v) => Number(v) > 0, 'Məbləğ müsbət olmalıdır'),
  note: z.string().trim().min(2, 'Qeyd tələb olunur').max(500),
});
export const cashTransferSchema = z.object({
  fromAccountId: uuid,
  toAccountId: uuid,
  amount: moneySchema.refine((v) => Number(v) > 0, 'Məbləğ müsbət olmalıdır'),
  note: opt(text(500)),
});
export const openShiftSchema = z.object({ cashRegisterId: uuid, openingCash: moneySchema });
export const closeShiftSchema = z.object({ countedCash: moneySchema });

// ------------------------------------------------------------------ sales
export const paymentMethodSchema = z.enum(['CASH', 'CARD', 'BANK_TRANSFER', 'CREDIT']);
export const checkoutSchema = z.object({
  cashRegisterId: uuid,
  customerId: opt(uuid),
  note: opt(text(500)),
  lines: z
    .array(z.object({ variantId: uuid, quantity: qtySchema, unitPrice: opt(priceSchema), discountAmount: opt(moneySchema) }))
    .min(1, 'Səbət boşdur')
    .max(500),
  payments: z
    .array(z.object({ method: paymentMethodSchema, amount: moneySchema, rrn: opt(text(32)), authCode: opt(text(16)) }))
    .min(1, 'Ödəniş tələb olunur')
    .max(5),
});
export type CheckoutInput = z.infer<typeof checkoutSchema>;
export const saleReturnSchema = z.object({
  refundMethod: z.enum(['CASH', 'CARD', 'CREDIT']),
  reason: z.string().trim().min(2, 'Səbəb tələb olunur').max(500),
  lines: z.array(z.object({ saleLineId: uuid, quantity: qtySchema })).min(1),
});
export const salesQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(200).default(50),
  q: z.string().trim().max(100).optional(),
  dateFrom: dateStr.optional(),
  dateTo: dateStr.optional(),
  cashRegisterId: uuid.optional(),
  customerId: uuid.optional(),
  kind: z.enum(['SALE', 'RETURN']).optional(),
});
