import { Body, Controller, Get, Injectable, Module, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { ClsService } from 'nestjs-cls';
import { z } from 'zod';
import {
  brandSchema,
  categorySchema,
  createUnitSchema,
  productImportSchema,
  productSchema,
  updateProductSchema,
  updateVariantSchema,
  variantSchema,
  type ProductInput,
} from '@birkassa/contracts';
import { AuditService } from '../audit/audit.service';
import type { AppCls } from '../common/context';
import { RequirePermissions } from '../common/decorators';
import { Paged } from '../common/envelope';
import { AppError, Errors } from '../common/errors';
import { ZodPipe } from '../common/zod.pipe';
import type { Tx } from '../prisma/prisma.service';
import { TenantDb } from '../prisma/tenant-db.service';
import { currentUserId, dec, mapUnique, p4, p4n, paging, q3, q3n, variantLabel } from './shared';

const productQuery = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(200).default(50),
  q: z.string().trim().max(100).optional(),
  categoryId: z.string().uuid().optional(),
  status: z.enum(['ACTIVE', 'INACTIVE', 'ARCHIVED']).optional(),
});
const searchQuery = z.object({
  q: z.string().trim().max(100).default(''),
  warehouseId: z.string().uuid().optional(),
  limit: z.coerce.number().int().min(1).max(50).default(20),
  stockOnly: z.coerce.boolean().default(false),
});
const lookupQuery = z.object({ code: z.string().trim().min(1).max(64), warehouseId: z.string().uuid().optional() });

const variantInclude = {
  product: { include: { unit: true, taxCategory: true } },
  barcodes: { orderBy: { isPrimary: 'desc' as const } },
} satisfies Prisma.ProductVariantInclude;
type VariantRow = Prisma.ProductVariantGetPayload<{ include: typeof variantInclude }>;

/** Compact sellable-item row used by POS, document line editors and lookups. */
export function variantRow(v: VariantRow, stock?: Prisma.Decimal | null) {
  return {
    variantId: v.id,
    productId: v.productId,
    name: variantLabel(v),
    sku: v.sku,
    barcode: v.barcodes[0]?.barcode ?? null,
    salePrice: p4(v.salePrice),
    purchasePrice: p4n(v.purchasePrice),
    unitCode: v.product.unit.code,
    unitName: v.product.unit.name,
    unitDecimals: v.product.unit.decimals,
    trackStock: v.product.trackStock && v.product.type === 'GOODS',
    taxCategoryId: v.product.taxCategoryId,
    taxCategoryName: v.product.taxCategory.name,
    stock: stock === undefined ? null : q3(stock ?? 0),
  };
}

async function stockFor(tx: Tx, variantIds: string[], warehouseId?: string): Promise<Map<string, Prisma.Decimal>> {
  const rows = await tx.stockBalance.groupBy({
    by: ['variantId'],
    where: { variantId: { in: variantIds }, ...(warehouseId ? { warehouseId } : {}) },
    _sum: { quantity: true },
  });
  return new Map(rows.map((r) => [r.variantId, r._sum.quantity ?? new Prisma.Decimal(0)]));
}

@Injectable()
export class CatalogService {
  constructor(
    private readonly db: TenantDb,
    private readonly audit: AuditService,
    private readonly cls: ClsService<AppCls>,
  ) {}

  /** Replaces a variant's barcode set; reports which barcode conflicts with another item. */
  private async setBarcodes(tx: Tx, variantId: string, barcodes: string[]): Promise<void> {
    const unique = [...new Set(barcodes)];
    if (unique.length) {
      const clash = await tx.productBarcode.findFirst({ where: { barcode: { in: unique }, variantId: { not: variantId } } });
      if (clash) throw Errors.conflict('BARCODE_EXISTS', `Barkod ${clash.barcode} artıq başqa məhsula aiddir`);
    }
    await tx.productBarcode.deleteMany({ where: { variantId, barcode: { notIn: unique } } });
    const existing = new Set((await tx.productBarcode.findMany({ where: { variantId } })).map((b) => b.barcode));
    for (const [i, barcode] of unique.entries()) {
      if (!existing.has(barcode)) await tx.productBarcode.create({ data: { companyId: this.db.companyId, variantId, barcode, isPrimary: i === 0 } });
    }
  }

