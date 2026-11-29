'use client';

import { BadgePercent, Download, FolderTree, Package, Plus, ShieldCheck, Trash2, Upload } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Alert, Badge, Button, Dialog, Input } from '@/components/ui';
import {
  azn,
  ConfirmButton,
  DataTable,
  downloadText,
  Field2,
  PageHeader,
  Pagination,
  Panel,
  qty,
  SearchBox,
  Select,
  StatusBadge,
  Tabs,
  todayIso,
  useAction,
  useApi,
  useApiPaged,
  useDebounced,
} from '@/components/kit';
import { useAuth } from '@/lib/auth';
import { formatDateTime } from '@/lib/format';

interface Unit { id: string; code: string; name: string; decimals: number; fiscalUnitCode: string | null; system: boolean }
interface Category { id: string; name: string; parentId: string | null; depth: number; status: string; productCount: number }
interface Brand { id: string; name: string }
interface Rate { id: string; kind: string; name: string; rate: string; fiscalTaxCode: string | null; validFrom: string; validTo: string | null; approved: boolean; approvedAt: string | null }
interface TaxCat { id: string; code: string; name: string; status: string; currentRate: Rate | null; rates: Rate[] }
interface ProductRow {
  id: string; type: string; sku: string; name: string; status: string; category: { id: string; name: string } | null; unit: { code: string };
  taxCategory: { name: string }; trackStock: boolean; minStock: string | null; salePrice: string | null; barcodes: string[]; variantsCount: number; stock: string;
}
interface ProductFull {
  id: string; type: 'GOODS' | 'SERVICE'; sku: string; name: string; description: string | null; categoryId: string | null; brandId: string | null; unitId: string; taxCategoryId: string;
  trackStock: boolean; minStock: string | null; maxStock: string | null; status: string; salePrice: string; purchasePrice: string | null; wholesalePrice: string | null; barcodes: string[];
  variants: Array<{ id: string; sku: string; name: string | null; isDefault: boolean; salePrice: string; barcodes: string[]; stock: string; status: string }>;
  priceHistory: Array<{ field: string; oldValue: string | null; newValue: string; changedAt: string }>;
}

const TAX_KIND: Record<string, string> = { VAT: 'ƏDV', VAT_EXEMPT: 'ƏDV-dən azad', SIMPLIFIED: 'Sadə vergi', TRADE_MARGIN: 'Ticarət əlavəsi', OTHER: 'Digər' };
const FISCAL_CODES = [
  ['4', '4 — ƏDV 18%'],
  ['6', '6 — ƏDV-dən azad'],
  ['1', '1 — Sadə vergi 2%'],
  ['3', '3 — Sadə vergi 8%'],
  ['7', '7 — Ticarət əlavəsi 18%'],
];

