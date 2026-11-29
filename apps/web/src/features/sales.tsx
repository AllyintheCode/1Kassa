'use client';

import { ArrowLeftRight, Landmark, Lock, Plus, Receipt, Unlock, Users, Wallet } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Alert, Button, Dialog, Input } from '@/components/ui';
import {
  azn,
  DataTable,
  Field2,
  PAY_METHOD,
  PageHeader,
  Pagination,
  Panel,
  qty,
  SearchBox,
  Select,
  StatCard,
  StatusBadge,
  Tabs,
  todayIso,
  useAction,
  useApi,
  useApiPaged,
  useDebounced,
} from '@/components/kit';
import { useAuth } from '@/lib/auth';
import { cn, formatDateTime } from '@/lib/format';
import { PartyDialog, PaymentDialog, StatementDialog, useCashAccounts, type Party } from './procurement';

export interface SaleFull {
  id: string; number: string; kind: string; status: string; paymentStatus: string; fiscalStatus: string; saleDate: string; cashierName: string;
  register: { code: string; name: string } | null; customer: { id: string; name: string } | null; parentSale: { number: string } | null; note: string | null;
  subtotal: string; discountTotal: string; taxTotal: string; total: string; change: string | null;
  lines: Array<{ id: string; name: string; unit: string; quantity: string; unitPrice: string; discountAmount: string; netAmount: string; returnedQty: string; taxes: Array<{ rate: string; taxAmount: string; fiscalTaxCode: string | null }> }>;
  payments: Array<{ id: string; direction: string; method: string; amount: string }>;
  returns: Array<{ id: string; number: string; total: string }>;
}
interface SaleRow { id: string; number: string; kind: string; status: string; fiscalStatus: string; saleDate: string; customer: string | null; register: string | null; cashierName: string; total: string; methods: string[] }
export interface RegisterDto { id: string; code: string; name: string; status: string; branch: { name: string }; warehouse: { id: string; name: string }; cashAccountId: string | null; cashBalance: string; openShift: { id: string; openedAt: string; openingCash: string } | null }

// =================================================================== customers
export function CustomersPage() {
  const { can } = useAuth();
  const [q, setQ] = useState('');
  const [debtOnly, setDebtOnly] = useState(false);
  const [page, setPage] = useState(1);
  const [edit, setEdit] = useState<Party | 'new' | null>(null);
  const [statement, setStatement] = useState<string | null>(null);
  const [pay, setPay] = useState<Party | null>(null);
  const search = useDebounced(q);
  const list = useApiPaged<Party>(['customers'], '/customers', { q: search || undefined, debtOnly: debtOnly ? 'true' : undefined, page, pageSize: 25 });
  return (
    <div className="mx-auto max-w-7xl">
      <PageHeader icon={Users} title="Müştərilər" description="Müştərilər, kredit limitləri və debitor borcları" actions={can('customers.manage') && <Button onClick={() => setEdit('new')}><Plus className="h-4 w-4" /> Yeni müştəri</Button>} />
      <Panel>
        <div className="mb-4 flex flex-wrap items-center gap-3">
          <SearchBox value={q} onChange={setQ} placeholder="Ad, kod, telefon, VÖEN" />
          <label className="flex items-center gap-2 text-sm text-slate-600"><input type="checkbox" checked={debtOnly} onChange={(e) => setDebtOnly(e.target.checked)} className="h-4 w-4 rounded" /> Yalnız borclular</label>
        </div>
        <DataTable
          rows={list.data?.rows}
          loading={list.isFetching}
          rowKey={(r) => r.id}
          empty="Müştəri yoxdur"
          columns={[
            { header: 'Müştəri', cell: (r) => (<div><p className="font-medium">{r.name}</p><p className="text-xs text-slate-500">{r.code}{r.type === 'LEGAL_ENTITY' ? ' · hüquqi şəxs' : ''}{r.voen ? ` · VÖEN ${r.voen}` : ''}</p></div>) },
            { header: 'Telefon', cell: (r) => r.phone ?? '—' },
            { header: 'Kredit limiti', align: 'right', cell: (r) => (r.creditLimit ? azn(r.creditLimit) : <span className="text-slate-400">limitsiz</span>) },
            { header: 'Borc', align: 'right', cell: (r) => <span className={Number(r.balance) > 0 ? 'font-semibold text-red-600' : 'text-slate-500'}>{azn(r.balance)}</span> },
            {
              header: '',
              align: 'right',
              cell: (r) => (
                <div className="flex justify-end gap-1">
                  <Button variant="ghost" className="h-8 px-2 text-xs" onClick={() => setStatement(r.id)}>Çıxarış</Button>
                  {can('payments.create') && <Button variant="ghost" className="h-8 px-2 text-xs" onClick={() => setPay(r)}>Ödəniş al</Button>}
                  {can('customers.manage') && <Button variant="ghost" className="h-8 px-2 text-xs" onClick={() => setEdit(r)}>Redaktə</Button>}
                </div>
              ),
            },
          ]}
        />
        <Pagination page={page} pageSize={25} total={list.data?.total ?? 0} onPage={setPage} />
      </Panel>
      {edit && <PartyDialog kind="customer" party={edit} onClose={() => setEdit(null)} />}
      {statement && <StatementDialog kind="customer" id={statement} onClose={() => setStatement(null)} />}
      {pay && <PaymentDialog kind="customer" party={pay} onClose={() => setPay(null)} />}
    </div>
  );
}

