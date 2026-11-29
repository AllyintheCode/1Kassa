'use client';

import { ArrowLeftRight, Boxes, ClipboardCheck, ClipboardList, Plus, Warehouse as WarehouseIcon } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Alert, Button, Dialog, Input } from '@/components/ui';
import {
  azn,
  ConfirmButton,
  DataTable,
  DOC_TYPE,
  Field2,
  ItemPicker,
  MOVE_TYPE,
  PageHeader,
  Pagination,
  Panel,
  qty,
  RemoveButton,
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
  type ItemRow,
} from '@/components/kit';
import { useAuth } from '@/lib/auth';
import { cn, formatDateTime } from '@/lib/format';

export interface WarehouseDto { id: string; code: string; name: string; address: string | null; status: string; branch: { id: string; name: string } }
interface BalanceRow { id: string; warehouse: { name: string }; variantId: string; name: string; sku: string; unit: string; quantity: string; avgCost: string; totalCost: string; minStock: string | null; low: boolean }
interface MovementRow { id: string; type: string; occurredAt: string; warehouse: string; name: string; quantity: string; unitCost: string; totalCost: string; balanceAfter: string; document: { number: string; type: string }; negativeOverride: boolean }
interface DocRow { id: string; type: string; number: string; status: string; documentDate: string; warehouse: string; targetWarehouse: string | null; reason: string | null; lineCount: number }
interface DocFull {
  id: string; type: string; number: string; status: string; documentDate: string; reason: string | null; warehouse: { name: string }; targetWarehouse: { name: string } | null;
  lines: Array<{ id: string; name: string; sku: string; unit: string; quantity: string; unitCost: string | null }>;
  movements: Array<{ id: string; type: string; warehouse: string; name: string; quantity: string; unitCost: string; totalCost: string; balanceAfter: string }>;
}

export function useWarehouses() {
  return useApi<WarehouseDto[]>(['warehouses'], '/warehouses');
}

export function WarehouseSelect({ value, onChange, label = 'Anbar', allowAll }: { value: string; onChange: (v: string) => void; label?: string; allowAll?: boolean }) {
  const wh = useWarehouses();
  useEffect(() => {
    if (!allowAll && !value && wh.data?.[0]) onChange(wh.data[0].id);
  }, [allowAll, value, wh.data, onChange]);
  return (
    <Select value={value} onChange={(e) => onChange(e.target.value)} aria-label={label}>
      {allowAll && <option value="">Bütün anbarlar</option>}
      {wh.data?.map((w) => (
        <option key={w.id} value={w.id}>
          {w.name}
        </option>
      ))}
    </Select>
  );
}

