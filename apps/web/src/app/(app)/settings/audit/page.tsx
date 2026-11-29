'use client';

import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { Fragment, useState } from 'react';
import type { AuditLogDto } from '@birkassa/contracts';
import { Alert, Badge, Button, Card, EmptyState, Spinner } from '@/components/ui';
import { ApiError } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { formatDateTime } from '@/lib/format';

const ACTION_LABEL: Record<string, string> = {
  'branch.created': 'Filial yaradıldı',
  'branch.updated': 'Filial dəyişdirildi',
  'company.updated': 'Şirkət məlumatları dəyişdirildi',
};

const PAGE_SIZE = 25;

export default function AuditPage() {
  const { request, companyId } = useAuth();
  const [page, setPage] = useState(1);
  const [open, setOpen] = useState<string | null>(null);

  const list = useQuery({
    queryKey: ['audit', companyId, page],
    placeholderData: keepPreviousData,
    queryFn: () => request<AuditLogDto[]>('/audit-logs', { query: { page, pageSize: PAGE_SIZE } }),
  });
  const total = list.data?.meta.total ?? 0;
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));

  return (
    <div className="mx-auto max-w-6xl space-y-4">
      <div>
        <h1 className="text-2xl font-semibold">Audit jurnalı</h1>
        <p className="text-sm text-slate-500">Bu şirkətdə edilən vacib əməliyyatlar. Qeydlər dəyişdirilə və ya silinə bilməz.</p>
      </div>
      <Card>
        {list.isLoading ? (
          <Spinner />
        ) : list.isError ? (
          <Alert>{list.error instanceof ApiError ? list.error.message : 'Yükləmək mümkün olmadı'}</Alert>
        ) : !list.data?.data.length ? (
          <EmptyState title="Hələ qeyd yoxdur" />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="border-b border-slate-200 text-xs uppercase text-slate-500">
                <tr>
                  <th className="py-2 pr-4 font-medium">Vaxt</th>
                  <th className="py-2 pr-4 font-medium">Əməliyyat</th>
                  <th className="py-2 pr-4 font-medium">İstifadəçi</th>
                  <th className="py-2 pr-4 font-medium">Obyekt</th>
                  <th className="py-2 pr-4 font-medium">IP</th>
                  <th className="py-2" />
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {list.data.data.map((a) => (
                  <Fragment key={a.id}>
                    <tr className="hover:bg-slate-50">
                      <td className="whitespace-nowrap py-2 pr-4 text-slate-600">{formatDateTime(a.createdAt)}</td>
                      <td className="py-2 pr-4">
                        <span className="font-medium">{ACTION_LABEL[a.action] ?? a.action}</span> <Badge>{a.module}</Badge>
                      </td>
                      <td className="py-2 pr-4">{a.userName ?? '—'}</td>
                      <td className="py-2 pr-4 font-mono text-xs text-slate-500">
                        {a.entityType ? `${a.entityType} ${a.entityId?.slice(0, 8) ?? ''}…` : '—'}
                      </td>
                      <td className="py-2 pr-4 font-mono text-xs text-slate-500">{a.ip ?? '—'}</td>
                      <td className="py-2 text-right">
                        {(a.before != null || a.after != null) && (
                          <Button variant="ghost" className="h-7 px-2 text-xs" onClick={() => setOpen(open === a.id ? null : a.id)}>
                            {open === a.id ? 'Gizlət' : 'Ətraflı'}
                          </Button>
                        )}
                      </td>
                    </tr>
                    {open === a.id && (
                      <tr>
                        <td colSpan={6} className="bg-slate-50 p-3">
                          <div className="grid gap-3 md:grid-cols-2">
                            <pre className="overflow-x-auto rounded bg-white p-2 text-xs">
                              <span className="text-slate-400">Əvvəl</span>
                              {'\n'}
                              {a.before != null ? JSON.stringify(a.before, null, 2) : '—'}
                            </pre>
                            <pre className="overflow-x-auto rounded bg-white p-2 text-xs">
                              <span className="text-slate-400">Sonra</span>
                              {'\n'}
                              {a.after != null ? JSON.stringify(a.after, null, 2) : '—'}
                            </pre>
                          </div>
                          <p className="mt-2 text-xs text-slate-400">Korrelyasiya ID: {a.correlationId}</p>
                        </td>
                      </tr>
                    )}
                  </Fragment>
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
    </div>
  );
}
