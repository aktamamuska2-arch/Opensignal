import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { buildDemoInvestigationBundle } from './seed';

interface SqliteStatement {
  get(...params: unknown[]): unknown;
  all(...params: unknown[]): unknown[];
  run(...params: unknown[]): { changes: number | bigint };
}

interface SqliteDatabase {
  exec(sql: string): void;
  prepare(sql: string): SqliteStatement;
}

const require = createRequire(import.meta.url);
const { DatabaseSync } = require('node:sqlite') as {
  DatabaseSync: new (path: string) => SqliteDatabase;
};
import type {
  InvestigationBundle,
  InvestigationRepository,
  RuntimeGlobalSettings,
  StoredAgentSettings,
} from './types';
import type {
  AgentRole,
  AgentRunRecord,
  ClaimRecord,
  ConnectorRunRecord,
  DocumentRecord,
  EntityRecord,
  EvidenceRecord,
  ExecutionLogRecord,
  InvestigationRecord,
  RelationshipRecord,
} from '@/lib/opensignal/types';

function safeJsonParse<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export class SqliteInvestigationRepository implements InvestigationRepository {
  private db: SqliteDatabase;

  constructor(dbPath?: string) {
    const resolvedPath =
      dbPath ||
      process.env.OPENSIGNAL_DB_PATH ||
      path.join('/tmp', 'opensignal.sqlite');

    const dir = path.dirname(resolvedPath);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }

    this.db = new DatabaseSync(resolvedPath);
    this.db.exec('PRAGMA journal_mode = WAL;');
    this.db.exec('PRAGMA foreign_keys = ON;');
    this.initSchema();
    this.seedIfEmpty();
  }

  private initSchema(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS investigations (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        objective TEXT NOT NULL,
        scope_json TEXT NOT NULL,
        status TEXT NOT NULL,
        is_demo INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        workflow_nodes_json TEXT NOT NULL,
        workflow_edges_json TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS entities (
        id TEXT PRIMARY KEY,
        investigation_id TEXT NOT NULL,
        entity_type TEXT NOT NULL,
        canonical_value TEXT NOT NULL,
        display_name TEXT NOT NULL,
        first_seen TEXT NOT NULL,
        last_seen TEXT NOT NULL,
        properties_json TEXT NOT NULL,
        evidence_ids_json TEXT NOT NULL,
        is_demo INTEGER NOT NULL DEFAULT 0,
        FOREIGN KEY (investigation_id) REFERENCES investigations(id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS documents (
        id TEXT PRIMARY KEY,
        investigation_id TEXT NOT NULL,
        source_id TEXT NOT NULL,
        source_name TEXT NOT NULL,
        title TEXT NOT NULL,
        canonical_url TEXT NOT NULL,
        published_at TEXT,
        collected_at TEXT NOT NULL,
        content_hash TEXT NOT NULL,
        language TEXT NOT NULL,
        content_reference TEXT NOT NULL,
        raw_excerpt TEXT NOT NULL,
        collection_metadata_json TEXT NOT NULL,
        injection_flagged INTEGER NOT NULL DEFAULT 0,
        is_demo INTEGER NOT NULL DEFAULT 0,
        FOREIGN KEY (investigation_id) REFERENCES investigations(id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS evidence (
        id TEXT PRIMARY KEY,
        investigation_id TEXT NOT NULL,
        document_id TEXT NOT NULL,
        excerpt TEXT NOT NULL,
        location_in_source TEXT NOT NULL,
        supporting_claim_ids_json TEXT NOT NULL,
        provenance_json TEXT NOT NULL,
        is_demo INTEGER NOT NULL DEFAULT 0,
        FOREIGN KEY (investigation_id) REFERENCES investigations(id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS claims (
        id TEXT PRIMARY KEY,
        investigation_id TEXT NOT NULL,
        assertion TEXT NOT NULL,
        epistemic_status TEXT NOT NULL,
        verification_status TEXT NOT NULL,
        confidence REAL NOT NULL,
        evidence_ids_json TEXT NOT NULL,
        auditor_notes TEXT,
        is_demo INTEGER NOT NULL DEFAULT 0,
        FOREIGN KEY (investigation_id) REFERENCES investigations(id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS relationships (
        id TEXT PRIMARY KEY,
        investigation_id TEXT NOT NULL,
        source_entity_id TEXT NOT NULL,
        target_entity_id TEXT NOT NULL,
        relationship_type TEXT NOT NULL,
        status TEXT NOT NULL,
        confidence REAL NOT NULL,
        evidence_ids_json TEXT NOT NULL,
        source_name TEXT NOT NULL,
        observation_timestamp TEXT NOT NULL,
        epistemic_status TEXT NOT NULL,
        is_demo INTEGER NOT NULL DEFAULT 0,
        FOREIGN KEY (investigation_id) REFERENCES investigations(id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS agent_runs (
        id TEXT PRIMARY KEY,
        investigation_id TEXT NOT NULL,
        agent_role TEXT NOT NULL,
        model TEXT NOT NULL,
        start_time TEXT NOT NULL,
        end_time TEXT,
        execution_status TEXT NOT NULL,
        token_usage_json TEXT NOT NULL,
        input_reference TEXT NOT NULL,
        output_reference TEXT NOT NULL,
        output_json TEXT,
        error_message TEXT,
        FOREIGN KEY (investigation_id) REFERENCES investigations(id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS connector_runs (
        id TEXT PRIMARY KEY,
        investigation_id TEXT NOT NULL,
        connector_id TEXT NOT NULL,
        request_signature TEXT NOT NULL,
        execution_status TEXT NOT NULL,
        collection_count INTEGER NOT NULL,
        execution_time_ms INTEGER NOT NULL,
        cached INTEGER NOT NULL DEFAULT 0,
        error_details TEXT,
        created_at TEXT NOT NULL,
        FOREIGN KEY (investigation_id) REFERENCES investigations(id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS workflow_logs (
        id TEXT PRIMARY KEY,
        investigation_id TEXT NOT NULL,
        timestamp TEXT NOT NULL,
        level TEXT NOT NULL,
        source TEXT NOT NULL,
        message TEXT NOT NULL,
        details TEXT,
        FOREIGN KEY (investigation_id) REFERENCES investigations(id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS agent_settings (
        role TEXT PRIMARY KEY,
        runtime_api_key TEXT,
        model TEXT NOT NULL,
        max_tokens_budget INTEGER NOT NULL DEFAULT 4096,
        last_tested_at TEXT,
        last_test_ok INTEGER,
        last_test_error TEXT
      );

      CREATE TABLE IF NOT EXISTS global_settings (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        shared_key_fallback_enabled INTEGER NOT NULL DEFAULT 0,
        max_orchestrator_rounds INTEGER NOT NULL DEFAULT 3
      );
    `);
  }

  private seedIfEmpty(): void {
    const countRow = this.db
      .prepare('SELECT COUNT(*) AS cnt FROM investigations')
      .get() as { cnt: number };
    if (countRow.cnt === 0) {
      const bundle = buildDemoInvestigationBundle();
      this.createInvestigation(bundle.investigation);
      for (const doc of bundle.documents) this.insertDocument(doc);
      for (const ev of bundle.evidence) this.insertEvidence(ev);
      for (const ent of bundle.entities) this.upsertEntity(ent);
      for (const rel of bundle.relationships) this.upsertRelationship(rel);
      for (const cl of bundle.claims) this.upsertClaim(cl);
      for (const ar of bundle.agentRuns) this.insertAgentRun(ar);
      for (const cr of bundle.connectorRuns) this.insertConnectorRun(cr);
      for (const lg of bundle.logs) this.insertLog(lg);
    }

    const gRow = this.db
      .prepare('SELECT COUNT(*) AS cnt FROM global_settings')
      .get() as { cnt: number };
    if (gRow.cnt === 0) {
      this.db
        .prepare(
          'INSERT INTO global_settings (id, shared_key_fallback_enabled, max_orchestrator_rounds) VALUES (1, 0, 3)'
        )
        .run();
    }

    const defaultModels: Record<AgentRole, string> = {
      recon: process.env.GROQ_RECON_MODEL || 'qwen/qwen3.8-27b',
      analyst: process.env.GROQ_ANALYST_MODEL || 'qwen/qwen3.8-27b',
      auditor: process.env.GROQ_AUDITOR_MODEL || 'qwen/qwen3.8-27b',
    };

    // Migrate any legacy llama or older default models to qwen/qwen3.8-27b
    try {
      this.db
        .prepare(
          "UPDATE agent_settings SET model = 'qwen/qwen3.8-27b' WHERE model LIKE '%llama%' OR model LIKE '%gpt-oss%'"
        )
        .run();
    } catch {
      // ignore if table newly initialized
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
  }

  private rowToInvestigation(row: Record<string, unknown>): InvestigationRecord {
    return {
      id: String(row.id),
      title: String(row.title),
      objective: String(row.objective),
      scope: safeJsonParse(String(row.scope_json), []),
      status: String(row.status) as InvestigationRecord['status'],
      is_demo: Boolean(row.is_demo),
      created_at: String(row.created_at),
      updated_at: String(row.updated_at),
      workflow_nodes: safeJsonParse(String(row.workflow_nodes_json), []),
      workflow_edges: safeJsonParse(String(row.workflow_edges_json), []),
    };
  }

  listInvestigations(): InvestigationRecord[] {
    const rows = this.db
      .prepare('SELECT * FROM investigations ORDER BY updated_at DESC')
      .all() as Record<string, unknown>[];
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
    };
  }

  createInvestigation(inv: InvestigationRecord): InvestigationRecord {
    this.db
      .prepare(
        `INSERT INTO investigations (id, title, objective, scope_json, status, is_demo, created_at, updated_at, workflow_nodes_json, workflow_edges_json)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        inv.id,
        inv.title,
        inv.objective,
        JSON.stringify(inv.scope),
        inv.status,
        inv.is_demo ? 1 : 0,
        inv.created_at,
        inv.updated_at,
        JSON.stringify(inv.workflow_nodes),
        JSON.stringify(inv.workflow_edges)
      );
    return inv;
  }

  updateInvestigation(
    id: string,
    patch: Partial<
      Pick<
        InvestigationRecord,
        'title' | 'objective' | 'scope' | 'status' | 'workflow_nodes' | 'workflow_edges'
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
         SET title = ?, objective = ?, scope_json = ?, status = ?, updated_at = ?, workflow_nodes_json = ?, workflow_edges_json = ?
         WHERE id = ?`
      )
      .run(
        updated.title,
        updated.objective,
        JSON.stringify(updated.scope),
        updated.status,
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
        run.error_message ?? null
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
        run.error_details ?? null,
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
        log.message,
        log.details ?? null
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
        model: 'qwen/qwen3.8-27b',
        maxTokensBudget: 4096,
        lastTestedAt: null,
        lastTestOk: null,
        lastTestError: null,
      };
    }
    return {
      role,
      runtimeApiKey: row.runtime_api_key ? String(row.runtime_api_key) : null,
      model: String(row.model),
      maxTokensBudget: Number(row.max_tokens_budget),
      lastTestedAt: row.last_tested_at ? String(row.last_tested_at) : null,
      lastTestOk: row.last_test_ok === null || row.last_test_ok === undefined ? null : Boolean(row.last_test_ok),
      lastTestError: row.last_test_error ? String(row.last_test_error) : null,
    };
  }

  saveAgentSettings(settings: Partial<StoredAgentSettings> & { role: AgentRole }): void {
    const current = this.getAgentSettings(settings.role);
    const next: StoredAgentSettings = {
      ...current,
      ...settings,
    };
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
        next.runtimeApiKey,
        next.model,
        next.maxTokensBudget,
        next.lastTestedAt,
        next.lastTestOk === null ? null : next.lastTestOk ? 1 : 0,
        next.lastTestError
      );
  }

  getGlobalSettings(): RuntimeGlobalSettings {
    const row = this.db
      .prepare('SELECT * FROM global_settings WHERE id = 1')
      .get() as Record<string, unknown> | undefined;
    if (!row) {
      return { sharedKeyFallbackEnabled: false, maxOrchestratorRounds: 3 };
    }
    return {
      sharedKeyFallbackEnabled: Boolean(row.shared_key_fallback_enabled),
      maxOrchestratorRounds: Number(row.max_orchestrator_rounds) || 3,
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
}

let singletonRepo: InvestigationRepository | null = null;

export function getRepository(): InvestigationRepository {
  if (!singletonRepo) {
    singletonRepo = new SqliteInvestigationRepository();
  }
  return singletonRepo;
}
