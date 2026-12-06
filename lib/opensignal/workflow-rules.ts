import { NODE_LIBRARY_MAP } from './node-library';
import type { PortDataType, WorkflowEdge, WorkflowNode } from './types';

const COMPATIBLE_TYPES: Record<PortDataType, PortDataType[]> = {
  query: ['query', 'any'],
  documents: ['documents', 'any'],
  evidence: ['evidence', 'analysis', 'any'],
  analysis: ['analysis', 'audit', 'graph', 'report', 'any'],
  audit: ['audit', 'analysis', 'report', 'graph', 'any'],
  graph: ['graph', 'report', 'any'],
  report: ['report', 'any'],
  any: ['query', 'documents', 'evidence', 'analysis', 'audit', 'graph', 'report', 'any'],
};

export interface ConnectionValidationResult {
  valid: boolean;
  reason?: string;
}

export function isConnectionValid(
  nodes: WorkflowNode[],
  edges: WorkflowEdge[],
  sourceId: string,
  targetId: string,
  sourceHandle?: string | null,
  targetHandle?: string | null
): ConnectionValidationResult {
  if (sourceId === targetId) {
    return { valid: false, reason: 'Simpul tidak dapat dihubungkan ke dirinya sendiri.' };
  }

  const sourceNode = nodes.find((n) => n.id === sourceId);
  const targetNode = nodes.find((n) => n.id === targetId);
  if (!sourceNode || !targetNode) {
    return { valid: false, reason: 'Simpul sumber atau tujuan tidak ditemukan.' };
  }

  const sourceMeta = NODE_LIBRARY_MAP.get(sourceNode.data.nodeType);
  const targetMeta = NODE_LIBRARY_MAP.get(targetNode.data.nodeType);
  if (!sourceMeta || !targetMeta) {
    return { valid: false, reason: 'Definisi tipe simpul tidak dikenali.' };
  }

  if (sourceMeta.outputPorts.length === 0) {
    return {
      valid: false,
      reason: `Simpul penyimpanan '${sourceNode.data.label}' tidak memiliki port keluaran.`,
    };
  }
  if (targetMeta.inputPorts.length === 0) {
    return {
      valid: false,
      reason: `Simpul '${targetNode.data.label}' tidak menerima koneksi masukan.`,
    };
  }

  const sPort =
    sourceMeta.outputPorts.find((p) => p.id === sourceHandle) ?? sourceMeta.outputPorts[0];
  const tPort =
    targetMeta.inputPorts.find((p) => p.id === targetHandle) ?? targetMeta.inputPorts[0];

  const allowed = COMPATIBLE_TYPES[sPort.dataType] ?? [];
  if (!allowed.includes(tPort.dataType)) {
    return {
      valid: false,
      reason: `Koneksi tidak kompatibel: keluaran '${sPort.label}' (${sPort.dataType}) tidak cocok dengan masukan '${tPort.label}' (${tPort.dataType}).`,
    };
  }

  // Prevent cycles
  if (wouldCreateCycle(edges, sourceId, targetId)) {
    return {
      valid: false,
      reason: 'Koneksi akan membentuk siklus (loop tak terbatas) pada alur kerja.',
    };
  }

  return { valid: true };
}

export function wouldCreateCycle(
  edges: WorkflowEdge[],
  newSource: string,
  newTarget: string
): boolean {
  const adjacency = new Map<string, string[]>();
  for (const e of edges) {
    const list = adjacency.get(e.source) ?? [];
    list.push(e.target);
    adjacency.set(e.source, list);
  }
  const list = adjacency.get(newSource) ?? [];
  list.push(newTarget);
  adjacency.set(newSource, list);

  // BFS from newTarget to see if newSource is reachable
  const visited = new Set<string>();
  const queue = [newTarget];
  while (queue.length > 0) {
    const curr = queue.shift()!;
    if (curr === newSource) return true;
    if (visited.has(curr)) continue;
    visited.add(curr);
    for (const next of adjacency.get(curr) ?? []) {
      if (!visited.has(next)) queue.push(next);
    }
  }
  return false;
}