// =================================================================== products
export function ProductsPage() {
  const { can } = useAuth();
  const [q, setQ] = useState('');
  const [categoryId, setCategoryId] = useState('');
  const [page, setPage] = useState(1);
  const [editing, setEditing] = useState<string | 'new' | null>(null);
  const [importOpen, setImportOpen] = useState(false);
  const search = useDebounced(q);
  useEffect(() => setPage(1), [search, categoryId]);
  const list = useApiPaged<ProductRow>(['products'], '/products', { q: search, categoryId: categoryId || undefined, page, pageSize: 25 });
  const cats = useApi<Category[]>(['categories'], '/categories');
  const { request } = useAuth();

  return (
    <div className="mx-auto max-w-7xl">
      <PageHeader
        icon={Package}
        title="Məhsullar"
        description="Mal və xidmətlər kataloqu, barkodlar və qiymətlər"
        actions={
          <>
            {can('reports.export') && (
              <Button
                variant="secondary"
                onClick={async () => {
                  const r = await request<{ filename: string; content: string }>('/products/export');
                  downloadText(r.data.filename, r.data.content);
                }}
              >
                <Download className="h-4 w-4" /> İxrac (CSV)
              </Button>
            )}
            {can('products.import') && (
              <Button variant="secondary" onClick={() => setImportOpen(true)}>
                <Upload className="h-4 w-4" /> İdxal
              </Button>
            )}
            {can('products.create') && (
              <Button onClick={() => setEditing('new')}>
                <Plus className="h-4 w-4" /> Yeni məhsul
              </Button>
            )}
          </>
        }
      />
      <Panel>
        <div className="mb-4 flex flex-wrap gap-2">
          <SearchBox value={q} onChange={setQ} placeholder="Ad, SKU və ya barkod" />
          <Select className="max-w-[14rem]" value={categoryId} onChange={(e) => setCategoryId(e.target.value)} aria-label="Kateqoriya">
            <option value="">Bütün kateqoriyalar</option>
            {cats.data?.map((c) => (
              <option key={c.id} value={c.id}>
                {'— '.repeat(c.depth)}
                {c.name}
              </option>
            ))}
          </Select>
        </div>
        <DataTable
          rows={list.data?.rows}
          loading={list.isFetching}
          rowKey={(r) => r.id}
          onRowClick={(r) => setEditing(r.id)}
          empty={search ? 'Axtarışa uyğun məhsul yoxdur' : 'Hələ məhsul yoxdur'}
          emptyHint={!search && can('products.create') ? '"Yeni məhsul" və ya CSV idxalı ilə başlayın.' : undefined}
          columns={[
            {
              header: 'Məhsul',
              cell: (r) => (
                <div>
                  <p className="font-medium text-slate-900">{r.name}</p>
                  <p className="text-xs text-slate-500">
                    {r.sku}
                    {r.type === 'SERVICE' && ' · xidmət'}
                    {r.variantsCount > 1 && ` · ${r.variantsCount} variant`}
                  </p>
                </div>
              ),
            },
            { header: 'Kateqoriya', cell: (r) => r.category?.name ?? <span className="text-slate-400">—</span> },
            { header: 'Barkod', cell: (r) => <span className="font-mono text-xs text-slate-600">{r.barcodes[0] ?? '—'}{r.barcodes.length > 1 ? ` +${r.barcodes.length - 1}` : ''}</span> },
            { header: 'Vergi', cell: (r) => <span className="text-xs text-slate-600">{r.taxCategory.name}</span> },
            { header: 'Qiymət', align: 'right', cell: (r) => <span className="font-medium">{azn(r.salePrice)}</span> },
            {
              header: 'Qalıq',
              align: 'right',
              cell: (r) =>
                r.trackStock ? (
                  <span className={r.minStock && Number(r.stock) < Number(r.minStock) ? 'font-medium text-red-600' : ''}>{qty(r.stock, r.unit.code)}</span>
                ) : (
                  <span className="text-slate-400">—</span>
                ),
            },
            { header: 'Status', cell: (r) => <StatusBadge status={r.status} /> },
          ]}
        />
        <Pagination page={page} pageSize={25} total={list.data?.total ?? 0} onPage={setPage} />
      </Panel>
      {editing && <ProductDialog id={editing} onClose={() => setEditing(null)} />}
      <ImportDialog open={importOpen} onClose={() => setImportOpen(false)} />
    </div>
  );
}

