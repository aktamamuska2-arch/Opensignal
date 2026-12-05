'use client';

import React, { useCallback, useEffect, useState } from 'react';
import {
  BarChart3,
  Bot,
  Compass,
  Database,
  FileCheck2,
  FileText,
  History,
  LogOut,
  Network,
  PlugZap,
  Settings,
  UserCheck,
  Workflow,
} from 'lucide-react';
import { AuthGate, AuthProvider, useAuth } from './AuthContext';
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
  initialConnectors,
}: {
  initialPage?: WorkspacePageId;
  initialConnectors: ConnectorDefinition[];
}) {
  return (
    <AuthProvider>
      <AuthGate>
        <AuthenticatedWorkstation
          initialPage={initialPage}
          initialConnectors={initialConnectors}
        />
      </AuthGate>
    </AuthProvider>
  );
}

function AuthenticatedWorkstation({
  initialPage,
  initialConnectors,
}: {
  initialPage: WorkspacePageId;
  initialConnectors: ConnectorDefinition[];
}) {
  const { authFetch, actorId, logout } = useAuth();
  const [activePage, setActivePage] = useState<WorkspacePageId>(initialPage);
  const [investigations, setInvestigations] = useState<InvestigationRecord[]>([]);
  const [bundle, setBundle] = useState<InvestigationBundle | null>(null);
  const [analytics, setAnalytics] = useState<DeterministicAnalyticsSummary | null>(null);
  const [agents, setAgents] = useState<AgentConfigStatus[]>([]);
  const [globalSettings, setGlobalSettings] = useState<{
    sharedKeyFallbackEnabled: boolean;
    maxOrchestratorRounds: number;
  }>({ sharedKeyFallbackEnabled: true, maxOrchestratorRounds: 3 });
  const [loadingBundle, setLoadingBundle] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const loadInvestigation = useCallback(
    async (id: string) => {
      setLoadingBundle(true);
      setLoadError(null);
      try {
        const [listRes, detailRes] = await Promise.all([
          authFetch('/api/investigations'),
          authFetch(`/api/investigations/${id}`),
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
        } else {
          const err = await detailRes.json().catch(() => ({}));
          setLoadError(err.error || 'Gagal memuat detail investigasi.');
        }
      } finally {
        setLoadingBundle(false);
      }
    },
    [authFetch]
  );

  const reloadSettings = useCallback(async () => {
    const res = await authFetch('/api/agents/config');
    if (res.ok) {
      const data = await res.json();
      if (Array.isArray(data.agents)) setAgents(data.agents);
      if (data.globalSettings) setGlobalSettings(data.globalSettings);
    }
  }, [authFetch]);

  useEffect(() => {
    let active = true;
    (async () => {
      setLoadingBundle(true);
      setLoadError(null);
      try {
        const [listRes, cfgRes] = await Promise.all([
          authFetch('/api/investigations'),
          authFetch('/api/agents/config'),
        ]);
        if (!active) return;

        if (cfgRes.ok) {
          const cfgData = await cfgRes.json();
          if (Array.isArray(cfgData.agents)) setAgents(cfgData.agents);
          if (cfgData.globalSettings) setGlobalSettings(cfgData.globalSettings);
        }

        if (listRes.ok) {
          const listData = await listRes.json();
          const list: InvestigationRecord[] = Array.isArray(listData.investigations)
            ? listData.investigations
            : [];
          setInvestigations(list);
          if (list[0]) {
            const detailRes = await authFetch(`/api/investigations/${list[0].id}`);
            if (!active) return;
            if (detailRes.ok) {
              const detailData = await detailRes.json();
              const { analytics: nextAnalytics, ...restBundle } = detailData;
              setBundle(restBundle);
              if (nextAnalytics) setAnalytics(nextAnalytics);
            }
          }
        } else {
          const err = await listRes.json().catch(() => ({}));
          setLoadError(err.error || 'Gagal memuat daftar investigasi.');
        }
      } catch (err) {
        if (active) {
          setLoadError(err instanceof Error ? err.message : 'Gagal memuat ruang kerja.');
        }
      } finally {
        if (active) setLoadingBundle(false);
      }
    })();

    return () => {
      active = false;
    };
  }, [authFetch]);

  const activeInvestigationId = bundle?.investigation.id;
  const refreshActiveBundle = useCallback(async () => {
    if (!activeInvestigationId) return;
    await loadInvestigation(activeInvestigationId);
  }, [activeInvestigationId, loadInvestigation]);

  const handleCreateInvestigation = async (payload: {
    title: string;
    objective: string;
    scope: string[];
    template: 'domain_infra' | 'news_narrative' | 'software_cve' | 'blank';
    initialTarget: string;
  }) => {
    const res = await authFetch('/api/investigations', {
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
    const res = await authFetch(`/api/investigations/${id}`, { method: 'DELETE' });
    if (!res.ok) return;
    const listRes = await authFetch('/api/investigations');
    const listData = await listRes.json();
    const list: InvestigationRecord[] = listData.investigations || [];
    setInvestigations(list);
    if (bundle?.investigation.id === id && list[0]) {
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

  if (!bundle || !analytics) {
    return (
      <div className="h-screen w-screen flex flex-col items-center justify-center bg-[#090D12] text-slate-200 gap-3 p-4">
        <div className="text-sm font-semibold text-cyan-300 font-mono">
          {loadingBundle
            ? 'Memuat ruang kerja investigasi OpenSignal...'
            : loadError || 'Belum ada investigasi aktif.'}
        </div>
        {loadError && (
          <button
            type="button"
            onClick={() => logout()}
            className="px-3 py-1.5 rounded border border-slate-700 bg-[#141D28] text-xs text-slate-300 hover:text-white"
          >
            Keluar Sesi
          </button>
        )}
      </div>
    );
  }

  return (
    <div className="h-screen w-screen flex flex-col bg-[#090D12] text-slate-100 overflow-hidden">
      {/* Top Workstation Header */}
      <header className="h-12 px-4 border-b border-slate-800 bg-[#0D131C] flex items-center justify-between gap-4 shrink-0 no-print">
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

          {actorId && (
            <span className="hidden lg:inline-flex items-center gap-1.5 px-2 py-1 rounded border border-slate-800 bg-[#141D28] text-[11px] font-mono text-slate-300">
              <UserCheck className="w-3 h-3 text-cyan-400" />
              <span>{actorId}</span>
            </span>
          )}

          <button
            type="button"
            onClick={() => setActivePage('workspace')}
            className="px-3 py-1.5 text-xs font-semibold rounded-md bg-cyan-600 hover:bg-cyan-500 text-white whitespace-nowrap shrink-0"
          >
            Ruang Kerja
          </button>

          <button
            type="button"
            onClick={() => logout()}
            title="Keluar sesi autentikasi"
            className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs rounded-md border border-slate-700 bg-[#141D28] hover:bg-slate-800 text-slate-300 hover:text-white whitespace-nowrap shrink-0"
          >
            <LogOut className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">Keluar</span>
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