export function computeExecutionOrder(
  nodes: WorkflowNode[],
  edges: WorkflowEdge[],
  targetNodeId?: string
): { order: WorkflowNode[]; hasCycle: boolean } {
  const nodeMap = new Map(nodes.map((n) => [n.id, n]));
  let activeIds = new Set(nodes.map((n) => n.id));

  if (targetNodeId && nodeMap.has(targetNodeId)) {
    // Include target node + upstream ancestors so running a selected node has its upstream context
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

  const inDegree = new Map<string, number>();
  const adj = new Map<string, string[]>();

  for (const id of activeIds) {
    inDegree.set(id, 0);
    adj.set(id, []);
  }

  for (const edge of edges) {
    if (activeIds.has(edge.source) && activeIds.has(edge.target)) {
      adj.get(edge.source)!.push(edge.target);
      inDegree.set(edge.target, (inDegree.get(edge.target) ?? 0) + 1);
    }
  }

  const queue: string[] = [];
  for (const [id, deg] of inDegree.entries()) {
    if (deg === 0) queue.push(id);
  }

  // Deterministic tie-break by x then y position
  queue.sort((a, b) => {
    const na = nodeMap.get(a)!;
    const nb = nodeMap.get(b)!;
    return na.position.x - nb.position.x || na.position.y - nb.position.y;
  });

  const order: WorkflowNode[] = [];
  while (queue.length > 0) {
    const curr = queue.shift()!;
    const node = nodeMap.get(curr);
    if (node) order.push(node);

    for (const next of adj.get(curr) ?? []) {
      const nextDeg = (inDegree.get(next) ?? 0) - 1;
      inDegree.set(next, nextDeg);
      if (nextDeg === 0) {
        queue.push(next);
      }
    }
  }

  return {
    order,
    hasCycle: order.length !== activeIds.size,
  };
}

export function computeAutoLayout(
  nodes: WorkflowNode[],
  edges: WorkflowEdge[]
): WorkflowNode[] {
  if (nodes.length === 0) return nodes;
  const depth = new Map<string, number>();
  for (const n of nodes) depth.set(n.id, 0);

  // Relax longest path depths for DAG
  for (let i = 0; i < nodes.length; i++) {
    let changed = false;
    for (const e of edges) {
      const ds = depth.get(e.source) ?? 0;
      const dt = depth.get(e.target) ?? 0;
      if (ds + 1 > dt) {
        depth.set(e.target, ds + 1);
        changed = true;
      }
    }
    if (!changed) break;
  }

  const columns = new Map<number, WorkflowNode[]>();
  for (const n of nodes) {
    const col = depth.get(n.id) ?? 0;
    const list = columns.get(col) ?? [];
    list.push(n);
    columns.set(col, list);
  }

  const xGap = 304;
  const yGap = 152;
  const maxColsPerRow = 3;
  const positioned = new Map<string, { x: number; y: number }>();

  // Measure height of Row 1 so Row 2 starts below any parallel nodes
  let row1MaxNodes = 1;
  for (const [col, list] of columns.entries()) {
    if (col < maxColsPerRow) {
      row1MaxNodes = Math.max(row1MaxNodes, list.length);
    }
  }
  const row2BaseY = 48 + row1MaxNodes * yGap + 44;

  for (const [col, list] of columns.entries()) {
    list.sort((a, b) => a.position.y - b.position.y);
    const rowIdx = Math.floor(col / maxColsPerRow);
    const colInRow = col % maxColsPerRow;
    const baseY = rowIdx === 0 ? 48 : row2BaseY + (rowIdx - 1) * (yGap * 2);

    list.forEach((node, idx) => {
      positioned.set(node.id, {
        x: 40 + colInRow * xGap,
        y: baseY + idx * yGap,
      });
    });
  }

  return nodes.map((n) => ({
    ...n,
    position: positioned.get(n.id) ?? n.position,
  }));
}
