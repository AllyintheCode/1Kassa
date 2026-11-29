'use client';

import { useMutation, useQuery, useQueryClient, type QueryKey } from '@tanstack/react-query';
import { AlertTriangle, CheckCircle2, ChevronLeft, ChevronRight, Loader2, Search, X, XCircle, type LucideIcon } from 'lucide-react';
import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode, type SelectHTMLAttributes, type TextareaHTMLAttributes } from 'react';
import { formatAzn } from '@birkassa/money';
import { ApiError } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { cn } from '@/lib/format';
import { Button, Dialog, EmptyState, Input, Spinner } from './ui';

// ------------------------------------------------------------------ formatting
export const azn = (v: string | number | null | undefined) => (v == null || v === '' ? '—' : formatAzn(String(v)));
export const qty = (v: string | null | undefined, unit?: string) => {
  if (v == null) return '—';
  const n = Number(v);
  const s = Number.isInteger(n) ? String(n) : n.toLocaleString('az-AZ', { maximumFractionDigits: 3 });
  return unit ? `${s} ${unit}` : s;
};
export const todayIso = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Baku' }).format(new Date());
export const errorMessage = (e: unknown) =>
  e instanceof ApiError
    ? e.details?.length
      ? `${e.message}: ${e.details.slice(0, 3).map((d) => d.issue).join('; ')}`
      : e.message
    : 'Gözlənilməz xəta baş verdi';

// ------------------------------------------------------------------ toasts (tiny external store, no provider needed)
type Toast = { id: number; tone: 'success' | 'error' | 'info'; text: string };
let toasts: Toast[] = [];
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());
export function toast(text: string, tone: Toast['tone'] = 'success') {
  const id = Date.now() + Math.random();
  toasts = [...toasts, { id, tone, text }];
  emit();
  setTimeout(() => {
    toasts = toasts.filter((t) => t.id !== id);
    emit();
  }, tone === 'error' ? 6000 : 3500);
}
export function Toaster() {
  const list = useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    () => toasts,
    () => toasts,
  );
  return (
    <div className="pointer-events-none fixed bottom-4 right-4 z-[60] flex w-[22rem] max-w-[calc(100vw-2rem)] flex-col gap-2" aria-live="polite">
      {list.map((t) => (
        <div
          key={t.id}
          className={cn(
            'pointer-events-auto flex items-start gap-2 rounded-lg border bg-white px-4 py-3 text-sm shadow-lg',
            t.tone === 'success' && 'border-emerald-200',
            t.tone === 'error' && 'border-red-200',
            t.tone === 'info' && 'border-brand-100',
          )}
        >
          {t.tone === 'success' ? (
            <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600" />
          ) : t.tone === 'error' ? (
            <XCircle className="mt-0.5 h-4 w-4 shrink-0 text-red-600" />
          ) : (
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-brand-600" />
          )}
          <span className="text-slate-700">{t.text}</span>
        </div>
      ))}
    </div>
  );
}

// ------------------------------------------------------------------ data hooks
export function useApi<T>(key: QueryKey, path: string | null, query?: Record<string, string | number | undefined>) {
  const { request, companyId } = useAuth();
  return useQuery({
    queryKey: [companyId, ...key],
    enabled: !!path,
    queryFn: async () => (await request<T>(path!, { query })).data,
    placeholderData: (prev) => prev,
  });
}

export function useApiPaged<T>(key: QueryKey, path: string, query: Record<string, string | number | undefined>) {
  const { request, companyId } = useAuth();
  return useQuery({
    queryKey: [companyId, ...key, query],
    queryFn: async () => {
      const r = await request<T[]>(path, { query });
      return { rows: r.data, total: r.meta.total ?? r.data.length };
    },
    placeholderData: (prev) => prev,
  });
}

/** Mutation with toast feedback and cache invalidation by key prefix. */
export function useAction<TVars, TRes = unknown>(
  fn: (vars: TVars, request: ReturnType<typeof useAuth>['request']) => Promise<{ data: TRes }>,
  opts: { success?: string | ((r: TRes) => string); invalidate?: QueryKey[]; onSuccess?: (r: TRes) => void } = {},
) {
  const { request, companyId } = useAuth();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (v: TVars) => (await fn(v, request)).data,
    onSuccess: async (r) => {
      for (const k of opts.invalidate ?? []) await qc.invalidateQueries({ queryKey: [companyId, ...k] });
      await qc.invalidateQueries({ queryKey: [companyId, 'dashboard'] });
      if (opts.success) toast(typeof opts.success === 'function' ? opts.success(r) : opts.success);
      opts.onSuccess?.(r);
    },
    onError: (e) => toast(errorMessage(e), 'error'),
  });
}

