'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ReactFlow,
  Background,
  Controls,
  MiniMap,
  ReactFlowProvider,
  type Edge,
  type Node,
  type ReactFlowInstance,
} from '@xyflow/react';
import {
  Check,
  GitBranch,
  History,
  Pause,
  PenTool,
  Play,
  RefreshCw,
  ShieldAlert,
  Sparkles,
  Square,
  XCircle,
} from 'lucide-react';
import { useAuth } from './AuthContext';
import { OsintCustomNode } from './OsintCustomNode';
import { ExecutionStateIndicator } from './StatusBadge';
import { AGENT_IDENTITIES, formatTimestamp } from '@/lib/opensignal/labels';
import type { InvestigationBundle } from '@/lib/db/types';
import type {
  ApprovalDecision,
  AutonomyMode,
  BranchProposalRecord,
  ExecutionEventRecord,
  InvestigationRunRecord,
  RunGuardrails,
  RuntimeTaskRecord,
  WorkflowEdge,
  WorkflowNode,
  WorkflowNodeData,
} from '@/lib/opensignal/types';

interface LiveInvestigationCanvasProps {
  bundle: InvestigationBundle;
  activeRunId: string | null;
  onSelectRunId: (runId: string | null) => void;
  onRefreshBundle: () => Promise<void>;
  onOpenReplay: (runId: string) => void;
  onOpenDesign?: () => void;
}

const nodeTypes = { osintNode: OsintCustomNode };

const PROPOSAL_STATUS_LABELS: Record<string, string> = {
  PENDING: 'Menunggu persetujuan',
  APPROVED_RUN_ONLY: 'Disetujui untuk run ini',
  PROMOTED_TO_WORKFLOW: 'Dipromosikan ke alur',
  REJECTED: 'Ditolak',
};

