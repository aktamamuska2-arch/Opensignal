export type ExecutionState =
  | 'IDLE'
  | 'QUEUED'
  | 'RUNNING'
  | 'COMPLETED'
  | 'FAILED'
  | 'PARTIALLY_COMPLETED'
  | 'RATE_LIMITED'
  | 'CACHED';

export type AgentRole = 'recon' | 'analyst' | 'auditor';

export type ConnectorAuthClass =
  | 'FREE_NO_AUTH'
  | 'FREE_WITH_API_KEY'
  | 'PAID_OR_RESTRICTED'
  | 'LOCAL_SELF_HOSTED';

export type EntityType =
  | 'DOMAIN'
  | 'IP_ADDRESS'
  | 'ASN'
  | 'CERTIFICATE'
  | 'ORGANIZATION'
  | 'COMPANY'
  | 'PUBLIC_INSTITUTION'
  | 'LOCATION'
  | 'PUBLIC_EVENT'
  | 'NEWS_ARTICLE'
  | 'PUBLIC_REPORT'
  | 'SOFTWARE_PACKAGE'
  | 'VULNERABILITY'
  | 'PUBLIC_FIGURE';

export type EpistemicLabel =
  | 'FACT'
  | 'SOURCE_REPORTED_CLAIM'
  | 'ANALYTICAL_INTERPRETATION'
  | 'HYPOTHESIS'
  | 'UNVERIFIED';

export type VerificationStatus =
  | 'VERIFIED_WITH_EVIDENCE'
  | 'SUPPORTED_BUT_INCOMPLETE'
  | 'CONFLICTING_EVIDENCE'
  | 'UNVERIFIED'
  | 'UNSUPPORTED'
  | 'REJECTED';

export type RelationshipEpistemicStatus =
  | 'DIRECTLY_OBSERVED'
  | 'SOURCE_REPORTED'
  | 'INFERRED'
  | 'DISPUTED';

export type NodeCategory = 'acquisition' | 'processing' | 'intelligence' | 'storage';

export type PortDataType =
  | 'query'
  | 'documents'
  | 'evidence'
  | 'analysis'
  | 'audit'
  | 'graph'
  | 'report'
  | 'any';

export interface NodeLibraryItem {
  type: string;
  label: string;
  category: NodeCategory;
  description: string;
  connectorId?: string;
  agentRole?: AgentRole;
  inputPorts: { id: string; label: string; dataType: PortDataType }[];
  outputPorts: { id: string; label: string; dataType: PortDataType }[];
  defaultConfig: Record<string, string | number | boolean>;
}

export interface WorkflowNodeData extends Record<string, unknown> {
  nodeType: string;
  label: string;
  category: NodeCategory;
  status: ExecutionState;
  connectorId?: string;
  agentRole?: AgentRole;
  config: Record<string, string | number | boolean>;
  lastOutputPreview?: string;
  lastError?: string;
  lastRunAt?: string;
  executionMs?: number;
  provenanceSource?: string;
  evidenceCount?: number;
}

export interface WorkflowNode {
  id: string;
  type: string;
  position: { x: number; y: number };
  data: WorkflowNodeData;
}

export interface WorkflowEdge {
  id: string;
  source: string;
  target: string;
  sourceHandle?: string | null;
  targetHandle?: string | null;
  label?: string;
  animated?: boolean;
  data?: {
    dataType?: PortDataType;
    transferredCount?: number;
  };
}

export interface CollectionMetadata {
  source_id: string;
  source_name: string;
  source_url: string;
  collected_at: string;
  published_at: string | null;
  retrieval_method: string;
  content_hash: string;
  license_or_usage_policy: string;
  http_status: number | null;
}

export interface InvestigationRecord {
  id: string;
  title: string;
  objective: string;
  scope: string[];
  status: ExecutionState | 'PAUSED' | 'CANCELLED';
  is_demo: boolean;
  created_at: string;
  updated_at: string;
  workflow_nodes: WorkflowNode[];
  workflow_edges: WorkflowEdge[];
}

export interface EntityRecord {
  id: string;
  investigation_id: string;
  entity_type: EntityType;
  canonical_value: string;
  display_name: string;
  first_seen: string;
  last_seen: string;
  properties: Record<string, unknown>;
  evidence_ids: string[];
  is_demo?: boolean;
}