// =================================================================== sales list
export function SalesPage() {
  const [q, setQ] = useState('');
  const [kind, setKind] = useState('');
  const [dateFrom, setFrom] = useState(todayIso().slice(0, 8) + '01');
  const [dateTo, setTo] = useState(todayIso());
  const [page, setPage] = useState(1);
  const [open, setOpen] = useState<string | null>(null);
  const search = useDebounced(q);
  const list = useApi<{ items: SaleRow[]; total: number; totals: { sales: string; returns: string } }>(['sales', search, kind, dateFrom, dateTo, page], '/sales', {
    q: search || undefined, kind: kind || undefined, dateFrom, dateTo, page, pageSize: 25,
  });
  const t = list.data?.totals;
  return (
    <div className="mx-auto max-w-7xl">
      <PageHeader icon={Receipt} title="Satışlar" description="Bütün satış və qaytarma çekləri" />
      <div className="mb-4 grid gap-4 sm:grid-cols-3">
        <StatCard icon={Receipt} label="Satış" value={azn(t?.sales ?? '0')} tone="green" hint={`${dateFrom} – ${dateTo}`} />
        <StatCard icon={ArrowLeftRight} label="Qaytarma" value={azn(t?.returns ?? '0')} tone="violet" />
        <StatCard icon={Wallet} label="Xalis" value={azn(t ? (Number(t.sales) - Number(t.returns)).toFixed(2) : '0')} tone="brand" />
      </div>
      <Panel>
        <div className="mb-4 flex flex-wrap gap-2">
          <SearchBox value={q} onChange={setQ} placeholder="Çek nömrəsi, müştəri" />
          <Select className="max-w-[10rem]" value={kind} onChange={(e) => setKind(e.target.value)} aria-label="Növ">
            <option value="">Hamısı</option>
            <option value="SALE">Satış</option>
            <option value="RETURN">Qaytarma</option>
          </Select>
          <Input type="date" className="max-w-[10rem]" value={dateFrom} onChange={(e) => setFrom(e.target.value)} aria-label="Başlanğıc" />
          <Input type="date" className="max-w-[10rem]" value={dateTo} onChange={(e) => setTo(e.target.value)} aria-label="Son" />
        </div>
        <DataTable
          rows={list.data?.items}
          loading={list.isFetching}
          rowKey={(r) => r.id}
          onRowClick={(r) => setOpen(r.id)}
          empty="Bu dövrdə satış yoxdur"
          columns={[
            { header: 'Çek', cell: (r) => (<span className="font-mono text-xs font-medium">{r.number}{r.kind === 'RETURN' && <span className="ml-2 rounded bg-violet-50 px-1.5 font-sans text-violet-700">qaytarma</span>}</span>) },
            { header: 'Vaxt', cell: (r) => <span className="whitespace-nowrap text-slate-600">{formatDateTime(r.saleDate)}</span> },
            { header: 'Kassa', cell: (r) => r.register ?? '—' },
            { header: 'Kassir', cell: (r) => r.cashierName },
            { header: 'Müştəri', cell: (r) => r.customer ?? <span className="text-slate-400">—</span> },
            { header: 'Ödəniş', cell: (r) => <span className="text-xs">{r.methods.map((m) => PAY_METHOD[m] ?? m).join(', ')}</span> },
            { header: 'Məbləğ', align: 'right', cell: (r) => <b className={r.kind === 'RETURN' ? 'text-violet-700' : ''}>{r.kind === 'RETURN' ? '−' : ''}{azn(r.total)}</b> },
            { header: 'Fiskal', cell: (r) => <StatusBadge status={r.fiscalStatus} /> },
          ]}
        />
        <Pagination page={page} pageSize={25} total={list.data?.total ?? 0} onPage={setPage} />
      </Panel>
      {open && <SaleDialog id={open} onClose={() => setOpen(null)} />}
    </div>
  );
}

