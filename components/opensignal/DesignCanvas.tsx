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
  AlertTriangle,
  BookTemplate,
  CheckCircle2,
  Copy,
  Download,
  GitCommitHorizontal,
  LayoutGrid,
  Plus,
  Redo2,
  Save,
  Search,
  Settings,
  Trash2,
  Undo2,
  Upload,
  X,
} from 'lucide-react';
import { useAuth } from './AuthContext';
import { OsintCustomNode } from './OsintCustomNode';
import { NODE_LIBRARY, NODE_LIBRARY_MAP } from '@/lib/opensignal/node-library';
import { computeAutoLayout, isConnectionValid } from '@/lib/opensignal/workflow-rules';
import { validateWorkflowBlueprint } from '@/lib/opensignal/workflow-validation';
import type { InvestigationBundle } from '@/lib/db/types';
import type {
  NodeCategory,
  WorkflowEdge,
  WorkflowNode,
  WorkflowNodeData,
  WorkflowTemplateRecord,
} from '@/lib/opensignal/types';

interface DesignCanvasProps {
  bundle: InvestigationBundle;
  onRefreshBundle: () => Promise<void>;
  onNavigateSettings: () => void;
  onOpenLiveRun?: () => void;
}

const nodeTypes = { osintNode: OsintCustomNode };

