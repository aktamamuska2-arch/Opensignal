'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ReactFlow,
  Background,
  Controls,
  MiniMap,
  addEdge,
  useNodesState,
  useEdgesState,
  type Connection,
  type Edge,
  type Node,
  ReactFlowProvider,
  useReactFlow,
} from '@xyflow/react';
import {
  ChevronDown,
  ChevronUp,
  Copy,
  Download,
  LayoutGrid,
  Pause,
  Play,
  Plus,
  Redo2,
  Save,
  Search,
  Settings,
  Square,
  Terminal,
  Trash2,
  Undo2,
  Upload,
} from 'lucide-react';
import { NODE_LIBRARY, NODE_LIBRARY_MAP } from '@/lib/opensignal/node-library';
import { computeAutoLayout, isConnectionValid } from '@/lib/opensignal/workflow-rules';
import { OsintCustomNode } from './OsintCustomNode';
import { ExecutionStateIndicator } from './StatusBadge';
import type { InvestigationBundle } from '@/lib/db/types';
import type {
  NodeCategory,
  WorkflowEdge,
  WorkflowNode,
  WorkflowNodeData,
} from '@/lib/opensignal/types';

interface WorkflowWorkspaceProps {
  bundle: InvestigationBundle;
  onRefreshBundle: () => Promise<void>;
  onNavigateSettings: () => void;
}

type ConsoleTab =
  | 'logs'
  | 'agents'
  | 'connectors'
  | 'api_usage'
  | 'errors'
  | 'evidence';

const nodeTypes = { osintNode: OsintCustomNode };