  private async recordPrices(tx: Tx, variantId: string, before: { salePrice: Prisma.Decimal; purchasePrice: Prisma.Decimal | null; wholesalePrice: Prisma.Decimal | null }, after: { salePrice?: string | null; purchasePrice?: string | null; wholesalePrice?: string | null }) {
    for (const field of ['salePrice', 'purchasePrice', 'wholesalePrice']) {
      const next = after[field as keyof typeof after];
      if (next === undefined || next === null) continue;
      const prev = before[field as keyof typeof before];
      if (prev && dec(prev).eq(dec(next))) continue;
      await tx.priceHistory.create({
        data: { companyId: this.db.companyId, variantId, field, oldValue: prev ?? null, newValue: next, changedById: currentUserId(this.cls) },
      });
      if (prev) await this.audit.record(tx, { action: 'product.price_changed', module: 'products', entityType: 'ProductVariant', entityId: variantId, before: { [field]: p4(prev) }, after: { [field]: p4(next) } });
    }
  }

  async list(q: z.infer<typeof productQuery>) {
    const where: Prisma.ProductWhereInput = {
      ...(q.status ? { status: q.status } : { status: { not: 'ARCHIVED' } }),
      ...(q.categoryId ? { categoryId: q.categoryId } : {}),
      ...(q.q
        ? {
            OR: [
              { name: { contains: q.q, mode: 'insensitive' } },
              { sku: { contains: q.q, mode: 'insensitive' } },
              { variants: { some: { barcodes: { some: { barcode: q.q } } } } },
            ],
          }
        : {}),
    };
    return this.db.run(async (tx) => {
      const [total, rows] = await Promise.all([
        tx.product.count({ where }),
        tx.product.findMany({
          where,
          orderBy: { name: 'asc' },
          ...paging(q),
          include: {
            unit: true,
            taxCategory: true,
            category: true,
            brand: true,
            variants: { where: { status: { not: 'ARCHIVED' } }, include: { barcodes: true }, orderBy: { isDefault: 'desc' } },
          },
        }),
      ]);
      const stock = await stockFor(tx, rows.flatMap((p) => p.variants.map((v) => v.id)));
      return new Paged(
        rows.map((p) => {
          const def = p.variants[0];
          return {
            id: p.id,
            type: p.type,
            sku: p.sku,
            name: p.name,
            status: p.status,
            category: p.category ? { id: p.category.id, name: p.category.name } : null,
            brand: p.brand ? { id: p.brand.id, name: p.brand.name } : null,
            unit: { id: p.unit.id, code: p.unit.code, name: p.unit.name },
            taxCategory: { id: p.taxCategory.id, name: p.taxCategory.name },
            trackStock: p.trackStock,
            minStock: q3n(p.minStock),
            salePrice: def ? p4(def.salePrice) : null,
            purchasePrice: def ? p4n(def.purchasePrice) : null,
            barcodes: p.variants.flatMap((v) => v.barcodes.map((b) => b.barcode)),
            variantsCount: p.variants.length,
            stock: q3(p.variants.reduce((a, v) => a.plus(dec(stock.get(v.id))), dec(0))),
          };
        }),
        q.page,
        q.pageSize,
        total,
      );
    });
  }