function DesignCanvasInner({
  bundle,
  onRefreshBundle,
  onNavigateSettings,
  onOpenLiveRun,
}: DesignCanvasProps) {
  const { authFetch } = useAuth();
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
  const [versionLabel, setVersionLabel] = useState('');
  const [publishing, setPublishing] = useState(false);
  const [saving, setSaving] = useState(false);

  const [templatesModalOpen, setTemplatesModalOpen] = useState(false);
  const [templates, setTemplates] = useState<WorkflowTemplateRecord[]>([]);
  const [newTemplateName, setNewTemplateName] = useState('');
  const [newTemplateDesc, setNewTemplateDesc] = useState('');
  const [newTemplateCategory, setNewTemplateCategory] = useState('Kustom');

  const [statusNotice, setStatusNotice] = useState<{
    kind: 'info' | 'error' | 'success';
    text: string;
  } | null>(null);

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

  const schemaCheck = useMemo(
    () =>
      validateWorkflowBlueprint({
        nodes: nodes as unknown as WorkflowNode[],
        edges: edges as unknown as WorkflowEdge[],
      }),
    [nodes, edges]
  );

  const selectedNode = useMemo(
    () => nodes.find((n) => n.id === selectedNodeId) ?? null,
    [nodes, selectedNodeId]
  );

  const versions = useMemo(() => bundle.versions ?? [], [bundle.versions]);

  const activeVersion = useMemo(
    () =>
      versions.find((v) => v.id === bundle.investigation.active_version_id) ??
      versions[0] ??
      null,
    [versions, bundle.investigation.active_version_id]
  );

  const handleSaveDraft = useCallback(
    async (silent = false) => {
      if (!schemaCheck.valid) {
        setStatusNotice({
          kind: 'error',
          text: `Validasi skema gagal: ${schemaCheck.errors[0] || 'periksa koneksi/simpul.'}`,
        });
        return false;
      }
      setSaving(true);
      try {
        const res = await authFetch(`/api/investigations/${bundle.investigation.id}`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            title,
            workflow_nodes: nodes,
            workflow_edges: edges,
          }),
        });
        if (!res.ok) {
          const err = await res.json().catch(() => ({}));
          throw new Error(err.error || 'Gagal menyimpan draf.');
        }
        if (!silent) {
          setStatusNotice({ kind: 'success', text: 'Draf alur kerja disimpan.' });
        }
        await onRefreshBundle();
        return true;
      } catch (err) {
        setStatusNotice({
          kind: 'error',
          text: err instanceof Error ? err.message : 'Gagal menyimpan draf.',
        });
        return false;
      } finally {
        setSaving(false);
      }
    },
    [authFetch, bundle.investigation.id, edges, nodes, onRefreshBundle, schemaCheck, title]
  );

  const handlePublishVersion = async () => {
    if (!schemaCheck.valid) {
      setStatusNotice({
        kind: 'error',
        text: `Tidak dapat menerbitkan versi: ${schemaCheck.errors[0]}`,
      });
      return;
    }
    setPublishing(true);
    try {
      const res = await authFetch(`/api/investigations/${bundle.investigation.id}/versions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          label: versionLabel.trim() || undefined,
          nodes,
          edges,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data.error || 'Gagal menerbitkan versi blueprint.');
      }
      setVersionLabel('');
      setStatusNotice({
        kind: 'success',
        text: `Versi immutable ${data.version?.label || 'baru'} diterbitkan & diaktifkan.`,
      });
      await onRefreshBundle();
    } catch (err) {
      setStatusNotice({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Gagal menerbitkan versi.',
      });
    } finally {
      setPublishing(false);
    }
  };

  const loadTemplates = async () => {
    setTemplatesModalOpen(true);
    const res = await authFetch('/api/templates');
    if (res.ok) {
      const data = await res.json();
      if (Array.isArray(data.templates)) setTemplates(data.templates);
    }
  };

  const handleApplyTemplate = (tpl: WorkflowTemplateRecord) => {
    pushHistory();
    setNodes(structuredClone(tpl.nodes) as Node<WorkflowNodeData>[]);
    setEdges(structuredClone(tpl.edges) as Edge[]);
    setTemplatesModalOpen(false);
    setStatusNotice({
      kind: 'info',
      text: `Templat "${tpl.name}" diterapkan ke kanvas draf. Simpan atau terbitkan versi baru.`,
    });
    setTimeout(() => fitView({ padding: 0.25 }), 50);
  };

  const handleSaveAsTemplate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!schemaCheck.valid) {
      setStatusNotice({ kind: 'error', text: 'Blueprint harus valid sebelum disimpan sebagai templat.' });
      return;
    }
    const res = await authFetch('/api/templates', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: newTemplateName.trim(),
        description: newTemplateDesc.trim() || 'Templat alur kerja OSINT OpenSignal.',
        category: newTemplateCategory.trim() || 'Kustom',
        nodes,
        edges,
      }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      setStatusNotice({ kind: 'error', text: data.error || 'Gagal menyimpan templat.' });
      return;
    }
    setNewTemplateName('');
    setNewTemplateDesc('');
    setTemplates((prev) => [data.template, ...prev]);
    setStatusNotice({ kind: 'success', text: `Templat "${data.template.name}" disimpan.` });
  };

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
      const outPort =
        sourceMeta?.outputPorts.find((p) => p.id === connection.sourceHandle) ??
        sourceMeta?.outputPorts[0];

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

  const handleExportWorkflowJson = () => {
    const blob = new Blob(
      [JSON.stringify({ title, nodes, edges }, null, 2)],
      { type: 'application/json' }
    );
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `opensignal-blueprint-${bundle.investigation.id}.json`;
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
        const check = validateWorkflowBlueprint({ nodes: parsed.nodes, edges: parsed.edges });
        if (!check.valid) {
          setStatusNotice({
            kind: 'error',
            text: `Impor ditolak oleh validator skema: ${check.errors[0]}`,
          });
          return;
        }
        pushHistory();
        setNodes(check.nodes as Node<WorkflowNodeData>[]);
        setEdges(check.edges as Edge[]);
        setStatusNotice({ kind: 'success', text: 'Blueprint JSON tervalidasi dan diimpor.' });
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

  return (
    <div className="flex flex-col h-full bg-[#090D12]">
      {/* Design Toolbar */}
      <div className="h-12 px-3 border-b border-slate-800 bg-[#0E141C] flex items-center justify-between gap-3 shrink-0 overflow-x-auto">
        <div className="flex items-center gap-2 min-w-0">
          <input
            aria-label="Judul Investigasi"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            className="bg-[#141D28] border border-slate-800 rounded px-2.5 py-1 text-xs font-semibold text-slate-100 w-48 md:w-64 focus:outline-none focus:border-cyan-500"
          />

          <span
            className={`inline-flex items-center gap-1 text-[11px] font-mono px-2 py-0.5 rounded border whitespace-nowrap ${
              schemaCheck.valid
                ? 'text-teal-300 border-teal-800/70 bg-teal-950/30'
                : 'text-rose-300 border-rose-800/70 bg-rose-950/30'
            }`}
          >
            {schemaCheck.valid ? (
              <CheckCircle2 className="w-3 h-3" />
            ) : (
              <AlertTriangle className="w-3 h-3" />
            )}
            <span>{schemaCheck.valid ? 'Skema DAG Valid' : `${schemaCheck.errors.length} Galat Skema`}</span>
          </span>

          {activeVersion && (
            <span className="text-[11px] font-mono text-cyan-300 border border-cyan-800/70 bg-cyan-950/30 px-2 py-0.5 rounded whitespace-nowrap">
              Aktif: v{activeVersion.version_number}
            </span>
          )}
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            onClick={loadTemplates}
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium rounded border border-slate-700 bg-[#141D28] text-slate-200 hover:bg-slate-800 whitespace-nowrap"
          >
            <BookTemplate className="w-3.5 h-3.5 text-cyan-400" />
            <span>Pustaka Templat</span>
          </button>

          <button
            type="button"
            disabled={saving}
            onClick={() => handleSaveDraft(false)}
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium rounded border border-slate-700 bg-[#141D28] text-slate-200 hover:bg-slate-800 disabled:opacity-50 whitespace-nowrap"
          >
            <Save className="w-3.5 h-3.5" />
            <span>{saving ? 'Menyimpan...' : 'Simpan Draf'}</span>
          </button>

          <input
            aria-label="Label versi baru"
            value={versionLabel}
            onChange={(e) => setVersionLabel(e.target.value)}
            placeholder="Label versi (opsional)"
            className="hidden xl:block w-36 bg-[#141D28] border border-slate-800 rounded px-2 py-1 text-xs text-slate-200 placeholder:text-slate-500"
          />

          <button
            type="button"
            disabled={publishing || !schemaCheck.valid}
            onClick={handlePublishVersion}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded bg-cyan-600 text-white hover:bg-cyan-500 disabled:opacity-40 whitespace-nowrap"
          >
            <GitCommitHorizontal className="w-3.5 h-3.5" />
            <span>{publishing ? 'Menerbitkan...' : 'Terbitkan Versi'}</span>
          </button>

          {onOpenLiveRun && (
            <button
              type="button"
              onClick={onOpenLiveRun}
              className="px-2.5 py-1.5 text-xs font-medium rounded border border-teal-700/70 bg-teal-950/30 text-teal-300 hover:bg-teal-900/40 whitespace-nowrap"
            >
              Ke Kanvas Langsung →
            </button>
          )}

          <div className="h-5 w-px bg-slate-800 mx-0.5" />

          <button
            type="button"
            aria-label="Undo"
            onClick={handleUndo}
            className="p-1.5 rounded border border-slate-800 text-slate-300 hover:bg-slate-800"
          >
            <Undo2 className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            aria-label="Redo"
            onClick={handleRedo}
            className="p-1.5 rounded border border-slate-800 text-slate-300 hover:bg-slate-800"
          >
            <Redo2 className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            aria-label="Tata Letak Otomatis"
            onClick={handleAutoLayout}
            className="p-1.5 rounded border border-slate-800 text-slate-300 hover:bg-slate-800"
          >
            <LayoutGrid className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            aria-label="Ekspor JSON"
            onClick={handleExportWorkflowJson}
            className="p-1.5 rounded border border-slate-800 text-slate-300 hover:bg-slate-800"
          >
            <Download className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            aria-label="Impor JSON"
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
            <div className="text-xs font-semibold text-slate-200">Pustaka Simpul & Sumber</div>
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
                  <div className="text-[11px] font-semibold text-slate-400 px-1">{cat.title}</div>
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

        {/* CENTER PANEL: Draft Blueprint Canvas */}
        <div className="flex-1 relative min-w-0 bg-[#090D12]" data-testid="design-canvas-container">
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
                    if (match) setSelectedNodeId(match.id);
                  }
                }}
                placeholder="Cari simpul draf..."
                className="bg-[#111822]/95 border border-slate-800 rounded pl-8 pr-3 py-1 text-xs text-slate-200 w-44 focus:outline-none focus:border-cyan-500"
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
              nodeColor={() => '#334155'}
              maskColor="rgba(9, 13, 18, 0.75)"
            />
          </ReactFlow>
        </div>

        {/* RIGHT PANEL: Draft Node Inspector + Immutable Versions */}
        <aside className="w-80 shrink-0 border-l border-slate-800 bg-[#0D131B] flex flex-col min-h-0">
          <div className="px-3.5 py-2.5 border-b border-slate-800 flex items-center justify-between">
            <span className="text-xs font-semibold text-slate-200">Inspektor Blueprint</span>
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

          <div className="flex-1 overflow-y-auto p-3.5 space-y-5">
            {!selectedNode ? (
              <div className="text-xs text-slate-500">
                Pilih simpul pada kanvas untuk mengonfigurasi parameter sebelum menerbitkan versi blueprint.
              </div>
            ) : (
              <div className="space-y-3">
                <div>
                  <div className="text-sm font-semibold text-slate-100">{selectedNode.data.label}</div>
                  <div className="text-[11px] font-mono text-slate-400">
                    {selectedNode.id} · {selectedNode.data.nodeType}
                  </div>
                </div>

                <div className="space-y-2.5 pt-2 border-t border-slate-800/80">
                  <div className="text-xs font-semibold text-slate-300">Konfigurasi Parameter</div>
                  {Object.keys(selectedNode.data.config || {}).length === 0 ? (
                    <div className="text-xs text-slate-500">
                      Simpul ini tidak memerlukan parameter tambahan.
                    </div>
                  ) : (
                    Object.entries(selectedNode.data.config).map(([key, val]) => (
                      <div key={key} className="space-y-1">
                        <label className="block text-[11px] font-mono text-slate-400">{key}</label>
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
              </div>
            )}

            {/* Immutable Workflow Versions History */}
            <div className="space-y-2 pt-3 border-t border-slate-800/80">
              <div className="text-xs font-semibold text-slate-300">
                Riwayat Versi Blueprint (Immutable)
              </div>
              <div className="space-y-1.5">
                {versions.map((ver) => {
                  const isActive = ver.id === bundle.investigation.active_version_id;
                  return (
                    <div
                      key={ver.id}
                      className={`p-2 rounded border text-xs flex items-center justify-between gap-2 ${
                        isActive
                          ? 'border-cyan-800/70 bg-cyan-950/25 text-cyan-100'
                          : 'border-slate-800 bg-[#111822] text-slate-300'
                      }`}
                    >
                      <div className="min-w-0">
                        <div className="font-mono font-semibold truncate">{ver.label}</div>
                        <div className="text-[10px] text-slate-500 font-mono">
                          {ver.nodes.length} simpul · {ver.created_at.slice(0, 16)}
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => {
                          pushHistory();
                          setNodes(structuredClone(ver.nodes) as Node<WorkflowNodeData>[]);
                          setEdges(structuredClone(ver.edges) as Edge[]);
                          setStatusNotice({
                            kind: 'info',
                            text: `Memuat salinan draf dari versi ${ver.label}.`,
                          });
                        }}
                        className="px-2 py-1 text-[11px] rounded border border-slate-700 hover:bg-slate-800 shrink-0"
                      >
                        Salin ke Draf
                      </button>
                    </div>
                  );
                })}
              </div>
            </div>
          </div>
        </aside>
      </div>

      {/* Template Library Modal */}
      {templatesModalOpen && (
        <div className="fixed inset-0 z-50 bg-black/70 flex items-center justify-center p-4">
          <div className="w-full max-w-2xl bg-[#0E141C] border border-slate-800 rounded-xl overflow-hidden shadow-2xl">
            <div className="px-5 py-3.5 border-b border-slate-800 flex items-center justify-between">
              <h2 className="text-sm font-semibold text-slate-100">
                Pustaka Templat Alur Kerja OSINT
              </h2>
              <button
                type="button"
                onClick={() => setTemplatesModalOpen(false)}
                className="p-1 rounded text-slate-400 hover:text-white"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-5 space-y-5 max-h-[75vh] overflow-y-auto">
              <div className="space-y-2.5">
                {templates.map((tpl) => (
                  <div
                    key={tpl.id}
                    className="p-3.5 rounded-lg border border-slate-800 bg-[#111822] flex items-center justify-between gap-4"
                  >
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <span className="text-xs font-semibold text-slate-100">{tpl.name}</span>
                        <span className="text-[10px] font-mono px-1.5 py-0.5 rounded border border-slate-700 text-slate-400">
                          {tpl.category}
                        </span>
                      </div>
                      <p className="text-xs text-slate-400 mt-1">{tpl.description}</p>
                    </div>
                    <button
                      type="button"
                      onClick={() => handleApplyTemplate(tpl)}
                      className="px-3 py-1.5 rounded bg-cyan-600 hover:bg-cyan-500 text-xs font-semibold text-white shrink-0"
                    >
                      Terapkan
                    </button>
                  </div>
                ))}
              </div>

              <form
                onSubmit={handleSaveAsTemplate}
                className="pt-4 border-t border-slate-800 space-y-3"
              >
                <div className="text-xs font-semibold text-slate-200">
                  Simpan Kanvas Saat Ini sebagai Templat Baru
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  <input
                    required
                    value={newTemplateName}
                    onChange={(e) => setNewTemplateName(e.target.value)}
                    placeholder="Nama templat..."
                    className="bg-[#141D28] border border-slate-800 rounded px-2.5 py-1.5 text-xs text-slate-100"
                  />
                  <input
                    value={newTemplateCategory}
                    onChange={(e) => setNewTemplateCategory(e.target.value)}
                    placeholder="Kategori..."
                    className="bg-[#141D28] border border-slate-800 rounded px-2.5 py-1.5 text-xs text-slate-100"
                  />
                </div>
                <div className="flex gap-2">
                  <input
                    value={newTemplateDesc}
                    onChange={(e) => setNewTemplateDesc(e.target.value)}
                    placeholder="Deskripsi singkat..."
                    className="flex-1 bg-[#141D28] border border-slate-800 rounded px-2.5 py-1.5 text-xs text-slate-100"
                  />
                  <button
                    type="submit"
                    className="px-3 py-1.5 rounded border border-teal-700 bg-teal-950/40 text-xs font-semibold text-teal-200 hover:bg-teal-900/50"
                  >
                    Simpan Templat
                  </button>
                </div>
              </form>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

export function DesignCanvas(props: DesignCanvasProps) {
  return (
    <ReactFlowProvider>
      <DesignCanvasInner {...props} />
    </ReactFlowProvider>
  );
}
