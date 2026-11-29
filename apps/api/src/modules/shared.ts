import { Prisma } from '@prisma/client';
import { D, type DecimalValue } from '@birkassa/money';
import type { ClsService } from 'nestjs-cls';
import type { AppCls } from '../common/context';
import { AppError, Errors } from '../common/errors';
import type { Tx } from '../prisma/prisma.service';

type Num = Prisma.Decimal | DecimalValue | string | number | null | undefined;

export const dec = (v: Num): DecimalValue => new D(v == null ? '0' : v.toString());
export const m2 = (v: Num): string => dec(v).toFixed(2);
export const q3 = (v: Num): string => dec(v).toFixed(3);
export const p4 = (v: Num): string => dec(v).toFixed(4);
export const m2n = (v: Num): string | null => (v == null ? null : m2(v));
export const q3n = (v: Num): string | null => (v == null ? null : q3(v));
export const p4n = (v: Num): string | null => (v == null ? null : p4(v));

/** Business date helpers in the company timezone (Asia/Baku). */
export const bakuToday = (): string => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Baku' }).format(new Date());
export const bakuYear = (): number => Number(bakuToday().slice(0, 4));
export const dateOnly = (s: string): Date => new Date(`${s}T00:00:00.000Z`);
export const isoDate = (d: Date | null | undefined): string | null => (d ? d.toISOString().slice(0, 10) : null);

/** Atomic, gap-free document number per company/docType/year, e.g. "S-2026-000042". */
export async function nextNumber(tx: Tx, companyId: string, docType: string, prefix: string): Promise<string> {
  const year = bakuYear();
  const rows = await tx.$queryRaw<Array<{ v: number }>>`
    INSERT INTO number_sequences (id, "companyId", "branchId", "docType", year, prefix, "nextValue")
    VALUES (gen_random_uuid(), ${companyId}::uuid, NULL, ${docType}, ${year}, ${prefix}, 2)
    ON CONFLICT ("companyId", (COALESCE("branchId", '00000000-0000-0000-0000-000000000000'::uuid)), "docType", year)
    DO UPDATE SET "nextValue" = number_sequences."nextValue" + 1
    RETURNING ("nextValue" - 1)::int AS v`;
  return `${prefix}-${year}-${String(rows[0]!.v).padStart(6, '0')}`;
}

export function currentUserId(cls: ClsService<AppCls>): string {
  const id = cls.get('userId');
  if (!id) throw Errors.unauthorized();
  return id;
}

export function paging(q: { page: number; pageSize: number }) {
  return { skip: (q.page - 1) * q.pageSize, take: q.pageSize };
}

/** Prisma filter restricting a branch-bound entity to the user's branch scope (null = all). */
export function branchFilter(branchIds: string[] | null | undefined): { branchId?: { in: string[] } } {
  return branchIds ? { branchId: { in: branchIds } } : {};
}

export function assertInScope(branchIds: string[] | null | undefined, branchId: string, what = 'Obyekt'): void {
  if (branchIds && !branchIds.includes(branchId)) throw Errors.notFound('NOT_FOUND', `${what} tapılmadı`);
}

export function isUniqueViolation(e: unknown): boolean {
  return e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002';
}

export async function mapUnique<T>(fn: () => Promise<T>, code: string, message: string): Promise<T> {
  try {
    return await fn();
  } catch (e) {
    if (isUniqueViolation(e)) throw Errors.conflict(code, message);
    throw e;
  }
}

export const unprocessable = (code: string, message: string) => new AppError(422, code, message);

export const variantLabel = (v: { name: string | null; product: { name: string } }): string =>
  v.name ? `${v.product.name} — ${v.name}` : v.product.name;
