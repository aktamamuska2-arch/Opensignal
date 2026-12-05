import { PostgresInvestigationAdapter } from './postgres';
import { getSqliteRepository } from './sqlite';
import type { InvestigationRepository } from './types';

let pgAdapter: PostgresInvestigationAdapter | null = null;

export function getRepository(): InvestigationRepository {
  return getSqliteRepository();
}

export function isPostgresConfigured(): boolean {
  return Boolean(
    process.env.OPENSIGNAL_PG_URL?.trim() || process.env.DATABASE_URL?.trim()
  );
}

export function getPostgresAdapter(): PostgresInvestigationAdapter | null {
  if (!isPostgresConfigured()) return null;
  if (!pgAdapter) {
    pgAdapter = new PostgresInvestigationAdapter();
  }
  return pgAdapter;
}

export function getActiveDbBackendInfo(): {
  backend: 'sqlite' | 'postgres';
  pgConfigured: boolean;
  sqlitePath: string;
} {
  const sqliteRepo = getSqliteRepository();
  const pgConfigured = isPostgresConfigured();
  return {
    backend: pgConfigured ? 'postgres' : 'sqlite',
    pgConfigured,
    sqlitePath: sqliteRepo.resolvedPath,
  };
}
