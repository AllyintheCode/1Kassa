'use client';

import { useQuery, useQueryClient } from '@tanstack/react-query';
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { EffectivePermissionsDto, LoginInput, LoginResultDto, MeDto, PermissionCode } from '@birkassa/contracts';
import { ApiError, rawRequest, type ApiResult, type RequestOptions } from './api';

const COMPANY_KEY = 'bk.activeCompanyId';

function readStoredCompany(): string | null {
  try {
    return window.localStorage.getItem(COMPANY_KEY);
  } catch {
    return null;
  }
}
function storeCompany(id: string | null): void {
  try {
    if (id) window.localStorage.setItem(COMPANY_KEY, id);
    else window.localStorage.removeItem(COMPANY_KEY);
  } catch {
    /* storage unavailable (private mode) — selection simply is not remembered */
  }
}

type Status = 'loading' | 'authenticated' | 'anonymous';

interface AuthContextValue {
  status: Status;
  user: MeDto | null;
  companyId: string | null;
  setCompanyId: (id: string) => void;
  login: (input: LoginInput) => Promise<void>;
  logout: () => Promise<void>;
  /** Authenticated request; refreshes the access token once on 401. */
  request: <T>(path: string, opts?: Omit<RequestOptions, 'token' | 'companyId'> & { tenant?: boolean }) => Promise<ApiResult<T>>;
  permissions: ReadonlySet<string>;
  permissionsLoaded: boolean;
  can: (p: PermissionCode) => boolean;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const qc = useQueryClient();
  const [status, setStatus] = useState<Status>('loading');
  const [user, setUser] = useState<MeDto | null>(null);
  const [companyId, setCompanyIdState] = useState<string | null>(null);
  const tokenRef = useRef<string | null>(null);
  const refreshing = useRef<Promise<boolean> | null>(null);

  const applySession = useCallback((r: LoginResultDto) => {
    tokenRef.current = r.accessToken;
    setUser(r.user);
    const stored = readStoredCompany();
    const valid = r.user.memberships.find((m) => m.companyId === stored)?.companyId ?? r.user.memberships[0]?.companyId ?? null;
    setCompanyIdState(valid);
    storeCompany(valid);
    setStatus('authenticated');
  }, []);

  const clearSession = useCallback(() => {
    tokenRef.current = null;
    setUser(null);
    setCompanyIdState(null);
    setStatus('anonymous');
    qc.clear();
  }, [qc]);

  /** Single-flight refresh (rotation makes parallel refreshes look like token reuse). */
  const refresh = useCallback((): Promise<boolean> => {
    refreshing.current ??= rawRequest<LoginResultDto>('/auth/refresh', { method: 'POST' })
      .then((r) => {
        applySession(r.data);
        return true;
      })
      .catch(() => {
        clearSession();
        return false;
      })
      .finally(() => {
        refreshing.current = null;
      });
    return refreshing.current;
  }, [applySession, clearSession]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const request = useCallback<AuthContextValue['request']>(
    async (path, opts = {}) => {
      const { tenant = true, ...rest } = opts;
      const send = () => rawRequest<never>(path, { ...rest, token: tokenRef.current, companyId: tenant ? companyId : null });
      try {
        return await send();
      } catch (e) {
        if (e instanceof ApiError && e.status === 401 && (await refresh())) return send();
        throw e;
      }
    },
    [companyId, refresh],
  );

  const login = useCallback(
    async (input: LoginInput) => {
      const r = await rawRequest<LoginResultDto>('/auth/login', { method: 'POST', body: input });
      applySession(r.data);
    },
    [applySession],
  );

  const logout = useCallback(async () => {
    try {
      await rawRequest('/auth/logout', { method: 'POST' });
    } finally {
      storeCompany(null);
      clearSession();
    }
  }, [clearSession]);

  const setCompanyId = useCallback((id: string) => {
    setCompanyIdState(id);
    storeCompany(id);
  }, []);

  const perms = useQuery({
    queryKey: ['permissions', companyId],
    enabled: status === 'authenticated' && !!companyId,
    queryFn: async () => (await request<EffectivePermissionsDto>('/auth/me/permissions')).data,
  });

  const value = useMemo<AuthContextValue>(() => {
    const set = new Set(perms.data?.permissions ?? []);
    return {
      status,
      user,
      companyId,
      setCompanyId,
      login,
      logout,
      request,
      permissions: set,
      permissionsLoaded: perms.isSuccess,
      can: (p) => set.has(p),
    };
  }, [status, user, companyId, setCompanyId, login, logout, request, perms.data, perms.isSuccess]);

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider');
  return ctx;
}
