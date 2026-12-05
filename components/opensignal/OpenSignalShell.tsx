'use client';

import React, { useCallback, useState } from 'react';
import {
  BarChart3,
  Bot,
  Compass,
  Database,
  FileCheck2,
  FileText,
  History,
  Network,
  PlugZap,
  Settings,
  Workflow,
} from 'lucide-react';
import { WorkflowWorkspace } from './WorkflowWorkspace';
import { KnowledgeGraphView } from './KnowledgeGraphView';
import {
  IntelligenceOverviewView,
  InvestigationHistoryView,
} from './OverviewAndHistoryViews';
import { EvidenceExplorerView } from './EvidenceExplorerView';
import { ConnectorManagerView } from './ConnectorManagerView';
import { AgentControlCenterView } from './AgentControlCenterView';
import { AnalyticsView, IntelligenceReportView } from './AnalyticsAndReportViews';
import { SettingsView } from './SettingsView';
import type { InvestigationBundle } from '@/lib/db/types';
import type { DeterministicAnalyticsSummary } from '@/lib/opensignal/analytics';
import type {
  AgentConfigStatus,
  ConnectorDefinition,
  InvestigationRecord,
} from '@/lib/opensignal/types';

export type WorkspacePageId =
  | 'overview'
  | 'workspace'
  | 'graph'
  | 'evidence'
  | 'connectors'
  | 'agents'
  | 'analytics'
  | 'reports'
  | 'history'
  | 'settings';

