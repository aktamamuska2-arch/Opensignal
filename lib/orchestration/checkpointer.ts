import type { RunnableConfig } from '@langchain/core/runnables';
import {
  BaseCheckpointSaver,
  WRITES_IDX_MAP,
  type ChannelVersions,
  type Checkpoint,
  type CheckpointListOptions,
  type CheckpointMetadata,
  type CheckpointPendingWrite,
  type CheckpointTuple,
  type PendingWrite,
} from '@langchain/langgraph-checkpoint';
import { getPostgresAdapter, isPostgresConfigured } from '@/lib/db/repository';
import { getRepository } from '@/lib/db/sqlite';

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function sanitizeDeserializedValue(val: unknown): unknown {
  if (Array.isArray(val)) {
    return val.map(sanitizeDeserializedValue);
  }
  if (val && typeof val === 'object') {
    const clean: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(val as Record<string, unknown>)) {
      if (FORBIDDEN_KEYS.has(k)) continue;
      clean[k] = sanitizeDeserializedValue(v);
    }
    return clean;
  }
  return val;
}

function safeJsonParse<T>(raw: string): T {
  const parsed = JSON.parse(raw) as unknown;
  return sanitizeDeserializedValue(parsed) as T;
}

export class SqliteCheckpointSaver extends BaseCheckpointSaver {
  constructor() {
    super();
  }

  async getTuple(config: RunnableConfig): Promise<CheckpointTuple | undefined> {
    const threadId = String(config.configurable?.thread_id || '');
    if (!threadId) return undefined;
    const checkpointNs = String(config.configurable?.checkpoint_ns || '');
    const checkpointId = config.configurable?.checkpoint_id
      ? String(config.configurable.checkpoint_id)
      : undefined;

    const repo = getRepository();
    const row = repo.getCheckpointTuple(threadId, checkpointNs, checkpointId);
    if (!row) return undefined;

    const checkpoint = safeJsonParse<Checkpoint>(row.checkpoint_json);
    const metadata = safeJsonParse<CheckpointMetadata>(row.metadata_json);
    const writeRows = repo.listCheckpointWrites(row.thread_id, row.checkpoint_ns, row.checkpoint_id);
    const pendingWrites: CheckpointPendingWrite[] = writeRows.map((w) => [
      w.task_id,
      w.channel,
      safeJsonParse(w.value_json),
    ]);

    return {
      config: {
        configurable: {
          thread_id: row.thread_id,
          checkpoint_ns: row.checkpoint_ns,
          checkpoint_id: row.checkpoint_id,
        },
      },
      checkpoint,
      metadata,
      parentConfig: row.parent_checkpoint_id
        ? {
            configurable: {
              thread_id: row.thread_id,
              checkpoint_ns: row.checkpoint_ns,
              checkpoint_id: row.parent_checkpoint_id,
            },
          }
        : undefined,
      pendingWrites,
    };
  }

  async *list(
    config: RunnableConfig,
    options?: CheckpointListOptions
  ): AsyncGenerator<CheckpointTuple> {
    const threadId = String(config.configurable?.thread_id || '');
    if (!threadId) return;
    const checkpointNs = String(config.configurable?.checkpoint_ns || '');
    const limit = options?.limit ?? 20;
    const beforeId = options?.before?.configurable?.checkpoint_id
      ? String(options.before.configurable.checkpoint_id)
      : undefined;

    const repo = getRepository();
    const rows = repo.listCheckpoints(threadId, checkpointNs, limit + (beforeId ? 20 : 0));

    let passedBefore = !beforeId;
    let yielded = 0;

    for (const row of rows) {
      if (!passedBefore) {
        if (row.checkpoint_id === beforeId) passedBefore = true;
        continue;
      }
      if (yielded >= limit) break;

      const checkpoint = safeJsonParse<Checkpoint>(row.checkpoint_json);
      const metadata = safeJsonParse<CheckpointMetadata>(row.metadata_json);
      if (options?.filter) {
        const matches = Object.entries(options.filter).every(
          ([k, v]) => (metadata as Record<string, unknown>)[k] === v
        );
        if (!matches) continue;
      }

      const writeRows = repo.listCheckpointWrites(row.thread_id, row.checkpoint_ns, row.checkpoint_id);
      const pendingWrites: CheckpointPendingWrite[] = writeRows.map((w) => [
        w.task_id,
        w.channel,
        safeJsonParse(w.value_json),
      ]);

      yielded++;
      yield {
        config: {
          configurable: {
            thread_id: row.thread_id,
            checkpoint_ns: row.checkpoint_ns,
            checkpoint_id: row.checkpoint_id,
          },
        },
        checkpoint,
        metadata,
        parentConfig: row.parent_checkpoint_id
          ? {
              configurable: {
                thread_id: row.thread_id,
                checkpoint_ns: row.checkpoint_ns,
                checkpoint_id: row.parent_checkpoint_id,
              },
            }
          : undefined,
        pendingWrites,
      };
    }
  }