// =================================================================== stock
export function StockPage() {
  const [tab, setTab] = useState<'balances' | 'movements'>('balances');
  const [warehouseId, setWarehouseId] = useState('');
  const [q, setQ] = useState('');
  const [lowOnly, setLowOnly] = useState(false);
  const [page, setPage] = useState(1);
  const search = useDebounced(q);
  useEffect(() => setPage(1), [search, warehouseId, lowOnly, tab]);
  const balances = useApi<{ items: BalanceRow[]; total: number; totalValue: string }>(['stock', warehouseId, search, lowOnly, page], tab === 'balances' ? '/inventory/balances' : null, {
    warehouseId: warehouseId || undefined, q: search || undefined, lowOnly: lowOnly ? 'true' : undefined, page, pageSize: 50,
  });
  const moves = useApiPaged<MovementRow>(['movements', warehouseId, page], '/inventory/movements', { warehouseId: warehouseId || undefined, page, pageSize: 50 });

  return (
    <div className="mx-auto max-w-7xl">
      <PageHeader icon={Boxes} title="Anbar qalıqları" description="Real vaxt qalıqları, maya dəyəri və bütün hərəkətlər" />
      {tab === 'balances' && balances.data && (
        <div className="mb-4 grid gap-4 sm:grid-cols-3">
          <StatCard icon={Boxes} label="Anbar dəyəri (maya)" value={azn(balances.data.totalValue)} tone="brand" />
          <StatCard icon={ClipboardList} label="Mövqe sayı" value={balances.data.total} tone="slate" />
          <StatCard icon={ClipboardCheck} label="Minimumdan az" value={balances.data.items.filter((b) => b.low).length} tone="amber" hint="cari səhifədə" />
        </div>
      )}
      <Tabs value={tab} onChange={setTab} tabs={[{ id: 'balances', label: 'Qalıqlar' }, { id: 'movements', label: 'Hərəkətlər' }]} />
      <Panel>
        <div className="mb-4 flex flex-wrap items-center gap-2">
          <div className="w-56">
            <WarehouseSelect value={warehouseId} onChange={setWarehouseId} allowAll />
          </div>
          {tab === 'balances' && (
            <>
              <SearchBox value={q} onChange={setQ} placeholder="Məhsul, SKU, barkod" />
              <label className="flex items-center gap-2 text-sm text-slate-600">
                <input type="checkbox" checked={lowOnly} onChange={(e) => setLowOnly(e.target.checked)} className="h-4 w-4 rounded border-slate-300" /> Yalnız minimumdan az
              </label>
            </>
          )}
        </div>
        {tab === 'balances' ? (
          <>
            <DataTable
              rows={balances.data?.items}
              loading={balances.isFetching}
              rowKey={(r) => r.id}
              empty="Qalıq yoxdur"
              emptyHint="Mədaxil sənədi və ya satınalma qəbulu ilə mal daxil edin."
              columns={[
                { header: 'Məhsul', cell: (r) => (<div><p className="font-medium">{r.name}</p><p className="text-xs text-slate-500">{r.sku}</p></div>) },
                { header: 'Anbar', cell: (r) => r.warehouse.name },
                { header: 'Qalıq', align: 'right', cell: (r) => <span className={cn('font-semibold', r.low && 'text-red-600', Number(r.quantity) < 0 && 'text-red-700')}>{qty(r.quantity, r.unit)}</span> },
                { header: 'Min.', align: 'right', cell: (r) => (r.minStock ? qty(r.minStock) : '—') },
                { header: 'Orta maya', align: 'right', cell: (r) => azn(Number(r.avgCost).toFixed(4)) },
                { header: 'Dəyər', align: 'right', cell: (r) => azn(r.totalCost) },
              ]}
            />
            <Pagination page={page} pageSize={50} total={balances.data?.total ?? 0} onPage={setPage} />
          </>
        ) : (
          <>
            <DataTable
              rows={moves.data?.rows}
              loading={moves.isFetching}
              rowKey={(r) => r.id}
              empty="Hərəkət yoxdur"
              columns={[
                { header: 'Vaxt', cell: (r) => <span className="whitespace-nowrap text-slate-600">{formatDateTime(r.occurredAt)}</span> },
                { header: 'Növ', cell: (r) => <span className="text-xs font-medium">{MOVE_TYPE[r.type] ?? r.type}</span> },
                { header: 'Sənəd', cell: (r) => <span className="font-mono text-xs">{r.document.number}</span> },
                { header: 'Məhsul', cell: (r) => r.name },
                { header: 'Anbar', cell: (r) => r.warehouse },
                { header: 'Miqdar', align: 'right', cell: (r) => <span className={Number(r.quantity) > 0 ? 'text-emerald-700' : 'text-red-600'}>{Number(r.quantity) > 0 ? '+' : ''}{qty(r.quantity)}</span> },
                { header: 'Maya', align: 'right', cell: (r) => azn(r.totalCost) },
                { header: 'Qalıq', align: 'right', cell: (r) => <span className={r.negativeOverride ? 'font-semibold text-red-600' : ''}>{qty(r.balanceAfter)}</span> },
              ]}
            />
            <Pagination page={page} pageSize={50} total={moves.data?.total ?? 0} onPage={setPage} />
          </>
        )}
      </Panel>
    </div>
  );
}

