'use client';

import { zodResolver } from '@hookform/resolvers/zod';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { useForm } from 'react-hook-form';
import { z } from 'zod';
import type { CompanyDto } from '@birkassa/contracts';
import { Alert, Button, Card, Field, Input, Spinner } from '@/components/ui';
import { ApiError } from '@/lib/api';
import { useAuth } from '@/lib/auth';

const formSchema = z.object({
  name: z.string().trim().min(2, 'Ən azı 2 simvol').max(200),
  legalName: z.string().trim().min(2, 'Ən azı 2 simvol').max(300),
  voen: z.union([z.literal(''), z.string().regex(/^\d{10}$/, 'VÖEN 10 rəqəmdən ibarət olmalıdır')]),
  legalAddress: z.string().trim().max(500),
  phone: z.string().trim().max(50),
  email: z.union([z.literal(''), z.string().trim().email('E-poçt düzgün deyil')]),
  website: z.union([z.literal(''), z.string().trim().url('Ünvan https:// ilə başlamalıdır')]),
});
type FormValues = z.infer<typeof formSchema>;

export default function CompanyPage() {
  const { request, companyId, can } = useAuth();
  const qc = useQueryClient();
  const [saved, setSaved] = useState(false);
  const canManage = can('company.manage');

  const company = useQuery({
    queryKey: ['company', companyId],
    queryFn: async () => (await request<CompanyDto>('/companies/current')).data,
  });

  const form = useForm<FormValues>({ resolver: zodResolver(formSchema) });
  useEffect(() => {
    const c = company.data;
    if (c)
      form.reset({
        name: c.name,
        legalName: c.legalName,
        voen: c.voen ?? '',
        legalAddress: c.legalAddress ?? '',
        phone: c.phone ?? '',
        email: c.email ?? '',
        website: c.website ?? '',
      });
  }, [company.data, form]);

  const save = useMutation({
    mutationFn: (v: FormValues) =>
      request<CompanyDto>('/companies/current', {
        method: 'PATCH',
        body: {
          name: v.name,
          legalName: v.legalName,
          voen: v.voen || null,
          legalAddress: v.legalAddress || null,
          phone: v.phone || null,
          email: v.email || null,
          website: v.website || null,
        },
      }),
    onSuccess: async () => {
      setSaved(true);
      await qc.invalidateQueries({ queryKey: ['company', companyId] });
    },
  });

  const { errors, isDirty } = form.formState;

  if (company.isLoading) return <Spinner />;
  if (company.isError) return <Alert>{company.error instanceof ApiError ? company.error.message : 'Yükləmək mümkün olmadı'}</Alert>;

  return (
    <div className="mx-auto max-w-3xl space-y-4">
      <div>
        <h1 className="text-2xl font-semibold">Şirkət məlumatları</h1>
        <p className="text-sm text-slate-500">VÖEN yalnız format üzrə yoxlanılır; dövlət reyestri ilə yoxlama inteqrasiya olunmayıb.</p>
      </div>
      <Card>
        <form
          onSubmit={form.handleSubmit((v) => {
            setSaved(false);
            save.mutate(v);
          })}
          className="space-y-4"
          noValidate
        >
          {save.isError && <Alert>{save.error instanceof ApiError ? save.error.message : 'Yadda saxlamaq mümkün olmadı'}</Alert>}
          {saved && !isDirty && <Alert tone="blue">Dəyişikliklər yadda saxlanıldı.</Alert>}
          <fieldset disabled={!canManage} className="grid gap-4 sm:grid-cols-2">
            <Field label="Ad" htmlFor="name" error={errors.name?.message}>
              <Input id="name" invalid={!!errors.name} {...form.register('name')} />
            </Field>
            <Field label="Hüquqi ad" htmlFor="legalName" error={errors.legalName?.message}>
              <Input id="legalName" invalid={!!errors.legalName} {...form.register('legalName')} />
            </Field>
            <Field label="VÖEN" htmlFor="voen" error={errors.voen?.message} hint="10 rəqəm">
              <Input id="voen" inputMode="numeric" maxLength={10} invalid={!!errors.voen} {...form.register('voen')} />
            </Field>
            <Field label="Telefon" htmlFor="phone" error={errors.phone?.message}>
              <Input id="phone" {...form.register('phone')} />
            </Field>
            <div className="sm:col-span-2">
              <Field label="Hüquqi ünvan" htmlFor="legalAddress" error={errors.legalAddress?.message}>
                <Input id="legalAddress" {...form.register('legalAddress')} />
              </Field>
            </div>
            <Field label="E-poçt" htmlFor="email" error={errors.email?.message}>
              <Input id="email" type="email" invalid={!!errors.email} {...form.register('email')} />
            </Field>
            <Field label="Veb sayt" htmlFor="website" error={errors.website?.message}>
              <Input id="website" placeholder="https://" invalid={!!errors.website} {...form.register('website')} />
            </Field>
          </fieldset>
          <dl className="grid grid-cols-3 gap-2 rounded-md bg-slate-50 p-3 text-xs text-slate-600">
            <div>
              <dt className="text-slate-400">Valyuta</dt>
              <dd className="font-medium">{company.data?.currency}</dd>
            </div>
            <div>
              <dt className="text-slate-400">Saat qurşağı</dt>
              <dd className="font-medium">{company.data?.timezone}</dd>
            </div>
            <div>
              <dt className="text-slate-400">ƏDV statusu</dt>
              <dd className="font-medium">{company.data?.vatStatus === 'REGISTERED' ? 'ƏDV ödəyicisi' : 'ƏDV ödəyicisi deyil'}</dd>
            </div>
          </dl>
          {canManage && (
            <div className="flex justify-end">
              <Button type="submit" loading={save.isPending} disabled={!isDirty}>
                Yadda saxla
              </Button>
            </div>
          )}
        </form>
      </Card>
    </div>
  );
}
