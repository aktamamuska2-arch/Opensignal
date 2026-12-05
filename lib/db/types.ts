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

export interface InvestigationBundle {
  investigation: InvestigationRecord;
  entities: EntityRecord[];
  documents: DocumentRecord[];
  evidence: EvidenceRecord[];
  claims: ClaimRecord[];
  relationships: RelationshipRecord[];
  agentRuns: AgentRunRecord[];
  connectorRuns: ConnectorRunRecord[];
  logs: ExecutionLogRecord[];
}

export interface StoredAgentSettings {
  role: AgentRole;
  runtimeApiKey: string | null;
  model: string;
  maxTokensBudget: number;
  lastTestedAt: string | null;
  lastTestOk: boolean | null;
  lastTestError: string | null;
}

export interface RuntimeGlobalSettings {
  sharedKeyFallbackEnabled: boolean;
  maxOrchestratorRounds: number;
}

export interface InvestigationRepository {
  listInvestigations(): InvestigationRecord[];
  getInvestigationBundle(id: string): InvestigationBundle | null;
  createInvestigation(inv: InvestigationRecord): InvestigationRecord;
  updateInvestigation(
    id: string,
    patch: Partial<
      Pick<InvestigationRecord, 'title' | 'objective' | 'scope' | 'status' | 'workflow_nodes' | 'workflow_edges'>
    >
  ): InvestigationRecord | null;
  deleteInvestigation(id: string): boolean;

  upsertEntity(entity: EntityRecord): void;
  insertDocument(doc: DocumentRecord): void;
  insertEvidence(ev: EvidenceRecord): void;
  upsertClaim(claim: ClaimRecord): void;
  upsertRelationship(rel: RelationshipRecord): void;
  insertAgentRun(run: AgentRunRecord): void;
  insertConnectorRun(run: ConnectorRunRecord): void;
  insertLog(log: ExecutionLogRecord): void;

  clearInvestigationFindings(investigationId: string): void;

  getAgentSettings(role: AgentRole): StoredAgentSettings;
  saveAgentSettings(settings: Partial<StoredAgentSettings> & { role: AgentRole }): void;
  getGlobalSettings(): RuntimeGlobalSettings;
  saveGlobalSettings(settings: Partial<RuntimeGlobalSettings>): void;
}
