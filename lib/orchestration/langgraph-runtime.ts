import crypto from 'node:crypto';
import { Annotation, Command, END, interrupt, isInterrupted, Send, START, StateGraph } from '@langchain/langgraph';
import { invokeGroqStructuredAgent } from '@/lib/agents/groq-client';
import {
  buildAnalystSystemPrompt,
  buildAuditorSystemPrompt,
  buildReconSystemPrompt,
  formatEvidenceEnvelopeForAgent,
} from '@/lib/agents/prompts';
import { AnalystOutputSchema, AuditorOutputSchema, ReconPlanSchema } from '@/lib/agents/schemas';
import { executeConnector, type DnsLookupFn } from '@/lib/connectors/engine';
import { CONNECTOR_MAP } from '@/lib/connectors/registry';
import { getRepository } from '@/lib/db/sqlite';
import { normalizeEntityCanonical } from '@/lib/opensignal/analytics';
import { NODE_LIBRARY } from '@/lib/opensignal/node-library';
import { sha256Hash } from '@/lib/opensignal/security';
import { validateWorkflowBlueprint } from '@/lib/opensignal/workflow-validation';
import type {
  AgentRunRecord,
  ApprovalDecision,
  AutonomyMode,
  BranchProposalAction,
  BranchProposalRecord,
  BranchProposalStatus,
  ClaimRecord,
  EntityRecord,
  EvidenceRecord,
  ExecutionEventRecord,
  ExecutionState,
  InvestigationRunRecord,
  NodeCategory,
  RelationshipRecord,
  RunGuardrails,
  RuntimeTaskRecord,
  WorkflowEdge,
  WorkflowNode,
  WorkflowVersionRecord,
} from '@/lib/opensignal/types';
import { getActiveCheckpointSaver } from './checkpointer';
import { emitRunEvent } from './event-bus';
import { classifyProposalAction, evaluateRunBudget, normalizeGuardrails } from './policy';
import { buildTaskIdempotencyKey, compileBlueprintStages } from './workflow-compiler';

export interface RunTestOverrides {
  fetchFn?: typeof fetch;
  dnsLookupFn?: DnsLookupFn;
  syntheticProposals?: Array<{
    connector_id: string;
    label: string;
    rationale: string;
    params: Record<string, unknown>;
    action_type?: BranchProposalAction;
  }>;
  customTaskExecutor?: (
    node: WorkflowNode,
    context: { runId: string; investigationId: string; abortSignal: AbortSignal }
  ) => Promise<{
    status: ExecutionState;
    outputPreview: string;
    error?: string;
    evidenceCount?: number;
    connectorCallsDelta?: number;
    tokensDelta?: number;
  }>;
}

interface TaskOutcome {
  taskId: string;
  blueprintNodeId: string;
  status: ExecutionState;
  outputPreview: string;
  error?: string;
}

interface ExecuteTaskDispatchPayload {
  runId: string;
  investigationId: string;
  stageIndex: number;
  guardrails: RunGuardrails;
  connectorCallsSoFar: number;
  taskRecord: RuntimeTaskRecord;
  node: WorkflowNode;
}

const runAbortControllers = new Map<string, AbortController>();
const pausedRuns = new Set<string>();
const runTestOverrides = new Map<string, RunTestOverrides>();

const InvestigationGraphAnnotation = Annotation.Root({
  runId: Annotation<string>(),
  investigationId: Annotation<string>(),
  versionId: Annotation<string>(),
  autonomyMode: Annotation<AutonomyMode>(),
  guardrails: Annotation<RunGuardrails>(),
  stages: Annotation<WorkflowNode[][]>({
    reducer: (_cur, next) => next,
    default: () => [],
  }),
  stageCursor: Annotation<number>({
    reducer: (_cur, next) => next,
    default: () => 0,
  }),
  currentRound: Annotation<number>({
    reducer: (_cur, next) => next,
    default: () => 1,
  }),
  scheduledTasks: Annotation<ExecuteTaskDispatchPayload[]>({
    reducer: (_cur, next) => next,
    default: () => [],
  }),
  taskOutcomes: Annotation<TaskOutcome[]>({
    reducer: (cur, next) => cur.concat(next),
    default: () => [],
  }),
  connectorCallsUsed: Annotation<number>({
    reducer: (cur, inc) => cur + inc,
    default: () => 0,
  }),
  tokensUsed: Annotation<number>({
    reducer: (cur, inc) => cur + inc,
    default: () => 0,
  }),
  newEvidenceIds: Annotation<string[]>({
    reducer: (cur, add) => Array.from(new Set([...cur, ...add])),
    default: () => [],
  }),
  pendingApprovalProposals: Annotation<BranchProposalRecord[]>({
    reducer: (_cur, next) => next,
    default: () => [],
  }),
  adaptiveEvaluatedRound: Annotation<number>({
    reducer: (_cur, next) => next,
    default: () => 0,
  }),
  terminatedReason: Annotation<string | null>({
    reducer: (_cur, next) => next,
    default: () => null,
  }),
  finalStatus: Annotation<ExecutionState | 'CANCELLED'>({
    reducer: (_cur, next) => next,
    default: () => 'COMPLETED',
  }),
});

export type InvestigationGraphState = typeof InvestigationGraphAnnotation.State;

function deterministicEntityExtract(
  investigationId: string,
  evidences: EvidenceRecord[]
): { entities: EntityRecord[]; relationships: RelationshipRecord[] } {
  const entitiesMap = new Map<string, EntityRecord>();
  const relationships: RelationshipRecord[] = [];
  const now = new Date().toISOString();

  const ensureEntity = (
    type: EntityRecord['entity_type'],
    value: string,
    evId: string
  ): EntityRecord => {
    const canonical = normalizeEntityCanonical(type, value);
    const key = `${type}:${canonical}`;
    const existing = entitiesMap.get(key);
    if (existing) {
      if (!existing.evidence_ids.includes(evId)) existing.evidence_ids.push(evId);
      existing.last_seen = now;
      return existing;
    }
    const created: EntityRecord = {
      id: `ent-${sha256Hash(`${investigationId}:${key}`).slice(0, 12)}`,
      investigation_id: investigationId,
      entity_type: type,
      canonical_value: canonical,
      display_name: value.trim(),
      first_seen: now,
      last_seen: now,
      properties: {},
      evidence_ids: [evId],
      is_demo: false,
    };
    entitiesMap.set(key, created);
    return created;
  };

  for (const ev of evidences) {
    const domains = Array.from(
      new Set(ev.excerpt.match(/\b(?:[a-z0-9-]+\.)+(?:com|org|net|io|dev|id|gov|edu|ai)\b/gi) || [])
    ).slice(0, 6);
    const ips = Array.from(new Set(ev.excerpt.match(/\b(?:\d{1,3}\.){3}\d{1,3}\b/g) || [])).slice(0, 5);
    const asns = Array.from(new Set(ev.excerpt.match(/\bAS\d{2,7}\b/gi) || [])).slice(0, 3);
    const cves = Array.from(
      new Set(ev.excerpt.match(/\bCVE-\d{4}-\d{4,7}\b|\bGHSA-[a-z0-9-]+\b/gi) || [])
    ).slice(0, 5);

    const domEnts = domains.map((d) => ensureEntity('DOMAIN', d.toLowerCase(), ev.id));
    const ipEnts = ips.map((ip) => ensureEntity('IP_ADDRESS', ip, ev.id));
    const asnEnts = asns.map((a) => ensureEntity('ASN', a.toUpperCase(), ev.id));
    cves.forEach((c) => ensureEntity('VULNERABILITY', c.toUpperCase(), ev.id));

    if (domEnts.length > 0 && ipEnts.length > 0 && ev.provenance.source_id.includes('doh')) {
      relationships.push({
        id: `rel-${sha256Hash(`${domEnts[0].id}:${ipEnts[0].id}:DNS`).slice(0, 12)}`,
        investigation_id: investigationId,
        source_entity_id: domEnts[0].id,
        target_entity_id: ipEnts[0].id,
        relationship_type: 'DOMAIN_RESOLVES_TO_IP',
        status: 'DIRECTLY_OBSERVED',
        confidence: 0.95,
        evidence_ids: [ev.id],
        source_name: ev.provenance.source_name,
        observation_timestamp: ev.provenance.collected_at,
        epistemic_status: 'FACT',
        is_demo: false,
      });
    }

    if (ipEnts.length > 0 && asnEnts.length > 0) {
      relationships.push({
        id: `rel-${sha256Hash(`${ipEnts[0].id}:${asnEnts[0].id}:ASN`).slice(0, 12)}`,
        investigation_id: investigationId,
        source_entity_id: ipEnts[0].id,
        target_entity_id: asnEnts[0].id,
        relationship_type: 'IP_ANNOUNCED_BY_ASN',
        status: 'DIRECTLY_OBSERVED',
        confidence: 0.93,
        evidence_ids: [ev.id],
        source_name: ev.provenance.source_name,
        observation_timestamp: ev.provenance.collected_at,
        epistemic_status: 'FACT',
        is_demo: false,
      });
    }
  }

  return {
    entities: Array.from(entitiesMap.values()),
    relationships,
  };
}

