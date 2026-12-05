'use client';

import React, { useMemo, useState } from 'react';
import { Activity, ExternalLink, Play, Shield } from 'lucide-react';
import { useAuth } from './AuthContext';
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
    Record<string, { ok: boolean; status: string; message: string; latencyMs: number }>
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
      setHealthMap((prev) => ({ ...prev, [connectorId]: data }));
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
        `[${connector.name}] ${data.status}: ${data.rawSummary} (${data.executionTimeMs}ms)`
      );
      await onRefreshBundle();
    } finally {
      setTestingId(null);
    }
  };

  const authBadgeStyle = (cls: ConnectorAuthClass) => {
    if (cls === 'FREE_NO_AUTH') return 'text-teal-300 border-teal-800/70 bg-teal-950/30';
    if (cls === 'FREE_WITH_API_KEY') return 'text-sky-300 border-sky-800/70 bg-sky-950/30';
    if (cls === 'PAID_OR_RESTRICTED') return 'text-amber-300 border-amber-800/70 bg-amber-950/30';
    return 'text-slate-300 border-slate-700 bg-slate-900';
  };

  return (
    <div className="p-6 max-w-7xl mx-auto space-y-5 h-full overflow-y-auto">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-bold text-slate-100">
            Manajer Sumber & Konektor OSINT
          </h1>
          <p className="text-xs text-slate-400 mt-0.5">
            Prioritas konektor bebas-daftar (FREE_NO_AUTH) di sisi server dengan pembatasan laju, cache TTL, proteksi SSRF, dan kepatuhan ToS.
          </p>
        </div>

        <div className="flex items-center gap-2">
          <input
            aria-label="Target uji konektor cepat"
            value={quickExecTarget}
            onChange={(e) => setQuickExecTarget(e.target.value)}
            placeholder="Target uji (mis. example.org)"
            className="bg-[#101721] border border-slate-800 rounded-lg px-3 py-1.5 text-xs font-mono text-slate-100 w-56 focus:outline-none focus:border-cyan-500"
          />
        </div>
      </div>

      {/* Auth Class Filter Tabs */}
      <div className="flex flex-wrap items-center gap-1 p-1 bg-[#101721] border border-slate-800 rounded-lg w-fit">
        {(
          [
            ['ALL', 'Semua Konektor'],
            ['FREE_NO_AUTH', 'Gratis Tanpa Daftar'],
            ['FREE_WITH_API_KEY', 'Gratis dgn API Key'],
            ['PAID_OR_RESTRICTED', 'Berbayar / Terbatas'],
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
        <div className="px-4 py-2.5 rounded-lg border border-cyan-800/60 bg-cyan-950/30 text-xs font-mono text-cyan-200">
          {quickExecOutput}
        </div>
      )}

      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        {filtered.map((c) => {
          const health = healthMap[c.id];
          return (
            <div
              key={c.id}
              className="p-4 rounded-xl border border-slate-800 bg-[#101721] flex flex-col justify-between space-y-3"
            >
              <div className="space-y-2">
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <div className="text-sm font-semibold text-slate-100 flex items-center gap-2">
                      <span>{c.name}</span>
                      {c.experimental && (
                        <span className="text-[10px] font-mono text-amber-300 border border-amber-800/70 px-1.5 py-0.5 rounded">
                          Eksperimental
                        </span>
                      )}
                    </div>
                    <div className="text-[11px] font-mono text-slate-500 mt-0.5">
                      {c.id} · {c.method} · {c.category}
                    </div>
                  </div>
                  <span
                    className={`text-[10px] font-mono px-2 py-0.5 rounded border whitespace-nowrap ${authBadgeStyle(
                      c.authClass
                    )}`}
                  >
                    {c.authClass}
                  </span>
                </div>

                <p className="text-xs text-slate-300 leading-relaxed">{c.description}</p>

                <div className="text-[11px] text-slate-400 bg-[#0A0F15] border border-slate-800/80 rounded p-2.5 space-y-1">
                  <div className="flex justify-between gap-2">
                    <span>Autentikasi:</span>
                    <span className="text-slate-200 text-right">{c.authRequirement}</span>
                  </div>
                  <div className="flex justify-between gap-2">
                    <span>Batas Laju & Kuota:</span>
                    <span className="font-mono text-slate-200 text-right">
                      {c.rateLimit.requestsPerMinute}/mnt · {c.rateLimit.dailyQuotaLabel}
                    </span>
                  </div>
                  <div className="text-amber-300/90 pt-1 border-t border-slate-800/70 flex items-start gap-1.5">
                    <Shield className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                    <span>{c.usageLimitations}</span>
                  </div>
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-800/80">
                <div className="flex items-center gap-3 text-[11px]">
                  <a
                    href={c.docsUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1 text-slate-400 hover:text-cyan-300"
                  >
                    <span>Dok</span>
                    <ExternalLink className="w-3 h-3" />
                  </a>
                  <a
                    href={c.tosUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1 text-slate-400 hover:text-cyan-300"
                  >
                    <span>ToS</span>
                    <ExternalLink className="w-3 h-3" />
                  </a>
                  {health && (
                    <span
                      className={`font-mono ${
                        health.ok ? 'text-teal-400' : 'text-rose-400'
                      }`}
                    >
                      {health.ok ? `OK (${health.latencyMs}ms)` : health.message}
                    </span>
                  )}
                </div>

                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={testingId === c.id || !c.enabled}
                    onClick={() => handleTest(c.id)}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-slate-700 bg-[#151E2A] text-xs text-slate-200 hover:bg-slate-800 disabled:opacity-40"
                  >
                    <Activity className="w-3.5 h-3.5 text-cyan-400" />
                    <span>{testingId === c.id ? 'Menguji...' : 'Uji Kesehatan'}</span>
                  </button>
                  <button
                    type="button"
                    disabled={testingId === c.id || !c.enabled}
                    onClick={() => handleQuickExecute(c)}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-cyan-600 hover:bg-cyan-500 text-xs font-medium text-white disabled:opacity-40"
                  >
                    <Play className="w-3.5 h-3.5" />
                    <span>Uji Kueri</span>
                  </button>
                </div>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