  async get(id: string) {
    return this.db.run(async (tx) => {
      const p = await tx.product.findFirst({
        where: { id },
        include: { variants: { include: { barcodes: true }, orderBy: [{ isDefault: 'desc' }, { sku: 'asc' }] }, unit: true, taxCategory: true },
      });
      if (!p) throw Errors.notFound('PRODUCT_NOT_FOUND', 'Məhsul tapılmadı');
      const stock = await stockFor(tx, p.variants.map((v) => v.id));
      const history = await tx.priceHistory.findMany({ where: { variantId: { in: p.variants.map((v) => v.id) } }, orderBy: { changedAt: 'desc' }, take: 20 });
      const def = p.variants.find((v) => v.isDefault) ?? p.variants[0];
      return {
        id: p.id,
        type: p.type,
        sku: p.sku,
        name: p.name,
        description: p.description,
        categoryId: p.categoryId,
        brandId: p.brandId,
        unitId: p.unitId,
        taxCategoryId: p.taxCategoryId,
        classifierCode: p.classifierCode,
        trackStock: p.trackStock,
        requiresMarking: p.requiresMarking,
        minStock: q3n(p.minStock),
        maxStock: q3n(p.maxStock),
        status: p.status,
        salePrice: def ? p4(def.salePrice) : '0.0000',
        purchasePrice: def ? p4n(def.purchasePrice) : null,
        wholesalePrice: def ? p4n(def.wholesalePrice) : null,
        barcodes: def ? def.barcodes.map((b) => b.barcode) : [],
        variants: p.variants.map((v) => ({
          id: v.id,
          sku: v.sku,
          name: v.name,
          isDefault: v.isDefault,
          attributes: v.attributes,
          salePrice: p4(v.salePrice),
          purchasePrice: p4n(v.purchasePrice),
          wholesalePrice: p4n(v.wholesalePrice),
          barcodes: v.barcodes.map((b) => b.barcode),
          status: v.status,
          stock: q3(stock.get(v.id) ?? 0),
        })),
        priceHistory: history.map((h) => ({ variantId: h.variantId, field: h.field, oldValue: p4n(h.oldValue), newValue: p4(h.newValue), changedAt: h.changedAt.toISOString() })),
      };
    });
  }

  private async assertRefs(tx: Tx, input: Partial<ProductInput>) {
    if (input.unitId && !(await tx.unit.findFirst({ where: { id: input.unitId } }))) throw Errors.badRequest('INVALID_UNIT', 'Ölçü vahidi tapılmadı');
    if (input.taxCategoryId && !(await tx.taxCategory.findFirst({ where: { id: input.taxCategoryId } }))) throw Errors.badRequest('INVALID_TAX_CATEGORY', 'Vergi kateqoriyası tapılmadı');
    if (input.categoryId && !(await tx.productCategory.findFirst({ where: { id: input.categoryId } }))) throw Errors.badRequest('INVALID_CATEGORY', 'Kateqoriya tapılmadı');
    if (input.brandId && !(await tx.brand.findFirst({ where: { id: input.brandId } }))) throw Errors.badRequest('INVALID_BRAND', 'Brend tapılmadı');
  }

  async createIn(tx: Tx, input: ProductInput): Promise<string> {
    await this.assertRefs(tx, input);
    const product = await tx.product.create({
      data: {
        companyId: this.db.companyId,
        type: input.type,
        sku: input.sku,
        name: input.name,
        description: input.description ?? null,
        categoryId: input.categoryId ?? null,
        brandId: input.brandId ?? null,
        unitId: input.unitId,
        taxCategoryId: input.taxCategoryId,
        classifierCode: input.classifierCode ?? null,
        trackStock: input.type === 'SERVICE' ? false : input.trackStock,
        requiresMarking: input.requiresMarking,
        minStock: input.minStock ?? null,
        maxStock: input.maxStock ?? null,
      },
    });
    const variant = await tx.productVariant.create({
      data: {
        companyId: this.db.companyId,
        productId: product.id,
        sku: input.sku,
        isDefault: true,
        salePrice: input.salePrice,
        purchasePrice: input.purchasePrice ?? null,
        wholesalePrice: input.wholesalePrice ?? null,
      },
    });
    await this.setBarcodes(tx, variant.id, input.barcodes);
    await this.audit.record(tx, { action: 'product.created', module: 'products', entityType: 'Product', entityId: product.id, after: input });
    return product.id;
  }

