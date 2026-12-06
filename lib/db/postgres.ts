import { createRequire } from 'node:module';
import type { Pool } from 'pg';
import { redactSecrets } from '@/lib/opensignal/security';
import type { CheckpointRow, CheckpointWriteRow } from './types';
import type {
  AuditLogRecord,
  ExecutionEventRecord,
  InvestigationRunRecord,
  RuntimeTaskRecord,
  WorkflowVersionRecord,
} from '@/lib/opensignal/types';

export class PostgresInvestigationAdapter {
  private pool: Pool;
  private schemaReady = false;

  constructor(connectionString?: string) {
    const url =
      connectionString?.trim() ||
      process.env.OPENSIGNAL_PG_URL?.trim() ||
      process.env.DATABASE_URL?.trim();
    if (!url) {
      throw new Error('OPENSIGNAL_PG_URL atau DATABASE_URL tidak dikonfigurasi.');
    }
    // Loaded at runtime only when a Postgres URL is configured: keeps `pg` out of the
    // Cloudflare Workers bundle, where it (and its optional pg-cloudflare) cannot resolve.
    const requirePg = createRequire(import.meta.url);
    const pgModuleName: string = String.fromCharCode(112, 103); // "pg", opaque to the bundler
    const { Pool: PgPool } = requirePg(pgModuleName) as typeof import('pg');
    this.pool = new PgPool({ connectionString: url, max: 10 });
  }

  async ensureSchema(): Promise<void> {
    if (this.schemaReady) return;
    await this.pool.query(`
      CREATE TABLE IF NOT EXISTS workflow_versions (
        id TEXT PRIMARY KEY,
        investigation_id TEXT NOT NULL,
        version_number INTEGER NOT NULL,
        label TEXT NOT NULL,
        nodes_json JSONB NOT NULL,
        edges_json JSONB NOT NULL,
        created_by TEXT NOT NULL,
        is_published BOOLEAN NOT NULL DEFAULT TRUE,
        created_at TIMESTAMPTZ NOT NULL,
        UNIQUE (investigation_id, version_number)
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
        guardrails_json JSONB NOT NULL,
        current_round INTEGER NOT NULL DEFAULT 1,
        connector_calls_used INTEGER NOT NULL DEFAULT 0,
        tokens_used INTEGER NOT NULL DEFAULT 0,
        error_message TEXT,
        started_at TIMESTAMPTZ NOT NULL,
        ended_at TIMESTAMPTZ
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
        params_json JSONB NOT NULL,
        stage_index INTEGER NOT NULL DEFAULT 0,
        attempt INTEGER NOT NULL DEFAULT 1,
        idempotency_key TEXT NOT NULL,
        status TEXT NOT NULL,
        output_preview TEXT,
        error_message TEXT,
        execution_ms INTEGER,
        evidence_count INTEGER NOT NULL DEFAULT 0,
        provenance_source TEXT,
        started_at TIMESTAMPTZ,
        ended_at TIMESTAMPTZ,
        UNIQUE (run_id, idempotency_key)
      );

      CREATE TABLE IF NOT EXISTS execution_events (
        id TEXT PRIMARY KEY,
        run_id TEXT NOT NULL,
        investigation_id TEXT NOT NULL,
        seq INTEGER NOT NULL,
        event_type TEXT NOT NULL,
        task_id TEXT,
        blueprint_node_id TEXT,
        payload_json JSONB NOT NULL,
        created_at TIMESTAMPTZ NOT NULL,
        UNIQUE (run_id, seq)
      );

      CREATE TABLE IF NOT EXISTS audit_logs (
        id TEXT PRIMARY KEY,
        actor_id TEXT NOT NULL,
        action TEXT NOT NULL,
        resource_type TEXT NOT NULL,
        resource_id TEXT NOT NULL,
        status TEXT NOT NULL,
        ip_address TEXT,
        details_json JSONB NOT NULL,
        created_at TIMESTAMPTZ NOT NULL
      );

      CREATE TABLE IF NOT EXISTS langgraph_checkpoints (
        thread_id TEXT NOT NULL,
        checkpoint_ns TEXT NOT NULL DEFAULT '',
        checkpoint_id TEXT NOT NULL,
        parent_checkpoint_id TEXT,
        checkpoint_json TEXT NOT NULL,
        metadata_json TEXT NOT NULL,
        created_at TIMESTAMPTZ NOT NULL,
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
    `);
    this.schemaReady = true;
  }

