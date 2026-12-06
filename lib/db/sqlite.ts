import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { isCloudflareWorkers, loadSqliteEngine, type EngineDatabase } from './sql-engine';
import { buildDemoInvestigationBundle } from './seed';
import { runSqliteMigrations, type SqliteDatabaseLike } from './migrations';
import { decryptSecretAtRest, encryptSecretAtRest, redactSecrets } from '@/lib/opensignal/security';
import type {
  AuthCredentialRecord,
  CheckpointRow,
  CheckpointWriteRow,
  InvestigationBundle,
  InvestigationRepository,
  RuntimeGlobalSettings,
  StoredAgentSettings,
} from './types';
import type {
  AgentRole,
  AgentRunRecord,
  ApprovalRecord,
  AuditLogRecord,
  BranchProposalRecord,
  ClaimRecord,
  ConnectorRunRecord,
  DocumentRecord,
  EntityRecord,
  EvidenceRecord,
  ExecutionEventRecord,
  ExecutionLogRecord,
  InvestigationRecord,
  InvestigationRunRecord,
  RelationshipRecord,
  RuntimeTaskRecord,
  WorkflowTemplateRecord,
  WorkflowVersionRecord,
} from '@/lib/opensignal/types';

type SqliteClosableDatabase = EngineDatabase;

// Resolved once per isolate/process: sql.js on Workers, file-backed SQLite elsewhere.
const sqliteEngine = await loadSqliteEngine();

function safeJsonParse<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export function resolveSqlitePath(explicitPath?: string): string {
  // Workers has no persistent filesystem; keep the workspace in isolate memory.
  if (isCloudflareWorkers()) return ':memory:';

  const chosen =
    explicitPath?.trim() ||
    process.env.OPENSIGNAL_DB_PATH?.trim() ||
    path.join(process.cwd(), '.data', 'opensignal.sqlite');

  if (chosen === ':memory:') return chosen;

  const dir = path.dirname(chosen);
  try {
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    fs.accessSync(dir, fs.constants.W_OK);
    return chosen;
  } catch {
    const fallback = path.join('/tmp', 'opensignal.sqlite');
    const fbDir = path.dirname(fallback);
    if (!fs.existsSync(fbDir)) fs.mkdirSync(fbDir, { recursive: true });
    return fallback;
  }
}

export class SqliteInvestigationRepository implements InvestigationRepository {
  private db: SqliteClosableDatabase;
  public readonly resolvedPath: string;

  constructor(dbPath?: string) {
    this.resolvedPath = resolveSqlitePath(dbPath);
    this.db = sqliteEngine.open(this.resolvedPath);
    this.db.exec('PRAGMA foreign_keys = ON;');
    runSqliteMigrations(this.db);
    this.seedIfEmpty();
  }

  close(): void {
    try {
      this.db.close();
    } catch {
      // ignore close errors
    }
  }

