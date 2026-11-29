'use client';

import { FileText, Plus, ShoppingBag, Truck, Wallet } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Alert, Button, Dialog, Input } from '@/components/ui';
import {
  azn,
  ConfirmButton,
  DataTable,
  Field2,
  ItemPicker,
  PAY_METHOD,
  PageHeader,
  Pagination,
  Panel,
  qty,
  RemoveButton,
  SearchBox,
  Select,
  StatusBadge,
  todayIso,
  useAction,
  useApi,
  useApiPaged,
  useDebounced,
  type ItemRow,
} from '@/components/kit';
import { useAuth } from '@/lib/auth';
import { formatDateTime } from '@/lib/format';
import { WarehouseSelect } from './inventory';

export interface Party { id: string; code: string; name: string; voen: string | null; phone: string | null; email: string | null; address: string | null; openingBalance: string; status: string; balance: string; contactPerson?: string | null; creditLimit?: string | null; type?: string }
interface Statement { party: Party; openingBalance: string; closingBalance: string; entries: Array<{ date: string; type: string; reference: string; amount: string; balance: string }> }
export interface CashAccount { id: string; type: string; name: string; balance: string; registerCode: string | null; status: string }
interface OrderRow { id: string; number: string; status: string; supplier: { name: string }; orderDate: string; expectedDate: string | null; totalAmount: string; lineCount: number }
interface OrderFull { id: string; number: string; status: string; supplier: { id: string; name: string }; warehouse: { name: string } | null; orderDate: string; totalAmount: string; note: string | null; lines: Array<{ id: string; name: string; unit: string; quantity: string; receivedQty: string; unitPrice: string; amount: string }>; receipts: Array<{ id: string; number: string; postedAt: string | null }>; invoices: Array<{ number: string; status: string; totalAmount: string }> }
interface InvoiceRow { id: string; number: string; supplierInvoiceNo: string | null; isReturn: boolean; parentNumber: string | null; status: string; supplier: { id: string; name: string }; invoiceDate: string; netAmount: string; taxAmount: string; totalAmount: string; paidAmount: string }
interface InvoiceFull extends InvoiceRow { lines: Array<{ id: string; variantId: string; name: string; unit: string; quantity: string; unitPrice: string; netAmount: string; taxRate: string; taxAmount: string; totalAmount: string }>; returns: Array<{ number: string; totalAmount: string }>; stockDocuments: Array<{ number: string }> }

const ENTRY: Record<string, string> = { INVOICE: 'Alış qaiməsi', RETURN: 'Qaytarma', PAYMENT: 'Ödəniş', CREDIT_SALE: 'Nisyə satış', CREDIT_REFUND: 'Nisyə qaytarma' };

export function useCashAccounts() {
  return useApi<CashAccount[]>(['cash-accounts'], '/cash-accounts');
}

