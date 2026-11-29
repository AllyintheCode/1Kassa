'use client';

import { zodResolver } from '@hookform/resolvers/zod';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Pencil, Plus, Search } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useForm } from 'react-hook-form';
import { z } from 'zod';
import { createBranchSchema, type BranchDto, type RecordStatus } from '@birkassa/contracts';
import { Alert, Badge, Button, Card, Dialog, EmptyState, Field, Input, Spinner } from '@/components/ui';
import { ApiError } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { formatDateTime } from '@/lib/format';

const STATUS_LABEL: Record<RecordStatus, { label: string; tone: 'green' | 'slate' | 'amber' }> = {
  ACTIVE: { label: 'Aktiv', tone: 'green' },
  INACTIVE: { label: 'Deaktiv', tone: 'amber' },
  ARCHIVED: { label: 'Arxiv', tone: 'slate' },
};

const formSchema = z.object({
  code: createBranchSchema.shape.code,
  name: createBranchSchema.shape.name,
  address: z.string().trim().max(500),
  phone: z.string().trim().max(50),
  email: z.union([z.literal(''), z.string().trim().email('E-poçt düzgün deyil')]),
  status: z.enum(['ACTIVE', 'INACTIVE', 'ARCHIVED']),
});
type FormValues = z.infer<typeof formSchema>;

const PAGE_SIZE = 20;