  private seedIfEmpty(): void {
    const countRow = this.db
      .prepare('SELECT COUNT(*) AS cnt FROM investigations')
      .get() as { cnt: number };
    if (countRow.cnt === 0) {
      const bundle = buildDemoInvestigationBundle();
      this.db.exec('BEGIN IMMEDIATE');
      try {
        this.createInvestigation({
          ...bundle.investigation,
          owner_id: 'default-analyst',
        });
        for (const doc of bundle.documents) this.insertDocument(doc);
        for (const ev of bundle.evidence) this.insertEvidence(ev);
        for (const ent of bundle.entities) this.upsertEntity(ent);
        for (const rel of bundle.relationships) this.upsertRelationship(rel);
        for (const cl of bundle.claims) this.upsertClaim(cl);
        for (const ar of bundle.agentRuns) this.insertAgentRun(ar);
        for (const cr of bundle.connectorRuns) this.insertConnectorRun(cr);
        for (const lg of bundle.logs) this.insertLog(lg);
        this.db.exec('COMMIT');
      } catch (err) {
        this.db.exec('ROLLBACK');
        throw err;
      }
    }

    // Backfill v1 immutable workflow version for any investigation missing versions
    const invsWithoutVer = this.db
      .prepare(
        `SELECT i.* FROM investigations i
         LEFT JOIN workflow_versions v ON v.investigation_id = i.id
         WHERE v.id IS NULL`
      )
      .all() as Record<string, unknown>[];

    for (const row of invsWithoutVer) {
      const inv = this.rowToInvestigation(row);
      const versionId = `ver-${crypto.randomUUID().slice(0, 12)}`;
      this.createWorkflowVersion({
        id: versionId,
        investigation_id: inv.id,
        version_number: 1,
        label: inv.is_demo ? 'v1 (Contoh Bawaan)' : 'v1 (Awal)',
        nodes: inv.workflow_nodes,
        edges: inv.workflow_edges,
        created_by: inv.owner_id || 'default-analyst',
        is_published: true,
        created_at: inv.created_at,
      });
      this.db
        .prepare('UPDATE investigations SET active_version_id = ? WHERE id = ?')
        .run(versionId, inv.id);
    }

    const gRow = this.db
      .prepare('SELECT COUNT(*) AS cnt FROM global_settings')
      .get() as { cnt: number };
    if (gRow.cnt === 0) {
      this.db
        .prepare(
          'INSERT INTO global_settings (id, shared_key_fallback_enabled, max_orchestrator_rounds) VALUES (1, 0, 5)'
        )
        .run();
    }

    const defaultModels: Record<AgentRole, string> = {
      recon: process.env.GROQ_RECON_MODEL || 'openai/gpt-oss-120b',
      analyst: process.env.GROQ_ANALYST_MODEL || 'qwen/qwen3.8-27b',
      auditor: process.env.GROQ_AUDITOR_MODEL || 'openai/gpt-oss-120b',
    };

    try {
      this.db
        .prepare(
          "UPDATE agent_settings SET model = CASE WHEN role IN ('recon', 'auditor') THEN 'openai/gpt-oss-120b' ELSE 'qwen/qwen3.8-27b' END WHERE model LIKE '%llama%'"
        )
        .run();
    } catch {
      // ignore
    }

    for (const role of ['recon', 'analyst', 'auditor'] as AgentRole[]) {
      const existing = this.db
        .prepare('SELECT role FROM agent_settings WHERE role = ?')
        .get(role);
      if (!existing) {
        this.db
          .prepare(
            'INSERT INTO agent_settings (role, runtime_api_key, model, max_tokens_budget) VALUES (?, NULL, ?, 4096)'
          )
          .run(role, defaultModels[role]);
      }
    }

    const tplCount = this.db
      .prepare('SELECT COUNT(*) AS cnt FROM workflow_templates')
      .get() as { cnt: number };
    if (tplCount.cnt === 0) {
      const now = new Date().toISOString();
      const builtins: WorkflowTemplateRecord[] = [
        {
          id: 'tpl-domain-infra',
          name: 'Pemetaan Infrastruktur Domain & Arsip',
          description: 'Pipeline paralel DoH DNS + Wayback Machine → Normalisasi → NER + Analyst → Auditor.',
          category: 'Infrastruktur',
          created_by: 'system',
          is_builtin: true,
          created_at: now,
          nodes: [
            {
              id: 'tpl-dns',
              type: 'osintNode',
              position: { x: 40, y: 60 },
              data: {
                nodeType: 'acq_dns',
                label: 'Lookup DNS (DoH)',
                category: 'acquisition',
                connectorId: 'google_doh',
                status: 'IDLE',
                config: { target: 'example.org', recordTypes: 'A,MX,TXT,NS', provider: 'google' },
              },
            },
            {
              id: 'tpl-wb',
              type: 'osintNode',
              position: { x: 40, y: 220 },
              data: {
                nodeType: 'acq_archive',
                label: 'Arsip Historis Wayback',
                category: 'acquisition',
                connectorId: 'wayback_available',
                status: 'IDLE',
                config: { url: 'example.org', limit: 10 },
              },
            },
            {
              id: 'tpl-norm',
              type: 'osintNode',
              position: { x: 360, y: 140 },
              data: {
                nodeType: 'proc_normalizer',
                label: 'Normalisasi Konten',
                category: 'processing',
                status: 'IDLE',
                config: { isolatePromptInjection: true },
              },
            },
            {
              id: 'tpl-analyst',
              type: 'osintNode',
              position: { x: 680, y: 140 },
              data: {
                nodeType: 'intel_analyst',
                label: 'Agen 02: Analyst Agent',
                category: 'intelligence',
                agentRole: 'analyst',
                status: 'IDLE',
                config: { strictEvidenceCitations: true },
              },
            },
            {
              id: 'tpl-auditor',
              type: 'osintNode',
              position: { x: 1000, y: 140 },
              data: {
                nodeType: 'intel_auditor',
                label: 'Agen 03: Auditor Agent',
                category: 'intelligence',
                agentRole: 'auditor',
                status: 'IDLE',
                config: { challengeClaims: true },
              },
            },
          ],
          edges: [
            { id: 'e-dns-norm', source: 'tpl-dns', target: 'tpl-norm', label: 'DNS' },
            { id: 'e-wb-norm', source: 'tpl-wb', target: 'tpl-norm', label: 'Arsip' },
            { id: 'e-norm-ana', source: 'tpl-norm', target: 'tpl-analyst', label: 'Bukti' },
            { id: 'e-ana-aud', source: 'tpl-analyst', target: 'tpl-auditor', label: 'Temuan' },
          ],
        },
        {
          id: 'tpl-software-cve',
          name: 'Audit Rantai Pasok Paket & CVE (OSV)',
          description: 'Mengambil metadata npm/PyPI dan advisori kerentanan OSV, dilanjutkan ekstraksi entitas.',
          category: 'Keamanan Perangkat Lunak',
          created_by: 'system',
          is_builtin: true,
          created_at: now,
          nodes: [
            {
              id: 'tpl-pkg',
              type: 'osintNode',
              position: { x: 40, y: 60 },
              data: {
                nodeType: 'acq_package',
                label: 'Registri Paket (PyPI/npm)',
                category: 'acquisition',
                connectorId: 'npm_registry',
                status: 'IDLE',
                config: { ecosystem: 'npm', packageName: 'lodash' },
              },
            },
            {
              id: 'tpl-osv',
              type: 'osintNode',
              position: { x: 40, y: 220 },
              data: {
                nodeType: 'acq_vuln',
                label: 'Pencarian Kerentanan OSV',
                category: 'acquisition',
                connectorId: 'osv_api',
                status: 'IDLE',
                config: { ecosystem: 'npm', packageName: 'lodash' },
              },
            },
            {
              id: 'tpl-norm',
              type: 'osintNode',
              position: { x: 360, y: 140 },
              data: {
                nodeType: 'proc_normalizer',
                label: 'Normalisasi Konten',
                category: 'processing',
                status: 'IDLE',
                config: { isolatePromptInjection: true },
              },
            },
            {
              id: 'tpl-ner',
              type: 'osintNode',
              position: { x: 680, y: 140 },
              data: {
                nodeType: 'proc_entity_extract',
                label: 'Ekstraksi Entitas (NER)',
                category: 'processing',
                status: 'IDLE',
                config: { extractDomains: true, extractIps: true, extractCves: true },
              },
            },
          ],
          edges: [
            { id: 'e-pkg-norm', source: 'tpl-pkg', target: 'tpl-norm', label: 'Paket' },
            { id: 'e-osv-norm', source: 'tpl-osv', target: 'tpl-norm', label: 'CVE' },
            { id: 'e-norm-ner', source: 'tpl-norm', target: 'tpl-ner', label: 'Bukti' },
          ],
        },
      ];
      for (const tpl of builtins) {
        this.createWorkflowTemplate(tpl);
      }
    }
  }

  private rowToInvestigation(row: Record<string, unknown>): InvestigationRecord {
    return {
      id: String(row.id),
      title: String(row.title),
      objective: String(row.objective),
      scope: safeJsonParse(String(row.scope_json), []),
      status: String(row.status) as InvestigationRecord['status'],
      is_demo: Boolean(row.is_demo),
      owner_id: row.owner_id ? String(row.owner_id) : 'default-analyst',
      active_version_id: row.active_version_id ? String(row.active_version_id) : null,
      created_at: String(row.created_at),
      updated_at: String(row.updated_at),
      workflow_nodes: safeJsonParse(String(row.workflow_nodes_json), []),
      workflow_edges: safeJsonParse(String(row.workflow_edges_json), []),
    };
  }

  listInvestigations(ownerId?: string): InvestigationRecord[] {
    const rows = ownerId
      ? (this.db
          .prepare(
            "SELECT * FROM investigations WHERE owner_id = ? OR owner_id = 'default-analyst' ORDER BY updated_at DESC"
          )
          .all(ownerId) as Record<string, unknown>[])
      : (this.db
          .prepare('SELECT * FROM investigations ORDER BY updated_at DESC')
          .all() as Record<string, unknown>[]);
    return rows.map((r) => this.rowToInvestigation(r));
  }

