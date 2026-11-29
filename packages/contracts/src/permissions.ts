/**
 * Permission catalog (docs/phase-1/04-api-and-rbac.md §3.1).
 * Code format: "<module>.<action>". Descriptions are Azerbaijani (UI default).
 */
export const PERMISSIONS = {
  'company.read': 'Şirkət məlumatlarına baxış',
  'company.manage': 'Şirkət məlumatlarının idarəsi',
  'branches.read': 'Filiallara baxış',
  'branches.manage': 'Filialların idarəsi',
  'warehouses.read': 'Anbarlara baxış',
  'warehouses.manage': 'Anbarların idarəsi',
  'registers.read': 'Kassalara baxış',
  'registers.manage': 'Kassaların idarəsi',
  'users.manage': 'İstifadəçilərin idarəsi',
  'roles.manage': 'Rolların idarəsi',
  'settings.manage': 'Tənzimləmələr',
  'products.read': 'Məhsullara baxış',
  'products.create': 'Məhsul yaratmaq',
  'products.update': 'Məhsulu dəyişmək',
  'products.delete': 'Məhsulu arxivləmək',
  'products.import': 'Məhsul idxalı',
  'prices.manage': 'Qiymətlərin idarəsi',
  'tax.read': 'Vergi tənzimləmələrinə baxış',
  'tax.manage': 'Vergi tənzimləmələrinin idarəsi',
  'tax.approve': 'Vergi dəyişikliyini təsdiqləmək',
  'inventory.read': 'Qalıqlara baxış',
  'inventory.receive': 'Malın qəbulu',
  'inventory.issue': 'Malın məxarici',
  'inventory.transfer': 'Anbarlararası köçürmə',
  'inventory.adjust': 'Qalıq düzəlişi',
  'inventory.writeoff': 'Silinmə',
  'inventory.stocktake': 'İnventarizasiya',
  'inventory.post': 'Anbar sənədini keçirmək',
  'inventory.reverse': 'Anbar sənədini storno etmək',
  'inventory.valuation': 'Anbar dəyərinə baxış',
  'inventory.negative_override': 'Mənfi qalığa icazə',
  'suppliers.read': 'Təchizatçılara baxış',
  'suppliers.manage': 'Təchizatçıların idarəsi',
  'procurement.read': 'Satınalmalara baxış',
  'procurement.create': 'Satınalma sifarişi yaratmaq',
  'procurement.approve': 'Satınalma sifarişini təsdiqləmək',
  'procurement.invoice': 'Alış qaiməsi',
  'customers.read': 'Müştərilərə baxış',
  'customers.manage': 'Müştərilərin idarəsi',
  'customers.credit_limit': 'Kredit limitinin idarəsi',
  'sales.read': 'Satışlara baxış',
  'sales.create': 'Satış yaratmaq',
  'sales.cancel': 'Satışı ləğv etmək',
  'sales.refund': 'Geri qaytarma',
  'sales.discount': 'Endirim tətbiqi',
  'sales.discount_override': 'Limitdən artıq endirim',
  'sales.price_override': 'Qiyməti dəyişmək',
  'pos.sell': 'POS-da satış',
  'payments.read': 'Ödənişlərə baxış',
  'payments.create': 'Ödəniş qeydiyyatı',
  'payments.allocate': 'Ödənişin bölüşdürülməsi',
  'cash.read': 'Kassa hərəkətlərinə baxış',
  'cash.shift': 'Növbənin açılması/bağlanması',
  'cash.deposit': 'Mədaxil',
  'cash.withdraw': 'Məxaric',
  'finance.read': 'Maliyyəyə baxış',
  'finance.manage': 'Maliyyənin idarəsi',
  'finance.expenses': 'Xərclər',
  'fiscal.read': 'Fiskal əməliyyatlara baxış',
  'fiscal.sale': 'Fiskal satış',
  'fiscal.refund': 'Fiskal qaytarma',
  'fiscal.rollback': 'Fiskal çekin ləğvi',
  'fiscal.shift': 'Fiskal növbə',
  'fiscal.reports': 'Fiskal hesabatlar',
  'fiscal.reprint': 'Çekin təkrar çapı',
  'fiscal.correction': 'Korreksiya çeki',
  'fiscal.audit': 'Kassa yoxlanışı',
  'fiscal.configure': 'Fiskal qurğuların tənzimlənməsi',
  'fiscal.reconcile': 'Fiskal uzlaşdırma',
  'fiscal.reconcile.approve': 'Fiskal uzlaşdırmanın təsdiqi',
  'accounting.read': 'Mühasibatlığa baxış',
  'accounting.create': 'Müxabirləşmə yaratmaq',
  'accounting.post': 'Müxabirləşməni keçirmək',
  'accounting.reverse': 'Müxabirləşməni storno etmək',
  'accounting.configure': 'Hesablar planının idarəsi',
  'accounting.close': 'Dövrü bağlamaq',
  'accounting.reopen': 'Dövrü yenidən açmaq',
  'reports.read': 'Hesabatlara baxış',
  'reports.export': 'Hesabatların ixracı',
  'dashboard.read': 'İdarə paneli',
  'audit.read': 'Audit jurnalına baxış',
} as const;