// =================================================================== party form (shared with customers)
export function PartyDialog({ kind, party, onClose }: { kind: 'supplier' | 'customer'; party: Party | 'new'; onClose: () => void }) {
  const isNew = party === 'new';
  const p = isNew ? null : party;
  const [f, setF] = useState({
    code: p?.code ?? '', name: p?.name ?? '', voen: p?.voen ?? '', phone: p?.phone ?? '', email: p?.email ?? '', address: p?.address ?? '',
    openingBalance: p ? String(Number(p.openingBalance)) : '0', contactPerson: p?.contactPerson ?? '', creditLimit: p?.creditLimit ? String(Number(p.creditLimit)) : '', type: p?.type ?? 'INDIVIDUAL', status: p?.status ?? 'ACTIVE',
  });
  const base = kind === 'supplier' ? '/suppliers' : '/customers';
  const save = useAction(
    (_: void, r) => {
      const body: Record<string, unknown> = {
        code: f.code, name: f.name, voen: f.voen || null, phone: f.phone || null, email: f.email || null, address: f.address || null, openingBalance: f.openingBalance || '0', status: f.status,
        ...(kind === 'supplier' ? { contactPerson: f.contactPerson || null } : { type: f.type, creditLimit: f.creditLimit || null }),
      };
      return isNew ? r(base, { method: 'POST', body }) : r(`${base}/${p!.id}`, { method: 'PATCH', body });
    },
    { success: 'Yadda saxlanıldı', invalidate: [[kind === 'supplier' ? 'suppliers' : 'customers']], onSuccess: onClose },
  );
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });
  return (
    <Dialog open title={isNew ? (kind === 'supplier' ? 'Yeni təchizatçı' : 'Yeni müştəri') : f.name} onClose={onClose}>
      <form className="grid grid-cols-2 gap-3" onSubmit={(e) => (e.preventDefault(), save.mutate())}>
        <Field2 label="Kod"><Input value={f.code} onChange={set('code')} required /></Field2>
        {kind === 'customer' ? (
          <Field2 label="Növ">
            <Select value={f.type} onChange={set('type')}>
              <option value="INDIVIDUAL">Fiziki şəxs</option>
              <option value="LEGAL_ENTITY">Hüquqi şəxs</option>
            </Select>
          </Field2>
        ) : (
          <Field2 label="Əlaqədar şəxs"><Input value={f.contactPerson} onChange={set('contactPerson')} /></Field2>
        )}
        <div className="col-span-2"><Field2 label="Ad"><Input value={f.name} onChange={set('name')} required autoFocus /></Field2></div>
        <Field2 label="VÖEN" hint="10 rəqəm"><Input value={f.voen} onChange={set('voen')} maxLength={10} inputMode="numeric" /></Field2>
        <Field2 label="Telefon"><Input value={f.phone} onChange={set('phone')} /></Field2>
        <Field2 label="E-poçt"><Input type="email" value={f.email} onChange={set('email')} /></Field2>
        <Field2 label="İlkin qalıq (₼)" hint={kind === 'supplier' ? 'Bizim borcumuz' : 'Müştərinin borcu'}><Input value={f.openingBalance} onChange={set('openingBalance')} inputMode="decimal" /></Field2>
        {kind === 'customer' && <Field2 label="Kredit limiti (₼)" hint="Boş = limitsiz"><Input value={f.creditLimit} onChange={set('creditLimit')} inputMode="decimal" /></Field2>}
        <div className="col-span-2"><Field2 label="Ünvan"><Input value={f.address} onChange={set('address')} /></Field2></div>
        {!isNew && (
          <Field2 label="Status">
            <Select value={f.status} onChange={set('status')}>
              <option value="ACTIVE">Aktiv</option>
              <option value="INACTIVE">Deaktiv</option>
              <option value="ARCHIVED">Arxiv</option>
            </Select>
          </Field2>
        )}
        <div className="col-span-2 flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose}>İmtina</Button>
          <Button type="submit" loading={save.isPending}>Yadda saxla</Button>
        </div>
      </form>
    </Dialog>
  );
}