  getInvestigationBundle(id: string): InvestigationBundle | null {
    const invRow = this.db
      .prepare('SELECT * FROM investigations WHERE id = ?')
      .get(id) as Record<string, unknown> | undefined;
    if (!invRow) return null;

    const entities = (
      this.db
        .prepare('SELECT * FROM entities WHERE investigation_id = ?')
        .all(id) as Record<string, unknown>[]
    ).map((r) => ({
      id: String(r.id),
      investigation_id: String(r.investigation_id),
      entity_type: String(r.entity_type) as EntityRecord['entity_type'],
      canonical_value: String(r.canonical_value),
      display_name: String(r.display_name),
      first_seen: String(r.first_seen),
      last_seen: String(r.last_seen),
      properties: safeJsonParse(String(r.properties_json), {}),
      evidence_ids: safeJsonParse(String(r.evidence_ids_json), []),
      is_demo: Boolean(r.is_demo),
    }));

    const documents = (
      this.db
        .prepare('SELECT * FROM documents WHERE investigation_id = ? ORDER BY collected_at DESC')
        .all(id) as Record<string, unknown>[]
    ).map((r) => ({
      id: String(r.id),
      investigation_id: String(r.investigation_id),
      source_id: String(r.source_id),
      source_name: String(r.source_name),
      title: String(r.title),
      canonical_url: String(r.canonical_url),
      published_at: r.published_at ? String(r.published_at) : null,
      collected_at: String(r.collected_at),
      content_hash: String(r.content_hash),
      language: String(r.language),
      content_reference: String(r.content_reference),
      raw_excerpt: String(r.raw_excerpt),
      collection_metadata: safeJsonParse(String(r.collection_metadata_json), {
        source_id: String(r.source_id),
        source_name: String(r.source_name),
        source_url: String(r.canonical_url),
        collected_at: String(r.collected_at),
        published_at: null,
        retrieval_method: 'HTTP_GET',
        content_hash: String(r.content_hash),
        license_or_usage_policy: 'Public',
        http_status: null,
      }),
      injection_flagged: Boolean(r.injection_flagged),
      is_demo: Boolean(r.is_demo),
    }));

    const evidence = (
      this.db
        .prepare('SELECT * FROM evidence WHERE investigation_id = ?')
        .all(id) as Record<string, unknown>[]
    ).map((r) => ({
      id: String(r.id),
      investigation_id: String(r.investigation_id),
      document_id: String(r.document_id),
      excerpt: String(r.excerpt),
      location_in_source: String(r.location_in_source),
      supporting_claim_ids: safeJsonParse(String(r.supporting_claim_ids_json), []),
      provenance: safeJsonParse(String(r.provenance_json), {
        source_id: '',
        source_name: '',
        source_url: '',
        collected_at: '',
        content_hash: '',
      }),
      is_demo: Boolean(r.is_demo),
    }));

    const claims = (
      this.db
        .prepare('SELECT * FROM claims WHERE investigation_id = ?')
        .all(id) as Record<string, unknown>[]
    ).map((r) => ({
      id: String(r.id),
      investigation_id: String(r.investigation_id),
      assertion: String(r.assertion),
      epistemic_status: String(r.epistemic_status) as ClaimRecord['epistemic_status'],
      verification_status: String(r.verification_status) as ClaimRecord['verification_status'],
      confidence: Number(r.confidence),
      evidence_ids: safeJsonParse(String(r.evidence_ids_json), []),
      auditor_notes: r.auditor_notes ? String(r.auditor_notes) : undefined,
      is_demo: Boolean(r.is_demo),
    }));

    const relationships = (
      this.db
        .prepare('SELECT * FROM relationships WHERE investigation_id = ?')
        .all(id) as Record<string, unknown>[]
    ).map((r) => ({
      id: String(r.id),
      investigation_id: String(r.investigation_id),
      source_entity_id: String(r.source_entity_id),
      target_entity_id: String(r.target_entity_id),
      relationship_type: String(r.relationship_type),
      status: String(r.status) as RelationshipRecord['status'],
      confidence: Number(r.confidence),
      evidence_ids: safeJsonParse(String(r.evidence_ids_json), []),
      source_name: String(r.source_name),
      observation_timestamp: String(r.observation_timestamp),
      epistemic_status: String(r.epistemic_status) as RelationshipRecord['epistemic_status'],
      is_demo: Boolean(r.is_demo),
    }));

    const agentRuns = (
      this.db
        .prepare('SELECT * FROM agent_runs WHERE investigation_id = ? ORDER BY start_time DESC')
        .all(id) as Record<string, unknown>[]
    ).map((r) => ({
      id: String(r.id),
      investigation_id: String(r.investigation_id),
      agent_role: String(r.agent_role) as AgentRole,
      model: String(r.model),
      start_time: String(r.start_time),
      end_time: r.end_time ? String(r.end_time) : null,
      execution_status: String(r.execution_status) as AgentRunRecord['execution_status'],
      token_usage: safeJsonParse(String(r.token_usage_json), {
        prompt_tokens: 0,
        completion_tokens: 0,
        total_tokens: 0,
      }),
      input_reference: String(r.input_reference),
      output_reference: String(r.output_reference),
      output_json: r.output_json ? safeJsonParse(String(r.output_json), null) : null,
      error_message: r.error_message ? String(r.error_message) : null,
    }));

    const connectorRuns = (
      this.db
        .prepare('SELECT * FROM connector_runs WHERE investigation_id = ? ORDER BY created_at DESC')
        .all(id) as Record<string, unknown>[]
    ).map((r) => ({
      id: String(r.id),
      investigation_id: String(r.investigation_id),
      connector_id: String(r.connector_id),
      request_signature: String(r.request_signature),
      execution_status: String(r.execution_status) as ConnectorRunRecord['execution_status'],
      collection_count: Number(r.collection_count),
      execution_time_ms: Number(r.execution_time_ms),
      cached: Boolean(r.cached),
      error_details: r.error_details ? String(r.error_details) : null,
      created_at: String(r.created_at),
    }));

    const logs = (
      this.db
        .prepare('SELECT * FROM workflow_logs WHERE investigation_id = ? ORDER BY timestamp DESC LIMIT 200')
        .all(id) as Record<string, unknown>[]
    ).map((r) => ({
      id: String(r.id),
      investigation_id: String(r.investigation_id),
      timestamp: String(r.timestamp),
      level: String(r.level) as ExecutionLogRecord['level'],
      source: String(r.source),
      message: String(r.message),
      details: r.details ? String(r.details) : undefined,
    }));

    return {
      investigation: this.rowToInvestigation(invRow),
      entities,
      documents,
      evidence,
      claims,
      relationships,
      agentRuns,
      connectorRuns,
      logs,
      versions: this.listWorkflowVersions(id),
      runs: this.listInvestigationRuns(id),
      proposals: this.listBranchProposals(id),
    };
  }

