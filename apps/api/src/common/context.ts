import type { ClsStore } from 'nestjs-cls';

/** Per-request context (AsyncLocalStorage via nestjs-cls). Filled by guards, never by the client. */
export interface AppCls extends ClsStore {
  userId?: string;
  sessionId?: string;
  companyId?: string;
  userCompanyId?: string;
  permissions?: ReadonlySet<string>;
  /** null = all branches of the company */
  branchIds?: string[] | null;
  ip?: string;
  userAgent?: string;
}
