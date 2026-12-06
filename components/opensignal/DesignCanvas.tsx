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
  type ReactFlowInstance,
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
  MoreHorizontal,
  Play,
  Plus,
  Redo2,
  Save,
  Search,
  Settings,
  SlidersHorizontal,
  Sparkles,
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
import {
  AGENT_IDENTITIES,
  formatConfigKey,
  formatTimestamp,
} from '@/lib/opensignal/labels';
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
  onOpenLiveRun?: (runId?: string) => void;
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
  const [manualEditorOpen, setManualEditorOpen] = useState(false);
  const [editingStrategyOpen, setEditingStrategyOpen] = useState(false);
  const [editObjective, setEditObjective] = useState(bundle.investigation.objective);
  const [editConstraintsText, setEditConstraintsText] = useState(
    (bundle.investigation.scope ?? []).join('; ')
  );
  const [replanning, setReplanning] = useState(false);
  const [startingRun, setStartingRun] = useState(false);

  const [libraryQuery, setLibraryQuery] = useState('');
  const [canvasSearch, setCanvasSearch] = useState('');
  const [versionLabel, setVersionLabel] = useState('');
  const [publishing, setPublishing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [moreMenuOpen, setMoreMenuOpen] = useState(false);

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
  const canvasWrapRef = useRef<HTMLDivElement | null>(null);
  const rfInstanceRef = useRef<ReactFlowInstance<Node<WorkflowNodeData>, Edge> | null>(null);
  const initialFitDoneRef = useRef(false);

  // Run fitView reliably once the center pane has its final settled width/height
  useEffect(() => {
    const el = canvasWrapRef.current;
    if (!el) return;
    const observer = new ResizeObserver((entries) => {
      const rect = entries[0]?.contentRect;
      if (!rect || rect.width < 200 || rect.height < 200) return;
      if (!initialFitDoneRef.current && rfInstanceRef.current) {
        initialFitDoneRef.current = true;
        requestAnimationFrame(() => {
          rfInstanceRef.current?.fitView({ padding: 0.16, maxZoom: 1.02 });
        });
      }
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const syncedVersionKeyRef = useRef(
    `${bundle.investigation.id}:${bundle.investigation.active_version_id || ''}:${bundle.versions?.length ?? 0}`
  );
  useEffect(() => {
    const nextKey = `${bundle.investigation.id}:${bundle.investigation.active_version_id || ''}:${bundle.versions?.length ?? 0}`;
    if (nextKey === syncedVersionKeyRef.current) return;
    syncedVersionKeyRef.current = nextKey;
    setTitle(bundle.investigation.title);
    setEditObjective(bundle.investigation.objective);
    setEditConstraintsText((bundle.investigation.scope ?? []).join('; '));
    setNodes(bundle.investigation.workflow_nodes as Node<WorkflowNodeData>[]);
    setEdges(bundle.investigation.workflow_edges as Edge[]);
    requestAnimationFrame(() => {
      rfInstanceRef.current?.fitView({ padding: 0.16, maxZoom: 1.02 });
    });
  }, [
    bundle.investigation.id,
    bundle.investigation.active_version_id,
    bundle.investigation.title,
    bundle.investigation.objective,
    bundle.investigation.scope,
    bundle.investigation.workflow_nodes,
    bundle.investigation.workflow_edges,
    bundle.versions?.length,
    setEdges,
    setNodes,
  ]);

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

  const aiStrategyMeta = useMemo(() => {
    const reconNode = nodes.find((n) => n.data.nodeType === 'intel_recon');
    const latestPlanRun = [...(bundle.agentRuns ?? [])]
      .reverse()
      .find((r) => r.agent_role === 'recon' && r.output_json?.strategy_summary);
    const summaryFromNode =
      typeof reconNode?.data.config?.strategySummary === 'string'
        ? reconNode.data.config.strategySummary
        : '';
    const summaryFromRun =
      typeof latestPlanRun?.output_json?.strategy_summary === 'string'
        ? latestPlanRun.output_json.strategy_summary
        : '';
    const intentFromNode =
      typeof reconNode?.data.config?.understoodIntent === 'string'
        ? reconNode.data.config.understoodIntent
        : '';
    const plannedBy =
      typeof reconNode?.data.config?.plannedBy === 'string'
        ? reconNode.data.config.plannedBy
        : typeof latestPlanRun?.output_json?.planned_by === 'string'
          ? latestPlanRun.output_json.planned_by
          : null;
    return {
      summary: summaryFromNode || summaryFromRun || null,
      intent: intentFromNode || null,
      plannedBy,
    };
  }, [bundle.agentRuns, nodes]);

  const handleSaveDraft = useCallback(
    async (silent = false) => {
      if (!schemaCheck.valid) {
        setStatusNotice({
          kind: 'error',
          text: `Validasi skema gagal: ${schemaCheck.errors[0] || 'periksa koneksi atau simpul.'}`,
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
        text: `Versi ${data.version?.label || 'baru'} diterbitkan dan diaktifkan.`,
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

  const handleAiReplan = async (autoStart = false) => {
    const trimmedObjective = editObjective.trim() || bundle.investigation.objective;
    if (trimmedObjective.length < 3) {
      setStatusNotice({ kind: 'error', text: 'Objektif investigasi minimal 3 karakter.' });
      return;
    }
    const parsedConstraints = editConstraintsText
      .split(/[;\n]+/)
      .map((s) => s.trim())
      .filter(Boolean);

    setReplanning(true);
    setStatusNotice(null);
    try {
      const res = await authFetch(`/api/investigations/${bundle.investigation.id}/plan`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          objective: trimmedObjective,
          constraints: parsedConstraints,
          autoStart,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data.error || 'Gagal menyusun ulang workflow AI.');
      }
      if (data.version?.nodes && data.version?.edges) {
        pushHistory();
        setNodes(structuredClone(data.version.nodes) as Node<WorkflowNodeData>[]);
        setEdges(structuredClone(data.version.edges) as Edge[]);
        requestAnimationFrame(() => {
          rfInstanceRef.current?.fitView({ padding: 0.16, maxZoom: 1.02 });
        });
      }
      setEditingStrategyOpen(false);
      setStatusNotice({
        kind: 'success',
        text: `Strategi AI diperbarui ke ${data.version?.label || 'versi baru'}. Anda dapat meninjau atau langsung menjalankannya.`,
      });
      await onRefreshBundle();
      if (autoStart && data.runId && onOpenLiveRun) {
        onOpenLiveRun(data.runId);
      }
    } catch (err) {
      setStatusNotice({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Gagal menyusun ulang strategi AI.',
      });
    } finally {
      setReplanning(false);
    }
  };

  const handleSaveAndRunLive = async () => {
    if (!onOpenLiveRun) return;
    if (!schemaCheck.valid) {
      setStatusNotice({
        kind: 'error',
        text: `Validasi alur gagal: ${schemaCheck.errors[0]}`,
      });
      return;
    }
    setStartingRun(true);
    try {
      // Publish edited draft as active version if modified, then launch run
      const verRes = await authFetch(`/api/investigations/${bundle.investigation.id}/versions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          label: `v${versions.length + 1} (Disetujui Pengguna)`,
          nodes,
          edges,
        }),
      });
      const verData = await verRes.json().catch(() => ({}));
      const versionId = verRes.ok ? verData.version?.id : activeVersion?.id;

      const runRes = await authFetch(`/api/investigations/${bundle.investigation.id}/runs`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          versionId,
          autonomyMode: 'SEMI_AUTONOMOUS',
        }),
      });
      const runData = await runRes.json().catch(() => ({}));
      if (!runRes.ok) {
        throw new Error(runData.error || 'Gagal memulai eksekusi.');
      }
      await onRefreshBundle();
      onOpenLiveRun(runData.runId || runData.run?.id);
    } catch (err) {
      setStatusNotice({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Gagal menjalankan workflow.',
      });
    } finally {
      setStartingRun(false);
    }
  };

  const loadTemplates = async () => {
    setMoreMenuOpen(false);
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
      text: `Templat "${tpl.name}" diterapkan ke kanvas draf.`,
    });
    setTimeout(() => fitView({ padding: 0.16, maxZoom: 1.02 }), 60);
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
            labelBgStyle: { fill: '#0E141C', fillOpacity: 0.9 },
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
        x: 40 + (nodes.length % 3) * 276,
        y: 40 + Math.floor(nodes.length / 3) * 152,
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
        position: { x: nodeToDup.position.x + 36, y: nodeToDup.position.y + 36 },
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
    setMoreMenuOpen(false);
    setTimeout(() => fitView({ padding: 0.16, maxZoom: 1.02 }), 50);
  }, [nodes, edges, pushHistory, setNodes, fitView]);

  const handleExportWorkflowJson = () => {
    setMoreMenuOpen(false);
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
            text: `Impor ditolak: ${check.errors[0]}`,
          });
          return;
        }
        pushHistory();
        setNodes(check.nodes as Node<WorkflowNodeData>[]);
        setEdges(check.edges as Edge[]);
        setStatusNotice({ kind: 'success', text: 'Blueprint JSON berhasil diimpor.' });
        setTimeout(() => fitView({ padding: 0.16, maxZoom: 1.02 }), 50);
      } catch {
        setStatusNotice({ kind: 'error', text: 'Berkas JSON alur kerja tidak valid.' });
      }
    };
    reader.readAsText(file);
    e.target.value = '';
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
    { id: 'acquisition', title: 'Akuisisi Data' },
    { id: 'processing', title: 'Pemrosesan' },
    { id: 'intelligence', title: 'Intelijen Agen' },
    { id: 'storage', title: 'Penyimpanan & Graf' },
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
      {/* Compact Single-Row Design Toolbar */}
      <div className="h-12 px-3 border-b border-slate-800 bg-[#0E141C] flex items-center justify-between gap-3 shrink-0">
        <div className="flex items-center gap-2.5 min-w-0">
          <input
            aria-label="Judul Investigasi"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            className="bg-[#141D28] border border-slate-800 rounded-md px-2.5 py-1 text-xs font-semibold text-slate-100 w-44 sm:w-60 focus:outline-none focus:border-cyan-500"
          />

          <span
            className={`inline-flex items-center gap-1.5 text-xs whitespace-nowrap ${
              schemaCheck.valid ? 'text-emerald-400' : 'text-rose-400'
            }`}
          >
            {schemaCheck.valid ? (
              <CheckCircle2 className="w-3.5 h-3.5" />
            ) : (
              <AlertTriangle className="w-3.5 h-3.5" />
            )}
            <span>{schemaCheck.valid ? 'Alur valid' : `${schemaCheck.errors.length} galat`}</span>
          </span>

          {activeVersion && (
            <span className="hidden md:inline text-xs text-slate-400 tabular-nums whitespace-nowrap">
              Versi v{activeVersion.version_number}
            </span>
          )}
        </div>

        <div className="flex items-center gap-2 shrink-0 relative">
          <button
            type="button"
            disabled={replanning}
            onClick={() => handleAiReplan(false)}
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium rounded-md border border-cyan-800/80 bg-cyan-950/30 text-cyan-200 hover:bg-cyan-900/40 disabled:opacity-50 whitespace-nowrap"
          >
            <Sparkles className="w-3.5 h-3.5 text-cyan-400" />
            <span>{replanning ? 'Menyusun AI...' : 'Susun Ulang AI'}</span>
          </button>

          <button
            type="button"
            onClick={() => setManualEditorOpen((v) => !v)}
            className={`hidden md:inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium rounded-md border transition-colors whitespace-nowrap ${
              manualEditorOpen
                ? 'border-cyan-700 bg-cyan-950/40 text-cyan-200'
                : 'border-slate-700 bg-[#141D28] text-slate-300 hover:text-white'
            }`}
          >
            <SlidersHorizontal className="w-3.5 h-3.5" />
            <span>Editor Manual</span>
          </button>

          <button
            type="button"
            disabled={saving}
            onClick={() => handleSaveDraft(false)}
            className="hidden sm:inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium rounded-md border border-slate-700 bg-[#141D28] text-slate-200 hover:bg-slate-800 disabled:opacity-50 whitespace-nowrap"
          >
            <Save className="w-3.5 h-3.5" />
            <span>{saving ? 'Menyimpan...' : 'Simpan Draf'}</span>
          </button>

          <button
            type="button"
            disabled={publishing || !schemaCheck.valid}
            onClick={handlePublishVersion}
            className="hidden lg:inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium rounded-md border border-slate-700 bg-[#141D28] text-slate-200 hover:bg-slate-800 disabled:opacity-40 whitespace-nowrap"
          >
            <GitCommitHorizontal className="w-3.5 h-3.5" />
            <span>{publishing ? 'Menerbitkan...' : 'Terbitkan Versi'}</span>
          </button>

          {onOpenLiveRun && (
            <button
              type="button"
              disabled={startingRun || !schemaCheck.valid}
              onClick={handleSaveAndRunLive}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-md bg-cyan-600 text-white hover:bg-cyan-500 disabled:opacity-40 whitespace-nowrap"
            >
              <Play className="w-3.5 h-3.5" />
              <span>{startingRun ? 'Memulai...' : 'Jalankan'}</span>
            </button>
          )}

          {/* Overflow Menu */}
          <button
            type="button"
            aria-label="Menu alat kanvas lainnya"
            onClick={() => setMoreMenuOpen((v) => !v)}
            className="p-1.5 rounded-md border border-slate-800 bg-[#141D28] text-slate-300 hover:text-white"
          >
            <MoreHorizontal className="w-4 h-4" />
          </button>

          {moreMenuOpen && (
            <div className="absolute right-0 top-10 z-40 w-56 bg-[#111924] border border-slate-700/80 rounded-lg shadow-xl p-1.5 text-xs space-y-0.5">
              <button
                type="button"
                onClick={() => {
                  setMoreMenuOpen(false);
                  setManualEditorOpen((v) => !v);
                }}
                className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded text-slate-200 hover:bg-[#192434] text-left"
              >
                <SlidersHorizontal className="w-3.5 h-3.5 text-cyan-400" />
                <span>
                  {manualEditorOpen
                    ? 'Sembunyikan Pustaka Simpul'
                    : 'Editor Manual (Advanced)'}
                </span>
              </button>
              <button
                type="button"
                onClick={loadTemplates}
                className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded text-slate-200 hover:bg-[#192434] text-left"
              >
                <BookTemplate className="w-3.5 h-3.5 text-cyan-400" />
                <span>Pustaka Templat</span>
              </button>
              <button
                type="button"
                onClick={handleAutoLayout}
                className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded text-slate-200 hover:bg-[#192434] text-left"
              >
                <LayoutGrid className="w-3.5 h-3.5 text-slate-400" />
                <span>Rapikan Tata Letak</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setMoreMenuOpen(false);
                  handleUndo();
                }}
                className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded text-slate-200 hover:bg-[#192434] text-left"
              >
                <Undo2 className="w-3.5 h-3.5 text-slate-400" />
                <span>Urungkan (Undo)</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setMoreMenuOpen(false);
                  handleRedo();
                }}
                className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded text-slate-200 hover:bg-[#192434] text-left"
              >
                <Redo2 className="w-3.5 h-3.5 text-slate-400" />
                <span>Ulangi (Redo)</span>
              </button>
              <div className="my-1 border-t border-slate-800" />
              <button
                type="button"
                onClick={handleExportWorkflowJson}
                className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded text-slate-200 hover:bg-[#192434] text-left"
              >
                <Download className="w-3.5 h-3.5 text-slate-400" />
                <span>Ekspor JSON Alur</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setMoreMenuOpen(false);
                  fileInputRef.current?.click();
                }}
                className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded text-slate-200 hover:bg-[#192434] text-left"
              >
                <Upload className="w-3.5 h-3.5 text-slate-400" />
                <span>Impor JSON Alur</span>
              </button>
              <div className="my-1 border-t border-slate-800" />
              <button
                type="button"
                onClick={() => {
                  setMoreMenuOpen(false);
                  onNavigateSettings();
                }}
                className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded text-slate-200 hover:bg-[#192434] text-left"
              >
                <Settings className="w-3.5 h-3.5 text-slate-400" />
                <span>Pengaturan Agen Groq</span>
              </button>
            </div>
          )}

          <input
            ref={fileInputRef}
            type="file"
            accept="application/json"
            className="hidden"
            onChange={handleImportWorkflowJson}
          />
        </div>
      </div>

      {statusNotice && (
        <div
          className={`px-4 py-1.5 text-xs border-b flex items-center justify-between ${
            statusNotice.kind === 'error'
              ? 'bg-rose-950/50 border-rose-900/60 text-rose-200'
              : statusNotice.kind === 'success'
                ? 'bg-emerald-950/40 border-emerald-900/60 text-emerald-200'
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

      {/* AI Objective, Constraints & Strategy Summary Strip */}
      <div className="px-4 py-2 border-b border-slate-800/80 bg-[#0B1119] text-xs space-y-2 shrink-0">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 flex-1 space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-cyan-300">
                <Sparkles className="w-3 h-3" />
                <span>
                  {aiStrategyMeta.plannedBy === 'ai_groq'
                    ? 'Workflow Disusun AI'
                    : aiStrategyMeta.plannedBy === 'deterministic_fallback'
                      ? 'Workflow Strategi Otomatis'
                      : 'Ringkasan Investigasi'}
                </span>
              </span>
              <span className="text-slate-300 truncate max-w-3xl">
                {bundle.investigation.objective}
              </span>
            </div>
            {aiStrategyMeta.summary && (
              <p className="text-[11px] text-slate-400 leading-relaxed os-measure">
                {aiStrategyMeta.summary}
              </p>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-1.5 shrink-0">
            {(bundle.investigation.scope ?? []).slice(0, 4).map((tag) => (
              <span
                key={tag}
                className="px-2 py-0.5 rounded bg-[#141D28] border border-slate-800 text-[11px] text-slate-300"
              >
                {tag}
              </span>
            ))}
            <button
              type="button"
              onClick={() => setEditingStrategyOpen((v) => !v)}
              className="px-2 py-0.5 rounded border border-slate-700 text-[11px] text-slate-300 hover:text-white"
            >
              {editingStrategyOpen ? 'Tutup Editor Strategi' : 'Ubah Objektif & Batasan'}
            </button>
          </div>
        </div>

        {editingStrategyOpen && (
          <div className="pt-2 border-t border-slate-800/80 grid grid-cols-1 md:grid-cols-12 gap-2.5 items-end">
            <div className="md:col-span-6 space-y-1">
              <label className="block text-[11px] text-slate-400">Objektif Investigasi</label>
              <input
                value={editObjective}
                onChange={(e) => setEditObjective(e.target.value)}
                className="w-full bg-[#141D28] border border-slate-800 rounded-md px-2.5 py-1.5 text-xs text-slate-100 focus:outline-none focus:border-cyan-500"
              />
            </div>
            <div className="md:col-span-4 space-y-1">
              <label className="block text-[11px] text-slate-400">
                Batasan (pisahkan dengan titik koma ;)
              </label>
              <input
                value={editConstraintsText}
                onChange={(e) => setEditConstraintsText(e.target.value)}
                placeholder="Mis. Tanpa sumber berita; Hanya sumber pasif"
                className="w-full bg-[#141D28] border border-slate-800 rounded-md px-2.5 py-1.5 text-xs text-slate-100 focus:outline-none focus:border-cyan-500"
              />
            </div>
            <div className="md:col-span-2 flex gap-1.5">
              <button
                type="button"
                disabled={replanning}
                onClick={() => handleAiReplan(false)}
                className="w-full px-3 py-1.5 rounded-md bg-cyan-600 hover:bg-cyan-500 text-xs font-semibold text-white disabled:opacity-50"
              >
                {replanning ? 'Menyusun...' : 'Terapkan AI'}
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Main Split (Node Library collapsed unless Advanced Manual Editor is enabled) */}
      <div className="flex-1 min-h-0 flex flex-col lg:flex-row overflow-y-auto lg:overflow-hidden">
        {/* LEFT PANEL: Node & Source Library (Advanced Manual Mode) */}
        {manualEditorOpen && (
          <aside className="w-full h-[30vh] lg:h-auto lg:w-60 shrink-0 border-b lg:border-b-0 lg:border-r border-slate-800 bg-[#0D131B] flex flex-col min-h-0">
          <div className="p-3 border-b border-slate-800 space-y-2">
            <div className="text-xs font-semibold text-slate-200">Pustaka Simpul</div>
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-slate-500 absolute left-2.5 top-2" />
              <input
                aria-label="Cari simpul di pustaka"
                value={libraryQuery}
                onChange={(e) => setLibraryQuery(e.target.value)}
                placeholder="Cari konektor atau agen..."
                className="w-full bg-[#141D28] border border-slate-800 rounded-md pl-8 pr-2.5 py-1 text-xs text-slate-200 placeholder:text-slate-500 focus:outline-none focus:border-cyan-500"
              />
            </div>
          </div>

          <div className="flex-1 overflow-y-auto p-2.5 space-y-4">
            {categories.map((cat) => {
              const items = filteredLibrary.filter((i) => i.category === cat.id);
              if (items.length === 0) return null;
              return (
                <div key={cat.id} className="space-y-1">
                  <div className="text-[11px] font-medium text-slate-400 px-1.5">{cat.title}</div>
                  <div className="space-y-1">
                    {items.map((item) => (
                      <div
                        key={item.type}
                        draggable
                        onDragStart={(e) =>
                          e.dataTransfer.setData('application/opensignal-node', item.type)
                        }
                        className="group flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-md hover:bg-[#141D29] cursor-grab active:cursor-grabbing"
                      >
                        <div className="min-w-0">
                          <div className="text-xs font-medium text-slate-200 truncate">
                            {item.label}
                          </div>
                          <div className="text-[11px] text-slate-500 truncate">
                            {item.agentRole
                              ? AGENT_IDENTITIES[item.agentRole].title
                              : item.description}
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
        )}

        {/* CENTER PANEL: Draft Blueprint Canvas */}
        <div
          ref={canvasWrapRef}
          className="h-[55vh] shrink-0 lg:h-auto lg:flex-1 relative min-w-0 bg-[#090D12]"
          data-testid="design-canvas-container"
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
                    if (match) setSelectedNodeId(match.id);
                  }
                }}
                placeholder="Cari simpul..."
                className="bg-[#111822]/95 border border-slate-800 rounded-md pl-8 pr-3 py-1 text-xs text-slate-200 w-40 focus:outline-none focus:border-cyan-500"
              />
            </div>
            <button
              type="button"
              onClick={() => fitView({ padding: 0.16, maxZoom: 1.02 })}
              className="px-2.5 py-1 text-xs rounded-md border border-slate-800 bg-[#111822]/95 text-slate-300 hover:text-white"
            >
              Pas ke layar
            </button>
          </div>

          <ReactFlow
            nodes={nodes}
            edges={edges}
            nodeTypes={nodeTypes}
            onInit={(instance) => {
              rfInstanceRef.current = instance;
              requestAnimationFrame(() => {
                instance.fitView({ padding: 0.16, maxZoom: 1.02 });
              });
            }}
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
            minZoom={0.55}
            maxZoom={1.5}
            fitView
            fitViewOptions={{ padding: 0.16, maxZoom: 1.02 }}
          >
            <Background color="#1A2433" gap={20} size={1} />
            <Controls />
            <MiniMap
              style={{ width: 132, height: 86 }}
              pannable
              zoomable
              nodeColor={(n) => {
                const d = n.data as WorkflowNodeData | undefined;
                if (d?.agentRole) return AGENT_IDENTITIES[d.agentRole].hex;
                if (d?.status === 'COMPLETED' || d?.status === 'CACHED') return '#10B981';
                if (d?.status === 'RUNNING') return '#06B6D4';
                if (d?.status === 'FAILED') return '#F43F5E';
                return '#475569';
              }}
              maskColor="rgba(9, 13, 18, 0.78)"
            />
          </ReactFlow>
        </div>

        {/* RIGHT PANEL: Draft Node Inspector + Immutable Versions */}
        <aside className="w-full lg:w-76 shrink-0 border-t lg:border-t-0 lg:border-l border-slate-800 bg-[#0D131B] flex flex-col min-h-0 h-[45vh] lg:h-auto">
          <div className="px-4 py-2.5 border-b border-slate-800 flex items-center justify-between">
            <span className="text-xs font-semibold text-slate-200">Inspektor Simpul</span>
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

          <div className="flex-1 overflow-y-auto p-4 space-y-5">
            {!selectedNode ? (
              <div className="text-xs text-slate-500">
                Pilih simpul pada kanvas untuk mengonfigurasi parameternya.
              </div>
            ) : (
              <div className="space-y-3">
                <div>
                  <div className="text-sm font-semibold text-slate-100">{selectedNode.data.label}</div>
                  <div className="text-xs text-slate-400 mt-0.5">
                    {selectedNode.data.agentRole
                      ? AGENT_IDENTITIES[selectedNode.data.agentRole].title
                      : NODE_LIBRARY_MAP.get(selectedNode.data.nodeType)?.description || 'Langkah alur kerja'}
                  </div>
                </div>

                <div className="space-y-3 pt-3 border-t border-slate-800/80">
                  <div className="text-xs font-semibold text-slate-300">Parameter</div>
                  {Object.keys(selectedNode.data.config || {}).length === 0 ? (
                    <div className="text-xs text-slate-500">
                      Tidak ada parameter tambahan untuk simpul ini.
                    </div>
                  ) : (
                    Object.entries(selectedNode.data.config).map(([key, val]) => (
                      <div key={key} className="space-y-1">
                        <label className="block text-xs text-slate-300">
                          {formatConfigKey(key)}
                        </label>
                        {typeof val === 'boolean' ? (
                          <button
                            type="button"
                            onClick={() => updateSelectedNodeConfig(key, !val)}
                            className={`px-3 py-1.5 text-xs font-medium rounded-md border transition-colors ${
                              val
                                ? 'border-cyan-700 bg-cyan-950/40 text-cyan-200'
                                : 'border-slate-700 bg-[#141D28] text-slate-400'
                            }`}
                          >
                            {val ? 'Aktif' : 'Nonaktif'}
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
                            className="w-full bg-[#141D28] border border-slate-800 rounded-md px-2.5 py-1.5 text-xs text-slate-100 focus:outline-none focus:border-cyan-500"
                          />
                        )}
                      </div>
                    ))
                  )}
                </div>
              </div>
            )}

            {/* Version Publish Input & History */}
            <div className="space-y-2.5 pt-3 border-t border-slate-800/80">
              <div className="text-xs font-semibold text-slate-300">Versi Alur Kerja</div>
              <input
                aria-label="Label versi baru"
                value={versionLabel}
                onChange={(e) => setVersionLabel(e.target.value)}
                placeholder="Label versi baru (opsional)"
                className="w-full bg-[#141D28] border border-slate-800 rounded-md px-2.5 py-1.5 text-xs text-slate-200 placeholder:text-slate-500 focus:outline-none focus:border-cyan-500"
              />

              <div className="divide-y divide-slate-800/70 border-t border-slate-800/70">
                {versions.map((ver) => {
                  const isActive = ver.id === bundle.investigation.active_version_id;
                  return (
                    <div
                      key={ver.id}
                      className="py-2 flex items-center justify-between gap-2 text-xs"
                    >
                      <div className="min-w-0">
                        <div className={`font-medium truncate ${isActive ? 'text-cyan-300' : 'text-slate-200'}`}>
                          {ver.label}
                        </div>
                        <div className="text-[11px] text-slate-500 tabular-nums">
                          {ver.nodes.length} langkah · {formatTimestamp(ver.created_at)}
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
                        className="px-2 py-1 text-[11px] rounded border border-slate-700 text-slate-300 hover:bg-slate-800 shrink-0"
                      >
                        Muat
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
              <div className="divide-y divide-slate-800 border border-slate-800 rounded-lg bg-[#111822]">
                {templates.map((tpl) => (
                  <div
                    key={tpl.id}
                    className="p-3.5 flex items-center justify-between gap-4"
                  >
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <span className="text-xs font-semibold text-slate-100">{tpl.name}</span>
                        <span className="text-[11px] text-slate-400">{tpl.category}</span>
                      </div>
                      <p className="text-xs text-slate-400 mt-1">{tpl.description}</p>
                    </div>
                    <button
                      type="button"
                      onClick={() => handleApplyTemplate(tpl)}
                      className="px-3 py-1.5 rounded-md bg-cyan-600 hover:bg-cyan-500 text-xs font-semibold text-white shrink-0"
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
                    className="bg-[#141D28] border border-slate-800 rounded-md px-2.5 py-1.5 text-xs text-slate-100"
                  />
                  <input
                    value={newTemplateCategory}
                    onChange={(e) => setNewTemplateCategory(e.target.value)}
                    placeholder="Kategori..."
                    className="bg-[#141D28] border border-slate-800 rounded-md px-2.5 py-1.5 text-xs text-slate-100"
                  />
                </div>
                <div className="flex gap-2">
                  <input
                    value={newTemplateDesc}
                    onChange={(e) => setNewTemplateDesc(e.target.value)}
                    placeholder="Deskripsi singkat..."
                    className="flex-1 bg-[#141D28] border border-slate-800 rounded-md px-2.5 py-1.5 text-xs text-slate-100"
                  />
                  <button
                    type="submit"
                    className="px-3 py-1.5 rounded-md border border-slate-700 bg-[#141D28] text-xs font-semibold text-slate-200 hover:text-white"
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