  createInvestigation(inv: InvestigationRecord): InvestigationRecord {
    const ownerId = inv.owner_id || 'default-analyst';
    this.db
      .prepare(
        `INSERT INTO investigations (id, title, objective, scope_json, status, is_demo, owner_id, active_version_id, created_at, updated_at, workflow_nodes_json, workflow_edges_json)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        inv.id,
        inv.title,
        inv.objective,
        JSON.stringify(inv.scope),
        inv.status,
        inv.is_demo ? 1 : 0,
        ownerId,
        inv.active_version_id ?? null,
        inv.created_at,
        inv.updated_at,
        JSON.stringify(inv.workflow_nodes),
        JSON.stringify(inv.workflow_edges)
      );

    // Ensure an initial immutable WorkflowVersion v1 exists immediately
    const existingVers = this.listWorkflowVersions(inv.id);
    if (existingVers.length === 0) {
      const versionId = inv.active_version_id || `ver-${crypto.randomUUID().slice(0, 12)}`;
      this.createWorkflowVersion({
        id: versionId,
        investigation_id: inv.id,
        version_number: 1,
        label: inv.is_demo ? 'v1 (Contoh Bawaan)' : 'v1 (Awal)',
        nodes: inv.workflow_nodes,
        edges: inv.workflow_edges,
        created_by: ownerId,
        is_published: true,
        created_at: inv.created_at,
      });
      this.db
        .prepare('UPDATE investigations SET active_version_id = ? WHERE id = ?')
        .run(versionId, inv.id);
      inv.active_version_id = versionId;
    }

    return { ...inv, owner_id: ownerId };
  }

  updateInvestigation(
    id: string,
    patch: Partial<
      Pick<
        InvestigationRecord,
        | 'title'
        | 'objective'
        | 'scope'
        | 'status'
        | 'workflow_nodes'
        | 'workflow_edges'
        | 'active_version_id'
        | 'owner_id'
      >
    >
  ): InvestigationRecord | null {
    const existing = this.db
      .prepare('SELECT * FROM investigations WHERE id = ?')
      .get(id) as Record<string, unknown> | undefined;
    if (!existing) return null;

    const current = this.rowToInvestigation(existing);
    const updated: InvestigationRecord = {
      ...current,
      ...patch,
      updated_at: new Date().toISOString(),
    };

    this.db
      .prepare(
        `UPDATE investigations
         SET title = ?, objective = ?, scope_json = ?, status = ?, owner_id = ?, active_version_id = ?, updated_at = ?, workflow_nodes_json = ?, workflow_edges_json = ?
         WHERE id = ?`
      )
      .run(
        updated.title,
        updated.objective,
        JSON.stringify(updated.scope),
        updated.status,
        updated.owner_id || 'default-analyst',
        updated.active_version_id ?? null,
        updated.updated_at,
        JSON.stringify(updated.workflow_nodes),
        JSON.stringify(updated.workflow_edges),
        id
      );

    return updated;
  }

  deleteInvestigation(id: string): boolean {
    const res = this.db.prepare('DELETE FROM investigations WHERE id = ?').run(id);
    return Number(res.changes) > 0;
  }

  upsertEntity(entity: EntityRecord): void {
    this.db
      .prepare(
        `INSERT INTO entities (id, investigation_id, entity_type, canonical_value, display_name, first_seen, last_seen, properties_json, evidence_ids_json, is_demo)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           display_name = excluded.display_name,
           last_seen = excluded.last_seen,
           properties_json = excluded.properties_json,
           evidence_ids_json = excluded.evidence_ids_json,
           is_demo = excluded.is_demo`
      )
      .run(
        entity.id,
        entity.investigation_id,
        entity.entity_type,
        entity.canonical_value,
        entity.display_name,
        entity.first_seen,
        entity.last_seen,
        JSON.stringify(entity.properties),
        JSON.stringify(entity.evidence_ids),
        entity.is_demo ? 1 : 0
      );
  }

  insertDocument(doc: DocumentRecord): void {
    this.db
      .prepare(
        `INSERT OR IGNORE INTO documents (id, investigation_id, source_id, source_name, title, canonical_url, published_at, collected_at, content_hash, language, content_reference, raw_excerpt, collection_metadata_json, injection_flagged, is_demo)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        doc.id,
        doc.investigation_id,
        doc.source_id,
        doc.source_name,
        doc.title,
        doc.canonical_url,
        doc.published_at,
        doc.collected_at,
        doc.content_hash,
        doc.language,
        doc.content_reference,
        doc.raw_excerpt,
        JSON.stringify(doc.collection_metadata),
        doc.injection_flagged ? 1 : 0,
        doc.is_demo ? 1 : 0
      );
  }

  insertEvidence(ev: EvidenceRecord): void {
    this.db
      .prepare(
        `INSERT OR IGNORE INTO evidence (id, investigation_id, document_id, excerpt, location_in_source, supporting_claim_ids_json, provenance_json, is_demo)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        ev.id,
        ev.investigation_id,
        ev.document_id,
        ev.excerpt,
        ev.location_in_source,
        JSON.stringify(ev.supporting_claim_ids),
        JSON.stringify(ev.provenance),
        ev.is_demo ? 1 : 0
      );
  }

  upsertClaim(claim: ClaimRecord): void {
    this.db
      .prepare(
        `INSERT INTO claims (id, investigation_id, assertion, epistemic_status, verification_status, confidence, evidence_ids_json, auditor_notes, is_demo)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           assertion = excluded.assertion,
           epistemic_status = excluded.epistemic_status,
           verification_status = excluded.verification_status,
           confidence = excluded.confidence,
           evidence_ids_json = excluded.evidence_ids_json,
           auditor_notes = excluded.auditor_notes,
           is_demo = excluded.is_demo`
      )
      .run(
        claim.id,
        claim.investigation_id,
        claim.assertion,
        claim.epistemic_status,
        claim.verification_status,
        claim.confidence,
        JSON.stringify(claim.evidence_ids),
        claim.auditor_notes ?? null,
        claim.is_demo ? 1 : 0
      );
  }

  upsertRelationship(rel: RelationshipRecord): void {
    this.db
      .prepare(
        `INSERT INTO relationships (id, investigation_id, source_entity_id, target_entity_id, relationship_type, status, confidence, evidence_ids_json, source_name, observation_timestamp, epistemic_status, is_demo)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           status = excluded.status,
           confidence = excluded.confidence,
           evidence_ids_json = excluded.evidence_ids_json,
           epistemic_status = excluded.epistemic_status,
           is_demo = excluded.is_demo`
      )
      .run(
        rel.id,
        rel.investigation_id,
        rel.source_entity_id,
        rel.target_entity_id,
        rel.relationship_type,
        rel.status,
        rel.confidence,
        JSON.stringify(rel.evidence_ids),
        rel.source_name,
        rel.observation_timestamp,
        rel.epistemic_status,
        rel.is_demo ? 1 : 0
      );
  }

  insertAgentRun(run: AgentRunRecord): void {
    this.db
      .prepare(
        `INSERT INTO agent_runs (id, investigation_id, agent_role, model, start_time, end_time, execution_status, token_usage_json, input_reference, output_reference, output_json, error_message)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        run.id,
        run.investigation_id,
        run.agent_role,
        run.model,
        run.start_time,
        run.end_time,
        run.execution_status,
        JSON.stringify(run.token_usage),
        run.input_reference,
        run.output_reference,
        run.output_json ? JSON.stringify(run.output_json) : null,
        run.error_message ? redactSecrets(run.error_message) : null
      );
  }

  insertConnectorRun(run: ConnectorRunRecord): void {
    this.db
      .prepare(
        `INSERT INTO connector_runs (id, investigation_id, connector_id, request_signature, execution_status, collection_count, execution_time_ms, cached, error_details, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        run.id,
        run.investigation_id,
        run.connector_id,
        run.request_signature,
        run.execution_status,
        run.collection_count,
        run.execution_time_ms,
        run.cached ? 1 : 0,
        run.error_details ? redactSecrets(run.error_details) : null,
        run.created_at
      );
  }

  insertLog(log: ExecutionLogRecord): void {
    this.db
      .prepare(
        `INSERT INTO workflow_logs (id, investigation_id, timestamp, level, source, message, details)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        log.id,
        log.investigation_id,
        log.timestamp,
        log.level,
        log.source,
        redactSecrets(log.message),
        log.details ? redactSecrets(log.details) : null
      );
  }

  clearInvestigationFindings(investigationId: string): void {
    this.db.prepare('DELETE FROM relationships WHERE investigation_id = ?').run(investigationId);
    this.db.prepare('DELETE FROM claims WHERE investigation_id = ?').run(investigationId);
    this.db.prepare('DELETE FROM evidence WHERE investigation_id = ?').run(investigationId);
    this.db.prepare('DELETE FROM entities WHERE investigation_id = ?').run(investigationId);
    this.db.prepare('DELETE FROM documents WHERE investigation_id = ?').run(investigationId);
  }