function getOrCreateAbortController(runId: string): AbortController {
  let controller = runAbortControllers.get(runId);
  if (!controller) {
    controller = new AbortController();
    runAbortControllers.set(runId, controller);
  }
  return controller;
}

async function waitWhilePaused(runId: string, signal: AbortSignal): Promise<'ok' | 'cancelled'> {
  while (pausedRuns.has(runId)) {
    if (signal.aborted) return 'cancelled';
    await new Promise((r) => setTimeout(r, 200));
  }
  return signal.aborted ? 'cancelled' : 'ok';
}

function recordRunLog(
  investigationId: string,
  runId: string,
  level: 'INFO' | 'WARN' | 'ERROR' | 'SUCCESS',
  source: string,
  message: string,
  details?: string,
  taskId?: string | null,
  blueprintNodeId?: string | null
): void {
  const repo = getRepository();
  const timestamp = new Date().toISOString();
  repo.insertLog({
    id: `log-${crypto.randomUUID().slice(0, 12)}`,
    investigation_id: investigationId,
    timestamp,
    level,
    source,
    message,
    details,
  });
  emitRunEvent({
    runId,
    investigationId,
    eventType: 'LOG_ENTRY',
    taskId: taskId ?? null,
    blueprintNodeId: blueprintNodeId ?? null,
    payload: { level, source, message, details },
  });
}

