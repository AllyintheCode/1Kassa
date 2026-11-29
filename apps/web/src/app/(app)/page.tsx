'use client';

import Link from 'next/link';
import { AlertTriangle, ArrowRight, BadgePercent, Boxes, HandCoins, LayoutDashboard, Receipt, ScanBarcode, TrendingUp, Truck, Unlock } from 'lucide-react';
import { Area, AreaChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { azn, PageHeader, Panel, qty, StatCard, useApi } from '@/components/kit';
import { Button, Spinner } from '@/components/ui';
import { useAuth } from '@/lib/auth';
import { formatDateTime } from '@/lib/format';

interface Summary {
  today: { date: string; netSales: string; count: number };
  month: { netSales: string };
  series: Array<{ date: string; sales: string; returns: string; count: number }>;
  stockValue: string;
  lowStockCount: number;
  customerDebt: string;
  supplierDebt: string;
  openShifts: number;
  pendingTaxApprovals: number;
  unfiscalizedSales: number;
  topProducts: Array<{ name: string; quantity: string; amount: string }>;
  recentSales: Array<{ id: string; number: string; kind: string; total: string; date: string; customer: string | null }>;
}

const hello = () => {
  const h = Number(new Intl.DateTimeFormat('en', { hour: 'numeric', hour12: false, timeZone: 'Asia/Baku' }).format(new Date()));
  return h < 12 ? 'Sabahınız xeyir' : h < 18 ? 'Günortanız xeyir' : 'Axşamınız xeyir';
};

export default function DashboardPage() {
  const { user, can, permissionsLoaded } = useAuth();
  const allowed = permissionsLoaded && can('dashboard.read');
  const s = useApi<Summary>(['dashboard', 'summary'], allowed ? '/dashboard/summary' : null);
  const d = s.data;
  const chart = d?.series.map((x) => ({ label: x.date.slice(8, 10) + '.' + x.date.slice(5, 7), net: Number(x.sales) - Number(x.returns), count: x.count })) ?? [];

  return (
    <div className="mx-auto max-w-7xl space-y-6">
      <PageHeader
        icon={LayoutDashboard}
        title={`${hello()}, ${user?.fullName.split(' ')[0] ?? ''}`}
        description="Bütün göstəricilər keçirilmiş əməliyyatlardan real vaxtda hesablanır"
        actions={can('pos.sell') && (
          <Link href="/pos"><Button className="h-10"><ScanBarcode className="h-4 w-4" /> POS-u aç</Button></Link>
        )}
      />
      {!permissionsLoaded || (allowed && s.isLoading) ? (
        <Spinner />
      ) : !allowed ? (
        <Panel><p className="text-sm text-slate-500">İdarə paneli göstəricilərinə baxmaq icazəniz yoxdur.</p></Panel>
      ) : d ? (
        <>
          {(d.pendingTaxApprovals > 0 || d.unfiscalizedSales > 0 || d.lowStockCount > 0) && (
            <div className="grid gap-3 md:grid-cols-3">
              {d.pendingTaxApprovals > 0 && (
                <Link href="/catalog/tax" className="group flex items-center gap-3 rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900 hover:shadow-md">
                  <BadgePercent className="h-5 w-5 shrink-0" />
                  <span className="flex-1"><b>{d.pendingTaxApprovals}</b> vergi dərəcəsi təsdiq gözləyir — təsdiqsiz məhsullar satılmır</span>
                  <ArrowRight className="h-4 w-4 transition group-hover:translate-x-0.5" />
                </Link>
              )}
              {d.lowStockCount > 0 && (
                <Link href="/inventory/stock" className="group flex items-center gap-3 rounded-xl border border-red-200 bg-red-50 p-4 text-sm text-red-800 hover:shadow-md">
                  <Boxes className="h-5 w-5 shrink-0" />
                  <span className="flex-1"><b>{d.lowStockCount}</b> məhsulun qalığı minimumdan azdır</span>
                  <ArrowRight className="h-4 w-4 transition group-hover:translate-x-0.5" />
                </Link>
              )}
              {d.unfiscalizedSales > 0 && (
                <div className="flex items-center gap-3 rounded-xl border border-slate-200 bg-white p-4 text-sm text-slate-700">
                  <AlertTriangle className="h-5 w-5 shrink-0 text-amber-500" />
                  <span><b>{d.unfiscalizedSales}</b> çek fiskallaşdırılmayıb (SmartOne inteqrasiyası 6-cı mərhələdə)</span>
                </div>
              )}
            </div>
          )}

          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
            <StatCard icon={TrendingUp} label="Bu gün (xalis)" value={azn(d.today.netSales)} hint={`${d.today.count} çek`} tone="brand" />
            <StatCard icon={Receipt} label="Bu ay (xalis)" value={azn(d.month.netSales)} tone="green" />
            <StatCard icon={Boxes} label="Anbar dəyəri" value={azn(d.stockValue)} hint="maya dəyəri ilə" tone="violet" />
            <StatCard icon={Unlock} label="Açıq növbələr" value={d.openShifts} tone="slate" />
            <StatCard icon={HandCoins} label="Debitor borc" value={azn(d.customerDebt)} hint="müştərilərin borcu" tone="amber" />
            <StatCard icon={Truck} label="Kreditor borc" value={azn(d.supplierDebt)} hint="təchizatçılara borcumuz" tone="red" />
          </div>

          <div className="grid gap-4 lg:grid-cols-3">
            <Panel title="Son 14 gün — xalis satış" className="lg:col-span-2">
              {chart.every((c) => c.net === 0) ? (
                <p className="py-16 text-center text-sm text-slate-400">Hələ satış yoxdur. İlk satışı POS-dan edin.</p>
              ) : (
                <div className="h-64">
                  <ResponsiveContainer width="100%" height="100%">
                    <AreaChart data={chart} margin={{ top: 8, right: 8, left: -8, bottom: 0 }}>
                      <defs>
                        <linearGradient id="g" x1="0" y1="0" x2="0" y2="1">
                          <stop offset="0%" stopColor="#1f8fb8" stopOpacity={0.35} />
                          <stop offset="100%" stopColor="#1f8fb8" stopOpacity={0} />
                        </linearGradient>
                      </defs>
                      <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" vertical={false} />
                      <XAxis dataKey="label" tick={{ fontSize: 11, fill: '#64748b' }} axisLine={false} tickLine={false} />
                      <YAxis tick={{ fontSize: 11, fill: '#64748b' }} axisLine={false} tickLine={false} width={56} />
                      <Tooltip formatter={(v: number) => [azn(v.toFixed(2)), 'Xalis satış']} labelFormatter={(l) => `Tarix: ${l}`} contentStyle={{ borderRadius: 10, border: '1px solid #e2e8f0', fontSize: 12 }} />
                      <Area type="monotone" dataKey="net" stroke="#18769a" strokeWidth={2.5} fill="url(#g)" />
                    </AreaChart>
                  </ResponsiveContainer>
                </div>
              )}
            </Panel>
            <Panel title="Ən çox satılan (30 gün)">
              {d.topProducts.length === 0 ? (
                <p className="py-10 text-center text-sm text-slate-400">Məlumat yoxdur</p>
              ) : (
                <ol className="space-y-3">
                  {d.topProducts.map((p, i) => {
                    const max = Number(d.topProducts[0]!.amount) || 1;
                    return (
                      <li key={p.name}>
                        <div className="flex justify-between text-sm"><span className="truncate"><span className="mr-2 text-slate-400">{i + 1}.</span>{p.name}</span><b className="tabular-nums">{azn(p.amount)}</b></div>
                        <div className="mt-1 h-1.5 rounded-full bg-slate-100"><div className="h-1.5 rounded-full bg-gradient-to-r from-brand-500 to-cyan-400" style={{ width: `${(Number(p.amount) / max) * 100}%` }} /></div>
                        <p className="mt-0.5 text-xs text-slate-400">{qty(p.quantity)} vahid</p>
                      </li>
                    );
                  })}
                </ol>
              )}
            </Panel>
          </div>

          <Panel title="Son çeklər" actions={<Link href="/sales" className="text-sm text-brand-600 hover:underline">Hamısı →</Link>}>
            {d.recentSales.length === 0 ? (
              <p className="py-6 text-center text-sm text-slate-400">Hələ çek yoxdur</p>
            ) : (
              <ul className="divide-y divide-slate-100">
                {d.recentSales.map((r) => (
                  <li key={r.id} className="flex items-center justify-between py-2.5 text-sm">
                    <span><span className="font-mono text-xs font-medium">{r.number}</span><span className="ml-3 text-slate-500">{formatDateTime(r.date)}</span>{r.customer && <span className="ml-3 text-slate-600">{r.customer}</span>}</span>
                    <b className={r.kind === 'RETURN' ? 'text-violet-700' : ''}>{r.kind === 'RETURN' ? '−' : ''}{azn(r.total)}</b>
                  </li>
                ))}
              </ul>
            )}
          </Panel>
        </>
      ) : null}
    </div>
  );
}