  async create(input: ProductInput) {
    const id = await mapUnique(() => this.db.run((tx) => this.createIn(tx, input)), 'SKU_EXISTS', 'Bu SKU ilə məhsul artıq mövcuddur');
    return this.get(id);
  }

  async update(id: string, input: z.infer<typeof updateProductSchema>) {
    await mapUnique(
      () =>
        this.db.run(async (tx) => {
          const before = await tx.product.findFirst({ where: { id }, include: { variants: { where: { isDefault: true } } } });
          if (!before) throw Errors.notFound('PRODUCT_NOT_FOUND', 'Məhsul tapılmadı');
          await this.assertRefs(tx, input);
          const type = input.type ?? before.type;
          await tx.product.update({
            where: { id },
            data: {
              type,
              sku: input.sku,
              name: input.name,
              description: input.description,
              categoryId: input.categoryId,
              brandId: input.brandId,
              unitId: input.unitId,
              taxCategoryId: input.taxCategoryId,
              classifierCode: input.classifierCode,
              trackStock: type === 'SERVICE' ? false : input.trackStock,
              requiresMarking: input.requiresMarking,
              minStock: input.minStock,
              maxStock: input.maxStock,
              status: input.status,
            },
          });
          const def = before.variants[0];
          if (def) {
            await this.recordPrices(tx, def.id, def, input);
            await tx.productVariant.update({
              where: { id: def.id },
              data: { sku: input.sku, salePrice: input.salePrice, purchasePrice: input.purchasePrice, wholesalePrice: input.wholesalePrice, status: input.status },
            });
            if (input.barcodes) await this.setBarcodes(tx, def.id, input.barcodes);
          }
          await this.audit.record(tx, { action: 'product.updated', module: 'products', entityType: 'Product', entityId: id, before: { name: before.name, sku: before.sku, status: before.status }, after: input });
        }),
      'SKU_EXISTS',
      'Bu SKU ilə məhsul artıq mövcuddur',
    );
    return this.get(id);
  }

  async addVariant(productId: string, input: z.infer<typeof variantSchema>) {
    await mapUnique(
      () =>
        this.db.run(async (tx) => {
          const p = await tx.product.findFirst({ where: { id: productId } });
          if (!p) throw Errors.notFound('PRODUCT_NOT_FOUND', 'Məhsul tapılmadı');
          const v = await tx.productVariant.create({
            data: {
              companyId: this.db.companyId,
              productId,
              sku: input.sku,
              name: input.name,
              attributes: input.attributes ?? Prisma.JsonNull,
              salePrice: input.salePrice,
              purchasePrice: input.purchasePrice ?? null,
              wholesalePrice: input.wholesalePrice ?? null,
            },
          });
          await this.setBarcodes(tx, v.id, input.barcodes);
          await this.audit.record(tx, { action: 'product.variant_created', module: 'products', entityType: 'ProductVariant', entityId: v.id, after: input });
        }),
      'SKU_EXISTS',
      'Bu SKU ilə variant artıq mövcuddur',
    );
    return this.get(productId);
  }

