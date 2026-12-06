'use client';

import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { KeyRound, Lock, LogIn, ShieldCheck, UserCheck } from 'lucide-react';

export type AuthMode = 'env_token' | 'passcode_configured' | 'needs_setup';

interface AuthState {
  token: string | null;
  actorId: string | null;
  role: 'admin' | 'analyst' | null;
  mode: AuthMode;
  setupRequired: boolean;
  authenticated: boolean;
  checking: boolean;
}

interface AuthContextValue extends AuthState {
  authFetch: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;
  downloadAuthenticatedFile: (url: string, fallbackFilename: string) => Promise<void>;
  setupPasscode: (params: { actorId: string; passcode: string }) => Promise<void>;
  login: (params: { actorId: string; passcode: string }) => Promise<void>;
  logout: () => Promise<void>;
  refreshStatus: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export interface InitialAuthStatus {
  mode: AuthMode;
  setupRequired: boolean;
}

export function AuthProvider({
  children,
  initialAuthStatus,
}: {
  children: React.ReactNode;
  initialAuthStatus?: InitialAuthStatus;
}) {
  const [state, setState] = useState<AuthState>({
    token: null,
    actorId: null,
    role: null,
    mode: initialAuthStatus?.mode ?? 'needs_setup',
    setupRequired: initialAuthStatus?.setupRequired ?? true,
    authenticated: false,
    checking: !initialAuthStatus,
  });

  // Ref keeps latest token accessible inside async callbacks without stale closures
  const tokenRef = useRef<string | null>(null);
  useEffect(() => {
    tokenRef.current = state.token;
  }, [state.token]);

  const refreshStatus = useCallback(async () => {
    try {
      const headers = new Headers();
      if (tokenRef.current) {
        headers.set('Authorization', `Bearer ${tokenRef.current}`);
      }
      const res = await fetch('/api/auth/status', { headers, cache: 'no-store' });
      if (!res.ok) {
        setState((prev) => ({ ...prev, checking: false }));
        return;
      }
      const data = await res.json();
      setState((prev) => ({
        ...prev,
        mode: data.mode || 'needs_setup',
        setupRequired: Boolean(data.setupRequired),
        authenticated: Boolean(data.authenticated && tokenRef.current),
        actorId: data.authenticated ? data.actorId ?? prev.actorId : null,
        checking: false,
      }));
    } catch {
      setState((prev) => ({ ...prev, checking: false }));
    }
  }, []);

  useEffect(() => {
    let active = true;
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 6000);
    (async () => {
      try {
        const headers = new Headers();
        if (tokenRef.current) {
          headers.set('Authorization', `Bearer ${tokenRef.current}`);
        }
        const res = await fetch('/api/auth/status', {
          headers,
          cache: 'no-store',
          signal: controller.signal,
        });
        if (!active) return;
        if (!res.ok) {
          setState((prev) => ({ ...prev, checking: false }));
          return;
        }
        const data = await res.json();
        if (!active) return;
        setState((prev) => ({
          ...prev,
          mode: data.mode || 'needs_setup',
          setupRequired: Boolean(data.setupRequired),
          authenticated: Boolean(data.authenticated && tokenRef.current),
          actorId: data.authenticated ? data.actorId ?? prev.actorId : null,
          checking: false,
        }));
      } catch {
        if (active) setState((prev) => ({ ...prev, checking: false }));
      } finally {
        clearTimeout(timeoutId);
      }
    })();
    return () => {
      active = false;
      clearTimeout(timeoutId);
      controller.abort();
    };
  }, []);

  const authFetch = useCallback(async (input: RequestInfo | URL, init?: RequestInit) => {
    const headers = new Headers(init?.headers || undefined);
    if (tokenRef.current && !headers.has('Authorization')) {
      headers.set('Authorization', `Bearer ${tokenRef.current}`);
    }
    const res = await fetch(input, { ...init, headers });
    if (res.status === 401) {
      tokenRef.current = null;
      setState((prev) => ({
        ...prev,
        token: null,
        actorId: null,
        role: null,
        authenticated: false,
      }));
    }
    return res;
  }, []);