function ProductDialog({ id, onClose }: { id: string; onClose: () => void }) {
  const { can } = useAuth();
  const isNew = id === 'new';
  const product = useApi<ProductFull>(['product', id], isNew ? null : `/products/${id}`);
  const units = useApi<Unit[]>(['units'], '/units');
  const taxes = useApi<TaxCat[]>(['tax'], '/tax/categories');
  const cats = useApi<Category[]>(['categories'], '/categories');
  const brands = useApi<Brand[]>(['brands'], '/brands');
  const [f, setF] = useState({
    type: 'GOODS', name: '', sku: '', unitId: '', taxCategoryId: '', categoryId: '', brandId: '', salePrice: '', purchasePrice: '', wholesalePrice: '',
    minStock: '', barcodes: '', trackStock: true, status: 'ACTIVE',
  });
  const set = (k: keyof typeof f, v: string | boolean) => setF((p) => ({ ...p, [k]: v }));
  useEffect(() => {
    const p = product.data;
    if (p)
      setF({
        type: p.type, name: p.name, sku: p.sku, unitId: p.unitId, taxCategoryId: p.taxCategoryId, categoryId: p.categoryId ?? '', brandId: p.brandId ?? '',
        salePrice: Number(p.salePrice).toString(), purchasePrice: p.purchasePrice ? Number(p.purchasePrice).toString() : '', wholesalePrice: p.wholesalePrice ? Number(p.wholesalePrice).toString() : '',
        minStock: p.minStock ? Number(p.minStock).toString() : '', barcodes: p.barcodes.join(', '), trackStock: p.trackStock, status: p.status,
      });
  }, [product.data]);
  useEffect(() => {
    if (isNew && units.data && !f.unitId) set('unitId', units.data.find((u) => u.code === 'pcs')?.id ?? '');
    if (isNew && taxes.data?.[0] && !f.taxCategoryId) set('taxCategoryId', taxes.data[0].id);
  }, [isNew, units.data, taxes.data, f.unitId, f.taxCategoryId]);

  const save = useAction(
    (_: void, request) => {
      const body = {
        type: f.type, name: f.name, sku: f.sku, unitId: f.unitId, taxCategoryId: f.taxCategoryId, categoryId: f.categoryId || null, brandId: f.brandId || null,
        salePrice: f.salePrice || '0', purchasePrice: f.purchasePrice || null, wholesalePrice: f.wholesalePrice || null, minStock: f.minStock || null,
        barcodes: f.barcodes.split(/[,\s]+/).map((b) => b.trim()).filter(Boolean), trackStock: f.type === 'GOODS' && f.trackStock, ...(isNew ? {} : { status: f.status }),
      };
      return isNew ? request('/products', { method: 'POST', body }) : request(`/products/${id}`, { method: 'PATCH', body });
    },
    { success: 'Məhsul yadda saxlanıldı', invalidate: [['products'], ['product', id]], onSuccess: onClose },
  );
  const readOnly = isNew ? !can('products.create') : !can('products.update');

  return (
    <Dialog open title={isNew ? 'Yeni məhsul' : f.name || 'Məhsul'} onClose={onClose}>
      <form
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          save.mutate();
        }}
      >
        <fieldset disabled={readOnly} className="grid grid-cols-2 gap-3">
          <div className="col-span-2 flex gap-2">
            {(['GOODS', 'SERVICE'] as const).map((t) => (
              <button key={t} type="button" onClick={() => set('type', t)} className={`flex-1 rounded-lg border px-3 py-2 text-sm font-medium ${f.type === t ? 'border-brand-500 bg-brand-50 text-brand-700' : 'border-slate-200 text-slate-600'}`}>
                {t === 'GOODS' ? 'Mal' : 'Xidmət'}
              </button>
            ))}
          </div>
          <div className="col-span-2">
            <Field2 label="Ad">
              <Input value={f.name} onChange={(e) => set('name', e.target.value)} required autoFocus />
            </Field2>
          </div>
          <Field2 label="SKU / kod">
            <Input value={f.sku} onChange={(e) => set('sku', e.target.value)} required />
          </Field2>
          <Field2 label="Ölçü vahidi">
            <Select value={f.unitId} onChange={(e) => set('unitId', e.target.value)} required>
              {units.data?.map((u) => (
                <option key={u.id} value={u.id}>
                  {u.name} ({u.code})
                </option>
              ))}
            </Select>
          </Field2>
          <Field2 label="Satış qiyməti (₼, ƏDV daxil)">
            <Input inputMode="decimal" value={f.salePrice} onChange={(e) => set('salePrice', e.target.value)} required />
          </Field2>
          <Field2 label="Alış qiyməti (₼)">
            <Input inputMode="decimal" value={f.purchasePrice} onChange={(e) => set('purchasePrice', e.target.value)} />
          </Field2>
          <Field2 label="Vergi kateqoriyası">
            <Select value={f.taxCategoryId} onChange={(e) => set('taxCategoryId', e.target.value)} required>
              {taxes.data?.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name}
                  {!t.currentRate ? ' (təsdiqlənməyib)' : ''}
                </option>
              ))}
            </Select>
          </Field2>
          <Field2 label="Kateqoriya">
            <Select value={f.categoryId} onChange={(e) => set('categoryId', e.target.value)}>
              <option value="">—</option>
              {cats.data?.map((c) => (
                <option key={c.id} value={c.id}>
                  {'— '.repeat(c.depth)}
                  {c.name}
                </option>
              ))}
            </Select>
          </Field2>
          <Field2 label="Brend">
            <Select value={f.brandId} onChange={(e) => set('brandId', e.target.value)}>
              <option value="">—</option>
              {brands.data?.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.name}
                </option>
              ))}
            </Select>
          </Field2>
          <Field2 label="Topdan qiymət (₼)">
            <Input inputMode="decimal" value={f.wholesalePrice} onChange={(e) => set('wholesalePrice', e.target.value)} />
          </Field2>
          <div className="col-span-2">
            <Field2 label="Barkodlar" hint="Vergül və ya boşluqla ayırın">
              <Input value={f.barcodes} onChange={(e) => set('barcodes', e.target.value)} placeholder="4760000000011, …" className="font-mono" />
            </Field2>
          </div>
          {f.type === 'GOODS' && (
            <>
              <Field2 label="Minimum qalıq">
                <Input inputMode="decimal" value={f.minStock} onChange={(e) => set('minStock', e.target.value)} />
              </Field2>
              <label className="mt-6 flex items-center gap-2 text-sm text-slate-700">
                <input type="checkbox" checked={f.trackStock} onChange={(e) => set('trackStock', e.target.checked)} className="h-4 w-4 rounded border-slate-300" /> Anbar uçotu aparılır
              </label>
            </>
          )}
          {!isNew && (
            <Field2 label="Status">
              <Select value={f.status} onChange={(e) => set('status', e.target.value)}>
                <option value="ACTIVE">Aktiv</option>
                <option value="INACTIVE">Deaktiv</option>
                <option value="ARCHIVED">Arxiv</option>
              </Select>
            </Field2>
          )}
        </fieldset>

        {product.data && product.data.variants.length > 0 && (
          <div className="rounded-lg border border-slate-200">
            <p className="border-b border-slate-100 px-3 py-2 text-xs font-semibold uppercase text-slate-500">Variantlar və qalıq</p>
            {product.data.variants.map((v) => (
              <div key={v.id} className="flex items-center justify-between px-3 py-1.5 text-sm">
                <span>
                  {v.name ?? 'Əsas'} <span className="text-xs text-slate-400">{v.sku}</span>
                </span>
                <span className="text-slate-600">
                  {azn(v.salePrice)} · {qty(v.stock)}
                </span>
              </div>
            ))}
          </div>
        )}
        {product.data && product.data.priceHistory.length > 0 && (
          <details className="rounded-lg border border-slate-200 px-3 py-2 text-sm">
            <summary className="cursor-pointer text-xs font-semibold uppercase text-slate-500">Qiymət tarixçəsi</summary>
            <ul className="mt-2 space-y-1 text-xs text-slate-600">
              {product.data.priceHistory.map((h, i) => (
                <li key={i}>
                  {formatDateTime(h.changedAt)} — {h.field === 'salePrice' ? 'satış' : h.field === 'purchasePrice' ? 'alış' : 'topdan'}: {h.oldValue ? azn(h.oldValue) : '—'} → {azn(h.newValue)}
                </li>
              ))}
            </ul>
          </details>
        )}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose}>
            Bağla
          </Button>
          {!readOnly && (
            <Button type="submit" loading={save.isPending}>
              Yadda saxla
            </Button>
          )}
        </div>
      </form>
    </Dialog>
  );
}

function ImportDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [csv, setCsv] = useState('');
  const [errors, setErrors] = useState<Array<{ path: string; issue: string }>>([]);
  const file = useRef<HTMLInputElement>(null);
  const run = useAction((_: void, request) => request<{ created: number; updated: number }>('/products/import', { method: 'POST', body: { csv } }), {
    success: (r) => `İdxal tamamlandı: ${r.created} yeni, ${r.updated} yenilənib`,
    invalidate: [['products']],
    onSuccess: () => {
      setCsv('');
      onClose();
    },
  });
  useEffect(() => {
    const e = run.error as { details?: Array<{ path: string; issue: string }> } | null;
    setErrors(e?.details ?? []);
  }, [run.error]);
  return (
    <Dialog open={open} title="Məhsulların CSV idxalı" onClose={onClose}>
      <div className="space-y-3 text-sm">
        <Alert tone="blue">
          Sütunlar: <code>sku;name;salePrice;taxCategory</code> (məcburi), <code>purchasePrice;barcode;unit;category;type</code> (istəyə bağlı). Xəta olan sətir olarsa heç nə yazılmır. Mövcud SKU-lar yenilənir.
        </Alert>
        <input
          ref={file}
          type="file"
          accept=".csv,text/csv"
          className="block w-full text-sm file:mr-3 file:rounded-md file:border-0 file:bg-brand-50 file:px-3 file:py-2 file:text-brand-700"
          onChange={async (e) => setCsv((await e.target.files?.[0]?.text()) ?? '')}
        />
        {csv && <p className="text-xs text-slate-500">{csv.split(/\r?\n/).filter(Boolean).length - 1} məlumat sətri oxundu</p>}
        {errors.length > 0 && (
          <ul className="max-h-40 overflow-y-auto rounded-md bg-red-50 p-2 text-xs text-red-700">
            {errors.map((e, i) => (
              <li key={i}>
                {e.path}: {e.issue}
              </li>
            ))}
          </ul>
        )}
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={onClose}>
            Bağla
          </Button>
          <Button disabled={!csv} loading={run.isPending} onClick={() => run.mutate()}>
            İdxal et
          </Button>
        </div>
      </div>
    </Dialog>
  );
}

