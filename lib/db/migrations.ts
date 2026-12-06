export interface SqliteStatementLike {
  get(...params: unknown[]): unknown;
  all(...params: unknown[]): unknown[];
  run(...params: unknown[]): { changes: number | bigint };
}

export interface SqliteDatabaseLike {
  exec(sql: string): void;
  prepare(sql: string): SqliteStatementLike;
}

interface MigrationDef {
  version: number;
  name: string;
  up(db: SqliteDatabaseLike): void;
}

function getColumnNames(db: SqliteDatabaseLike, table: string): Set<string> {
  const rows = db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
  return new Set(rows.map((r) => String(r.name)));
}

const MIGRATIONS: MigrationDef[] = [
  {
    version: 1,
    name: 'base_schema_and_investigation_ownership',
    up(db) {
      db.exec(`
        CREATE TABLE IF NOT EXISTS investigations (
          id TEXT PRIMARY KEY,
          title TEXT NOT NULL,
          objective TEXT NOT NULL,
          scope_json TEXT NOT NULL,
          status TEXT NOT NULL,
          is_demo INTEGER NOT NULL DEFAULT 0,
          owner_id TEXT NOT NULL DEFAULT 'default-analyst',
          active_version_id TEXT,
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
          max_orchestrator_rounds INTEGER NOT NULL DEFAULT 5
        );
      `);

      // Safe column additions when upgrading pre-existing SQLite databases
      const invCols = getColumnNames(db, 'investigations');
      if (!invCols.has('owner_id')) {
        db.exec(`ALTER TABLE investigations ADD COLUMN owner_id TEXT NOT NULL DEFAULT 'default-analyst';`);
      }
      if (!invCols.has('active_version_id')) {
        db.exec(`ALTER TABLE investigations ADD COLUMN active_version_id TEXT;`);
      }
    },
  },
  {
    version: 2,
    name: 'orchestration_runtime_versions_events_auth_audit',
    up(db) {
      db.exec(`
        CREATE TABLE IF NOT EXISTS workflow_versions (
          id TEXT PRIMARY KEY,
          investigation_id TEXT NOT NULL,
          version_number INTEGER NOT NULL,
          label TEXT NOT NULL,
          nodes_json TEXT NOT NULL,
          edges_json TEXT NOT NULL,
          created_by TEXT NOT NULL,
          is_published INTEGER NOT NULL DEFAULT 1,
          created_at TEXT NOT NULL,
          UNIQUE (investigation_id, version_number),
          FOREIGN KEY (investigation_id) REFERENCES investigations(id) ON DELETE CASCADE
        );

        CREATE TABLE IF NOT EXISTS investigation_runs (
          id TEXT PRIMARY KEY,
          investigation_id TEXT NOT NULL,
          workflow_version_id TEXT NOT NULL,
          thread_id TEXT NOT NULL,
          parent_run_id TEXT,
          forked_from_event_seq INTEGER,
          autonomy_mode TEXT NOT NULL,
          status TEXT NOT NULL,
          guardrails_json TEXT NOT NULL,
          current_round INTEGER NOT NULL DEFAULT 1,
          connector_calls_used INTEGER NOT NULL DEFAULT 0,
          tokens_used INTEGER NOT NULL DEFAULT 0,
          error_message TEXT,
          started_at TEXT NOT NULL,
          ended_at TEXT,
          FOREIGN KEY (investigation_id) REFERENCES investigations(id) ON DELETE CASCADE
        );

        CREATE TABLE IF NOT EXISTS runtime_tasks (
          id TEXT PRIMARY KEY,
          run_id TEXT NOT NULL,
          investigation_id TEXT NOT NULL,
          blueprint_node_id TEXT,
          parent_task_id TEXT,
          node_type TEXT NOT NULL,
          label TEXT NOT NULL,
          category TEXT NOT NULL,
          connector_id TEXT,
          agent_role TEXT,
          params_json TEXT NOT NULL,
          stage_index INTEGER NOT NULL DEFAULT 0,
          attempt INTEGER NOT NULL DEFAULT 1,
          idempotency_key TEXT NOT NULL,
          status TEXT NOT NULL,
          output_preview TEXT,
          error_message TEXT,
          execution_ms INTEGER,
          evidence_count INTEGER NOT NULL DEFAULT 0,
          provenance_source TEXT,
          started_at TEXT,
          ended_at TEXT,
          UNIQUE (run_id, idempotency_key),
          FOREIGN KEY (run_id) REFERENCES investigation_runs(id) ON DELETE CASCADE
        );

        CREATE TABLE IF NOT EXISTS execution_events (
          id TEXT PRIMARY KEY,
          run_id TEXT NOT NULL,
          investigation_id TEXT NOT NULL,
          seq INTEGER NOT NULL,
          event_type TEXT NOT NULL,
          task_id TEXT,
          blueprint_node_id TEXT,
          payload_json TEXT NOT NULL,
          created_at TEXT NOT NULL,
          UNIQUE (run_id, seq),
          FOREIGN KEY (run_id) REFERENCES investigation_runs(id) ON DELETE CASCADE
        );

        CREATE TABLE IF NOT EXISTS branch_proposals (
          id TEXT PRIMARY KEY,
          run_id TEXT NOT NULL,
          investigation_id TEXT NOT NULL,
          proposed_by TEXT NOT NULL,
          action_type TEXT NOT NULL,
          connector_id TEXT NOT NULL,
          label TEXT NOT NULL,
          rationale TEXT NOT NULL,
          params_json TEXT NOT NULL,
          status TEXT NOT NULL,
          resolved_by TEXT,
          resolved_at TEXT,
          created_at TEXT NOT NULL,
          FOREIGN KEY (run_id) REFERENCES investigation_runs(id) ON DELETE CASCADE
        );

        CREATE TABLE IF NOT EXISTS approvals (
          id TEXT PRIMARY KEY,
          proposal_id TEXT NOT NULL,
          run_id TEXT NOT NULL,
          investigation_id TEXT NOT NULL,
          decision TEXT NOT NULL,
          decided_by TEXT NOT NULL,
          note TEXT,
          created_at TEXT NOT NULL,
          FOREIGN KEY (proposal_id) REFERENCES branch_proposals(id) ON DELETE CASCADE
        );

        CREATE TABLE IF NOT EXISTS workflow_templates (
          id TEXT PRIMARY KEY,
          name TEXT NOT NULL,
          description TEXT NOT NULL,
          category TEXT NOT NULL,
          nodes_json TEXT NOT NULL,
          edges_json TEXT NOT NULL,
          created_by TEXT NOT NULL,
          is_builtin INTEGER NOT NULL DEFAULT 0,
          created_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS auth_credentials (
          id TEXT PRIMARY KEY,
          actor_id TEXT UNIQUE NOT NULL,
          salt TEXT NOT NULL,
          password_hash TEXT NOT NULL,
          role TEXT NOT NULL,
          created_at TEXT NOT NULL,
          last_login_at TEXT
        );

        CREATE TABLE IF NOT EXISTS audit_logs (
          id TEXT PRIMARY KEY,
          actor_id TEXT NOT NULL,
          action TEXT NOT NULL,
          resource_type TEXT NOT NULL,
          resource_id TEXT NOT NULL,
          status TEXT NOT NULL,
          ip_address TEXT,
          details_json TEXT NOT NULL,
          created_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS langgraph_checkpoints (
          thread_id TEXT NOT NULL,
          checkpoint_ns TEXT NOT NULL DEFAULT '',
          checkpoint_id TEXT NOT NULL,
          parent_checkpoint_id TEXT,
          checkpoint_json TEXT NOT NULL,
          metadata_json TEXT NOT NULL,
          created_at TEXT NOT NULL,
          PRIMARY KEY (thread_id, checkpoint_ns, checkpoint_id)
        );

        CREATE TABLE IF NOT EXISTS langgraph_checkpoint_writes (
          thread_id TEXT NOT NULL,
          checkpoint_ns TEXT NOT NULL DEFAULT '',
          checkpoint_id TEXT NOT NULL,
          task_id TEXT NOT NULL,
          idx INTEGER NOT NULL,
          channel TEXT NOT NULL,
          type TEXT NOT NULL,
          value_json TEXT NOT NULL,
          PRIMARY KEY (thread_id, checkpoint_ns, checkpoint_id, task_id, idx)
        );

        CREATE INDEX IF NOT EXISTS idx_workflow_versions_inv ON workflow_versions(investigation_id, version_number DESC);
        CREATE INDEX IF NOT EXISTS idx_investigation_runs_inv ON investigation_runs(investigation_id, started_at DESC);
        CREATE INDEX IF NOT EXISTS idx_runtime_tasks_run ON runtime_tasks(run_id, stage_index);
        CREATE INDEX IF NOT EXISTS idx_exec_events_run_seq ON execution_events(run_id, seq);
        CREATE INDEX IF NOT EXISTS idx_proposals_run ON branch_proposals(run_id, status);
        CREATE INDEX IF NOT EXISTS idx_audit_logs_created ON audit_logs(created_at DESC);
      `);
    },
  },
  {
    version: 3,
    name: 'strategic_agent_model_assignment',
    up(db) {
      db.prepare(
        `UPDATE agent_settings SET model = 'openai/gpt-oss-120b' WHERE role IN ('recon', 'auditor') AND model = 'qwen/qwen3.8-27b'`
      ).run();
    },
  },
  {
    version: 4,
    name: 'default_max_orchestrator_rounds_five',
    up(db) {
      db.prepare(
        `UPDATE global_settings SET max_orchestrator_rounds = 5 WHERE id = 1 AND max_orchestrator_rounds = 3`
      ).run();
    },
  },
];

export function runSqliteMigrations(db: SqliteDatabaseLike): number[] {
  db.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version INTEGER PRIMARY KEY,
      name TEXT NOT NULL,
      applied_at TEXT NOT NULL
    );
  `);

  const appliedRows = db
    .prepare('SELECT version FROM schema_migrations')
    .all() as Array<{ version: number }>;
  const applied = new Set(appliedRows.map((r) => Number(r.version)));
  const newlyApplied: number[] = [];

  for (const mig of MIGRATIONS) {
    if (applied.has(mig.version)) continue;
    db.exec('BEGIN IMMEDIATE;');
    try {
      mig.up(db);
      db.prepare('INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)').run(
        mig.version,
        mig.name,
        new Date().toISOString()
      );
      db.exec('COMMIT;');
      newlyApplied.push(mig.version);
    } catch (err) {
      try {
        db.exec('ROLLBACK;');
      } catch {
        // ignore rollback failure
      }
      throw err;
    }
  }

  return newlyApplied;
}