async function executeSingleNodeCore(params: {
  runId: string;
  investigationId: string;
  taskRecord: RuntimeTaskRecord;
  node: WorkflowNode;
  guardrails: RunGuardrails;
  connectorCallsSoFar: number;
}): Promise<{
  status: ExecutionState;
  outputPreview: string;
  error?: string;
  evidenceCount: number;
  provenanceSource?: string;
  connectorCallsDelta: number;
  tokensDelta: number;
  newEvidenceIds: string[];
}> {
  const { runId, investigationId, taskRecord, node, guardrails, connectorCallsSoFar } = params;
  const repo = getRepository();
  const overrides = runTestOverrides.get(runId);
  const controller = getOrCreateAbortController(runId);
  const signal = controller.signal;

  if (signal.aborted) {
    return {
      status: 'FAILED',
      outputPreview: 'Tugas dibatalkan oleh pengguna.',
      error: 'Eksekusi dibatalkan (AbortSignal).',
      evidenceCount: 0,
      connectorCallsDelta: 0,
      tokensDelta: 0,
      newEvidenceIds: [],
    };
  }

  if (overrides?.customTaskExecutor) {
    const custom = await overrides.customTaskExecutor(node, {
      runId,
      investigationId,
      abortSignal: signal,
    });
    return {
      status: custom.status,
      outputPreview: custom.outputPreview,
      error: custom.error,
      evidenceCount: custom.evidenceCount ?? 0,
      connectorCallsDelta: custom.connectorCallsDelta ?? 0,
      tokensDelta: custom.tokensDelta ?? 0,
      newEvidenceIds: [],
    };
  }

  const bundle = repo.getInvestigationBundle(investigationId);
  if (!bundle) {
    return {
      status: 'FAILED',
      outputPreview: 'Investigasi tidak ditemukan.',
      error: 'Investigasi tidak ditemukan.',
      evidenceCount: 0,
      connectorCallsDelta: 0,
      tokensDelta: 0,
      newEvidenceIds: [],
    };
  }

  const { nodeType, connectorId, config } = node.data;

  // A. Connector Acquisition Node
  if (node.data.category === 'acquisition' && connectorId) {
    emitRunEvent({
      runId,
      investigationId,
      eventType: 'CONNECTOR_STARTED',
      taskId: taskRecord.id,
      blueprintNodeId: node.id,
      payload: { connectorId, params: config },
    });

    const budgetTracker = { used: connectorCallsSoFar, max: guardrails.maxConnectorCalls };
    const res = await executeConnector({
      connectorId,
      investigationId,
      params: config,
      abortSignal: signal,
      budgetTracker,
      fetchFn: overrides?.fetchFn,
      dnsLookupFn: overrides?.dnsLookupFn,
    });

    const callsIncrement = Math.max(0, budgetTracker.used - connectorCallsSoFar);

    repo.insertConnectorRun({
      id: `crun-${crypto.randomUUID().slice(0, 12)}`,
      investigation_id: investigationId,
      connector_id: connectorId,
      request_signature: res.requestSignature,
      execution_status: res.status,
      collection_count: res.documents.length,
      execution_time_ms: res.executionTimeMs,
      cached: res.cached,
      error_details: res.error ?? null,
      created_at: new Date().toISOString(),
    });

    for (const doc of res.documents) {
      repo.insertDocument(doc);
    }

    emitRunEvent({
      runId,
      investigationId,
      eventType: res.error ? 'CONNECTOR_FAILED' : 'CONNECTOR_COMPLETED',
      taskId: taskRecord.id,
      blueprintNodeId: node.id,
      payload: {
        connectorId,
        status: res.status,
        documentsCount: res.documents.length,
        error: res.error ?? null,
      },
    });

    recordRunLog(
      investigationId,
      runId,
      res.error ? 'ERROR' : 'SUCCESS',
      node.data.label,
      res.rawSummary,
      res.error,
      taskRecord.id,
      node.id
    );

    return {
      status: res.status,
      outputPreview: res.rawSummary,
      error: res.error,
      evidenceCount: res.documents.length,
      provenanceSource: connectorId,
      connectorCallsDelta: callsIncrement,
      tokensDelta: 0,
      newEvidenceIds: [],
    };
  }

  // B. Processing Node
  if (node.data.category === 'processing') {
    const sourceDocs = bundle.documents;
    const seenHashes = new Set<string>();
    const createdEvidenceIds: string[] = [];

    for (const doc of sourceDocs) {
      if (nodeType === 'proc_dedupe' && seenHashes.has(doc.content_hash)) continue;
      seenHashes.add(doc.content_hash);
      const ev: EvidenceRecord = {
        id: `ev-${sha256Hash(`${investigationId}:${doc.id}`).slice(0, 12)}`,
        investigation_id: investigationId,
        document_id: doc.id,
        excerpt: doc.raw_excerpt.slice(0, 500),
        location_in_source: doc.canonical_url,
        supporting_claim_ids: [],
        provenance: {
          source_id: doc.source_id,
          source_name: doc.source_name,
          source_url: doc.canonical_url,
          collected_at: doc.collected_at,
          content_hash: doc.content_hash,
        },
        is_demo: false,
      };
      repo.insertEvidence(ev);
      createdEvidenceIds.push(ev.id);
    }

    if (nodeType === 'proc_entity_extract') {
      const updatedBundle = repo.getInvestigationBundle(investigationId);
      const extracted = deterministicEntityExtract(investigationId, updatedBundle?.evidence ?? []);
      for (const ent of extracted.entities) repo.upsertEntity(ent);
      for (const rel of extracted.relationships) repo.upsertRelationship(rel);
      recordRunLog(
        investigationId,
        runId,
        'SUCCESS',
        node.data.label,
        `${extracted.entities.length} entitas & ${extracted.relationships.length} relasi diekstrak.`,
        undefined,
        taskRecord.id,
        node.id
      );
      return {
        status: 'COMPLETED',
        outputPreview: `${extracted.entities.length} entitas & ${extracted.relationships.length} relasi diekstrak.`,
        evidenceCount: extracted.entities.length,
        connectorCallsDelta: 0,
        tokensDelta: 0,
        newEvidenceIds: createdEvidenceIds,
      };
    }

    recordRunLog(
      investigationId,
      runId,
      'SUCCESS',
      node.data.label,
      `Normalisasi selesai terhadap ${sourceDocs.length} dokumen.`,
      undefined,
      taskRecord.id,
      node.id
    );
    return {
      status: 'COMPLETED',
      outputPreview: `${createdEvidenceIds.length} unit bukti ternormalisasi.`,
      evidenceCount: createdEvidenceIds.length,
      connectorCallsDelta: 0,
      tokensDelta: 0,
      newEvidenceIds: createdEvidenceIds,
    };
  }

  // C. Agent Nodes
  if (nodeType === 'intel_recon') {
    emitRunEvent({
      runId,
      investigationId,
      eventType: 'AGENT_STARTED',
      taskId: taskRecord.id,
      blueprintNodeId: node.id,
      payload: { role: 'recon' },
    });

    const startStr = new Date().toISOString();
    const res = await invokeGroqStructuredAgent({
      role: 'recon',
      systemPrompt: buildReconSystemPrompt(),
      userPayload: JSON.stringify({
        objective: bundle.investigation.objective,
        scope: bundle.investigation.scope,
        config,
      }),
      schema: ReconPlanSchema,
    });

    const runRec: AgentRunRecord = {
      id: `arun-${crypto.randomUUID().slice(0, 12)}`,
      investigation_id: investigationId,
      agent_role: 'recon',
      model: res.model,
      start_time: startStr,
      end_time: new Date().toISOString(),
      execution_status: res.status,
      token_usage: res.tokenUsage,
      input_reference: bundle.investigation.objective.slice(0, 120),
      output_reference: res.ok
        ? `${res.data?.selected_connectors.length ?? 0} konektor direncanakan`
        : res.error || 'Gagal',
      output_json: res.data as Record<string, unknown> | null,
      error_message: res.error ?? null,
    };
    repo.insertAgentRun(runRec);

    emitRunEvent({
      runId,
      investigationId,
      eventType: res.ok ? 'AGENT_COMPLETED' : 'AGENT_FAILED',
      taskId: taskRecord.id,
      blueprintNodeId: node.id,
      payload: { role: 'recon', model: res.model, tokens: res.tokenUsage.total_tokens, error: res.error },
    });

    recordRunLog(
      investigationId,
      runId,
      res.ok ? 'SUCCESS' : 'WARN',
      'Agen 01: Recon Agent',
      res.ok ? `Rencana selesai (${res.model}, ${res.tokenUsage.total_tokens} token).` : res.error || 'Recon dilewati.',
      res.error,
      taskRecord.id,
      node.id
    );

    return {
      status: res.ok ? 'COMPLETED' : 'PARTIALLY_COMPLETED',
      outputPreview: res.ok
        ? `Rencana siap (${res.data?.selected_connectors.length ?? 0} konektor).`
        : res.error || 'Recon dilewati.',
      error: res.error,
      evidenceCount: 0,
      provenanceSource: `Groq (${res.model})`,
      connectorCallsDelta: 0,
      tokensDelta: res.tokenUsage.total_tokens,
      newEvidenceIds: [],
    };
  }

  if (nodeType === 'intel_analyst') {
    const evInput = bundle.evidence.filter((e) => !e.is_demo).slice(0, 18);
    if (evInput.length === 0) {
      return {
        status: 'PARTIALLY_COMPLETED',
        outputPreview: 'Tidak ada bukti masuk untuk dianalisis.',
        evidenceCount: 0,
        connectorCallsDelta: 0,
        tokensDelta: 0,
        newEvidenceIds: [],
      };
    }

    emitRunEvent({
      runId,
      investigationId,
      eventType: 'AGENT_STARTED',
      taskId: taskRecord.id,
      blueprintNodeId: node.id,
      payload: { role: 'analyst' },
    });

    const startStr = new Date().toISOString();
    const evidenceBlock = formatEvidenceEnvelopeForAgent(
      evInput.map((e) => ({
        id: e.id,
        source: e.provenance.source_name,
        url: e.provenance.source_url,
        collected_at: e.provenance.collected_at,
        excerpt: e.excerpt,
      }))
    );

    const res = await invokeGroqStructuredAgent({
      role: 'analyst',
      systemPrompt: buildAnalystSystemPrompt(),
      userPayload: `Objektif: ${bundle.investigation.objective}\n\n${evidenceBlock}`,
      schema: AnalystOutputSchema,
    });

    repo.insertAgentRun({
      id: `arun-${crypto.randomUUID().slice(0, 12)}`,
      investigation_id: investigationId,
      agent_role: 'analyst',
      model: res.model,
      start_time: startStr,
      end_time: new Date().toISOString(),
      execution_status: res.status,
      token_usage: res.tokenUsage,
      input_reference: `${evInput.length} bukti`,
      output_reference: res.ok
        ? `${res.data?.entities.length ?? 0} entitas, ${res.data?.claims.length ?? 0} klaim`
        : res.error || 'Gagal',
      output_json: res.data as Record<string, unknown> | null,
      error_message: res.error ?? null,
    });

    if (res.ok && res.data) {
      const now = new Date().toISOString();
      const validEvIds = new Set(evInput.map((e) => e.id));
      const canonicalToId = new Map<string, string>();

      for (const ent of res.data.entities) {
        const cited = ent.evidence_ids.filter((id) => validEvIds.has(id));
        if (cited.length === 0) continue;
        const canonical = normalizeEntityCanonical(ent.entity_type, ent.canonical_value);
        const entId = `ent-${sha256Hash(`${investigationId}:${ent.entity_type}:${canonical}`).slice(0, 12)}`;
        canonicalToId.set(ent.canonical_value, entId);
        repo.upsertEntity({
          id: entId,
          investigation_id: investigationId,
          entity_type: ent.entity_type,
          canonical_value: canonical,
          display_name: ent.display_name,
          first_seen: now,
          last_seen: now,
          properties: {},
          evidence_ids: cited,
          is_demo: false,
        });
      }

      for (const rel of res.data.relationships) {
        const cited = rel.evidence_ids.filter((id) => validEvIds.has(id));
        const sId = canonicalToId.get(rel.source_canonical);
        const tId = canonicalToId.get(rel.target_canonical);
        if (!sId || !tId || cited.length === 0) continue;
        repo.upsertRelationship({
          id: `rel-${sha256Hash(`${sId}:${tId}:${rel.relationship_type}`).slice(0, 12)}`,
          investigation_id: investigationId,
          source_entity_id: sId,
          target_entity_id: tId,
          relationship_type: rel.relationship_type,
          status: rel.status,
          confidence: rel.confidence,
          evidence_ids: cited,
          source_name: `Groq Analyst (${res.model})`,
          observation_timestamp: now,
          epistemic_status: rel.epistemic_status,
          is_demo: false,
        });
      }

      for (const cl of res.data.claims) {
        const cited = cl.evidence_ids.filter((id) => validEvIds.has(id));
        const claim: ClaimRecord = {
          id: `claim-${sha256Hash(`${investigationId}:${cl.assertion}`).slice(0, 12)}`,
          investigation_id: investigationId,
          assertion: cl.assertion,
          epistemic_status: cited.length > 0 ? cl.epistemic_status : 'UNVERIFIED',
          verification_status: cited.length > 0 ? 'SUPPORTED_BUT_INCOMPLETE' : 'UNVERIFIED',
          confidence: cl.confidence,
          evidence_ids: cited,
          is_demo: false,
        };
        repo.upsertClaim(claim);
      }
    }

    emitRunEvent({
      runId,
      investigationId,
      eventType: res.ok ? 'AGENT_COMPLETED' : 'AGENT_FAILED',
      taskId: taskRecord.id,
      blueprintNodeId: node.id,
      payload: { role: 'analyst', model: res.model, tokens: res.tokenUsage.total_tokens, error: res.error },
    });

    recordRunLog(
      investigationId,
      runId,
      res.ok ? 'SUCCESS' : 'WARN',
      'Agen 02: Analyst Agent',
      res.ok ? `Analisis selesai (${res.model}).` : res.error || 'Analyst dilewati.',
      res.error,
      taskRecord.id,
      node.id
    );

    return {
      status: res.ok ? 'COMPLETED' : 'PARTIALLY_COMPLETED',
      outputPreview: res.ok
        ? `${res.data?.entities.length ?? 0} entitas & ${res.data?.claims.length ?? 0} klaim diekstrak.`
        : res.error || 'Analyst dilewati.',
      error: res.error,
      evidenceCount: res.data?.claims.length ?? 0,
      provenanceSource: `Groq (${res.model})`,
      connectorCallsDelta: 0,
      tokensDelta: res.tokenUsage.total_tokens,
      newEvidenceIds: [],
    };
  }

  if (nodeType === 'intel_auditor') {
    const claimsToAudit = bundle.claims;
    const evInput = bundle.evidence.slice(0, 15);
    const latestAnalystRun = [...bundle.agentRuns].reverse().find((r) => r.agent_role === 'analyst' && r.output_json);

    emitRunEvent({
      runId,
      investigationId,
      eventType: 'AGENT_STARTED',
      taskId: taskRecord.id,
      blueprintNodeId: node.id,
      payload: { role: 'auditor' },
    });

    const startStr = new Date().toISOString();
    const evidenceBlock = formatEvidenceEnvelopeForAgent(
      evInput.map((e) => ({
        id: e.id,
        source: e.provenance.source_name,
        collected_at: e.provenance.collected_at,
        excerpt: e.excerpt,
      }))
    );

    const res = await invokeGroqStructuredAgent({
      role: 'auditor',
      systemPrompt: buildAuditorSystemPrompt(),
      userPayload: `Temuan Analyst:\n${JSON.stringify(latestAnalystRun?.output_json || { claims: claimsToAudit })}\n\n${evidenceBlock}`,
      schema: AuditorOutputSchema,
    });

    repo.insertAgentRun({
      id: `arun-${crypto.randomUUID().slice(0, 12)}`,
      investigation_id: investigationId,
      agent_role: 'auditor',
      model: res.model,
      start_time: startStr,
      end_time: new Date().toISOString(),
      execution_status: res.status,
      token_usage: res.tokenUsage,
      input_reference: `${claimsToAudit.length} klaim`,
      output_reference: res.ok ? res.data?.overall_assessment.slice(0, 100) || 'Audit selesai' : res.error || 'Gagal',
      output_json: res.data as Record<string, unknown> | null,
      error_message: res.error ?? null,
    });

    if (res.ok && res.data) {
      for (const audited of res.data.audited_claims) {
        const match = claimsToAudit.find(
          (c) =>
            c.assertion.toLowerCase() === audited.assertion.toLowerCase() ||
            c.assertion.toLowerCase().includes(audited.assertion.slice(0, 25).toLowerCase())
        );
        if (match) {
          repo.upsertClaim({
            ...match,
            verification_status: audited.verification_status,
            auditor_notes: audited.notes,
          });
        }
      }
    }

    emitRunEvent({
      runId,
      investigationId,
      eventType: res.ok ? 'AGENT_COMPLETED' : 'AGENT_FAILED',
      taskId: taskRecord.id,
      blueprintNodeId: node.id,
      payload: { role: 'auditor', model: res.model, tokens: res.tokenUsage.total_tokens, error: res.error },
    });

    recordRunLog(
      investigationId,
      runId,
      res.ok ? 'SUCCESS' : 'WARN',
      'Agen 03: Auditor Agent',
      res.ok ? `Audit independen selesai (${res.model}).` : res.error || 'Auditor dilewati.',
      res.error,
      taskRecord.id,
      node.id
    );

    return {
      status: res.ok ? 'COMPLETED' : 'PARTIALLY_COMPLETED',
      outputPreview: res.ok ? res.data?.overall_assessment || 'Audit selesai.' : res.error || 'Auditor dilewati.',
      error: res.error,
      evidenceCount: res.data?.audited_claims.length ?? 0,
      provenanceSource: `Groq (${res.model})`,
      connectorCallsDelta: 0,
      tokensDelta: res.tokenUsage.total_tokens,
      newEvidenceIds: [],
    };
  }

  // D. Other Intelligence / Storage Nodes (deterministic sync)
  const extracted = deterministicEntityExtract(investigationId, bundle.evidence);
  if (nodeType === 'intel_resolver' || nodeType === 'store_entity') {
    for (const ent of extracted.entities) repo.upsertEntity(ent);
    for (const rel of extracted.relationships) repo.upsertRelationship(rel);
  }

  recordRunLog(
    investigationId,
    runId,
    'INFO',
    node.data.label,
    `Simpul ${node.data.label} selesai diproses.`,
    undefined,
    taskRecord.id,
    node.id
  );

  return {
    status: 'COMPLETED',
    outputPreview: `Tersinkron (${extracted.entities.length} entitas, ${bundle.evidence.length} bukti).`,
    evidenceCount: extracted.entities.length,
    connectorCallsDelta: 0,
    tokensDelta: 0,
    newEvidenceIds: [],
  };
}

