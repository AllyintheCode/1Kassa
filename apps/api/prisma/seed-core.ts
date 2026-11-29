import type { PrismaClient } from '@prisma/client';
import { PERMISSIONS, SYSTEM_ROLES, permissionModule, type PermissionCode } from '@birkassa/contracts';

/** System units with SmartOne itemUnitCode mapping (PDF §2.4). */
const SYSTEM_UNITS = [
  { code: 'pcs', name: 'ədəd', decimals: 0, fiscalUnitCode: '0' },
  { code: 'kg', name: 'kiloqram', decimals: 3, fiscalUnitCode: '1' },
  { code: 'l', name: 'litr', decimals: 3, fiscalUnitCode: '2' },
  { code: 'm', name: 'metr', decimals: 3, fiscalUnitCode: '3' },
  { code: 'm2', name: 'kvadrat metr', decimals: 3, fiscalUnitCode: '4' },
  { code: 'm3', name: 'kub metr', decimals: 3, fiscalUnitCode: '5' },
];

/**
 * Reference data needed in every environment (idempotent):
 * permission catalog, system role templates, system units.
 * Must run with the owner connection (system rows are not writable by erp_app).
 */
export async function seedSystemData(prisma: PrismaClient): Promise<void> {
  for (const [code, description] of Object.entries(PERMISSIONS)) {
    const module = permissionModule(code as PermissionCode);
    await prisma.permission.upsert({ where: { code }, create: { code, description, module }, update: { description, module } });
  }

  for (const r of SYSTEM_ROLES) {
    const existing = await prisma.role.findFirst({ where: { companyId: null, code: r.code } });
    const role = existing
      ? await prisma.role.update({ where: { id: existing.id }, data: { name: r.name, isSystem: true } })
      : await prisma.role.create({ data: { companyId: null, code: r.code, name: r.name, isSystem: true } });
    await prisma.$transaction([
      prisma.rolePermission.deleteMany({ where: { roleId: role.id } }),
      prisma.rolePermission.createMany({ data: r.permissions.map((permissionCode) => ({ roleId: role.id, permissionCode })) }),
    ]);
  }

  for (const u of SYSTEM_UNITS) {
    const existing = await prisma.unit.findFirst({ where: { companyId: null, code: u.code } });
    if (existing) await prisma.unit.update({ where: { id: existing.id }, data: u });
    else await prisma.unit.create({ data: { ...u, companyId: null } });
  }
}

export async function systemRoleId(prisma: PrismaClient, code: string): Promise<string> {
  const role = await prisma.role.findFirst({ where: { companyId: null, code } });
  if (!role) throw new Error(`System role ${code} missing — run seedSystemData first`);
  return role.id;
}
