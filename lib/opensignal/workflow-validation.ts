import { z } from 'zod';
import { NODE_LIBRARY_MAP } from './node-library';
import { isConnectionValid } from './workflow-rules';
import type { WorkflowEdge, WorkflowNode } from './types';

export const ExecutionStateSchema = z.enum([
  'IDLE',
  'QUEUED',
  'RUNNING',
  'COMPLETED',
  'FAILED',
  'PARTIALLY_COMPLETED',
  'RATE_LIMITED',
  'CACHED',
  'AWAITING_APPROVAL',
  'SKIPPED',
  'PAUSED',
  'CANCELLED',
]);

export const AutonomyModeSchema = z.enum(['SUPERVISED', 'SEMI_AUTONOMOUS', 'AUTONOMOUS']);

export const RunGuardrailsSchema = z.object({
  maxRounds: z.number().int().min(1).max(6).default(5),
  maxConnectorCalls: z.number().int().min(1).max(60).default(24),
  maxTokensBudget: z.number().int().min(500).max(200_000).default(36_000),
  maxParallelTasks: z.number().int().min(1).max(8).default(4),
});

export const WorkflowNodeSchema = z.object({
  id: z.string().min(1).max(120),
  type: z.string().min(1).max(60).default('osintNode'),
  position: z.object({
    x: z.number().finite(),
    y: z.number().finite(),
  }),
  data: z.object({
    nodeType: z.string().min(1).max(80),
    label: z.string().min(1).max(160),
    category: z.enum(['acquisition', 'processing', 'intelligence', 'storage']),
    status: ExecutionStateSchema.default('IDLE'),
    connectorId: z.string().optional(),
    agentRole: z.enum(['recon', 'analyst', 'auditor']).optional(),
    config: z.record(z.string(), z.union([z.string(), z.number(), z.boolean()])).default({}),
  }),
});

export const WorkflowEdgeSchema = z.object({
  id: z.string().min(1).max(120),
  source: z.string().min(1).max(120),
  target: z.string().min(1).max(120),
  sourceHandle: z.string().nullable().optional(),
  targetHandle: z.string().nullable().optional(),
  label: z.string().max(120).optional(),
  animated: z.boolean().optional(),
  data: z
    .object({
      dataType: z
        .enum(['query', 'documents', 'evidence', 'analysis', 'audit', 'graph', 'report', 'any'])
        .optional(),
      transferredCount: z.number().optional(),
    })
    .optional(),
});

export const WorkflowBlueprintSchema = z.object({
  label: z.string().min(1).max(120).default('Versi Diterbitkan'),
  nodes: z.array(WorkflowNodeSchema).max(80),
  edges: z.array(WorkflowEdgeSchema).max(240),
});

export const WorkflowTemplatePayloadSchema = z.object({
  name: z.string().min(2).max(120),
  description: z.string().min(2).max(500),
  category: z.string().min(2).max(60).default('Kustom'),
  nodes: z.array(WorkflowNodeSchema).min(1).max(80),
  edges: z.array(WorkflowEdgeSchema).max(240),
});

export function validateWorkflowBlueprint(input: {
  nodes: unknown;
  edges: unknown;
}): {
  valid: boolean;
  nodes?: WorkflowNode[];
  edges?: WorkflowEdge[];
  errors: string[];
} {
  const parsed = WorkflowBlueprintSchema.safeParse({
    label: 'validasi',
    nodes: input.nodes,
    edges: input.edges,
  });

  if (!parsed.success) {
    return {
      valid: false,
      errors: parsed.error.issues.map((i) => `${i.path.join('.') || 'root'}: ${i.message}`),
    };
  }

  const errors: string[] = [];
  const typedNodes = parsed.data.nodes as WorkflowNode[];
  const typedEdges = parsed.data.edges as WorkflowEdge[];

  const seenNodeIds = new Set<string>();
  for (const n of typedNodes) {
    if (seenNodeIds.has(n.id)) {
      errors.push(`ID simpul duplikat: ${n.id}`);
    }
    seenNodeIds.add(n.id);
    if (!NODE_LIBRARY_MAP.has(n.data.nodeType)) {
      errors.push(`Tipe simpul tidak dikenal pada pustaka: ${n.data.nodeType}`);
    }
  }

  const checkedEdges: WorkflowEdge[] = [];
  for (const e of typedEdges) {
    if (!seenNodeIds.has(e.source) || !seenNodeIds.has(e.target)) {
      errors.push(`Edge '${e.id}' mereferensikan simpul yang tidak ada.`);
      continue;
    }
    const connCheck = isConnectionValid(
      typedNodes,
      checkedEdges,
      e.source,
      e.target,
      e.sourceHandle,
      e.targetHandle
    );
    if (!connCheck.valid) {
      errors.push(`Edge '${e.id}': ${connCheck.reason || 'koneksi tidak valid'}`);
    } else {
      checkedEdges.push(e);
    }
  }

  if (errors.length > 0) {
    return { valid: false, errors };
  }

  return {
    valid: true,
    nodes: typedNodes,
    edges: typedEdges,
    errors: [],
  };
}
