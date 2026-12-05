import crypto from 'node:crypto';
import { getRepository } from '@/lib/db/sqlite';
import type { ExecutionEventRecord, ExecutionEventType } from '@/lib/opensignal/types';

export type RunEventListener = (event: ExecutionEventRecord) => void;

const subscribers = new Map<string, Set<RunEventListener>>();

export function subscribeRunEvents(runId: string, listener: RunEventListener): () => void {
  let set = subscribers.get(runId);
  if (!set) {
    set = new Set();
    subscribers.set(runId, set);
  }
  set.add(listener);
  return () => {
    const current = subscribers.get(runId);
    if (current) {
      current.delete(listener);
      if (current.size === 0) subscribers.delete(runId);
    }
  };
}

export function emitRunEvent(params: {
  runId: string;
  investigationId: string;
  eventType: ExecutionEventType;
  taskId?: string | null;
  blueprintNodeId?: string | null;
  payload?: Record<string, unknown>;
}): ExecutionEventRecord {
  const repo = getRepository();
  const recorded = repo.appendExecutionEvent({
    id: `evt-${crypto.randomUUID().slice(0, 12)}`,
    run_id: params.runId,
    investigation_id: params.investigationId,
    event_type: params.eventType,
    task_id: params.taskId ?? null,
    blueprint_node_id: params.blueprintNodeId ?? null,
    payload: params.payload ?? {},
    created_at: new Date().toISOString(),
  });

  const listeners = subscribers.get(params.runId);
  if (listeners) {
    for (const fn of listeners) {
      try {
        fn(recorded);
      } catch {
        // Isolate listener failures
      }
    }
  }
  return recorded;
}