export function StatementDialog({ kind, id, onClose }: { kind: 'supplier' | 'customer'; id: string; onClose: () => void }) {
  const st = useApi<Statement>([`${kind}-statement`, id], `/${kind === 'supplier' ? 'suppliers' : 'customers'}/${id}/statement`);
  const d = st.data;
  return (
    <Dialog open title={d ? `Hesab çıxarışı — ${d.party.name}` : 'Hesab çıxarışı'} onClose={onClose}>
      {d && (
        <div className="space-y-3 text-sm">
          <div className="max-h-80 overflow-y-auto">
            <table className="w-full">
              <thead className="sticky top-0 bg-white text-xs uppercase text-slate-500">
                <tr><th className="py-1 text-left">Tarix</th><th className="text-left">Əməliyyat</th><th className="text-right">Məbləğ</th><th className="text-right">Qalıq</th></tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                <tr><td className="py-1.5 text-slate-500" colSpan={3}>İlkin qalıq</td><td className="text-right tabular-nums">{azn(d.openingBalance)}</td></tr>
                {d.entries.map((e, i) => (
                  <tr key={i}>
                    <td className="py-1.5 text-slate-500">{formatDateTime(e.date).slice(0, 10)}</td>
                    <td>{ENTRY[e.type] ?? e.type} <span className="text-xs text-slate-400">{PAY_METHOD[e.reference] ?? e.reference}</span></td>
                    <td className={`text-right tabular-nums ${Number(e.amount) < 0 ? 'text-emerald-700' : ''}`}>{azn(e.amount)}</td>
                    <td className="text-right tabular-nums">{azn(e.balance)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="text-right text-base">Yekun borc: <b>{azn(d.closingBalance)}</b></p>
        </div>
      )}
    </Dialog>
  );
}

export function PaymentDialog({ kind, party, invoiceId, onClose }: { kind: 'supplier' | 'customer'; party: { id: string; name: string; balance?: string }; invoiceId?: string; onClose: () => void }) {
  const accounts = useCashAccounts();
  const [f, setF] = useState({ amount: party.balance && Number(party.balance) > 0 ? String(Number(party.balance)) : '', method: 'CASH', cashAccountId: '', note: '' });
  useEffect(() => {
    if (!f.cashAccountId && accounts.data?.[0]) setF((x) => ({ ...x, cashAccountId: accounts.data!.find((a) => a.status === 'ACTIVE')?.id ?? '' }));
  }, [accounts.data, f.cashAccountId]);
  const save = useAction(
    (_: void, r) => r(`/${kind === 'supplier' ? 'suppliers' : 'customers'}/${party.id}/payments`, { method: 'POST', body: { ...f, note: f.note || null, purchaseInvoiceId: invoiceId ?? null } }),
    { success: 'Ödəniş qeydə alındı', invalidate: [['suppliers'], ['customers'], ['cash-accounts'], ['invoices']], onSuccess: onClose },
  );
  return (
    <Dialog open title={`${kind === 'supplier' ? 'Təchizatçıya ödəniş' : 'Müştəridən ödəniş'} — ${party.name}`} onClose={onClose}>
      <form className="grid grid-cols-2 gap-3" onSubmit={(e) => (e.preventDefault(), save.mutate())}>
        <Field2 label="Məbləğ (₼)"><Input value={f.amount} onChange={(e) => setF({ ...f, amount: e.target.value })} inputMode="decimal" required autoFocus /></Field2>
        <Field2 label="Üsul">
          <Select value={f.method} onChange={(e) => setF({ ...f, method: e.target.value })}>
            <option value="CASH">Nağd</option>
            <option value="CARD">Kart</option>
            <option value="BANK_TRANSFER">Bank köçürməsi</option>
          </Select>
        </Field2>
        <div className="col-span-2">
          <Field2 label="Kassa / hesab">
            <Select value={f.cashAccountId} onChange={(e) => setF({ ...f, cashAccountId: e.target.value })} required>
              {accounts.data?.map((a) => (
                <option key={a.id} value={a.id}>{a.name} — {azn(a.balance)}</option>
              ))}
            </Select>
          </Field2>
        </div>
        <div className="col-span-2"><Field2 label="Qeyd"><Input value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} /></Field2></div>
        <div className="col-span-2 flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose}>İmtina</Button>
          <Button type="submit" loading={save.isPending}>Ödənişi qeydə al</Button>
        </div>
      </form>
    </Dialog>
  );
}

// =================================================================== suppliers
export function SuppliersPage() {
  const { can } = useAuth();
  const [q, setQ] = useState('');
  const [debtOnly, setDebtOnly] = useState(false);
  const [page, setPage] = useState(1);
  const [edit, setEdit] = useState<Party | 'new' | null>(null);
  const [statement, setStatement] = useState<string | null>(null);
  const [pay, setPay] = useState<Party | null>(null);
  const search = useDebounced(q);
  const list = useApiPaged<Party>(['suppliers'], '/suppliers', { q: search || undefined, debtOnly: debtOnly ? 'true' : undefined, page, pageSize: 25 });
  return (
    <div className="mx-auto max-w-7xl">
      <PageHeader icon={Truck} title="Təchizatçılar" description="Təchizatçılar və onlara olan borclar" actions={can('suppliers.manage') && <Button onClick={() => setEdit('new')}><Plus className="h-4 w-4" /> Yeni təchizatçı</Button>} />
      <Panel>
        <div className="mb-4 flex flex-wrap items-center gap-3">
          <SearchBox value={q} onChange={setQ} placeholder="Ad, kod, VÖEN" />
          <label className="flex items-center gap-2 text-sm text-slate-600"><input type="checkbox" checked={debtOnly} onChange={(e) => setDebtOnly(e.target.checked)} className="h-4 w-4 rounded" /> Yalnız borcu olanlar</label>
        </div>
        <DataTable
          rows={list.data?.rows}
          loading={list.isFetching}
          rowKey={(r) => r.id}
          empty="Təchizatçı yoxdur"
          columns={[
            { header: 'Təchizatçı', cell: (r) => (<div><p className="font-medium">{r.name}</p><p className="text-xs text-slate-500">{r.code}{r.voen ? ` · VÖEN ${r.voen}` : ''}</p></div>) },
            { header: 'Telefon', cell: (r) => r.phone ?? '—' },
            { header: 'Borcumuz', align: 'right', cell: (r) => <span className={Number(r.balance) > 0 ? 'font-semibold text-red-600' : 'text-slate-500'}>{azn(r.balance)}</span> },
            { header: 'Status', cell: (r) => <StatusBadge status={r.status} /> },
            {
              header: '',
              align: 'right',
              cell: (r) => (
                <div className="flex justify-end gap-1">
                  <Button variant="ghost" className="h-8 px-2 text-xs" onClick={() => setStatement(r.id)}>Çıxarış</Button>
                  {can('payments.create') && <Button variant="ghost" className="h-8 px-2 text-xs" onClick={() => setPay(r)}>Ödə</Button>}
                  {can('suppliers.manage') && <Button variant="ghost" className="h-8 px-2 text-xs" onClick={() => setEdit(r)}>Redaktə</Button>}
                </div>
              ),
            },
          ]}
        />
        <Pagination page={page} pageSize={25} total={list.data?.total ?? 0} onPage={setPage} />
      </Panel>
      {edit && <PartyDialog kind="supplier" party={edit} onClose={() => setEdit(null)} />}
      {statement && <StatementDialog kind="supplier" id={statement} onClose={() => setStatement(null)} />}
      {pay && <PaymentDialog kind="supplier" party={pay} onClose={() => setPay(null)} />}
    </div>
  );
}

function useSuppliers() {
  return useApi<Party[]>(['suppliers-all'], '/suppliers', { pageSize: 200 });
}

interface POLine { item: ItemRow; quantity: string; unitPrice: string }
function LinesEditor({ lines, setLines, priceLabel = 'Qiymət ₼' }: { lines: POLine[]; setLines: (f: (l: POLine[]) => POLine[]) => void; priceLabel?: string }) {
  const total = lines.reduce((a, l) => a + Number(l.quantity || 0) * Number(l.unitPrice || 0), 0);
  return (
    <>
      <ItemPicker onPick={(item) => setLines((l) => [...l, { item, quantity: '1', unitPrice: item.purchasePrice ? String(Number(item.purchasePrice)) : '' }])} />
      <div className="max-h-64 overflow-y-auto rounded-lg border border-slate-200">
        {lines.length === 0 ? (
          <p className="p-4 text-center text-sm text-slate-400">Məhsul əlavə edin</p>
        ) : (
          lines.map((l, i) => (
            <div key={i} className="flex items-center gap-2 border-b border-slate-100 px-3 py-2 last:border-0">
              <span className="min-w-0 flex-1 truncate text-sm">{l.item.name}</span>
              <Input className="w-20 text-right" value={l.quantity} onChange={(e) => setLines((x) => x.map((y, j) => (j === i ? { ...y, quantity: e.target.value } : y)))} aria-label="Miqdar" />
              <span className="w-8 text-xs text-slate-500">{l.item.unitCode}</span>
              <Input className="w-24 text-right" placeholder={priceLabel} value={l.unitPrice} onChange={(e) => setLines((x) => x.map((y, j) => (j === i ? { ...y, unitPrice: e.target.value } : y)))} aria-label={priceLabel} />
              <RemoveButton onClick={() => setLines((x) => x.filter((_, j) => j !== i))} />
            </div>
          ))
        )}
      </div>
      <p className="text-right text-sm text-slate-600">Cəmi (ƏDV-siz): <b>{azn(total.toFixed(2))}</b></p>
    </>
  );
}

// =================================================================== purchase orders
export function PurchaseOrdersPage() {
  const { can } = useAuth();
  const [q, setQ] = useState('');
  const [page, setPage] = useState(1);
  const [creating, setCreating] = useState(false);
  const [open, setOpen] = useState<string | null>(null);
  const search = useDebounced(q);
  const list = useApiPaged<OrderRow>(['orders'], '/purchase-orders', { q: search || undefined, page, pageSize: 25 });
  return (
    <div className="mx-auto max-w-7xl">
      <PageHeader icon={ShoppingBag} title="Satınalma sifarişləri" description="Sifariş anbara təsir etmir; mal qəbul edildikdə qalıq artır" actions={can('procurement.create') && <Button onClick={() => setCreating(true)}><Plus className="h-4 w-4" /> Yeni sifariş</Button>} />
      <Panel>
        <div className="mb-4"><SearchBox value={q} onChange={setQ} placeholder="Nömrə və ya təchizatçı" /></div>
        <DataTable
          rows={list.data?.rows}
          loading={list.isFetching}
          rowKey={(r) => r.id}
          onRowClick={(r) => setOpen(r.id)}
          empty="Sifariş yoxdur"
          columns={[
            { header: 'Nömrə', cell: (r) => <span className="font-mono text-xs font-medium">{r.number}</span> },
            { header: 'Təchizatçı', cell: (r) => r.supplier.name },
            { header: 'Tarix', cell: (r) => r.orderDate },
            { header: 'Gözlənilir', cell: (r) => r.expectedDate ?? '—' },
            { header: 'Məbləğ', align: 'right', cell: (r) => azn(r.totalAmount) },
            { header: 'Status', cell: (r) => <StatusBadge status={r.status} /> },
          ]}
        />
        <Pagination page={page} pageSize={25} total={list.data?.total ?? 0} onPage={setPage} />
      </Panel>
      {creating && <NewOrderDialog onClose={() => setCreating(false)} onCreated={(id) => (setCreating(false), setOpen(id))} />}
      {open && <OrderDialog id={open} onClose={() => setOpen(null)} />}
    </div>
  );
}

function NewOrderDialog({ onClose, onCreated }: { onClose: () => void; onCreated: (id: string) => void }) {
  const suppliers = useSuppliers();
  const [supplierId, setSupplierId] = useState('');
  const [warehouseId, setWarehouseId] = useState('');
  const [expectedDate, setExpected] = useState('');
  const [lines, setLines] = useState<POLine[]>([]);
  const save = useAction(
    (_: void, r) => r<{ id: string }>('/purchase-orders', { method: 'POST', body: { supplierId, warehouseId, orderDate: todayIso(), expectedDate: expectedDate || null, lines: lines.map((l) => ({ variantId: l.item.variantId, quantity: l.quantity, unitPrice: l.unitPrice || '0' })) } }),
    { success: 'Sifariş yaradıldı', invalidate: [['orders']], onSuccess: (o) => onCreated(o.id) },
  );
  return (
    <Dialog open title="Yeni satınalma sifarişi" onClose={onClose}>
      <form className="space-y-3" onSubmit={(e) => (e.preventDefault(), save.mutate())}>
        <div className="grid grid-cols-3 gap-3">
          <Field2 label="Təchizatçı">
            <Select value={supplierId} onChange={(e) => setSupplierId(e.target.value)} required>
              <option value="">Seçin</option>
              {suppliers.data?.filter((s) => s.status === 'ACTIVE').map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
            </Select>
          </Field2>
          <Field2 label="Anbar"><WarehouseSelect value={warehouseId} onChange={setWarehouseId} /></Field2>
          <Field2 label="Gözlənilən tarix"><Input type="date" value={expectedDate} onChange={(e) => setExpected(e.target.value)} /></Field2>
        </div>
        <LinesEditor lines={lines} setLines={setLines} />
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose}>İmtina</Button>
          <Button type="submit" disabled={!lines.length || !supplierId} loading={save.isPending}>Yarat</Button>
        </div>
      </form>
    </Dialog>
  );
}

function OrderDialog({ id, onClose }: { id: string; onClose: () => void }) {
  const { can } = useAuth();
  const o = useApi<OrderFull>(['order', id], `/purchase-orders/${id}`);
  const [recv, setRecv] = useState<Record<string, string>>({});
  useEffect(() => {
    if (o.data) setRecv(Object.fromEntries(o.data.lines.map((l) => [l.id, String(Math.max(0, Number(l.quantity) - Number(l.receivedQty)))])));
  }, [o.data]);
  const inv = [['order', id], ['orders'], ['stock']];
  const act = useAction((a: 'approve' | 'cancel' | 'close', r) => r(`/purchase-orders/${id}/${a}`, { method: 'POST' }), { success: 'Status yeniləndi', invalidate: inv });
  const receive = useAction(
    (_: void, r) => r(`/purchase-orders/${id}/receive`, { method: 'POST', body: { lines: Object.entries(recv).filter(([, v]) => Number(v) > 0).map(([lineId, quantity]) => ({ lineId, quantity })) } }),
    { success: 'Mal qəbul edildi, anbar qalığı artdı', invalidate: inv },
  );
  const d = o.data;
  const receivable = d && ['APPROVED', 'PARTIALLY_RECEIVED'].includes(d.status) && can('inventory.receive');
  return (
    <Dialog open title={d ? `Sifariş ${d.number}` : 'Sifariş'} onClose={onClose}>
      {d && (
        <div className="space-y-3 text-sm">
          <div className="flex flex-wrap items-center gap-3 text-slate-600">
            <StatusBadge status={d.status} /> <span>{d.supplier.name}</span> <span>→ {d.warehouse?.name}</span> <span className="ml-auto font-semibold text-slate-900">{azn(d.totalAmount)}</span>
          </div>
          <table className="w-full">
            <thead className="text-xs uppercase text-slate-500"><tr><th className="py-1 text-left">Məhsul</th><th className="text-right">Sifariş</th><th className="text-right">Qəbul</th><th className="text-right">Qiymət</th>{receivable && <th className="text-right">İndi qəbul</th>}</tr></thead>
            <tbody className="divide-y divide-slate-100">
              {d.lines.map((l) => (
                <tr key={l.id}>
                  <td className="py-1.5">{l.name}</td>
                  <td className="text-right tabular-nums">{qty(l.quantity, l.unit)}</td>
                  <td className="text-right tabular-nums">{qty(l.receivedQty)}</td>
                  <td className="text-right tabular-nums">{azn(Number(l.unitPrice).toFixed(2))}</td>
                  {receivable && <td className="py-1 text-right"><Input className="ml-auto h-8 w-20 text-right" value={recv[l.id] ?? ''} onChange={(e) => setRecv({ ...recv, [l.id]: e.target.value })} aria-label="Qəbul miqdarı" /></td>}
                </tr>
              ))}
            </tbody>
          </table>
          {d.receipts.length > 0 && <p className="text-xs text-slate-500">Qəbul sənədləri: {d.receipts.map((r) => r.number).join(', ')}</p>}
          <div className="flex flex-wrap justify-end gap-2">
            {d.status === 'DRAFT' && can('procurement.approve') && <Button loading={act.isPending} onClick={() => act.mutate('approve')}>Təsdiqlə</Button>}
            {['DRAFT', 'APPROVED'].includes(d.status) && can('procurement.create') && <ConfirmButton label="Ləğv et" variant="danger" title="Sifarişi ləğv et" message="Sifariş ləğv ediləcək." onConfirm={() => act.mutate('cancel')} />}
            {d.status === 'PARTIALLY_RECEIVED' && can('procurement.approve') && <Button variant="secondary" onClick={() => act.mutate('close')}>Qalanı bağla</Button>}
            {receivable && <Button loading={receive.isPending} onClick={() => receive.mutate()}>Malı qəbul et</Button>}
          </div>
        </div>
      )}
    </Dialog>
  );
}

// =================================================================== purchase invoices
export function PurchaseInvoicesPage() {
  const { can } = useAuth();
  const [q, setQ] = useState('');
  const [page, setPage] = useState(1);
  const [creating, setCreating] = useState(false);
  const [open, setOpen] = useState<string | null>(null);
  const search = useDebounced(q);
  const list = useApiPaged<InvoiceRow>(['invoices'], '/purchase-invoices', { q: search || undefined, page, pageSize: 25 });
  return (
    <div className="mx-auto max-w-7xl">
      <PageHeader icon={FileText} title="Alış qaimələri" description="Təchizatçı qaimələri, ƏDV, ödənişlər və qaytarmalar" actions={can('procurement.invoice') && <Button onClick={() => setCreating(true)}><Plus className="h-4 w-4" /> Yeni qaimə</Button>} />
      <Panel>
        <div className="mb-4"><SearchBox value={q} onChange={setQ} placeholder="Nömrə, təchizatçı" /></div>
        <DataTable
          rows={list.data?.rows}
          loading={list.isFetching}
          rowKey={(r) => r.id}
          onRowClick={(r) => setOpen(r.id)}
          empty="Qaimə yoxdur"
          columns={[
            { header: 'Nömrə', cell: (r) => (<div><span className="font-mono text-xs font-medium">{r.number}</span>{r.isReturn && <span className="ml-2 rounded bg-violet-50 px-1.5 text-xs text-violet-700">qaytarma</span>}{r.supplierInvoiceNo && <p className="text-xs text-slate-500">№ {r.supplierInvoiceNo}</p>}</div>) },
            { header: 'Təchizatçı', cell: (r) => r.supplier.name },
            { header: 'Tarix', cell: (r) => r.invoiceDate },
            { header: 'ƏDV', align: 'right', cell: (r) => azn(r.taxAmount) },
            { header: 'Cəmi', align: 'right', cell: (r) => <b>{azn(r.totalAmount)}</b> },
            { header: 'Ödənilib', align: 'right', cell: (r) => (r.isReturn ? '—' : azn(r.paidAmount)) },
            { header: 'Status', cell: (r) => <StatusBadge status={r.status} /> },
          ]}
        />
        <Pagination page={page} pageSize={25} total={list.data?.total ?? 0} onPage={setPage} />
      </Panel>
      {creating && <NewInvoiceDialog onClose={() => setCreating(false)} onCreated={(id) => (setCreating(false), setOpen(id))} />}
      {open && <InvoiceDialog id={open} onClose={() => setOpen(null)} />}
    </div>
  );
}

function NewInvoiceDialog({ onClose, onCreated }: { onClose: () => void; onCreated: (id: string) => void }) {
  const suppliers = useSuppliers();
  const [f, setF] = useState({ supplierId: '', supplierInvoiceNo: '', invoiceDate: todayIso(), dueDate: '', receive: true, warehouseId: '' });
  const [lines, setLines] = useState<POLine[]>([]);
  const save = useAction(
    (_: void, r) =>
      r<{ id: string }>('/purchase-invoices', {
        method: 'POST',
        body: { supplierId: f.supplierId, supplierInvoiceNo: f.supplierInvoiceNo || null, invoiceDate: f.invoiceDate, dueDate: f.dueDate || null, warehouseId: f.receive ? f.warehouseId : null, lines: lines.map((l) => ({ variantId: l.item.variantId, quantity: l.quantity, unitPrice: l.unitPrice || '0' })) },
      }),
    { success: 'Qaimə qaralaması yaradıldı', invalidate: [['invoices']], onSuccess: (i) => onCreated(i.id) },
  );
  return (
    <Dialog open title="Yeni alış qaiməsi" onClose={onClose}>
      <form className="space-y-3" onSubmit={(e) => (e.preventDefault(), save.mutate())}>
        <div className="grid grid-cols-2 gap-3">
          <Field2 label="Təchizatçı">
            <Select value={f.supplierId} onChange={(e) => setF({ ...f, supplierId: e.target.value })} required>
              <option value="">Seçin</option>
              {suppliers.data?.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
            </Select>
          </Field2>
          <Field2 label="Təchizatçının qaimə №"><Input value={f.supplierInvoiceNo} onChange={(e) => setF({ ...f, supplierInvoiceNo: e.target.value })} /></Field2>
          <Field2 label="Tarix"><Input type="date" value={f.invoiceDate} onChange={(e) => setF({ ...f, invoiceDate: e.target.value })} /></Field2>
          <Field2 label="Ödəmə tarixi"><Input type="date" value={f.dueDate} onChange={(e) => setF({ ...f, dueDate: e.target.value })} /></Field2>
        </div>
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={f.receive} onChange={(e) => setF({ ...f, receive: e.target.checked })} className="h-4 w-4 rounded" /> Keçirildikdə malı bu anbara mədaxil et</label>
        {f.receive && <WarehouseSelect value={f.warehouseId} onChange={(v) => setF((x) => ({ ...x, warehouseId: v }))} />}
        <LinesEditor lines={lines} setLines={setLines} priceLabel="Qiymət (ƏDV-siz)" />
        <p className="text-xs text-slate-500">ƏDV məhsulun təsdiqlənmiş vergi dərəcəsinə görə əlavə olunur.</p>
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose}>İmtina</Button>
          <Button type="submit" disabled={!lines.length || !f.supplierId} loading={save.isPending}>Qaralama yarat</Button>
        </div>
      </form>
    </Dialog>
  );
}

function InvoiceDialog({ id, onClose }: { id: string; onClose: () => void }) {
  const { can } = useAuth();
  const inv = useApi<InvoiceFull>(['invoice', id], `/purchase-invoices/${id}`);
  const [returning, setReturning] = useState(false);
  const [paying, setPaying] = useState(false);
  const post = useAction((_: void, r) => r(`/purchase-invoices/${id}/post`, { method: 'POST' }), { success: 'Qaimə keçirildi', invalidate: [['invoice', id], ['invoices'], ['stock'], ['suppliers']] });
  const d = inv.data;
  return (
    <Dialog open title={d ? `${d.isReturn ? 'Qaytarma' : 'Qaimə'} ${d.number}` : 'Qaimə'} onClose={onClose}>
      {d && (
        <div className="space-y-3 text-sm">
          <div className="flex flex-wrap items-center gap-3 text-slate-600"><StatusBadge status={d.status} /> <span>{d.supplier.name}</span> <span>{d.invoiceDate}</span></div>
          <table className="w-full">
            <thead className="text-xs uppercase text-slate-500"><tr><th className="py-1 text-left">Məhsul</th><th className="text-right">Miqdar</th><th className="text-right">Qiymət</th><th className="text-right">ƏDV</th><th className="text-right">Cəmi</th></tr></thead>
            <tbody className="divide-y divide-slate-100">
              {d.lines.map((l) => (
                <tr key={l.id}><td className="py-1.5">{l.name}</td><td className="text-right">{qty(l.quantity, l.unit)}</td><td className="text-right">{azn(Number(l.unitPrice).toFixed(2))}</td><td className="text-right text-slate-500">{azn(l.taxAmount)}</td><td className="text-right font-medium">{azn(l.totalAmount)}</td></tr>
              ))}
            </tbody>
          </table>
          <div className="ml-auto w-56 space-y-1 text-right">
            <p>Xalis: {azn(d.netAmount)}</p><p>ƏDV: {azn(d.taxAmount)}</p><p className="text-base font-semibold">Cəmi: {azn(d.totalAmount)}</p>
            {!d.isReturn && <p className="text-slate-500">Ödənilib: {azn(d.paidAmount)}</p>}
          </div>
          {d.returns.length > 0 && <p className="text-xs text-slate-500">Qaytarmalar: {d.returns.map((r) => `${r.number} (${azn(r.totalAmount)})`).join(', ')}</p>}
          <div className="flex flex-wrap justify-end gap-2">
            {d.status === 'DRAFT' && can('procurement.invoice') && <Button loading={post.isPending} onClick={() => post.mutate()}>Keçir</Button>}
            {d.status === 'POSTED' && !d.isReturn && can('procurement.invoice') && <Button variant="secondary" onClick={() => setReturning(true)}>Qaytarma</Button>}
            {d.status === 'POSTED' && !d.isReturn && can('payments.create') && Number(d.totalAmount) > Number(d.paidAmount) && (
              <Button onClick={() => setPaying(true)}><Wallet className="h-4 w-4" /> Ödə</Button>
            )}
          </div>
          {returning && <ReturnDialog invoice={d} onClose={() => setReturning(false)} />}
          {paying && <PaymentDialog kind="supplier" party={{ id: d.supplier.id, name: d.supplier.name, balance: (Number(d.totalAmount) - Number(d.paidAmount)).toFixed(2) }} invoiceId={d.id} onClose={() => setPaying(false)} />}
        </div>
      )}
    </Dialog>
  );
}

function ReturnDialog({ invoice, onClose }: { invoice: InvoiceFull; onClose: () => void }) {
  const [warehouseId, setWarehouseId] = useState('');
  const [q, setQ] = useState<Record<string, string>>({});
  const save = useAction(
    (_: void, r) => r(`/purchase-invoices/${invoice.id}/returns`, { method: 'POST', body: { warehouseId, lines: Object.entries(q).filter(([, v]) => Number(v) > 0).map(([variantId, quantity]) => ({ variantId, quantity })) } }),
    { success: 'Təchizatçıya qaytarma qeydə alındı', invalidate: [['invoice', invoice.id], ['invoices'], ['stock'], ['suppliers']], onSuccess: onClose },
  );
  return (
    <Dialog open title={`Qaytarma — ${invoice.number}`} onClose={onClose}>
      <div className="space-y-3 text-sm">
        <Field2 label="Hansı anbardan"><WarehouseSelect value={warehouseId} onChange={setWarehouseId} /></Field2>
        {invoice.lines.map((l) => (
          <div key={l.id} className="flex items-center gap-2">
            <span className="flex-1">{l.name} <span className="text-xs text-slate-400">(alınıb {qty(l.quantity)})</span></span>
            <Input className="w-24 text-right" placeholder="0" value={q[l.variantId] ?? ''} onChange={(e) => setQ({ ...q, [l.variantId]: e.target.value })} aria-label="Qaytarılan miqdar" />
          </div>
        ))}
        <Alert tone="blue">Mal anbardan silinir və təchizatçı borcu azalır.</Alert>
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={onClose}>İmtina</Button>
          <Button loading={save.isPending} onClick={() => save.mutate()}>Qaytar</Button>
        </div>
      </div>
    </Dialog>
  );
}
