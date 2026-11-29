'use client';

import { zodResolver } from '@hookform/resolvers/zod';
import { BarChart3, Boxes, Lock, Mail, ScanBarcode, ShieldCheck } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { useForm } from 'react-hook-form';
import { z } from 'zod';
import { Alert, Button } from '@/components/ui';
import { ApiError } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { cn } from '@/lib/format';

const formSchema = z.object({
  email: z.string().trim().min(1, 'E-poçt tələb olunur').email('E-poçt düzgün deyil'),
  password: z.string().min(1, 'Şifrə tələb olunur'),
});
type FormValues = z.infer<typeof formSchema>;

const FEATURES = [
  { icon: ScanBarcode, title: 'Sürətli POS', text: 'Barkod, bölünmüş ödəniş, nisyə və qaytarma' },
  { icon: Boxes, title: 'Anbar uçotu', text: 'Orta maya və FIFO, inventarizasiya, köçürmələr' },
  { icon: BarChart3, title: 'Real vaxt hesabatlar', text: 'Satış, borclar və anbar dəyəri bir baxışda' },
  { icon: ShieldCheck, title: 'Təhlükəsiz', text: 'Şirkətlər arası tam təcrid, audit jurnalı' },
];

export default function LoginPage() {
  const { login, status } = useAuth();
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const form = useForm<FormValues>({ resolver: zodResolver(formSchema), defaultValues: { email: '', password: '' } });

  useEffect(() => {
    if (status === 'authenticated') router.replace('/');
  }, [status, router]);

  const onSubmit = form.handleSubmit(async (values) => {
    setError(null);
    try {
      await login({ email: values.email.toLowerCase(), password: values.password });
      router.replace('/');
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Gözlənilməz xəta baş verdi');
    }
  });
  const { errors, isSubmitting } = form.formState;
  const input = (invalid: boolean) =>
    cn('h-11 w-full rounded-lg border bg-white pl-10 pr-3 text-sm outline-none transition focus:border-brand-500 focus:ring-4 focus:ring-brand-500/10', invalid ? 'border-red-400' : 'border-slate-300');

  return (
    <main className="grid min-h-screen lg:grid-cols-[1.1fr_1fr]">
      <section className="relative hidden overflow-hidden bg-[#0b1726] p-12 text-white lg:flex lg:flex-col lg:justify-between">
        <div className="absolute -right-32 -top-32 h-96 w-96 rounded-full bg-brand-600/30 blur-3xl" aria-hidden />
        <div className="absolute -bottom-40 left-10 h-96 w-96 rounded-full bg-cyan-500/20 blur-3xl" aria-hidden />
        <div className="relative flex items-center gap-3">
          <div className="flex h-11 w-11 items-center justify-center rounded-2xl bg-gradient-to-br from-cyan-400 to-brand-600 text-lg font-black shadow-lg shadow-cyan-500/30">B</div>
          <span className="text-xl font-bold">BirKassa</span>
        </div>
        <div className="relative max-w-lg">
          <h1 className="text-4xl font-bold leading-tight">Biznesinizi bir yerdən idarə edin</h1>
          <p className="mt-4 text-slate-300">Satış, anbar, satınalma və kassa — Azərbaycan üçün hazırlanmış bulud ERP sistemi.</p>
          <ul className="mt-10 grid grid-cols-2 gap-5">
            {FEATURES.map((f) => (
              <li key={f.title} className="rounded-xl border border-white/10 bg-white/5 p-4 backdrop-blur">
                <f.icon className="h-5 w-5 text-cyan-300" />
                <p className="mt-2 font-semibold">{f.title}</p>
                <p className="mt-1 text-xs text-slate-400">{f.text}</p>
              </li>
            ))}
          </ul>
        </div>
        <p className="relative text-xs text-slate-500">© {new Date().getFullYear()} BirKassa · AZN · Asia/Baku</p>
      </section>

      <section className="flex items-center justify-center bg-slate-50 p-6">
        <div className="w-full max-w-sm">
          <div className="mb-8 lg:hidden">
            <div className="flex h-11 w-11 items-center justify-center rounded-2xl bg-gradient-to-br from-cyan-400 to-brand-600 text-lg font-black text-white">B</div>
          </div>
          <h2 className="text-2xl font-bold text-slate-900">Xoş gəlmisiniz</h2>
          <p className="mt-1 text-sm text-slate-500">Hesabınıza daxil olun</p>
          <form onSubmit={onSubmit} className="mt-8 space-y-4" noValidate>
            {error && <Alert>{error}</Alert>}
            <div>
              <label htmlFor="email" className="mb-1 block text-sm font-medium text-slate-700">E-poçt</label>
              <div className="relative">
                <Mail className="pointer-events-none absolute left-3 top-3.5 h-4 w-4 text-slate-400" />
                <input id="email" type="email" autoComplete="username" autoFocus className={input(!!errors.email)} {...form.register('email')} />
              </div>
              {errors.email && <p className="mt-1 text-xs text-red-600">{errors.email.message}</p>}
            </div>
            <div>
              <label htmlFor="password" className="mb-1 block text-sm font-medium text-slate-700">Şifrə</label>
              <div className="relative">
                <Lock className="pointer-events-none absolute left-3 top-3.5 h-4 w-4 text-slate-400" />
                <input id="password" type="password" autoComplete="current-password" className={input(!!errors.password)} {...form.register('password')} />
              </div>
              {errors.password && <p className="mt-1 text-xs text-red-600">{errors.password.message}</p>}
            </div>
            <Button type="submit" className="h-11 w-full text-base" loading={isSubmitting}>Daxil ol</Button>
          </form>
        </div>
      </section>
    </main>
  );
}
