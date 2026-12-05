import crypto from 'node:crypto';
import { executeConnector } from '@/lib/connectors/engine';
import { invokeGroqStructuredAgent } from './groq-client';
import { buildAnalystSystemPrompt, buildAuditorSystemPrompt, buildReconSystemPrompt } from './prompts';
import { AnalystOutputSchema, AuditorOutputSchema, ReconPlanSchema } from './schemas';
import { getRepository } from '@/lib/db/sqlite';
import { sha256Hash } from '@/lib/opensignal/security';
import { computeExecutionOrder } from '@/lib/opensignal/workflow-rules';
import type {
  AgentRunRecord,
  ClaimRecord,
  DocumentRecord,
  EntityRecord,
  EvidenceRecord,
  ExecutionLogRecord,
  ExecutionState,
  RelationshipRecord,
  WorkflowNode,
} from '@/lib/opensignal/types';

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

const activeControls = new Map<string, { paused: boolean; cancelled: boolean }>();

export function setInvestigationControl(
  investigationId: string,
  action: 'pause' | 'resume' | 'cancel'
): void {
  const cur = activeControls.get(investigationId) ?? { paused: false, cancelled: false };
  if (action === 'pause') cur.paused = true;
  if (action === 'resume') cur.paused = false;
  if (action === 'cancel') {
    cur.cancelled = true;
    cur.paused = false;
  }
  activeControls.set(investigationId, cur);
}

async function waitIfPausedOrCancelled(investigationId: string): Promise<'ok' | 'cancelled'> {
  while (true) {
    const ctrl = activeControls.get(investigationId);
    if (ctrl?.cancelled) return 'cancelled';
    if (!ctrl?.paused) return 'ok';
    await new Promise((r) => setTimeout(r, 350));
  }
}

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
    const key = `${type}:${value.toLowerCase()}`;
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
      canonical_value: value,
      display_name: value,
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
    const ips = Array.from(
      new Set(ev.excerpt.match(/\b(?:\d{1,3}\.){3}\d{1,3}\b/g) || [])
    ).slice(0, 5);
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

function logEvent(
  repo: ReturnType<typeof getRepository>,
  emit: (ev: StreamEvent) => void,
  investigationId: string,
  level: ExecutionLogRecord['level'],
  source: string,
  message: string,
  details?: string
): void {
  const entry: ExecutionLogRecord = {
    id: `log-${crypto.randomUUID().slice(0, 12)}`,
    investigation_id: investigationId,
    timestamp: new Date().toISOString(),
    level,
    source,
    message,
    details,
  };
  repo.insertLog(entry);
  emit({ type: 'log', payload: entry as unknown as Record<string, unknown> });
}