export type PermissionCode = keyof typeof PERMISSIONS;
export const PERMISSION_CODES = Object.keys(PERMISSIONS) as PermissionCode[];

export function permissionModule(code: PermissionCode): string {
  return code.split('.')[0]!;
}

const all = PERMISSION_CODES;
const startsWith = (...prefixes: string[]): PermissionCode[] => all.filter((p) => prefixes.some((x) => p.startsWith(x)));
const reads = all.filter((p) => p.endsWith('.read'));
const except = (list: PermissionCode[], excluded: string[]) => list.filter((p) => !excluded.includes(p));

/**
 * Default company roles (docs/phase-1/04-api-and-rbac.md §3.2).
 * Super Admin is a platform flag (users.isPlatformAdmin), not a company role.
 * These are templates; companies may later compose custom roles.
 */
export const SYSTEM_ROLES: ReadonlyArray<{ code: string; name: string; branchScoped: boolean; permissions: PermissionCode[] }> = ([
  { code: 'company_owner', name: 'Şirkət sahibi', branchScoped: false, permissions: all },
  {
    code: 'company_admin',
    name: 'Şirkət administratoru',
    branchScoped: false,
    permissions: except(all, ['accounting.post', 'accounting.reverse', 'accounting.close', 'accounting.reopen', 'tax.approve']),
  },
  {
    code: 'general_manager',
    name: 'Baş menecer',
    branchScoped: false,
    permissions: except(
      all.filter((p) => !p.startsWith('accounting.') || p === 'accounting.read'),
      ['users.manage', 'roles.manage', 'fiscal.configure', 'fiscal.reconcile.approve', 'tax.manage', 'tax.approve', 'audit.read'],
    ),
  },
  {
    code: 'branch_manager',
    name: 'Filial meneceri',
    branchScoped: true,
    permissions: [
      ...startsWith('inventory.', 'sales.', 'customers.', 'payments.', 'cash.'),
      'pos.sell', 'company.read', 'branches.read', 'warehouses.read', 'registers.read', 'products.read', 'suppliers.read', 'procurement.read',
      'fiscal.read', 'fiscal.sale', 'fiscal.refund', 'fiscal.rollback', 'fiscal.shift', 'fiscal.reports', 'fiscal.reprint', 'fiscal.reconcile',
      'reports.read', 'dashboard.read',
    ],
  },
  {
    code: 'accountant',
    name: 'Mühasib',
    branchScoped: false,
    permissions: [
      ...new Set<PermissionCode>([
        ...startsWith('accounting.', 'finance.', 'tax.'),
        ...reads,
        'inventory.valuation', 'procurement.invoice', 'payments.create', 'payments.allocate', 'fiscal.reports', 'reports.export', 'dashboard.read',
      ]),
    ],
  },
  {
    code: 'cashier',
    name: 'Kassir',
    branchScoped: true,
    permissions: [
      'pos.sell', 'sales.read', 'sales.create', 'sales.discount', 'products.read', 'customers.read', 'customers.manage', 'inventory.read',
      'payments.create', 'cash.shift', 'cash.deposit', 'fiscal.sale', 'fiscal.shift', 'fiscal.reprint', 'fiscal.reports', 'company.read', 'branches.read',
    ],
  },
  {
    code: 'warehouse_manager',
    name: 'Anbar müdiri',
    branchScoped: true,
    permissions: [...startsWith('inventory.'), 'products.read', 'warehouses.read', 'suppliers.read', 'procurement.read', 'company.read', 'branches.read', 'reports.read', 'dashboard.read'],
  },
  {
    code: 'sales_manager',
    name: 'Satış meneceri',
    branchScoped: false,
    permissions: [...startsWith('sales.', 'customers.', 'products.', 'prices.'), 'pos.sell', 'payments.read', 'inventory.read', 'company.read', 'branches.read', 'reports.read', 'dashboard.read'],
  },
  {
    code: 'procurement_manager',
    name: 'Satınalma meneceri',
    branchScoped: false,
    permissions: [...startsWith('procurement.', 'suppliers.'), 'inventory.read', 'inventory.receive', 'products.read', 'company.read', 'branches.read', 'reports.read', 'dashboard.read'],
  },
  { code: 'auditor', name: 'Auditor', branchScoped: false, permissions: [...reads, 'reports.export', 'dashboard.read'] },
  { code: 'read_only', name: 'Yalnız baxış', branchScoped: false, permissions: except(reads, ['audit.read']).concat('dashboard.read') },
] as Array<{ code: string; name: string; branchScoped: boolean; permissions: PermissionCode[] }>).map((r) => ({
  ...r,
  permissions: [...new Set(r.permissions)].sort(),
}));
