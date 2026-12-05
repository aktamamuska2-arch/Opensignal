import crypto from 'node:crypto';
import { getRepository } from '@/lib/db/sqlite';
import {
  cancelLangGraphRun,
  pauseLangGraphRun,
  resumeLangGraphRun,
  startLangGraphRun,
} from '@/lib/orchestration/langgraph-runtime';
import type { AutonomyMode, RunGuardrails } from '@/lib/opensignal/types';

export interface StreamEvent {
  type:
    | 'investigation_status'
    | 'phase'
    | 'node_status'
    | 'agent_status'
    | 'log'
    | 'bundle_updated'
    | 'done'
    | 'error';
  payload: Record<string, unknown>;
}

export function setInvestigationControl(
  investigationId: string,
  action: 'pause' | 'resume' | 'cancel',
  runId?: string,
  actorId = 'analyst'
): void {
  const repo = getRepository();
  const targetRunId =
    runId ??
    repo
      .listInvestigationRuns(investigationId)
      .find((r) => r.status === 'RUNNING' || r.status === 'PAUSED' || r.status === 'AWAITING_APPROVAL')?.id;

  if (action === 'pause') {
    if (targetRunId) pauseLangGraphRun(targetRunId, actorId);
    repo.updateInvestigation(investigationId, { status: 'PAUSED' });
  } else if (action === 'cancel') {
    if (targetRunId) cancelLangGraphRun(targetRunId, actorId);
    repo.updateInvestigation(investigationId, { status: 'CANCELLED' });
  } else if (action === 'resume') {
    if (targetRunId) {
      void resumeLangGraphRun({ runId: targetRunId, actorId }).catch(() => {});
    }
    repo.updateInvestigation(investigationId, { status: 'RUNNING' });
  }
}

export async function runWorkflowDAG(params: {
  investigationId: string;
  targetNodeId?: string;
  versionId?: string;
  autonomyMode?: AutonomyMode;
  guardrails?: Partial<RunGuardrails>;
  actorId?: string;
  emit: (ev: StreamEvent) => void;
}): Promise<{ runId: string; interrupted: boolean }> {
  const { investigationId, targetNodeId, versionId, autonomyMode, guardrails, actorId, emit } = params;
  emit({ type: 'investigation_status', payload: { status: 'RUNNING' } });

  try {
    const res = await startLangGraphRun({
      investigationId,
      versionId,
      targetNodeId,
      autonomyMode,
      guardrails,
      actorId,
    });
    emit({
      type: 'bundle_updated',
      payload: {
        investigationId,
        runId: res.run.id,
        interrupted: res.interrupted,
        pendingProposalsCount: res.pendingProposals.length,
      },
    });
    emit({
      type: 'done',
      payload: {
        runId: res.run.id,
        status: res.run.status,
        interrupted: res.interrupted,
      },
    });
    return { runId: res.run.id, interrupted: res.interrupted };
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Kesalahan eksekusi alur kerja LangGraph.';
    emit({ type: 'error', payload: { message: msg } });
    return { runId: `err-${crypto.randomUUID().slice(0, 8)}`, interrupted: false };
  }
}

export async function runSevenPhaseOrchestration(params: {
  investigationId: string;
  targetQuery: string;
  autonomyMode?: AutonomyMode;
  guardrails?: Partial<RunGuardrails>;
  actorId?: string;
  emit: (ev: StreamEvent) => void;
}): Promise<{ runId: string; interrupted: boolean }> {
  return runWorkflowDAG({
    investigationId: params.investigationId,
    autonomyMode: params.autonomyMode ?? 'SEMI_AUTONOMOUS',
    guardrails: params.guardrails,
    actorId: params.actorId,
    emit: params.emit,
  });
}