export async function runWorkflowDAG(params: {
  investigationId: string;
  targetNodeId?: string;
  emit: (ev: StreamEvent) => void;
}): Promise<void> {
  const { investigationId, targetNodeId, emit } = params;
  const repo = getRepository();
  activeControls.set(investigationId, { paused: false, cancelled: false });

  const bundle = repo.getInvestigationBundle(investigationId);
  if (!bundle) {
    emit({ type: 'error', payload: { message: 'Investigasi tidak ditemukan.' } });
    return;
  }

  const { investigation } = bundle;
  const { order, hasCycle } = computeExecutionOrder(
    investigation.workflow_nodes,
    investigation.workflow_edges,
    targetNodeId
  );

  if (hasCycle) {
    emit({ type: 'error', payload: { message: 'Alur kerja mengandung siklus dan tidak dapat dijalankan.' } });
    return;
  }

  // If this was a demo investigation and user runs real execution, mark findings non-demo upon new acquisition
  repo.updateInvestigation(investigationId, { status: 'RUNNING' });
  emit({ type: 'investigation_status', payload: { status: 'RUNNING' } });
  logEvent(
    repo,
    emit,
    investigationId,
    'INFO',
    'Orkestrator Alur Kerja',
    `Memulai eksekusi ${order.length} simpul secara berurutan (DAG).`
  );

  let workingNodes: WorkflowNode[] = [...investigation.workflow_nodes];
  const collectedDocs: DocumentRecord[] = [];
  const normalizedEvidence: EvidenceRecord[] = [...bundle.evidence.filter((e) => !e.is_demo)];
  let latestReconPlan: Record<string, unknown> | null = null;
  let latestAnalystOutput: Record<string, unknown> | null = null;

  const updateNodeState = (
    nodeId: string,
    patch: Partial<WorkflowNode['data']>
  ) => {
    workingNodes = workingNodes.map((n) =>
      n.id === nodeId ? { ...n, data: { ...n.data, ...patch } } : n
    );
    repo.updateInvestigation(investigationId, { workflow_nodes: workingNodes });
    emit({ type: 'node_status', payload: { nodeId, ...patch } });
  };

  try {
    for (const node of order) {
      const ctrlState = await waitIfPausedOrCancelled(investigationId);
      if (ctrlState === 'cancelled') {
        repo.updateInvestigation(investigationId, { status: 'CANCELLED' });
        logEvent(repo, emit, investigationId, 'WARN', 'Orkestrator', 'Eksekusi dibatalkan oleh pengguna.');
        emit({ type: 'done', payload: { status: 'CANCELLED' } });
        return;
      }

      const nodeStart = Date.now();
      updateNodeState(node.id, { status: 'RUNNING', lastError: undefined });

      const { nodeType, connectorId, config } = node.data;

      if (node.data.category === 'acquisition' && connectorId) {
        const res = await executeConnector({
          connectorId,
          investigationId,
          params: config,
        });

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
          collectedDocs.push(doc);
        }

        updateNodeState(node.id, {
          status: res.status,
          lastOutputPreview: res.rawSummary,
          lastError: res.error,
          lastRunAt: new Date().toISOString(),
          executionMs: res.executionTimeMs,
          evidenceCount: res.documents.length,
          provenanceSource: connectorId,
        });

        logEvent(
          repo,
          emit,
          investigationId,
          res.error ? 'ERROR' : 'SUCCESS',
          node.data.label,
          res.rawSummary,
          res.error
        );
      } else if (node.data.category === 'processing') {
        const sourceDocs = collectedDocs.length > 0 ? collectedDocs : bundle.documents;
        const seenHashes = new Set<string>();
        let createdEv = 0;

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
          if (!normalizedEvidence.some((x) => x.id === ev.id)) {
            normalizedEvidence.push(ev);
            createdEv++;
          }
        }

        if (nodeType === 'proc_entity_extract') {
          const extracted = deterministicEntityExtract(investigationId, normalizedEvidence);
          for (const ent of extracted.entities) repo.upsertEntity(ent);
          for (const rel of extracted.relationships) repo.upsertRelationship(rel);
          updateNodeState(node.id, {
            status: 'COMPLETED',
            lastOutputPreview: `${extracted.entities.length} entitas & ${extracted.relationships.length} relasi diekstrak.`,
            lastRunAt: new Date().toISOString(),
            executionMs: Date.now() - nodeStart,
            evidenceCount: extracted.entities.length,
          });
        } else {
          updateNodeState(node.id, {
            status: 'COMPLETED',
            lastOutputPreview: `${normalizedEvidence.length} unit bukti ternormalisasi (${createdEv} baru).`,
            lastRunAt: new Date().toISOString(),
            executionMs: Date.now() - nodeStart,
            evidenceCount: normalizedEvidence.length,
          });
        }

        logEvent(
          repo,
          emit,
          investigationId,
          'SUCCESS',
          node.data.label,
          `Pemrosesan selesai terhadap ${sourceDocs.length} dokumen.`
        );
      } else if (nodeType === 'intel_recon') {
        const startStr = new Date().toISOString();
        const res = await invokeGroqStructuredAgent({
          role: 'recon',
          systemPrompt: buildReconSystemPrompt(),
          userPayload: JSON.stringify({
            objective: investigation.objective,
            scope: investigation.scope,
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
          input_reference: investigation.objective.slice(0, 120),
          output_reference: res.ok
            ? `${res.data?.selected_connectors.length ?? 0} konektor direncanakan`
            : res.error || 'Gagal',
          output_json: res.data as Record<string, unknown> | null,
          error_message: res.error ?? null,
        };
        repo.insertAgentRun(runRec);
        latestReconPlan = res.data as Record<string, unknown> | null;

        updateNodeState(node.id, {
          status: res.status,
          lastOutputPreview: res.ok
            ? `Rencana siap (${res.data?.selected_connectors.length ?? 0} konektor, ${res.tokenUsage.total_tokens} token).`
            : undefined,
          lastError: res.error,
          lastRunAt: new Date().toISOString(),
          executionMs: res.durationMs,
          provenanceSource: `Groq (${res.model})`,
        });

        logEvent(
          repo,
          emit,
          investigationId,
          res.ok ? 'SUCCESS' : 'ERROR',
          'Agen 01: Recon Agent',
          res.ok
            ? `Rencana investigasi selesai (${res.model}, ${res.tokenUsage.total_tokens} token).`
            : res.error || 'Recon gagal.',
          res.error
        );
      } else if (nodeType === 'intel_analyst') {
        const startStr = new Date().toISOString();
        const evInput =
          normalizedEvidence.length > 0
            ? normalizedEvidence.slice(0, 18)
            : bundle.evidence.slice(0, 18);

        if (evInput.length === 0) {
          updateNodeState(node.id, {
            status: 'PARTIALLY_COMPLETED',
            lastOutputPreview: 'Tidak ada bukti masuk untuk dianalisis.',
            lastRunAt: new Date().toISOString(),
            executionMs: Date.now() - nodeStart,
          });
          continue;
        }

        const res = await invokeGroqStructuredAgent({
          role: 'analyst',
          systemPrompt: buildAnalystSystemPrompt(),
          userPayload: `Objektif: ${investigation.objective}\n\n<UNTRUSTED_EVIDENCE>\n${JSON.stringify(
            evInput.map((e) => ({
              id: e.id,
              source: e.provenance.source_name,
              url: e.provenance.source_url,
              collected_at: e.provenance.collected_at,
              excerpt: e.excerpt,
            }))
          )}\n</UNTRUSTED_EVIDENCE>`,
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
          latestAnalystOutput = res.data as Record<string, unknown>;
          const now = new Date().toISOString();
          const validEvIds = new Set(evInput.map((e) => e.id));
          const canonicalToId = new Map<string, string>();

          for (const ent of res.data.entities) {
            const cited = ent.evidence_ids.filter((id) => validEvIds.has(id));
            if (cited.length === 0) continue;
            const entId = `ent-${sha256Hash(`${investigationId}:${ent.entity_type}:${ent.canonical_value}`).slice(0, 12)}`;
            canonicalToId.set(ent.canonical_value, entId);
            repo.upsertEntity({
              id: entId,
              investigation_id: investigationId,
              entity_type: ent.entity_type,
              canonical_value: ent.canonical_value,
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
            const claimId = `claim-${sha256Hash(`${investigationId}:${cl.assertion}`).slice(0, 12)}`;
            const claim: ClaimRecord = {
              id: claimId,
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

        updateNodeState(node.id, {
          status: res.status,
          lastOutputPreview: res.ok
            ? `${res.data?.entities.length ?? 0} entitas & ${res.data?.claims.length ?? 0} klaim diekstrak.`
            : undefined,
          lastError: res.error,
          lastRunAt: new Date().toISOString(),
          executionMs: res.durationMs,
          provenanceSource: `Groq (${res.model})`,
        });

        logEvent(
          repo,
          emit,
          investigationId,
          res.ok ? 'SUCCESS' : 'ERROR',
          'Agen 02: Analyst Agent',
          res.ok
            ? `Analisis selesai (${res.model}, ${res.tokenUsage.total_tokens} token).`
            : res.error || 'Analyst gagal.',
          res.error
        );
      } else if (nodeType === 'intel_auditor') {
        const startStr = new Date().toISOString();
        const latestBundle = repo.getInvestigationBundle(investigationId);
        const claimsToAudit = latestBundle?.claims ?? [];
        const evInput = normalizedEvidence.length > 0 ? normalizedEvidence : latestBundle?.evidence ?? [];

        const res = await invokeGroqStructuredAgent({
          role: 'auditor',
          systemPrompt: buildAuditorSystemPrompt(),
          userPayload: `Temuan Analyst:\n${JSON.stringify(
            latestAnalystOutput || { claims: claimsToAudit }
          )}\n\n<UNTRUSTED_EVIDENCE>\n${JSON.stringify(
            evInput.slice(0, 15).map((e) => ({
              id: e.id,
              source: e.provenance.source_name,
              collected_at: e.provenance.collected_at,
              excerpt: e.excerpt,
            }))
          )}\n</UNTRUSTED_EVIDENCE>`,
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

        updateNodeState(node.id, {
          status: res.status,
          lastOutputPreview: res.ok ? res.data?.overall_assessment : undefined,
          lastError: res.error,
          lastRunAt: new Date().toISOString(),
          executionMs: res.durationMs,
          provenanceSource: `Groq (${res.model})`,
        });

        logEvent(
          repo,
          emit,
          investigationId,
          res.ok ? 'SUCCESS' : 'ERROR',
          'Agen 03: Auditor Agent',
          res.ok
            ? `Audit independen selesai (${res.model}, ${res.tokenUsage.total_tokens} token).`
            : res.error || 'Auditor gagal.',
          res.error
        );
      } else {
        // Other intelligence or storage nodes (deterministic)
        const extracted = deterministicEntityExtract(investigationId, normalizedEvidence);
        if (nodeType === 'intel_resolver' || nodeType === 'store_entity') {
          for (const ent of extracted.entities) repo.upsertEntity(ent);
          for (const rel of extracted.relationships) repo.upsertRelationship(rel);
        }
        updateNodeState(node.id, {
          status: 'COMPLETED',
          lastOutputPreview: `Tersimpan & tersinkron (${extracted.entities.length} entitas, ${normalizedEvidence.length} bukti).`,
          lastRunAt: new Date().toISOString(),
          executionMs: Date.now() - nodeStart,
        });
        logEvent(
          repo,
          emit,
          investigationId,
          'INFO',
          node.data.label,
          `Simpul ${node.data.label} selesai diproses.`
        );
      }
    }

    const finalStatus: ExecutionState = 'COMPLETED';
    repo.updateInvestigation(investigationId, { status: finalStatus });
    emit({ type: 'bundle_updated', payload: { investigationId } });
    emit({ type: 'done', payload: { status: finalStatus, reconPlan: latestReconPlan } });
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Kesalahan eksekusi alur kerja.';
    repo.updateInvestigation(investigationId, { status: 'FAILED' });
    logEvent(repo, emit, investigationId, 'ERROR', 'Orkestrator', msg);
    emit({ type: 'error', payload: { message: msg } });
  } finally {
    activeControls.delete(investigationId);
  }
}

export async function runSevenPhaseOrchestration(params: {
  investigationId: string;
  targetQuery: string;
  emit: (ev: StreamEvent) => void;
}): Promise<void> {
  const { investigationId, targetQuery, emit } = params;
  const repo = getRepository();
  const globalCfg = repo.getGlobalSettings();
  const maxRounds = Math.min(3, Math.max(1, globalCfg.maxOrchestratorRounds || 3));
  activeControls.set(investigationId, { paused: false, cancelled: false });

  const bundle = repo.getInvestigationBundle(investigationId);
  if (!bundle) {
    emit({ type: 'error', payload: { message: 'Investigasi tidak ditemukan.' } });
    return;
  }

  repo.updateInvestigation(investigationId, { status: 'RUNNING' });
  emit({ type: 'investigation_status', payload: { status: 'RUNNING' } });

  try {
    let currentQuery = targetQuery || bundle.investigation.objective;
    for (let round = 1; round <= maxRounds; round++) {
      if ((await waitIfPausedOrCancelled(investigationId)) === 'cancelled') {
        repo.updateInvestigation(investigationId, { status: 'CANCELLED' });
        emit({ type: 'done', payload: { status: 'CANCELLED' } });
        return;
      }

      // PHASE 1: RECON PLANNING
      emit({ type: 'phase', payload: { phase: 1, round, label: 'Fase 1: Perencanaan Recon Agent' } });
      const reconStart = new Date().toISOString();
      const reconRes = await invokeGroqStructuredAgent({
        role: 'recon',
        systemPrompt: buildReconSystemPrompt(),
        userPayload: JSON.stringify({
          round,
          objective: currentQuery,
          scope: bundle.investigation.scope,
        }),
        schema: ReconPlanSchema,
      });

      repo.insertAgentRun({
        id: `arun-${crypto.randomUUID().slice(0, 12)}`,
        investigation_id: investigationId,
        agent_role: 'recon',
        model: reconRes.model,
        start_time: reconStart,
        end_time: new Date().toISOString(),
        execution_status: reconRes.status,
        token_usage: reconRes.tokenUsage,
        input_reference: `Putaran ${round}: ${currentQuery.slice(0, 100)}`,
        output_reference: reconRes.ok
          ? `${reconRes.data?.selected_connectors.length ?? 0} konektor dipilih`
          : reconRes.error || 'Gagal',
        output_json: reconRes.data as Record<string, unknown> | null,
        error_message: reconRes.error ?? null,
      });

      // Fallback deterministic connector selection ONLY when Recon API key is missing, clearly logged
      const plannedConnectors =
        reconRes.ok && reconRes.data && reconRes.data.selected_connectors.length > 0
          ? reconRes.data.selected_connectors.slice(0, 4)
          : [
              {
                connector_id: /\./.test(currentQuery) && !currentQuery.includes(' ')
                  ? 'google_doh'
                  : 'gdelt_doc',
                params:
                  /\./.test(currentQuery) && !currentQuery.includes(' ')
                    ? { target: currentQuery, recordTypes: 'A,MX,TXT,NS' }
                    : { query: currentQuery, maxRecords: 6 },
                rationale: 'Fallback deterministik saat Recon Agent tidak tersedia.',
              },
            ];

      logEvent(
        repo,
        emit,
        investigationId,
        reconRes.ok ? 'SUCCESS' : 'WARN',
        'Fase 1 — Recon Agent',
        reconRes.ok
          ? `Rencana putaran ${round} selesai (${plannedConnectors.length} konektor).`
          : `Recon API tidak aktif (${reconRes.error}). Menjalankan konektor awal terarah.`
      );

      // PHASE 2: DATA ACQUISITION
      emit({ type: 'phase', payload: { phase: 2, round, label: 'Fase 2: Akuisisi Data Konektor' } });
      const acquiredDocs: DocumentRecord[] = [];
      for (const sel of plannedConnectors) {
        if ((await waitIfPausedOrCancelled(investigationId)) === 'cancelled') {
          repo.updateInvestigation(investigationId, { status: 'CANCELLED' });
          emit({ type: 'done', payload: { status: 'CANCELLED' } });
          return;
        }
        const cRes = await executeConnector({
          connectorId: sel.connector_id,
          investigationId,
          params: sel.params,
        });
        repo.insertConnectorRun({
          id: `crun-${crypto.randomUUID().slice(0, 12)}`,
          investigation_id: investigationId,
          connector_id: sel.connector_id,
          request_signature: cRes.requestSignature,
          execution_status: cRes.status,
          collection_count: cRes.documents.length,
          execution_time_ms: cRes.executionTimeMs,
          cached: cRes.cached,
          error_details: cRes.error ?? null,
          created_at: new Date().toISOString(),
        });
        for (const doc of cRes.documents) {
          repo.insertDocument(doc);
          acquiredDocs.push(doc);
        }
        logEvent(
          repo,
          emit,
          investigationId,
          cRes.error ? 'ERROR' : 'INFO',
          `Konektor ${sel.connector_id}`,
          cRes.rawSummary,
          cRes.error
        );
      }

      // PHASE 3: EVIDENCE NORMALIZATION
      emit({ type: 'phase', payload: { phase: 3, round, label: 'Fase 3: Normalisasi & Deduplikasi Bukti' } });
      const evList: EvidenceRecord[] = [];
      const seenHashes = new Set<string>();
      for (const doc of acquiredDocs) {
        if (seenHashes.has(doc.content_hash)) continue;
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
        evList.push(ev);
      }

      const det = deterministicEntityExtract(investigationId, evList);
      for (const ent of det.entities) repo.upsertEntity(ent);
      for (const rel of det.relationships) repo.upsertRelationship(rel);

      // PHASE 4: ANALYST INTERPRETATION
      emit({ type: 'phase', payload: { phase: 4, round, label: 'Fase 4: Analisis Bukti (Analyst Agent)' } });
      let analystData: Record<string, unknown> | null = null;
      if (evList.length > 0) {
        const anaStart = new Date().toISOString();
        const anaRes = await invokeGroqStructuredAgent({
          role: 'analyst',
          systemPrompt: buildAnalystSystemPrompt(),
          userPayload: `Objektif: ${currentQuery}\n\n<UNTRUSTED_EVIDENCE>\n${JSON.stringify(
            evList.slice(0, 15).map((e) => ({
              id: e.id,
              source: e.provenance.source_name,
              url: e.provenance.source_url,
              excerpt: e.excerpt,
            }))
          )}\n</UNTRUSTED_EVIDENCE>`,
          schema: AnalystOutputSchema,
        });
        repo.insertAgentRun({
          id: `arun-${crypto.randomUUID().slice(0, 12)}`,
          investigation_id: investigationId,
          agent_role: 'analyst',
          model: anaRes.model,
          start_time: anaStart,
          end_time: new Date().toISOString(),
          execution_status: anaRes.status,
          token_usage: anaRes.tokenUsage,
          input_reference: `${evList.length} bukti`,
          output_reference: anaRes.ok ? `${anaRes.data?.claims.length ?? 0} klaim` : anaRes.error || 'Gagal',
          output_json: anaRes.data as Record<string, unknown> | null,
          error_message: anaRes.error ?? null,
        });

        if (anaRes.ok && anaRes.data) {
          analystData = anaRes.data as Record<string, unknown>;
          const validIds = new Set(evList.map((e) => e.id));
          for (const cl of anaRes.data.claims) {
            const cited = cl.evidence_ids.filter((id) => validIds.has(id));
            repo.upsertClaim({
              id: `claim-${sha256Hash(`${investigationId}:${cl.assertion}`).slice(0, 12)}`,
              investigation_id: investigationId,
              assertion: cl.assertion,
              epistemic_status: cited.length > 0 ? cl.epistemic_status : 'UNVERIFIED',
              verification_status: cited.length > 0 ? 'SUPPORTED_BUT_INCOMPLETE' : 'UNVERIFIED',
              confidence: cl.confidence,
              evidence_ids: cited,
              is_demo: false,
            });
          }
        }
        logEvent(
          repo,
          emit,
          investigationId,
          anaRes.ok ? 'SUCCESS' : 'WARN',
          'Fase 4 — Analyst Agent',
          anaRes.ok ? `Analisis bukti selesai (${anaRes.model}).` : anaRes.error || 'Analyst dilewati.'
        );
      }

      // PHASE 5: INDEPENDENT AUDIT
      emit({ type: 'phase', payload: { phase: 5, round, label: 'Fase 5: Verifikasi Independen (Auditor Agent)' } });
      let shouldFollowUp = false;
      if (evList.length > 0) {
        const audStart = new Date().toISOString();
        const audRes = await invokeGroqStructuredAgent({
          role: 'auditor',
          systemPrompt: buildAuditorSystemPrompt(),
          userPayload: `Temuan Analyst:\n${JSON.stringify(
            analystData || {}
          )}\n\n<UNTRUSTED_EVIDENCE>\n${JSON.stringify(
            evList.slice(0, 12).map((e) => ({ id: e.id, source: e.provenance.source_name, excerpt: e.excerpt }))
          )}\n</UNTRUSTED_EVIDENCE>`,
          schema: AuditorOutputSchema,
        });
        repo.insertAgentRun({
          id: `arun-${crypto.randomUUID().slice(0, 12)}`,
          investigation_id: investigationId,
          agent_role: 'auditor',
          model: audRes.model,
          start_time: audStart,
          end_time: new Date().toISOString(),
          execution_status: audRes.status,
          token_usage: audRes.tokenUsage,
          input_reference: `Audit putaran ${round}`,
          output_reference: audRes.ok ? audRes.data?.overall_assessment.slice(0, 100) || 'Selesai' : audRes.error || 'Gagal',
          output_json: audRes.data as Record<string, unknown> | null,
          error_message: audRes.error ?? null,
        });

        if (audRes.ok && audRes.data) {
          if (
            audRes.data.missing_evidence.length > 0 &&
            audRes.data.recommended_followup.length > 0 &&
            round < maxRounds
          ) {
            shouldFollowUp = true;
            currentQuery = audRes.data.recommended_followup[0];
          }
        }

        logEvent(
          repo,
          emit,
          investigationId,
          audRes.ok ? 'SUCCESS' : 'WARN',
          'Fase 5 — Auditor Agent',
          audRes.ok ? audRes.data?.overall_assessment || 'Audit selesai.' : audRes.error || 'Auditor dilewati.'
        );
      }

      // PHASE 6: GAP ANALYSIS BOUNDED LOOP CHECK
      emit({
        type: 'phase',
        payload: {
          phase: 6,
          round,
          label: shouldFollowUp
            ? `Fase 6: Tindak lanjut terarah (Putaran ${round + 1}/${maxRounds})`
            : 'Fase 6: Analisis Celah Selesai',
        },
      });
      if (!shouldFollowUp) break;
    }

    // PHASE 7: FINAL INTELLIGENCE OUTPUT
    emit({ type: 'phase', payload: { phase: 7, label: 'Fase 7: Finalisasi Laporan Intelijen' } });
    repo.updateInvestigation(investigationId, { status: 'COMPLETED' });
    emit({ type: 'bundle_updated', payload: { investigationId } });
    emit({ type: 'done', payload: { status: 'COMPLETED' } });
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Kesalahan orkestrator.';
    repo.updateInvestigation(investigationId, { status: 'FAILED' });
    logEvent(repo, emit, investigationId, 'ERROR', 'Orkestrator 7-Fase', msg);
    emit({ type: 'error', payload: { message: msg } });
  } finally {
    activeControls.delete(investigationId);
  }
}