  async createWorkflowVersion(version: WorkflowVersionRecord): Promise<WorkflowVersionRecord> {
    await this.ensureSchema();
    await this.pool.query(
      `INSERT INTO workflow_versions (id, investigation_id, version_number, label, nodes_json, edges_json, created_by, is_published, created_at)
       VALUES ($1, $2, $3, $4, $5::jsonb, $6::jsonb, $7, $8, $9)`,
      [
        version.id,
        version.investigation_id,
        version.version_number,
        version.label,
        JSON.stringify(version.nodes),
        JSON.stringify(version.edges),
        version.created_by,
        version.is_published,
        version.created_at,
      ]
    );
    return version;
  }

  async createInvestigationRun(run: InvestigationRunRecord): Promise<InvestigationRunRecord> {
    await this.ensureSchema();
    await this.pool.query(
      `INSERT INTO investigation_runs (id, investigation_id, workflow_version_id, thread_id, parent_run_id, forked_from_event_seq, autonomy_mode, status, guardrails_json, current_round, connector_calls_used, tokens_used, error_message, started_at, ended_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb, $10, $11, $12, $13, $14, $15)`,
      [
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
        run.ended_at,
      ]
    );
    return run;
  }

  async upsertRuntimeTask(task: RuntimeTaskRecord): Promise<void> {
    await this.ensureSchema();
    await this.pool.query(
      `INSERT INTO runtime_tasks (
         id, run_id, investigation_id, blueprint_node_id, parent_task_id, node_type, label,
         category, connector_id, agent_role, params_json, stage_index, attempt, idempotency_key,
         status, output_preview, error_message, execution_ms, evidence_count, provenance_source,
         started_at, ended_at
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11::jsonb, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22)
       ON CONFLICT (id) DO UPDATE SET
         attempt = EXCLUDED.attempt,
         status = EXCLUDED.status,
         output_preview = EXCLUDED.output_preview,
         error_message = EXCLUDED.error_message,
         execution_ms = EXCLUDED.execution_ms,
         evidence_count = EXCLUDED.evidence_count,
         provenance_source = EXCLUDED.provenance_source,
         started_at = EXCLUDED.started_at,
         ended_at = EXCLUDED.ended_at`,
      [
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
        task.ended_at,
      ]
    );
  }

  async appendExecutionEvent(event: Omit<ExecutionEventRecord, 'seq'>): Promise<ExecutionEventRecord> {
    await this.ensureSchema();
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const seqRes = await client.query<{ max_seq: number }>(
        'SELECT COALESCE(MAX(seq), 0) AS max_seq FROM execution_events WHERE run_id = $1 FOR UPDATE',
        [event.run_id]
      );
      const nextSeq = Number(seqRes.rows[0]?.max_seq ?? 0) + 1;
      const safePayload = redactSecrets(JSON.stringify(event.payload));
      await client.query(
        `INSERT INTO execution_events (id, run_id, investigation_id, seq, event_type, task_id, blueprint_node_id, payload_json, created_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9)`,
        [
          event.id,
          event.run_id,
          event.investigation_id,
          nextSeq,
          event.event_type,
          event.task_id,
          event.blueprint_node_id,
          safePayload,
          event.created_at,
        ]
      );
      await client.query('COMMIT');
      return {
        ...event,
        seq: nextSeq,
        payload: JSON.parse(safePayload) as Record<string, unknown>,
      };
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }

  async insertAuditLog(entry: AuditLogRecord): Promise<void> {
    await this.ensureSchema();
    await this.pool.query(
      `INSERT INTO audit_logs (id, actor_id, action, resource_type, resource_id, status, ip_address, details_json, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9)`,
      [
        entry.id,
        entry.actor_id,
        entry.action,
        entry.resource_type,
        entry.resource_id,
        entry.status,
        entry.ip_address,
        redactSecrets(JSON.stringify(entry.details)),
        entry.created_at,
      ]
    );
  }

