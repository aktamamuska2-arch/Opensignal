'use client';

import React, { useMemo, useState } from 'react';
import {
  CheckCircle2,
  ChevronRight,
  Circle,
  Loader2,
  Pause,
  Play,
  Square,
} from 'lucide-react';
import { useAuth } from './AuthContext';
import { AgentCard } from './AgentCard';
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
    { id: 1, title: 'Perencanaan Recon' },
    { id: 2, title: 'Akuisisi Data' },
    { id: 3, title: 'Normalisasi Bukti' },
    { id: 4, title: 'Analisis Analyst' },
    { id: 5, title: 'Audit Independen' },
    { id: 6, title: 'Tindak Lanjut Celah' },
    { id: 7, title: 'Laporan Intelijen' },
  ];

  const { agentRuns } = bundle;

  const latestRunByRole = useMemo(() => {
    const sorted = [...agentRuns].sort((a, b) => b.start_time.localeCompare(a.start_time));
    const map: Partial<Record<AgentRole, (typeof agentRuns)[0]>> = {};
    for (const run of sorted) {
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

  const uniqueModelsCount = useMemo(
    () => new Set(agents.map((a) => a.model)).size,
    [agents]
  );

  // Infer completed phase count from existing agent runs when idle
  const inferredCompletedCount = useMemo(() => {
    if (activePhase) return activePhase.phase - 1;
    if (latestRunByRole.auditor?.execution_status === 'COMPLETED') return 7;
    if (latestRunByRole.analyst?.execution_status === 'COMPLETED') return 4;
    if (latestRunByRole.recon?.execution_status === 'COMPLETED') return 2;
    return 0;
  }, [activePhase, latestRunByRole]);

  const handleRunOrchestrator = async () => {
    setRunning(true);
    setPaused(false);
    setLiveStatusMsg('Memulai orkestrasi 7 fase...');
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
    try {
      const res = await authFetch(`/api/investigations/${bundle.investigation.id}/control`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.error || `Aksi ${action} gagal (${res.status}).`);
      }
      if (action === 'pause') setPaused(true);
      if (action === 'resume') setPaused(false);
      if (action === 'cancel') {
        setRunning(false);
        setPaused(false);
      }
    } catch (err) {
      setLiveStatusMsg(err instanceof Error ? err.message : 'Gagal mengirim kontrol eksekusi.');
    }
  };

  return (
    <div className="p-4 md:p-6 max-w-7xl mx-auto space-y-5 md:space-y-6 h-full overflow-y-auto">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-bold text-slate-100">Pusat Kontrol 3 Agen Groq</h1>
          <p className="text-xs text-slate-400 mt-0.5">
            Orkestrator 7 fase terikat batas putaran yang memisahkan perencanaan, analisis bukti, dan audit independen.
            {uniqueModelsCount === 1 && agents[0]
              ? ` Saat ini ketiga agen memakai model ${agents[0].model} (dapat dibedakan di Pengaturan).`
              : ` Strategi multi-model aktif (${agents.map((a) => `${a.role}: ${a.model}`).join(' · ')}).`}
          </p>
        </div>

        <button
          type="button"
          onClick={onNavigateSettings}
          className="px-3 py-1.5 text-xs font-medium rounded-lg border border-slate-700 bg-[#141D28] text-slate-200 hover:bg-slate-800"
        >
          Konfigurasi Model &amp; Kunci
        </button>
      </div>

      {/* Living Connected 7-Phase Pipeline */}
      <div className="bg-[#101721] border border-slate-800 rounded-xl p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-sm font-semibold text-slate-100">
            Pipeline Orkestrasi 7 Fase
          </h2>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={running}
              onClick={handleRunOrchestrator}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-cyan-600 hover:bg-cyan-500 text-xs font-semibold text-white disabled:opacity-40"
            >
              <Play className="w-3.5 h-3.5" />
              <span>{running ? 'Orkestrasi berjalan...' : 'Jalankan Orkestrasi'}</span>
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

        {/* Connected phase flow with status icons and arrows */}
        <div className="flex flex-wrap items-center gap-1.5 pb-1">
          {phases.map((p, idx) => {
            const isCurrent = running && activePhase?.phase === p.id;
            const isDone = p.id <= inferredCompletedCount;
            return (
              <React.Fragment key={p.id}>
                <div
                  className={`flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border text-[11px] whitespace-nowrap shrink-0 transition-colors ${
                    isCurrent
                      ? 'border-cyan-500 bg-cyan-950/35 text-cyan-200 font-semibold'
                      : isDone
                        ? 'border-emerald-800/70 bg-emerald-950/20 text-emerald-300'
                        : 'border-slate-800 bg-[#0B1017] text-slate-400'
                  }`}
                >
                  {isCurrent ? (
                    <Loader2 className="w-3.5 h-3.5 text-cyan-400 animate-spin shrink-0" />
                  ) : isDone ? (
                    <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                  ) : (
                    <Circle className="w-3 h-3 text-slate-600 shrink-0" />
                  )}
                  <span>
                    {p.id}. {p.title}
                  </span>
                </div>
                {idx < phases.length - 1 && (
                  <ChevronRight className="w-3.5 h-3.5 text-slate-600 shrink-0" />
                )}
              </React.Fragment>
            );
          })}
        </div>

        {liveStatusMsg && (
          <div className="text-xs text-cyan-300">{liveStatusMsg}</div>
        )}
      </div>

      {/* 3 Distinct Agent Cards */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4 items-start">
        {agents.map((ag) => (
          <AgentCard
            key={ag.role}
            variant="summary"
            agent={ag}
            latestRun={latestRunByRole[ag.role]}
            sessionTokens={tokenTotalsByRole[ag.role]}
          />
        ))}
      </div>
    </div>
  );
}