function buildAdaptiveBranchCandidates(params: {
  runId: string;
  investigationId: string;
  stages: WorkflowNode[][];
}): Array<{
  connector_id: string;
  label: string;
  rationale: string;
  params: Record<string, unknown>;
  action_type: BranchProposalAction;
  isNewTarget?: boolean;
}> {
  const { runId, investigationId, stages } = params;
  const overrides = runTestOverrides.get(runId);
  if (overrides?.syntheticProposals && overrides.syntheticProposals.length > 0) {
    return overrides.syntheticProposals.map((p) => ({
      ...p,
      action_type: p.action_type ?? 'ADD_CONNECTOR_TASK',
      isNewTarget: true,
    }));
  }

  const repo = getRepository();
  const bundle = repo.getInvestigationBundle(investigationId);
  if (!bundle) return [];

  const existingConnectorSignatures = new Set<string>();
  for (const s of stages) {
    for (const n of s) {
      if (n.data.connectorId) {
        existingConnectorSignatures.add(`${n.data.connectorId}:${JSON.stringify(n.data.config || {})}`);
      }
    }
  }

  const existingProposals = repo.listBranchProposals(investigationId, runId);
  const seenProposalConnectors = new Set(existingProposals.map((p) => `${p.connector_id}:${JSON.stringify(p.params)}`));

  const candidates: Array<{
    connector_id: string;
    label: string;
    rationale: string;
    params: Record<string, unknown>;
    action_type: BranchProposalAction;
    isNewTarget?: boolean;
  }> = [];

  // Check Auditor recommended follow-up first
  const latestAuditor = [...bundle.agentRuns].reverse().find((r) => r.agent_role === 'auditor' && r.output_json);
  const followups = Array.isArray(latestAuditor?.output_json?.recommended_followup)
    ? (latestAuditor!.output_json!.recommended_followup as unknown[]).filter(
        (x): x is string => typeof x === 'string' && x.trim().length > 2
      )
    : [];

  for (const q of followups.slice(0, 2)) {
    const looksLikeDomain = /^[a-z0-9.-]+\.[a-z]{2,}$/i.test(q.trim());
    const connId = looksLikeDomain ? 'public_rdap' : 'gdelt_doc';
    const p = looksLikeDomain ? { target: q.trim() } : { query: q.trim(), maxRecords: 6 };
    const sig = `${connId}:${JSON.stringify(p)}`;
    if (!seenProposalConnectors.has(sig) && !existingConnectorSignatures.has(sig)) {
      candidates.push({
        connector_id: connId,
        label: looksLikeDomain ? `RDAP Tindak Lanjut (${q.trim()})` : `Pencarian Lanjutan GDELT`,
        rationale: `Tindak lanjut celah bukti yang direkomendasikan Auditor Agent: ${q.trim()}`,
        params: p,
        action_type: 'FOLLOWUP_QUERY',
        isNewTarget: true,
      });
    }
  }

  // Deterministic enrichment from discovered DOMAIN/IP entities
  if (candidates.length === 0) {
    const domainEnt = bundle.entities.find((e) => !e.is_demo && e.entity_type === 'DOMAIN');
    if (domainEnt) {
      const p = { domain: domainEnt.canonical_value, limit: 10 };
      const sig = `ctlogs_dev:${JSON.stringify(p)}`;
      if (!seenProposalConnectors.has(sig) && !existingConnectorSignatures.has(sig)) {
        candidates.push({
          connector_id: 'ctlogs_dev',
          label: `Sertifikat CT (${domainEnt.canonical_value})`,
          rationale: `Entitas domain '${domainEnt.canonical_value}' ditemukan; periksa riwayat sertifikat CT Logs.`,
          params: p,
          action_type: 'ADD_CONNECTOR_TASK',
          isNewTarget: false,
        });
      }
    }
  }

  return candidates.slice(0, 2);
}

function proposalToWorkflowNode(proposal: BranchProposalRecord, suffix: string): WorkflowNode {
  const libMatch = NODE_LIBRARY.find(
    (n) => n.category === 'acquisition' && n.connectorId === proposal.connector_id
  );
  const fallbackNodeType = libMatch?.type ?? 'acq_url';
  const primitiveConfig: Record<string, string | number | boolean> = {};
  for (const [k, v] of Object.entries(proposal.params || {})) {
    if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') {
      primitiveConfig[k] = v;
    } else if (v !== null && v !== undefined) {
      primitiveConfig[k] = String(v);
    }
  }

  return {
    id: `n-branch-${suffix}`,
    type: 'osintNode',
    position: { x: 640, y: 120 },
    data: {
      nodeType: fallbackNodeType,
      label: proposal.label,
      category: 'acquisition',
      connectorId: proposal.connector_id,
      status: 'IDLE',
      config: primitiveConfig,
    },
  };
}

let compiledGraphCache: ReturnType<typeof buildCompiledGraph> | null = null;

