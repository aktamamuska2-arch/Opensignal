import fs from 'node:fs';
import path from 'node:path';
import initSqlJs from 'sql.js/dist/sql-asm.js';
import type { SqliteDatabaseLike, SqliteStatementLike } from './migrations';

type SqlJsStatement = {
  bind(params: unknown[]): boolean;
  step(): boolean;
  getAsObject(): Record<string, unknown>;
  free(): void;
};

type SqlJsDatabase = {
  run(sql: string, params?: unknown[]): unknown;
  prepare(sql: string): SqlJsStatement;
  getRowsModified(): number;
  close(): void;
  export(): Uint8Array;
};

type SqlJsFactory = (config?: Record<string, unknown>) => Promise<{
  Database: new (data?: Uint8Array) => SqlJsDatabase;
}>;

export interface EngineDatabase extends SqliteDatabaseLike {
  close(): void;
  flush(): void;
}

/**
 * Workers exposes only a `node:sqlite` stub whose DatabaseSync constructor throws,
 * and its file system is per-request. Detect it so we never try to persist there.
 */
export function isCloudflareWorkers(): boolean {
  const nav = (globalThis as { navigator?: { userAgent?: string } }).navigator;
  return typeof nav?.userAgent === 'string' && nav.userAgent === 'Cloudflare-Workers';
}

function wrapStatement(db: SqlJsDatabase, sql: string): SqliteStatementLike {
  const bind = (stmt: SqlJsStatement, params: unknown[]) => {
    // sql.js rejects undefined; callers use null for "no value".
    stmt.bind(params.map((p) => (p === undefined ? null : p)));
  };

  return {
    run(...params: unknown[]): { changes: number | bigint } {
      const stmt = db.prepare(sql);
      try {
        bind(stmt, params);
        stmt.step();
      } finally {
        stmt.free();
      }
      return { changes: db.getRowsModified() };
    },
    get(...params: unknown[]): unknown {
      const stmt = db.prepare(sql);
      try {
        bind(stmt, params);
        return stmt.step() ? stmt.getAsObject() : undefined;
      } finally {
        stmt.free();
      }
    },
    all(...params: unknown[]): unknown[] {
      const stmt = db.prepare(sql);
      const rows: unknown[] = [];
      try {
        bind(stmt, params);
        while (stmt.step()) rows.push(stmt.getAsObject());
      } finally {
        stmt.free();
      }
      return rows;
    },
  };
}

let enginePromise: Promise<{ Database: new (data?: Uint8Array) => SqlJsDatabase }> | null = null;

export async function loadSqliteEngine(): Promise<{
  open: (dbPath: string) => EngineDatabase;
}> {
  if (!enginePromise) {
    enginePromise = (initSqlJs as unknown as SqlJsFactory)({});
  }
  const SQL = await enginePromise;
  const remote = isCloudflareWorkers();

  return {
    open(dbPath: string): EngineDatabase {
      const inMemory = remote || dbPath === ':memory:';
      let initial: Uint8Array | undefined;

      if (!inMemory) {
        try {
          if (fs.existsSync(dbPath)) {
            initial = new Uint8Array(fs.readFileSync(dbPath));
          }
        } catch {
          // Corrupt/unreadable file: start fresh rather than crash the workspace.
          initial = undefined;
        }
      }

      const db = new SQL.Database(initial);

      let flushTimer: ReturnType<typeof setTimeout> | null = null;
      const persist = () => {
        if (inMemory) return;
        try {
          const bytes = db.export();
          fs.mkdirSync(path.dirname(dbPath), { recursive: true });
          fs.writeFileSync(dbPath, bytes);
        } catch {
          // Persistence is best-effort in serverless/dev environments.
        }
      };
      const scheduleFlush = () => {
        if (inMemory) return;
        if (flushTimer) clearTimeout(flushTimer);
        flushTimer = setTimeout(() => {
          flushTimer = null;
          persist();
        }, 300);
      };

      if (!inMemory) {
        // Make sure pending writes survive a normal Node shutdown.
        process.once('exit', persist);
      }

      return {
        exec(sql: string): void {
          db.run(sql);
          scheduleFlush();
        },
        prepare(sql: string): SqliteStatementLike {
          const statement = wrapStatement(db, sql);
          return {
            run: (...params: unknown[]) => {
              const result = statement.run(...params);
              scheduleFlush();
              return result;
            },
            get: (...params: unknown[]) => statement.get(...params),
            all: (...params: unknown[]) => statement.all(...params),
          };
        },
        close(): void {
          if (flushTimer) {
            clearTimeout(flushTimer);
            flushTimer = null;
          }
          persist();
          try {
            db.close();
          } catch {
            // ignore
          }
        },
        flush(): void {
          if (flushTimer) {
            clearTimeout(flushTimer);
            flushTimer = null;
          }
          persist();
        },
      };
    },
  };
}