export function ReceiptView({ sale }: { sale: SaleFull }) {
  const taxByRate = new Map<string, number>();
  sale.lines.forEach((l) => l.taxes.forEach((t) => taxByRate.set(t.rate, (taxByRate.get(t.rate) ?? 0) + Number(t.taxAmount))));
  return (
    <div className="mx-auto max-w-sm rounded-lg border border-dashed border-slate-300 bg-white p-4 font-mono text-xs text-slate-800">
      <p className="text-center text-sm font-bold">{sale.kind === 'RETURN' ? 'QAYTARMA ÇEKİ' : 'SATIŞ ÇEKİ'}</p>
      <p className="text-center">{sale.number} · {formatDateTime(sale.saleDate)}</p>
      <p className="text-center">Kassa {sale.register?.code} · {sale.cashierName}</p>
      {sale.parentSale && <p className="text-center">Əsas çek: {sale.parentSale.number}</p>}
      <div className="my-2 border-t border-dashed border-slate-300" />
      {sale.lines.map((l) => (
        <div key={l.id} className="mb-1">
          <p>{l.name}</p>
          <p className="flex justify-between"><span>{qty(l.quantity)} {l.unit} × {Number(l.unitPrice).toFixed(2)}{Number(l.discountAmount) > 0 ? ` −${l.discountAmount}` : ''}</span><span>{l.netAmount}</span></p>
        </div>
      ))}
      <div className="my-2 border-t border-dashed border-slate-300" />
      <p className="flex justify-between text-sm font-bold"><span>CƏMİ</span><span>{sale.total} ₼</span></p>
      {[...taxByRate].map(([rate, amt]) => (<p key={rate} className="flex justify-between"><span>o cümlədən vergi {Number(rate)}%</span><span>{amt.toFixed(2)}</span></p>))}
      {sale.payments.map((p) => (<p key={p.id} className="flex justify-between"><span>{PAY_METHOD[p.method]}</span><span>{p.amount}</span></p>))}
      {sale.change && Number(sale.change) > 0 && <p className="flex justify-between"><span>Qalıq (sdaça)</span><span>{sale.change}</span></p>}
      <div className="my-2 border-t border-dashed border-slate-300" />
      <p className="text-center font-bold text-amber-700">{sale.fiscalStatus === 'FISCALIZED' ? 'FİSKAL ÇEK' : 'FİSKAL ÇEK DEYİL — fiskal inteqrasiya 6-cı mərhələdə'}</p>
    </div>
  );
}

export function SaleDialog({ id, onClose }: { id: string; onClose: () => void }) {
  const { can } = useAuth();
  const sale = useApi<SaleFull>(['sale', id], `/sales/${id}`);
  const [returning, setReturning] = useState(false);
  const s = sale.data;
  const returnable = s?.kind === 'SALE' && s.lines.some((l) => Number(l.returnedQty) < Number(l.quantity));
  return (
    <Dialog open title={s ? `Çek ${s.number}` : 'Çek'} onClose={onClose}>
      {s && (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center gap-2 text-sm"><StatusBadge status={s.status} /><StatusBadge status={s.paymentStatus} /><StatusBadge status={s.fiscalStatus} />{s.customer && <span className="text-slate-600">· {s.customer.name}</span>}</div>
          <ReceiptView sale={s} />
          {s.returns.length > 0 && <p className="text-xs text-slate-500">Qaytarmalar: {s.returns.map((r) => `${r.number} (${azn(r.total)})`).join(', ')}</p>}
          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={() => window.print()}>Çap et</Button>
            {returnable && can('sales.refund') && <Button variant="danger" onClick={() => setReturning(true)}>Qaytarma</Button>}
          </div>
          {returning && <SaleReturnDialog sale={s} onClose={() => setReturning(false)} />}
        </div>
      )}
    </Dialog>
  );
}

