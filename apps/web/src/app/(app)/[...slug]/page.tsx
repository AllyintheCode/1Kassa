'use client';

import Link from 'next/link';
import { useParams } from 'next/navigation';
import { ShieldOff } from 'lucide-react';
import { Spinner } from '@/components/ui';
import { ROUTES } from '@/features/registry';
import { useAuth } from '@/lib/auth';

export default function ModulePage() {
  const { slug } = useParams<{ slug: string[] }>();
  const { can, permissionsLoaded } = useAuth();
  const route = ROUTES[(slug ?? []).join('/')];
  if (!route) {
    return (
      <div className="mx-auto max-w-md py-20 text-center">
        <p className="text-5xl font-bold text-slate-200">404</p>
        <p className="mt-2 text-slate-600">Səhifə tapılmadı</p>
        <Link href="/" className="mt-4 inline-block text-sm text-brand-600 underline">İdarə panelinə qayıt</Link>
      </div>
    );
  }
  if (!permissionsLoaded) return <Spinner />;
  if (!can(route.permission)) {
    return (
      <div className="mx-auto max-w-md py-20 text-center">
        <ShieldOff className="mx-auto h-10 w-10 text-slate-300" />
        <p className="mt-3 font-medium text-slate-700">Bu bölməyə çıxışınız yoxdur</p>
        <p className="text-sm text-slate-500">Tələb olunan icazə: {route.permission}</p>
      </div>
    );
  }
  const Screen = route.component;
  return <Screen />;
}