// =================================================================== catalog settings
export function CatalogSettingsPage() {
  const [tab, setTab] = useState<'categories' | 'brands' | 'units'>('categories');
  const { can } = useAuth();
  const cats = useApi<Category[]>(['categories'], '/categories');
  const brands = useApi<Brand[]>(['brands'], '/brands');
  const units = useApi<Unit[]>(['units'], '/units');
  const [name, setName] = useState('');
  const [parentId, setParentId] = useState('');
  const [unit, setUnit] = useState({ code: '', name: '', decimals: '0', fiscalUnitCode: '' });
  const addCat = useAction((_: void, r) => r('/categories', { method: 'POST', body: { name, parentId: parentId || null } }), { success: 'Kateqoriya əlavə edildi', invalidate: [['categories']], onSuccess: () => setName('') });
  const addBrand = useAction((_: void, r) => r('/brands', { method: 'POST', body: { name } }), { success: 'Brend əlavə edildi', invalidate: [['brands']], onSuccess: () => setName('') });
  const addUnit = useAction(
    (_: void, r) => r('/units', { method: 'POST', body: { code: unit.code, name: unit.name, decimals: Number(unit.decimals), fiscalUnitCode: unit.fiscalUnitCode || null } }),
    { success: 'Ölçü vahidi əlavə edildi', invalidate: [['units']], onSuccess: () => setUnit({ code: '', name: '', decimals: '0', fiscalUnitCode: '' }) },
  );
  const canEdit = can('products.create');
  return (
    <div className="mx-auto max-w-5xl">
      <PageHeader icon={FolderTree} title="Kataloq tənzimləmələri" description="Kateqoriyalar, brendlər və ölçü vahidləri" />
      <Tabs
        value={tab}
        onChange={(t) => {
          setTab(t);
          setName('');
        }}
        tabs={[
          { id: 'categories', label: 'Kateqoriyalar', count: cats.data?.length },
          { id: 'brands', label: 'Brendlər', count: brands.data?.length },
          { id: 'units', label: 'Ölçü vahidləri', count: units.data?.length },
        ]}
      />
      <Panel>
        {tab === 'categories' && (
          <>
            {canEdit && (
              <form className="mb-4 flex flex-wrap gap-2" onSubmit={(e) => (e.preventDefault(), addCat.mutate())}>
                <Input className="max-w-xs" placeholder="Kateqoriya adı" value={name} onChange={(e) => setName(e.target.value)} required />
                <Select className="max-w-xs" value={parentId} onChange={(e) => setParentId(e.target.value)} aria-label="Üst kateqoriya">
                  <option value="">Üst kateqoriya yoxdur</option>
                  {cats.data?.map((c) => (
                    <option key={c.id} value={c.id}>
                      {'— '.repeat(c.depth)}
                      {c.name}
                    </option>
                  ))}
                </Select>
                <Button type="submit" loading={addCat.isPending}>
                  <Plus className="h-4 w-4" /> Əlavə et
                </Button>
              </form>
            )}
            <DataTable
              rows={cats.data}
              loading={cats.isLoading}
              rowKey={(c) => c.id}
              empty="Kateqoriya yoxdur"
              columns={[
                { header: 'Ad', cell: (c) => <span style={{ paddingLeft: c.depth * 18 }}>{c.depth ? '└ ' : ''}{c.name}</span> },
                { header: 'Məhsul sayı', align: 'right', cell: (c) => c.productCount },
                { header: 'Status', cell: (c) => <StatusBadge status={c.status} /> },
              ]}
            />
          </>
        )}
        {tab === 'brands' && (
          <>
            {canEdit && (
              <form className="mb-4 flex gap-2" onSubmit={(e) => (e.preventDefault(), addBrand.mutate())}>
                <Input className="max-w-xs" placeholder="Brend adı" value={name} onChange={(e) => setName(e.target.value)} required />
                <Button type="submit" loading={addBrand.isPending}>
                  <Plus className="h-4 w-4" /> Əlavə et
                </Button>
              </form>
            )}
            <DataTable rows={brands.data} loading={brands.isLoading} rowKey={(b) => b.id} empty="Brend yoxdur" columns={[{ header: 'Ad', cell: (b) => b.name }]} />
          </>
        )}
        {tab === 'units' && (
          <>
            {canEdit && (
              <form className="mb-4 grid grid-cols-2 gap-2 sm:grid-cols-5" onSubmit={(e) => (e.preventDefault(), addUnit.mutate())}>
                <Input placeholder="Kod (məs. box)" value={unit.code} onChange={(e) => setUnit({ ...unit, code: e.target.value })} required />
                <Input placeholder="Ad" value={unit.name} onChange={(e) => setUnit({ ...unit, name: e.target.value })} required />
                <Select value={unit.decimals} onChange={(e) => setUnit({ ...unit, decimals: e.target.value })} aria-label="Onluq">
                  <option value="0">Tam ədəd</option>
                  <option value="3">Kəsr (0,001)</option>
                </Select>
                <Select value={unit.fiscalUnitCode} onChange={(e) => setUnit({ ...unit, fiscalUnitCode: e.target.value })} aria-label="SmartOne kodu">
                  <option value="">SmartOne kodu yoxdur</option>
                  {['0 ədəd', '1 kq', '2 litr', '3 m', '4 m²', '5 m³'].map((x) => (
                    <option key={x} value={x[0]}>
                      {x}
                    </option>
                  ))}
                </Select>
                <Button type="submit" loading={addUnit.isPending}>
                  <Plus className="h-4 w-4" /> Əlavə et
                </Button>
              </form>
            )}
            <DataTable
              rows={units.data}
              loading={units.isLoading}
              rowKey={(u) => u.id}
              columns={[
                { header: 'Kod', cell: (u) => <span className="font-mono text-xs">{u.code}</span> },
                { header: 'Ad', cell: (u) => u.name },
                { header: 'Miqdar', cell: (u) => (u.decimals ? 'kəsr' : 'tam') },
                { header: 'SmartOne', cell: (u) => u.fiscalUnitCode ?? <span className="text-amber-600">yoxdur</span> },
                { header: '', cell: (u) => (u.system ? <Badge>sistem</Badge> : null) },
              ]}
            />
          </>
        )}
      </Panel>
    </div>
  );
}

