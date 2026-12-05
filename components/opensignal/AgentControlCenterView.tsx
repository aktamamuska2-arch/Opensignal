'use client';

import React, { useMemo, useState } from 'react';
import { Bot, Pause, Play, Search, ShieldCheck, Square } from 'lucide-react';
import { useAuth } from './AuthContext';
import { ExecutionStateIndicator } from './StatusBadge';
import type { InvestigationBundle } from '@/lib/db/types';
import type { AgentConfigStatus, AgentRole } from '@/lib/opensignal/types';

export function AgentControlCenterView({
  bundle,
  agents,
  onRefreshBundle,
  onNavigateSettings,
}: {
  bundle: InvestigationBundle;
  agents: AgentConfigStatus[];
  onRefreshBundle: () => Promise<void>;
  onNavigateSettings: () => void;
}) {
  const { authFetch } = useAuth();
  const [targetQuery, setTargetQuery] = useState(bundle.investigation.objective);
  const [running, setRunning] = useState(false);
  const [paused, setPaused] = useState(false);
  const [activePhase, setActivePhase] = useState<{ phase: number; label: string } | null>(
    null
  );
  const [liveStatusMsg, setLiveStatusMsg] = useState<string | null>(null);

  const phases = [
    { id: 1, title: 'Fase 1: Perencanaan Recon' },
    { id: 2, title: 'Fase 2: Akuisisi Data' },
    { id: 3, title: 'Fase 3: Normalisasi Bukti' },
    { id: 4, title: 'Fase 4: Analisis Analyst' },
    { id: 5, title: 'Fase 5: Audit Independen' },
    { id: 6, title: 'Fase 6: Celah (Maks 3 Putaran)' },
    { id: 7, title: 'Fase 7: Laporan Intelijen' },
  ];

  const { agentRuns } = bundle;

  const latestRunByRole = useMemo(() => {
    const map: Partial<Record<AgentRole, (typeof agentRuns)[0]>> = {};
    for (const run of agentRuns) {
      if (!map[run.agent_role]) map[run.agent_role] = run;
    }
    return map;
  }, [agentRuns]);

  const tokenTotalsByRole = useMemo(() => {
    const map: Record<AgentRole, number> = { recon: 0, analyst: 0, auditor: 0 };
    for (const run of agentRuns) {
      map[run.agent_role] += run.token_usage?.total_tokens || 0;
    }
    return map;
  }, [agentRuns]);

  const handleRunOrchestrator = async () => {
    setRunning(true);
    setPaused(false);
    setLiveStatusMsg('Memulai orkestrasi multi-agen 7 fase...');
    try {
      const res = await authFetch(`/api/investigations/${bundle.investigation.id}/run`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mode: 'orchestrator', targetQuery }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.error || `Gagal memulai orkestrasi (${res.status}).`);
      }
      if (!res.body) throw new Error('Stream orkestrasi tidak tersedia.');
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const frames = buffer.split('\n\n');
        buffer = frames.pop() || '';
        for (const frame of frames) {
          const eventLine = frame.match(/^event:\s*(.+)$/m)?.[1]?.trim();
          const dataLine = frame.match(/^data:\s*(.+)$/m)?.[1]?.trim();
          if (!eventLine || !dataLine) continue;
          const payload = JSON.parse(dataLine);
          if (eventLine === 'phase') {
            setActivePhase({ phase: payload.phase, label: payload.label });
            setLiveStatusMsg(payload.label);
          } else if (eventLine === 'done') {
            setLiveStatusMsg(`Orkestrasi selesai (${payload.status}).`);
          } else if (eventLine === 'error') {
            setLiveStatusMsg(`Galat: ${payload.message}`);
          }
        }
      }
      await onRefreshBundle();
    } catch (err) {
      setLiveStatusMsg(err instanceof Error ? err.message : 'Orkestrasi gagal.');
    } finally {
      setRunning(false);
      setPaused(false);
    }
  };

  const handleControl = async (action: 'pause' | 'resume' | 'cancel') => {
    await authFetch(`/api/investigations/${bundle.investigation.id}/control`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action }),
    });
    if (action === 'pause') setPaused(true);
    if (action === 'resume') setPaused(false);
    if (action === 'cancel') {
      setRunning(false);
      setPaused(false);
    }
  };

  return (
    <div className="p-6 max-w-7xl mx-auto space-y-6 h-full overflow-y-auto">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-bold text-slate-100">
            Pusat Kontrol 3 Agen AI Groq
          </h1>
          <p className="text-xs text-slate-400 mt-0.5">
            Pemantauan simultan Agen Recon, Agen Analyst, dan Agen Auditor dengan orkestrator 7 fase terikat batas putaran.
          </p>
        </div>

        <button
          type="button"
          onClick={onNavigateSettings}
          className="px-3 py-1.5 text-xs font-medium rounded-lg border border-slate-700 bg-[#141D28] text-slate-200 hover:bg-slate-800"
        >
          Konfigurasi 3 API Groq
        </button>
      </div>

      {/* 7-Phase Orchestrator Panel */}
      <div className="bg-[#101721] border border-slate-800 rounded-xl p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-sm font-semibold text-slate-100">
              Orkestrator Multi-Agen 7 Fase
            </h2>
            <p className="text-xs text-slate-400">
              Recon merencanakan → Backend mengeksekusi konektor → Normalisasi → Analyst menafsirkan → Auditor menguji silang → Celah (maks 3 putaran) → Laporan.
            </p>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={running}
              onClick={handleRunOrchestrator}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-cyan-600 hover:bg-cyan-500 text-xs font-semibold text-white disabled:opacity-40"
            >
              <Play className="w-3.5 h-3.5" />
              <span>{running ? 'Orkestrasi Berjalan...' : 'Jalankan Orkestrasi 7-Fase'}</span>
            </button>
            {running && (
              <>
                <button
                  type="button"
                  onClick={() => handleControl(paused ? 'resume' : 'pause')}
                  className="inline-flex items-center gap-1 px-3 py-2 rounded-lg border border-amber-700 bg-amber-950/40 text-xs text-amber-300"
                >
                  <Pause className="w-3.5 h-3.5" />
                  <span>{paused ? 'Lanjutkan' : 'Jeda'}</span>
                </button>
                <button
                  type="button"
                  onClick={() => handleControl('cancel')}
                  className="inline-flex items-center gap-1 px-3 py-2 rounded-lg border border-rose-700 bg-rose-950/40 text-xs text-rose-300"
                >
                  <Square className="w-3.5 h-3.5" />
                  <span>Batalkan</span>
                </button>
              </>
            )}
          </div>
        </div>

        <input
          aria-label="Objektif atau target orkestrasi"
          value={targetQuery}
          onChange={(e) => setTargetQuery(e.target.value)}
          placeholder="Masukkan domain (mis. example.org) atau topik riset..."
          className="w-full bg-[#141D28] border border-slate-800 rounded-lg px-3 py-2 text-xs text-slate-100 focus:outline-none focus:border-cyan-500"
        />

        <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-7 gap-2">
          {phases.map((p) => {
            const isCurrent = activePhase?.phase === p.id;
            const isDone = activePhase ? activePhase.phase > p.id : false;
            return (
              <div
                key={p.id}
                className={`px-2.5 py-2 rounded border text-[11px] ${
                  isCurrent
                    ? 'border-cyan-500 bg-cyan-950/40 text-cyan-200 font-semibold'
                    : isDone
                      ? 'border-teal-800/70 bg-teal-950/20 text-teal-300'
                      : 'border-slate-800 bg-[#0B1017] text-slate-400'
                }`}
              >
                {p.title}
              </div>
            );
          })}
        </div>

        {liveStatusMsg && (
          <div className="text-xs font-mono text-cyan-300">{liveStatusMsg}</div>
        )}
      </div>

      {/* Simultaneous 3 Agent Cards */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
        {agents.map((ag) => {
          const latest = latestRunByRole[ag.role];
          const Icon =
            ag.role === 'recon'
              ? Search
              : ag.role === 'analyst'
                ? Bot
                : ShieldCheck;

          const toolScope =
            ag.role === 'recon'
              ? 'Izin: Pilih konektor & kueri terarah (backend-validated)'
              : ag.role === 'analyst'
                ? 'Izin: Baca bukti ternormalisasi saja (tanpa internet)'
                : 'Izin: Audit klaim vs bukti mentah & minta tindak lanjut ke Orkestrator';

          return (
            <div
              key={ag.role}
              className="bg-[#101721] border border-slate-800 rounded-xl p-5 flex flex-col justify-between space-y-4"
            >
              <div className="space-y-3">
                <div className="flex items-start justify-between gap-2">
                  <div className="flex items-center gap-2.5">
                    <div className="p-2 rounded-lg bg-[#16202D] text-cyan-400">
                      <Icon className="w-4 h-4" />
                    </div>
                    <div>
                      <div className="text-sm font-semibold text-slate-100">
                        {ag.label}
                      </div>
                      <div className="text-[11px] font-mono text-slate-400">
                        {ag.model}
                      </div>
                    </div>
                  </div>
                  <span
                    className={`text-[11px] font-mono ${
                      ag.connectionStatus === 'CONNECTED'
                        ? 'text-teal-400'
                        : ag.connectionStatus === 'MISSING'
                          ? 'text-amber-400'
                          : ag.connectionStatus === 'INVALID'
                            ? 'text-rose-400'
                            : 'text-sky-400'
                    }`}
                  >
                    {ag.connectionStatus}
                  </span>
                </div>

                <p className="text-xs text-slate-300 leading-relaxed">
                  {ag.responsibility}
                </p>

                <div className="text-[11px] font-mono text-cyan-300/90 bg-[#0A0F15] border border-slate-800 rounded px-2.5 py-1.5">
                  {toolScope}
                </div>

                <div className="border border-slate-800 rounded bg-[#0B1017] p-3 space-y-1.5 text-xs">
                  <div className="flex justify-between">
                    <span className="text-slate-400">Status Eksekusi Terakhir</span>
                    <ExecutionStateIndicator
                      state={latest?.execution_status || 'IDLE'}
                    />
                  </div>
                  <div className="flex justify-between">
                    <span className="text-slate-400">Konsumsi Token Sesi</span>
                    <span className="font-mono tabular-nums text-slate-200">
                      {tokenTotalsByRole[ag.role]} token
                    </span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-slate-400">Tugas / Keluaran</span>
                    <span className="text-slate-200 truncate max-w-[170px]">
                      {latest?.output_reference || '-'}
                    </span>
                  </div>
                </div>

                {latest?.error_message && (
                  <div className="text-xs text-rose-300 bg-rose-950/40 border border-rose-900/60 rounded p-2.5">
                    {latest.error_message}
                  </div>
                )}

                {latest?.output_json && (
                  <div className="space-y-1">
                    <div className="text-[11px] font-medium text-slate-400">
                      Cuplikan Output Terstruktur
                    </div>
                    <pre className="text-[10px] font-mono text-slate-300 bg-[#090D12] border border-slate-800 rounded p-2.5 max-h-36 overflow-auto">
                      {JSON.stringify(latest.output_json, null, 2)}
                    </pre>
                  </div>
                )}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