function LiveInvestigationCanvasInner({
  bundle,
  activeRunId,
  onSelectRunId,
  onRefreshBundle,
  onOpenReplay,
  onOpenDesign,
}: LiveInvestigationCanvasProps) {
  const { authFetch } = useAuth();

  const versions = useMemo(() => bundle.versions ?? [], [bundle.versions]);
  const runs = useMemo(() => bundle.runs ?? [], [bundle.runs]);

  const [manualVersionSelection, setManualVersionSelection] = useState<{
    baseActiveId: string | null;
    versionId: string;
  } | null>(null);
  const selectedVersionId = useMemo(() => {
    const currentActiveId = bundle.investigation.active_version_id ?? null;
    if (
      manualVersionSelection &&
      manualVersionSelection.baseActiveId === currentActiveId &&
      versions.some((v) => v.id === manualVersionSelection.versionId)
    ) {
      return manualVersionSelection.versionId;
    }
    return currentActiveId || versions[0]?.id || '';
  }, [bundle.investigation.active_version_id, manualVersionSelection, versions]);
  const [autonomyMode, setAutonomyMode] = useState<AutonomyMode>('SEMI_AUTONOMOUS');
  const [guardrails, setGuardrails] = useState<RunGuardrails>({
    maxRounds: 5,
    maxConnectorCalls: 24,
    maxTokensBudget: 36000,
    maxParallelTasks: 4,
  });

  const [activeRun, setActiveRun] = useState<InvestigationRunRecord | null>(null);
  const [tasks, setTasks] = useState<RuntimeTaskRecord[]>([]);
  const [events, setEvents] = useState<ExecutionEventRecord[]>([]);
  const [proposals, setProposals] = useState<BranchProposalRecord[]>([]);
  const [runGraphSnapshot, setRunGraphSnapshot] = useState<{
    runId: string;
    nodes: WorkflowNode[] | null;
    edges: WorkflowEdge[] | null;
  } | null>(null);
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);
  const [retryingTaskId, setRetryingTaskId] = useState<string | null>(null);
  const [resolvingProposalId, setResolvingProposalId] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ kind: 'info' | 'error' | 'success'; text: string } | null>(
    null
  );

  const lastSeqRef = useRef<number>(0);
  const canvasWrapRef = useRef<HTMLDivElement | null>(null);
  const rfInstanceRef = useRef<ReactFlowInstance<Node<WorkflowNodeData>, Edge> | null>(null);
  const initialFitDoneRef = useRef(false);

  useEffect(() => {
    const el = canvasWrapRef.current;
    if (!el) return;
    const observer = new ResizeObserver((entries) => {
      const rect = entries[0]?.contentRect;
      if (!rect || rect.width < 200 || rect.height < 200) return;
      if (!initialFitDoneRef.current && rfInstanceRef.current) {
        initialFitDoneRef.current = true;
        requestAnimationFrame(() => {
          rfInstanceRef.current?.fitView({ padding: 0.16, maxZoom: 1.02 });
        });
      }
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const effectiveRunId = activeRunId || runs[0]?.id || null;
  const displayRun =
    effectiveRunId && activeRun?.id === effectiveRunId
      ? activeRun
      : runs.find((r) => r.id === effectiveRunId) ?? null;

  const effectiveNodes =
    effectiveRunId && runGraphSnapshot?.runId === effectiveRunId
      ? runGraphSnapshot.nodes
      : null;
  const effectiveEdges =
    effectiveRunId && runGraphSnapshot?.runId === effectiveRunId
      ? runGraphSnapshot.edges
      : null;

  const fetchRunSnapshot = useCallback(
    async (runId: string) => {
      const res = await authFetch(
        `/api/investigations/${bundle.investigation.id}/runs/${runId}/events`
      );
      if (!res.ok) return;
      const data = await res.json();
      if (data.run) setActiveRun(data.run);
      if (Array.isArray(data.tasks)) setTasks(data.tasks);
      if (Array.isArray(data.events)) {
        setEvents(data.events);
        const maxSeq = data.events.reduce(
          (m: number, ev: ExecutionEventRecord) => Math.max(m, ev.seq),
          0
        );
        lastSeqRef.current = maxSeq;
      }
      if (Array.isArray(data.proposals)) setProposals(data.proposals);
      const nextNodes = Array.isArray(data.effectiveNodes)
        ? (data.effectiveNodes as WorkflowNode[])
        : null;
      const nextEdges = Array.isArray(data.effectiveEdges)
        ? (data.effectiveEdges as WorkflowEdge[])
        : null;
      if (nextNodes || nextEdges) {
        setRunGraphSnapshot((prev) => ({
          runId,
          nodes: nextNodes ?? (prev?.runId === runId ? prev.nodes : null),
          edges: nextEdges ?? (prev?.runId === runId ? prev.edges : null),
        }));
      }
    },
    [authFetch, bundle.investigation.id]
  );

  useEffect(() => {
    if (!effectiveRunId) {
      return;
    }
    let active = true;
    (async () => {
      const res = await authFetch(
        `/api/investigations/${bundle.investigation.id}/runs/${effectiveRunId}/events`
      );
      if (!active || !res.ok) return;
      const data = await res.json();
      if (!active) return;
      if (data.run) setActiveRun(data.run);
      if (Array.isArray(data.tasks)) setTasks(data.tasks);
      if (Array.isArray(data.events)) {
        setEvents(data.events);
        const maxSeq = data.events.reduce(
          (m: number, ev: ExecutionEventRecord) => Math.max(m, ev.seq),
          0
        );
        lastSeqRef.current = maxSeq;
      }
      if (Array.isArray(data.proposals)) setProposals(data.proposals);
      const nextNodes = Array.isArray(data.effectiveNodes)
        ? (data.effectiveNodes as WorkflowNode[])
        : null;
      const nextEdges = Array.isArray(data.effectiveEdges)
        ? (data.effectiveEdges as WorkflowEdge[])
        : null;
      if (nextNodes || nextEdges) {
        setRunGraphSnapshot((prev) => ({
          runId: effectiveRunId,
          nodes: nextNodes ?? (prev?.runId === effectiveRunId ? prev.nodes : null),
          edges: nextEdges ?? (prev?.runId === effectiveRunId ? prev.edges : null),
        }));
      }
    })();
    return () => {
      active = false;
    };
  }, [effectiveRunId, authFetch, bundle.investigation.id]);

  const isTerminalRun =
    displayRun?.status === 'COMPLETED' ||
    displayRun?.status === 'FAILED' ||
    displayRun?.status === 'CANCELLED';

  useEffect(() => {
    if (!effectiveRunId || isTerminalRun) return;

    let cancelled = false;
    let controller: AbortController | null = null;

    const connectSse = async () => {
      while (!cancelled) {
        controller = new AbortController();
        try {
          const headers: Record<string, string> = {
            Accept: 'text/event-stream',
          };
          if (lastSeqRef.current > 0) {
            headers['Last-Event-ID'] = String(lastSeqRef.current);
          }

          const res = await authFetch(
            `/api/investigations/${bundle.investigation.id}/runs/${effectiveRunId}/events?stream=1`,
            { headers, signal: controller.signal }
          );
          if (!res.ok || !res.body) {
            await new Promise((r) => setTimeout(r, 1500));
            continue;
          }

          const reader = res.body.getReader();
          const decoder = new TextDecoder();
          let buffer = '';

          while (!cancelled) {
            const { done, value } = await reader.read();
            if (done) break;
            buffer += decoder.decode(value, { stream: true });
            const frames = buffer.split('\n\n');
            buffer = frames.pop() || '';

            for (const frame of frames) {
              const eventName = frame.match(/^event:\s*(.+)$/m)?.[1]?.trim();
              const idLine = frame.match(/^id:\s*(\d+)$/m)?.[1]?.trim();
              const dataLine = frame.match(/^data:\s*(.+)$/m)?.[1]?.trim();
              if (!eventName || !dataLine) continue;

              if (idLine) {
                lastSeqRef.current = Math.max(lastSeqRef.current, Number(idLine));
              }

              if (eventName === 'execution_event') {
                const ev = JSON.parse(dataLine) as ExecutionEventRecord;
                lastSeqRef.current = Math.max(lastSeqRef.current, ev.seq);
                setEvents((prev) =>
                  prev.some((e) => e.seq === ev.seq) ? prev : [...prev, ev]
                );
                await fetchRunSnapshot(effectiveRunId);
              } else if (eventName === 'done') {
                await fetchRunSnapshot(effectiveRunId);
                await onRefreshBundle();
                return;
              }
            }
          }
        } catch {
          if (cancelled) return;
        }
        await new Promise((r) => setTimeout(r, 1500));
      }
    };

    void connectSse();

    return () => {
      cancelled = true;
      controller?.abort();
    };
  }, [
    effectiveRunId,
    isTerminalRun,
    authFetch,
    bundle.investigation.id,
    fetchRunSnapshot,
    onRefreshBundle,
  ]);

  const activeVersion = useMemo(() => {
    const targetId = displayRun?.workflow_version_id || selectedVersionId;
    return (
      versions.find((v) => v.id === targetId) ??
      versions[0] ??
      null
    );
  }, [displayRun?.workflow_version_id, versions, selectedVersionId]);

  const taskByNodeId = useMemo(() => {
    const map = new Map<string, RuntimeTaskRecord>();
    for (const t of tasks) {
      if (t.blueprint_node_id) {
        map.set(t.blueprint_node_id, t);
      }
    }
    return map;
  }, [tasks]);

  const runtimeNodes: Node<WorkflowNodeData>[] = useMemo(() => {
    const baseNodes =
      effectiveNodes && effectiveNodes.length > 0
        ? effectiveNodes
        : activeVersion?.nodes ?? bundle.investigation.workflow_nodes;
    return baseNodes.map((n) => {
      const task = taskByNodeId.get(n.id);
      const fallbackStatus = n.data.status === 'AWAITING_APPROVAL' ? 'AWAITING_APPROVAL' : 'IDLE';
      return {
        ...n,
        data: {
          ...n.data,
          status: task ? task.status : fallbackStatus,
          lastOutputPreview: task?.output_preview ?? undefined,
          lastError: task?.error_message ?? undefined,
          executionMs: task?.execution_ms ?? undefined,
          evidenceCount: task?.evidence_count ?? undefined,
          provenanceSource: task?.provenance_source ?? undefined,
        },
      } as Node<WorkflowNodeData>;
    });
  }, [activeVersion, bundle.investigation.workflow_nodes, effectiveNodes, taskByNodeId]);

  const runtimeEdges: Edge[] = useMemo(() => {
    const baseEdges =
      effectiveEdges && effectiveEdges.length > 0
        ? effectiveEdges
        : activeVersion?.edges ?? bundle.investigation.workflow_edges;
    return baseEdges.map((e) => ({
      ...e,
      animated: displayRun?.status === 'RUNNING',
    })) as Edge[];
  }, [displayRun?.status, activeVersion, bundle.investigation.workflow_edges, effectiveEdges]);

  const prevNodeCountRef = useRef<number>(0);
  useEffect(() => {
    if (runtimeNodes.length > prevNodeCountRef.current && rfInstanceRef.current) {
      requestAnimationFrame(() => {
        rfInstanceRef.current?.fitView({ padding: 0.16, maxZoom: 1.02 });
      });
    }
    prevNodeCountRef.current = runtimeNodes.length;
  }, [runtimeNodes.length]);

  const strategyAdaptations = useMemo(() => {
    const items: Array<{ mode: string; reason: string; seq: number }> = [];
    const seen = new Set<string>();
    for (const ev of events) {
      if (ev.event_type === 'PROPOSAL_CREATED') {
        const phase = ev.payload.explorationPhase ? String(ev.payload.explorationPhase) : '';
        const modeRaw = String(ev.payload.strategyMode || 'EXPAND_LEADS');
        const mode = phase ? `${phase} · ${modeRaw}` : modeRaw;
        const reason = String(ev.payload.adaptationReason || '');
        const key = `${mode}:${reason}`;
        if (reason && !seen.has(key)) {
          seen.add(key);
          items.push({ mode, reason, seq: ev.seq });
        }
      }
    }
    return items;
  }, [events]);

  const handleStartRun = async () => {
    setStarting(true);
    setNotice(null);
    lastSeqRef.current = 0;
    try {
      const res = await authFetch(`/api/investigations/${bundle.investigation.id}/runs`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          versionId: selectedVersionId || undefined,
          autonomyMode,
          guardrails,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data.error || 'Gagal memulai eksekusi.');
      }
      const nextRunId = data.runId || data.run?.id;
      if (nextRunId) {
        onSelectRunId(nextRunId);
        setActiveRun(data.run || null);
      }
      setNotice({ kind: 'info', text: `Eksekusi ${nextRunId} dimulai.` });
      await onRefreshBundle();
    } catch (err) {
      setNotice({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Gagal memulai eksekusi.',
      });
    } finally {
      setStarting(false);
    }
  };

  const handleControl = async (action: 'pause' | 'resume' | 'cancel') => {
    if (!effectiveRunId) return;
    try {
      const res = await authFetch(`/api/investigations/${bundle.investigation.id}/control`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action, runId: effectiveRunId }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.error || `Gagal menjalankan aksi ${action}.`);
      }
      await fetchRunSnapshot(effectiveRunId);
      await onRefreshBundle();
    } catch (err) {
      setNotice({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Gagal mengirim kontrol eksekusi.',
      });
    }
  };

  const handleRetryTask = async (taskId: string) => {
    if (!effectiveRunId) return;
    setRetryingTaskId(taskId);
    try {
      const res = await authFetch(
        `/api/investigations/${bundle.investigation.id}/runs/${effectiveRunId}/retry`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ taskId }),
        }
      );
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Gagal mencoba ulang tugas.');
      setNotice({
        kind: data.idempotentHit ? 'info' : 'success',
        text: data.idempotentHit
          ? 'Tugas sudah selesai sebelumnya.'
          : 'Tugas dijadwalkan ulang.',
      });
      await fetchRunSnapshot(effectiveRunId);
    } catch (err) {
      setNotice({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Gagal mencoba ulang.',
      });
    } finally {
      setRetryingTaskId(null);
    }
  };

  const handleResolveProposal = async (proposalId: string, decision: ApprovalDecision) => {
    setResolvingProposalId(proposalId);
    try {
      const res = await authFetch(
        `/api/investigations/${bundle.investigation.id}/proposals/${proposalId}/resolve`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ decision }),
        }
      );
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Gagal memproses proposal.');
      setNotice({
        kind: 'success',
        text: data.promotedVersion
          ? `Proposal dipromosikan ke versi ${data.promotedVersion.label}.`
          : 'Keputusan proposal diterapkan.',
      });
      if (effectiveRunId) await fetchRunSnapshot(effectiveRunId);
      await onRefreshBundle();
    } catch (err) {
      setNotice({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Gagal menyelesaikan proposal.',
      });
    } finally {
      setResolvingProposalId(null);
    }
  };

  const handleForkRun = async () => {
    if (!effectiveRunId) return;
    try {
      const res = await authFetch(
        `/api/investigations/${bundle.investigation.id}/runs/${effectiveRunId}/fork`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ autonomyMode, guardrails }),
        }
      );
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setNotice({ kind: 'error', text: data.error || 'Gagal membuat cabang eksekusi.' });
        return;
      }
      onSelectRunId(data.forkedRun.id);
      setNotice({
        kind: 'success',
        text: `Cabang eksekusi baru ${data.forkedRun.id} dibuat.`,
      });
      await onRefreshBundle();
    } catch (err) {
      setNotice({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Gagal membuat cabang eksekusi.',
      });
    }
  };

  const selectedTask = selectedNodeId ? taskByNodeId.get(selectedNodeId) ?? null : null;
  const isRunActive =
    displayRun?.status === 'RUNNING' ||
    displayRun?.status === 'PAUSED' ||
    displayRun?.status === 'AWAITING_APPROVAL';

  return (
    <div className="flex flex-col h-full bg-[#090D12]">
      {/* Compact Single-Row Live Runtime Control Bar */}
      <div className="px-3 py-2 border-b border-slate-800 bg-[#0E141C] flex flex-wrap items-center justify-between gap-2 shrink-0">
        <div className="flex flex-wrap items-center gap-2">
          <select
            aria-label="Pilih Versi Blueprint"
            value={selectedVersionId}
            onChange={(e) =>
              setManualVersionSelection({
                baseActiveId: bundle.investigation.active_version_id ?? null,
                versionId: e.target.value,
              })
            }
            className="bg-[#141D28] border border-slate-800 rounded-md px-2.5 py-1 text-xs text-slate-100"
          >
            {versions.map((v) => (
              <option key={v.id} value={v.id}>
                v{v.version_number} · {v.label}
              </option>
            ))}
          </select>

          <select
            aria-label="Mode Otonomi Agen"
            value={autonomyMode}
            onChange={(e) => setAutonomyMode(e.target.value as AutonomyMode)}
            className="bg-[#141D28] border border-slate-800 rounded-md px-2.5 py-1 text-xs text-slate-200"
          >
            <option value="SUPERVISED">Terawasi · semua butuh persetujuan</option>
            <option value="SEMI_AUTONOMOUS">Semi-otonom · sumber aman otomatis</option>
            <option value="AUTONOMOUS">Otonom · perluasan otomatis</option>
          </select>

          <div className="hidden xl:flex items-center gap-2 text-xs text-slate-400 bg-[#141D28] border border-slate-800 rounded-md px-2.5 py-1">
            <span>Putaran</span>
            <input
              aria-label="Maks Putaran"
              type="number"
              min={1}
              max={6}
              value={guardrails.maxRounds}
              onChange={(e) =>
                setGuardrails((g) => ({
                  ...g,
                  maxRounds: Math.min(6, Math.max(1, Number(e.target.value) || 5)),
                }))
              }
              className="w-8 bg-transparent text-slate-100 text-center tabular-nums focus:outline-none"
            />
            <span>Konektor</span>
            <input
              aria-label="Maks Panggilan Konektor"
              type="number"
              min={1}
              max={60}
              value={guardrails.maxConnectorCalls}
              onChange={(e) =>
                setGuardrails((g) => ({
                  ...g,
                  maxConnectorCalls: Math.min(60, Math.max(1, Number(e.target.value) || 24)),
                }))
              }
              className="w-9 bg-transparent text-slate-100 text-center tabular-nums focus:outline-none"
            />
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {runs.length > 0 && (
            <select
              aria-label="Pilih Run Eksekusi"
              value={effectiveRunId || ''}
              onChange={(e) => onSelectRunId(e.target.value || null)}
              className="bg-[#141D28] border border-slate-800 rounded-md px-2.5 py-1 text-xs font-mono text-slate-200 max-w-[160px]"
            >
              {runs.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.id}
                </option>
              ))}
            </select>
          )}

          <button
            type="button"
            disabled={starting}
            onClick={handleStartRun}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-md bg-cyan-600 hover:bg-cyan-500 text-white disabled:opacity-40 whitespace-nowrap"
          >
            <Play className="w-3.5 h-3.5" />
            <span>{starting ? 'Memulai...' : 'Jalankan Alur'}</span>
          </button>

          {isRunActive && (
            <>
              <button
                type="button"
                onClick={() => handleControl(displayRun?.status === 'PAUSED' ? 'resume' : 'pause')}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs rounded-md border border-amber-700/70 bg-amber-950/40 text-amber-300"
              >
                <Pause className="w-3.5 h-3.5" />
                <span>{displayRun?.status === 'PAUSED' ? 'Lanjutkan' : 'Jeda'}</span>
              </button>
              <button
                type="button"
                onClick={() => handleControl('cancel')}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs rounded-md border border-rose-700/70 bg-rose-950/40 text-rose-300"
              >
                <Square className="w-3.5 h-3.5" />
                <span>Batalkan</span>
              </button>
            </>
          )}

          {effectiveRunId && (
            <>
              <button
                type="button"
                onClick={handleForkRun}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs rounded-md border border-slate-700 bg-[#141D28] text-slate-200 hover:bg-slate-800"
              >
                <GitBranch className="w-3.5 h-3.5 text-slate-400" />
                <span>Cabangkan</span>
              </button>
              <button
                type="button"
                onClick={() => onOpenReplay(effectiveRunId)}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs rounded-md border border-slate-700 bg-[#141D28] text-slate-200 hover:bg-slate-800"
              >
                <History className="w-3.5 h-3.5 text-slate-400" />
                <span>Replay</span>
              </button>
            </>
          )}

          {onOpenDesign && (
            <button
              type="button"
              onClick={onOpenDesign}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs rounded-md border border-slate-700 bg-[#141D28] text-slate-200 hover:bg-slate-800"
            >
              <PenTool className="w-3.5 h-3.5 text-slate-400" />
              <span>Edit Desain</span>
            </button>
          )}
        </div>
      </div>

      {notice && (
        <div
          className={`px-4 py-1.5 text-xs border-b flex items-center justify-between ${
            notice.kind === 'error'
              ? 'bg-rose-950/50 border-rose-900/60 text-rose-200'
              : notice.kind === 'success'
                ? 'bg-emerald-950/40 border-emerald-900/60 text-emerald-200'
                : 'bg-cyan-950/40 border-cyan-900/60 text-cyan-200'
          }`}
        >
          <span>{notice.text}</span>
          <button type="button" onClick={() => setNotice(null)} className="underline">
            Tutup
          </button>
        </div>
      )}

      {/* Split: Read-Only Graph + Right Runtime/Approval Inspector */}
      <div className="flex-1 min-h-0 flex flex-col lg:flex-row overflow-y-auto lg:overflow-hidden">
        <div
          ref={canvasWrapRef}
          className="h-[55vh] shrink-0 lg:h-auto lg:flex-1 relative min-w-0 bg-[#090D12]"
          data-testid="live-canvas-container"
        >
          <div className="absolute top-3 left-3 z-10 flex items-center gap-3 bg-[#111822]/95 border border-slate-800 rounded-md px-3 py-1.5 text-xs">
            <span className="text-slate-400">Eksekusi aktif</span>
            {displayRun && <ExecutionStateIndicator state={displayRun.status} />}
            {displayRun && (
              <span className="text-slate-400 tabular-nums">
                Putaran {displayRun.current_round}/{displayRun.guardrails.maxRounds} ·{' '}
                {displayRun.connector_calls_used}/{displayRun.guardrails.maxConnectorCalls} panggilan
              </span>
            )}
          </div>

          <ReactFlow
            nodes={runtimeNodes}
            edges={runtimeEdges}
            nodeTypes={nodeTypes}
            nodesDraggable={false}
            nodesConnectable={false}
            onInit={(instance) => {
              rfInstanceRef.current = instance;
              requestAnimationFrame(() => {
                instance.fitView({ padding: 0.16, maxZoom: 1.02 });
              });
            }}
            onNodeClick={(_e, node) => setSelectedNodeId(node.id)}
            minZoom={0.55}
            maxZoom={1.5}
            fitView
            fitViewOptions={{ padding: 0.16, maxZoom: 1.02 }}
          >
            <Background color="#1A2433" gap={20} size={1} />
            <Controls showInteractive={false} />
            <MiniMap
              style={{ width: 132, height: 86 }}
              pannable
              zoomable
              nodeColor={(n) => {
                const d = n.data as WorkflowNodeData | undefined;
                if (d?.status === 'COMPLETED' || d?.status === 'CACHED') return '#10B981';
                if (d?.status === 'RUNNING') return '#06B6D4';
                if (d?.status === 'FAILED') return '#F43F5E';
                if (d?.status === 'AWAITING_APPROVAL' || d?.status === 'PARTIALLY_COMPLETED')
                  return '#F59E0B';
                if (d?.agentRole) return AGENT_IDENTITIES[d.agentRole].hex;
                return '#475569';
              }}
              maskColor="rgba(9, 13, 18, 0.78)"
            />
          </ReactFlow>
        </div>

        {/* Right Panel: AI Adaptation, Proposals, Task Retry, and Live Event Stream */}
        <aside className="w-full lg:w-88 shrink-0 border-t lg:border-t-0 lg:border-l border-slate-800 bg-[#0D131B] flex flex-col min-h-0 h-[45vh] lg:h-auto">
          <div className="flex-1 overflow-y-auto p-4 space-y-5">
            {/* AI Strategy & Adaptation Feed */}
            <section className="space-y-2 pb-3 border-b border-slate-800">
              <h2 className="text-xs font-semibold text-slate-200 flex items-center gap-1.5">
                <Sparkles className="w-3.5 h-3.5 text-cyan-400" />
                <span>Adaptasi Strategi AI</span>
              </h2>
              <div className="text-[11px] text-slate-400 leading-relaxed">
                {bundle.investigation.objective}
              </div>
              {strategyAdaptations.length === 0 ? (
                <div className="text-[11px] text-slate-500">
                  Agen mengevaluasi kecukupan data, kontradiksi, dan petunjuk baru di setiap putaran.
                </div>
              ) : (
                <div className="space-y-1.5">
                  {strategyAdaptations.map((ad) => (
                    <div
                      key={`${ad.seq}-${ad.mode}`}
                      className="p-2 rounded-md bg-[#111924] border border-slate-800 text-[11px] space-y-0.5"
                    >
                      <div className="font-mono text-cyan-300">{ad.mode}</div>
                      <div className="text-slate-300 leading-relaxed">{ad.reason}</div>
                    </div>
                  ))}
                </div>
              )}
            </section>

            {/* Branch Proposals & Approval */}
            <section className="space-y-2.5">
              <h2 className="text-xs font-semibold text-slate-200 flex items-center gap-1.5">
                <ShieldAlert className="w-3.5 h-3.5 text-amber-400" />
                <span>Usulan Cabang ({proposals.length})</span>
              </h2>

              {proposals.length === 0 ? (
                <div className="text-xs text-slate-500">
                  Belum ada usulan ekspansi cabang pada eksekusi ini.
                </div>
              ) : (
                <div className="divide-y divide-slate-800/80 border-t border-b border-slate-800">
                  {proposals.map((prop) => (
                    <div key={prop.id} className="py-2.5 space-y-1.5">
                      <div className="flex items-start justify-between gap-2">
                        <div className="text-xs font-semibold text-slate-100">{prop.label}</div>
                        <span className="text-[11px] text-amber-300 shrink-0">
                          {PROPOSAL_STATUS_LABELS[prop.status] || prop.status}
                        </span>
                      </div>
                      <p className="text-xs text-slate-400 leading-relaxed">{prop.rationale}</p>
                      {prop.status === 'PENDING' && (
                        <div className="flex flex-wrap gap-1.5 pt-1">
                          <button
                            type="button"
                            disabled={resolvingProposalId === prop.id}
                            onClick={() => handleResolveProposal(prop.id, 'APPROVE_RUN_ONLY')}
                            className="inline-flex items-center gap-1 px-2 py-1 rounded bg-emerald-700 hover:bg-emerald-600 text-[11px] font-medium text-white"
                          >
                            <Check className="w-3 h-3" />
                            <span>Setujui</span>
                          </button>
                          <button
                            type="button"
                            disabled={resolvingProposalId === prop.id}
                            onClick={() => handleResolveProposal(prop.id, 'PROMOTE_TO_WORKFLOW')}
                            className="inline-flex items-center gap-1 px-2 py-1 rounded bg-cyan-600 hover:bg-cyan-500 text-[11px] font-medium text-white"
                          >
                            <GitBranch className="w-3 h-3" />
                            <span>Promosikan</span>
                          </button>
                          <button
                            type="button"
                            disabled={resolvingProposalId === prop.id}
                            onClick={() => handleResolveProposal(prop.id, 'REJECT')}
                            className="inline-flex items-center gap-1 px-2 py-1 rounded border border-rose-800 text-[11px] text-rose-300 hover:bg-rose-950/40"
                          >
                            <XCircle className="w-3 h-3" />
                            <span>Tolak</span>
                          </button>
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </section>

            {/* Runtime Tasks */}
            <section className="space-y-2.5 pt-3 border-t border-slate-800">
              <h2 className="text-xs font-semibold text-slate-200">
                Tugas Eksekusi ({tasks.length})
              </h2>

              {selectedTask && (
                <div className="p-3 rounded-lg border border-cyan-800/60 bg-[#121D2B] text-xs space-y-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-semibold text-slate-100">{selectedTask.label}</span>
                    <ExecutionStateIndicator state={selectedTask.status} compact />
                  </div>
                  <div className="text-[11px] text-slate-400 tabular-nums">
                    Percobaan #{selectedTask.attempt}
                    {selectedTask.execution_ms !== null ? ` · ${selectedTask.execution_ms} ms` : ''}
                  </div>
                  {selectedTask.output_preview && (
                    <div className="text-xs text-slate-300">{selectedTask.output_preview}</div>
                  )}
                  {selectedTask.error_message && (
                    <div className="text-xs text-rose-300">{selectedTask.error_message}</div>
                  )}
                  {(selectedTask.status === 'FAILED' ||
                    selectedTask.status === 'PARTIALLY_COMPLETED') && (
                    <button
                      type="button"
                      disabled={retryingTaskId === selectedTask.id}
                      onClick={() => handleRetryTask(selectedTask.id)}
                      className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded bg-amber-600 hover:bg-amber-500 text-xs font-semibold text-white"
                    >
                      <RefreshCw className="w-3 h-3" />
                      <span>Coba Ulang Tugas</span>
                    </button>
                  )}
                </div>
              )}

              <div className="divide-y divide-slate-800/70 border-t border-slate-800/70">
                {tasks.map((t) => (
                  <div
                    key={t.id}
                    className="py-2 flex items-center justify-between gap-2 text-xs"
                  >
                    <div className="min-w-0">
                      <div className="text-slate-200 font-medium truncate">{t.label}</div>
                      <div className="text-[11px] text-slate-500 tabular-nums">
                        Tahap {t.stage_index + 1} · #{t.attempt}
                        {t.execution_ms !== null ? ` · ${t.execution_ms} ms` : ''}
                      </div>
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      <ExecutionStateIndicator state={t.status} compact />
                      {(t.status === 'FAILED' || t.status === 'PARTIALLY_COMPLETED') && (
                        <button
                          type="button"
                          aria-label={`Coba ulang ${t.label}`}
                          disabled={retryingTaskId === t.id}
                          onClick={() => handleRetryTask(t.id)}
                          className="p-1 rounded border border-amber-700/70 text-amber-300 hover:bg-amber-900/40"
                        >
                          <RefreshCw className="w-3 h-3" />
                        </button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            </section>

            {/* Live Event Stream */}
            <section className="space-y-2 pt-3 border-t border-slate-800">
              <h2 className="text-xs font-semibold text-slate-200">
                Log Peristiwa Langsung ({events.length})
              </h2>
              <div className="max-h-52 overflow-y-auto divide-y divide-slate-800/60 text-xs">
                {[...events].reverse().map((ev) => (
                  <div
                    key={ev.id}
                    className="py-1.5 flex items-start justify-between gap-2"
                  >
                    <div className="min-w-0">
                      <span className="font-mono text-cyan-400">#{ev.seq}</span>{' '}
                      <span className="text-slate-200">
                        {ev.event_type.replace(/_/g, ' ').toLowerCase()}
                      </span>
                    </div>
                    <span className="text-slate-500 shrink-0 tabular-nums">
                      {formatTimestamp(ev.created_at)}
                    </span>
                  </div>
                ))}
              </div>
            </section>
          </div>
        </aside>
      </div>
    </div>
  );
}

export function LiveInvestigationCanvas(props: LiveInvestigationCanvasProps) {
  return (
    <ReactFlowProvider>
      <LiveInvestigationCanvasInner {...props} />
    </ReactFlowProvider>
  );
}