function SaleReturnDialog({ sale, onClose }: { sale: SaleFull; onClose: () => void }) {
  const methods = [...new Set(sale.payments.filter((p) => p.direction === 'INCOMING').map((p) => p.method))];
  const [refundMethod, setMethod] = useState(methods.includes('CREDIT') ? 'CREDIT' : methods.includes('CARD') && !methods.includes('CASH') ? 'CARD' : 'CASH');
  const [reason, setReason] = useState('');
  const [q, setQ] = useState<Record<string, string>>({});
  const save = useAction(
    (_: void, r) => r('/sales/' + sale.id + '/returns', { method: 'POST', body: { refundMethod, reason, lines: Object.entries(q).filter(([, v]) => Number(v) > 0).map(([saleLineId, quantity]) => ({ saleLineId, quantity })) } }),
    { success: 'Qaytarma qeydə alındı', invalidate: [['sale', sale.id], ['sales'], ['stock'], ['registers']], onSuccess: onClose },
  );
  return (
    <Dialog open title={`Qaytarma — ${sale.number}`} onClose={onClose}>
      <div className="space-y-3 text-sm">
        {sale.lines.map((l) => {
          const left = Number(l.quantity) - Number(l.returnedQty);
          return (
            <div key={l.id} className="flex items-center gap-2">
              <span className="flex-1">{l.name} <span className="text-xs text-slate-400">(qaytarıla bilər {qty(String(left))})</span></span>
              <Input className="w-20 text-right" disabled={left <= 0} placeholder="0" value={q[l.id] ?? ''} onChange={(e) => setQ({ ...q, [l.id]: e.target.value })} aria-label="Miqdar" />
              <button type="button" className="text-xs text-brand-600" disabled={left <= 0} onClick={() => setQ({ ...q, [l.id]: String(left) })}>hamısı</button>
            </div>
          );
        })}
        <div className="grid grid-cols-2 gap-3">
          <Field2 label="Geri ödəniş üsulu">
            <Select value={refundMethod} onChange={(e) => setMethod(e.target.value)}>
              <option value="CASH">Nağd</option>
              <option value="CARD">Kart</option>
              {sale.customer && <option value="CREDIT">Borcdan çıx (nisyə)</option>}
            </Select>
          </Field2>
          <Field2 label="Səbəb"><Input value={reason} onChange={(e) => setReason(e.target.value)} required /></Field2>
        </div>
        {methods.length === 1 && methods[0] === 'CASH' && <Alert tone="amber">Nağd ödənilmiş satış yalnız nağd qaytarıla bilər.</Alert>}
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={onClose}>İmtina</Button>
          <Button variant="danger" loading={save.isPending} disabled={reason.length < 2} onClick={() => save.mutate()}>Qaytar</Button>
        </div>
      </div>
    </Dialog>
  );
}

// =================================================================== cash
interface ShiftSummary { id: string; register: { code: string; name: string }; status: string; openedAt: string; openingCash: string; expectedCash: string | null; countedCash: string | null; difference: string | null; sales: Array<{ kind: string; count: number; total: string }>; payments: Array<{ method: string; direction: string; count: number; amount: string }>; cashMovements: Array<{ type: string; amount: string }> }
interface ShiftRow { id: string; register: { code: string }; status: string; openedAt: string; closedAt: string | null; openingCash: string; expectedCash: string | null; countedCash: string | null; difference: string | null }
const CASH_TX: Record<string, string> = { SALE_RECEIPT: 'Satış', REFUND: 'Qaytarma', DEPOSIT: 'Mədaxil', WITHDRAWAL: 'Məxaric (inkassasiya)', TRANSFER_IN: 'Köçürmə (giriş)', TRANSFER_OUT: 'Köçürmə (çıxış)', SUPPLIER_PAYMENT: 'Təchizatçıya ödəniş', CUSTOMER_PAYMENT: 'Müştəri ödənişi', EXPENSE: 'Xərc', OTHER_INCOME: 'Digər gəlir' };

export function useRegisters() {
  return useApi<RegisterDto[]>(['registers'], '/cash-registers');
}

