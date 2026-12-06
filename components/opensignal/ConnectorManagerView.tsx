'use client';

import React, { useMemo, useState } from 'react';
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
  const [testingId, setTestingId] = useState<string | null>(null);
  const [quickExecTarget, setQuickExecTarget] = useState('example.org');
  const [quickExecOutput, setQuickExecOutput] = useState<string | null>(null);

  const filtered = useMemo(() => {
    if (authFilter === 'ALL') return connectors;
    return connectors.filter((c) => c.authClass === authFilter);
  }, [connectors, authFilter]);

  const handleTest = async (connectorId: string) => {
    setTestingId(connectorId);
    try {
      const res = await authFetch('/api/connectors', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'test', connectorId }),
      });
      const data = await res.json();
      setHealthMap((prev) => ({
        ...prev,
        [connectorId]: { ...data, checkedAt: new Date().toISOString() },
      }));
    } finally {
      setTestingId(null);
    }
  };

  const handleQuickExecute = async (connector: ConnectorDefinition) => {
    setTestingId(connector.id);
    setQuickExecOutput(null);
    try {
      const params: Record<string, unknown> =
        connector.id === 'gdelt_doc'
          ? { query: quickExecTarget, maxRecords: 5 }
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
      const data = await res.json();
      setQuickExecOutput(
        `${connector.name}: ${data.rawSummary} (${data.executionTimeMs} ms)`
      );
      await onRefreshBundle();
    } finally {
      setTestingId(null);
    }
  };

  return (
    <div className="p-6 max-w-7xl mx-auto space-y-5 h-full overflow-y-auto">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-bold text-slate-100">Sumber Data &amp; Konektor</h1>
          <p className="text-xs text-slate-400 mt-0.5">
            {connectors.length} konektor sisi server dengan validasi DNS/SSRF, batas laju, dan cache TTL.
          </p>
        </div>

        <div className="flex items-center gap-2">
          <label htmlFor="connector-quick-target" className="text-xs text-slate-400">
            Target uji:
          </label>
          <input
            id="connector-quick-target"
            aria-label="Target uji konektor cepat"
            value={quickExecTarget}
            onChange={(e) => setQuickExecTarget(e.target.value)}
            placeholder="example.org"
            className="bg-[#101721] border border-slate-800 rounded-lg px-3 py-1.5 text-xs font-mono text-slate-100 w-52 focus:outline-none focus:border-cyan-500"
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

      {quickExecOutput && (
        <div className="px-4 py-2.5 rounded-lg border border-cyan-800/60 bg-cyan-950/25 text-xs text-cyan-200">
          {quickExecOutput}
        </div>
      )}

      {/* High-Density Connector Table */}
      <div className="border border-slate-800 rounded-xl bg-[#101721] overflow-x-auto">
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
                        disabled={testingId === c.id || !c.enabled}
                        onClick={() => handleTest(c.id)}
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md border border-slate-700 bg-[#151E2A] text-xs text-slate-200 hover:bg-slate-800 disabled:opacity-40"
                      >
                        <Activity className="w-3.5 h-3.5 text-cyan-400" />
                        <span>{testingId === c.id ? '...' : 'Uji'}</span>
                      </button>
                      <button
                        type="button"
                        disabled={testingId === c.id || !c.enabled}
                        onClick={() => handleQuickExecute(c)}
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-cyan-600 hover:bg-cyan-500 text-xs font-medium text-white disabled:opacity-40"
                      >
                        <Play className="w-3.5 h-3.5" />
                        <span>Kueri</span>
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
