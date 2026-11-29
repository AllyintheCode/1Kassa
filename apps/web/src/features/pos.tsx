'use client';

import { Banknote, CreditCard, HandCoins, Minus, Plus, ScanBarcode, ShoppingCart, Trash2, User, X } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { priceLine } from '@birkassa/money';
import { Alert, Button, Dialog, Input, Spinner } from '@/components/ui';
import { azn, errorMessage, qty, Select, toast, useApi, useDebounced, type ItemRow } from '@/components/kit';
import { useQueryClient } from '@tanstack/react-query';
import { useAuth } from '@/lib/auth';
import { cn } from '@/lib/format';
import { OpenShiftButton, ReceiptView, useRegisters, type SaleFull } from './sales';
import type { Party } from './procurement';

interface CartLine { item: ItemRow; quantity: string; discount: string }
type Method = 'CASH' | 'CARD' | 'CREDIT';
const REG_KEY = 'bk.pos.register';

function lineTotal(l: CartLine): number {
  try {
    return Number(priceLine({ quantity: l.quantity || '0', unitPrice: l.item.salePrice, discountAmount: l.discount || '0', taxRate: '0', taxKind: 'VAT_EXEMPT' }).netAmount);
  } catch {
    return NaN;
  }
}

export function PosPage() {
  const { request, can, companyId, user } = useAuth();
  const qc = useQueryClient();
  const regs = useRegisters();
  const [registerId, setRegisterId] = useState('');
  const [term, setTerm] = useState('');
  const [cart, setCart] = useState<CartLine[]>([]);
  const [customer, setCustomer] = useState<Party | null>(null);
  const [pickCustomer, setPickCustomer] = useState(false);
  const [paying, setPaying] = useState(false);
  const [receipt, setReceipt] = useState<SaleFull | null>(null);
  const scan = useRef<HTMLInputElement>(null);
  const search = useDebounced(term, 150);

  useEffect(() => {
    if (registerId || !regs.data?.length) return;
    let saved: string | null = null;
    try {
      saved = window.localStorage.getItem(REG_KEY);
    } catch {
      /* ignore */
    }
    const pick = regs.data.find((r) => r.id === saved) ?? regs.data.find((r) => r.openShift) ?? regs.data[0]!;
    setRegisterId(pick.id);
  }, [regs.data, registerId]);
  const register = regs.data?.find((r) => r.id === registerId);
  const warehouseId = register?.warehouse.id;

  const tiles = useApi<ItemRow[]>(['pos-tiles', search, warehouseId], warehouseId ? '/products/search' : null, { q: search, warehouseId, limit: 24 });

  const add = useCallback((item: ItemRow, q = '1') => {
    setCart((c) => {
      const i = c.findIndex((l) => l.item.variantId === item.variantId);
      if (i >= 0) return c.map((l, j) => (j === i ? { ...l, quantity: String(Number(l.quantity) + Number(q)) } : l));
      return [...c, { item, quantity: q, discount: '' }];
    });
  }, []);

  const scanCode = async () => {
    const code = term.trim();
    if (!code) return;
    try {
      const r = await request<ItemRow>('/products/lookup', { query: { code, warehouseId } });
      add(r.data);
      setTerm('');
    } catch (e) {
      if (tiles.data?.length === 1) {
        add(tiles.data[0]!);
        setTerm('');
      } else toast(errorMessage(e), 'error');
    }
  };

  const total = useMemo(() => cart.reduce((a, l) => a + (Number.isFinite(lineTotal(l)) ? lineTotal(l) : 0), 0), [cart]);
  const count = cart.reduce((a, l) => a + Number(l.quantity || 0), 0);
  const invalid = cart.some((l) => !Number.isFinite(lineTotal(l)) || Number(l.quantity) <= 0);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'F2') {
        e.preventDefault();
        scan.current?.focus();
      }
      if (e.key === 'F9' && cart.length && !invalid && register?.openShift) {
        e.preventDefault();
        setPaying(true);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [cart.length, invalid, register?.openShift]);

  const done = (sale: SaleFull) => {
    setReceipt(sale);
    setCart([]);
    setCustomer(null);
    setPaying(false);
    void qc.invalidateQueries({ queryKey: [companyId] });
  };

  if (regs.isLoading) return <Spinner />;
  if (!regs.data?.length) return <Alert tone="amber">Kassa yoxdur. Kassa və maliyyə bölməsində kassa yaradın.</Alert>;

  return (
    <div className="-m-4 flex h-[calc(100vh-3.5rem)] flex-col bg-slate-100 sm:-m-6 lg:flex-row">
      {/* left: catalog */}
      <section className="flex min-h-0 flex-1 flex-col p-3 sm:p-4">
        <div className="mb-3 flex flex-wrap items-center gap-2">
          <div className="relative min-w-[16rem] flex-1">
            <ScanBarcode className="pointer-events-none absolute left-3 top-3 h-5 w-5 text-brand-600" />
            <input
              ref={scan}
              autoFocus
              value={term}
              onChange={(e) => setTerm(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && (e.preventDefault(), void scanCode())}
              placeholder="Barkodu oxudun və ya axtarın (F2)"
              className="h-11 w-full rounded-xl border border-slate-200 bg-white pl-10 pr-3 text-base shadow-sm outline-none focus:border-brand-500 focus:ring-2 focus:ring-brand-500/20"
              aria-label="Barkod və ya axtarış"
            />
          </div>
          <Select
            className="h-11 w-auto min-w-[12rem] rounded-xl"
            value={registerId}
            onChange={(e) => {
              setRegisterId(e.target.value);
              try {
                window.localStorage.setItem(REG_KEY, e.target.value);
              } catch {
                /* ignore */
              }
            }}
            aria-label="Kassa"
          >
            {regs.data.map((r) => (
              <option key={r.id} value={r.id}>
                {r.name} {r.openShift ? '● açıq' : '○ bağlı'}
              </option>
            ))}
          </Select>
        </div>
        {register && !register.openShift && (
          <div className="mb-3 flex items-center justify-between gap-3 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
            <span>Bu kassada növbə açıq deyil — satış etmək üçün növbəni açın.</span>
            {can('cash.shift') && <OpenShiftButton register={register} />}
          </div>
        )}
        <div className="grid min-h-0 flex-1 auto-rows-min grid-cols-2 gap-2 overflow-y-auto pb-2 sm:grid-cols-3 xl:grid-cols-4">
          {tiles.data?.map((t) => {
            const out = t.trackStock && Number(t.stock ?? 0) <= 0;
            return (
              <button
                key={t.variantId}
                onClick={() => add(t)}
                className={cn(
                  'group flex min-h-[92px] flex-col justify-between rounded-xl border bg-white p-3 text-left shadow-sm transition hover:-translate-y-0.5 hover:border-brand-400 hover:shadow-md active:translate-y-0',
                  out ? 'border-red-100 opacity-70' : 'border-slate-200',
                )}
              >
                <span className="line-clamp-2 text-sm font-medium text-slate-800">{t.name}</span>
                <span className="mt-2 flex items-end justify-between">
                  <span className="text-base font-semibold text-brand-700">{azn(t.salePrice)}</span>
                  {t.trackStock && <span className={cn('text-xs', out ? 'text-red-600' : 'text-slate-400')}>{qty(t.stock, t.unitCode)}</span>}
                </span>
              </button>
            );
          })}
          {tiles.data?.length === 0 && <p className="col-span-full py-10 text-center text-sm text-slate-500">Məhsul tapılmadı</p>}
        </div>
      </section>

      {/* right: cart */}
      <aside className="flex w-full flex-col border-t border-slate-200 bg-white lg:w-[26rem] lg:border-l lg:border-t-0">
        <header className="flex items-center justify-between border-b border-slate-100 px-4 py-3">
          <span className="flex items-center gap-2 font-semibold"><ShoppingCart className="h-5 w-5 text-brand-600" /> Səbət <span className="rounded-full bg-brand-50 px-2 text-xs text-brand-700">{qty(String(count))}</span></span>
          <div className="flex items-center gap-1">
            <Button variant="ghost" className="h-8 px-2 text-xs" onClick={() => setPickCustomer(true)}>
              <User className="h-4 w-4" /> {customer ? customer.name : 'Müştəri'}
            </Button>
            {customer && <button className="rounded p-1 text-slate-400 hover:text-red-600" onClick={() => setCustomer(null)} aria-label="Müştərini sil"><X className="h-4 w-4" /></button>}
            {cart.length > 0 && <button className="rounded p-1.5 text-slate-400 hover:bg-red-50 hover:text-red-600" onClick={() => setCart([])} aria-label="Səbəti təmizlə"><Trash2 className="h-4 w-4" /></button>}
          </div>
        </header>
        <div className="min-h-[10rem] flex-1 overflow-y-auto">
          {cart.length === 0 ? (
            <div className="flex h-full flex-col items-center justify-center gap-2 p-8 text-center text-sm text-slate-400">
              <ScanBarcode className="h-10 w-10" />Barkodu oxudun və ya məhsula toxunun
            </div>
          ) : (
            cart.map((l, i) => {
              const step = l.item.unitDecimals ? 0.1 : 1;
              const set = (patch: Partial<CartLine>) => setCart((c) => c.map((x, j) => (j === i ? { ...x, ...patch } : x)));
              const lt = lineTotal(l);
              return (
                <div key={l.item.variantId} className="border-b border-slate-100 px-4 py-2.5">
                  <div className="flex items-start justify-between gap-2">
                    <span className="text-sm font-medium leading-tight">{l.item.name}</span>
                    <span className="whitespace-nowrap text-sm font-semibold tabular-nums">{Number.isFinite(lt) ? azn(lt.toFixed(2)) : '—'}</span>
                  </div>
                  <div className="mt-1.5 flex items-center gap-1.5">
                    <button className="flex h-8 w-8 items-center justify-center rounded-lg border border-slate-200 hover:bg-slate-50" onClick={() => (Number(l.quantity) - step <= 0 ? setCart((c) => c.filter((_, j) => j !== i)) : set({ quantity: String(+(Number(l.quantity) - step).toFixed(3)) }))} aria-label="Azalt"><Minus className="h-3.5 w-3.5" /></button>
                    <input className="h-8 w-16 rounded-lg border border-slate-200 text-center text-sm tabular-nums" value={l.quantity} onChange={(e) => set({ quantity: e.target.value.replace(',', '.') })} aria-label="Miqdar" />
                    <button className="flex h-8 w-8 items-center justify-center rounded-lg border border-slate-200 hover:bg-slate-50" onClick={() => set({ quantity: String(+(Number(l.quantity) + step).toFixed(3)) })} aria-label="Artır"><Plus className="h-3.5 w-3.5" /></button>
                    <span className="ml-1 text-xs text-slate-500">× {azn(l.item.salePrice)}</span>
                    {can('sales.discount') && (
                      <input className="ml-auto h-8 w-20 rounded-lg border border-slate-200 px-2 text-right text-xs" placeholder="endirim ₼" value={l.discount} onChange={(e) => set({ discount: e.target.value.replace(',', '.') })} aria-label="Endirim" />
                    )}
                  </div>
                </div>
              );
            })
          )}
        </div>
        <footer className="border-t border-slate-200 bg-slate-50 p-4">
          <div className="mb-3 flex items-end justify-between">
            <span className="text-sm text-slate-500">Ödəniləcək</span>
            <span className="text-3xl font-bold tabular-nums text-slate-900">{azn(total.toFixed(2))}</span>
          </div>
          <Button className="h-12 w-full text-base" disabled={!cart.length || invalid || !register?.openShift} onClick={() => setPaying(true)}>
            Ödəniş (F9)
          </Button>
          <p className="mt-2 text-center text-[11px] text-slate-400">{user?.fullName} · {register?.name} · çek fiskal deyil (6-cı mərhələ)</p>
        </footer>
      </aside>

      {paying && register && <PayDialog total={total} cart={cart} registerId={register.id} customer={customer} onClose={() => setPaying(false)} onDone={done} />}
      {pickCustomer && <CustomerPicker onPick={(c) => (setCustomer(c), setPickCustomer(false))} onClose={() => setPickCustomer(false)} />}
      <Dialog open={!!receipt} title="Satış tamamlandı" onClose={() => (setReceipt(null), scan.current?.focus())}>
        {receipt && (
          <div className="space-y-3">
            {receipt.change && Number(receipt.change) > 0 && <div className="rounded-xl bg-emerald-50 p-4 text-center"><p className="text-sm text-emerald-700">Qalıq (sdaça)</p><p className="text-3xl font-bold text-emerald-700">{azn(receipt.change)}</p></div>}
            <ReceiptView sale={receipt} />
            <div className="flex justify-end gap-2">
              <Button variant="secondary" onClick={() => window.print()}>Çap et</Button>
              <Button autoFocus onClick={() => (setReceipt(null), scan.current?.focus())}>Yeni satış</Button>
            </div>
          </div>
        )}
      </Dialog>
    </div>
  );
}

