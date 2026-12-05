import { sha256Hash } from '@/lib/opensignal/security';
import { wouldCreateCycle } from '@/lib/opensignal/workflow-rules';
import type { WorkflowEdge, WorkflowNode } from '@/lib/opensignal/types';

export interface CompiledWorkflowPlan {
  stages: WorkflowNode[][];
  hasCycle: boolean;
  totalNodes: number;
}

export function compileBlueprintStages(
  nodes: WorkflowNode[],
  edges: WorkflowEdge[],
  targetNodeId?: string
): CompiledWorkflowPlan {
  if (nodes.length === 0) {
    return { stages: [], hasCycle: false, totalNodes: 0 };
  }

  const nodeMap = new Map(nodes.map((n) => [n.id, n]));
  let activeIds = new Set(nodes.map((n) => n.id));

  if (targetNodeId && nodeMap.has(targetNodeId)) {
    const ancestors = new Set<string>([targetNodeId]);
    const queue = [targetNodeId];
    while (queue.length > 0) {
      const curr = queue.shift()!;
      for (const edge of edges) {
        if (edge.target === curr && !ancestors.has(edge.source)) {
          ancestors.add(edge.source);
          queue.push(edge.source);
        }
      }
    }
    activeIds = ancestors;
  }

  // Check cycles upfront
  const filteredEdges = edges.filter((e) => activeIds.has(e.source) && activeIds.has(e.target));
  for (let i = 0; i < filteredEdges.length; i++) {
    const remaining = filteredEdges.filter((_, idx) => idx !== i);
    if (wouldCreateCycle(remaining, filteredEdges[i].source, filteredEdges[i].target)) {
      return { stages: [], hasCycle: true, totalNodes: activeIds.size };
    }
  }

  const inDegree = new Map<string, number>();
  const adj = new Map<string, string[]>();
  for (const id of activeIds) {
    inDegree.set(id, 0);
    adj.set(id, []);
  }
  for (const edge of filteredEdges) {
    adj.get(edge.source)!.push(edge.target);
    inDegree.set(edge.target, (inDegree.get(edge.target) ?? 0) + 1);
  }

  let frontier: string[] = [];
  for (const [id, deg] of inDegree.entries()) {
    if (deg === 0) frontier.push(id);
  }

  const sortIds = (ids: string[]) =>
    ids.sort((a, b) => {
      const na = nodeMap.get(a)!;
      const nb = nodeMap.get(b)!;
      return na.position.y - nb.position.y || na.position.x - nb.position.x;
    });

  const stages: WorkflowNode[][] = [];
  let visitedCount = 0;

  while (frontier.length > 0) {
    sortIds(frontier);
    const stageNodes = frontier.map((id) => nodeMap.get(id)!).filter(Boolean);
    stages.push(stageNodes);
    visitedCount += stageNodes.length;

    const nextFrontier: string[] = [];
    for (const id of frontier) {
      for (const neighbor of adj.get(id) ?? []) {
        const nextDeg = (inDegree.get(neighbor) ?? 0) - 1;
        inDegree.set(neighbor, nextDeg);
        if (nextDeg === 0) {
          nextFrontier.push(neighbor);
        }
      }
    }
    frontier = nextFrontier;
  }

  return {
    stages,
    hasCycle: visitedCount !== activeIds.size,
    totalNodes: activeIds.size,
  };
}

export function buildTaskIdempotencyKey(params: {
  runId: string;
  stageIndex: number;
  nodeId: string;
  attempt?: number;
}): string {
  return sha256Hash(
    `${params.runId}:s${params.stageIndex}:n${params.nodeId}:a${params.attempt ?? 1}`
  ).slice(0, 24);
}