// ------------------------------------------------------------------ layout pieces
export function PageHeader({ icon: Icon, title, description, actions }: { icon: LucideIcon; title: string; description?: string; actions?: ReactNode }) {
  return (
    <div className="mb-6 flex flex-wrap items-start justify-between gap-4">
      <div className="flex items-start gap-3">
        <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br from-brand-500 to-brand-700 text-white shadow-sm shadow-brand-500/30">
          <Icon className="h-5 w-5" aria-hidden />
        </div>
        <div>
          <h1 className="text-xl font-semibold tracking-tight text-slate-900 sm:text-2xl">{title}</h1>
          {description && <p className="mt-0.5 text-sm text-slate-500">{description}</p>}
        </div>
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </div>
  );
}

const TONES = {
  brand: 'from-brand-500/10 to-brand-500/0 text-brand-700 ring-brand-500/20',
  green: 'from-emerald-500/10 to-emerald-500/0 text-emerald-700 ring-emerald-500/20',
  amber: 'from-amber-500/10 to-amber-500/0 text-amber-700 ring-amber-500/20',
  red: 'from-red-500/10 to-red-500/0 text-red-700 ring-red-500/20',
  violet: 'from-violet-500/10 to-violet-500/0 text-violet-700 ring-violet-500/20',
  slate: 'from-slate-500/10 to-slate-500/0 text-slate-700 ring-slate-500/20',
};
export function StatCard({ icon: Icon, label, value, hint, tone = 'brand' }: { icon: LucideIcon; label: string; value: ReactNode; hint?: ReactNode; tone?: keyof typeof TONES }) {
  return (
    <div className="relative overflow-hidden rounded-xl border border-slate-200/80 bg-white p-4 shadow-sm">
      <div className={cn('absolute inset-0 bg-gradient-to-br opacity-70', TONES[tone])} aria-hidden />
      <div className="relative flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="text-xs font-medium uppercase tracking-wide text-slate-500">{label}</p>
          <p className="mt-1 truncate text-2xl font-semibold tabular-nums text-slate-900">{value}</p>
          {hint && <p className="mt-1 text-xs text-slate-500">{hint}</p>}
        </div>
        <div className={cn('rounded-lg bg-white/80 p-2 ring-1', TONES[tone])}>
          <Icon className="h-5 w-5" aria-hidden />
        </div>
      </div>
    </div>
  );
}

export function Panel({ title, actions, children, className, padded = true }: { title?: ReactNode; actions?: ReactNode; children: ReactNode; className?: string; padded?: boolean }) {
  return (
    <section className={cn('rounded-xl border border-slate-200/80 bg-white shadow-sm', className)}>
      {(title || actions) && (
        <header className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 px-5 py-3.5">
          <h2 className="text-sm font-semibold text-slate-800">{title}</h2>
          {actions}
        </header>
      )}
      <div className={padded ? 'p-5' : ''}>{children}</div>
    </section>
  );
}