  async putCheckpoint(row: CheckpointRow): Promise<void> {
    await this.ensureSchema();
    await this.pool.query(
      `INSERT INTO langgraph_checkpoints (thread_id, checkpoint_ns, checkpoint_id, parent_checkpoint_id, checkpoint_json, metadata_json, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       ON CONFLICT (thread_id, checkpoint_ns, checkpoint_id) DO UPDATE SET
         parent_checkpoint_id = EXCLUDED.parent_checkpoint_id,
         checkpoint_json = EXCLUDED.checkpoint_json,
         metadata_json = EXCLUDED.metadata_json`,
      [
        row.thread_id,
        row.checkpoint_ns,
        row.checkpoint_id,
        row.parent_checkpoint_id,
        row.checkpoint_json,
        row.metadata_json,
        row.created_at,
      ]
    );
  }

  async getCheckpointTuple(
    threadId: string,
    checkpointNs: string,
    checkpointId?: string
  ): Promise<CheckpointRow | null> {
    await this.ensureSchema();
    const res = checkpointId
      ? await this.pool.query<CheckpointRow>(
          `SELECT * FROM langgraph_checkpoints
           WHERE thread_id = $1 AND checkpoint_ns = $2 AND checkpoint_id = $3`,
          [threadId, checkpointNs, checkpointId]
        )
      : await this.pool.query<CheckpointRow>(
          `SELECT * FROM langgraph_checkpoints
           WHERE thread_id = $1 AND checkpoint_ns = $2
           ORDER BY created_at DESC, checkpoint_id DESC LIMIT 1`,
          [threadId, checkpointNs]
        );
    return res.rows[0] ?? null;
  }

  async listCheckpoints(threadId: string, checkpointNs: string, limit = 20): Promise<CheckpointRow[]> {
    await this.ensureSchema();
    const res = await this.pool.query<CheckpointRow>(
      `SELECT * FROM langgraph_checkpoints
       WHERE thread_id = $1 AND checkpoint_ns = $2
       ORDER BY created_at DESC, checkpoint_id DESC LIMIT $3`,
      [threadId, checkpointNs, limit]
    );
    return res.rows;
  }

  async putCheckpointWrites(writes: CheckpointWriteRow[]): Promise<void> {
    await this.ensureSchema();
    for (const w of writes) {
      await this.pool.query(
        `INSERT INTO langgraph_checkpoint_writes (thread_id, checkpoint_ns, checkpoint_id, task_id, idx, channel, type, value_json)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
         ON CONFLICT (thread_id, checkpoint_ns, checkpoint_id, task_id, idx) DO UPDATE SET
           channel = EXCLUDED.channel,
           type = EXCLUDED.type,
           value_json = EXCLUDED.value_json`,
        [
          w.thread_id,
          w.checkpoint_ns,
          w.checkpoint_id,
          w.task_id,
          w.idx,
          w.channel,
          w.type,
          w.value_json,
        ]
      );
    }
  }

  async listCheckpointWrites(
    threadId: string,
    checkpointNs: string,
    checkpointId: string
  ): Promise<CheckpointWriteRow[]> {
    await this.ensureSchema();
    const res = await this.pool.query<CheckpointWriteRow>(
      `SELECT * FROM langgraph_checkpoint_writes
       WHERE thread_id = $1 AND checkpoint_ns = $2 AND checkpoint_id = $3
       ORDER BY idx ASC`,
      [threadId, checkpointNs, checkpointId]
    );
    return res.rows;
  }

  async deleteCheckpointsByThread(threadId: string): Promise<void> {
    await this.ensureSchema();
    await this.pool.query('DELETE FROM langgraph_checkpoint_writes WHERE thread_id = $1', [threadId]);
    await this.pool.query('DELETE FROM langgraph_checkpoints WHERE thread_id = $1', [threadId]);
  }

  async close(): Promise<void> {
    await this.pool.end();
  }
}