export default function BranchesPage() {
  const { request, companyId, can } = useAuth();
  const [q, setQ] = useState('');
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const [editing, setEditing] = useState<BranchDto | 'new' | null>(null);

  useEffect(() => {
    const t = setTimeout(() => {
      setSearch(q);
      setPage(1);
    }, 300);
    return () => clearTimeout(t);
  }, [q]);

  const list = useQuery({
    queryKey: ['branches', companyId, search, page],
    placeholderData: keepPreviousData,
    queryFn: () => request<BranchDto[]>('/branches', { query: { q: search, page, pageSize: PAGE_SIZE } }),
  });

  const total = list.data?.meta.total ?? 0;
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const canManage = can('branches.manage');

  return (
    <div className="mx-auto max-w-6xl space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold">Filiallar</h1>
          <p className="text-sm text-slate-500">Şirkətin satış nöqtələri və filialları</p>
        </div>
        {canManage && (
          <Button onClick={() => setEditing('new')}>
            <Plus className="h-4 w-4" aria-hidden /> Yeni filial
          </Button>
        )}
      </div>

      <Card>
        <div className="mb-4 flex items-center gap-2">
          <div className="relative w-full max-w-xs">
            <Search className="pointer-events-none absolute left-2.5 top-2.5 h-4 w-4 text-slate-400" aria-hidden />
            <Input className="pl-8" placeholder="Ad və ya kod üzrə axtarış" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Axtarış" />
          </div>
        </div>

        {list.isLoading ? (
          <Spinner />
        ) : list.isError ? (
          <Alert>{list.error instanceof ApiError ? list.error.message : 'Siyahını yükləmək mümkün olmadı'}</Alert>
        ) : list.data && list.data.data.length === 0 ? (
          <EmptyState title={search ? 'Axtarışa uyğun filial tapılmadı' : 'Hələ filial yoxdur'}>
            {canManage && !search ? '"Yeni filial" düyməsi ilə ilk filialı əlavə edin.' : undefined}
          </EmptyState>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="border-b border-slate-200 text-xs uppercase text-slate-500">
                <tr>
                  <th className="py-2 pr-4 font-medium">Kod</th>
                  <th className="py-2 pr-4 font-medium">Ad</th>
                  <th className="py-2 pr-4 font-medium">Ünvan</th>
                  <th className="py-2 pr-4 font-medium">Telefon</th>
                  <th className="py-2 pr-4 font-medium">Status</th>
                  <th className="py-2 pr-4 font-medium">Yenilənib</th>
                  {canManage && <th className="py-2" />}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {list.data?.data.map((b) => (
                  <tr key={b.id} className="hover:bg-slate-50">
                    <td className="py-2 pr-4 font-mono text-xs">{b.code}</td>
                    <td className="py-2 pr-4 font-medium">{b.name}</td>
                    <td className="py-2 pr-4 text-slate-600">{b.address ?? '—'}</td>
                    <td className="py-2 pr-4 text-slate-600">{b.phone ?? '—'}</td>
                    <td className="py-2 pr-4">
                      <Badge tone={STATUS_LABEL[b.status].tone}>{STATUS_LABEL[b.status].label}</Badge>
                    </td>
                    <td className="py-2 pr-4 text-slate-500">{formatDateTime(b.updatedAt)}</td>
                    {canManage && (
                      <td className="py-2 text-right">
                        <Button variant="ghost" className="h-8 px-2" onClick={() => setEditing(b)} aria-label={`${b.name} filialını redaktə et`}>
                          <Pencil className="h-4 w-4" aria-hidden />
                        </Button>
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {total > PAGE_SIZE && (
          <div className="mt-4 flex items-center justify-between text-sm text-slate-600">
            <span>
              Cəmi {total} · Səhifə {page}/{pages}
            </span>
            <div className="flex gap-2">
              <Button variant="secondary" disabled={page <= 1} onClick={() => setPage((p) => p - 1)}>
                Əvvəlki
              </Button>
              <Button variant="secondary" disabled={page >= pages} onClick={() => setPage((p) => p + 1)}>
                Növbəti
              </Button>
            </div>
          </div>
        )}
      </Card>

      <BranchDialog branch={editing} onClose={() => setEditing(null)} />
    </div>
  );
}

function BranchDialog({ branch, onClose }: { branch: BranchDto | 'new' | null; onClose: () => void }) {
  const { request, companyId } = useAuth();
  const qc = useQueryClient();
  const isNew = branch === 'new';
  const form = useForm<FormValues>({ resolver: zodResolver(formSchema) });

  useEffect(() => {
    if (!branch) return;
    form.reset(
      branch === 'new'
        ? { code: '', name: '', address: '', phone: '', email: '', status: 'ACTIVE' }
        : { code: branch.code, name: branch.name, address: branch.address ?? '', phone: branch.phone ?? '', email: branch.email ?? '', status: branch.status },
    );
  }, [branch, form]);

  const save = useMutation({
    mutationFn: async (v: FormValues) => {
      const body = {
        code: v.code,
        name: v.name,
        address: v.address || null,
        phone: v.phone || null,
        email: v.email || null,
        ...(isNew ? {} : { status: v.status }),
      };
      return isNew
        ? request<BranchDto>('/branches', { method: 'POST', body })
        : request<BranchDto>(`/branches/${(branch as BranchDto).id}`, { method: 'PATCH', body });
    },
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: ['branches', companyId] });
      onClose();
    },
    onError: (e) => {
      if (!(e instanceof ApiError)) return;
      if (e.code === 'BRANCH_CODE_EXISTS') form.setError('code', { message: e.message });
      e.details?.forEach((d) => {
        if (d.path in formSchema.shape) form.setError(d.path as keyof FormValues, { message: d.issue });
      });
    },
  });

  const { errors } = form.formState;
  const serverError =
    save.error instanceof ApiError && save.error.code !== 'BRANCH_CODE_EXISTS' && !save.error.details ? save.error.message : null;

  return (
    <Dialog open={!!branch} title={isNew ? 'Yeni filial' : 'Filialı redaktə et'} onClose={onClose}>
      <form onSubmit={form.handleSubmit((v) => save.mutate(v))} className="space-y-4" noValidate>
        {serverError && <Alert>{serverError}</Alert>}
        <div className="grid grid-cols-3 gap-3">
          <Field label="Kod" htmlFor="code" error={errors.code?.message}>
            <Input id="code" autoFocus invalid={!!errors.code} {...form.register('code')} />
          </Field>
          <div className="col-span-2">
            <Field label="Ad" htmlFor="name" error={errors.name?.message}>
              <Input id="name" invalid={!!errors.name} {...form.register('name')} />
            </Field>
          </div>
        </div>
        <Field label="Ünvan" htmlFor="address" error={errors.address?.message}>
          <Input id="address" {...form.register('address')} />
        </Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Telefon" htmlFor="phone" error={errors.phone?.message}>
            <Input id="phone" placeholder="+994 12 000 00 00" {...form.register('phone')} />
          </Field>
          <Field label="E-poçt" htmlFor="email" error={errors.email?.message}>
            <Input id="email" type="email" invalid={!!errors.email} {...form.register('email')} />
          </Field>
        </div>
        {!isNew && (
          <Field label="Status" htmlFor="status">
            <select id="status" className="h-9 w-full rounded-md border border-slate-300 bg-white px-3 text-sm" {...form.register('status')}>
              <option value="ACTIVE">Aktiv</option>
              <option value="INACTIVE">Deaktiv</option>
              <option value="ARCHIVED">Arxiv</option>
            </select>
          </Field>
        )}
        <div className="flex justify-end gap-2 pt-2">
          <Button type="button" variant="secondary" onClick={onClose}>
            Ləğv et
          </Button>
          <Button type="submit" loading={save.isPending}>
            Yadda saxla
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
