'use client';

import React, { useEffect, useMemo, useState } from 'react';
import {
  ChevronLeft,
  ChevronRight,
  GitBranch,
  History,
  Pause,
  Play,
  RotateCcw,
} from 'lucide-react';
import { useAuth } from './AuthContext';
import { ExecutionStateIndicator } from './StatusBadge';
import type { InvestigationBundle } from '@/lib/db/types';
import type { ExecutionEventRecord, ExecutionState } from '@/lib/opensignal/types';

interface ReconstructedTask {
  taskId: string;
  blueprintNodeId: string | null;
  label: string;
  nodeType: string;
  status: ExecutionState;
  attempt: number;
  outputPreview: string | null;
  errorMessage: string | null;
  executionMs: number | null;
}

function reconstructClientSide(events: ExecutionEventRecord[], targetSeq: number) {
  const ordered = [...events].filter((e) => e.seq <= targetSeq).sort((a, b) => a.seq - b.seq);
  const taskMap = new Map<string, ReconstructedTask>();
  let runStatus: ExecutionState = 'IDLE';
  let currentRound = 1;

  for (const ev of ordered) {
    const p = ev.payload || {};
    if (ev.event_type === 'RUN_STARTED') runStatus = 'RUNNING';
    else if (ev.event_type === 'RUN_PAUSED') runStatus = 'PAUSED';
    else if (ev.event_type === 'RUN_RESUMED') runStatus = 'RUNNING';
    else if (ev.event_type === 'RUN_CANCELLED') runStatus = 'CANCELLED';
    else if (ev.event_type === 'RUN_COMPLETED') runStatus = 'COMPLETED';
    else if (ev.event_type === 'RUN_FAILED') runStatus = 'FAILED';
    else if (ev.event_type === 'ROUND_STARTED' && typeof p.round === 'number') {
      currentRound = p.round;
    } else if (ev.event_type === 'PROPOSAL_CREATED') {
      runStatus = 'AWAITING_APPROVAL';
    }

    if (ev.task_id) {
      const existing = taskMap.get(ev.task_id) ?? {
        taskId: ev.task_id,
        blueprintNodeId: ev.blueprint_node_id,
        label: String(p.label || ev.blueprint_node_id || ev.task_id),
        nodeType: String(p.nodeType || 'unknown'),
        status: 'QUEUED' as ExecutionState,
        attempt: 1,
        outputPreview: null,
        errorMessage: null,
        executionMs: null,
      };

      if (ev.event_type === 'TASK_SCHEDULED') {
        existing.status = 'QUEUED';
      } else if (ev.event_type === 'TASK_STARTED') {
        existing.status = 'RUNNING';
        if (typeof p.attempt === 'number') existing.attempt = p.attempt;
      } else if (ev.event_type === 'TASK_RETRIED') {
        existing.status = 'RUNNING';
        if (typeof p.attempt === 'number') existing.attempt = p.attempt;
        existing.errorMessage = null;
      } else if (ev.event_type === 'TASK_COMPLETED') {
        existing.status = (p.status as ExecutionState) || 'COMPLETED';
        existing.outputPreview = p.outputPreview ? String(p.outputPreview) : existing.outputPreview;
        existing.errorMessage = p.error ? String(p.error) : null;
        if (typeof p.executionMs === 'number') existing.executionMs = p.executionMs;
      } else if (ev.event_type === 'TASK_FAILED') {
        existing.status = 'FAILED';
        existing.errorMessage = p.error ? String(p.error) : 'Gagal';
        if (typeof p.executionMs === 'number') existing.executionMs = p.executionMs;
      } else if (ev.event_type === 'TASK_SKIPPED') {
        existing.status = 'SKIPPED';
      }

      taskMap.set(ev.task_id, existing);
    }
  }

  return {
    runStatus,
    currentRound,
    tasks: Array.from(taskMap.values()),
    appliedEventsCount: ordered.length,
  };
}

