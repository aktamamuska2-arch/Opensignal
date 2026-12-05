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
} from '@xyflow/react';
import {
  Check,
  GitBranch,
  History,
  Pause,
  Play,
  RefreshCw,
  ShieldAlert,
  Square,
  XCircle,
} from 'lucide-react';
import { useAuth } from './AuthContext';
import { OsintCustomNode } from './OsintCustomNode';
import { ExecutionStateIndicator } from './StatusBadge';
import type { InvestigationBundle } from '@/lib/db/types';
import type {
  ApprovalDecision,
  AutonomyMode,
  BranchProposalRecord,
  ExecutionEventRecord,
  InvestigationRunRecord,
  RunGuardrails,
  RuntimeTaskRecord,
  WorkflowNodeData,
} from '@/lib/opensignal/types';

interface LiveInvestigationCanvasProps {
  bundle: InvestigationBundle;
  activeRunId: string | null;
  onSelectRunId: (runId: string | null) => void;
  onRefreshBundle: () => Promise<void>;
  onOpenReplay: (runId: string) => void;
}

const nodeTypes = { osintNode: OsintCustomNode };

function LiveInvestigationCanvasInner({
  bundle,
  activeRunId,
  onSelectRunId,
  onRefreshBundle,
  onOpenReplay,
}: LiveInvestigationCanvasProps) {
  const { authFetch } = useAuth();

  const versions = useMemo(() => bundle.versions ?? [], [bundle.versions]);
  const runs = useMemo(() => bundle.runs ?? [], [bundle.runs]);

  const [selectedVersionId, setSelectedVersionId] = useState<string>(
    bundle.investigation.active_version_id || versions[0]?.id || ''
  );
  const [autonomyMode, setAutonomyMode] = useState<AutonomyMode>('SEMI_AUTONOMOUS');
  const [guardrails, setGuardrails] = useState<RunGuardrails>({
    maxRounds: 2,
    maxConnectorCalls: 12,
    maxTokensBudget: 16000,
    maxParallelTasks: 4,
  });

  const [activeRun, setActiveRun] = useState<InvestigationRunRecord | null>(null);
  const [tasks, setTasks] = useState<RuntimeTaskRecord[]>([]);
  const [events, setEvents] = useState<ExecutionEventRecord[]>([]);
  const [proposals, setProposals] = useState<BranchProposalRecord[]>([]);
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);
  const [retryingTaskId, setRetryingTaskId] = useState<string | null>(null);
  const [resolvingProposalId, setResolvingProposalId] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ kind: 'info' | 'error' | 'success'; text: string } | null>(
    null
  );

  const lastSeqRef = useRef<number>(0);

  // Choose default run if none selected
  const effectiveRunId = activeRunId || runs[0]?.id || null;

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
    },
    [authFetch, bundle.investigation.id]
  );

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
    })();
    return () => {
      active = false;
    };
  }, [effectiveRunId, authFetch, bundle.investigation.id]);

  const isTerminalRun =
    activeRun?.status === 'COMPLETED' ||
    activeRun?.status === 'FAILED' ||
    activeRun?.status === 'CANCELLED';

  // Authenticated SSE stream with Last-Event-ID reconnect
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
    const targetId = activeRun?.workflow_version_id || selectedVersionId;
    return (
      versions.find((v) => v.id === targetId) ??
      versions[0] ??
      null
    );
  }, [activeRun?.workflow_version_id, versions, selectedVersionId]);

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
    const baseNodes = activeVersion?.nodes ?? bundle.investigation.workflow_nodes;
    return baseNodes.map((n) => {
      const task = taskByNodeId.get(n.id);
      return {
        ...n,
        data: {
          ...n.data,
          status: task ? task.status : 'IDLE',
          lastOutputPreview: task?.output_preview ?? undefined,
          lastError: task?.error_message ?? undefined,
          executionMs: task?.execution_ms ?? undefined,
          evidenceCount: task?.evidence_count ?? undefined,
          provenanceSource: task?.provenance_source ?? undefined,
        },
      } as Node<WorkflowNodeData>;
    });
  }, [activeVersion, bundle.investigation.workflow_nodes, taskByNodeId]);

  const runtimeEdges: Edge[] = useMemo(() => {
    const baseEdges = activeVersion?.edges ?? bundle.investigation.workflow_edges;
    return baseEdges.map((e) => ({
      ...e,
      animated: activeRun?.status === 'RUNNING',
    })) as Edge[];
  }, [activeRun?.status, activeVersion, bundle.investigation.workflow_edges]);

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
        throw new Error(data.error || 'Gagal memulai eksekusi LangGraph.');
      }
      const nextRunId = data.runId || data.run?.id;
      if (nextRunId) {
        onSelectRunId(nextRunId);
        setActiveRun(data.run || null);
      }
      setNotice({ kind: 'info', text: `Run LangGraph ${nextRunId} dimulai (${autonomyMode}).` });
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
    await authFetch(`/api/investigations/${bundle.investigation.id}/control`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action, runId: effectiveRunId }),
    });
    await fetchRunSnapshot(effectiveRunId);
    await onRefreshBundle();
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
          ? 'Tugas sudah selesai (idempotent hit, tidak dijalankan ulang).'
          : `Tugas dicoba ulang (status: ${data.task?.status}).`,
      });
      await fetchRunSnapshot(effectiveRunId);
    } catch (err) {
      setNotice({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Retry gagal.',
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
          ? `Proposal dipromosikan ke blueprint ${data.promotedVersion.label}.`
          : `Keputusan proposal (${decision}) diterapkan.`,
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
      setNotice({ kind: 'error', text: data.error || 'Gagal melakukan fork run.' });
      return;
    }
    onSelectRunId(data.forkedRun.id);
    setNotice({
      kind: 'success',
      text: `Run baru ${data.forkedRun.id} di-fork dengan ${data.copiedTasksCount} tugas tersalin.`,
    });
    await onRefreshBundle();
  };

  const selectedTask = selectedNodeId ? taskByNodeId.get(selectedNodeId) ?? null : null;
  const isRunActive =
    activeRun?.status === 'RUNNING' ||
    activeRun?.status === 'PAUSED' ||
    activeRun?.status === 'AWAITING_APPROVAL';

  return (
    <div className="flex flex-col h-full bg-[#090D12]">
      {/* Live Runtime Control Bar */}
      <div className="px-3 py-2 border-b border-slate-800 bg-[#0E141C] flex flex-wrap items-center justify-between gap-2 shrink-0">
        <div className="flex flex-wrap items-center gap-2">
          <select
            aria-label="Pilih Versi Blueprint"
            value={selectedVersionId}
            onChange={(e) => setSelectedVersionId(e.target.value)}
            className="bg-[#141D28] border border-slate-800 rounded px-2 py-1 text-xs font-mono text-slate-100"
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
            className="bg-[#141D28] border border-slate-800 rounded px-2 py-1 text-xs font-mono text-cyan-300"
          >
            <option value="SUPERVISED">SUPERVISED (Semua perlu persetujuan)</option>
            <option value="SEMI_AUTONOMOUS">SEMI_AUTONOMOUS (Tier-1 otomatis)</option>
            <option value="AUTONOMOUS">AUTONOMOUS (Cabang aman otomatis)</option>
          </select>

          <div className="flex items-center gap-1.5 text-[11px] font-mono text-slate-400 bg-[#141D28] border border-slate-800 rounded px-2 py-1">
            <span>Putaran:</span>
            <input
              aria-label="Maks Putaran"
              type="number"
              min={1}
              max={4}
              value={guardrails.maxRounds}
              onChange={(e) =>
                setGuardrails((g) => ({ ...g, maxRounds: Number(e.target.value) || 2 }))
              }
              className="w-10 bg-transparent text-slate-100 text-center focus:outline-none"
            />
            <span>Konektor:</span>
            <input
              aria-label="Maks Panggilan Konektor"
              type="number"
              min={1}
              max={40}
              value={guardrails.maxConnectorCalls}
              onChange={(e) =>
                setGuardrails((g) => ({ ...g, maxConnectorCalls: Number(e.target.value) || 12 }))
              }
              className="w-10 bg-transparent text-slate-100 text-center focus:outline-none"
            />
            <span>Paralel:</span>
            <input
              aria-label="Maks Paralel"
              type="number"
              min={1}
              max={8}
              value={guardrails.maxParallelTasks}
              onChange={(e) =>
                setGuardrails((g) => ({ ...g, maxParallelTasks: Number(e.target.value) || 4 }))
              }
              className="w-10 bg-transparent text-slate-100 text-center focus:outline-none"
            />
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {runs.length > 0 && (
            <select
              aria-label="Pilih Run Eksekusi"
              value={effectiveRunId || ''}
              onChange={(e) => onSelectRunId(e.target.value || null)}
              className="bg-[#141D28] border border-slate-800 rounded px-2 py-1 text-xs font-mono text-slate-200 max-w-[180px]"
            >
              {runs.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.id} ({r.status})
                </option>
              ))}
            </select>
          )}

          <button
            type="button"
            disabled={starting}
            onClick={handleStartRun}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded bg-cyan-600 hover:bg-cyan-500 text-white disabled:opacity-40"
          >
            <Play className="w-3.5 h-3.5" />
            <span>{starting ? 'Memulai...' : 'Jalankan LangGraph'}</span>
          </button>

          {isRunActive && (
            <>
              <button
                type="button"
                onClick={() => handleControl(activeRun?.status === 'PAUSED' ? 'resume' : 'pause')}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs rounded border border-amber-700/70 bg-amber-950/40 text-amber-300"
              >
                <Pause className="w-3.5 h-3.5" />
                <span>{activeRun?.status === 'PAUSED' ? 'Lanjutkan' : 'Jeda'}</span>
              </button>
              <button
                type="button"
                onClick={() => handleControl('cancel')}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs rounded border border-rose-700/70 bg-rose-950/40 text-rose-300"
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
                className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs rounded border border-slate-700 bg-[#141D28] text-slate-200 hover:bg-slate-800"
              >
                <GitBranch className="w-3.5 h-3.5 text-teal-400" />
                <span>Fork Run</span>
              </button>
              <button
                type="button"
                onClick={() => onOpenReplay(effectiveRunId)}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs rounded border border-slate-700 bg-[#141D28] text-slate-200 hover:bg-slate-800"
              >
                <History className="w-3.5 h-3.5 text-cyan-400" />
                <span>Replay</span>
              </button>
            </>
          )}
        </div>
      </div>

      {notice && (
        <div
          className={`px-4 py-1.5 text-xs border-b flex items-center justify-between ${
            notice.kind === 'error'
              ? 'bg-rose-950/50 border-rose-900/60 text-rose-200'
              : notice.kind === 'success'
                ? 'bg-teal-950/40 border-teal-900/60 text-teal-200'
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
      <div className="flex-1 min-h-0 flex overflow-hidden">
        <div className="flex-1 relative min-w-0 bg-[#090D12]" data-testid="live-canvas-container">
          <div className="absolute top-3 left-3 z-10 flex items-center gap-2 bg-[#111822]/95 border border-slate-800 rounded px-3 py-1.5 text-xs">
            <span className="text-slate-400">Mode Read-Only Runtime</span>
            {activeRun && <ExecutionStateIndicator state={activeRun.status} />}
            {activeRun && (
              <span className="font-mono text-[11px] text-slate-400 tabular-nums">
                Putaran {activeRun.current_round}/{activeRun.guardrails.maxRounds} · Konektor{' '}
                {activeRun.connector_calls_used}/{activeRun.guardrails.maxConnectorCalls} · Token{' '}
                {activeRun.tokens_used}
              </span>
            )}
          </div>

          <ReactFlow
            nodes={runtimeNodes}
            edges={runtimeEdges}
            nodeTypes={nodeTypes}
            nodesDraggable={false}
            nodesConnectable={false}
            onNodeClick={(_e, node) => setSelectedNodeId(node.id)}
            fitView
            fitViewOptions={{ padding: 0.24 }}
          >
            <Background color="#1A2433" gap={20} size={1} />
            <Controls showInteractive={false} />
            <MiniMap
              nodeColor={(n) => {
                const d = n.data as WorkflowNodeData | undefined;
                if (d?.status === 'COMPLETED' || d?.status === 'CACHED') return '#14B8A6';
                if (d?.status === 'RUNNING') return '#06B6D4';
                if (d?.status === 'FAILED') return '#F43F5E';
                if (d?.status === 'AWAITING_APPROVAL') return '#F59E0B';
                return '#334155';
              }}
              maskColor="rgba(9, 13, 18, 0.75)"
            />
          </ReactFlow>
        </div>

        {/* Right Panel: Proposals, Task Retry, and Live Event Stream */}
        <aside className="w-96 shrink-0 border-l border-slate-800 bg-[#0D131B] flex flex-col min-h-0">
          <div className="flex-1 overflow-y-auto p-3.5 space-y-5">
            {/* Branch Proposals & Approval */}
            <section className="space-y-2.5">
              <div className="flex items-center justify-between">
                <h2 className="text-xs font-semibold text-slate-200 flex items-center gap-1.5">
                  <ShieldAlert className="w-3.5 h-3.5 text-amber-400" />
                  <span>Proposal Cabang & Persetujuan ({proposals.length})</span>
                </h2>
              </div>

              {proposals.length === 0 ? (
                <div className="text-xs text-slate-500 bg-[#111822] border border-slate-800 rounded p-2.5">
                  Belum ada proposal ekspansi cabang pada run ini.
                </div>
              ) : (
                <div className="space-y-2">
                  {proposals.map((prop) => (
                    <div
                      key={prop.id}
                      className="p-2.5 rounded-lg border border-slate-800 bg-[#111822] space-y-2"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="text-xs font-semibold text-slate-100">{prop.label}</div>
                        <span className="text-[10px] font-mono px-1.5 py-0.5 rounded border border-slate-700 text-amber-300 shrink-0">
                          {prop.status}
                        </span>
                      </div>
                      <p className="text-[11px] text-slate-400 leading-relaxed">{prop.rationale}</p>
                      <div className="text-[10px] font-mono text-slate-500">
                        {prop.connector_id} · {JSON.stringify(prop.params)}
                      </div>
                      {prop.status === 'PENDING' && (
                        <div className="flex flex-wrap gap-1.5 pt-1">
                          <button
                            type="button"
                            disabled={resolvingProposalId === prop.id}
                            onClick={() => handleResolveProposal(prop.id, 'APPROVE_RUN_ONLY')}
                            className="inline-flex items-center gap-1 px-2 py-1 rounded bg-teal-700 hover:bg-teal-600 text-[11px] font-medium text-white"
                          >
                            <Check className="w-3 h-3" />
                            <span>Setujui Run Ini</span>
                          </button>
                          <button
                            type="button"
                            disabled={resolvingProposalId === prop.id}
                            onClick={() => handleResolveProposal(prop.id, 'PROMOTE_TO_WORKFLOW')}
                            className="inline-flex items-center gap-1 px-2 py-1 rounded bg-cyan-700 hover:bg-cyan-600 text-[11px] font-medium text-white"
                          >
                            <GitBranch className="w-3 h-3" />
                            <span>Promosikan Blueprint</span>
                          </button>
                          <button
                            type="button"
                            disabled={resolvingProposalId === prop.id}
                            onClick={() => handleResolveProposal(prop.id, 'REJECT')}
                            className="inline-flex items-center gap-1 px-2 py-1 rounded border border-rose-800 bg-rose-950/40 text-[11px] text-rose-300 hover:bg-rose-900/50"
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

            {/* Runtime Tasks & Per-Task Idempotent Retry */}
            <section className="space-y-2.5 pt-3 border-t border-slate-800">
              <h2 className="text-xs font-semibold text-slate-200">
                Tugas Runtime ({tasks.length})
              </h2>

              {selectedTask && (
                <div className="p-2.5 rounded border border-cyan-800/70 bg-cyan-950/20 text-xs space-y-1.5">
                  <div className="flex items-center justify-between">
                    <span className="font-semibold text-cyan-200">{selectedTask.label}</span>
                    <ExecutionStateIndicator state={selectedTask.status} compact />
                  </div>
                  <div className="text-[11px] font-mono text-slate-400">
                    Percobaan #{selectedTask.attempt} · Key {selectedTask.idempotency_key}
                  </div>
                  {selectedTask.output_preview && (
                    <div className="text-[11px] text-slate-300">{selectedTask.output_preview}</div>
                  )}
                  {selectedTask.error_message && (
                    <div className="text-[11px] text-rose-300">{selectedTask.error_message}</div>
                  )}
                  {(selectedTask.status === 'FAILED' ||
                    selectedTask.status === 'PARTIALLY_COMPLETED') && (
                    <button
                      type="button"
                      disabled={retryingTaskId === selectedTask.id}
                      onClick={() => handleRetryTask(selectedTask.id)}
                      className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded bg-amber-600 hover:bg-amber-500 text-[11px] font-semibold text-white"
                    >
                      <RefreshCw className="w-3 h-3" />
                      <span>Coba Ulang Tugas (Idempoten)</span>
                    </button>
                  )}
                </div>
              )}

              <div className="space-y-1.5">
                {tasks.map((t) => (
                  <div
                    key={t.id}
                    className="p-2 rounded border border-slate-800 bg-[#111822] flex items-center justify-between gap-2 text-xs"
                  >
                    <div className="min-w-0">
                      <div className="text-slate-200 font-medium truncate">{t.label}</div>
                      <div className="text-[10px] font-mono text-slate-500">
                        Tahap {t.stage_index + 1} · #{t.attempt}
                        {t.execution_ms !== null ? ` · ${t.execution_ms}ms` : ''}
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

            {/* Live Append-Only Event Stream */}
            <section className="space-y-2 pt-3 border-t border-slate-800">
              <h2 className="text-xs font-semibold text-slate-200">
                Event Eksekusi SSE ({events.length})
              </h2>
              <div className="max-h-52 overflow-y-auto space-y-1 font-mono text-[11px]">
                {[...events].reverse().map((ev) => (
                  <div
                    key={ev.id}
                    className="p-1.5 rounded bg-[#0A0F15] border border-slate-800/70 flex items-start justify-between gap-2"
                  >
                    <div className="min-w-0">
                      <span className="text-cyan-400">#{ev.seq}</span>{' '}
                      <span className="text-slate-200">{ev.event_type}</span>
                      {ev.blueprint_node_id && (
                        <span className="text-slate-500"> ({ev.blueprint_node_id})</span>
                      )}
                    </div>
                    <span className="text-slate-500 shrink-0">{ev.created_at.slice(11, 19)}</span>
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