export function OpenShiftButton({ register }: { register: RegisterDto }) {
  const [open, setOpen] = useState(false);
  const [cash, setCash] = useState(register.cashBalance);
  const go = useAction((_: void, r) => r('/cash-shifts/open', { method: 'POST', body: { cashRegisterId: register.id, openingCash: cash || '0' } }), { success: 'Növbə açıldı', invalidate: [['registers'], ['shifts']], onSuccess: () => setOpen(false) });
  return (
    <>
      <Button onClick={() => setOpen(true)}><Unlock className="h-4 w-4" /> Növbəni aç</Button>
      <Dialog open={open} title={`Növbəni aç — ${register.name}`} onClose={() => setOpen(false)}>
        <form className="space-y-3" onSubmit={(e) => (e.preventDefault(), go.mutate())}>
          <Field2 label="Kassada sayılan nağd (₼)" hint={`Sistem qalığı: ${azn(register.cashBalance)}`}><Input value={cash} onChange={(e) => setCash(e.target.value)} inputMode="decimal" autoFocus /></Field2>
          <div className="flex justify-end gap-2"><Button type="button" variant="secondary" onClick={() => setOpen(false)}>İmtina</Button><Button type="submit" loading={go.isPending}>Aç</Button></div>
        </form>
      </Dialog>
    </>
  );
}

function ShiftDialog({ id, onClose }: { id: string; onClose: () => void }) {
  const { can } = useAuth();
  const s = useApi<ShiftSummary>(['shift', id], `/cash-shifts/${id}`);
  const [counted, setCounted] = useState('');
  const close = useAction((_: void, r) => r<{ difference: string }>(`/cash-shifts/${id}/close`, { method: 'POST', body: { countedCash: counted } }), {
    success: (r) => (Number(r.difference) === 0 ? 'Növbə bağlandı, kassa düzdür' : `Növbə bağlandı. Fərq: ${azn(r.difference)}`),
    invalidate: [['registers'], ['shifts'], ['shift', id]],
  });
  const d = s.data;
  const diff = d?.expectedCash && counted !== '' ? Number(counted) - Number(d.expectedCash) : null;
  return (
    <Dialog open title={d ? `Növbə — ${d.register.name}` : 'Növbə'} onClose={onClose}>
      {d && (
        <div className="space-y-3 text-sm">
          <div className="flex items-center gap-2"><StatusBadge status={d.status} /><span className="text-slate-500">{formatDateTime(d.openedAt)}</span></div>
          <div className="grid grid-cols-2 gap-2">
            {d.sales.map((x) => (<div key={x.kind} className="rounded-lg bg-slate-50 p-3"><p className="text-xs text-slate-500">{x.kind === 'SALE' ? 'Satış' : 'Qaytarma'} ({x.count})</p><p className="text-lg font-semibold">{azn(x.total)}</p></div>))}
          </div>
          <div>
            <p className="mb-1 text-xs font-semibold uppercase text-slate-500">Ödəniş üsulları</p>
            {d.payments.map((p, i) => (<p key={i} className="flex justify-between"><span>{PAY_METHOD[p.method]} {p.direction === 'OUTGOING' ? '(qaytarma)' : ''} · {p.count}</span><span className="tabular-nums">{azn(p.amount)}</span></p>))}
          </div>
          <div>
            <p className="mb-1 text-xs font-semibold uppercase text-slate-500">Nağd hərəkətlər</p>
            {d.cashMovements.map((c) => (<p key={c.type} className="flex justify-between"><span>{CASH_TX[c.type] ?? c.type}</span><span className="tabular-nums">{azn(c.amount)}</span></p>))}
          </div>
          <p className="flex justify-between border-t pt-2 text-base"><span>Gözlənilən nağd</span><b>{azn(d.expectedCash)}</b></p>
          {d.status === 'OPEN' && can('cash.shift') ? (
            <form className="space-y-2" onSubmit={(e) => (e.preventDefault(), close.mutate())}>
              <Field2 label="Sayılan nağd (₼)"><Input value={counted} onChange={(e) => setCounted(e.target.value)} inputMode="decimal" required /></Field2>
              {diff != null && <p className={cn('text-sm font-medium', diff === 0 ? 'text-emerald-600' : 'text-red-600')}>Fərq: {azn(diff.toFixed(2))}</p>}
              <div className="flex justify-end"><Button type="submit" loading={close.isPending}><Lock className="h-4 w-4" /> Növbəni bağla</Button></div>
            </form>
          ) : (
            d.status === 'CLOSED' && <p className="flex justify-between"><span>Sayılan / fərq</span><span>{azn(d.countedCash)} / <b className={Number(d.difference) === 0 ? 'text-emerald-600' : 'text-red-600'}>{azn(d.difference)}</b></span></p>
          )}
        </div>
      )}
    </Dialog>
  );
}