// =================================================================== tax
export function TaxPage() {
  const { can } = useAuth();
  const taxes = useApi<TaxCat[]>(['tax'], '/tax/categories');
  const [cat, setCat] = useState({ code: '', name: '' });
  const [rateFor, setRateFor] = useState<TaxCat | null>(null);
  const addCat = useAction((_: void, r) => r('/tax/categories', { method: 'POST', body: cat }), { success: 'Vergi kateqoriyası yaradıldı', invalidate: [['tax']], onSuccess: () => setCat({ code: '', name: '' }) });
  const approve = useAction((id: string, r) => r(`/tax/rates/${id}/approve`, { method: 'POST' }), { success: 'Dərəcə təsdiqləndi və qüvvəyə mindi', invalidate: [['tax']] });
  const remove = useAction((id: string, r) => r(`/tax/rates/${id}`, { method: 'DELETE' }), { success: 'Təklif silindi', invalidate: [['tax']] });
  const pending = taxes.data?.flatMap((t) => t.rates.filter((r) => !r.approved)).length ?? 0;
  return (
    <div className="mx-auto max-w-6xl space-y-4">
      <PageHeader icon={BadgePercent} title="Vergilər" description="Versiyalı vergi dərəcələri və SmartOne vergi kodları" />
      <Alert tone="amber">
        Vergi dərəcəsi yalnız <b>tax.approve</b> icazəsi olan şəxs (mühasib) tərəfindən təsdiqləndikdən sonra satışda istifadə olunur. Dəyişiklik yeni versiya kimi yaradılır; köhnə əməliyyatlar öz vergi snapshot-unu saxlayır.
        {pending > 0 && <b> Təsdiq gözləyən: {pending}.</b>}
      </Alert>
      {can('tax.manage') && (
        <Panel title="Yeni vergi kateqoriyası">
          <form className="flex flex-wrap gap-2" onSubmit={(e) => (e.preventDefault(), addCat.mutate())}>
            <Input className="max-w-[10rem]" placeholder="Kod (VAT18)" value={cat.code} onChange={(e) => setCat({ ...cat, code: e.target.value })} required />
            <Input className="max-w-xs" placeholder="Ad" value={cat.name} onChange={(e) => setCat({ ...cat, name: e.target.value })} required />
            <Button type="submit" loading={addCat.isPending}>
              <Plus className="h-4 w-4" /> Yarat
            </Button>
          </form>
        </Panel>
      )}
      <div className="grid gap-4 lg:grid-cols-2">
        {taxes.data?.map((t) => (
          <Panel
            key={t.id}
            title={
              <span className="flex items-center gap-2">
                {t.name} <span className="font-mono text-xs text-slate-400">{t.code}</span>
              </span>
            }
            actions={
              can('tax.manage') && (
                <Button variant="secondary" className="h-8" onClick={() => setRateFor(t)}>
                  <Plus className="h-4 w-4" /> Yeni dərəcə
                </Button>
              )
            }
          >
            {t.currentRate ? (
              <div className="mb-3 flex items-center gap-3 rounded-lg bg-emerald-50 px-3 py-2 text-sm">
                <ShieldCheck className="h-5 w-5 text-emerald-600" />
                <span>
                  Qüvvədədir: <b>{Number(t.currentRate.rate)}%</b> {TAX_KIND[t.currentRate.kind]}
                  {t.currentRate.fiscalTaxCode && <> · SmartOne kodu <b>{t.currentRate.fiscalTaxCode}</b></>}
                </span>
              </div>
            ) : (
              <p className="mb-3 rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-800">Təsdiqlənmiş dərəcə yoxdur — bu kateqoriyalı məhsullar satıla bilməz.</p>
            )}
            <ul className="divide-y divide-slate-100 text-sm">
              {t.rates.map((r) => (
                <li key={r.id} className="flex items-center justify-between gap-2 py-2">
                  <span>
                    <b>{Number(r.rate)}%</b> {r.name} <span className="text-xs text-slate-500">· {r.validFrom}{r.validTo ? ` – ${r.validTo}` : ' →'}</span>
                  </span>
                  {r.approved ? (
                    <StatusBadge status="APPROVED" />
                  ) : (
                    <span className="flex gap-1">
                      {can('tax.approve') && (
                        <ConfirmButton
                          label="Təsdiqlə"
                          variant="primary"
                          title="Vergi dərəcəsini təsdiqlə"
                          message={`${Number(r.rate)}% (${TAX_KIND[r.kind]}) ${r.validFrom} tarixindən qüvvəyə minəcək. Bu dərəcə satış və alış hesablamalarında istifadə olunacaq.`}
                          onConfirm={() => approve.mutate(r.id)}
                        />
                      )}
                      {can('tax.manage') && (
                        <Button variant="ghost" className="h-9 px-2" onClick={() => remove.mutate(r.id)} aria-label="Sil">
                          <Trash2 className="h-4 w-4 text-red-500" />
                        </Button>
                      )}
                    </span>
                  )}
                </li>
              ))}
            </ul>
          </Panel>
        ))}
      </div>
      {rateFor && <RateDialog cat={rateFor} onClose={() => setRateFor(null)} />}
    </div>
  );
}

