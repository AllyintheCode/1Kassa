/**
 * Development seed. Creates reference data plus CLEARLY MARKED demo data.
 * Refuses to run in production (master prompt §27: never run development seeds against production).
 */
import { PrismaClient } from '@prisma/client';
import { loadRootEnv } from '../src/config/env-loader';
import { hashPassword } from '../src/auth/password';
import { seedSystemData, systemRoleId } from './seed-core';

async function main(): Promise<void> {
  loadRootEnv();
  if (process.env.NODE_ENV === 'production') throw new Error('Refusing to run the development seed in production');
  const url = process.env.MIGRATION_DATABASE_URL;
  const pepper = process.env.PASSWORD_PEPPER;
  const email = process.env.SEED_OWNER_EMAIL?.toLowerCase();
  const password = process.env.SEED_OWNER_PASSWORD;
  if (!url || !pepper || !email || !password) throw new Error('MIGRATION_DATABASE_URL, PASSWORD_PEPPER, SEED_OWNER_EMAIL, SEED_OWNER_PASSWORD are required');

  const prisma = new PrismaClient({ datasources: { db: { url } } });
  try {
    await seedSystemData(prisma);
    console.log('[seed] permissions, system roles, units');

    const passwordHash = await hashPassword(password, pepper);
    const owner = await prisma.user.upsert({
      where: { email },
      create: { email, fullName: 'Demo Sahibkar', passwordHash, status: 'ACTIVE', emailVerifiedAt: new Date() },
      update: {},
    });
    const cashierEmail = email.replace(/^[^@]+/, 'kassir');
    const cashier = await prisma.user.upsert({
      where: { email: cashierEmail },
      create: { email: cashierEmail, fullName: 'Demo Kassir', passwordHash, status: 'ACTIVE', emailVerifiedAt: new Date() },
      update: {},
    });

    const ownerRole = await systemRoleId(prisma, 'company_owner');
    const cashierRole = await systemRoleId(prisma, 'cashier');

    const companies = [
      { name: 'Demo MMC (test məlumatı)', legalName: 'Demo Məhdud Məsuliyyətli Cəmiyyət', branches: [['MAIN', 'Mərkəz filialı'], ['GNJ-01', 'Gəncə filialı']] },
      { name: 'İkinci Şirkət (test məlumatı)', legalName: 'İkinci Şirkət MMC', branches: [['BAKU-2', 'Nəsimi filialı']] },
    ] as const;

    for (const [index, c] of companies.entries()) {
      const company =
        (await prisma.company.findFirst({ where: { name: c.name } })) ??
        (await prisma.company.create({ data: { name: c.name, legalName: c.legalName } }));
      for (const [code, name] of c.branches) {
        await prisma.branch.upsert({
          where: { companyId_code: { companyId: company.id, code } },
          create: { companyId: company.id, code, name },
          update: {},
        });
      }
      const membership = await prisma.userCompany.upsert({
        where: { userId_companyId: { userId: owner.id, companyId: company.id } },
        create: { userId: owner.id, companyId: company.id },
        update: {},
      });
      if (!(await prisma.userRoleAssignment.findFirst({ where: { userCompanyId: membership.id, roleId: ownerRole } }))) {
        await prisma.userRoleAssignment.create({ data: { userCompanyId: membership.id, roleId: ownerRole, branchId: null } });
      }
      await seedDemoErp(prisma, company.id, index === 0);
      // Cashier: first company only, limited to its MAIN branch.
      if (index === 0) {
        const main = await prisma.branch.findUniqueOrThrow({ where: { companyId_code: { companyId: company.id, code: 'MAIN' } } });
        const cm = await prisma.userCompany.upsert({
          where: { userId_companyId: { userId: cashier.id, companyId: company.id } },
          create: { userId: cashier.id, companyId: company.id },
          update: {},
        });
        if (!(await prisma.userRoleAssignment.findFirst({ where: { userCompanyId: cm.id, roleId: cashierRole } }))) {
          await prisma.userRoleAssignment.create({ data: { userCompanyId: cm.id, roleId: cashierRole, branchId: main.id } });
        }
      }
    }
    console.log(`[seed] demo companies; users: ${email} (owner), ${cashierEmail} (cashier, MAIN branch) — password = SEED_OWNER_PASSWORD`);
  } finally {
    await prisma.$disconnect();
  }
}

/**
 * Phase 3–5 demo data (development only). Tax rates are created UNAPPROVED on purpose:
 * an authorised user must approve them (Vergilər → Təsdiqlə) before anything can be sold.
 * Labels follow the SmartOne v4.1 code table; applicability must be confirmed by an accountant.
 */