export function CashPage() {
  const { can } = useAuth();
  const [tab, setTab] = useState<'registers' | 'accounts' | 'shifts'>('registers');
  const regs = useRegisters();
  const accounts = useCashAccounts();
  const [shift, setShift] = useState<string | null>(null);
  const [page, setPage] = useState(1);
  const shifts = useApiPaged<ShiftRow>(['shifts'], '/cash-shifts', { page, pageSize: 25 });
  const [move, setMove] = useState<{ id: string; name: string } | null>(null);
  const [transfer, setTransfer] = useState(false);
  const [newAcc, setNewAcc] = useState(false);
  const [newReg, setNewReg] = useState(false);
  const total = accounts.data?.reduce((a, x) => a + Number(x.balance), 0) ?? 0;
  return (
    <div className="mx-auto max-w-7xl">
      <PageHeader
        icon={Landmark}
        title="Kassa və maliyyə"
        description="Kassalar, növbələr, nağd və bank hesabları"
        actions={
          <>
            {can('finance.manage') && <Button variant="secondary" onClick={() => setTransfer(true)}><ArrowLeftRight className="h-4 w-4" /> Köçürmə</Button>}
            {can('finance.manage') && <Button variant="secondary" onClick={() => setNewAcc(true)}><Plus className="h-4 w-4" /> Hesab</Button>}
            {can('registers.manage') && <Button onClick={() => setNewReg(true)}><Plus className="h-4 w-4" /> Kassa</Button>}
          </>
        }
      />
      <div className="mb-4 grid gap-4 sm:grid-cols-3">
        <StatCard icon={Wallet} label="Bütün hesablarda" value={azn(total.toFixed(2))} tone="brand" />
        <StatCard icon={Unlock} label="Açıq növbə" value={regs.data?.filter((r) => r.openShift).length ?? 0} tone="green" />
        <StatCard icon={Landmark} label="Hesab sayı" value={accounts.data?.length ?? 0} tone="slate" />
      </div>
      <Tabs value={tab} onChange={setTab} tabs={[{ id: 'registers', label: 'Kassalar' }, { id: 'accounts', label: 'Hesablar' }, { id: 'shifts', label: 'Növbə tarixçəsi' }]} />
      {tab === 'registers' && (
        <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
          {regs.data?.map((r) => (
            <Panel key={r.id}>
              <div className="flex items-start justify-between">
                <div><p className="font-semibold">{r.name}</p><p className="text-xs text-slate-500">{r.code} · {r.branch.name} · {r.warehouse.name}</p></div>
                {r.openShift ? <StatusBadge status="OPEN" /> : <span className="text-xs text-slate-400">növbə bağlıdır</span>}
              </div>
              <p className="mt-3 text-2xl font-semibold tabular-nums">{azn(r.cashBalance)}</p>
              <p className="text-xs text-slate-500">kassada nağd</p>
              <div className="mt-4 flex flex-wrap gap-2">
                {r.openShift ? <Button variant="secondary" onClick={() => setShift(r.openShift!.id)}>X-hesabat / bağla</Button> : can('cash.shift') && <OpenShiftButton register={r} />}
                {r.cashAccountId && (can('cash.deposit') || can('cash.withdraw')) && <Button variant="ghost" onClick={() => setMove({ id: r.cashAccountId!, name: r.name })}>Mədaxil/məxaric</Button>}
              </div>
            </Panel>
          ))}
        </div>
      )}
      {tab === 'accounts' && (
        <Panel>
          <DataTable
            rows={accounts.data}
            loading={accounts.isLoading}
            rowKey={(a) => a.id}
            columns={[
              { header: 'Hesab', cell: (a) => <span className="font-medium">{a.name}</span> },
              { header: 'Növ', cell: (a) => ({ CASH_REGISTER: 'Kassa', CASH_SAFE: 'Seyf', BANK: 'Bank' })[a.type] ?? a.type },
              { header: 'Qalıq', align: 'right', cell: (a) => <b className={Number(a.balance) < 0 ? 'text-red-600' : ''}>{azn(a.balance)}</b> },
              { header: '', align: 'right', cell: (a) => (can('cash.deposit') || can('cash.withdraw')) && <Button variant="ghost" className="h-8 text-xs" onClick={() => setMove({ id: a.id, name: a.name })}>Mədaxil/məxaric</Button> },
            ]}
          />
        </Panel>
      )}
      {tab === 'shifts' && (
        <Panel>
          <DataTable
            rows={shifts.data?.rows}
            loading={shifts.isFetching}
            rowKey={(s) => s.id}
            onRowClick={(s) => setShift(s.id)}
            empty="Növbə yoxdur"
            columns={[
              { header: 'Kassa', cell: (s) => s.register.code },
              { header: 'Açılıb', cell: (s) => formatDateTime(s.openedAt) },
              { header: 'Bağlanıb', cell: (s) => (s.closedAt ? formatDateTime(s.closedAt) : '—') },
              { header: 'Gözlənilən', align: 'right', cell: (s) => azn(s.expectedCash) },
              { header: 'Sayılan', align: 'right', cell: (s) => azn(s.countedCash) },
              { header: 'Fərq', align: 'right', cell: (s) => <span className={s.difference && Number(s.difference) !== 0 ? 'font-semibold text-red-600' : ''}>{azn(s.difference)}</span> },
              { header: 'Status', cell: (s) => <StatusBadge status={s.status} /> },
            ]}
          />
          <Pagination page={page} pageSize={25} total={shifts.data?.total ?? 0} onPage={setPage} />
        </Panel>
      )}
      {shift && <ShiftDialog id={shift} onClose={() => setShift(null)} />}
      {move && <CashMoveDialog account={move} onClose={() => setMove(null)} />}
      {transfer && <TransferDialog onClose={() => setTransfer(false)} />}
      {newAcc && <NewAccountDialog onClose={() => setNewAcc(false)} />}
      {newReg && <NewRegisterDialog onClose={() => setNewReg(false)} />}
    </div>
  );
}