  const downloadAuthenticatedFile = useCallback(
    async (url: string, fallbackFilename: string) => {
      const res = await authFetch(url);
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.error || `Gagal mengunduh berkas (${res.status}).`);
      }
      const disposition = res.headers.get('content-disposition') || '';
      const filenameMatch = disposition.match(/filename="?([^"]+)"?/i);
      const filename = filenameMatch?.[1] || fallbackFilename;
      const blob = await res.blob();
      const blobUrl = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = blobUrl;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(blobUrl);
    },
    [authFetch]
  );

  const setupPasscode = useCallback(async (params: { actorId: string; passcode: string }) => {
    const res = await fetch('/api/auth/setup', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(params),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(data.error || 'Gagal mengatur passcode awal.');
    }
    tokenRef.current = data.token;
    setState({
      token: data.token,
      actorId: data.actorId,
      role: data.role || 'admin',
      mode: 'passcode_configured',
      setupRequired: false,
      authenticated: true,
      checking: false,
    });
  }, []);

  const login = useCallback(async (params: { actorId: string; passcode: string }) => {
    const res = await fetch('/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(params),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(data.error || 'Autentikasi gagal.');
    }
    tokenRef.current = data.token;
    setState((prev) => ({
      ...prev,
      token: data.token,
      actorId: data.actorId,
      role: data.role || 'admin',
      setupRequired: false,
      authenticated: true,
      checking: false,
    }));
  }, []);

  const logout = useCallback(async () => {
    if (tokenRef.current) {
      await fetch('/api/auth/logout', {
        method: 'POST',
        headers: { Authorization: `Bearer ${tokenRef.current}` },
      }).catch(() => {});
    }
    tokenRef.current = null;
    setState((prev) => ({
      ...prev,
      token: null,
      actorId: null,
      role: null,
      authenticated: false,
    }));
    await refreshStatus();
  }, [refreshStatus]);

  const value = useMemo<AuthContextValue>(
    () => ({
      ...state,
      authFetch,
      downloadAuthenticatedFile,
      setupPasscode,
      login,
      logout,
      refreshStatus,
    }),
    [state, authFetch, downloadAuthenticatedFile, setupPasscode, login, logout, refreshStatus]
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error('useAuth harus digunakan di dalam AuthProvider.');
  }
  return ctx;
}