function RateDialog({ cat, onClose }: { cat: TaxCat; onClose: () => void }) {
  const [f, setF] = useState({ kind: 'VAT', name: cat.name, rate: '18', fiscalTaxCode: '4', validFrom: todayIso() });
  const save = useAction((_: void, r) => r(`/tax/categories/${cat.id}/rates`, { method: 'POST', body: { ...f, fiscalTaxCode: f.fiscalTaxCode || null } }), {
    success: 'Dərəcə təklif edildi — təsdiq gözləyir',
    invalidate: [['tax']],
    onSuccess: onClose,
  });
  return (
    <Dialog open title={`${cat.name}: yeni dərəcə`} onClose={onClose}>
      <form className="grid grid-cols-2 gap-3" onSubmit={(e) => (e.preventDefault(), save.mutate())}>
        <Field2 label="Növ">
          <Select value={f.kind} onChange={(e) => setF({ ...f, kind: e.target.value })}>
            {Object.entries(TAX_KIND).map(([k, v]) => (
              <option key={k} value={k}>
                {v}
              </option>
            ))}
          </Select>
        </Field2>
        <Field2 label="Dərəcə (%)">
          <Input inputMode="decimal" value={f.rate} onChange={(e) => setF({ ...f, rate: e.target.value })} required />
        </Field2>
        <div className="col-span-2">
          <Field2 label="Ad">
            <Input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} required />
          </Field2>
        </div>
        <Field2 label="SmartOne vergi kodu" hint="Fiskal çekdə istifadə olunur">
          <Select value={f.fiscalTaxCode} onChange={(e) => setF({ ...f, fiscalTaxCode: e.target.value })}>
            <option value="">—</option>
            {FISCAL_CODES.map(([k, v]) => (
              <option key={k} value={k}>
                {v}
              </option>
            ))}
          </Select>
        </Field2>
        <Field2 label="Qüvvəyə minmə tarixi">
          <Input type="date" value={f.validFrom} onChange={(e) => setF({ ...f, validFrom: e.target.value })} required />
        </Field2>
        <div className="col-span-2 flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose}>
            İmtina
          </Button>
          <Button type="submit" loading={save.isPending}>
            Təklif et
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