function WorkflowCanvasInner({
  bundle,
  onRefreshBundle,
  onNavigateSettings,
}: WorkflowWorkspaceProps) {
  const { fitView, screenToFlowPosition } = useReactFlow();
  const [title, setTitle] = useState(bundle.investigation.title);
  const [nodes, setNodes, onNodesChange] = useNodesState<Node<WorkflowNodeData>>(
    bundle.investigation.workflow_nodes as Node<WorkflowNodeData>[]
  );
  const [edges, setEdges, onEdgesChange] = useEdgesState<Edge>(
    bundle.investigation.workflow_edges as Edge[]
  );

  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(
    bundle.investigation.workflow_nodes[0]?.id ?? null
  );
  const [libraryQuery, setLibraryQuery] = useState('');
  const [canvasSearch, setCanvasSearch] = useState('');
  const [consoleOpen, setConsoleOpen] = useState(true);
  const [consoleTab, setConsoleTab] = useState<ConsoleTab>('logs');
  const [isRunning, setIsRunning] = useState(false);
  const [isPaused, setIsPaused] = useState(false);
  const [statusNotice, setStatusNotice] = useState<{
    kind: 'info' | 'error' | 'success';
    text: string;
  } | null>(null);
  const [streamLogs, setStreamLogs] = useState(bundle.logs);

  const liveLogs = useMemo(() => {
    const map = new Map(bundle.logs.map((l) => [l.id, l]));
    for (const l of streamLogs) {
      map.set(l.id, l);
    }
    return Array.from(map.values()).sort((a, b) =>
      b.timestamp.localeCompare(a.timestamp)
    );
  }, [bundle.logs, streamLogs]);

  // Undo / Redo history stacks
  const historyRef = useRef<Array<{ nodes: Node<WorkflowNodeData>[]; edges: Edge[] }>>([]);
  const redoRef = useRef<Array<{ nodes: Node<WorkflowNodeData>[]; edges: Edge[] }>>([]);
  const clipboardRef = useRef<Node<WorkflowNodeData> | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const pushHistory = useCallback(() => {
    historyRef.current = [
      ...historyRef.current.slice(-24),
      { nodes: structuredClone(nodes), edges: structuredClone(edges) },
    ];
    redoRef.current = [];
  }, [nodes, edges]);

  const handleUndo = useCallback(() => {
    const prev = historyRef.current.pop();
    if (!prev) return;
    redoRef.current.push({ nodes: structuredClone(nodes), edges: structuredClone(edges) });
    setNodes(prev.nodes);
    setEdges(prev.edges);
  }, [nodes, edges, setNodes, setEdges]);

  const handleRedo = useCallback(() => {
    const next = redoRef.current.pop();
    if (!next) return;
    historyRef.current.push({ nodes: structuredClone(nodes), edges: structuredClone(edges) });
    setNodes(next.nodes);
    setEdges(next.edges);
  }, [nodes, edges, setNodes, setEdges]);

  const selectedNode = useMemo(
    () => nodes.find((n) => n.id === selectedNodeId) ?? null,
    [nodes, selectedNodeId]
  );

  const handleSaveWorkflow = useCallback(
    async (silent = false) => {
      try {
        const res = await fetch(`/api/investigations/${bundle.investigation.id}`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            title,
            workflow_nodes: nodes,
            workflow_edges: edges,
          }),
        });
        if (!res.ok) throw new Error('Gagal menyimpan alur kerja.');
        if (!silent) {
          setStatusNotice({ kind: 'success', text: 'Alur kerja disimpan ke SQLite.' });
        }
        await onRefreshBundle();
      } catch (err) {
        setStatusNotice({
          kind: 'error',
          text: err instanceof Error ? err.message : 'Gagal menyimpan.',
        });
      }
    },
    [bundle.investigation.id, title, nodes, edges, onRefreshBundle]
  );

  const onConnect = useCallback(
    (connection: Connection) => {
      if (!connection.source || !connection.target) return;
      const check = isConnectionValid(
        nodes as unknown as WorkflowNode[],
        edges as unknown as WorkflowEdge[],
        connection.source,
        connection.target,
        connection.sourceHandle,
        connection.targetHandle
      );
      if (!check.valid) {
        setStatusNotice({
          kind: 'error',
          text: check.reason || 'Koneksi antar simpul tidak kompatibel.',
        });
        return;
      }

      pushHistory();
      const sourceNode = nodes.find((n) => n.id === connection.source);
      const sourceMeta = sourceNode ? NODE_LIBRARY_MAP.get(sourceNode.data.nodeType) : undefined;
      const outPort = sourceMeta?.outputPorts.find((p) => p.id === connection.sourceHandle) ?? sourceMeta?.outputPorts[0];

      setEdges((eds) =>
        addEdge(
          {
            ...connection,
            label: outPort?.label || 'Data',
            style: { stroke: '#14B8A6' },
            labelStyle: { fill: '#94A3B8', fontSize: 11 },
            labelBgStyle: { fill: '#0E141B', fillOpacity: 0.9 },
          },
          eds
        )
      );
      setStatusNotice(null);
    },
    [nodes, edges, pushHistory, setEdges]
  );

  const addNodeFromLibrary = useCallback(
    (nodeType: string, dropPosition?: { x: number; y: number }) => {
      const meta = NODE_LIBRARY_MAP.get(nodeType);
      if (!meta) return;
      pushHistory();

      const id = `node-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
      const pos = dropPosition ?? {
        x: 120 + (nodes.length % 4) * 280,
        y: 80 + Math.floor(nodes.length / 4) * 160,
      };

      const newNode: Node<WorkflowNodeData> = {
        id,
        type: 'osintNode',
        position: pos,
        data: {
          nodeType: meta.type,
          label: meta.label,
          category: meta.category,
          connectorId: meta.connectorId,
          agentRole: meta.agentRole,
          status: 'IDLE',
          config: { ...meta.defaultConfig },
        },
      };

      setNodes((nds) => [...nds, newNode]);
      setSelectedNodeId(id);
    },
    [nodes.length, pushHistory, setNodes]
  );

  const onDrop = useCallback(
    (event: React.DragEvent) => {
      event.preventDefault();
      const nodeType = event.dataTransfer.getData('application/opensignal-node');
      if (!nodeType) return;
      const pos = screenToFlowPosition({ x: event.clientX, y: event.clientY });
      addNodeFromLibrary(nodeType, pos);
    },
    [screenToFlowPosition, addNodeFromLibrary]
  );

  const duplicateNode = useCallback(
    (nodeToDup: Node<WorkflowNodeData>) => {
      pushHistory();
      const id = `node-${Date.now().toString(36)}`;
      const dup: Node<WorkflowNodeData> = {
        ...structuredClone(nodeToDup),
        id,
        position: { x: nodeToDup.position.x + 40, y: nodeToDup.position.y + 40 },
        selected: true,
        data: {
          ...structuredClone(nodeToDup.data),
          label: `${nodeToDup.data.label} (Salinan)`,
          status: 'IDLE',
        },
      };
      setNodes((nds) => [...nds.map((n) => ({ ...n, selected: false })), dup]);
      setSelectedNodeId(id);
    },
    [pushHistory, setNodes]
  );

  const deleteNode = useCallback(
    (nodeId: string) => {
      pushHistory();
      setNodes((nds) => nds.filter((n) => n.id !== nodeId));
      setEdges((eds) => eds.filter((e) => e.source !== nodeId && e.target !== nodeId));
      if (selectedNodeId === nodeId) setSelectedNodeId(null);
    },
    [pushHistory, selectedNodeId, setNodes, setEdges]
  );

  // Keyboard shortcuts (Ctrl+C, Ctrl+V, Ctrl+Z, Ctrl+Y)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT')) {
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z' && !e.shiftKey) {
        e.preventDefault();
        handleUndo();
      } else if ((e.ctrlKey || e.metaKey) && (e.key.toLowerCase() === 'y' || (e.shiftKey && e.key.toLowerCase() === 'z'))) {
        e.preventDefault();
        handleRedo();
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'c' && selectedNode) {
        clipboardRef.current = selectedNode;
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'v' && clipboardRef.current) {
        e.preventDefault();
        duplicateNode(clipboardRef.current);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [handleUndo, handleRedo, selectedNode, duplicateNode]);

  const handleAutoLayout = useCallback(() => {
    pushHistory();
    const next = computeAutoLayout(
      nodes as unknown as WorkflowNode[],
      edges as unknown as WorkflowEdge[]
    );
    setNodes(next as Node<WorkflowNodeData>[]);
    setTimeout(() => fitView({ padding: 0.28 }), 40);
  }, [nodes, edges, pushHistory, setNodes, fitView]);

  const handleRun = useCallback(
    async (targetNodeId?: string) => {
      await handleSaveWorkflow(true);
      setIsRunning(true);
      setIsPaused(false);
      setConsoleOpen(true);
      setStatusNotice({
        kind: 'info',
        text: targetNodeId ? 'Menjalankan simpul terpilih...' : 'Menjalankan seluruh alur kerja...',
      });

      try {
        const res = await fetch(`/api/investigations/${bundle.investigation.id}/run`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ mode: 'workflow', targetNodeId }),
        });

        if (!res.body) throw new Error('Stream eksekusi tidak tersedia.');
        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buffer = '';

        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const frames = buffer.split('\n\n');
          buffer = frames.pop() || '';

          for (const frame of frames) {
            const eventLine = frame.match(/^event:\s*(.+)$/m)?.[1]?.trim();
            const dataLine = frame.match(/^data:\s*(.+)$/m)?.[1]?.trim();
            if (!eventLine || !dataLine) continue;
            const payload = JSON.parse(dataLine);

            if (eventLine === 'node_status') {
              setNodes((nds) =>
                nds.map((n) =>
                  n.id === payload.nodeId
                    ? { ...n, data: { ...n.data, ...payload } }
                    : n
                )
              );
            } else if (eventLine === 'log') {
              setStreamLogs((prev) => [payload, ...prev].slice(0, 150));
            } else if (eventLine === 'done') {
              setStatusNotice({
                kind: payload.status === 'COMPLETED' ? 'success' : 'info',
                text: `Eksekusi selesai (${payload.status}).`,
              });
            } else if (eventLine === 'error') {
              setStatusNotice({ kind: 'error', text: payload.message || 'Terjadi galat.' });
            }
          }
        }
        await onRefreshBundle();
      } catch (err) {
        setStatusNotice({
          kind: 'error',
          text: err instanceof Error ? err.message : 'Eksekusi gagal.',
        });
      } finally {
        setIsRunning(false);
        setIsPaused(false);
      }
    },
    [bundle.investigation.id, handleSaveWorkflow, onRefreshBundle, setNodes]
  );

  const handleControl = async (action: 'pause' | 'resume' | 'cancel') => {
    await fetch(`/api/investigations/${bundle.investigation.id}/control`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action }),
    });
    if (action === 'pause') setIsPaused(true);
    if (action === 'resume') setIsPaused(false);
    if (action === 'cancel') {
      setIsRunning(false);
      setIsPaused(false);
    }
  };

  const handleExportWorkflowJson = () => {
    const blob = new Blob(
      [JSON.stringify({ title, nodes, edges }, null, 2)],
      { type: 'application/json' }
    );
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `opensignal-workflow-${bundle.investigation.id}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleImportWorkflowJson = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const parsed = JSON.parse(String(reader.result));
        if (Array.isArray(parsed.nodes) && Array.isArray(parsed.edges)) {
          pushHistory();
          setNodes(parsed.nodes);
          setEdges(parsed.edges);
          setStatusNotice({ kind: 'success', text: 'Alur kerja JSON berhasil diimpor.' });
        }
      } catch {
        setStatusNotice({ kind: 'error', text: 'File JSON alur kerja tidak valid.' });
      }
    };
    reader.readAsText(file);
  };

  const updateSelectedNodeConfig = (key: string, value: string | number | boolean) => {
    if (!selectedNode) return;
    setNodes((nds) =>
      nds.map((n) =>
        n.id === selectedNode.id
          ? { ...n, data: { ...n.data, config: { ...n.data.config, [key]: value } } }
          : n
      )
    );
  };

  const categories: Array<{ id: NodeCategory; title: string }> = [
    { id: 'acquisition', title: 'A. Akuisisi Data' },
    { id: 'processing', title: 'B. Pemrosesan' },
    { id: 'intelligence', title: 'C. Intelijen' },
    { id: 'storage', title: 'D. Penyimpanan' },
  ];

  const filteredLibrary = useMemo(() => {
    const q = libraryQuery.trim().toLowerCase();
    if (!q) return NODE_LIBRARY;
    return NODE_LIBRARY.filter(
      (item) =>
        item.label.toLowerCase().includes(q) ||
        item.description.toLowerCase().includes(q) ||
        item.type.toLowerCase().includes(q)
    );
  }, [libraryQuery]);

  const totalTokensUsed = useMemo(
    () => bundle.agentRuns.reduce((acc, r) => acc + (r.token_usage?.total_tokens || 0), 0),
    [bundle.agentRuns]
  );

  const errorItems = useMemo(
    () => liveLogs.filter((l) => l.level === 'ERROR' || l.level === 'WARN'),
    [liveLogs]
  );

  return (
    <div className="flex flex-col h-full bg-[#090D12]">
      {/* Top Toolbar */}
      <div className="h-12 px-3 border-b border-slate-800 bg-[#0E141C] flex items-center justify-between gap-3 shrink-0 overflow-x-auto">
        <div className="flex items-center gap-2.5 min-w-0">
          <input
            aria-label="Judul Investigasi"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            className="bg-[#141D28] border border-slate-800 rounded px-2.5 py-1 text-sm font-semibold text-slate-100 w-56 md:w-80 focus:outline-none focus:border-cyan-500"
          />
          <span
            className={`text-[11px] font-mono px-2 py-0.5 rounded border whitespace-nowrap shrink-0 ${
              bundle.investigation.is_demo
                ? 'text-amber-300 border-amber-800/70 bg-amber-950/30'
                : 'text-teal-300 border-teal-800/70 bg-teal-950/30'
            }`}
          >
            {bundle.investigation.is_demo ? 'Data Contoh (Demo)' : 'Investigasi Nyata'}
          </span>
          <ExecutionStateIndicator state={bundle.investigation.status} />
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            onClick={() => handleSaveWorkflow(false)}
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium rounded border border-slate-700 bg-[#141D28] text-slate-200 hover:bg-slate-800 whitespace-nowrap shrink-0"
          >
            <Save className="w-3.5 h-3.5" />
            <span>Simpan</span>
          </button>

          <button
            type="button"
            disabled={!selectedNode || isRunning}
            onClick={() => selectedNode && handleRun(selectedNode.id)}
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium rounded border border-slate-700 bg-[#141D28] text-slate-200 hover:bg-slate-800 disabled:opacity-40 whitespace-nowrap shrink-0"
          >
            <Play className="w-3.5 h-3.5 text-teal-400" />
            <span>Jalankan Simpul</span>
          </button>

          <button
            type="button"
            disabled={isRunning || nodes.length === 0}
            onClick={() => handleRun()}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded bg-cyan-600 text-white hover:bg-cyan-500 disabled:opacity-40 whitespace-nowrap shrink-0"
          >
            <Play className="w-3.5 h-3.5" />
            <span>Jalankan Alur Kerja</span>
          </button>

          {isRunning && (
            <>
              <button
                type="button"
                onClick={() => handleControl(isPaused ? 'resume' : 'pause')}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium rounded border border-amber-700/70 bg-amber-950/40 text-amber-300 whitespace-nowrap shrink-0"
              >
                <Pause className="w-3.5 h-3.5" />
                <span>{isPaused ? 'Lanjutkan' : 'Jeda'}</span>
              </button>
              <button
                type="button"
                onClick={() => handleControl('cancel')}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium rounded border border-rose-700/70 bg-rose-950/40 text-rose-300 whitespace-nowrap shrink-0"
              >
                <Square className="w-3.5 h-3.5" />
                <span>Batalkan</span>
              </button>
            </>
          )}

          <div className="h-5 w-px bg-slate-800 mx-1" />

          <button
            type="button"
            aria-label="Undo"
            title="Undo (Ctrl+Z)"
            onClick={handleUndo}
            className="p-1.5 rounded border border-slate-800 text-slate-300 hover:bg-slate-800"
          >
            <Undo2 className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            aria-label="Redo"
            title="Redo (Ctrl+Y)"
            onClick={handleRedo}
            className="p-1.5 rounded border border-slate-800 text-slate-300 hover:bg-slate-800"
          >
            <Redo2 className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            aria-label="Tata Letak Otomatis"
            title="Tata Letak Otomatis"
            onClick={handleAutoLayout}
            className="p-1.5 rounded border border-slate-800 text-slate-300 hover:bg-slate-800"
          >
            <LayoutGrid className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            aria-label="Ekspor JSON"
            title="Ekspor Alur Kerja JSON"
            onClick={handleExportWorkflowJson}
            className="p-1.5 rounded border border-slate-800 text-slate-300 hover:bg-slate-800"
          >
            <Download className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            aria-label="Impor JSON"
            title="Impor Alur Kerja JSON"
            onClick={() => fileInputRef.current?.click()}
            className="p-1.5 rounded border border-slate-800 text-slate-300 hover:bg-slate-800"
          >
            <Upload className="w-3.5 h-3.5" />
          </button>
          <input
            ref={fileInputRef}
            type="file"
            accept="application/json"
            className="hidden"
            onChange={handleImportWorkflowJson}
          />
          <button
            type="button"
            aria-label="Pengaturan Agen Groq"
            onClick={onNavigateSettings}
            className="p-1.5 rounded border border-slate-800 text-slate-300 hover:bg-slate-800"
          >
            <Settings className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {statusNotice && (
        <div
          className={`px-4 py-1.5 text-xs border-b flex items-center justify-between ${
            statusNotice.kind === 'error'
              ? 'bg-rose-950/50 border-rose-900/60 text-rose-200'
              : statusNotice.kind === 'success'
                ? 'bg-teal-950/40 border-teal-900/60 text-teal-200'
                : 'bg-cyan-950/40 border-cyan-900/60 text-cyan-200'
          }`}
        >
          <span>{statusNotice.text}</span>
          <button
            type="button"
            onClick={() => setStatusNotice(null)}
            className="text-xs underline opacity-80 hover:opacity-100"
          >
            Tutup
          </button>
        </div>
      )}

      {/* Main 3-Panel Split */}
      <div className="flex-1 min-h-0 flex overflow-hidden">
        {/* LEFT PANEL: Node & Source Library */}
        <aside className="w-64 shrink-0 border-r border-slate-800 bg-[#0D131B] flex flex-col min-h-0">
          <div className="p-3 border-b border-slate-800 space-y-2">
            <div className="text-xs font-semibold text-slate-200">
              Pustaka Simpul & Sumber
            </div>
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-slate-500 absolute left-2.5 top-2.5" />
              <input
                aria-label="Cari simpul di pustaka"
                value={libraryQuery}
                onChange={(e) => setLibraryQuery(e.target.value)}
                placeholder="Cari konektor atau agen..."
                className="w-full bg-[#141D28] border border-slate-800 rounded pl-8 pr-2.5 py-1.5 text-xs text-slate-200 placeholder:text-slate-500 focus:outline-none focus:border-cyan-500"
              />
            </div>
          </div>

          <div className="flex-1 overflow-y-auto p-2.5 space-y-4">
            {categories.map((cat) => {
              const items = filteredLibrary.filter((i) => i.category === cat.id);
              if (items.length === 0) return null;
              return (
                <div key={cat.id} className="space-y-1.5">
                  <div className="text-[11px] font-semibold text-slate-400 px-1">
                    {cat.title}
                  </div>
                  <div className="space-y-1">
                    {items.map((item) => (
                      <div
                        key={item.type}
                        draggable
                        onDragStart={(e) =>
                          e.dataTransfer.setData('application/opensignal-node', item.type)
                        }
                        className="group flex items-center justify-between gap-2 px-2.5 py-2 rounded border border-slate-800/80 bg-[#111822] hover:border-cyan-700/70 cursor-grab active:cursor-grabbing"
                      >
                        <div className="min-w-0">
                          <div className="text-xs font-medium text-slate-200 truncate">
                            {item.label}
                          </div>
                          <div className="text-[10px] text-slate-500 truncate">
                            {item.connectorId || item.agentRole || item.category}
                          </div>
                        </div>
                        <button
                          type="button"
                          aria-label={`Tambah ${item.label}`}
                          onClick={() => addNodeFromLibrary(item.type)}
                          className="p-1 rounded bg-[#182230] text-cyan-400 hover:bg-cyan-600 hover:text-white shrink-0"
                        >
                          <Plus className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    ))}
                  </div>
                </div>
              );
            })}
          </div>
        </aside>

        {/* CENTER PANEL: Interactive React Flow Canvas */}
        <div
          className="flex-1 relative min-w-0 bg-[#090D12]"
          data-testid="workflow-canvas-container"
        >
          <div className="absolute top-3 left-3 z-10 flex items-center gap-2">
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-slate-500 absolute left-2.5 top-2" />
              <input
                aria-label="Cari simpul di kanvas"
                value={canvasSearch}
                onChange={(e) => {
                  const val = e.target.value;
                  setCanvasSearch(val);
                  if (val.trim()) {
                    const match = nodes.find((n) =>
                      n.data.label.toLowerCase().includes(val.toLowerCase())
                    );
                    if (match) {
                      setSelectedNodeId(match.id);
                    }
                  }
                }}
                placeholder="Cari simpul aktif..."
                className="bg-[#111822]/95 border border-slate-800 rounded pl-8 pr-3 py-1 text-xs text-slate-200 w-48 focus:outline-none focus:border-cyan-500"
              />
            </div>
            <button
              type="button"
              onClick={() => fitView({ padding: 0.28 })}
              className="px-2.5 py-1 text-xs rounded border border-slate-800 bg-[#111822]/95 text-slate-300 hover:text-white"
            >
              Pas ke Layar
            </button>
          </div>

          <ReactFlow
            nodes={nodes}
            edges={edges}
            nodeTypes={nodeTypes}
            onNodesChange={onNodesChange}
            onEdgesChange={onEdgesChange}
            onConnect={onConnect}
            onDrop={onDrop}
            onDragOver={(e) => {
              e.preventDefault();
              e.dataTransfer.dropEffect = 'move';
            }}
            onNodeClick={(_e, node) => setSelectedNodeId(node.id)}
            snapToGrid
            snapGrid={[16, 16]}
            minZoom={0.2}
            maxZoom={1.8}
            fitView
            fitViewOptions={{ padding: 0.22 }}
          >
            <Background color="#1A2433" gap={20} size={1} />
            <Controls />
            <MiniMap
              nodeColor={(n) => {
                const d = n.data as WorkflowNodeData | undefined;
                if (d?.status === 'COMPLETED') return '#14B8A6';
                if (d?.status === 'RUNNING') return '#06B6D4';
                if (d?.status === 'FAILED') return '#F43F5E';
                return '#334155';
              }}
              maskColor="rgba(9, 13, 18, 0.75)"
            />
          </ReactFlow>
        </div>

        {/* RIGHT PANEL: Inspector */}
        <aside className="w-80 shrink-0 border-l border-slate-800 bg-[#0D131B] flex flex-col min-h-0">
          <div className="px-3.5 py-2.5 border-b border-slate-800 flex items-center justify-between">
            <span className="text-xs font-semibold text-slate-200">
              Inspektor Simpul
            </span>
            {selectedNode && (
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  aria-label="Duplikat Simpul"
                  onClick={() => duplicateNode(selectedNode)}
                  className="p-1 rounded text-slate-400 hover:text-slate-100 hover:bg-slate-800"
                >
                  <Copy className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  aria-label="Hapus Simpul"
                  onClick={() => deleteNode(selectedNode.id)}
                  className="p-1 rounded text-slate-400 hover:text-rose-400 hover:bg-slate-800"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </div>
            )}
          </div>

          {!selectedNode ? (
            <div className="p-4 text-xs text-slate-500">
              Pilih simpul pada kanvas untuk mengonfigurasi parameter konektor, melihat riwayat eksekusi, dan menelusuri asal bukti.
            </div>
          ) : (
            <div className="flex-1 overflow-y-auto p-3.5 space-y-4">
              <div className="space-y-1">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-sm font-semibold text-slate-100">
                    {selectedNode.data.label}
                  </span>
                  <ExecutionStateIndicator state={selectedNode.data.status} />
                </div>
                <div className="text-[11px] font-mono text-slate-400">
                  {selectedNode.id} · {selectedNode.data.nodeType}
                </div>
              </div>

              {/* Config Parameters */}
              <div className="space-y-2.5 pt-2 border-t border-slate-800/80">
                <div className="text-xs font-semibold text-slate-300">
                  Konfigurasi Parameter
                </div>
                {Object.keys(selectedNode.data.config || {}).length === 0 ? (
                  <div className="text-xs text-slate-500">
                    Simpul ini tidak memerlukan parameter tambahan.
                  </div>
                ) : (
                  Object.entries(selectedNode.data.config).map(([key, val]) => (
                    <div key={key} className="space-y-1">
                      <label className="block text-[11px] font-mono text-slate-400">
                        {key}
                      </label>
                      {typeof val === 'boolean' ? (
                        <button
                          type="button"
                          onClick={() => updateSelectedNodeConfig(key, !val)}
                          className={`px-2.5 py-1 text-xs rounded border ${
                            val
                              ? 'border-cyan-700 bg-cyan-950/40 text-cyan-200'
                              : 'border-slate-700 bg-[#141D28] text-slate-400'
                          }`}
                        >
                          {val ? 'Aktif (true)' : 'Nonaktif (false)'}
                        </button>
                      ) : (
                        <input
                          type={typeof val === 'number' ? 'number' : 'text'}
                          value={String(val)}
                          onChange={(e) =>
                            updateSelectedNodeConfig(
                              key,
                              typeof val === 'number' ? Number(e.target.value) : e.target.value
                            )
                          }
                          className="w-full bg-[#141D28] border border-slate-800 rounded px-2.5 py-1.5 text-xs text-slate-100 font-mono focus:outline-none focus:border-cyan-500"
                        />
                      )}
                    </div>
                  ))
                )}
              </div>

              {/* Provenance & Output */}
              <div className="space-y-2 pt-2 border-t border-slate-800/80">
                <div className="text-xs font-semibold text-slate-300">
                  Pratinjau Keluaran & Provenans
                </div>
                <div className="text-xs bg-[#0A0F15] border border-slate-800 rounded p-2.5 space-y-1.5">
                  <div className="flex justify-between text-[11px] text-slate-400">
                    <span>Sumber</span>
                    <span className="font-mono text-slate-200">
                      {selectedNode.data.provenanceSource || '-'}
                    </span>
                  </div>
                  <div className="flex justify-between text-[11px] text-slate-400">
                    <span>Durasi</span>
                    <span className="font-mono tabular-nums text-slate-200">
                      {selectedNode.data.executionMs !== undefined
                        ? `${selectedNode.data.executionMs} ms`
                        : '-'}
                    </span>
                  </div>
                  <div className="flex justify-between text-[11px] text-slate-400">
                    <span>Bukti Terkait</span>
                    <span className="font-mono tabular-nums text-cyan-300">
                      {selectedNode.data.evidenceCount ?? 0}
                    </span>
                  </div>
                </div>

                {selectedNode.data.lastOutputPreview && (
                  <div className="text-xs text-slate-300 bg-[#111822] border border-slate-800 rounded p-2.5 leading-relaxed">
                    {selectedNode.data.lastOutputPreview}
                  </div>
                )}

                {selectedNode.data.lastError && (
                  <div className="text-xs text-rose-300 bg-rose-950/40 border border-rose-900/60 rounded p-2.5">
                    {selectedNode.data.lastError}
                  </div>
                )}
              </div>

              <div className="pt-2 border-t border-slate-800/80">
                <button
                  type="button"
                  disabled={isRunning}
                  onClick={() => handleRun(selectedNode.id)}
                  className="w-full py-2 px-3 rounded bg-cyan-600 hover:bg-cyan-500 text-xs font-semibold text-white disabled:opacity-40"
                >
                  Jalankan Simpul Ini
                </button>
              </div>
            </div>
          )}
        </aside>
      </div>

      {/* BOTTOM PANEL: Collapsible Execution Console */}
      <div className="border-t border-slate-800 bg-[#0C1118] shrink-0">
        <div className="h-9 px-3 flex items-center justify-between border-b border-slate-800/80">
          <div className="flex items-center gap-1 overflow-x-auto">
            <Terminal className="w-3.5 h-3.5 text-cyan-400 mr-1.5 shrink-0" />
            {(
              [
                ['logs', `Log Eksekusi (${liveLogs.length})`],
                ['agents', `Aktivitas Agen (${bundle.agentRuns.length})`],
                ['connectors', `Status Konektor (${bundle.connectorRuns.length})`],
                ['api_usage', `Penggunaan API (${totalTokensUsed} tok)`],
                ['errors', `Galat & Peringatan (${errorItems.length})`],
                ['evidence', `Koleksi Bukti (${bundle.evidence.length})`],
              ] as Array<[ConsoleTab, string]>
            ).map(([tabKey, label]) => (
              <button
                key={tabKey}
                type="button"
                onClick={() => {
                  setConsoleTab(tabKey);
                  setConsoleOpen(true);
                }}
                className={`px-2.5 py-1 text-xs rounded whitespace-nowrap shrink-0 transition-colors ${
                  consoleTab === tabKey && consoleOpen
                    ? 'bg-[#172130] text-cyan-300 font-medium'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          <button
            type="button"
            aria-label={consoleOpen ? 'Tutup Konsol' : 'Buka Konsol'}
            onClick={() => setConsoleOpen((o) => !o)}
            className="p-1 text-slate-400 hover:text-slate-100"
          >
            {consoleOpen ? (
              <ChevronDown className="w-4 h-4" />
            ) : (
              <ChevronUp className="w-4 h-4" />
            )}
          </button>
        </div>

        {consoleOpen && (
          <div className="h-44 overflow-y-auto px-3 py-2 font-mono text-xs space-y-1">
            {consoleTab === 'logs' &&
              (liveLogs.length === 0 ? (
                <div className="text-slate-500">Belum ada log eksekusi.</div>
              ) : (
                liveLogs.map((l) => (
                  <div
                    key={l.id}
                    className="flex items-start gap-3 py-0.5 border-b border-slate-900/60"
                  >
                    <span className="text-slate-500 tabular-nums shrink-0">
                      {l.timestamp.slice(11, 19)}
                    </span>
                    <span
                      className={`w-16 shrink-0 font-semibold ${
                        l.level === 'ERROR'
                          ? 'text-rose-400'
                          : l.level === 'WARN'
                            ? 'text-amber-400'
                            : l.level === 'SUCCESS'
                              ? 'text-teal-400'
                              : 'text-cyan-400'
                      }`}
                    >
                      {l.level}
                    </span>
                    <span className="text-slate-300 w-36 truncate shrink-0">
                      {l.source}
                    </span>
                    <span className="text-slate-200 break-words">{l.message}</span>
                  </div>
                ))
              ))}

            {consoleTab === 'agents' &&
              bundle.agentRuns.map((ar) => (
                <div
                  key={ar.id}
                  className="flex items-center justify-between gap-4 py-1 border-b border-slate-900/60"
                >
                  <div className="flex items-center gap-3 min-w-0">
                    <span className="text-cyan-300 uppercase w-16">{ar.agent_role}</span>
                    <span className="text-slate-400 w-44 truncate">{ar.model}</span>
                    <span className="text-slate-200 truncate">{ar.output_reference}</span>
                  </div>
                  <ExecutionStateIndicator state={ar.execution_status} compact />
                </div>
              ))}

            {consoleTab === 'connectors' &&
              bundle.connectorRuns.map((cr) => (
                <div
                  key={cr.id}
                  className="flex items-center justify-between gap-4 py-1 border-b border-slate-900/60"
                >
                  <div className="flex items-center gap-3 min-w-0">
                    <span className="text-teal-300 w-32 truncate">{cr.connector_id}</span>
                    <span className="text-slate-400 tabular-nums">
                      {cr.collection_count} dok · {cr.execution_time_ms}ms
                    </span>
                    <span className="text-slate-500 truncate">{cr.request_signature}</span>
                  </div>
                  <ExecutionStateIndicator state={cr.execution_status} compact />
                </div>
              ))}

            {consoleTab === 'api_usage' && (
              <div className="space-y-1.5 text-slate-300">
                <div>
                  Total Token Groq Terpakai:{' '}
                  <span className="text-cyan-300 font-semibold tabular-nums">
                    {totalTokensUsed}
                  </span>
                </div>
                {bundle.agentRuns.map((ar) => (
                  <div key={ar.id} className="flex gap-4 text-[11px] text-slate-400">
                    <span className="w-20 text-slate-200">{ar.agent_role}</span>
                    <span className="w-44">{ar.model}</span>
                    <span className="tabular-nums">
                      prompt {ar.token_usage.prompt_tokens} · completion{' '}
                      {ar.token_usage.completion_tokens} · total {ar.token_usage.total_tokens}
                    </span>
                  </div>
                ))}
              </div>
            )}

            {consoleTab === 'errors' &&
              (errorItems.length === 0 ? (
                <div className="text-teal-400">Tidak ada galat atau peringatan pada sesi ini.</div>
              ) : (
                errorItems.map((l) => (
                  <div key={l.id} className="text-rose-300 py-0.5">
                    [{l.timestamp.slice(11, 19)}] {l.source}: {l.message}
                  </div>
                ))
              ))}

            {consoleTab === 'evidence' &&
              bundle.evidence.map((ev) => (
                <div
                  key={ev.id}
                  className="flex items-center gap-3 py-1 border-b border-slate-900/60"
                >
                  <span className="text-cyan-400 shrink-0">{ev.id}</span>
                  <span className="text-slate-400 w-40 truncate shrink-0">
                    {ev.provenance.source_name}
                  </span>
                  <span className="text-slate-200 truncate">{ev.excerpt}</span>
                </div>
              ))}
          </div>
        )}
      </div>
    </div>
  );
}

export function WorkflowWorkspace(props: WorkflowWorkspaceProps) {
  return (
    <ReactFlowProvider>
      <WorkflowCanvasInner {...props} />
    </ReactFlowProvider>
  );
}