  async put(
    config: RunnableConfig,
    checkpoint: Checkpoint,
    metadata: CheckpointMetadata,
    _newVersions: ChannelVersions
  ): Promise<RunnableConfig> {
    const threadId = String(config.configurable?.thread_id || '');
    const checkpointNs = String(config.configurable?.checkpoint_ns || '');
    const parentCheckpointId = config.configurable?.checkpoint_id
      ? String(config.configurable.checkpoint_id)
      : null;

    const repo = getRepository();
    repo.putCheckpoint({
      thread_id: threadId,
      checkpoint_ns: checkpointNs,
      checkpoint_id: checkpoint.id,
      parent_checkpoint_id: parentCheckpointId,
      checkpoint_json: JSON.stringify(checkpoint),
      metadata_json: JSON.stringify(metadata),
      created_at: new Date().toISOString(),
    });

    return {
      configurable: {
        thread_id: threadId,
        checkpoint_ns: checkpointNs,
        checkpoint_id: checkpoint.id,
      },
    };
  }

  async putWrites(
    config: RunnableConfig,
    writes: PendingWrite[],
    taskId: string,
    _taskPath?: string
  ): Promise<void> {
    const threadId = String(config.configurable?.thread_id || '');
    const checkpointNs = String(config.configurable?.checkpoint_ns || '');
    const checkpointId = String(config.configurable?.checkpoint_id || '');
    if (!threadId || !checkpointId || writes.length === 0) return;

    const repo = getRepository();
    repo.putCheckpointWrites(
      writes.map(([channel, value], index) => {
        const mappedIdx = WRITES_IDX_MAP[String(channel)] ?? index;
        return {
          thread_id: threadId,
          checkpoint_ns: checkpointNs,
          checkpoint_id: checkpointId,
          task_id: taskId,
          idx: mappedIdx,
          channel: String(channel),
          type: 'json',
          value_json: JSON.stringify(value ?? null),
        };
      })
    );
  }

  async deleteThread(threadId: string): Promise<void> {
    const repo = getRepository();
    repo.deleteCheckpointsByThread(threadId);
  }
}

export class PostgresCheckpointSaver extends BaseCheckpointSaver {
  constructor() {
    super();
  }

  async getTuple(config: RunnableConfig): Promise<CheckpointTuple | undefined> {
    const pg = getPostgresAdapter();
    if (!pg) return new SqliteCheckpointSaver().getTuple(config);
    const threadId = String(config.configurable?.thread_id || '');
    const checkpointNs = String(config.configurable?.checkpoint_ns || '');
    const checkpointId = config.configurable?.checkpoint_id
      ? String(config.configurable.checkpoint_id)
      : undefined;

    const row = await pg.getCheckpointTuple(threadId, checkpointNs, checkpointId);
    if (!row) return undefined;
    const writeRows = await pg.listCheckpointWrites(row.thread_id, row.checkpoint_ns, row.checkpoint_id);
    return {
      config: {
        configurable: {
          thread_id: row.thread_id,
          checkpoint_ns: row.checkpoint_ns,
          checkpoint_id: row.checkpoint_id,
        },
      },
      checkpoint: safeJsonParse<Checkpoint>(row.checkpoint_json),
      metadata: safeJsonParse<CheckpointMetadata>(row.metadata_json),
      parentConfig: row.parent_checkpoint_id
        ? {
            configurable: {
              thread_id: row.thread_id,
              checkpoint_ns: row.checkpoint_ns,
              checkpoint_id: row.parent_checkpoint_id,
            },
          }
        : undefined,
      pendingWrites: writeRows.map((w) => [w.task_id, w.channel, safeJsonParse(w.value_json)]),
    };
  }