function buildCompiledGraph() {
  const checkpointer = getActiveCheckpointSaver();

  const graph = new StateGraph(InvestigationGraphAnnotation)
    .addNode('prepare_stage', async (state: InvestigationGraphState) => {
      const repo = getRepository();
      const controller = getOrCreateAbortController(state.runId);
      const pauseState = await waitWhilePaused(state.runId, controller.signal);
      if (pauseState === 'cancelled') {
        return {
          scheduledTasks: [],
          terminatedReason: 'CANCELLED_BY_USER',
          finalStatus: 'CANCELLED' as const,
        };
      }

      const stageNodes = state.stages[state.stageCursor] ?? [];
      if (stageNodes.length === 0) {
        return { scheduledTasks: [] };
      }

      if (state.stageCursor === 0 || state.adaptiveEvaluatedRound < state.currentRound) {
        emitRunEvent({
          runId: state.runId,
          investigationId: state.investigationId,
          eventType: 'ROUND_STARTED',
          payload: {
            round: state.currentRound,
            stageIndex: state.stageCursor,
            nodeCount: stageNodes.length,
          },
        });
      }

      const batchLimit = Math.max(1, state.guardrails.maxParallelTasks);
      const batchNodes = stageNodes.slice(0, batchLimit);
      const dispatchPayloads: ExecuteTaskDispatchPayload[] = [];

      for (const node of batchNodes) {
        const idempotencyKey = buildTaskIdempotencyKey({
          runId: state.runId,
          stageIndex: state.stageCursor,
          nodeId: node.id,
          attempt: 1,
        });
        const existing = repo.getRuntimeTaskByIdempotencyKey(state.runId, idempotencyKey);
        if (existing && (existing.status === 'COMPLETED' || existing.status === 'CACHED')) {
          emitRunEvent({
            runId: state.runId,
            investigationId: state.investigationId,
            eventType: 'TASK_SKIPPED',
            taskId: existing.id,
            blueprintNodeId: node.id,
            payload: { reason: 'idempotency_hit', idempotencyKey },
          });
          continue;
        }

        const taskRecord: RuntimeTaskRecord = existing ?? {
          id: `task-${crypto.randomUUID().slice(0, 12)}`,
          run_id: state.runId,
          investigation_id: state.investigationId,
          blueprint_node_id: node.id,
          parent_task_id: null,
          node_type: node.data.nodeType,
          label: node.data.label,
          category: node.data.category as NodeCategory,
          connector_id: node.data.connectorId ?? null,
          agent_role: node.data.agentRole ?? null,
          params: node.data.config ?? {},
          stage_index: state.stageCursor,
          attempt: 1,
          idempotency_key: idempotencyKey,
          status: 'QUEUED',
          output_preview: null,
          error_message: null,
          execution_ms: null,
          evidence_count: 0,
          provenance_source: null,
          started_at: null,
          ended_at: null,
        };

        repo.upsertRuntimeTask(taskRecord);
        emitRunEvent({
          runId: state.runId,
          investigationId: state.investigationId,
          eventType: 'TASK_SCHEDULED',
          taskId: taskRecord.id,
          blueprintNodeId: node.id,
          payload: {
            label: node.data.label,
            nodeType: node.data.nodeType,
            stageIndex: state.stageCursor,
          },
        });

        dispatchPayloads.push({
          runId: state.runId,
          investigationId: state.investigationId,
          stageIndex: state.stageCursor,
          guardrails: state.guardrails,
          connectorCallsSoFar: state.connectorCallsUsed,
          taskRecord,
          node,
        });
      }

      return { scheduledTasks: dispatchPayloads };
    })
    .addNode('execute_task', async (rawInput: unknown) => {
      const payload = rawInput as ExecuteTaskDispatchPayload;
      const repo = getRepository();
      const startedMs = Date.now();
      const startedIso = new Date().toISOString();

      const runningTask: RuntimeTaskRecord = {
        ...payload.taskRecord,
        status: 'RUNNING',
        started_at: startedIso,
      };
      repo.upsertRuntimeTask(runningTask);

      emitRunEvent({
        runId: payload.runId,
        investigationId: payload.investigationId,
        eventType: 'TASK_STARTED',
        taskId: runningTask.id,
        blueprintNodeId: payload.node.id,
        payload: { label: payload.node.data.label, attempt: runningTask.attempt },
      });

      const outcome = await executeSingleNodeCore({
        runId: payload.runId,
        investigationId: payload.investigationId,
        taskRecord: runningTask,
        node: payload.node,
        guardrails: payload.guardrails,
        connectorCallsSoFar: payload.connectorCallsSoFar,
      });

      const completedTask: RuntimeTaskRecord = {
        ...runningTask,
        status: outcome.status,
        output_preview: outcome.outputPreview,
        error_message: outcome.error ?? null,
        execution_ms: Date.now() - startedMs,
        evidence_count: outcome.evidenceCount,
        provenance_source: outcome.provenanceSource ?? null,
        ended_at: new Date().toISOString(),
      };
      repo.upsertRuntimeTask(completedTask);

      emitRunEvent({
        runId: payload.runId,
        investigationId: payload.investigationId,
        eventType: outcome.status === 'FAILED' ? 'TASK_FAILED' : 'TASK_COMPLETED',
        taskId: completedTask.id,
        blueprintNodeId: payload.node.id,
        payload: {
          status: completedTask.status,
          outputPreview: completedTask.output_preview,
          error: completedTask.error_message,
          executionMs: completedTask.execution_ms,
        },
      });

      return {
        taskOutcomes: [
          {
            taskId: completedTask.id,
            blueprintNodeId: payload.node.id,
            status: completedTask.status,
            outputPreview: completedTask.output_preview || '',
            error: completedTask.error_message ?? undefined,
          },
        ],
        connectorCallsUsed: outcome.connectorCallsDelta,
        tokensUsed: outcome.tokensDelta,
        newEvidenceIds: outcome.newEvidenceIds,
      };
    })
    .addNode('advance_stage', async (state: InvestigationGraphState) => {
      const repo = getRepository();
      const controller = getOrCreateAbortController(state.runId);
      if (controller.signal.aborted) {
        return {
          terminatedReason: 'CANCELLED_BY_USER',
          finalStatus: 'CANCELLED' as const,
        };
      }

      repo.updateInvestigationRun(state.runId, {
        connector_calls_used: state.connectorCallsUsed,
        tokens_used: state.tokensUsed,
        current_round: state.currentRound,
      });

      emitRunEvent({
        runId: state.runId,
        investigationId: state.investigationId,
        eventType: 'CHECKPOINT_SAVED',
        payload: {
          stageCursor: state.stageCursor,
          currentRound: state.currentRound,
          connectorCallsUsed: state.connectorCallsUsed,
          tokensUsed: state.tokensUsed,
        },
      });

      // Move to next stage in current round if any remain
      if (state.stageCursor + 1 < state.stages.length) {
        return {
          stageCursor: state.stageCursor + 1,
          scheduledTasks: [],
          pendingApprovalProposals: [],
        };
      }

      // End of current round's stages: evaluate adaptive branching if budget allows
      const budget = evaluateRunBudget({
        guardrails: state.guardrails,
        currentRound: state.currentRound + 1,
        connectorCallsUsed: state.connectorCallsUsed,
        tokensUsed: state.tokensUsed,
      });

      if (!budget.allowed || state.adaptiveEvaluatedRound >= state.currentRound) {
        return {
          terminatedReason: budget.allowed ? 'ALL_STAGES_DONE' : budget.reason || 'BUDGET_LIMIT',
          finalStatus: 'COMPLETED' as const,
          pendingApprovalProposals: [],
        };
      }

      const candidates = buildAdaptiveBranchCandidates({
        runId: state.runId,
        investigationId: state.investigationId,
        stages: state.stages,
      });

      if (candidates.length === 0) {
        return {
          terminatedReason: 'NO_FURTHER_BRANCHES',
          finalStatus: 'COMPLETED' as const,
          adaptiveEvaluatedRound: state.currentRound,
          pendingApprovalProposals: [],
        };
      }

      const autoNodes: WorkflowNode[] = [];
      const pendingProposals: BranchProposalRecord[] = [];
      const now = new Date().toISOString();

      for (const cand of candidates) {
        const decisionMode = classifyProposalAction({
          autonomyMode: state.autonomyMode,
          connectorId: cand.connector_id,
          isNewDomainOrUrl: cand.isNewTarget,
        });

        const propId = `prop-${crypto.randomUUID().slice(0, 12)}`;
        const proposal: BranchProposalRecord = {
          id: propId,
          run_id: state.runId,
          investigation_id: state.investigationId,
          proposed_by: 'policy',
          action_type: cand.action_type,
          connector_id: cand.connector_id,
          label: cand.label,
          rationale: cand.rationale,
          params: cand.params,
          status: decisionMode === 'AUTO_EXECUTE' ? 'APPROVED_RUN_ONLY' : 'PENDING',
          resolved_by: decisionMode === 'AUTO_EXECUTE' ? 'autonomy-policy' : null,
          resolved_at: decisionMode === 'AUTO_EXECUTE' ? now : null,
          created_at: now,
        };
        repo.createBranchProposal(proposal);
        emitRunEvent({
          runId: state.runId,
          investigationId: state.investigationId,
          eventType: 'PROPOSAL_CREATED',
          payload: { proposal },
        });

        if (decisionMode === 'AUTO_EXECUTE') {
          autoNodes.push(proposalToWorkflowNode(proposal, propId.slice(-6)));
        } else {
          pendingProposals.push(proposal);
        }
      }

      if (pendingProposals.length > 0) {
        repo.updateInvestigationRun(state.runId, { status: 'AWAITING_APPROVAL' });
        repo.updateInvestigation(state.investigationId, { status: 'AWAITING_APPROVAL' });
        return {
          adaptiveEvaluatedRound: state.currentRound,
          pendingApprovalProposals: pendingProposals,
          stages: autoNodes.length > 0 ? [...state.stages, autoNodes] : state.stages,
          stageCursor: autoNodes.length > 0 ? state.stages.length : state.stageCursor,
        };
      }

      // Autonomous auto-execute follow-up stage
      if (autoNodes.length > 0) {
        const nextStages = [...state.stages, autoNodes];
        return {
          adaptiveEvaluatedRound: state.currentRound,
          currentRound: state.currentRound + 1,
          stages: nextStages,
          stageCursor: state.stages.length,
          pendingApprovalProposals: [],
        };
      }

      return {
        adaptiveEvaluatedRound: state.currentRound,
        terminatedReason: 'ALL_STAGES_DONE',
        finalStatus: 'COMPLETED' as const,
        pendingApprovalProposals: [],
      };
    })
    .addNode('await_approval', async (state: InvestigationGraphState) => {
      // CRITICAL: No random UUID creation or DB proposal inserts here — interrupt re-runs from top on resume!
      const resumeResponse = interrupt({
        type: 'BRANCH_APPROVAL',
        runId: state.runId,
        investigationId: state.investigationId,
        proposals: state.pendingApprovalProposals,
      }) as { decisions?: Record<string, ApprovalDecision> } | undefined;

      const repo = getRepository();
      const latestProposals = repo.listBranchProposals(state.investigationId, state.runId);
      const targetIds = new Set(state.pendingApprovalProposals.map((p) => p.id));

      const approvedNodes: WorkflowNode[] = [];
      for (const prop of latestProposals) {
        if (!targetIds.has(prop.id)) continue;
        const explicitDecision = resumeResponse?.decisions?.[prop.id];
        const isApproved =
          explicitDecision === 'APPROVE_RUN_ONLY' ||
          explicitDecision === 'PROMOTE_TO_WORKFLOW' ||
          prop.status === 'APPROVED_RUN_ONLY' ||
          prop.status === 'PROMOTED_TO_WORKFLOW';
        if (isApproved) {
          approvedNodes.push(proposalToWorkflowNode(prop, prop.id.slice(-6)));
        }
      }

      repo.updateInvestigationRun(state.runId, { status: 'RUNNING' });
      repo.updateInvestigation(state.investigationId, { status: 'RUNNING' });
      emitRunEvent({
        runId: state.runId,
        investigationId: state.investigationId,
        eventType: 'RUN_RESUMED',
        payload: { approvedCount: approvedNodes.length },
      });

      if (approvedNodes.length === 0) {
        return {
          pendingApprovalProposals: [],
          terminatedReason: 'ALL_PROPOSALS_REJECTED',
          finalStatus: 'COMPLETED' as const,
        };
      }

      const nextStages = [...state.stages, approvedNodes];
      return {
        pendingApprovalProposals: [],
        currentRound: state.currentRound + 1,
        stages: nextStages,
        stageCursor: state.stages.length,
      };
    })
    .addNode('finalize_run', async (state: InvestigationGraphState) => {
      const repo = getRepository();
      const hasFailedTask = state.taskOutcomes.some((t) => t.status === 'FAILED');
      const finalStatus =
        state.terminatedReason === 'CANCELLED_BY_USER'
          ? 'CANCELLED'
          : state.finalStatus === 'FAILED'
            ? 'FAILED'
            : hasFailedTask && state.taskOutcomes.every((t) => t.status === 'FAILED')
              ? 'FAILED'
              : 'COMPLETED';

      repo.updateInvestigationRun(state.runId, {
        status: finalStatus,
        current_round: state.currentRound,
        connector_calls_used: state.connectorCallsUsed,
        tokens_used: state.tokensUsed,
        ended_at: new Date().toISOString(),
      });
      repo.updateInvestigation(state.investigationId, { status: finalStatus });

      emitRunEvent({
        runId: state.runId,
        investigationId: state.investigationId,
        eventType:
          finalStatus === 'CANCELLED'
            ? 'RUN_CANCELLED'
            : finalStatus === 'FAILED'
              ? 'RUN_FAILED'
              : 'RUN_COMPLETED',
        payload: {
          status: finalStatus,
          reason: state.terminatedReason,
          connectorCallsUsed: state.connectorCallsUsed,
          tokensUsed: state.tokensUsed,
        },
      });

      return { finalStatus };
    })
    .addEdge(START, 'prepare_stage')
    .addConditionalEdges(
      'prepare_stage',
      (state: InvestigationGraphState) => {
        if (state.terminatedReason === 'CANCELLED_BY_USER') {
          return 'finalize_run';
        }
        if (state.scheduledTasks.length === 0) {
          return 'advance_stage';
        }
        return state.scheduledTasks.map((payload) => new Send('execute_task', payload));
      },
      ['execute_task', 'advance_stage', 'finalize_run']
    )
    .addEdge('execute_task', 'advance_stage')
    .addConditionalEdges(
      'advance_stage',
      (state: InvestigationGraphState) => {
        if (state.terminatedReason) {
          return 'finalize_run';
        }
        if (state.pendingApprovalProposals.length > 0) {
          return 'await_approval';
        }
        if (state.stageCursor < state.stages.length) {
          return 'prepare_stage';
        }
        return 'finalize_run';
      },
      ['await_approval', 'prepare_stage', 'finalize_run']
    )
    .addConditionalEdges(
      'await_approval',
      (state: InvestigationGraphState) => {
        if (state.terminatedReason) return 'finalize_run';
        return 'prepare_stage';
      },
      ['prepare_stage', 'finalize_run']
    )
    .addEdge('finalize_run', END);

  return graph.compile({ checkpointer });
}

