import { Body, Controller, Delete, Get, Injectable, Module, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import type { TaxRate } from '@prisma/client';
import { ClsService } from 'nestjs-cls';
import { taxCategorySchema, taxRateSchema } from '@birkassa/contracts';
import type { z } from 'zod';
import { AuditService } from '../audit/audit.service';
import type { AppCls } from '../common/context';
import { RequirePermissions } from '../common/decorators';
import { Errors } from '../common/errors';
import { ZodPipe } from '../common/zod.pipe';
import type { Tx } from '../prisma/prisma.service';
import { TenantDb } from '../prisma/tenant-db.service';
import { currentUserId, dateOnly, isoDate, mapUnique, unprocessable } from './shared';

export const rateDto = (r: TaxRate) => ({
  id: r.id,
  kind: r.kind,
  name: r.name,
  rate: r.rate.toFixed(4),
  fiscalTaxCode: r.fiscalTaxCode,
  validFrom: isoDate(r.validFrom),
  validTo: isoDate(r.validTo),
  approved: !!r.approvedAt,
  approvedAt: r.approvedAt?.toISOString() ?? null,
});

/** Resolves the approved tax rate in force for tax categories. Never uses unapproved rates. */
@Injectable()
export class TaxResolver {
  async resolve(tx: Tx, categoryIds: string[], at = new Date()): Promise<Map<string, TaxRate>> {
    const rates = await tx.taxRate.findMany({
      where: {
        taxCategoryId: { in: [...new Set(categoryIds)] },
        approvedAt: { not: null },
        validFrom: { lte: at },
        OR: [{ validTo: null }, { validTo: { gt: at } }],
      },
      orderBy: { validFrom: 'desc' },
    });
    const map = new Map<string, TaxRate>();
    for (const r of rates) if (!map.has(r.taxCategoryId)) map.set(r.taxCategoryId, r);
    return map;
  }

  async require(tx: Tx, categoryIds: string[], names: Map<string, string>): Promise<Map<string, TaxRate>> {
    const map = await this.resolve(tx, categoryIds);
    for (const id of new Set(categoryIds)) {
      if (!map.has(id)) {
        throw unprocessable('TAX_RATE_NOT_APPROVED', `"${names.get(id) ?? 'Məhsul'}" üçün təsdiqlənmiş vergi dərəcəsi yoxdur. Vergi bölməsində dərəcəni təsdiqləyin.`);
      }
    }
    return map;
  }
}

@Controller('tax')
export class TaxController {
  constructor(
    private readonly db: TenantDb,
    private readonly audit: AuditService,
    private readonly cls: ClsService<AppCls>,
    private readonly resolver: TaxResolver,
  ) {}

  @Get('categories')
  @RequirePermissions('tax.read')
  async list() {
    return this.db.run(async (tx) => {
      const cats = await tx.taxCategory.findMany({ orderBy: { code: 'asc' }, include: { rates: { orderBy: { validFrom: 'desc' } } } });
      const current = await this.resolver.resolve(tx, cats.map((c) => c.id));
      return cats.map((c) => ({
        id: c.id,
        code: c.code,
        name: c.name,
        status: c.status,
        currentRate: current.get(c.id) ? rateDto(current.get(c.id)!) : null,
        rates: c.rates.map(rateDto),
      }));
    });
  }

  @Post('categories')
  @RequirePermissions('tax.manage')
  create(@Body(new ZodPipe(taxCategorySchema)) body: z.infer<typeof taxCategorySchema>) {
    return mapUnique(
      () =>
        this.db.run(async (tx) => {
          const c = await tx.taxCategory.create({ data: { companyId: this.db.companyId, code: body.code, name: body.name } });
          await this.audit.record(tx, { action: 'tax.category_created', module: 'tax', entityType: 'TaxCategory', entityId: c.id, after: body });
          return { id: c.id, code: c.code, name: c.name };
        }),
      'TAX_CATEGORY_EXISTS',
      'Bu kodla vergi kateqoriyası artıq mövcuddur',
    );
  }

  /** New rate version — inactive until approved (tax.approve). */
  @Post('categories/:id/rates')
  @RequirePermissions('tax.manage')
  addRate(@Param('id', new ParseUUIDPipe()) id: string, @Body(new ZodPipe(taxRateSchema)) body: z.infer<typeof taxRateSchema>) {
    return this.db.run(async (tx) => {
      const cat = await tx.taxCategory.findFirst({ where: { id } });
      if (!cat) throw Errors.notFound('TAX_CATEGORY_NOT_FOUND', 'Vergi kateqoriyası tapılmadı');
      const r = await tx.taxRate.create({
        data: {
          companyId: this.db.companyId,
          taxCategoryId: id,
          kind: body.kind,
          name: body.name,
          rate: body.rate,
          fiscalTaxCode: body.fiscalTaxCode ?? null,
          validFrom: dateOnly(body.validFrom),
        },
      });
      await this.audit.record(tx, { action: 'tax.rate_proposed', module: 'tax', entityType: 'TaxRate', entityId: r.id, after: rateDto(r) });
      return rateDto(r);
    });
  }

  @Post('rates/:id/approve')
  @RequirePermissions('tax.approve')
  approve(@Param('id', new ParseUUIDPipe()) id: string) {
    return this.db.run(async (tx) => {
      const r = await tx.taxRate.findFirst({ where: { id } });
      if (!r) throw Errors.notFound('TAX_RATE_NOT_FOUND', 'Vergi dərəcəsi tapılmadı');
      if (r.approvedAt) throw Errors.conflict('ALREADY_APPROVED', 'Bu dərəcə artıq təsdiqlənib');
      const open = await tx.taxRate.findFirst({ where: { taxCategoryId: r.taxCategoryId, approvedAt: { not: null }, validTo: null } });
      if (open) {
        if (open.validFrom >= r.validFrom) throw unprocessable('INVALID_VALID_FROM', 'Yeni dərəcənin başlanğıc tarixi mövcud dərəcədən sonra olmalıdır');
        await tx.taxRate.update({ where: { id: open.id }, data: { validTo: r.validFrom } });
      }
      const approved = await tx.taxRate.update({ where: { id }, data: { approvedAt: new Date(), approvedById: currentUserId(this.cls) } });
      await this.audit.record(tx, { action: 'tax.rate_approved', module: 'tax', entityType: 'TaxRate', entityId: id, before: open ? rateDto(open) : undefined, after: rateDto(approved) });
      return rateDto(approved);
    });
  }

  @Delete('rates/:id')
  @RequirePermissions('tax.manage')
  remove(@Param('id', new ParseUUIDPipe()) id: string) {
    return this.db.run(async (tx) => {
      const r = await tx.taxRate.findFirst({ where: { id } });
      if (!r) throw Errors.notFound('TAX_RATE_NOT_FOUND', 'Vergi dərəcəsi tapılmadı');
      if (r.approvedAt) throw Errors.conflict('RATE_APPROVED', 'Təsdiqlənmiş dərəcə silinə bilməz; yeni versiya yaradın');
      await tx.taxRate.delete({ where: { id } });
      await this.audit.record(tx, { action: 'tax.rate_deleted', module: 'tax', entityType: 'TaxRate', entityId: id, before: rateDto(r) });
      return { success: true };
    });
  }
}

@Module({ controllers: [TaxController], providers: [TaxResolver], exports: [TaxResolver] })
export class TaxModule {}