export function AuthGate({ children }: { children: React.ReactNode }) {
  const { authenticated, checking, mode, setupRequired, setupPasscode, login } = useAuth();
  const [actorId, setActorId] = useState('default-analyst');
  const [passcode, setPasscode] = useState('');
  const [confirmPasscode, setConfirmPasscode] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (checking) {
    return (
      <div className="h-dvh w-full flex items-center justify-center bg-[#090D12] text-slate-300">
        <div className="text-xs font-mono text-cyan-400">
          Memeriksa status sesi autentikasi OpenSignal...
        </div>
      </div>
    );
  }

  if (authenticated) {
    return <>{children}</>;
  }

  const isSetup = mode === 'needs_setup' || setupRequired;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (isSetup && passcode.length < 8) {
      setError('Passcode awal minimal 8 karakter.');
      return;
    }
    if (isSetup && passcode !== confirmPasscode) {
      setError('Konfirmasi passcode tidak cocok.');
      return;
    }
    setSubmitting(true);
    try {
      if (isSetup) {
        await setupPasscode({ actorId: actorId.trim() || 'default-analyst', passcode });
      } else {
        await login({ actorId: actorId.trim() || 'default-analyst', passcode });
      }
      setPasscode('');
      setConfirmPasscode('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal memproses autentikasi.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="min-h-dvh w-full bg-[#090D12] text-slate-100 flex items-center justify-center p-4">
      <div className="w-full max-w-md bg-[#0E141C] border border-slate-800 rounded-xl p-6 space-y-5 shadow-2xl">
        <div className="flex items-start gap-3">
          <div className="p-2.5 rounded-lg bg-cyan-950/50 border border-cyan-800/60 text-cyan-400 shrink-0">
            <Lock className="w-5 h-5" />
          </div>
          <div>
            <h1 className="text-lg font-bold tracking-tight text-slate-100">
              {isSetup
                ? 'Inisialisasi Passcode OpenSignal'
                : mode === 'env_token'
                  ? 'Autentikasi Token Akses'
                  : 'Masuk ke Ruang Kerja OpenSignal'}
            </h1>
            <p className="text-xs text-slate-400 mt-1 leading-relaxed">
              {isSetup
                ? 'Klaim passcode administrator pertama untuk mengunci seluruh API investigasi, eksekusi agen Groq, dan ekspor laporan.'
                : mode === 'env_token'
                  ? 'OPENSIGNAL_ACCESS_TOKEN aktif di server. Masukkan token akses untuk membuka sesi kerja.'
                  : 'Masukkan identitas analis dan passcode ruang kerja Anda.'}
            </p>
          </div>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4">
          <div className="space-y-1.5">
            <label htmlFor="auth-actor-id" className="block text-xs font-medium text-slate-300">
              Identitas Analis (Actor ID)
            </label>
            <div className="relative">
              <UserCheck className="w-4 h-4 text-slate-500 absolute left-3 top-2.5" />
              <input
                id="auth-actor-id"
                type="text"
                required
                value={actorId}
                onChange={(e) => setActorId(e.target.value)}
                className="w-full bg-[#141D28] border border-slate-800 rounded-lg pl-9 pr-3 py-2 text-xs font-mono text-slate-100 focus:outline-none focus:border-cyan-500"
              />
            </div>
          </div>

          <div className="space-y-1.5">
            <label htmlFor="auth-passcode" className="block text-xs font-medium text-slate-300">
              {mode === 'env_token' ? 'Token Akses (OPENSIGNAL_ACCESS_TOKEN)' : 'Passcode'}
            </label>
            <div className="relative">
              <KeyRound className="w-4 h-4 text-slate-500 absolute left-3 top-2.5" />
              <input
                id="auth-passcode"
                type="password"
                required
                autoComplete={isSetup ? 'new-password' : 'current-password'}
                placeholder={isSetup ? 'Minimal 8 karakter...' : 'Masukkan kredensial...'}
                value={passcode}
                onChange={(e) => setPasscode(e.target.value)}
                className="w-full bg-[#141D28] border border-slate-800 rounded-lg pl-9 pr-3 py-2 text-xs font-mono text-slate-100 focus:outline-none focus:border-cyan-500"
              />
            </div>
          </div>

          {isSetup && (
            <div className="space-y-1.5">
              <label htmlFor="auth-confirm" className="block text-xs font-medium text-slate-300">
                Konfirmasi Passcode
              </label>
              <input
                id="auth-confirm"
                type="password"
                required
                autoComplete="new-password"
                placeholder="Ulangi passcode..."
                value={confirmPasscode}
                onChange={(e) => setConfirmPasscode(e.target.value)}
                className="w-full bg-[#141D28] border border-slate-800 rounded-lg px-3 py-2 text-xs font-mono text-slate-100 focus:outline-none focus:border-cyan-500"
              />
            </div>
          )}

          {error && (
            <div
              role="alert"
              className="px-3 py-2 rounded-lg border border-rose-800/70 bg-rose-950/40 text-xs text-rose-200"
            >
              {error}
            </div>
          )}

          <button
            type="submit"
            disabled={submitting}
            className="w-full inline-flex items-center justify-center gap-2 py-2.5 px-4 rounded-lg bg-cyan-600 hover:bg-cyan-500 text-xs font-semibold text-white disabled:opacity-50"
          >
            {isSetup ? <ShieldCheck className="w-4 h-4" /> : <LogIn className="w-4 h-4" />}
            <span>
              {submitting
                ? 'Memverifikasi...'
                : isSetup
                  ? 'Klaim Passcode & Buka Ruang Kerja'
                  : 'Masuk ke OpenSignal'}
            </span>
          </button>
        </form>

        <div className="pt-3 border-t border-slate-800/80 text-[11px] text-slate-400 leading-relaxed">
          Token sesi HMAC-SHA256 (<span className="font-mono text-cyan-300">os1.*</span>) hanya
          disimpan di memori React aktif — tidak pernah disimpan ke{' '}
          <span className="font-mono">localStorage</span> atau{' '}
          <span className="font-mono">sessionStorage</span>.
        </div>
      </div>
    </div>
  );
}