function CashMoveDialog({ account, onClose }: { account: { id: string; name: string }; onClose: () => void }) {
  const { can } = useAuth();
  const [f, setF] = useState({ type: can('cash.deposit') ? 'DEPOSIT' : 'WITHDRAWAL', amount: '', note: '' });
  const save = useAction((_: void, r) => r(`/cash-accounts/${account.id}/movements`, { method: 'POST', body: f }), { success: 'Əməliyyat qeydə alındı', invalidate: [['cash-accounts'], ['registers']], onSuccess: onClose });
  return (
    <Dialog open title={`Nağd əməliyyat — ${account.name}`} onClose={onClose}>
      <form className="grid grid-cols-2 gap-3" onSubmit={(e) => (e.preventDefault(), save.mutate())}>
        <Field2 label="Növ">
          <Select value={f.type} onChange={(e) => setF({ ...f, type: e.target.value })}>
            {can('cash.deposit') && <option value="DEPOSIT">Mədaxil</option>}
            {can('cash.deposit') && <option value="OTHER_INCOME">Digər gəlir</option>}
            {can('cash.withdraw') && <option value="WITHDRAWAL">Məxaric (inkassasiya)</option>}
            {can('cash.withdraw') && <option value="EXPENSE">Xərc</option>}
          </Select>
        </Field2>
        <Field2 label="Məbləğ (₼)"><Input value={f.amount} onChange={(e) => setF({ ...f, amount: e.target.value })} inputMode="decimal" required autoFocus /></Field2>
        <div className="col-span-2"><Field2 label="Qeyd"><Input value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} required /></Field2></div>
        <p className="col-span-2 text-xs text-slate-500">SmartOne /deposit və /withdraw fiskal əmrləri 6-cı mərhələdə qoşulacaq.</p>
        <div className="col-span-2 flex justify-end gap-2"><Button type="button" variant="secondary" onClick={onClose}>İmtina</Button><Button type="submit" loading={save.isPending}>Təsdiqlə</Button></div>
      </form>
    </Dialog>
  );
}

