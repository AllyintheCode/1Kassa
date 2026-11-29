import { z } from 'zod';

// ---------------------------------------------------------------- primitives

/** VÖEN: 10 digits. Format check only — no government verification API is used (see Q-STS-2). */
export const voenSchema = z.string().regex(/^\d{10}$/, 'VÖEN 10 rəqəmdən ibarət olmalıdır');

export const uuidSchema = z.string().uuid();

export const recordStatusSchema = z.enum(['ACTIVE', 'INACTIVE', 'ARCHIVED']);
export type RecordStatus = z.infer<typeof recordStatusSchema>;

export const listQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(200).default(50),
  q: z.string().trim().max(100).optional(),
});
export type ListQuery = z.infer<typeof listQuerySchema>;

// ---------------------------------------------------------------- envelopes

export interface ApiMeta {
  correlationId?: string;
  page?: number;
  pageSize?: number;
  total?: number;
}
export interface ApiSuccess<T> {
  data: T;
  meta?: ApiMeta;
}
export interface ApiErrorBody {
  error: { code: string; message: string; details?: Array<{ path: string; issue: string }> };
  meta?: ApiMeta;
}

// ---------------------------------------------------------------- auth

export const loginSchema = z.object({
  email: z.string().trim().toLowerCase().email('E-poçt düzgün deyil'),
  password: z.string().min(1, 'Şifrə tələb olunur').max(200),
});
export type LoginInput = z.infer<typeof loginSchema>;

export interface MembershipDto {
  companyId: string;
  companyName: string;
  status: RecordStatus;
}
export interface MeDto {
  id: string;
  email: string;
  fullName: string;
  isPlatformAdmin: boolean;
  memberships: MembershipDto[];
}
export interface LoginResultDto {
  accessToken: string;
  expiresIn: number;
  user: MeDto;
}
export interface EffectivePermissionsDto {
  companyId: string;
  permissions: string[];
  /** null = all branches; otherwise list of branch ids the user is limited to */
  branchIds: string[] | null;
}

// ---------------------------------------------------------------- company

export const updateCompanySchema = z
  .object({
    name: z.string().trim().min(2).max(200),
    legalName: z.string().trim().min(2).max(300),
    voen: voenSchema.nullable(),
    legalAddress: z.string().trim().max(500).nullable(),
    phone: z.string().trim().max(50).nullable(),
    email: z.string().trim().email().nullable(),
    website: z.string().trim().url().max(200).nullable(),
  })
  .partial();
export type UpdateCompanyInput = z.infer<typeof updateCompanySchema>;

export interface CompanyDto {
  id: string;
  name: string;
  legalName: string;
  voen: string | null;
  legalAddress: string | null;
  phone: string | null;
  email: string | null;
  website: string | null;
  vatStatus: 'NOT_REGISTERED' | 'REGISTERED';
  currency: string;
  timezone: string;
  locale: string;
  status: RecordStatus;
}

// ---------------------------------------------------------------- branches

export const createBranchSchema = z.object({
  code: z
    .string()
    .trim()
    .min(1)
    .max(20)
    .regex(/^[A-Za-z0-9_-]+$/, 'Kod yalnız hərf, rəqəm, "-" və "_" ola bilər'),
  name: z.string().trim().min(2, 'Ad ən azı 2 simvol olmalıdır').max(200),
  address: z.string().trim().max(500).nullable().optional(),
  phone: z.string().trim().max(50).nullable().optional(),
  email: z.string().trim().email('E-poçt düzgün deyil').nullable().optional().or(z.literal('').transform(() => null)),
});
export type CreateBranchInput = z.infer<typeof createBranchSchema>;

export const updateBranchSchema = createBranchSchema.partial().extend({ status: recordStatusSchema.optional() });
export type UpdateBranchInput = z.infer<typeof updateBranchSchema>;

export interface BranchDto {
  id: string;
  code: string;
  name: string;
  address: string | null;
  phone: string | null;
  email: string | null;
  status: RecordStatus;
  createdAt: string;
  updatedAt: string;
}

// ---------------------------------------------------------------- audit

export interface AuditLogDto {
  id: string;
  action: string;
  module: string;
  entityType: string | null;
  entityId: string | null;
  userId: string | null;
  userName: string | null;
  before: unknown;
  after: unknown;
  ip: string | null;
  correlationId: string | null;
  createdAt: string;
}
