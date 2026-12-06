'use client';

import React, { useEffect, useMemo, useState } from 'react';
import { Activity, ExternalLink, Info, Play } from 'lucide-react';
import { useAuth } from './AuthContext';
import { AUTH_CLASS_LABELS, formatTimestamp } from '@/lib/opensignal/labels';
import type { ConnectorAuthClass, ConnectorDefinition } from '@/lib/opensignal/types';

export function ConnectorManagerView({
  connectors,
  activeInvestigationId,
  onRefreshBundle,
}: {
  connectors: ConnectorDefinition[];
  activeInvestigationId: string;
  onRefreshBundle: () => Promise<void>;
}) {
  const { authFetch } = useAuth();
  const [authFilter, setAuthFilter] = useState<'ALL' | ConnectorAuthClass>('ALL');
  const [healthMap, setHealthMap] = useState<
    Record<
      string,
      { ok: boolean; status: string; message: string; latencyMs: number; checkedAt: string }
    >
  >({});
  const [busy, setBusy] = useState<{ id: string; kind: 'test' | 'execute' } | null>(null);
  const [busyElapsedMs, setBusyElapsedMs] = useState(0);
  const [quickExecTarget, setQuickExecTarget] = useState('example.org');
  const [feedback, setFeedback] = useState<{ tone: 'ok' | 'error' | 'info'; text: string } | null>(
    null
  );

  // Tick while a request is in flight so slow providers (GDELT: 10–20s) never look frozen.
  useEffect(() => {
    if (!busy) return;
    const startedAt = Date.now();
    const timer = setInterval(() => setBusyElapsedMs(Math.floor((Date.now() - startedAt) / 1000)), 1000);
    return () => clearInterval(timer);
  }, [busy]);

  const filtered = useMemo(() => {
    if (authFilter === 'ALL') return connectors;
    return connectors.filter((c) => c.authClass === authFilter);
  }, [connectors, authFilter]);

  const readJson = async (res: Response): Promise<Record<string, unknown> | null> => {
    const text = await res.text().catch(() => '');
    try {
      return text ? (JSON.parse(text) as Record<string, unknown>) : null;
    } catch {
      return null;
    }
  };

  const handleTest = async (connectorId: string) => {
    setBusy({ id: connectorId, kind: 'test' });
    setBusyElapsedMs(0);
    setFeedback(null);
    try {
      const res = await authFetch('/api/connectors', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'test', connectorId }),
      });
      const data = await readJson(res);
      if (!res.ok || !data) {
        setFeedback({
          tone: 'error',
          text: `Uji ${connectorId} gagal: ${
            (data?.error as string) || `server merespons HTTP ${res.status}`
          }.`,
        });
        return;
      }
      const health = {
        ok: Boolean(data.ok),
        status: String(data.status ?? ''),
        message: String(data.message ?? ''),
        latencyMs: Number(data.latencyMs ?? 0),
        checkedAt: new Date().toISOString(),
      };
      setHealthMap((prev) => ({ ...prev, [connectorId]: health }));
      if (!health.ok) {
        setFeedback({ tone: 'error', text: `Uji ${connectorId}: ${health.message}` });
      }
    } catch (err) {
      setFeedback({
        tone: 'error',
        text: `Uji ${connectorId} gagal: ${
          err instanceof Error ? err.message : 'kesalahan jaringan'
        }.`,
      });
    } finally {
      setBusy(null);
      setBusyElapsedMs(0);
    }
  };

  const handleQuickExecute = async (connector: ConnectorDefinition) => {
    setBusy({ id: connector.id, kind: 'execute' });
    setBusyElapsedMs(0);
    setFeedback(null);
    try {
      const params: Record<string, unknown> =
        connector.id === 'gdelt_doc'
          ? { query: quickExecTarget.trim() || 'cyber infrastructure', maxRecords: 5, timespan: '7d' }
          : connector.id === 'gnews_search'
            ? { query: quickExecTarget.trim() || 'keamanan siber', language: 'id', country: 'ID', period: '7d', maxResults: 5 }
            : connector.id === 'groq_web_search'
              ? { query: quickExecTarget.trim() || 'cyber infrastructure', language: 'id' }
              : connector.id === 'tavily_search'
                ? { query: quickExecTarget.trim() || 'cyber infrastructure', topic: 'general', searchDepth: 'basic', maxResults: 5 }
                : connector.id === 'firecrawl_keyless'
                  ? /^https?:\/\//i.test(quickExecTarget.trim())
                    ? { url: quickExecTarget.trim(), mode: 'scrape' }
                    : { query: quickExecTarget.trim() || 'cyber infrastructure', mode: 'search', limit: 5 }
                  : connector.id === 'gemini_web_search'
                    ? { query: quickExecTarget.trim() || 'cyber infrastructure', language: 'id' }
                    : connector.id === 'osv_api'
                      ? { packageName: quickExecTarget, ecosystem: 'npm' }
                      : connector.id === 'pypi_json' || connector.id === 'npm_registry'
                        ? { packageName: quickExecTarget }
                        : connector.id === 'public_url_fetch'
                          ? {
                              url: quickExecTarget.startsWith('http')
                                ? quickExecTarget
                                : `https://${quickExecTarget}`,
                            }
                          : { target: quickExecTarget, domain: quickExecTarget, url: quickExecTarget };

      const res = await authFetch('/api/connectors', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'execute',
          connectorId: connector.id,
          investigationId: activeInvestigationId,
          params,
        }),
      });
      const data = await readJson(res);
      if (!res.ok || !data) {
        setFeedback({
          tone: 'error',
          text: `Kueri ${connector.name} gagal: ${
            (data?.error as string) || `server merespons HTTP ${res.status}`
          }.`,
        });
        return;
      }

      const summary = String(data.rawSummary ?? '');
      const detail = (data.error as string) || summary;
      const count = Array.isArray(data.documents) ? data.documents.length : 0;
      const failed = Boolean(data.error) || data.status === 'FAILED' || data.status === 'RATE_LIMITED';
      setFeedback({
        tone: failed ? 'error' : 'ok',
        text: `${connector.name}: ${detail} (${Number(
          data.executionTimeMs ?? 0
        )} ms, ${count} dokumen)`,
      });
      if (!failed) await onRefreshBundle();
    } catch (err) {
      setFeedback({
        tone: 'error',
        text: `Kueri ${connector.name} gagal: ${
          err instanceof Error ? err.message : 'kesalahan jaringan'
        }.`,
      });
    } finally {
      setBusy(null);
      setBusyElapsedMs(0);
    }
  };

  return (
    <div className="p-4 md:p-6 max-w-7xl mx-auto space-y-4 md:space-y-5 h-full overflow-y-auto">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-bold text-slate-100">Sumber Data &amp; Konektor</h1>
          <p className="text-xs text-slate-400 mt-0.5">
            {connectors.length} konektor sisi server dengan validasi DNS/SSRF, batas laju, dan cache TTL.
          </p>
        </div>

        <div className="flex items-center gap-2 w-full sm:w-auto">
          <label htmlFor="connector-quick-target" className="text-xs text-slate-400 shrink-0">
            Target uji:
          </label>
          <input
            id="connector-quick-target"
            aria-label="Target uji konektor cepat"
            value={quickExecTarget}
            onChange={(e) => setQuickExecTarget(e.target.value)}
            placeholder="example.org"
            className="bg-[#101721] border border-slate-800 rounded-lg px-3 py-1.5 text-xs font-mono text-slate-100 w-full sm:w-52 focus:outline-none focus:border-cyan-500"
          />
        </div>
      </div>

      {/* Consolidated policy banner (replaces 16 repeated amber shield warnings) */}
      <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-2.5 rounded-lg border border-slate-800 bg-[#0E141C] text-xs text-slate-300">
        <div className="flex items-center gap-2">
          <Info className="w-4 h-4 text-slate-400 shrink-0" />
          <span>
            Seluruh permintaan sumber data melewati proksi server dengan batas laju per menit, pemblokiran IP privat, dan mematuhi ketentuan layanan (ToS) masing-masing penyedia.
          </span>
        </div>
      </div>

      {/* Auth Class Filter Tabs */}
      <div className="flex flex-wrap items-center gap-1 p-1 bg-[#101721] border border-slate-800 rounded-lg w-fit">
        {(
          [
            ['ALL', 'Semua sumber'],
            ['FREE_NO_AUTH', 'Gratis · tanpa kunci'],
            ['FREE_WITH_API_KEY', 'Gratis · perlu kunci API'],
            ['PAID_OR_RESTRICTED', 'Terbatas / berbayar'],
          ] as const
        ).map(([k, label]) => (
          <button
            key={k}
            type="button"
            onClick={() => setAuthFilter(k)}
            className={`px-3 py-1.5 text-xs font-medium rounded-md whitespace-nowrap ${
              authFilter === k
                ? 'bg-[#182434] text-cyan-300'
                : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      {busy && (
        <div
          role="status"
          aria-live="polite"
          className="px-4 py-2.5 rounded-lg border border-slate-700 bg-[#101721] text-xs text-slate-300"
        >
          {busy.kind === 'test' ? 'Menguji' : 'Menjalankan kueri'} <span className="font-mono">{busy.id}</span>
          … {busyElapsedMs} detik
          {busy.id === 'gdelt_doc' &&
            ' · GDELT membatasi 1 permintaan/5 detik dan respons normal 10–20 detik.'}
        </div>
      )}

      {feedback && (
        <div
          role={feedback.tone === 'error' ? 'alert' : 'status'}
          className={`px-4 py-2.5 rounded-lg border text-xs ${
            feedback.tone === 'error'
              ? 'border-rose-800/60 bg-rose-950/30 text-rose-200'
              : 'border-cyan-800/60 bg-cyan-950/25 text-cyan-200'
          }`}
        >
          {feedback.text}
        </div>
      )}

      {/* Mobile: card list (tables are unusable on narrow screens) */}
      <div className="md:hidden space-y-3">
        {filtered.map((c) => {
          const health = healthMap[c.id];
          const isBusy = busy?.id === c.id;
          return (
            <div
              key={c.id}
              className="rounded-xl border border-slate-800 bg-[#101721] p-3.5 space-y-2.5"
            >
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="text-sm font-semibold text-slate-100">{c.name}</span>
                    {c.experimental && (
                      <span className="text-[10px] text-amber-300">· Eksperimental</span>
                    )}
                  </div>
                  <p className="text-xs text-slate-400 mt-1">{c.description}</p>
                </div>
                <span
                  className={`shrink-0 text-[10px] px-1.5 py-0.5 rounded border ${
                    c.enabled
                      ? 'text-emerald-300 border-emerald-900/60 bg-emerald-950/30'
                      : 'text-rose-300 border-rose-900/60 bg-rose-950/30'
                  }`}
                >
                  {c.enabled ? 'Aktif' : 'Nonaktif'}
                </span>
              </div>

              <div className="grid grid-cols-2 gap-2 text-[11px]">
                <div>
                  <div className="text-slate-500">Akses</div>
                  <div className="text-slate-200">{AUTH_CLASS_LABELS[c.authClass]}</div>
                </div>
                <div>
                  <div className="text-slate-500">Batas laju</div>
                  <div className="text-slate-200 tabular-nums">
                    {c.rateLimit.requestsPerMinute}/mnt
                  </div>
                </div>
              </div>

              <div className="text-[11px]">
                {health ? (
                  <span className={health.ok ? 'text-emerald-400' : 'text-rose-400'}>
                    {health.ok ? `Sehat · ${health.latencyMs} ms` : 'Gangguan'}
                    {!health.ok && health.message ? ` — ${health.message}` : ''}
                  </span>
                ) : (
                  <span className="text-slate-400">
                    {c.enabled ? 'Siap · belum diuji' : 'Nonaktif'}
                  </span>
                )}
              </div>

              <div className="flex items-center gap-2 pt-0.5">
                <button
                  type="button"
                  disabled={isBusy || !c.enabled}
                  onClick={() => handleTest(c.id)}
                  className="flex-1 inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg border border-slate-700 bg-[#151E2A] text-xs text-slate-200 disabled:opacity-40 min-h-10"
                >
                  <Activity className="w-3.5 h-3.5 text-cyan-400" />
                  <span>{isBusy && busy.kind === 'test' ? `Uji… ${busyElapsedMs}s` : 'Uji'}</span>
                </button>
                <button
                  type="button"
                  disabled={isBusy || !c.enabled}
                  onClick={() => handleQuickExecute(c)}
                  className="flex-1 inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg bg-cyan-600 text-xs font-medium text-white disabled:opacity-40 min-h-10"
                >
                  <Play className="w-3.5 h-3.5" />
                  <span>
                    {isBusy && busy.kind === 'execute' ? `Kueri… ${busyElapsedMs}s` : 'Kueri'}
                  </span>
                </button>
              </div>
            </div>
          );
        })}
      </div>

      {/* High-Density Connector Table (desktop) */}
      <div className="hidden md:block border border-slate-800 rounded-xl bg-[#101721] overflow-x-auto">
        <table className="w-full text-left border-collapse text-xs">
          <thead>
            <tr className="border-b border-slate-800 bg-[#141D28] text-slate-400">
              <th className="py-2.5 px-4 font-medium">Sumber Data</th>
              <th className="py-2.5 px-4 font-medium w-44">Akses</th>
              <th className="py-2.5 px-4 font-medium w-48">Kuota &amp; Batas Laju</th>
              <th className="py-2.5 px-4 font-medium w-48">Status Kesehatan</th>
              <th className="py-2.5 px-4 font-medium text-right w-40">Aksi</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-800/70">
            {filtered.map((c) => {
              const health = healthMap[c.id];
              const rateRatio = Math.min(100, Math.round((c.rateLimit.requestsPerMinute / 60) * 100));
              return (
                <tr key={c.id} className="hover:bg-[#141D29] transition-colors">
                  <td className="py-3 px-4 align-top">
                    <div className="flex items-center gap-2">
                      <span className="font-semibold text-slate-100">{c.name}</span>
                      {c.experimental && (
                        <span className="text-[11px] text-amber-300">· Eksperimental</span>
                      )}
                    </div>
                    <p className="text-xs text-slate-400 mt-0.5 max-w-md">{c.description}</p>
                    <div className="flex items-center gap-3 mt-1 text-[11px] text-slate-500">
                      <span>{c.usageLimitations}</span>
                      <a
                        href={c.docsUrl}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex items-center gap-0.5 text-slate-400 hover:text-cyan-300"
                      >
                        <span>Dok</span>
                        <ExternalLink className="w-3 h-3" />
                      </a>
                      <a
                        href={c.tosUrl}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex items-center gap-0.5 text-slate-400 hover:text-cyan-300"
                      >
                        <span>ToS</span>
                        <ExternalLink className="w-3 h-3" />
                      </a>
                    </div>
                  </td>

                  <td className="py-3 px-4 align-top">
                    <div
                      className={`text-xs font-medium ${
                        c.authClass === 'FREE_NO_AUTH'
                          ? 'text-emerald-300'
                          : c.authClass === 'FREE_WITH_API_KEY'
                            ? 'text-sky-300'
                            : 'text-amber-300'
                      }`}
                    >
                      {AUTH_CLASS_LABELS[c.authClass]}
                    </div>
                    <div className="text-[11px] text-slate-500 mt-0.5">{c.authRequirement}</div>
                  </td>

                  <td className="py-3 px-4 align-top">
                    <div className="text-xs text-slate-200 tabular-nums">
                      {c.rateLimit.requestsPerMinute} permintaan/mnt
                    </div>
                    <div className="w-28 h-1.5 bg-slate-800 rounded-full overflow-hidden my-1.5">
                      <div
                        className="h-full bg-cyan-500/80 rounded-full"
                        style={{ width: `${Math.max(12, rateRatio)}%` }}
                      />
                    </div>
                    <div className="text-[11px] text-slate-500">{c.rateLimit.dailyQuotaLabel}</div>
                  </td>

                  <td className="py-3 px-4 align-top">
                    {health ? (
                      <div className="space-y-0.5">
                        <div
                          className={`inline-flex items-center gap-1.5 text-xs font-medium ${
                            health.ok ? 'text-emerald-400' : 'text-rose-400'
                          }`}
                        >
                          <span
                            className={`w-2 h-2 rounded-full ${
                              health.ok ? 'bg-emerald-400' : 'bg-rose-400'
                            }`}
                          />
                          <span className="tabular-nums">
                            {health.ok ? `Sehat (${health.latencyMs} ms)` : 'Gangguan'}
                          </span>
                        </div>
                        <div className="text-[11px] text-slate-500 tabular-nums">
                          Dicek {formatTimestamp(health.checkedAt)}
                        </div>
                      </div>
                    ) : (
                      <div className="inline-flex items-center gap-1.5 text-xs text-slate-400">
                        <span
                          className={`w-2 h-2 rounded-full ${
                            c.enabled ? 'bg-slate-500' : 'bg-rose-500/70'
                          }`}
                        />
                        <span>{c.enabled ? 'Siap · belum diuji' : 'Nonaktif'}</span>
                      </div>
                    )}
                  </td>

                  <td className="py-3 px-4 align-top text-right">
                    <div className="inline-flex items-center gap-1.5">
                      <button
                        type="button"
                        disabled={busy?.id === c.id || !c.enabled}
                        onClick={() => handleTest(c.id)}
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md border border-slate-700 bg-[#151E2A] text-xs text-slate-200 hover:bg-slate-800 disabled:opacity-40"
                      >
                        <Activity className="w-3.5 h-3.5 text-cyan-400" />
                        <span>
                          {busy?.id === c.id && busy.kind === 'test' ? `${busyElapsedMs}s` : 'Uji'}
                        </span>
                      </button>
                      <button
                        type="button"
                        disabled={busy?.id === c.id || !c.enabled}
                        onClick={() => handleQuickExecute(c)}
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-cyan-600 hover:bg-cyan-500 text-xs font-medium text-white disabled:opacity-40"
                      >
                        <Play className="w-3.5 h-3.5" />
                        <span>
                          {busy?.id === c.id && busy.kind === 'execute'
                            ? `Kueri… ${busyElapsedMs}s`
                            : 'Kueri'}
                        </span>
                      </button>
                    </div>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}