function getCompiledGraph() {
  if (!compiledGraphCache) {
    compiledGraphCache = buildCompiledGraph();
  }
  return compiledGraphCache;
}

export function resetLangGraphRuntimeForTests(): void {
  compiledGraphCache = null;
  runAbortControllers.clear();
  pausedRuns.clear();
  runTestOverrides.clear();
}

export async function startLangGraphRun(params: {
  runId?: string;
  investigationId: string;
  versionId?: string;
  targetNodeId?: string;
  autonomyMode?: AutonomyMode;
  guardrails?: Partial<RunGuardrails>;
  actorId?: string;
  testOverrides?: RunTestOverrides;
}): Promise<{
  run: InvestigationRunRecord;
  interrupted: boolean;
  pendingProposals: BranchProposalRecord[];
}> {
  const repo = getRepository();
  const bundle = repo.getInvestigationBundle(params.investigationId);
  if (!bundle) {
    throw new Error('Investigasi tidak ditemukan.');
  }

  let version: WorkflowVersionRecord | null = params.versionId
    ? repo.getWorkflowVersion(params.versionId)
    : bundle.investigation.active_version_id
      ? repo.getWorkflowVersion(bundle.investigation.active_version_id)
      : null;

  if (!version) {
    const versions = repo.listWorkflowVersions(params.investigationId);
    version = versions[versions.length - 1] ?? null;
  }

  if (!version) {
    // Auto-bootstrap initial immutable version v1 if none exists
    version = repo.createWorkflowVersion({
      id: `ver-${crypto.randomUUID().slice(0, 12)}`,
      investigation_id: params.investigationId,
      version_number: 1,
      label: 'v1 (Awal)',
      nodes: bundle.investigation.workflow_nodes,
      edges: bundle.investigation.workflow_edges,
      created_by: params.actorId || 'system',
      is_published: true,
      created_at: new Date().toISOString(),
    });
    repo.updateInvestigation(params.investigationId, { active_version_id: version.id });
  }

  const compiled = compileBlueprintStages(version.nodes, version.edges, params.targetNodeId);
  if (compiled.hasCycle) {
    throw new Error('Blueprint alur kerja mengandung siklus dan tidak dapat dijalankan.');
  }
  if (compiled.stages.length === 0) {
    throw new Error('Blueprint alur kerja kosong.');
  }

  const runId = params.runId || `run-${crypto.randomUUID().slice(0, 12)}`;
  const threadId = `thread-${runId}`;
  const guardrails = normalizeGuardrails(params.guardrails);
  const autonomyMode: AutonomyMode = params.autonomyMode ?? 'SEMI_AUTONOMOUS';
  const now = new Date().toISOString();

  const runRecord: InvestigationRunRecord = {
    id: runId,
    investigation_id: params.investigationId,
    workflow_version_id: version.id,
    thread_id: threadId,
    parent_run_id: null,
    forked_from_event_seq: null,
    autonomy_mode: autonomyMode,
    status: 'RUNNING',
    guardrails,
    current_round: 1,
    connector_calls_used: 0,
    tokens_used: 0,
    error_message: null,
    started_at: now,
    ended_at: null,
  };

  repo.createInvestigationRun(runRecord);
  repo.updateInvestigation(params.investigationId, { status: 'RUNNING' });

  if (params.testOverrides) {
    runTestOverrides.set(runId, params.testOverrides);
  }
  getOrCreateAbortController(runId);

  emitRunEvent({
    runId,
    investigationId: params.investigationId,
    eventType: 'RUN_STARTED',
    payload: {
      versionId: version.id,
      versionNumber: version.version_number,
      autonomyMode,
      guardrails,
      stagesCount: compiled.stages.length,
    },
  });

  const compiledGraph = getCompiledGraph();
  try {
    const result = await compiledGraph.invoke(
      {
        runId,
        investigationId: params.investigationId,
        versionId: version.id,
        autonomyMode,
        guardrails,
        stages: compiled.stages,
        stageCursor: 0,
        currentRound: 1,
        scheduledTasks: [],
        taskOutcomes: [],
        connectorCallsUsed: 0,
        tokensUsed: 0,
        newEvidenceIds: [],
        pendingApprovalProposals: [],
        adaptiveEvaluatedRound: 0,
        terminatedReason: null,
        finalStatus: 'COMPLETED',
      },
      {
        configurable: { thread_id: threadId, checkpoint_ns: '' },
        recursionLimit: 60,
      }
    );

    const interrupted = isInterrupted(result);
    const updatedRun = repo.getInvestigationRun(runId) ?? runRecord;
    const pendingProposals = repo
      .listBranchProposals(params.investigationId, runId)
      .filter((p) => p.status === 'PENDING');

    if (!interrupted) {
      runAbortControllers.delete(runId);
      runTestOverrides.delete(runId);
    }

    return {
      run: updatedRun,
      interrupted,
      pendingProposals,
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Kesalahan eksekusi LangGraph.';
    repo.updateInvestigationRun(runId, {
      status: 'FAILED',
      error_message: msg,
      ended_at: new Date().toISOString(),
    });
    repo.updateInvestigation(params.investigationId, { status: 'FAILED' });
    emitRunEvent({
      runId,
      investigationId: params.investigationId,
      eventType: 'RUN_FAILED',
      payload: { error: msg },
    });
    runAbortControllers.delete(runId);
    runTestOverrides.delete(runId);
    throw err;
  }
}

export async function resumeLangGraphRun(params: {
  runId: string;
  actorId?: string;
  decisions?: Record<string, ApprovalDecision>;
}): Promise<{
  run: InvestigationRunRecord;
  interrupted: boolean;
  pendingProposals: BranchProposalRecord[];
}> {
  const repo = getRepository();
  const run = repo.getInvestigationRun(params.runId);
  if (!run) throw new Error('Run investigasi tidak ditemukan.');

  pausedRuns.delete(params.runId);
  getOrCreateAbortController(params.runId);

  const compiledGraph = getCompiledGraph();
  const result = await compiledGraph.invoke(
    new Command({
      resume: {
        actorId: params.actorId || 'analyst',
        decisions: params.decisions || {},
      },
    }),
    {
      configurable: { thread_id: run.thread_id, checkpoint_ns: '' },
      recursionLimit: 60,
    }
  );

  const interrupted = isInterrupted(result);
  const updatedRun = repo.getInvestigationRun(params.runId) ?? run;
  const pendingProposals = repo
    .listBranchProposals(run.investigation_id, params.runId)
    .filter((p) => p.status === 'PENDING');

  if (!interrupted) {
    runAbortControllers.delete(params.runId);
    runTestOverrides.delete(params.runId);
  }

  return { run: updatedRun, interrupted, pendingProposals };
}

export function pauseLangGraphRun(runId: string, actorId = 'analyst'): InvestigationRunRecord | null {
  const repo = getRepository();
  const run = repo.getInvestigationRun(runId);
  if (!run) return null;
  pausedRuns.add(runId);
  const updated = repo.updateInvestigationRun(runId, { status: 'PAUSED' });
  repo.updateInvestigation(run.investigation_id, { status: 'PAUSED' });
  emitRunEvent({
    runId,
    investigationId: run.investigation_id,
    eventType: 'RUN_PAUSED',
    payload: { actorId },
  });
  return updated;
}

export function cancelLangGraphRun(runId: string, actorId = 'analyst'): InvestigationRunRecord | null {
  const repo = getRepository();
  const run = repo.getInvestigationRun(runId);
  if (!run) return null;
  pausedRuns.delete(runId);
  const controller = runAbortControllers.get(runId);
  controller?.abort(new Error('Dibatalkan oleh pengguna.'));
  const updated = repo.updateInvestigationRun(runId, {
    status: 'CANCELLED',
    ended_at: new Date().toISOString(),
  });
  repo.updateInvestigation(run.investigation_id, { status: 'CANCELLED' });
  emitRunEvent({
    runId,
    investigationId: run.investigation_id,
    eventType: 'RUN_CANCELLED',
    payload: { actorId },
  });
  return updated;
}

export async function retryRuntimeTaskIdempotent(params: {
  runId: string;
  taskId: string;
  actorId?: string;
}): Promise<{
  idempotentHit: boolean;
  task: RuntimeTaskRecord;
}> {
  const repo = getRepository();
  const run = repo.getInvestigationRun(params.runId);
  if (!run) throw new Error('Run investigasi tidak ditemukan.');

  const task = repo.getRuntimeTask(params.taskId);
  if (!task || task.run_id !== params.runId) {
    throw new Error('Runtime task tidak ditemukan.');
  }

  // Idempotent short-circuit: already completed tasks must NOT execute external APIs again!
  if (task.status === 'COMPLETED' || task.status === 'CACHED') {
    return { idempotentHit: true, task };
  }

  const version = repo.getWorkflowVersion(run.workflow_version_id);
  const blueprintNode = version?.nodes.find((n) => n.id === task.blueprint_node_id) ?? {
    id: task.blueprint_node_id || task.id,
    type: 'osintNode',
    position: { x: 100, y: 100 },
    data: {
      nodeType: task.node_type,
      label: task.label,
      category: task.category,
      connectorId: task.connector_id ?? undefined,
      agentRole: task.agent_role ?? undefined,
      status: 'QUEUED' as ExecutionState,
      config: task.params as Record<string, string | number | boolean>,
    },
  };

  const nextAttempt = task.attempt + 1;
  const nextIdempotencyKey = buildTaskIdempotencyKey({
    runId: run.id,
    stageIndex: task.stage_index,
    nodeId: blueprintNode.id,
    attempt: nextAttempt,
  });

  const startedMs = Date.now();
  const runningTask: RuntimeTaskRecord = {
    ...task,
    attempt: nextAttempt,
    idempotency_key: nextIdempotencyKey,
    status: 'RUNNING',
    error_message: null,
    started_at: new Date().toISOString(),
  };
  repo.upsertRuntimeTask(runningTask);

  emitRunEvent({
    runId: run.id,
    investigationId: run.investigation_id,
    eventType: 'TASK_RETRIED',
    taskId: runningTask.id,
    blueprintNodeId: blueprintNode.id,
    payload: { attempt: nextAttempt, actorId: params.actorId || 'analyst' },
  });

  const outcome = await executeSingleNodeCore({
    runId: run.id,
    investigationId: run.investigation_id,
    taskRecord: runningTask,
    node: blueprintNode,
    guardrails: run.guardrails,
    connectorCallsSoFar: run.connector_calls_used,
  });

  const finishedTask: RuntimeTaskRecord = {
    ...runningTask,
    status: outcome.status,
    output_preview: outcome.outputPreview,
    error_message: outcome.error ?? null,
    execution_ms: Date.now() - startedMs,
    evidence_count: outcome.evidenceCount,
    provenance_source: outcome.provenanceSource ?? null,
    ended_at: new Date().toISOString(),
  };
  repo.upsertRuntimeTask(finishedTask);

  repo.updateInvestigationRun(run.id, {
    connector_calls_used: run.connector_calls_used + outcome.connectorCallsDelta,
    tokens_used: run.tokens_used + outcome.tokensDelta,
  });

  emitRunEvent({
    runId: run.id,
    investigationId: run.investigation_id,
    eventType: outcome.status === 'FAILED' ? 'TASK_FAILED' : 'TASK_COMPLETED',
    taskId: finishedTask.id,
    blueprintNodeId: blueprintNode.id,
    payload: {
      status: finishedTask.status,
      outputPreview: finishedTask.output_preview,
      error: finishedTask.error_message,
      attempt: nextAttempt,
    },
  });

  return { idempotentHit: false, task: finishedTask };
}

export async function resolveBranchProposalDecision(params: {
  proposalId: string;
  decision: ApprovalDecision;
  actorId: string;
  note?: string;
}): Promise<{
  proposal: BranchProposalRecord;
  promotedVersion: WorkflowVersionRecord | null;
  resumed: boolean;
}> {
  const repo = getRepository();
  const proposal = repo.getBranchProposal(params.proposalId);
  if (!proposal) throw new Error('Proposal cabang tidak ditemukan.');

  const now = new Date().toISOString();
  const nextStatus: BranchProposalStatus =
    params.decision === 'APPROVE_RUN_ONLY'
      ? 'APPROVED_RUN_ONLY'
      : params.decision === 'PROMOTE_TO_WORKFLOW'
        ? 'PROMOTED_TO_WORKFLOW'
        : 'REJECTED';

  const updatedProposal =
    repo.updateBranchProposal(proposal.id, {
      status: nextStatus,
      resolved_by: params.actorId,
      resolved_at: now,
    }) ?? { ...proposal, status: nextStatus, resolved_by: params.actorId, resolved_at: now };

  repo.createApproval({
    id: `apr-${crypto.randomUUID().slice(0, 12)}`,
    proposal_id: proposal.id,
    run_id: proposal.run_id,
    investigation_id: proposal.investigation_id,
    decision: params.decision,
    decided_by: params.actorId,
    note: params.note ?? null,
    created_at: now,
  });

  emitRunEvent({
    runId: proposal.run_id,
    investigationId: proposal.investigation_id,
    eventType: 'PROPOSAL_RESOLVED',
    payload: { proposalId: proposal.id, decision: params.decision, status: nextStatus },
  });

  let promotedVersion: WorkflowVersionRecord | null = null;
  if (params.decision === 'PROMOTE_TO_WORKFLOW') {
    const bundle = repo.getInvestigationBundle(proposal.investigation_id);
    if (!bundle) throw new Error('Investigasi tidak ditemukan.');

    const versions = repo.listWorkflowVersions(proposal.investigation_id);
    const activeVer =
      (bundle.investigation.active_version_id
        ? versions.find((v) => v.id === bundle.investigation.active_version_id)
        : null) ?? versions[versions.length - 1];

    const baseNodes: WorkflowNode[] = activeVer ? [...activeVer.nodes] : [...bundle.investigation.workflow_nodes];
    const baseEdges: WorkflowEdge[] = activeVer ? [...activeVer.edges] : [...bundle.investigation.workflow_edges];

    const newNode = proposalToWorkflowNode(updatedProposal, proposal.id.slice(-6));
    const maxX = baseNodes.reduce((m, n) => Math.max(m, n.position.x), 0);
    newNode.position = { x: maxX + 310, y: 120 };

    const nextNodes = [...baseNodes, newNode];
    const nextEdges = [...baseEdges];

    // Validate blueprint before persisting
    const check = validateWorkflowBlueprint({ nodes: nextNodes, edges: nextEdges });
    if (!check.valid) {
      throw new Error(`Promosi proposal gagal validasi skema: ${check.errors.join('; ')}`);
    }

    const nextNum = versions.reduce((m, v) => Math.max(m, v.version_number), 0) + 1;
    promotedVersion = repo.createWorkflowVersion({
      id: `ver-${crypto.randomUUID().slice(0, 12)}`,
      investigation_id: proposal.investigation_id,
      version_number: nextNum,
      label: `v${nextNum} (+ ${proposal.label})`,
      nodes: nextNodes,
      edges: nextEdges,
      created_by: params.actorId,
      is_published: true,
      created_at: now,
    });

    repo.updateInvestigation(proposal.investigation_id, {
      active_version_id: promotedVersion.id,
      workflow_nodes: nextNodes,
      workflow_edges: nextEdges,
    });

    emitRunEvent({
      runId: proposal.run_id,
      investigationId: proposal.investigation_id,
      eventType: 'VERSION_PUBLISHED',
      payload: {
        versionId: promotedVersion.id,
        versionNumber: promotedVersion.version_number,
        promotedFromProposalId: proposal.id,
      },
    });
  }

  // Resume interrupted LangGraph run when no PENDING proposals remain
  const run = repo.getInvestigationRun(proposal.run_id);
  const remainingPending = repo
    .listBranchProposals(proposal.investigation_id, proposal.run_id)
    .filter((p) => p.status === 'PENDING');

  let resumed = false;
  if (run && run.status === 'AWAITING_APPROVAL' && remainingPending.length === 0) {
    const resolvedAll = repo.listBranchProposals(proposal.investigation_id, proposal.run_id);
    const decisionsMap: Record<string, ApprovalDecision> = {};
    for (const r of resolvedAll) {
      if (r.status === 'APPROVED_RUN_ONLY') decisionsMap[r.id] = 'APPROVE_RUN_ONLY';
      else if (r.status === 'PROMOTED_TO_WORKFLOW') decisionsMap[r.id] = 'PROMOTE_TO_WORKFLOW';
      else if (r.status === 'REJECTED') decisionsMap[r.id] = 'REJECT';
    }
    await resumeLangGraphRun({
      runId: run.id,
      actorId: params.actorId,
      decisions: decisionsMap,
    });
    resumed = true;
  }

  return {
    proposal: updatedProposal,
    promotedVersion,
    resumed,
  };
}

export interface ReconstructedTaskState {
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

export function reconstructTasksAtEventSeq(
  events: ExecutionEventRecord[],
  targetSeq: number
): {
  runStatus: ExecutionState | 'PAUSED' | 'CANCELLED';
  currentRound: number;
  tasks: ReconstructedTaskState[];
  appliedEventsCount: number;
} {
  const ordered = [...events].filter((e) => e.seq <= targetSeq).sort((a, b) => a.seq - b.seq);
  const taskMap = new Map<string, ReconstructedTaskState>();
  let runStatus: ExecutionState | 'PAUSED' | 'CANCELLED' = 'IDLE';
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

export async function forkRunFromCheckpointOrEvent(params: {
  sourceRunId: string;
  checkpointId?: string;
  afterEventSeq?: number;
  autonomyMode?: AutonomyMode;
  guardrails?: Partial<RunGuardrails>;
  actorId?: string;
}): Promise<{
  forkedRun: InvestigationRunRecord;
  copiedTasksCount: number;
}> {
  const repo = getRepository();
  const sourceRun = repo.getInvestigationRun(params.sourceRunId);
  if (!sourceRun) throw new Error('Run sumber untuk fork tidak ditemukan.');

  const events = repo.listExecutionEvents(sourceRun.id);
  const forkSeq =
    params.afterEventSeq ??
    (events.length > 0 ? events[events.length - 1].seq : 0);

  const forkedRunId = `run-${crypto.randomUUID().slice(0, 12)}`;
  const forkedThreadId = `thread-${forkedRunId}`;
  const now = new Date().toISOString();

  // Copy checkpoint tuple cleanly into new thread namespace if available
  const sourceCp = repo.getCheckpointTuple(
    sourceRun.thread_id,
    '',
    params.checkpointId
  );
  if (sourceCp) {
    repo.putCheckpoint({
      thread_id: forkedThreadId,
      checkpoint_ns: '',
      checkpoint_id: sourceCp.checkpoint_id,
      parent_checkpoint_id: sourceCp.parent_checkpoint_id,
      checkpoint_json: sourceCp.checkpoint_json,
      metadata_json: sourceCp.metadata_json,
      created_at: now,
    });
  }

  const forkedRun: InvestigationRunRecord = {
    id: forkedRunId,
    investigation_id: sourceRun.investigation_id,
    workflow_version_id: sourceRun.workflow_version_id,
    thread_id: forkedThreadId,
    parent_run_id: sourceRun.id,
    forked_from_event_seq: forkSeq,
    autonomy_mode: params.autonomyMode ?? sourceRun.autonomy_mode,
    status: 'IDLE',
    guardrails: params.guardrails
      ? normalizeGuardrails(params.guardrails)
      : sourceRun.guardrails,
    current_round: 1,
    connector_calls_used: 0,
    tokens_used: 0,
    error_message: null,
    started_at: now,
    ended_at: null,
  };
  repo.createInvestigationRun(forkedRun);

  const reconstructed = reconstructTasksAtEventSeq(events, forkSeq);
  let copiedTasksCount = 0;
  for (const t of reconstructed.tasks) {
    if (t.status === 'COMPLETED' || t.status === 'CACHED') {
      const clonedTask: RuntimeTaskRecord = {
        id: `task-${crypto.randomUUID().slice(0, 12)}`,
        run_id: forkedRunId,
        investigation_id: sourceRun.investigation_id,
        blueprint_node_id: t.blueprintNodeId,
        parent_task_id: t.taskId,
        node_type: t.nodeType,
        label: t.label,
        category: (CONNECTOR_MAP.has(t.nodeType) ? 'acquisition' : 'processing') as NodeCategory,
        connector_id: null,
        agent_role: null,
        params: {},
        stage_index: 0,
        attempt: t.attempt,
        idempotency_key: buildTaskIdempotencyKey({
          runId: forkedRunId,
          stageIndex: 0,
          nodeId: t.blueprintNodeId || t.taskId,
          attempt: t.attempt,
        }),
        status: t.status,
        output_preview: t.outputPreview,
        error_message: t.errorMessage,
        execution_ms: t.executionMs,
        evidence_count: 0,
        provenance_source: `Forked from ${sourceRun.id} @ seq ${forkSeq}`,
        started_at: now,
        ended_at: now,
      };
      repo.upsertRuntimeTask(clonedTask);
      copiedTasksCount++;
    }
  }

  emitRunEvent({
    runId: forkedRunId,
    investigationId: sourceRun.investigation_id,
    eventType: 'RUN_FORKED',
    payload: {
      sourceRunId: sourceRun.id,
      forkedFromSeq: forkSeq,
      checkpointId: params.checkpointId ?? null,
      copiedTasksCount,
      actorId: params.actorId || 'analyst',
    },
  });

  return { forkedRun, copiedTasksCount };
}