export function Tabs<T extends string>({ tabs, value, onChange }: { tabs: Array<{ id: T; label: string; count?: number }>; value: T; onChange: (v: T) => void }) {
  return (
    <div className="mb-4 flex gap-1 overflow-x-auto rounded-lg bg-slate-100 p-1" role="tablist">
      {tabs.map((t) => (
        <button
          key={t.id}
          role="tab"
          aria-selected={value === t.id}
          onClick={() => onChange(t.id)}
          className={cn('whitespace-nowrap rounded-md px-3 py-1.5 text-sm font-medium transition', value === t.id ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600 hover:text-slate-900')}
        >
          {t.label}
          {t.count != null && <span className="ml-1.5 rounded bg-slate-200 px-1.5 text-xs text-slate-600">{t.count}</span>}
        </button>
      ))}
    </div>
  );
}

export function Select({ className, children, ...props }: SelectHTMLAttributes<HTMLSelectElement>) {
  return (
    <select className={cn('h-9 w-full rounded-md border border-slate-300 bg-white px-3 text-sm focus:border-brand-500 disabled:bg-slate-50', className)} {...props}>
      {children}
    </select>
  );
}

export function Textarea({ className, ...props }: TextareaHTMLAttributes<HTMLTextAreaElement>) {
  return <textarea className={cn('min-h-[72px] w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm focus:border-brand-500', className)} {...props} />;
}

export function SearchBox({ value, onChange, placeholder = 'Axtarış…', className }: { value: string; onChange: (v: string) => void; placeholder?: string; className?: string }) {
  return (
    <div className={cn('relative w-full max-w-xs', className)}>
      <Search className="pointer-events-none absolute left-2.5 top-2.5 h-4 w-4 text-slate-400" aria-hidden />
      <Input className="pl-8" placeholder={placeholder} value={value} onChange={(e) => onChange(e.target.value)} aria-label={placeholder} />
    </div>
  );
}

/** Debounced value for search inputs. */
export function useDebounced<T>(value: T, ms = 300): T {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setV(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return v;
}

// ------------------------------------------------------------------ table
export interface Column<T> {
  header: ReactNode;
  cell: (row: T) => ReactNode;
  className?: string;
  align?: 'right' | 'center';
}
export function DataTable<T>({
  columns,
  rows,
  loading,
  empty = 'Məlumat yoxdur',
  emptyHint,
  onRowClick,
  rowKey,
}: {
  columns: Column<T>[];
  rows: T[] | undefined;
  loading?: boolean;
  empty?: string;
  emptyHint?: ReactNode;
  onRowClick?: (row: T) => void;
  rowKey: (row: T) => string;
}) {
  if (loading && !rows) return <Spinner />;
  if (!rows?.length) return <EmptyState title={empty}>{emptyHint}</EmptyState>;
  return (
    <div className="-mx-5 overflow-x-auto">
      <table className="w-full text-left text-sm">
        <thead>
          <tr className="border-y border-slate-100 bg-slate-50/80 text-xs uppercase tracking-wide text-slate-500">
            {columns.map((c, i) => (
              <th key={i} className={cn('whitespace-nowrap px-5 py-2.5 font-medium', c.align === 'right' && 'text-right', c.align === 'center' && 'text-center', c.className)}>
                {c.header}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y divide-slate-100">
          {rows.map((r) => (
            <tr key={rowKey(r)} onClick={onRowClick ? () => onRowClick(r) : undefined} className={cn('transition-colors hover:bg-brand-50/40', onRowClick && 'cursor-pointer')}>
              {columns.map((c, i) => (
                <td key={i} className={cn('px-5 py-2.5 align-middle', c.align === 'right' && 'text-right tabular-nums', c.align === 'center' && 'text-center', c.className)}>
                  {c.cell(r)}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
      {loading && (
        <div className="flex justify-center py-2 text-slate-400">
          <Loader2 className="h-4 w-4 animate-spin" />
        </div>
      )}
    </div>
  );
}

export function Pagination({ page, pageSize, total, onPage }: { page: number; pageSize: number; total: number; onPage: (p: number) => void }) {
  const pages = Math.max(1, Math.ceil(total / pageSize));
  if (total <= pageSize) return total ? <p className="mt-3 text-xs text-slate-500">Cəmi {total}</p> : null;
  return (
    <div className="mt-4 flex items-center justify-between text-sm text-slate-600">
      <span>
        Cəmi {total} · {page}/{pages}
      </span>
      <div className="flex gap-1">
        <Button variant="secondary" className="h-8 px-2" disabled={page <= 1} onClick={() => onPage(page - 1)} aria-label="Əvvəlki səhifə">
          <ChevronLeft className="h-4 w-4" />
        </Button>
        <Button variant="secondary" className="h-8 px-2" disabled={page >= pages} onClick={() => onPage(page + 1)} aria-label="Növbəti səhifə">
          <ChevronRight className="h-4 w-4" />
        </Button>
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ status badges
const STATUS: Record<string, [string, string]> = {
  ACTIVE: ['Aktiv', 'bg-emerald-50 text-emerald-700 ring-emerald-600/20'],
  INACTIVE: ['Deaktiv', 'bg-amber-50 text-amber-800 ring-amber-600/20'],
  ARCHIVED: ['Arxiv', 'bg-slate-100 text-slate-600 ring-slate-500/20'],
  DRAFT: ['Qaralama', 'bg-slate-100 text-slate-700 ring-slate-500/20'],
  APPROVED: ['Təsdiqlənib', 'bg-brand-50 text-brand-700 ring-brand-600/20'],
  POSTED: ['Keçirilib', 'bg-emerald-50 text-emerald-700 ring-emerald-600/20'],
  CANCELLED: ['Ləğv edilib', 'bg-red-50 text-red-700 ring-red-600/20'],
  REVERSED: ['Storno', 'bg-violet-50 text-violet-700 ring-violet-600/20'],
  PARTIALLY_RECEIVED: ['Qismən qəbul', 'bg-amber-50 text-amber-800 ring-amber-600/20'],
  RECEIVED: ['Qəbul edilib', 'bg-emerald-50 text-emerald-700 ring-emerald-600/20'],
  CLOSED: ['Bağlanıb', 'bg-slate-100 text-slate-700 ring-slate-500/20'],
  COMPLETED: ['Tamamlanıb', 'bg-emerald-50 text-emerald-700 ring-emerald-600/20'],
  OPEN: ['Açıq', 'bg-emerald-50 text-emerald-700 ring-emerald-600/20'],
  PENDING: ['Fiskal deyil', 'bg-amber-50 text-amber-800 ring-amber-600/20'],
  FISCALIZED: ['Fiskal', 'bg-emerald-50 text-emerald-700 ring-emerald-600/20'],
  PAID: ['Ödənilib', 'bg-emerald-50 text-emerald-700 ring-emerald-600/20'],
  REFUNDED: ['Qaytarılıb', 'bg-violet-50 text-violet-700 ring-violet-600/20'],
};
export function StatusBadge({ status }: { status: string }) {
  const [label, cls] = STATUS[status] ?? [status, 'bg-slate-100 text-slate-700 ring-slate-500/20'];
  return <span className={cn('inline-flex items-center whitespace-nowrap rounded-full px-2 py-0.5 text-xs font-medium ring-1 ring-inset', cls)}>{label}</span>;
}

export const DOC_TYPE: Record<string, string> = {
  GOODS_RECEIPT: 'Mədaxil',
  GOODS_ISSUE: 'Məxaric',
  TRANSFER: 'Köçürmə',
  ADJUSTMENT: 'Düzəliş',
  WRITE_OFF: 'Silinmə',
  CUSTOMER_RETURN: 'Müştəri qaytarması',
  SUPPLIER_RETURN: 'Təchizatçıya qaytarma',
  STOCKTAKE: 'İnventarizasiya',
  SALE: 'Satış',
};
export const MOVE_TYPE: Record<string, string> = {
  RECEIPT: 'Mədaxil',
  ISSUE: 'Məxaric',
  TRANSFER_OUT: 'Köçürmə (çıxış)',
  TRANSFER_IN: 'Köçürmə (giriş)',
  ADJUSTMENT_IN: 'Artıq',
  ADJUSTMENT_OUT: 'Əskik',
  WRITE_OFF: 'Silinmə',
  SALE: 'Satış',
  SALE_RETURN: 'Satış qaytarması',
  PURCHASE_RETURN: 'Alış qaytarması',
  REVERSAL: 'Storno',
};
export const PAY_METHOD: Record<string, string> = { CASH: 'Nağd', CARD: 'Kart', BANK_TRANSFER: 'Köçürmə', CREDIT: 'Nisyə', PREPAYMENT: 'Avans', BONUS: 'Bonus' };

// ------------------------------------------------------------------ confirm
export function ConfirmButton({
  label,
  title,
  message,
  onConfirm,
  variant = 'secondary',
  loading,
  disabled,
  icon,
}: {
  label: ReactNode;
  title: string;
  message: ReactNode;
  onConfirm: () => void;
  variant?: 'primary' | 'secondary' | 'danger' | 'ghost';
  loading?: boolean;
  disabled?: boolean;
  icon?: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button variant={variant} onClick={() => setOpen(true)} loading={loading} disabled={disabled}>
        {icon}
        {label}
      </Button>
      <Dialog open={open} title={title} onClose={() => setOpen(false)}>
        <div className="space-y-4 text-sm text-slate-600">
          <div>{message}</div>
          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={() => setOpen(false)}>
              İmtina
            </Button>
            <Button
              variant={variant === 'danger' ? 'danger' : 'primary'}
              onClick={() => {
                setOpen(false);
                onConfirm();
              }}
            >
              Təsdiqlə
            </Button>
          </div>
        </div>
      </Dialog>
    </>
  );
}

// ------------------------------------------------------------------ item picker
export interface ItemRow {
  variantId: string;
  productId: string;
  name: string;
  sku: string;
  barcode: string | null;
  salePrice: string;
  purchasePrice: string | null;
  unitCode: string;
  unitName: string;
  unitDecimals: number;
  trackStock: boolean;
  stock: string | null;
}

/** Search by name / SKU / barcode; Enter with an exact barcode picks immediately. */
export function ItemPicker({
  onPick,
  warehouseId,
  stockOnly,
  placeholder = 'Məhsul axtar: ad, SKU və ya barkod',
  autoFocus,
}: {
  onPick: (r: ItemRow) => void;
  warehouseId?: string;
  stockOnly?: boolean;
  placeholder?: string;
  autoFocus?: boolean;
}) {
  const { request } = useAuth();
  const [q, setQ] = useState('');
  const [open, setOpen] = useState(false);
  const term = useDebounced(q, 200);
  const box = useRef<HTMLDivElement>(null);
  const results = useApi<ItemRow[]>(['item-search', term, warehouseId, stockOnly], term.length >= 1 ? '/products/search' : null, {
    q: term,
    warehouseId,
    stockOnly: stockOnly ? 'true' : undefined,
    limit: 12,
  });
  useEffect(() => {
    const close = (e: MouseEvent) => {
      if (!box.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', close);
    return () => document.removeEventListener('mousedown', close);
  }, []);
  const pick = (r: ItemRow) => {
    onPick(r);
    setQ('');
    setOpen(false);
  };
  return (
    <div ref={box} className="relative">
      <Search className="pointer-events-none absolute left-2.5 top-2.5 h-4 w-4 text-slate-400" aria-hidden />
      <Input
        className="pl-8"
        value={q}
        autoFocus={autoFocus}
        placeholder={placeholder}
        onChange={(e) => {
          setQ(e.target.value);
          setOpen(true);
        }}
        onKeyDown={async (e) => {
          if (e.key !== 'Enter' || !q.trim()) return;
          e.preventDefault();
          try {
            pick((await request<ItemRow>('/products/lookup', { query: { code: q.trim(), warehouseId } })).data);
          } catch {
            if (results.data?.[0]) pick(results.data[0]);
            else toast(`"${q}" tapılmadı`, 'error');
          }
        }}
      />
      {open && term && (
        <div className="absolute z-30 mt-1 max-h-72 w-full overflow-y-auto rounded-lg border border-slate-200 bg-white shadow-xl">
          {results.isFetching && !results.data?.length ? (
            <div className="p-3 text-sm text-slate-500">Axtarılır…</div>
          ) : !results.data?.length ? (
            <div className="p-3 text-sm text-slate-500">Nəticə yoxdur</div>
          ) : (
            results.data.map((r) => (
              <button key={r.variantId} type="button" onClick={() => pick(r)} className="flex w-full items-center justify-between gap-3 px-3 py-2 text-left text-sm hover:bg-brand-50">
                <span className="min-w-0">
                  <span className="block truncate font-medium text-slate-800">{r.name}</span>
                  <span className="text-xs text-slate-500">
                    {r.sku}
                    {r.barcode ? ` · ${r.barcode}` : ''}
                  </span>
                </span>
                <span className="shrink-0 text-right text-xs">
                  <span className="block font-medium text-slate-800">{azn(r.salePrice)}</span>
                  {r.trackStock && r.stock != null && (
                    <span className={cn(Number(r.stock) > 0 ? 'text-emerald-600' : 'text-red-600')}>qalıq {qty(r.stock, r.unitCode)}</span>
                  )}
                </span>
              </button>
            ))
          )}
        </div>
      )}
    </div>
  );
}

export function RemoveButton({ onClick, label = 'Sil' }: { onClick: () => void; label?: string }) {
  return (
    <button type="button" onClick={onClick} className="rounded p-1 text-slate-400 hover:bg-red-50 hover:text-red-600" aria-label={label}>
      <X className="h-4 w-4" />
    </button>
  );
}

export function Field2({ label, children, hint }: { label: string; children: ReactNode; hint?: string }) {
  return (
    <label className="block space-y-1">
      <span className="block text-sm font-medium text-slate-700">{label}</span>
      {children}
      {hint && <span className="block text-xs text-slate-500">{hint}</span>}
    </label>
  );
}

/** Downloads text as a UTF-8 file (BOM for Excel). */
export function downloadText(filename: string, content: string, type = 'text/csv') {
  const blob = new Blob(['﻿', content], { type: `${type};charset=utf-8` });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}