export function OpenSignalShell({
  initialPage = 'overview',
  initialInvestigations,
  initialBundle,
  initialAnalytics,
  initialConnectors,
  initialAgents,
  initialGlobalSettings,
}: {
  initialPage?: WorkspacePageId;
  initialInvestigations: InvestigationRecord[];
  initialBundle: InvestigationBundle;
  initialAnalytics: DeterministicAnalyticsSummary;
  initialConnectors: ConnectorDefinition[];
  initialAgents: AgentConfigStatus[];
  initialGlobalSettings: { sharedKeyFallbackEnabled: boolean; maxOrchestratorRounds: number };
}) {
  const [activePage, setActivePage] = useState<WorkspacePageId>(initialPage);
  const [investigations, setInvestigations] =
    useState<InvestigationRecord[]>(initialInvestigations);
  const [bundle, setBundle] = useState<InvestigationBundle>(initialBundle);
  const [analytics, setAnalytics] =
    useState<DeterministicAnalyticsSummary>(initialAnalytics);
  const [agents, setAgents] = useState<AgentConfigStatus[]>(initialAgents);
  const [globalSettings, setGlobalSettings] = useState(initialGlobalSettings);
  const [loadingBundle, setLoadingBundle] = useState(false);

  const loadInvestigation = useCallback(async (id: string) => {
    setLoadingBundle(true);
    try {
      const [listRes, detailRes] = await Promise.all([
        fetch('/api/investigations'),
        fetch(`/api/investigations/${id}`),
      ]);
      if (listRes.ok) {
        const listData = await listRes.json();
        if (Array.isArray(listData.investigations)) {
          setInvestigations(listData.investigations);
        }
      }
      if (detailRes.ok) {
        const data = await detailRes.json();
        const { analytics: nextAnalytics, ...restBundle } = data;
        setBundle(restBundle);
        if (nextAnalytics) setAnalytics(nextAnalytics);
      }
    } finally {
      setLoadingBundle(false);
    }
  }, []);

  const refreshActiveBundle = useCallback(async () => {
    await loadInvestigation(bundle.investigation.id);
  }, [bundle.investigation.id, loadInvestigation]);

  const reloadSettings = useCallback(async () => {
    const res = await fetch('/api/agents/config');
    if (res.ok) {
      const data = await res.json();
      if (Array.isArray(data.agents)) setAgents(data.agents);
      if (data.globalSettings) setGlobalSettings(data.globalSettings);
    }
  }, []);

  const handleCreateInvestigation = async (payload: {
    title: string;
    objective: string;
    scope: string[];
    template: 'domain_infra' | 'news_narrative' | 'software_cve' | 'blank';
    initialTarget: string;
  }) => {
    const res = await fetch('/api/investigations', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.error || 'Gagal membuat investigasi.');
    }
    const created = await res.json();
    await loadInvestigation(created.investigation.id);
    setActivePage('workspace');
  };

  const handleDeleteInvestigation = async (id: string) => {
    const res = await fetch(`/api/investigations/${id}`, { method: 'DELETE' });
    if (!res.ok) return;
    const listRes = await fetch('/api/investigations');
    const listData = await listRes.json();
    const list: InvestigationRecord[] = listData.investigations || [];
    setInvestigations(list);
    if (bundle.investigation.id === id && list[0]) {
      await loadInvestigation(list[0].id);
    }
  };

  const navItems: Array<{ id: WorkspacePageId; label: string; Icon: typeof Compass }> = [
    { id: 'overview', label: 'Ringkasan', Icon: Compass },
    { id: 'workspace', label: 'Kanvas Kerja', Icon: Workflow },
    { id: 'graph', label: 'Graf Pengetahuan', Icon: Network },
    { id: 'evidence', label: 'Penjelajah Bukti', Icon: Database },
    { id: 'connectors', label: 'Konektor Sumber', Icon: PlugZap },
    { id: 'agents', label: 'Pusat 3 Agen', Icon: Bot },
    { id: 'analytics', label: 'Analitik', Icon: BarChart3 },
    { id: 'reports', label: 'Laporan', Icon: FileText },
    { id: 'history', label: 'Riwayat', Icon: History },
    { id: 'settings', label: 'Pengaturan', Icon: Settings },
  ];

  const connectedAgentsCount = agents.filter((a) => a.configured).length;

  return (
    <div className="h-screen w-screen flex flex-col bg-[#090D12] text-slate-100 overflow-hidden">
      {/* Top Workstation Header */}
      <header className="h-12 px-4 border-b border-slate-800 bg-[#0D131C] flex items-center justify-between gap-6 shrink-0 no-print">
        <div className="flex items-center gap-6 min-w-0">
          <button
            type="button"
            onClick={() => setActivePage('overview')}
            className="text-base font-bold tracking-tight text-slate-100 hover:text-cyan-300 whitespace-nowrap shrink-0"
          >
            OpenSignal
          </button>

          <div className="hidden sm:flex items-center gap-2 text-xs text-slate-400 min-w-0">
            <span className="whitespace-nowrap">Investigasi:</span>
            <select
              aria-label="Pilih Investigasi Aktif"
              value={bundle.investigation.id}
              onChange={(e) => loadInvestigation(e.target.value)}
              className="bg-[#141D28] border border-slate-800 rounded px-2.5 py-1 text-xs text-slate-100 max-w-[260px] truncate focus:outline-none focus:border-cyan-500"
            >
              {investigations.map((inv) => (
                <option key={inv.id} value={inv.id}>
                  {inv.title}
                </option>
              ))}
            </select>
            {loadingBundle && (
              <span className="text-[11px] font-mono text-cyan-400 whitespace-nowrap">
                Memuat...
              </span>
            )}
          </div>
        </div>

        <div className="flex items-center gap-3 shrink-0">
          <button
            type="button"
            onClick={() => setActivePage('settings')}
            className="hidden md:inline-flex items-center gap-1.5 text-xs text-slate-300 hover:text-cyan-300 whitespace-nowrap shrink-0"
          >
            <FileCheck2 className="w-3.5 h-3.5 text-teal-400" />
            <span className="font-mono tabular-nums">
              Groq API: {connectedAgentsCount}/3 Terpasang
            </span>
          </button>
          <button
            type="button"
            onClick={() => setActivePage('workspace')}
            className="px-3 py-1.5 text-xs font-semibold rounded-md bg-cyan-600 hover:bg-cyan-500 text-white whitespace-nowrap shrink-0"
          >
            Ruang Kerja
          </button>
        </div>
      </header>

      {/* Main Navigation Rail + Active Page Content */}
      <div className="flex-1 min-h-0 flex flex-col md:flex-row overflow-hidden">
        {/* Left Navigation Rail */}
        <nav
          aria-label="Navigasi Utama OpenSignal"
          className="md:w-52 border-b md:border-b-0 md:border-r border-slate-800 bg-[#0C1118] flex md:flex-col gap-1 p-2 overflow-x-auto md:overflow-y-auto shrink-0 no-print"
        >
          {navItems.map((item) => {
            const Icon = item.Icon;
            const active = activePage === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setActivePage(item.id)}
                className={`flex items-center gap-2.5 px-3 py-2 rounded-lg text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                  active
                    ? 'bg-[#162231] text-cyan-300 border border-cyan-900/60'
                    : 'text-slate-400 hover:text-slate-100 hover:bg-[#121923] border border-transparent'
                }`}
              >
                <Icon className="w-4 h-4 shrink-0" />
                <span>{item.label}</span>
              </button>
            );
          })}
        </nav>

        {/* Active View Viewport */}
        <main className="flex-1 min-w-0 min-h-0 overflow-hidden bg-[#090D12]">
          {activePage === 'overview' && (
            <IntelligenceOverviewView
              bundle={bundle}
              analytics={analytics}
              agents={agents}
              onCreateInvestigation={handleCreateInvestigation}
              onOpenWorkspace={() => setActivePage('workspace')}
              onOpenAgentCenter={() => setActivePage('agents')}
              onOpenSettings={() => setActivePage('settings')}
            />
          )}

          {activePage === 'workspace' && (
            <WorkflowWorkspace
              key={bundle.investigation.id}
              bundle={bundle}
              onRefreshBundle={refreshActiveBundle}
              onNavigateSettings={() => setActivePage('settings')}
            />
          )}

          {activePage === 'graph' && <KnowledgeGraphView bundle={bundle} />}

          {activePage === 'evidence' && <EvidenceExplorerView bundle={bundle} />}

          {activePage === 'connectors' && (
            <ConnectorManagerView
              connectors={initialConnectors}
              activeInvestigationId={bundle.investigation.id}
              onRefreshBundle={refreshActiveBundle}
            />
          )}

          {activePage === 'agents' && (
            <AgentControlCenterView
              bundle={bundle}
              agents={agents}
              onRefreshBundle={refreshActiveBundle}
              onNavigateSettings={() => setActivePage('settings')}
            />
          )}

          {activePage === 'analytics' && <AnalyticsView analytics={analytics} />}

          {activePage === 'reports' && <IntelligenceReportView bundle={bundle} />}

          {activePage === 'history' && (
            <InvestigationHistoryView
              investigations={investigations}
              activeId={bundle.investigation.id}
              onSelect={async (id) => {
                await loadInvestigation(id);
                setActivePage('workspace');
              }}
              onDelete={handleDeleteInvestigation}
            />
          )}

          {activePage === 'settings' && (
            <SettingsView
              key={agents
                .map((a) => `${a.role}:${a.connectionStatus}:${a.model}:${a.maskedKey || ''}`)
                .join('|')}
              agents={agents}
              globalSettings={globalSettings}
              onReloadSettings={reloadSettings}
            />
          )}
        </main>
      </div>
    </div>
  );
}