// =================================================================== stock documents
const DOC_TYPES = ['GOODS_RECEIPT', 'GOODS_ISSUE', 'TRANSFER', 'ADJUSTMENT', 'WRITE_OFF'] as const;
type DocType = (typeof DOC_TYPES)[number];
const DOC_PERM: Record<DocType, string> = { GOODS_RECEIPT: 'inventory.receive', GOODS_ISSUE: 'inventory.issue', TRANSFER: 'inventory.transfer', ADJUSTMENT: 'inventory.adjust', WRITE_OFF: 'inventory.writeoff' };

export function StockDocumentsPage() {
  const { can } = useAuth();
  const [type, setType] = useState('');
  const [status, setStatus] = useState('');
  const [q, setQ] = useState('');
  const [page, setPage] = useState(1);
  const [creating, setCreating] = useState<DocType | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const search = useDebounced(q);
  const list = useApiPaged<DocRow>(['stock-docs'], '/stock-documents', { type: type || undefined, status: status || undefined, q: search || undefined, page, pageSize: 25 });
  const allowed = DOC_TYPES.filter((t) => can(DOC_PERM[t] as never));
  return (
    <div className="mx-auto max-w-7xl">
      <PageHeader
        icon={ArrowLeftRight}
        title="Anbar sənədləri"
        description="Mədaxil, məxaric, köçürmə, düzəliş və silinmə"
        actions={allowed.map((t) => (
          <Button key={t} variant={t === 'GOODS_RECEIPT' ? 'primary' : 'secondary'} onClick={() => setCreating(t)}>
            <Plus className="h-4 w-4" /> {DOC_TYPE[t]}
          </Button>
        ))}
      />
      <Panel>
        <div className="mb-4 flex flex-wrap gap-2">
          <SearchBox value={q} onChange={setQ} placeholder="Sənəd nömrəsi" />
          <Select className="max-w-[12rem]" value={type} onChange={(e) => setType(e.target.value)} aria-label="Növ">
            <option value="">Bütün növlər</option>
            {Object.entries(DOC_TYPE).map(([k, v]) => (
              <option key={k} value={k}>
                {v}
              </option>
            ))}
          </Select>
          <Select className="max-w-[10rem]" value={status} onChange={(e) => setStatus(e.target.value)} aria-label="Status">
            <option value="">Bütün statuslar</option>
            <option value="DRAFT">Qaralama</option>
            <option value="POSTED">Keçirilib</option>
            <option value="REVERSED">Storno</option>
            <option value="CANCELLED">Ləğv</option>
          </Select>
        </div>
        <DataTable
          rows={list.data?.rows}
          loading={list.isFetching}
          rowKey={(r) => r.id}
          onRowClick={(r) => setOpen(r.id)}
          empty="Sənəd yoxdur"
          columns={[
            { header: 'Nömrə', cell: (r) => <span className="font-mono text-xs font-medium">{r.number}</span> },
            { header: 'Növ', cell: (r) => DOC_TYPE[r.type] ?? r.type },
            { header: 'Tarix', cell: (r) => r.documentDate },
            { header: 'Anbar', cell: (r) => (r.targetWarehouse ? `${r.warehouse} → ${r.targetWarehouse}` : r.warehouse) },
            { header: 'Sətir', align: 'right', cell: (r) => r.lineCount },
            { header: 'Status', cell: (r) => <StatusBadge status={r.status} /> },
          ]}
        />
        <Pagination page={page} pageSize={25} total={list.data?.total ?? 0} onPage={setPage} />
      </Panel>
      {creating && <NewDocumentDialog type={creating} onClose={() => setCreating(null)} onCreated={(id) => (setCreating(null), setOpen(id))} />}
      {open && <DocumentDialog id={open} onClose={() => setOpen(null)} />}
    </div>
  );
}

interface DraftLine { item: ItemRow; quantity: string; unitCost: string }