async function seedDemoErp(prisma: PrismaClient, companyId: string, withProducts: boolean): Promise<void> {
  const taxes = [
    { code: 'VAT18', name: 'ƏDV 18%', kind: 'VAT' as const, rate: '18', fiscalTaxCode: '4' },
    { code: 'VAT0', name: 'ƏDV-dən azad', kind: 'VAT_EXEMPT' as const, rate: '0', fiscalTaxCode: '6' },
    { code: 'SIMPLE2', name: 'Sadə vergi 2%', kind: 'SIMPLIFIED' as const, rate: '2', fiscalTaxCode: '1' },
  ];
  const taxIds: Record<string, string> = {};
  for (const t of taxes) {
    const cat =
      (await prisma.taxCategory.findFirst({ where: { companyId, code: t.code } })) ??
      (await prisma.taxCategory.create({ data: { companyId, code: t.code, name: t.name } }));
    taxIds[t.code] = cat.id;
    if (!(await prisma.taxRate.findFirst({ where: { taxCategoryId: cat.id } }))) {
      await prisma.taxRate.create({
        data: { companyId, taxCategoryId: cat.id, kind: t.kind, name: t.name, rate: t.rate, fiscalTaxCode: t.fiscalTaxCode, validFrom: new Date('2026-01-01T00:00:00Z') },
      });
    }
  }

  const branches = await prisma.branch.findMany({ where: { companyId }, orderBy: { code: 'asc' } });
  for (const b of branches) {
    const wh = await prisma.warehouse.upsert({
      where: { companyId_code: { companyId, code: `${b.code}-WH` } },
      create: { companyId, branchId: b.id, code: `${b.code}-WH`, name: `${b.name} anbarı` },
      update: {},
    });
    const regCode = `${b.code}-K1`;
    if (!(await prisma.cashRegister.findFirst({ where: { companyId, code: regCode } }))) {
      const acc = await prisma.cashAccount.create({ data: { companyId, branchId: b.id, type: 'CASH_REGISTER', name: `Kassa ${regCode}` } });
      await prisma.cashRegister.create({ data: { companyId, branchId: b.id, warehouseId: wh.id, code: regCode, name: `${b.name} — Kassa 1`, cashAccountId: acc.id } });
    }
  }
  if (!(await prisma.cashAccount.findFirst({ where: { companyId, type: 'CASH_SAFE' } }))) {
    await prisma.cashAccount.create({ data: { companyId, type: 'CASH_SAFE', name: 'Əsas seyf' } });
    await prisma.cashAccount.create({ data: { companyId, type: 'BANK', name: 'Bank hesabı (demo)', bankName: 'Demo Bank' } });
  }
  if (!withProducts) return;

  const units = Object.fromEntries((await prisma.unit.findMany({ where: { companyId: null } })).map((u) => [u.code, u.id]));
  const cat =
    (await prisma.productCategory.findFirst({ where: { companyId, name: 'Ərzaq' } })) ??
    (await prisma.productCategory.create({ data: { companyId, name: 'Ərzaq', path: '' } }));
  if (!cat.path) await prisma.productCategory.update({ where: { id: cat.id }, data: { path: `/${cat.id}/` } });
  const demo = [
    { sku: 'SU-05', name: 'Mineral su 0,5 L', unit: 'pcs', sale: '0.60', cost: '0.30', barcode: '4760000000011', min: '24' },
    { sku: 'CAY-100', name: 'Qara çay 100 q', unit: 'pcs', sale: '4.50', cost: '3.10', barcode: '4760000000028', min: '10' },
    { sku: 'POM-KG', name: 'Pomidor', unit: 'kg', sale: '3.20', cost: '2.00', barcode: '2000000000015', min: '5' },
    { sku: 'SEKER-1', name: 'Şəkər tozu 1 kq', unit: 'pcs', sale: '2.10', cost: '1.55', barcode: '4760000000035', min: '10' },
    { sku: 'PAKET', name: 'Plastik paket', unit: 'pcs', sale: '0.10', cost: '0.03', barcode: '4760000000042', min: null },
  ];
  for (const d of demo) {
    if (await prisma.product.findFirst({ where: { companyId, sku: d.sku } })) continue;
    const p = await prisma.product.create({
      data: { companyId, sku: d.sku, name: d.name, unitId: units[d.unit]!, taxCategoryId: taxIds.VAT18!, categoryId: cat.id, minStock: d.min },
    });
    const v = await prisma.productVariant.create({ data: { companyId, productId: p.id, sku: d.sku, isDefault: true, salePrice: d.sale, purchasePrice: d.cost } });
    await prisma.productBarcode.create({ data: { companyId, variantId: v.id, barcode: d.barcode, isPrimary: true } });
  }
  if (!(await prisma.product.findFirst({ where: { companyId, sku: 'CATDIRILMA' } }))) {
    const p = await prisma.product.create({ data: { companyId, sku: 'CATDIRILMA', name: 'Çatdırılma xidməti', type: 'SERVICE', trackStock: false, unitId: units.pcs!, taxCategoryId: taxIds.VAT18! } });
    await prisma.productVariant.create({ data: { companyId, productId: p.id, sku: 'CATDIRILMA', isDefault: true, salePrice: '5.00' } });
  }
  for (const [code, name] of [['T-001', 'Azər Qida MMC'], ['T-002', 'Bakı Distribusiya']] as const) {
    if (!(await prisma.supplier.findFirst({ where: { companyId, code } }))) await prisma.supplier.create({ data: { companyId, code, name } });
  }
  if (!(await prisma.customer.findFirst({ where: { companyId, code: 'M-001' } }))) {
    await prisma.customer.create({ data: { companyId, code: 'M-001', name: 'Elvin Məmmədov (demo)', phone: '+994 50 000 00 00', creditLimit: '200.00' } });
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