export interface DocumentRecord {
  id: string;
  investigation_id: string;
  source_id: string;
  source_name: string;
  title: string;
  canonical_url: string;
  published_at: string | null;
  collected_at: string;
  content_hash: string;
  language: string;
  content_reference: string;
  raw_excerpt: string;
  collection_metadata: CollectionMetadata;
  injection_flagged?: boolean;
  is_demo?: boolean;
}

export interface EvidenceRecord {
  id: string;
  investigation_id: string;
  document_id: string;
  excerpt: string;
  location_in_source: string;
  supporting_claim_ids: string[];
  provenance: {
    source_id: string;
    source_name: string;
    source_url: string;
    collected_at: string;
    content_hash: string;
  };
  is_demo?: boolean;
}

export interface ClaimRecord {
  id: string;
  investigation_id: string;
  assertion: string;
  epistemic_status: EpistemicLabel;
  verification_status: VerificationStatus;
  confidence: number;
  evidence_ids: string[];
  auditor_notes?: string;
  is_demo?: boolean;
}

export interface RelationshipRecord {
  id: string;
  investigation_id: string;
  source_entity_id: string;
  target_entity_id: string;
  relationship_type: string;
  status: RelationshipEpistemicStatus;
  confidence: number;
  evidence_ids: string[];
  source_name: string;
  observation_timestamp: string;
  epistemic_status: EpistemicLabel;
  is_demo?: boolean;
}

export interface AgentRunRecord {
  id: string;
  investigation_id: string;
  agent_role: AgentRole;
  model: string;
  start_time: string;
  end_time: string | null;
  execution_status: ExecutionState;
  token_usage: {
    prompt_tokens: number;
    completion_tokens: number;
    total_tokens: number;
  };
  input_reference: string;
  output_reference: string;
  output_json: Record<string, unknown> | null;
  error_message?: string | null;
}

export interface ConnectorRunRecord {
  id: string;
  investigation_id: string;
  connector_id: string;
  request_signature: string;
  execution_status: ExecutionState;
  collection_count: number;
  execution_time_ms: number;
  cached: boolean;
  error_details?: string | null;
  created_at: string;
}

export interface ExecutionLogRecord {
  id: string;
  investigation_id: string;
  timestamp: string;
  level: 'INFO' | 'WARN' | 'ERROR' | 'SUCCESS';
  source: string;
  message: string;
  details?: string;
}

export interface ConnectorDefinition {
  id: string;
  name: string;
  description: string;
  category:
    | 'NEWS_MEDIA'
    | 'DNS_NETWORK'
    | 'CERTIFICATES'
    | 'GEOSPATIAL'
    | 'HISTORICAL_ARCHIVE'
    | 'SOFTWARE_CVE'
    | 'COMMUNITY_SOCIAL'
    | 'WEB_PUBLIC';
  endpoint: string;
  method: 'GET' | 'POST';
  authClass: ConnectorAuthClass;
  authRequirement: string;
  usageLimitations: string;
  tosUrl: string;
  docsUrl: string;
  rateLimit: {
    requestsPerMinute: number;
    dailyQuotaLabel: string;
  };
  timeoutMs: number;
  cacheTtlSeconds: number;
  supportedOperations: string[];
  experimental?: boolean;
  enabled: boolean;
}

export interface AgentConfigStatus {
  role: AgentRole;
  label: string;
  responsibility: string;
  configured: boolean;
  keySource: 'env' | 'runtime' | 'shared_fallback' | 'missing';
  maskedKey: string | null;
  model: string;
  maxTokensBudget: number;
  connectionStatus: 'CONNECTED' | 'MISSING' | 'INVALID' | 'UNTESTED';
  lastTestedAt: string | null;
  lastError: string | null;
}

export interface GroqModelInfo {
  id: string;
  owned_by: string;
  context_window?: number;
  supportsToolCalling: boolean;
  supportsParallelToolCalling: boolean;
  supportsJsonMode: boolean;
  supportsStructuredOutputs: boolean;
  supportsBrowserTools: boolean;
}