  async updateVariant(id: string, input: z.infer<typeof updateVariantSchema>) {
    const productId = await mapUnique(
      () =>
        this.db.run(async (tx) => {
          const v = await tx.productVariant.findFirst({ where: { id } });
          if (!v) throw Errors.notFound('VARIANT_NOT_FOUND', 'Variant tapılmadı');
          await this.recordPrices(tx, id, v, input);
          await tx.productVariant.update({
            where: { id },
            data: {
              sku: input.sku,
              name: input.name,
              attributes: input.attributes,
              salePrice: input.salePrice,
              purchasePrice: input.purchasePrice,
              wholesalePrice: input.wholesalePrice,
              status: input.status,
            },
          });
          if (input.barcodes) await this.setBarcodes(tx, id, input.barcodes);
          await this.audit.record(tx, { action: 'product.variant_updated', module: 'products', entityType: 'ProductVariant', entityId: id, after: input });
          return v.productId;
        }),
      'SKU_EXISTS',
      'Bu SKU ilə variant artıq mövcuddur',
    );
    return this.get(productId);
  }

  search(q: z.infer<typeof searchQuery>) {
    return this.db.run(async (tx) => {
      const term = q.q;
      const rows = await tx.productVariant.findMany({
        where: {
          status: 'ACTIVE',
          product: { status: 'ACTIVE' },
          ...(term
            ? {
                OR: [
                  { sku: { contains: term, mode: 'insensitive' } },
                  { name: { contains: term, mode: 'insensitive' } },
                  { product: { name: { contains: term, mode: 'insensitive' } } },
                  { barcodes: { some: { barcode: { startsWith: term } } } },
                ],
              }
            : {}),
          ...(q.stockOnly && q.warehouseId ? { stockBalances: { some: { warehouseId: q.warehouseId, quantity: { gt: 0 } } } } : {}),
        },
        include: variantInclude,
        orderBy: { product: { name: 'asc' } },
        take: q.limit,
      });
      const stock = await stockFor(tx, rows.map((r) => r.id), q.warehouseId);
      return rows.map((r) => variantRow(r, stock.get(r.id) ?? null));
    });
  }

  lookup(q: z.infer<typeof lookupQuery>) {
    return this.db.run(async (tx) => {
      const v = await tx.productVariant.findFirst({
        where: { status: 'ACTIVE', product: { status: 'ACTIVE' }, OR: [{ barcodes: { some: { barcode: q.code } } }, { sku: q.code }] },
        include: variantInclude,
      });
      if (!v) throw Errors.notFound('ITEM_NOT_FOUND', `"${q.code}" kodu ilə məhsul tapılmadı`);
      const stock = await stockFor(tx, [v.id], q.warehouseId);
      return variantRow(v, stock.get(v.id) ?? null);
    });
  }