  getAgentSettings(role: AgentRole): StoredAgentSettings {
    const row = this.db
      .prepare('SELECT * FROM agent_settings WHERE role = ?')
      .get(role) as Record<string, unknown> | undefined;
    if (!row) {
      return {
        role,
        runtimeApiKey: null,
        model: role === 'analyst' ? 'qwen/qwen3.8-27b' : 'openai/gpt-oss-120b',
        maxTokensBudget: 4096,
        lastTestedAt: null,
        lastTestOk: null,
        lastTestError: null,
      };
    }
    const rawStoredKey = row.runtime_api_key ? String(row.runtime_api_key) : null;
    return {
      role,
      runtimeApiKey: decryptSecretAtRest(rawStoredKey),
      model: String(row.model),
      maxTokensBudget: Number(row.max_tokens_budget),
      lastTestedAt: row.last_tested_at ? String(row.last_tested_at) : null,
      lastTestOk:
        row.last_test_ok === null || row.last_test_ok === undefined
          ? null
          : Boolean(row.last_test_ok),
      lastTestError: row.last_test_error ? String(row.last_test_error) : null,
    };
  }

  saveAgentSettings(settings: Partial<StoredAgentSettings> & { role: AgentRole }): void {
    const current = this.getAgentSettings(settings.role);
    const next: StoredAgentSettings = {
      ...current,
      ...settings,
    };
    const encryptedKey = next.runtimeApiKey?.trim()
      ? encryptSecretAtRest(next.runtimeApiKey.trim())
      : null;

    this.db
      .prepare(
        `INSERT INTO agent_settings (role, runtime_api_key, model, max_tokens_budget, last_tested_at, last_test_ok, last_test_error)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(role) DO UPDATE SET
           runtime_api_key = excluded.runtime_api_key,
           model = excluded.model,
           max_tokens_budget = excluded.max_tokens_budget,
           last_tested_at = excluded.last_tested_at,
           last_test_ok = excluded.last_test_ok,
           last_test_error = excluded.last_test_error`
      )
      .run(
        next.role,
        encryptedKey,
        next.model,
        next.maxTokensBudget,
        next.lastTestedAt,
        next.lastTestOk === null ? null : next.lastTestOk ? 1 : 0,
        next.lastTestError ? redactSecrets(next.lastTestError) : null
      );
  }

  getGlobalSettings(): RuntimeGlobalSettings {
    const row = this.db
      .prepare('SELECT * FROM global_settings WHERE id = 1')
      .get() as Record<string, unknown> | undefined;
    if (!row) {
      return { sharedKeyFallbackEnabled: false, maxOrchestratorRounds: 5 };
    }
    return {
      sharedKeyFallbackEnabled: Boolean(row.shared_key_fallback_enabled),
      maxOrchestratorRounds: Number(row.max_orchestrator_rounds) || 5,
    };
  }

  saveGlobalSettings(settings: Partial<RuntimeGlobalSettings>): void {
    const cur = this.getGlobalSettings();
    const next = { ...cur, ...settings };
    this.db
      .prepare(
        `UPDATE global_settings SET shared_key_fallback_enabled = ?, max_orchestrator_rounds = ? WHERE id = 1`
      )
      .run(next.sharedKeyFallbackEnabled ? 1 : 0, next.maxOrchestratorRounds);
  }

  // ===== Immutable Workflow Versions =====

  private rowToVersion(row: Record<string, unknown>): WorkflowVersionRecord {
    return {
      id: String(row.id),
      investigation_id: String(row.investigation_id),
      version_number: Number(row.version_number),
      label: String(row.label),
      nodes: safeJsonParse(String(row.nodes_json), []),
      edges: safeJsonParse(String(row.edges_json), []),
      created_by: String(row.created_by),
      is_published: Boolean(row.is_published),
      created_at: String(row.created_at),
    };
  }

  listWorkflowVersions(investigationId: string): WorkflowVersionRecord[] {
    const rows = this.db
      .prepare(
        'SELECT * FROM workflow_versions WHERE investigation_id = ? ORDER BY version_number DESC'
      )
      .all(investigationId) as Record<string, unknown>[];
    return rows.map((r) => this.rowToVersion(r));
  }

  getWorkflowVersion(versionId: string): WorkflowVersionRecord | null {
    const row = this.db
      .prepare('SELECT * FROM workflow_versions WHERE id = ?')
      .get(versionId) as Record<string, unknown> | undefined;
    return row ? this.rowToVersion(row) : null;
  }

