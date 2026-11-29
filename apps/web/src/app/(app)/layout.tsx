'use client';

import { usePathname, useRouter } from 'next/navigation';
import Link from 'next/link';
import { useEffect, useState, type ReactNode } from 'react';
import {
  ArrowLeftRight,
  BadgePercent,
  BarChart3,
  BookOpenCheck,
  Boxes,
  Building2,
  ChevronDown,
  ClipboardCheck,
  FileClock,
  FileText,
  FolderTree,
  Landmark,
  LayoutDashboard,
  LogOut,
  Menu,
  Package,
  Receipt,
  ScanBarcode,
  ShoppingBag,
  Store,
  Truck,
  Users,
  Warehouse,
  X,
  type LucideIcon,
} from 'lucide-react';
import type { PermissionCode } from '@birkassa/contracts';
import { Toaster } from '@/components/kit';
import { Spinner } from '@/components/ui';
import { useAuth } from '@/lib/auth';
import { cn } from '@/lib/format';

interface NavItem {
  label: string;
  icon: LucideIcon;
  href?: string;
  permission?: PermissionCode;
  /** Roadmap phase in which the module is delivered (shown disabled until then). */
  phase?: number;
}

const NAV: Array<{ group: string; items: NavItem[] }> = [
  {
    group: 'Əsas',
    items: [
      { label: 'İdarə paneli', icon: LayoutDashboard, href: '/' },
      { label: 'POS kassa', icon: ScanBarcode, href: '/pos', permission: 'pos.sell' },
    ],
  },
  {
    group: 'Satış',
    items: [
      { label: 'Satışlar', icon: Receipt, href: '/sales', permission: 'sales.read' },
      { label: 'Müştərilər', icon: Users, href: '/sales/customers', permission: 'customers.read' },
    ],
  },
  {
    group: 'Kataloq',
    items: [
      { label: 'Məhsullar', icon: Package, href: '/catalog/products', permission: 'products.read' },
      { label: 'Kateqoriya və vahidlər', icon: FolderTree, href: '/catalog/settings', permission: 'products.read' },
      { label: 'Vergilər', icon: BadgePercent, href: '/catalog/tax', permission: 'tax.read' },
    ],
  },
  {
    group: 'Anbar',
    items: [
      { label: 'Qalıqlar', icon: Boxes, href: '/inventory/stock', permission: 'inventory.read' },
      { label: 'Anbar sənədləri', icon: ArrowLeftRight, href: '/inventory/documents', permission: 'inventory.read' },
      { label: 'İnventarizasiya', icon: ClipboardCheck, href: '/inventory/stocktakes', permission: 'inventory.read' },
      { label: 'Anbarlar', icon: Warehouse, href: '/inventory/warehouses', permission: 'warehouses.read' },
    ],
  },
  {
    group: 'Satınalma',
    items: [
      { label: 'Təchizatçılar', icon: Truck, href: '/procurement/suppliers', permission: 'suppliers.read' },
      { label: 'Sifarişlər', icon: ShoppingBag, href: '/procurement/orders', permission: 'procurement.read' },
      { label: 'Alış qaimələri', icon: FileText, href: '/procurement/invoices', permission: 'procurement.read' },
    ],
  },
  {
    group: 'Maliyyə',
    items: [
      { label: 'Kassa və hesablar', icon: Landmark, href: '/finance/cash', permission: 'cash.read' },
      { label: 'Fiskal əməliyyatlar', icon: Receipt, phase: 6 },
      { label: 'Mühasibatlıq', icon: BookOpenCheck, phase: 7 },
      { label: 'Hesabatlar', icon: BarChart3, phase: 8 },
    ],
  },
  {
    group: 'Tənzimləmələr',
    items: [
      { label: 'Şirkət', icon: Building2, href: '/settings/company', permission: 'company.read' },
      { label: 'Filiallar', icon: Store, href: '/settings/branches', permission: 'branches.read' },
      { label: 'Audit jurnalı', icon: FileClock, href: '/settings/audit', permission: 'audit.read' },
    ],
  },
];

const initials = (name: string) =>
  name
    .split(/\s+/)
    .map((p) => p[0])
    .slice(0, 2)
    .join('')
    .toUpperCase();