  /** CSV import: validates every row first; nothing is written if any row is invalid. Existing SKU → updates name/prices. */
  async importCsv(csv: string) {
    const rows = parseCsv(csv);
    if (rows.length < 2) throw Errors.badRequest('EMPTY_FILE', 'Faylda məlumat sətri yoxdur');
    const header = rows[0]!.map((h) => h.trim());
    const col = (n: string) => header.findIndex((h) => h.toLowerCase() === n.toLowerCase());
    const idx = { sku: col('sku'), name: col('name'), salePrice: col('salePrice'), purchasePrice: col('purchasePrice'), barcode: col('barcode'), unit: col('unit'), taxCategory: col('taxCategory'), category: col('category'), type: col('type') };
    for (const required of ['sku', 'name', 'salePrice', 'taxCategory'] as const) {
      if (idx[required] < 0) throw Errors.badRequest('MISSING_COLUMN', `"${required}" sütunu tapılmadı`);
    }
    return this.db.run(
      async (tx) => {
        const [units, taxes, cats] = await Promise.all([tx.unit.findMany(), tx.taxCategory.findMany(), tx.productCategory.findMany()]);
        const errors: Array<{ row: number; message: string }> = [];
        const parsed: Array<{ row: number; input: ProductInput }> = [];
        rows.slice(1).forEach((r, i) => {
          const rowNo = i + 2;
          if (r.every((c) => !c.trim())) return;
          const get = (k: keyof typeof idx) => (idx[k] >= 0 ? (r[idx[k]] ?? '').trim() : '');
          const unitCode = get('unit') || 'pcs';
          const unit = units.find((u) => u.code.toLowerCase() === unitCode.toLowerCase());
          const tax = taxes.find((t) => t.code.toLowerCase() === get('taxCategory').toLowerCase());
          const cat = get('category') ? cats.find((c) => c.name.toLowerCase() === get('category').toLowerCase()) : undefined;
          if (!unit) return errors.push({ row: rowNo, message: `Ölçü vahidi tapılmadı: ${unitCode}` });
          if (!tax) return errors.push({ row: rowNo, message: `Vergi kateqoriyası tapılmadı: ${get('taxCategory')}` });
          if (get('category') && !cat) return errors.push({ row: rowNo, message: `Kateqoriya tapılmadı: ${get('category')}` });
          const res = productSchema.safeParse({
            type: get('type') === 'SERVICE' ? 'SERVICE' : 'GOODS',
            sku: get('sku'),
            name: get('name'),
            unitId: unit.id,
            taxCategoryId: tax.id,
            categoryId: cat?.id ?? null,
            salePrice: get('salePrice'),
            purchasePrice: get('purchasePrice') || null,
            barcodes: get('barcode') ? get('barcode').split('|').map((b) => b.trim()).filter(Boolean) : [],
          });
          if (!res.success) return errors.push({ row: rowNo, message: res.error.issues.map((x) => `${x.path.join('.')}: ${x.message}`).join('; ') });
          parsed.push({ row: rowNo, input: res.data });
        });
        const skus = parsed.map((p) => p.input.sku);
        const dup = skus.find((s, i) => skus.indexOf(s) !== i);
        if (dup) errors.push({ row: 0, message: `Faylda təkrarlanan SKU: ${dup}` });
        if (errors.length) throw new AppError(422, 'IMPORT_INVALID', `${errors.length} sətirdə xəta var; heç bir məlumat yazılmadı`, errors.slice(0, 100).map((e) => ({ path: `row ${e.row}`, issue: e.message })));

        let created = 0;
        let updated = 0;
        for (const { input } of parsed) {
          const existing = await tx.product.findFirst({ where: { sku: input.sku }, include: { variants: { where: { isDefault: true } } } });
          if (!existing) {
            await this.createIn(tx, input);
            created++;
          } else {
            const def = existing.variants[0];
            await tx.product.update({ where: { id: existing.id }, data: { name: input.name, unitId: input.unitId, taxCategoryId: input.taxCategoryId, categoryId: input.categoryId ?? existing.categoryId } });
            if (def) {
              await this.recordPrices(tx, def.id, def, input);
              await tx.productVariant.update({ where: { id: def.id }, data: { salePrice: input.salePrice, purchasePrice: input.purchasePrice ?? def.purchasePrice } });
              if (input.barcodes.length) await this.setBarcodes(tx, def.id, input.barcodes);
            }
            updated++;
          }
        }
        await this.audit.record(tx, { action: 'product.imported', module: 'products', after: { created, updated } });
        return { created, updated };
      },
    );
  }