export function ReplayView({
  bundle,
  selectedRunId,
  onSelectRunId,
  onForkedRun,
  onRefreshBundle,
}: {
  bundle: InvestigationBundle;
  selectedRunId: string | null;
  onSelectRunId: (runId: string) => void;
  onForkedRun: (newRunId: string) => void;
  onRefreshBundle: () => Promise<void>;
}) {
  const { authFetch } = useAuth();
  const runs = bundle.runs ?? [];
  const effectiveRunId = selectedRunId || runs[0]?.id || null;

  const [events, setEvents] = useState<ExecutionEventRecord[]>([]);
  const [cursorSeq, setCursorSeq] = useState<number>(0);
  const [autoPlaying, setAutoPlaying] = useState(false);
  const [forking, setForking] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    if (!effectiveRunId) return;
    let active = true;
    (async () => {
      const res = await authFetch(
        `/api/investigations/${bundle.investigation.id}/runs/${effectiveRunId}/events`
      );
      if (!active || !res.ok) return;
      const data = await res.json();
      if (!active) return;
      const evs: ExecutionEventRecord[] = Array.isArray(data.events) ? data.events : [];
      setEvents(evs);
      setCursorSeq(evs.length > 0 ? evs[evs.length - 1].seq : 0);
    })();
    return () => {
      active = false;
    };
  }, [effectiveRunId, authFetch, bundle.investigation.id]);

  const activeEvents = useMemo(
    () => (effectiveRunId ? events : []),
    [effectiveRunId, events]
  );
  const maxSeq = useMemo(
    () => activeEvents.reduce((m, e) => Math.max(m, e.seq), 0),
    [activeEvents]
  );

  useEffect(() => {
    if (!autoPlaying) return;
    const timer = setTimeout(() => {
      if (cursorSeq >= maxSeq) {
        setAutoPlaying(false);
        return;
      }
      const next = Math.min(maxSeq, cursorSeq + 1);
      setCursorSeq(next);
      if (next >= maxSeq) {
        setAutoPlaying(false);
      }
    }, 550);
    return () => clearTimeout(timer);
  }, [autoPlaying, cursorSeq, maxSeq]);

  const snapshot = useMemo(
    () => reconstructClientSide(activeEvents, cursorSeq),
    [activeEvents, cursorSeq]
  );

  const handleForkAtPoint = async () => {
    if (!effectiveRunId) return;
    setForking(true);
    setNotice(null);
    try {
      const res = await authFetch(
        `/api/investigations/${bundle.investigation.id}/runs/${effectiveRunId}/fork`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ afterEventSeq: cursorSeq }),
        }
      );
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Gagal melakukan fork.');
      await onRefreshBundle();
      onForkedRun(data.forkedRun.id);
    } catch (err) {
      setNotice(err instanceof Error ? err.message : 'Gagal melakukan fork.');
    } finally {
      setForking(false);
    }
  };

  return (
    <div className="h-full flex flex-col bg-[#090D12] overflow-hidden">
      {/* Replay Scrubber Header */}
      <div className="px-4 py-2.5 border-b border-slate-800 bg-[#0E141C] flex flex-wrap items-center justify-between gap-3 shrink-0">
        <div className="flex flex-wrap items-center gap-3">
          <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-200">
            <History className="w-4 h-4 text-cyan-400" />
            <span>Replay Kronologis</span>
          </div>

          <select
            aria-label="Pilih Run untuk Replay"
            value={effectiveRunId || ''}
            onChange={(e) => onSelectRunId(e.target.value)}
            className="bg-[#141D28] border border-slate-800 rounded px-2.5 py-1 text-xs font-mono text-slate-100"
          >
            {runs.length === 0 ? (
              <option value="">Belum ada run eksekusi</option>
            ) : (
              runs.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.id} · {r.status}
                </option>
              ))
            )}
          </select>

          <ExecutionStateIndicator state={snapshot.runStatus} />
          <span className="text-xs font-mono text-slate-400 tabular-nums">
            Seq {cursorSeq}/{maxSeq} · Putaran {snapshot.currentRound}
          </span>
        </div>

        <div className="flex items-center gap-1.5">
          <button
            type="button"
            disabled={maxSeq === 0}
            onClick={() => {
              setAutoPlaying(false);
              setCursorSeq(0);
            }}
            className="p-1.5 rounded border border-slate-800 text-slate-300 hover:bg-slate-800 disabled:opacity-40"
            aria-label="Reset Replay"
          >
            <RotateCcw className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            disabled={cursorSeq <= 0}
            onClick={() => {
              setAutoPlaying(false);
              setCursorSeq((s) => Math.max(0, s - 1));
            }}
            className="p-1.5 rounded border border-slate-800 text-slate-300 hover:bg-slate-800 disabled:opacity-40"
            aria-label="Langkah Mundur"
          >
            <ChevronLeft className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            disabled={maxSeq === 0}
            onClick={() => {
              if (cursorSeq >= maxSeq) setCursorSeq(0);
              setAutoPlaying((p) => !p);
            }}
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-cyan-800 bg-cyan-950/30 text-xs text-cyan-200 disabled:opacity-40"
          >
            {autoPlaying ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
            <span>{autoPlaying ? 'Jeda' : 'Putar'}</span>
          </button>
          <button
            type="button"
            disabled={cursorSeq >= maxSeq}
            onClick={() => {
              setAutoPlaying(false);
              setCursorSeq((s) => Math.min(maxSeq, s + 1));
            }}
            className="p-1.5 rounded border border-slate-800 text-slate-300 hover:bg-slate-800 disabled:opacity-40"
            aria-label="Langkah Maju"
          >
            <ChevronRight className="w-3.5 h-3.5" />
          </button>

          <button
            type="button"
            disabled={!effectiveRunId || forking}
            onClick={handleForkAtPoint}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 ml-2 rounded bg-teal-600 hover:bg-teal-500 text-xs font-semibold text-white disabled:opacity-40"
          >
            <GitBranch className="w-3.5 h-3.5" />
            <span>{forking ? 'Membuat Fork...' : `Fork dari Titik Ini (seq #${cursorSeq})`}</span>
          </button>
        </div>
      </div>

      {/* Range Slider */}
      {maxSeq > 0 && (
        <div className="px-4 py-2 border-b border-slate-800 bg-[#0B1017] flex items-center gap-3 shrink-0">
          <span className="text-[11px] font-mono text-slate-500">seq 0</span>
          <input
            aria-label="Scrubber linimasa replay"
            type="range"
            min={0}
            max={maxSeq}
            value={cursorSeq}
            onChange={(e) => {
              setAutoPlaying(false);
              setCursorSeq(Number(e.target.value));
            }}
            className="flex-1 accent-cyan-500"
          />
          <span className="text-[11px] font-mono text-slate-500">seq {maxSeq}</span>
        </div>
      )}

      {notice && (
        <div className="px-4 py-1.5 bg-rose-950/50 border-b border-rose-900/60 text-xs text-rose-200">
          {notice}
        </div>
      )}

      {/* Split: Event Timeline + Reconstructed Task State */}
      <div className="flex-1 min-h-0 grid grid-cols-1 lg:grid-cols-2 overflow-hidden">
        <div className="border-r border-slate-800 overflow-y-auto p-4 space-y-2">
          <h2 className="text-xs font-semibold text-slate-300 mb-2">
            Log Event Append-Only ({events.length} event)
          </h2>
          {events.length === 0 ? (
            <div className="text-xs text-slate-500">
              Belum ada event eksekusi untuk run ini. Jalankan LangGraph pada tab Investigasi Langsung terlebih dahulu.
            </div>
          ) : (
            events.map((ev) => {
              const active = ev.seq <= cursorSeq;
              const isCursor = ev.seq === cursorSeq;
              return (
                <button
                  key={ev.id}
                  type="button"
                  onClick={() => {
                    setAutoPlaying(false);
                    setCursorSeq(ev.seq);
                  }}
                  className={`w-full text-left p-2.5 rounded-lg border text-xs transition-colors ${
                    isCursor
                      ? 'border-cyan-500 bg-cyan-950/35 text-slate-100'
                      : active
                        ? 'border-slate-800 bg-[#111822] text-slate-200'
                        : 'border-slate-900 bg-[#0B0F16] text-slate-500 opacity-60'
                  }`}
                >
                  <div className="flex items-center justify-between font-mono text-[11px]">
                    <span>
                      <span className="text-cyan-400">#{ev.seq}</span> · {ev.event_type}
                    </span>
                    <span className="text-slate-500">{ev.created_at.slice(11, 19)}</span>
                  </div>
                  {ev.blueprint_node_id && (
                    <div className="text-[11px] font-mono text-slate-400 mt-0.5">
                      Simpul: {ev.blueprint_node_id}
                    </div>
                  )}
                </button>
              );
            })
          )}
        </div>

        <div className="overflow-y-auto p-4 space-y-3">
          <h2 className="text-xs font-semibold text-slate-300">
            Status Tugas Terekonstruksi pada seq #{cursorSeq}
          </h2>
          {snapshot.tasks.length === 0 ? (
            <div className="text-xs text-slate-500">
              Belum ada tugas terjadwal pada titik sekuens ini.
            </div>
          ) : (
            <div className="space-y-2">
              {snapshot.tasks.map((t) => (
                <div
                  key={t.taskId}
                  className="p-3 rounded-lg border border-slate-800 bg-[#111822] space-y-1.5"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-slate-100">{t.label}</span>
                    <ExecutionStateIndicator state={t.status} compact />
                  </div>
                  <div className="text-[11px] font-mono text-slate-400">
                    {t.nodeType} · Percobaan #{t.attempt}
                    {t.executionMs !== null ? ` · ${t.executionMs}ms` : ''}
                  </div>
                  {t.outputPreview && (
                    <div className="text-xs text-slate-300 bg-[#0A0F15] border border-slate-800 rounded p-2">
                      {t.outputPreview}
                    </div>
                  )}
                  {t.errorMessage && (
                    <div className="text-xs text-rose-300 bg-rose-950/30 border border-rose-900/50 rounded p-2">
                      {t.errorMessage}
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