export default function AppLayout({ children }: { children: ReactNode }) {
  const { status, user, companyId, setCompanyId, logout, can, permissionsLoaded } = useAuth();
  const router = useRouter();
  const pathname = usePathname();
  const [mobileOpen, setMobileOpen] = useState(false);

  useEffect(() => {
    if (status === 'anonymous') router.replace('/login');
  }, [status, router]);
  useEffect(() => setMobileOpen(false), [pathname]);

  if (status !== 'authenticated' || !user) {
    return (
      <div className="flex min-h-screen items-center justify-center">
        <Spinner label="Sessiya yoxlanılır…" />
      </div>
    );
  }
  if (!companyId) {
    return (
      <div className="mx-auto max-w-md p-10 text-center text-sm text-slate-600">
        Hesabınız heç bir şirkətə bağlı deyil. Administratorla əlaqə saxlayın.
        <div className="mt-4">
          <button className="text-brand-600 underline" onClick={() => void logout()}>Çıxış</button>
        </div>
      </div>
    );
  }

  const active = (href: string) => (href === '/' ? pathname === '/' : pathname === href || pathname.startsWith(`${href}/`)) && !(href === '/sales' && pathname.startsWith('/sales/'));
  const current = NAV.flatMap((g) => g.items).find((i) => i.href && active(i.href));
  const company = user.memberships.find((m) => m.companyId === companyId);

  const sidebar = (
    <div className="flex h-full flex-col">
      <div className="flex h-16 items-center gap-3 px-5">
        <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-gradient-to-br from-cyan-400 to-brand-600 text-sm font-black text-white shadow-lg shadow-cyan-500/20">B</div>
        <div>
          <p className="text-[15px] font-bold leading-tight text-white">BirKassa</p>
          <p className="text-[11px] leading-tight text-slate-400">ERP · Azərbaycan</p>
        </div>
      </div>
      <nav className="flex-1 space-y-5 overflow-y-auto px-3 pb-6 pt-2" aria-label="Əsas menyu">
        {NAV.map((g) => {
          const items = g.items.filter((i) => !i.permission || (permissionsLoaded && can(i.permission)));
          if (!items.length) return null;
          return (
            <div key={g.group}>
              <p className="px-3 pb-1.5 text-[10px] font-semibold uppercase tracking-[0.12em] text-slate-500">{g.group}</p>
              <ul className="space-y-0.5">
                {items.map((item) => {
                  const Icon = item.icon;
                  if (!item.href) {
                    return (
                      <li key={item.label}>
                        <span className="flex cursor-not-allowed items-center gap-3 rounded-lg px-3 py-2 text-sm text-slate-600" title={`Bu modul ${item.phase}-ci mərhələdə hazırlanacaq`} aria-disabled="true">
                          <Icon className="h-4 w-4" aria-hidden />
                          <span className="flex-1">{item.label}</span>
                          <span className="rounded bg-slate-800 px-1.5 py-0.5 text-[10px] text-slate-500">{item.phase}</span>
                        </span>
                      </li>
                    );
                  }
                  const on = active(item.href);
                  return (
                    <li key={item.label}>
                      <Link
                        href={item.href}
                        className={cn(
                          'group flex items-center gap-3 rounded-lg px-3 py-2 text-sm transition-colors',
                          on ? 'bg-gradient-to-r from-brand-600 to-brand-500 font-medium text-white shadow-md shadow-brand-900/40' : 'text-slate-300 hover:bg-white/5 hover:text-white',
                        )}
                      >
                        <Icon className={cn('h-4 w-4', on ? 'text-white' : 'text-slate-500 group-hover:text-cyan-300')} aria-hidden />
                        {item.label}
                      </Link>
                    </li>
                  );
                })}
              </ul>
            </div>
          );
        })}
      </nav>
      <div className="border-t border-white/5 p-3">
        <div className="flex items-center gap-3 rounded-lg px-2 py-2">
          <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-slate-700 text-xs font-semibold text-white">{initials(user.fullName)}</div>
          <div className="min-w-0 flex-1">
            <p className="truncate text-sm font-medium text-white">{user.fullName}</p>
            <p className="truncate text-xs text-slate-400">{user.email}</p>
          </div>
          <button onClick={() => void logout().then(() => router.replace('/login'))} className="rounded-md p-2 text-slate-400 hover:bg-white/5 hover:text-white" aria-label="Çıxış" title="Çıxış">
            <LogOut className="h-4 w-4" />
          </button>
        </div>
      </div>
    </div>
  );

  return (
    <div className="flex min-h-screen bg-slate-50">
      <aside className="fixed inset-y-0 left-0 z-30 hidden w-64 bg-[#0b1726] lg:block">{sidebar}</aside>
      {mobileOpen && (
        <div className="fixed inset-0 z-40 bg-slate-950/60 backdrop-blur-sm lg:hidden" onClick={() => setMobileOpen(false)}>
          <aside className="relative h-full w-72 bg-[#0b1726]" onClick={(e) => e.stopPropagation()}>
            <button onClick={() => setMobileOpen(false)} className="absolute right-3 top-4 rounded p-1 text-slate-400" aria-label="Menyunu bağla">
              <X className="h-5 w-5" />
            </button>
            {sidebar}
          </aside>
        </div>
      )}
      <div className="flex min-w-0 flex-1 flex-col lg:pl-64">
        <header className="sticky top-0 z-20 flex h-14 items-center gap-3 border-b border-slate-200/80 bg-white/80 px-4 backdrop-blur-md sm:px-6">
          <button className="rounded-md p-1.5 hover:bg-slate-100 lg:hidden" onClick={() => setMobileOpen(true)} aria-label="Menyunu aç">
            <Menu className="h-5 w-5" />
          </button>
          <p className="hidden text-sm font-medium text-slate-500 sm:block">{current?.label ?? 'BirKassa'}</p>
          <div className="ml-auto flex items-center gap-2">
            <label className="relative flex items-center">
              <span className="sr-only">Aktiv şirkət</span>
              <Building2 className="pointer-events-none absolute left-2.5 h-4 w-4 text-brand-600" aria-hidden />
              <select
                value={companyId}
                onChange={(e) => setCompanyId(e.target.value)}
                className="h-9 max-w-[16rem] appearance-none truncate rounded-lg border border-slate-200 bg-white py-0 pl-8 pr-8 text-sm font-medium shadow-sm hover:border-slate-300"
                title={company?.companyName}
              >
                {user.memberships.map((m) => (
                  <option key={m.companyId} value={m.companyId}>
                    {m.companyName}
                  </option>
                ))}
              </select>
              <ChevronDown className="pointer-events-none absolute right-2.5 h-4 w-4 text-slate-400" aria-hidden />
            </label>
          </div>
        </header>
        <main className="flex-1 p-4 sm:p-6">{children}</main>
      </div>
      <Toaster />
    </div>
  );
}