  createWorkflowVersion(version: WorkflowVersionRecord): WorkflowVersionRecord {
    this.db
      .prepare(
        `INSERT INTO workflow_versions (id, investigation_id, version_number, label, nodes_json, edges_json, created_by, is_published, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        version.id,
        version.investigation_id,
        version.version_number,
        version.label,
        JSON.stringify(version.nodes),
        JSON.stringify(version.edges),
        version.created_by,
        version.is_published ? 1 : 0,
        version.created_at
      );
    return version;
  }

  mutateWorkflowVersion(_versionId: string, _patch: Record<string, unknown>): never {
    throw new Error(
      'WorkflowVersion bersifat immutable dan tidak dapat diubah setelah diterbitkan. Terbitkan versi baru.'
    );
  }

  // ===== Investigation Runs & Runtime Tasks =====

  private rowToRun(row: Record<string, unknown>): InvestigationRunRecord {
    return {
      id: String(row.id),
      investigation_id: String(row.investigation_id),
      workflow_version_id: String(row.workflow_version_id),
      thread_id: String(row.thread_id),
      parent_run_id: row.parent_run_id ? String(row.parent_run_id) : null,
      forked_from_event_seq:
        row.forked_from_event_seq === null || row.forked_from_event_seq === undefined
          ? null
          : Number(row.forked_from_event_seq),
      autonomy_mode: String(row.autonomy_mode) as InvestigationRunRecord['autonomy_mode'],
      status: String(row.status) as InvestigationRunRecord['status'],
      guardrails: safeJsonParse(String(row.guardrails_json), {
        maxRounds: 5,
        maxConnectorCalls: 24,
        maxTokensBudget: 36000,
        maxParallelTasks: 4,
      }),
      current_round: Number(row.current_round),
      connector_calls_used: Number(row.connector_calls_used),
      tokens_used: Number(row.tokens_used),
      error_message: row.error_message ? String(row.error_message) : null,
      started_at: String(row.started_at),
      ended_at: row.ended_at ? String(row.ended_at) : null,
    };
  }

  listInvestigationRuns(investigationId: string): InvestigationRunRecord[] {
    const rows = this.db
      .prepare(
        'SELECT * FROM investigation_runs WHERE investigation_id = ? ORDER BY started_at DESC'
      )
      .all(investigationId) as Record<string, unknown>[];
    return rows.map((r) => this.rowToRun(r));
  }

  getInvestigationRun(runId: string): InvestigationRunRecord | null {
    const row = this.db
      .prepare('SELECT * FROM investigation_runs WHERE id = ?')
      .get(runId) as Record<string, unknown> | undefined;
    return row ? this.rowToRun(row) : null;
  }

  createInvestigationRun(run: InvestigationRunRecord): InvestigationRunRecord {
    this.db
      .prepare(
        `INSERT INTO investigation_runs (id, investigation_id, workflow_version_id, thread_id, parent_run_id, forked_from_event_seq, autonomy_mode, status, guardrails_json, current_round, connector_calls_used, tokens_used, error_message, started_at, ended_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        run.id,
        run.investigation_id,
        run.workflow_version_id,
        run.thread_id,
        run.parent_run_id,
        run.forked_from_event_seq,
        run.autonomy_mode,
        run.status,
        JSON.stringify(run.guardrails),
        run.current_round,
        run.connector_calls_used,
        run.tokens_used,
        run.error_message ? redactSecrets(run.error_message) : null,
        run.started_at,
        run.ended_at
      );
    return run;
  }

  updateInvestigationRun(
    runId: string,
    patch: Partial<InvestigationRunRecord>
  ): InvestigationRunRecord | null {
    const cur = this.getInvestigationRun(runId);
    if (!cur) return null;
    const next: InvestigationRunRecord = { ...cur, ...patch };
    this.db
      .prepare(
        `UPDATE investigation_runs
         SET status = ?, guardrails_json = ?, current_round = ?, connector_calls_used = ?, tokens_used = ?, error_message = ?, ended_at = ?
         WHERE id = ?`
      )
      .run(
        next.status,
        JSON.stringify(next.guardrails),
        next.current_round,
        next.connector_calls_used,
        next.tokens_used,
        next.error_message ? redactSecrets(next.error_message) : null,
        next.ended_at,
        runId
      );
    return next;
  }

  private rowToTask(row: Record<string, unknown>): RuntimeTaskRecord {
    return {
      id: String(row.id),
      run_id: String(row.run_id),
      investigation_id: String(row.investigation_id),
      blueprint_node_id: row.blueprint_node_id ? String(row.blueprint_node_id) : null,
      parent_task_id: row.parent_task_id ? String(row.parent_task_id) : null,
      node_type: String(row.node_type),
      label: String(row.label),
      category: String(row.category) as RuntimeTaskRecord['category'],
      connector_id: row.connector_id ? String(row.connector_id) : null,
      agent_role: row.agent_role ? (String(row.agent_role) as AgentRole) : null,
      params: safeJsonParse(String(row.params_json), {}),
      stage_index: Number(row.stage_index),
      attempt: Number(row.attempt),
      idempotency_key: String(row.idempotency_key),
      status: String(row.status) as RuntimeTaskRecord['status'],
      output_preview: row.output_preview ? String(row.output_preview) : null,
      error_message: row.error_message ? String(row.error_message) : null,
      execution_ms:
        row.execution_ms === null || row.execution_ms === undefined
          ? null
          : Number(row.execution_ms),
      evidence_count: Number(row.evidence_count || 0),
      provenance_source: row.provenance_source ? String(row.provenance_source) : null,
      started_at: row.started_at ? String(row.started_at) : null,
      ended_at: row.ended_at ? String(row.ended_at) : null,
    };
  }

  listRuntimeTasks(runId: string): RuntimeTaskRecord[] {
    const rows = this.db
      .prepare('SELECT * FROM runtime_tasks WHERE run_id = ? ORDER BY stage_index ASC, id ASC')
      .all(runId) as Record<string, unknown>[];
    return rows.map((r) => this.rowToTask(r));
  }

  getRuntimeTask(taskId: string): RuntimeTaskRecord | null {
    const row = this.db
      .prepare('SELECT * FROM runtime_tasks WHERE id = ?')
      .get(taskId) as Record<string, unknown> | undefined;
    return row ? this.rowToTask(row) : null;
  }

  getRuntimeTaskByIdempotencyKey(runId: string, key: string): RuntimeTaskRecord | null {
    const row = this.db
      .prepare('SELECT * FROM runtime_tasks WHERE run_id = ? AND idempotency_key = ?')
      .get(runId, key) as Record<string, unknown> | undefined;
    return row ? this.rowToTask(row) : null;
  }

  upsertRuntimeTask(task: RuntimeTaskRecord): void {
    this.db
      .prepare(
        `INSERT INTO runtime_tasks (
           id, run_id, investigation_id, blueprint_node_id, parent_task_id, node_type, label,
           category, connector_id, agent_role, params_json, stage_index, attempt, idempotency_key,
           status, output_preview, error_message, execution_ms, evidence_count, provenance_source,
           started_at, ended_at
         )
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           attempt = excluded.attempt,
           status = excluded.status,
           output_preview = excluded.output_preview,
           error_message = excluded.error_message,
           execution_ms = excluded.execution_ms,
           evidence_count = excluded.evidence_count,
           provenance_source = excluded.provenance_source,
           started_at = excluded.started_at,
           ended_at = excluded.ended_at`
      )
      .run(
        task.id,
        task.run_id,
        task.investigation_id,
        task.blueprint_node_id,
        task.parent_task_id,
        task.node_type,
        task.label,
        task.category,
        task.connector_id,
        task.agent_role,
        JSON.stringify(task.params),
        task.stage_index,
        task.attempt,
        task.idempotency_key,
        task.status,
        task.output_preview ? redactSecrets(task.output_preview) : null,
        task.error_message ? redactSecrets(task.error_message) : null,
        task.execution_ms,
        task.evidence_count,
        task.provenance_source,
        task.started_at,
        task.ended_at
      );
  }

  // ===== Append-Only Execution Events =====

  appendExecutionEvent(event: Omit<ExecutionEventRecord, 'seq'>): ExecutionEventRecord {
    this.db.exec('BEGIN IMMEDIATE;');
    try {
      const row = this.db
        .prepare('SELECT COALESCE(MAX(seq), 0) AS max_seq FROM execution_events WHERE run_id = ?')
        .get(event.run_id) as { max_seq: number };
      const nextSeq = Number(row.max_seq) + 1;
      const safePayloadStr = redactSecrets(JSON.stringify(event.payload));
      const full: ExecutionEventRecord = {
        ...event,
        seq: nextSeq,
        payload: safeJsonParse(safePayloadStr, event.payload),
      };

      this.db
        .prepare(
          `INSERT INTO execution_events (id, run_id, investigation_id, seq, event_type, task_id, blueprint_node_id, payload_json, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          full.id,
          full.run_id,
          full.investigation_id,
          full.seq,
          full.event_type,
          full.task_id,
          full.blueprint_node_id,
          safePayloadStr,
          full.created_at
        );
      this.db.exec('COMMIT;');
      return full;
    } catch (err) {
      try {
        this.db.exec('ROLLBACK;');
      } catch {
        // ignore rollback failure
      }
      throw err;
    }
  }

  listExecutionEvents(runId: string, afterSeq = 0): ExecutionEventRecord[] {
    const rows = this.db
      .prepare('SELECT * FROM execution_events WHERE run_id = ? AND seq > ? ORDER BY seq ASC')
      .all(runId, afterSeq) as Record<string, unknown>[];
    return rows.map((r) => ({
      id: String(r.id),
      run_id: String(r.run_id),
      investigation_id: String(r.investigation_id),
      seq: Number(r.seq),
      event_type: String(r.event_type) as ExecutionEventRecord['event_type'],
      task_id: r.task_id ? String(r.task_id) : null,
      blueprint_node_id: r.blueprint_node_id ? String(r.blueprint_node_id) : null,
      payload: safeJsonParse(String(r.payload_json), {}),
      created_at: String(r.created_at),
    }));
  }

  getLatestExecutionSeq(runId: string): number {
    const row = this.db
      .prepare('SELECT COALESCE(MAX(seq), 0) AS max_seq FROM execution_events WHERE run_id = ?')
      .get(runId) as { max_seq: number };
    return Number(row.max_seq);
  }

  // ===== Branch Proposals & Approvals =====

  private rowToProposal(row: Record<string, unknown>): BranchProposalRecord {
    return {
      id: String(row.id),
      run_id: String(row.run_id),
      investigation_id: String(row.investigation_id),
      proposed_by: String(row.proposed_by) as BranchProposalRecord['proposed_by'],
      action_type: String(row.action_type) as BranchProposalRecord['action_type'],
      connector_id: String(row.connector_id),
      label: String(row.label),
      rationale: String(row.rationale),
      params: safeJsonParse(String(row.params_json), {}),
      status: String(row.status) as BranchProposalRecord['status'],
      resolved_by: row.resolved_by ? String(row.resolved_by) : null,
      resolved_at: row.resolved_at ? String(row.resolved_at) : null,
      created_at: String(row.created_at),
    };
  }

  listBranchProposals(investigationId: string, runId?: string): BranchProposalRecord[] {
    const rows = runId
      ? (this.db
          .prepare(
            'SELECT * FROM branch_proposals WHERE investigation_id = ? AND run_id = ? ORDER BY created_at DESC'
          )
          .all(investigationId, runId) as Record<string, unknown>[])
      : (this.db
          .prepare(
            'SELECT * FROM branch_proposals WHERE investigation_id = ? ORDER BY created_at DESC'
          )
          .all(investigationId) as Record<string, unknown>[]);
    return rows.map((r) => this.rowToProposal(r));
  }

  getBranchProposal(proposalId: string): BranchProposalRecord | null {
    const row = this.db
      .prepare('SELECT * FROM branch_proposals WHERE id = ?')
      .get(proposalId) as Record<string, unknown> | undefined;
    return row ? this.rowToProposal(row) : null;
  }

  createBranchProposal(proposal: BranchProposalRecord): BranchProposalRecord {
    this.db
      .prepare(
        `INSERT INTO branch_proposals (id, run_id, investigation_id, proposed_by, action_type, connector_id, label, rationale, params_json, status, resolved_by, resolved_at, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        proposal.id,
        proposal.run_id,
        proposal.investigation_id,
        proposal.proposed_by,
        proposal.action_type,
        proposal.connector_id,
        proposal.label,
        proposal.rationale,
        JSON.stringify(proposal.params),
        proposal.status,
        proposal.resolved_by,
        proposal.resolved_at,
        proposal.created_at
      );
    return proposal;
  }

  updateBranchProposal(
    proposalId: string,
    patch: Partial<BranchProposalRecord>
  ): BranchProposalRecord | null {
    const cur = this.getBranchProposal(proposalId);
    if (!cur) return null;
    const next: BranchProposalRecord = { ...cur, ...patch };
    this.db
      .prepare(
        `UPDATE branch_proposals SET status = ?, resolved_by = ?, resolved_at = ? WHERE id = ?`
      )
      .run(next.status, next.resolved_by, next.resolved_at, proposalId);
    return next;
  }

  createApproval(approval: ApprovalRecord): void {
    this.db
      .prepare(
        `INSERT INTO approvals (id, proposal_id, run_id, investigation_id, decision, decided_by, note, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        approval.id,
        approval.proposal_id,
        approval.run_id,
        approval.investigation_id,
        approval.decision,
        approval.decided_by,
        approval.note,
        approval.created_at
      );
  }

  listApprovals(runId: string): ApprovalRecord[] {
    const rows = this.db
      .prepare('SELECT * FROM approvals WHERE run_id = ? ORDER BY created_at DESC')
      .all(runId) as Record<string, unknown>[];
    return rows.map((r) => ({
      id: String(r.id),
      proposal_id: String(r.proposal_id),
      run_id: String(r.run_id),
      investigation_id: String(r.investigation_id),
      decision: String(r.decision) as ApprovalRecord['decision'],
      decided_by: String(r.decided_by),
      note: r.note ? String(r.note) : null,
      created_at: String(r.created_at),
    }));
  }

  // ===== Workflow Templates =====

  private rowToTemplate(row: Record<string, unknown>): WorkflowTemplateRecord {
    return {
      id: String(row.id),
      name: String(row.name),
      description: String(row.description),
      category: String(row.category),
      nodes: safeJsonParse(String(row.nodes_json), []),
      edges: safeJsonParse(String(row.edges_json), []),
      created_by: String(row.created_by),
      is_builtin: Boolean(row.is_builtin),
      created_at: String(row.created_at),
    };
  }

  listWorkflowTemplates(): WorkflowTemplateRecord[] {
    const rows = this.db
      .prepare('SELECT * FROM workflow_templates ORDER BY is_builtin DESC, created_at DESC')
      .all() as Record<string, unknown>[];
    return rows.map((r) => this.rowToTemplate(r));
  }

  getWorkflowTemplate(id: string): WorkflowTemplateRecord | null {
    const row = this.db
      .prepare('SELECT * FROM workflow_templates WHERE id = ?')
      .get(id) as Record<string, unknown> | undefined;
    return row ? this.rowToTemplate(row) : null;
  }

  createWorkflowTemplate(tpl: WorkflowTemplateRecord): WorkflowTemplateRecord {
    this.db
      .prepare(
        `INSERT INTO workflow_templates (id, name, description, category, nodes_json, edges_json, created_by, is_builtin, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        tpl.id,
        tpl.name,
        tpl.description,
        tpl.category,
        JSON.stringify(tpl.nodes),
        JSON.stringify(tpl.edges),
        tpl.created_by,
        tpl.is_builtin ? 1 : 0,
        tpl.created_at
      );
    return tpl;
  }

  deleteWorkflowTemplate(id: string): boolean {
    const res = this.db
      .prepare('DELETE FROM workflow_templates WHERE id = ? AND is_builtin = 0')
      .run(id);
    return Number(res.changes) > 0;
  }

  // ===== Auth & Audit Logs =====

  hasAuthCredentials(): boolean {
    const row = this.db
      .prepare('SELECT COUNT(*) AS cnt FROM auth_credentials')
      .get() as { cnt: number };
    return Number(row.cnt) > 0;
  }

  getAuthCredentialByActor(actorId: string): AuthCredentialRecord | null {
    const row = this.db
      .prepare('SELECT * FROM auth_credentials WHERE actor_id = ?')
      .get(actorId) as Record<string, unknown> | undefined;
    if (!row) return null;
    return {
      id: String(row.id),
      actor_id: String(row.actor_id),
      salt: String(row.salt),
      password_hash: String(row.password_hash),
      role: String(row.role) as 'admin' | 'analyst',
      created_at: String(row.created_at),
      last_login_at: row.last_login_at ? String(row.last_login_at) : null,
    };
  }

  claimAuthCredential(cred: AuthCredentialRecord): boolean {
    this.db.exec('BEGIN IMMEDIATE;');
    try {
      const row = this.db
        .prepare('SELECT COUNT(*) AS cnt FROM auth_credentials')
        .get() as { cnt: number };
      if (Number(row.cnt) > 0) {
        this.db.exec('ROLLBACK;');
        return false;
      }
      this.db
        .prepare(
          `INSERT INTO auth_credentials (id, actor_id, salt, password_hash, role, created_at, last_login_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          cred.id,
          cred.actor_id,
          cred.salt,
          cred.password_hash,
          cred.role,
          cred.created_at,
          cred.last_login_at
        );
      this.db.exec('COMMIT;');
      return true;
    } catch (err) {
      try {
        this.db.exec('ROLLBACK;');
      } catch {
        // ignore rollback failure
      }
      throw err;
    }
  }

  updateAuthLastLogin(actorId: string, at: string): void {
    this.db
      .prepare('UPDATE auth_credentials SET last_login_at = ? WHERE actor_id = ?')
      .run(at, actorId);
  }

  insertAuditLog(entry: AuditLogRecord): void {
    const safeDetails = redactSecrets(JSON.stringify(entry.details));
    this.db
      .prepare(
        `INSERT INTO audit_logs (id, actor_id, action, resource_type, resource_id, status, ip_address, details_json, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        entry.id,
        entry.actor_id,
        entry.action,
        entry.resource_type,
        entry.resource_id,
        entry.status,
        entry.ip_address,
        safeDetails,
        entry.created_at
      );
  }

  listAuditLogs(limit = 100): AuditLogRecord[] {
    const rows = this.db
      .prepare('SELECT * FROM audit_logs ORDER BY created_at DESC LIMIT ?')
      .all(limit) as Record<string, unknown>[];
    return rows.map((r) => ({
      id: String(r.id),
      actor_id: String(r.actor_id),
      action: String(r.action),
      resource_type: String(r.resource_type),
      resource_id: String(r.resource_id),
      status: String(r.status) as AuditLogRecord['status'],
      ip_address: r.ip_address ? String(r.ip_address) : null,
      details: safeJsonParse(String(r.details_json), {}),
      created_at: String(r.created_at),
    }));
  }

  pruneOldLogs(retentionDays: number): { deletedWorkflowLogs: number; deletedAuditLogs: number } {
    const safeDays = Math.max(1, Math.min(3650, Math.floor(retentionDays)));
    const cutoff = new Date(Date.now() - safeDays * 86_400_000).toISOString();
    const res1 = this.db.prepare('DELETE FROM workflow_logs WHERE timestamp < ?').run(cutoff);
    const res2 = this.db.prepare('DELETE FROM audit_logs WHERE created_at < ?').run(cutoff);
    return {
      deletedWorkflowLogs: Number(res1.changes),
      deletedAuditLogs: Number(res2.changes),
    };
  }

  // ===== LangGraph Checkpoints =====

  putCheckpoint(row: CheckpointRow): void {
    this.db
      .prepare(
        `INSERT INTO langgraph_checkpoints (thread_id, checkpoint_ns, checkpoint_id, parent_checkpoint_id, checkpoint_json, metadata_json, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(thread_id, checkpoint_ns, checkpoint_id) DO UPDATE SET
           parent_checkpoint_id = excluded.parent_checkpoint_id,
           checkpoint_json = excluded.checkpoint_json,
           metadata_json = excluded.metadata_json`
      )
      .run(
        row.thread_id,
        row.checkpoint_ns,
        row.checkpoint_id,
        row.parent_checkpoint_id,
        row.checkpoint_json,
        row.metadata_json,
        row.created_at
      );
  }

  getCheckpointTuple(
    threadId: string,
    checkpointNs: string,
    checkpointId?: string
  ): CheckpointRow | null {
    const row = checkpointId
      ? (this.db
          .prepare(
            `SELECT * FROM langgraph_checkpoints
             WHERE thread_id = ? AND checkpoint_ns = ? AND checkpoint_id = ?`
          )
          .get(threadId, checkpointNs, checkpointId) as Record<string, unknown> | undefined)
      : (this.db
          .prepare(
            `SELECT * FROM langgraph_checkpoints
             WHERE thread_id = ? AND checkpoint_ns = ?
             ORDER BY created_at DESC, checkpoint_id DESC LIMIT 1`
          )
          .get(threadId, checkpointNs) as Record<string, unknown> | undefined);

    if (!row) return null;
    return {
      thread_id: String(row.thread_id),
      checkpoint_ns: String(row.checkpoint_ns),
      checkpoint_id: String(row.checkpoint_id),
      parent_checkpoint_id: row.parent_checkpoint_id ? String(row.parent_checkpoint_id) : null,
      checkpoint_json: String(row.checkpoint_json),
      metadata_json: String(row.metadata_json),
      created_at: String(row.created_at),
    };
  }

  listCheckpoints(threadId: string, checkpointNs: string, limit = 20): CheckpointRow[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM langgraph_checkpoints
         WHERE thread_id = ? AND checkpoint_ns = ?
         ORDER BY created_at DESC, checkpoint_id DESC LIMIT ?`
      )
      .all(threadId, checkpointNs, limit) as Record<string, unknown>[];
    return rows.map((row) => ({
      thread_id: String(row.thread_id),
      checkpoint_ns: String(row.checkpoint_ns),
      checkpoint_id: String(row.checkpoint_id),
      parent_checkpoint_id: row.parent_checkpoint_id ? String(row.parent_checkpoint_id) : null,
      checkpoint_json: String(row.checkpoint_json),
      metadata_json: String(row.metadata_json),
      created_at: String(row.created_at),
    }));
  }

  putCheckpointWrites(writes: CheckpointWriteRow[]): void {
    const stmt = this.db.prepare(
      `INSERT INTO langgraph_checkpoint_writes (thread_id, checkpoint_ns, checkpoint_id, task_id, idx, channel, type, value_json)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(thread_id, checkpoint_ns, checkpoint_id, task_id, idx) DO UPDATE SET
         channel = excluded.channel,
         type = excluded.type,
         value_json = excluded.value_json`
    );
    for (const w of writes) {
      stmt.run(
        w.thread_id,
        w.checkpoint_ns,
        w.checkpoint_id,
        w.task_id,
        w.idx,
        w.channel,
        w.type,
        w.value_json
      );
    }
  }

  listCheckpointWrites(
    threadId: string,
    checkpointNs: string,
    checkpointId: string
  ): CheckpointWriteRow[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM langgraph_checkpoint_writes
         WHERE thread_id = ? AND checkpoint_ns = ? AND checkpoint_id = ?
         ORDER BY idx ASC`
      )
      .all(threadId, checkpointNs, checkpointId) as Record<string, unknown>[];
    return rows.map((r) => ({
      thread_id: String(r.thread_id),
      checkpoint_ns: String(r.checkpoint_ns),
      checkpoint_id: String(r.checkpoint_id),
      task_id: String(r.task_id),
      idx: Number(r.idx),
      channel: String(r.channel),
      type: String(r.type),
      value_json: String(r.value_json),
    }));
  }

  deleteCheckpointsByThread(threadId: string): void {
    this.db.prepare('DELETE FROM langgraph_checkpoint_writes WHERE thread_id = ?').run(threadId);
    this.db.prepare('DELETE FROM langgraph_checkpoints WHERE thread_id = ?').run(threadId);
  }
}

let singletonRepo: SqliteInvestigationRepository | null = null;

export function getSqliteRepository(): SqliteInvestigationRepository {
  if (!singletonRepo) {
    singletonRepo = new SqliteInvestigationRepository();
  }
  return singletonRepo;
}

export function getRepository(): InvestigationRepository {
  return getSqliteRepository();
}

export function resetRepositoryForTests(): void {
  if (singletonRepo) {
    singletonRepo.close();
    singletonRepo = null;
  }
}
