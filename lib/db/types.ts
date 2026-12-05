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
  versions?: WorkflowVersionRecord[];
  runs?: InvestigationRunRecord[];
  proposals?: BranchProposalRecord[];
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

export interface AuthCredentialRecord {
  id: string;
  actor_id: string;
  salt: string;
  password_hash: string;
  role: 'admin' | 'analyst';
  created_at: string;
  last_login_at: string | null;
}

export interface CheckpointRow {
  thread_id: string;
  checkpoint_ns: string;
  checkpoint_id: string;
  parent_checkpoint_id: string | null;
  checkpoint_json: string;
  metadata_json: string;
  created_at: string;
}

export interface CheckpointWriteRow {
  thread_id: string;
  checkpoint_ns: string;
  checkpoint_id: string;
  task_id: string;
  idx: number;
  channel: string;
  type: string;
  value_json: string;
}

export interface InvestigationRepository {
  listInvestigations(ownerId?: string): InvestigationRecord[];
  getInvestigationBundle(id: string): InvestigationBundle | null;
  createInvestigation(inv: InvestigationRecord): InvestigationRecord;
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

  // Immutable Workflow Versions
  listWorkflowVersions(investigationId: string): WorkflowVersionRecord[];
  getWorkflowVersion(versionId: string): WorkflowVersionRecord | null;
  createWorkflowVersion(version: WorkflowVersionRecord): WorkflowVersionRecord;
  mutateWorkflowVersion(versionId: string, patch: Record<string, unknown>): never;

  // Investigation Runs & Runtime Tasks
  listInvestigationRuns(investigationId: string): InvestigationRunRecord[];
  getInvestigationRun(runId: string): InvestigationRunRecord | null;
  createInvestigationRun(run: InvestigationRunRecord): InvestigationRunRecord;
  updateInvestigationRun(
    runId: string,
    patch: Partial<InvestigationRunRecord>
  ): InvestigationRunRecord | null;

  listRuntimeTasks(runId: string): RuntimeTaskRecord[];
  getRuntimeTask(taskId: string): RuntimeTaskRecord | null;
  getRuntimeTaskByIdempotencyKey(runId: string, key: string): RuntimeTaskRecord | null;
  upsertRuntimeTask(task: RuntimeTaskRecord): void;

  // Append-Only Execution Events
  appendExecutionEvent(event: Omit<ExecutionEventRecord, 'seq'>): ExecutionEventRecord;
  listExecutionEvents(runId: string, afterSeq?: number): ExecutionEventRecord[];
  getLatestExecutionSeq(runId: string): number;

  // Branch Proposals & Approvals
  listBranchProposals(investigationId: string, runId?: string): BranchProposalRecord[];
  getBranchProposal(proposalId: string): BranchProposalRecord | null;
  createBranchProposal(proposal: BranchProposalRecord): BranchProposalRecord;
  updateBranchProposal(
    proposalId: string,
    patch: Partial<BranchProposalRecord>
  ): BranchProposalRecord | null;
  createApproval(approval: ApprovalRecord): void;
  listApprovals(runId: string): ApprovalRecord[];

  // Workflow Templates
  listWorkflowTemplates(): WorkflowTemplateRecord[];
  getWorkflowTemplate(id: string): WorkflowTemplateRecord | null;
  createWorkflowTemplate(tpl: WorkflowTemplateRecord): WorkflowTemplateRecord;
  deleteWorkflowTemplate(id: string): boolean;

  // Auth & Audit Logs
  hasAuthCredentials(): boolean;
  getAuthCredentialByActor(actorId: string): AuthCredentialRecord | null;
  claimAuthCredential(cred: AuthCredentialRecord): boolean;
  updateAuthLastLogin(actorId: string, at: string): void;
  insertAuditLog(entry: AuditLogRecord): void;
  listAuditLogs(limit?: number): AuditLogRecord[];
  pruneOldLogs(retentionDays: number): { deletedWorkflowLogs: number; deletedAuditLogs: number };

  // LangGraph Checkpoints
  putCheckpoint(row: CheckpointRow): void;
  getCheckpointTuple(
    threadId: string,
    checkpointNs: string,
    checkpointId?: string
  ): CheckpointRow | null;
  listCheckpoints(threadId: string, checkpointNs: string, limit?: number): CheckpointRow[];
  putCheckpointWrites(writes: CheckpointWriteRow[]): void;
  listCheckpointWrites(
    threadId: string,
    checkpointNs: string,
    checkpointId: string
  ): CheckpointWriteRow[];
  deleteCheckpointsByThread(threadId: string): void;
}