  exportCsv() {
    return this.db.run(async (tx) => {
      const rows = await tx.productVariant.findMany({
        where: { status: { not: 'ARCHIVED' }, product: { status: { not: 'ARCHIVED' } } },
        include: { product: { include: { unit: true, taxCategory: true, category: true } }, barcodes: true },
        orderBy: { sku: 'asc' },
      });
      const esc = (v: string) => (/[;"\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
      const lines = ['sku;name;type;unit;taxCategory;category;salePrice;purchasePrice;barcode'];
      for (const v of rows) {
        lines.push(
          [v.sku, variantLabel(v), v.product.type, v.product.unit.code, v.product.taxCategory.code, v.product.category?.name ?? '', p4(v.salePrice), p4n(v.purchasePrice) ?? '', v.barcodes.map((b) => b.barcode).join('|')]
            .map(esc)
            .join(';'),
        );
      }
      return { filename: `mehsullar-${new Date().toISOString().slice(0, 10)}.csv`, content: lines.join('\n') };
    });
  }
}

/** Minimal RFC 4180 parser; delimiter auto-detected (";" or ","). */
export function parseCsv(text: string): string[][] {
  const src = text.replace(/^﻿/, '');
  const firstLine = src.split(/\r?\n/, 1)[0] ?? '';
  const delim = (firstLine.match(/;/g)?.length ?? 0) >= (firstLine.match(/,/g)?.length ?? 0) ? ';' : ',';
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < src.length; i++) {
    const c = src[i]!;
    if (quoted) {
      if (c === '"' && src[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (c === '"') quoted = false;
      else cell += c;
    } else if (c === '"') quoted = true;
    else if (c === delim) {
      row.push(cell);
      cell = '';
    } else if (c === '\n' || c === '\r') {
      if (c === '\r' && src[i + 1] === '\n') i++;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
    } else cell += c;
  }
  if (cell || row.length) {
    row.push(cell);
    rows.push(row);
  }
  return rows;
}

@Controller()
export class CatalogController {
  constructor(
    private readonly catalog: CatalogService,
    private readonly db: TenantDb,
    private readonly audit: AuditService,
  ) {}

  // ---------------- units
  @Get('units')
  @RequirePermissions('products.read')
  units() {
    return this.db.run(async (tx) =>
      (await tx.unit.findMany({ orderBy: [{ companyId: 'asc' }, { code: 'asc' }] })).map((u) => ({
        id: u.id,
        code: u.code,
        name: u.name,
        decimals: u.decimals,
        fiscalUnitCode: u.fiscalUnitCode,
        system: u.companyId === null,
      })),
    );
  }

  @Post('units')
  @RequirePermissions('products.create')
  createUnit(@Body(new ZodPipe(createUnitSchema)) body: z.infer<typeof createUnitSchema>) {
    return mapUnique(
      () =>
        this.db.run(async (tx) => {
          const u = await tx.unit.create({ data: { ...body, fiscalUnitCode: body.fiscalUnitCode ?? null, companyId: this.db.companyId } });
          await this.audit.record(tx, { action: 'unit.created', module: 'products', entityType: 'Unit', entityId: u.id, after: body });
          return u;
        }),
      'UNIT_EXISTS',
      'Bu kodla ölçü vahidi artıq mövcuddur',
    );
  }

  // ---------------- categories (tree via materialised path)
  @Get('categories')
  @RequirePermissions('products.read')
  categories() {
    return this.db.run(async (tx) => {
      const cats = await tx.productCategory.findMany({ orderBy: { path: 'asc' }, include: { _count: { select: { products: true } } } });
      return cats.map((c) => ({ id: c.id, name: c.name, parentId: c.parentId, depth: c.path.split('/').filter(Boolean).length - 1, status: c.status, productCount: c._count.products }));
    });
  }

  @Post('categories')
  @RequirePermissions('products.create')
  createCategory(@Body(new ZodPipe(categorySchema)) body: z.infer<typeof categorySchema>) {
    return this.db.run(async (tx) => {
      const parent = body.parentId ? await tx.productCategory.findFirst({ where: { id: body.parentId } }) : null;
      if (body.parentId && !parent) throw Errors.badRequest('INVALID_PARENT', 'Üst kateqoriya tapılmadı');
      const c = await tx.productCategory.create({ data: { companyId: this.db.companyId, name: body.name, parentId: parent?.id ?? null, path: '' } });
      const path = `${parent?.path ?? '/'}${c.id}/`;
      await tx.productCategory.update({ where: { id: c.id }, data: { path } });
      await this.audit.record(tx, { action: 'category.created', module: 'products', entityType: 'ProductCategory', entityId: c.id, after: body });
      return { id: c.id, name: c.name, parentId: c.parentId };
    });
  }

  @Patch('categories/:id')
  @RequirePermissions('products.update')
  updateCategory(@Param('id', new ParseUUIDPipe()) id: string, @Body(new ZodPipe(categorySchema.pick({ name: true, status: true }).partial())) body: { name?: string; status?: 'ACTIVE' | 'INACTIVE' | 'ARCHIVED' }) {
    return this.db.run(async (tx) => {
      const before = await tx.productCategory.findFirst({ where: { id } });
      if (!before) throw Errors.notFound('CATEGORY_NOT_FOUND', 'Kateqoriya tapılmadı');
      const c = await tx.productCategory.update({ where: { id }, data: body });
      await this.audit.record(tx, { action: 'category.updated', module: 'products', entityType: 'ProductCategory', entityId: id, before: { name: before.name, status: before.status }, after: body });
      return { id: c.id, name: c.name, status: c.status };
    });
  }

  // ---------------- brands
  @Get('brands')
  @RequirePermissions('products.read')
  brands() {
    return this.db.run((tx) => tx.brand.findMany({ orderBy: { name: 'asc' }, select: { id: true, name: true } }));
  }

  @Post('brands')
  @RequirePermissions('products.create')
  createBrand(@Body(new ZodPipe(brandSchema)) body: { name: string }) {
    return mapUnique(() => this.db.run((tx) => tx.brand.create({ data: { companyId: this.db.companyId, name: body.name }, select: { id: true, name: true } })), 'BRAND_EXISTS', 'Bu adda brend artıq mövcuddur');
  }

  // ---------------- products
  @Get('products')
  @RequirePermissions('products.read')
  list(@Query(new ZodPipe(productQuery)) q: z.infer<typeof productQuery>) {
    return this.catalog.list(q);
  }

  @Get('products/search')
  @RequirePermissions('products.read')
  search(@Query(new ZodPipe(searchQuery)) q: z.infer<typeof searchQuery>) {
    return this.catalog.search(q);
  }

  @Get('products/lookup')
  @RequirePermissions('products.read')
  lookup(@Query(new ZodPipe(lookupQuery)) q: z.infer<typeof lookupQuery>) {
    return this.catalog.lookup(q);
  }

  @Get('products/export')
  @RequirePermissions('reports.export')
  export() {
    return this.catalog.exportCsv();
  }

  @Post('products/import')
  @RequirePermissions('products.import')
  import(@Body(new ZodPipe(productImportSchema)) body: { csv: string }) {
    return this.catalog.importCsv(body.csv);
  }

  @Get('products/:id')
  @RequirePermissions('products.read')
  get(@Param('id', new ParseUUIDPipe()) id: string) {
    return this.catalog.get(id);
  }

  @Post('products')
  @RequirePermissions('products.create')
  create(@Body(new ZodPipe(productSchema)) body: ProductInput) {
    return this.catalog.create(body);
  }

  @Patch('products/:id')
  @RequirePermissions('products.update')
  update(@Param('id', new ParseUUIDPipe()) id: string, @Body(new ZodPipe(updateProductSchema)) body: z.infer<typeof updateProductSchema>) {
    return this.catalog.update(id, body);
  }

  @Post('products/:id/variants')
  @RequirePermissions('products.create')
  addVariant(@Param('id', new ParseUUIDPipe()) id: string, @Body(new ZodPipe(variantSchema)) body: z.infer<typeof variantSchema>) {
    return this.catalog.addVariant(id, body);
  }

  @Patch('variants/:id')
  @RequirePermissions('products.update')
  updateVariant(@Param('id', new ParseUUIDPipe()) id: string, @Body(new ZodPipe(updateVariantSchema)) body: z.infer<typeof updateVariantSchema>) {
    return this.catalog.updateVariant(id, body);
  }
}

@Module({ controllers: [CatalogController], providers: [CatalogService], exports: [CatalogService] })
export class CatalogModule {}