function PayDialog({ total, cart, registerId, customer, onClose, onDone }: { total: number; cart: CartLine[]; registerId: string; customer: Party | null; onClose: () => void; onDone: (s: SaleFull) => void }) {
  const { request } = useAuth();
  const [amounts, setAmounts] = useState<Record<Method, string>>({ CASH: total.toFixed(2), CARD: '', CREDIT: '' });
  const [busy, setBusy] = useState(false);
  const key = useRef(crypto.randomUUID()); // same key for retries of this payment → no duplicate sale
  const paid = Object.values(amounts).reduce((a, v) => a + Number(v || 0), 0);
  const nonCash = Number(amounts.CARD || 0) + Number(amounts.CREDIT || 0);
  const change = Math.max(0, paid - total);
  const short = Math.max(0, total - paid);
  const setOnly = (m: Method) => setAmounts({ CASH: '', CARD: '', CREDIT: '', [m]: total.toFixed(2) });
  const submit = async () => {
    setBusy(true);
    try {
      const r = await request<SaleFull>('/pos/checkout', {
        method: 'POST',
        body: {
          cashRegisterId: registerId,
          customerId: customer?.id ?? null,
          lines: cart.map((l) => ({ variantId: l.item.variantId, quantity: l.quantity, discountAmount: l.discount || null })),
          payments: (Object.entries(amounts) as Array<[Method, string]>).filter(([, v]) => Number(v) > 0).map(([method, amount]) => ({ method, amount: Number(amount).toFixed(2) })),
        },
        headers: { 'Idempotency-Key': key.current },
      });
      onDone(r.data);
    } catch (e) {
      toast(errorMessage(e), 'error');
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog open title={`Ödəniş — ${azn(total.toFixed(2))}`} onClose={onClose}>
      <div className="space-y-4">
        <div className="grid grid-cols-3 gap-2">
          {([['CASH', 'Nağd', Banknote], ['CARD', 'Kart', CreditCard], ['CREDIT', 'Nisyə', HandCoins]] as const).map(([m, label, Icon]) => (
            <button key={m} type="button" onClick={() => setOnly(m)} disabled={m === 'CREDIT' && !customer} className={cn('flex flex-col items-center gap-1 rounded-xl border p-3 text-sm font-medium transition disabled:opacity-40', Number(amounts[m]) > 0 ? 'border-brand-500 bg-brand-50 text-brand-700' : 'border-slate-200 hover:bg-slate-50')}>
              <Icon className="h-6 w-6" />{label}
            </button>
          ))}
        </div>
        {!customer && <p className="text-xs text-slate-500">Nisyə satış üçün əvvəlcə müştəri seçin.</p>}
        <div className="space-y-2">
          {(['CASH', 'CARD', 'CREDIT'] as const).map((m) => (
            <label key={m} className="flex items-center gap-3">
              <span className="w-20 text-sm text-slate-600">{{ CASH: 'Nağd', CARD: 'Kart', CREDIT: 'Nisyə' }[m]}</span>
              <Input className="text-right text-lg tabular-nums" inputMode="decimal" disabled={m === 'CREDIT' && !customer} value={amounts[m]} onChange={(e) => setAmounts({ ...amounts, [m]: e.target.value.replace(',', '.') })} />
            </label>
          ))}
        </div>
        <div className="flex flex-wrap gap-2">
          {[5, 10, 20, 50, 100, 200].filter((n) => n >= total - nonCash).slice(0, 5).map((n) => (
            <button key={n} type="button" onClick={() => setAmounts({ ...amounts, CASH: String(n) })} className="rounded-lg border border-slate-200 px-3 py-1.5 text-sm hover:bg-slate-50">{n} ₼</button>
          ))}
        </div>
        <div className="rounded-xl bg-slate-50 p-3 text-sm">
          <p className="flex justify-between"><span>Ödənilir</span><b className="tabular-nums">{azn(paid.toFixed(2))}</b></p>
          {short > 0 ? <p className="flex justify-between text-red-600"><span>Çatmır</span><b>{azn(short.toFixed(2))}</b></p> : <p className="flex justify-between text-emerald-700"><span>Qalıq (sdaça)</span><b className="text-lg">{azn(change.toFixed(2))}</b></p>}
        </div>
        {nonCash > total && <Alert>Kart və nisyə məbləği yekundan çox ola bilməz.</Alert>}
        <Button className="h-12 w-full text-base" loading={busy} disabled={short > 0 || nonCash > total} onClick={() => void submit()}>Satışı tamamla</Button>
      </div>
    </Dialog>
  );
}

function CustomerPicker({ onPick, onClose }: { onPick: (c: Party) => void; onClose: () => void }) {
  const [q, setQ] = useState('');
  const term = useDebounced(q, 200);
  const list = useApi<Party[]>(['pos-customers', term], '/customers', { q: term || undefined, pageSize: 20 });
  return (
    <Dialog open title="Müştəri seçin" onClose={onClose}>
      <div className="space-y-2">
        <Input autoFocus placeholder="Ad, telefon, kod" value={q} onChange={(e) => setQ(e.target.value)} />
        <div className="max-h-72 overflow-y-auto">
          {list.data?.map((c) => (
            <button key={c.id} onClick={() => onPick(c)} className="flex w-full items-center justify-between rounded-lg px-3 py-2 text-left text-sm hover:bg-brand-50">
              <span><b>{c.name}</b> <span className="text-xs text-slate-500">{c.phone ?? c.code}</span></span>
              <span className={cn('text-xs', Number(c.balance) > 0 ? 'text-red-600' : 'text-slate-400')}>borc {azn(c.balance)}{c.creditLimit ? ` / ${azn(c.creditLimit)}` : ''}</span>
            </button>
          ))}
        </div>
      </div>
    </Dialog>
  );
}