  async *list(config: RunnableConfig, options?: CheckpointListOptions): AsyncGenerator<CheckpointTuple> {
    const pg = getPostgresAdapter();
    if (!pg) {
      yield* new SqliteCheckpointSaver().list(config, options);
      return;
    }
    const threadId = String(config.configurable?.thread_id || '');
    const checkpointNs = String(config.configurable?.checkpoint_ns || '');
    const rows = await pg.listCheckpoints(threadId, checkpointNs, options?.limit ?? 20);
    for (const row of rows) {
      const writeRows = await pg.listCheckpointWrites(row.thread_id, row.checkpoint_ns, row.checkpoint_id);
      yield {
        config: {
          configurable: {
            thread_id: row.thread_id,
            checkpoint_ns: row.checkpoint_ns,
            checkpoint_id: row.checkpoint_id,
          },
        },
        checkpoint: safeJsonParse<Checkpoint>(row.checkpoint_json),
        metadata: safeJsonParse<CheckpointMetadata>(row.metadata_json),
        parentConfig: row.parent_checkpoint_id
          ? {
              configurable: {
                thread_id: row.thread_id,
                checkpoint_ns: row.checkpoint_ns,
                checkpoint_id: row.parent_checkpoint_id,
              },
            }
          : undefined,
        pendingWrites: writeRows.map((w) => [w.task_id, w.channel, safeJsonParse(w.value_json)]),
      };
    }
  }

  async put(
    config: RunnableConfig,
    checkpoint: Checkpoint,
    metadata: CheckpointMetadata,
    _newVersions: ChannelVersions
  ): Promise<RunnableConfig> {
    const pg = getPostgresAdapter();
    if (!pg) return new SqliteCheckpointSaver().put(config, checkpoint, metadata, _newVersions);
    const threadId = String(config.configurable?.thread_id || '');
    const checkpointNs = String(config.configurable?.checkpoint_ns || '');
    const parentCheckpointId = config.configurable?.checkpoint_id
      ? String(config.configurable.checkpoint_id)
      : null;

    await pg.putCheckpoint({
      thread_id: threadId,
      checkpoint_ns: checkpointNs,
      checkpoint_id: checkpoint.id,
      parent_checkpoint_id: parentCheckpointId,
      checkpoint_json: JSON.stringify(checkpoint),
      metadata_json: JSON.stringify(metadata),
      created_at: new Date().toISOString(),
    });

    return {
      configurable: {
        thread_id: threadId,
        checkpoint_ns: checkpointNs,
        checkpoint_id: checkpoint.id,
      },
    };
  }

  async putWrites(
    config: RunnableConfig,
    writes: PendingWrite[],
    taskId: string,
    _taskPath?: string
  ): Promise<void> {
    const pg = getPostgresAdapter();
    if (!pg) return new SqliteCheckpointSaver().putWrites(config, writes, taskId);
    const threadId = String(config.configurable?.thread_id || '');
    const checkpointNs = String(config.configurable?.checkpoint_ns || '');
    const checkpointId = String(config.configurable?.checkpoint_id || '');
    if (!threadId || !checkpointId || writes.length === 0) return;

    await pg.putCheckpointWrites(
      writes.map(([channel, value], index) => ({
        thread_id: threadId,
        checkpoint_ns: checkpointNs,
        checkpoint_id: checkpointId,
        task_id: taskId,
        idx: WRITES_IDX_MAP[String(channel)] ?? index,
        channel: String(channel),
        type: 'json',
        value_json: JSON.stringify(value ?? null),
      }))
    );
  }

  async deleteThread(threadId: string): Promise<void> {
    const pg = getPostgresAdapter();
    if (!pg) return new SqliteCheckpointSaver().deleteThread(threadId);
    await pg.deleteCheckpointsByThread(threadId);
  }
}

export function getActiveCheckpointSaver(): BaseCheckpointSaver {
  return isPostgresConfigured() ? new PostgresCheckpointSaver() : new SqliteCheckpointSaver();
}