function TransferDialog({ onClose }: { onClose: () => void }) {
  const accounts = useCashAccounts();
  const [f, setF] = useState({ fromAccountId: '', toAccountId: '', amount: '', note: '' });
  useEffect(() => {
    if (accounts.data && accounts.data.length > 1 && !f.fromAccountId) setF((x) => ({ ...x, fromAccountId: accounts.data![0]!.id, toAccountId: accounts.data![1]!.id }));
  }, [accounts.data, f.fromAccountId]);
  const save = useAction((_: void, r) => r('/cash-transfers', { method: 'POST', body: { ...f, note: f.note || null } }), { success: 'Köçürmə edildi', invalidate: [['cash-accounts'], ['registers']], onSuccess: onClose });
  return (
    <Dialog open title="Hesablar arası köçürmə" onClose={onClose}>
      <form className="grid grid-cols-2 gap-3" onSubmit={(e) => (e.preventDefault(), save.mutate())}>
        {(['fromAccountId', 'toAccountId'] as const).map((k) => (
          <Field2 key={k} label={k === 'fromAccountId' ? 'Haradan' : 'Haraya'}>
            <Select value={f[k]} onChange={(e) => setF({ ...f, [k]: e.target.value })}>
              {accounts.data?.map((a) => <option key={a.id} value={a.id}>{a.name} ({azn(a.balance)})</option>)}
            </Select>
          </Field2>
        ))}
        <Field2 label="Məbləğ (₼)"><Input value={f.amount} onChange={(e) => setF({ ...f, amount: e.target.value })} inputMode="decimal" required /></Field2>
        <Field2 label="Qeyd"><Input value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} /></Field2>
        <div className="col-span-2 flex justify-end gap-2"><Button type="button" variant="secondary" onClick={onClose}>İmtina</Button><Button type="submit" loading={save.isPending}>Köçür</Button></div>
      </form>
    </Dialog>
  );
}

function NewAccountDialog({ onClose }: { onClose: () => void }) {
  const [f, setF] = useState({ type: 'CASH_SAFE', name: '', bankName: '', iban: '' });
  const save = useAction((_: void, r) => r('/cash-accounts', { method: 'POST', body: { type: f.type, name: f.name, bankName: f.bankName || null, iban: f.iban || null } }), { success: 'Hesab yaradıldı', invalidate: [['cash-accounts']], onSuccess: onClose });
  return (
    <Dialog open title="Yeni hesab" onClose={onClose}>
      <form className="grid grid-cols-2 gap-3" onSubmit={(e) => (e.preventDefault(), save.mutate())}>
        <Field2 label="Növ"><Select value={f.type} onChange={(e) => setF({ ...f, type: e.target.value })}><option value="CASH_SAFE">Seyf (nağd)</option><option value="BANK">Bank hesabı</option></Select></Field2>
        <Field2 label="Ad"><Input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} required /></Field2>
        {f.type === 'BANK' && (<><Field2 label="Bank"><Input value={f.bankName} onChange={(e) => setF({ ...f, bankName: e.target.value })} /></Field2><Field2 label="IBAN"><Input value={f.iban} onChange={(e) => setF({ ...f, iban: e.target.value.toUpperCase() })} placeholder="AZ…" /></Field2></>)}
        <div className="col-span-2 flex justify-end gap-2"><Button type="button" variant="secondary" onClick={onClose}>İmtina</Button><Button type="submit" loading={save.isPending}>Yarat</Button></div>
      </form>
    </Dialog>
  );
}

function NewRegisterDialog({ onClose }: { onClose: () => void }) {
  const wh = useApi<Array<{ id: string; name: string; branch: { id: string; name: string } }>>(['warehouses'], '/warehouses');
  const [f, setF] = useState({ warehouseId: '', code: '', name: '' });
  const w = wh.data?.find((x) => x.id === f.warehouseId);
  const save = useAction((_: void, r) => r('/cash-registers', { method: 'POST', body: { ...f, branchId: w?.branch.id } }), { success: 'Kassa yaradıldı', invalidate: [['registers'], ['cash-accounts']], onSuccess: onClose });
  return (
    <Dialog open title="Yeni kassa" onClose={onClose}>
      <form className="grid grid-cols-2 gap-3" onSubmit={(e) => (e.preventDefault(), save.mutate())}>
        <div className="col-span-2"><Field2 label="Anbar (filial)"><Select value={f.warehouseId} onChange={(e) => setF({ ...f, warehouseId: e.target.value })} required><option value="">Seçin</option>{wh.data?.map((x) => <option key={x.id} value={x.id}>{x.branch.name} — {x.name}</option>)}</Select></Field2></div>
        <Field2 label="Kod"><Input value={f.code} onChange={(e) => setF({ ...f, code: e.target.value })} required /></Field2>
        <Field2 label="Ad"><Input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} required /></Field2>
        <div className="col-span-2 flex justify-end gap-2"><Button type="button" variant="secondary" onClick={onClose}>İmtina</Button><Button type="submit" loading={save.isPending}>Yarat</Button></div>
      </form>
    </Dialog>
  );
}