function NewDocumentDialog({ type, onClose, onCreated }: { type: DocType; onClose: () => void; onCreated: (id: string) => void }) {
  const [warehouseId, setWarehouseId] = useState('');
  const [targetWarehouseId, setTarget] = useState('');
  const [date, setDate] = useState(todayIso());
  const [reason, setReason] = useState('');
  const [lines, setLines] = useState<DraftLine[]>([]);
  const wh = useWarehouses();
  const needCost = type === 'GOODS_RECEIPT' || type === 'ADJUSTMENT';
  const save = useAction(
    (_: void, r) =>
      r<{ id: string }>('/stock-documents', {
        method: 'POST',
        body: {
          type,
          warehouseId,
          targetWarehouseId: type === 'TRANSFER' ? targetWarehouseId : null,
          documentDate: date,
          reason: reason || null,
          lines: lines.map((l) => ({ variantId: l.item.variantId, quantity: l.quantity, unitCost: needCost && l.unitCost ? l.unitCost : null })),
        },
      }),
    { success: 'Qaralama yaradıldı — yoxlayıb keçirin', invalidate: [['stock-docs']], onSuccess: (d) => onCreated(d.id) },
  );
  return (
    <Dialog open title={`Yeni sənəd: ${DOC_TYPE[type]}`} onClose={onClose}>
      <form className="space-y-3" onSubmit={(e) => (e.preventDefault(), save.mutate())}>
        <div className="grid grid-cols-2 gap-3">
          <Field2 label={type === 'TRANSFER' ? 'Haradan' : 'Anbar'}>
            <WarehouseSelect value={warehouseId} onChange={setWarehouseId} />
          </Field2>
          {type === 'TRANSFER' ? (
            <Field2 label="Haraya">
              <Select value={targetWarehouseId} onChange={(e) => setTarget(e.target.value)} required>
                <option value="">Seçin</option>
                {wh.data?.filter((w) => w.id !== warehouseId).map((w) => (
                  <option key={w.id} value={w.id}>
                    {w.name}
                  </option>
                ))}
              </Select>
            </Field2>
          ) : (
            <Field2 label="Tarix">
              <Input type="date" value={date} onChange={(e) => setDate(e.target.value)} />
            </Field2>
          )}
        </div>
        <Field2 label="Səbəb / qeyd">
          <Input value={reason} onChange={(e) => setReason(e.target.value)} placeholder={type === 'WRITE_OFF' ? 'Məs. zədələnmiş mal' : ''} />
        </Field2>
        <ItemPicker warehouseId={warehouseId} onPick={(item) => setLines((l) => [...l, { item, quantity: '1', unitCost: item.purchasePrice ? String(Number(item.purchasePrice)) : '' }])} />
        {type === 'ADJUSTMENT' && <p className="text-xs text-slate-500">Düzəlişdə müsbət miqdar artırır, mənfi miqdar azaldır.</p>}
        <div className="max-h-64 overflow-y-auto rounded-lg border border-slate-200">
          {lines.length === 0 ? (
            <p className="p-4 text-center text-sm text-slate-400">Məhsul əlavə edin</p>
          ) : (
            lines.map((l, i) => (
              <div key={i} className="flex items-center gap-2 border-b border-slate-100 px-3 py-2 last:border-0">
                <span className="min-w-0 flex-1 truncate text-sm">{l.item.name}</span>
                <Input className="w-24 text-right" value={l.quantity} onChange={(e) => setLines((x) => x.map((y, j) => (j === i ? { ...y, quantity: e.target.value } : y)))} aria-label="Miqdar" />
                <span className="w-8 text-xs text-slate-500">{l.item.unitCode}</span>
                {needCost && (
                  <Input className="w-24 text-right" placeholder="maya ₼" value={l.unitCost} onChange={(e) => setLines((x) => x.map((y, j) => (j === i ? { ...y, unitCost: e.target.value } : y)))} aria-label="Maya" />
                )}
                <RemoveButton onClick={() => setLines((x) => x.filter((_, j) => j !== i))} />
              </div>
            ))
          )}
        </div>
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose}>
            İmtina
          </Button>
          <Button type="submit" disabled={!lines.length} loading={save.isPending}>
            Qaralama yarat
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

function DocumentDialog({ id, onClose }: { id: string; onClose: () => void }) {
  const { can } = useAuth();
  const doc = useApi<DocFull>(['stock-doc', id], `/stock-documents/${id}`);
  const inv = [['stock-docs'], ['stock-doc', id], ['stock'], ['movements']];
  const post = useAction((_: void, r) => r(`/stock-documents/${id}/post`, { method: 'POST' }), { success: 'Sənəd keçirildi, qalıqlar yeniləndi', invalidate: inv });
  const reverse = useAction((_: void, r) => r(`/stock-documents/${id}/reverse`, { method: 'POST' }), { success: 'Sənəd storno edildi', invalidate: inv });
  const cancel = useAction((_: void, r) => r(`/stock-documents/${id}/cancel`, { method: 'POST' }), { success: 'Qaralama ləğv edildi', invalidate: inv });
  const d = doc.data;
  return (
    <Dialog open title={d ? `${DOC_TYPE[d.type] ?? d.type} ${d.number}` : 'Sənəd'} onClose={onClose}>
      {!d ? null : (
        <div className="space-y-4 text-sm">
          <div className="flex flex-wrap items-center gap-3 text-slate-600">
            <StatusBadge status={d.status} />
            <span>{d.documentDate}</span>
            <span>
              {d.warehouse.name}
              {d.targetWarehouse ? ` → ${d.targetWarehouse.name}` : ''}
            </span>
          </div>
          {d.reason && <p className="text-slate-600">{d.reason}</p>}
          <table className="w-full text-sm">
            <tbody className="divide-y divide-slate-100">
              {(d.movements.length ? d.movements : d.lines).map((l) => (
                <tr key={l.id}>
                  <td className="py-1.5">{l.name}</td>
                  <td className="py-1.5 text-right tabular-nums">{qty(l.quantity)}</td>
                  <td className="py-1.5 text-right text-slate-500">{'totalCost' in l ? azn(l.totalCost) : l.unitCost ? azn(Number(l.unitCost).toFixed(2)) : ''}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {d.status === 'DRAFT' && <Alert tone="blue">Qaralama qalıqlara təsir etmir. Keçirdikdən sonra dəyişiklik yalnız storno ilə mümkündür.</Alert>}
          <div className="flex flex-wrap justify-end gap-2">
            {d.status === 'DRAFT' && can('inventory.post') && (
              <>
                <Button variant="secondary" loading={cancel.isPending} onClick={() => cancel.mutate()}>
                  Ləğv et
                </Button>
                <Button loading={post.isPending} onClick={() => post.mutate()}>
                  Keçir
                </Button>
              </>
            )}
            {d.status === 'POSTED' && can('inventory.reverse') && DOC_TYPES.includes(d.type as DocType) && (
              <ConfirmButton
                label="Storno"
                variant="danger"
                loading={reverse.isPending}
                title="Sənədi storno et"
                message="Bütün hərəkətlər əks hərəkətlərlə ləğv ediləcək. Orijinal qeydlər silinmir."
                onConfirm={() => reverse.mutate()}
              />
            )}
          </div>
        </div>
      )}
    </Dialog>
  );
}

// =================================================================== stocktakes
interface StocktakeRow { id: string; number: string; status: string; warehouse: string; startedAt: string; completedAt: string | null; lineCount: number }
interface StocktakeFull { id: string; number: string; status: string; warehouse: { name: string }; lines: Array<{ id: string; name: string; sku: string; unit: string; expectedQty: string; countedQty: string | null; difference: string | null }> }

export function StocktakesPage() {
  const { can } = useAuth();
  const [page, setPage] = useState(1);
  const [warehouseId, setWarehouseId] = useState('');
  const [open, setOpen] = useState<string | null>(null);
  const list = useApiPaged<StocktakeRow>(['stocktakes'], '/stocktakes', { page, pageSize: 25 });
  const start = useAction((_: void, r) => r<{ id: string }>('/stocktakes', { method: 'POST', body: { warehouseId } }), {
    success: 'İnventarizasiya başladı',
    invalidate: [['stocktakes']],
    onSuccess: (s) => setOpen(s.id),
  });
  return (
    <div className="mx-auto max-w-6xl">
      <PageHeader
        icon={ClipboardCheck}
        title="İnventarizasiya"
        description="Faktiki sayım və qalıqların düzəlişi"
        actions={
          can('inventory.stocktake') && (
            <div className="flex gap-2">
              <div className="w-52">
                <WarehouseSelect value={warehouseId} onChange={setWarehouseId} />
              </div>
              <Button loading={start.isPending} onClick={() => start.mutate()}>
                <Plus className="h-4 w-4" /> Başlat
              </Button>
            </div>
          )
        }
      />
      <Panel>
        <DataTable
          rows={list.data?.rows}
          loading={list.isFetching}
          rowKey={(r) => r.id}
          onRowClick={(r) => setOpen(r.id)}
          empty="İnventarizasiya aparılmayıb"
          columns={[
            { header: 'Nömrə', cell: (r) => <span className="font-mono text-xs font-medium">{r.number}</span> },
            { header: 'Anbar', cell: (r) => r.warehouse },
            { header: 'Başlanıb', cell: (r) => formatDateTime(r.startedAt) },
            { header: 'Mövqe', align: 'right', cell: (r) => r.lineCount },
            { header: 'Status', cell: (r) => <StatusBadge status={r.status} /> },
          ]}
        />
        <Pagination page={page} pageSize={25} total={list.data?.total ?? 0} onPage={setPage} />
      </Panel>
      {open && <StocktakeDialog id={open} onClose={() => setOpen(null)} />}
    </div>
  );
}

function StocktakeDialog({ id, onClose }: { id: string; onClose: () => void }) {
  const st = useApi<StocktakeFull>(['stocktake', id], `/stocktakes/${id}`);
  const [counts, setCounts] = useState<Record<string, string>>({});
  const [filter, setFilter] = useState('');
  useEffect(() => {
    if (st.data) setCounts(Object.fromEntries(st.data.lines.map((l) => [l.id, l.countedQty == null ? '' : String(Number(l.countedQty))])));
  }, [st.data]);
  const inv = [['stocktake', id], ['stocktakes'], ['stock']];
  const save = useAction((_: void, r) => r(`/stocktakes/${id}/counts`, { method: 'PATCH', body: { counts: Object.entries(counts).map(([lineId, v]) => ({ lineId, countedQty: v === '' ? null : v })) } }), { success: 'Sayım yadda saxlanıldı', invalidate: inv });
  const complete = useAction(async (_: void, r) => {
    await r(`/stocktakes/${id}/counts`, { method: 'PATCH', body: { counts: Object.entries(counts).map(([lineId, v]) => ({ lineId, countedQty: v === '' ? null : v })) } });
    return r(`/stocktakes/${id}/complete`, { method: 'POST' });
  }, { success: 'İnventarizasiya tamamlandı, qalıqlar düzəldildi', invalidate: inv, onSuccess: onClose });
  const d = st.data;
  const editable = d?.status === 'DRAFT';
  const lines = d?.lines.filter((l) => !filter || l.name.toLowerCase().includes(filter.toLowerCase()) || l.sku.includes(filter)) ?? [];
  return (
    <Dialog open title={d ? `İnventarizasiya ${d.number} — ${d.warehouse.name}` : 'İnventarizasiya'} onClose={onClose}>
      {d && (
        <div className="space-y-3">
          <SearchBox value={filter} onChange={setFilter} placeholder="Məhsul axtar" className="max-w-none" />
          <div className="max-h-80 overflow-y-auto rounded-lg border border-slate-200">
            <table className="w-full text-sm">
              <thead className="sticky top-0 bg-slate-50 text-xs uppercase text-slate-500">
                <tr>
                  <th className="px-3 py-2 text-left">Məhsul</th>
                  <th className="px-3 py-2 text-right">Uçot</th>
                  <th className="px-3 py-2 text-right">Faktiki</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {lines.map((l) => {
                  const c = counts[l.id] ?? '';
                  const diff = c === '' ? null : Number(c) - Number(l.expectedQty);
                  return (
                    <tr key={l.id}>
                      <td className="px-3 py-1.5">
                        {l.name}
                        {diff != null && diff !== 0 && <span className={cn('ml-2 text-xs font-medium', diff > 0 ? 'text-emerald-600' : 'text-red-600')}>{diff > 0 ? '+' : ''}{qty(String(diff))}</span>}
                      </td>
                      <td className="px-3 py-1.5 text-right tabular-nums text-slate-500">{qty(l.expectedQty, l.unit)}</td>
                      <td className="px-3 py-1.5 text-right">
                        <Input className="ml-auto h-8 w-24 text-right" disabled={!editable} value={c} onChange={(e) => setCounts((x) => ({ ...x, [l.id]: e.target.value }))} aria-label={`${l.name} faktiki`} />
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          {editable && (
            <div className="flex justify-end gap-2">
              <Button variant="secondary" loading={save.isPending} onClick={() => save.mutate()}>
                Yadda saxla
              </Button>
              <ConfirmButton
                label="Tamamla"
                variant="primary"
                loading={complete.isPending}
                title="İnventarizasiyanı tamamla"
                message="Sayılmış mövqelər üzrə qalıq faktiki miqdara bərabərləşdiriləcək (düzəliş sənədi yaradılır). Sayılmamış mövqelər dəyişmir."
                onConfirm={() => complete.mutate()}
              />
            </div>
          )}
        </div>
      )}
    </Dialog>
  );
}

// =================================================================== warehouses
interface Branch { id: string; name: string; code: string }
export function WarehousesPage() {
  const { can } = useAuth();
  const wh = useWarehouses();
  const branches = useApi<Branch[]>(['branches-all'], '/branches', { pageSize: 200 });
  const [f, setF] = useState({ branchId: '', code: '', name: '', address: '' });
  useEffect(() => {
    if (!f.branchId && branches.data?.[0]) setF((x) => ({ ...x, branchId: branches.data![0]!.id }));
  }, [branches.data, f.branchId]);
  const add = useAction((_: void, r) => r('/warehouses', { method: 'POST', body: { ...f, address: f.address || null } }), {
    success: 'Anbar yaradıldı',
    invalidate: [['warehouses']],
    onSuccess: () => setF((x) => ({ ...x, code: '', name: '', address: '' })),
  });
  return (
    <div className="mx-auto max-w-5xl">
      <PageHeader icon={WarehouseIcon} title="Anbarlar" description="Filiallar üzrə anbarlar" />
      {can('warehouses.manage') && (
        <Panel title="Yeni anbar" className="mb-4">
          <form className="grid gap-2 sm:grid-cols-5" onSubmit={(e) => (e.preventDefault(), add.mutate())}>
            <Select value={f.branchId} onChange={(e) => setF({ ...f, branchId: e.target.value })} aria-label="Filial">
              {branches.data?.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.name}
                </option>
              ))}
            </Select>
            <Input placeholder="Kod" value={f.code} onChange={(e) => setF({ ...f, code: e.target.value })} required />
            <Input placeholder="Ad" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} required />
            <Input placeholder="Ünvan" value={f.address} onChange={(e) => setF({ ...f, address: e.target.value })} />
            <Button type="submit" loading={add.isPending}>
              <Plus className="h-4 w-4" /> Yarat
            </Button>
          </form>
        </Panel>
      )}
      <Panel>
        <DataTable
          rows={wh.data}
          loading={wh.isLoading}
          rowKey={(w) => w.id}
          empty="Anbar yoxdur"
          columns={[
            { header: 'Kod', cell: (w) => <span className="font-mono text-xs">{w.code}</span> },
            { header: 'Ad', cell: (w) => <span className="font-medium">{w.name}</span> },
            { header: 'Filial', cell: (w) => w.branch.name },
            { header: 'Ünvan', cell: (w) => w.address ?? '—' },
            { header: 'Status', cell: (w) => <StatusBadge status={w.status} /> },
          ]}
        />
      </Panel>
    </div>
  );
}
