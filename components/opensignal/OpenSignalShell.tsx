'use client';

import React, { useCallback, useEffect, useState } from 'react';
import {
  BarChart3,
  Bot,
  Database,
  Ellipsis,
  FileText,
  History,
  LogOut,
  Monitor,
  Network,
  PlugZap,
  Plus,
  Search,
  Settings,
  Smartphone,
  Tablet,
  UserCheck,
  Workflow,
  X,
} from 'lucide-react';
import { useDeviceKind } from '@/hooks/use-device';
import { AuthGate, AuthProvider, type InitialAuthStatus, useAuth } from './AuthContext';
import { WorkflowWorkspace } from './WorkflowWorkspace';
import { IntelligenceWorkstationView } from './IntelligenceWorkstationView';
import { InvestigationHistoryView } from './OverviewAndHistoryViews';
import { EvidenceExplorerView } from './EvidenceExplorerView';
import { ConnectorManagerView } from './ConnectorManagerView';
import { AgentControlCenterView } from './AgentControlCenterView';
import { AnalyticsView, IntelligenceReportView } from './AnalyticsAndReportViews';
import { SettingsView } from './SettingsView';
import {
  CommandPaletteModal,
  NewInvestigationModal,
  type CreateInvestigationFormPayload,
} from './CommandPaletteModal';
import type { InvestigationBundle } from '@/lib/db/types';
import type { DeterministicAnalyticsSummary } from '@/lib/opensignal/analytics';
import type {
  AgentConfigStatus,
  ConnectorDefinition,
  InvestigationRecord,
} from '@/lib/opensignal/types';

export type WorkspacePageId =
  | 'workspace'
  | 'workflow'
  | 'evidence'
  | 'analytics'
  | 'reports'
  | 'connectors'
  | 'agents'
  | 'history'
  | 'settings';

export function normalizePageId(raw?: string | null): WorkspacePageId {
  if (!raw || raw === 'overview' || raw === 'graph') return 'workspace';
  const valid: WorkspacePageId[] = [
    'workspace',
    'workflow',
    'evidence',
    'analytics',
    'reports',
    'connectors',
    'agents',
    'history',
    'settings',
  ];
  return valid.includes(raw as WorkspacePageId) ? (raw as WorkspacePageId) : 'workspace';
}

export function OpenSignalShell({
  initialPage = 'workspace',
  initialConnectors,
  initialAuthStatus,
}: {
  initialPage?: WorkspacePageId | 'overview' | 'graph';
  initialConnectors: ConnectorDefinition[];
  initialAuthStatus?: InitialAuthStatus;
}) {
  return (
    <AuthProvider initialAuthStatus={initialAuthStatus}>
      <AuthGate>
        <AuthenticatedWorkstation
          initialPage={normalizePageId(initialPage)}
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
  const device = useDeviceKind();
  const [moreOpen, setMoreOpen] = useState(false);
  const [activePage, setActivePage] = useState<WorkspacePageId>(initialPage);
  const [investigations, setInvestigations] = useState<InvestigationRecord[]>([]);
  const [bundle, setBundle] = useState<InvestigationBundle | null>(null);
  const [analytics, setAnalytics] = useState<DeterministicAnalyticsSummary | null>(null);
  const [agents, setAgents] = useState<AgentConfigStatus[]>([]);
  const [globalSettings, setGlobalSettings] = useState<{
    sharedKeyFallbackEnabled: boolean;
    maxOrchestratorRounds: number;
  }>({ sharedKeyFallbackEnabled: true, maxOrchestratorRounds: 5 });
  const [loadingBundle, setLoadingBundle] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [commandOpen, setCommandOpen] = useState(false);
  const [newInvOpen, setNewInvOpen] = useState(false);
  const [focusEntityId, setFocusEntityId] = useState<string | null>(null);
  const [focusClaimId, setFocusClaimId] = useState<string | null>(null);
  const [focusEvidenceId, setFocusEvidenceId] = useState<string | null>(null);
  const [preferredWorkflowSubTab, setPreferredWorkflowSubTab] = useState<
    'design' | 'live' | 'replay'
  >('design');
  const [preferredRunId, setPreferredRunId] = useState<string | null>(null);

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
      } catch (err) {
        setLoadError(err instanceof Error ? err.message : 'Gagal memuat detail investigasi.');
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

  // Global Cmd+K / Ctrl+K shortcut for Command Palette
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setCommandOpen((v) => !v);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const activeInvestigationId = bundle?.investigation.id;
  const refreshActiveBundle = useCallback(async () => {
    if (!activeInvestigationId) return;
    await loadInvestigation(activeInvestigationId);
  }, [activeInvestigationId, loadInvestigation]);

  const handleCreateInvestigation = async (payload: CreateInvestigationFormPayload) => {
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
    const runId = typeof created.runId === 'string' ? created.runId : null;
    setPreferredRunId(runId);
    setPreferredWorkflowSubTab(runId ? 'live' : 'design');
    await loadInvestigation(created.investigation.id);
    setActivePage('workflow');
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

  const navGroups: Array<{
    label: string;
    items: Array<{ id: WorkspacePageId; label: string; Icon: typeof Network }>;
  }> = [
    {
      label: 'Investigasi',
      items: [
        { id: 'workspace', label: 'Ruang Kerja Graf', Icon: Network },
        { id: 'workflow', label: 'Alur Kerja', Icon: Workflow },
        { id: 'evidence', label: 'Bukti & Klaim', Icon: Database },
        { id: 'analytics', label: 'Analitik', Icon: BarChart3 },
        { id: 'reports', label: 'Laporan', Icon: FileText },
      ],
    },
    {
      label: 'Sistem',
      items: [
        { id: 'connectors', label: 'Sumber Data', Icon: PlugZap },
        { id: 'agents', label: '3 Agen Groq', Icon: Bot },
        { id: 'history', label: 'Riwayat', Icon: History },
        { id: 'settings', label: 'Pengaturan', Icon: Settings },
      ],
    },
  ];

  if (!bundle || !analytics) {
    return (
      <div className="h-screen w-screen flex flex-col items-center justify-center bg-[#090D12] text-slate-200 gap-3 p-4">
        <div className="text-sm font-medium text-slate-200">
          {loadingBundle
            ? 'Memuat ruang kerja investigasi OpenSignal...'
            : loadError || 'Belum ada investigasi aktif.'}
        </div>
        {loadError && (
          <button
            type="button"
            onClick={() => logout()}
            className="px-3 py-1.5 rounded-md border border-slate-700 bg-[#141D28] text-xs text-slate-300 hover:text-white"
          >
            Keluar Sesi
          </button>
        )}
      </div>
    );
  }

  const DeviceIcon = device.kind === 'mobile' ? Smartphone : device.kind === 'tablet' ? Tablet : Monitor;
  const shortLabels: Partial<Record<WorkspacePageId, string>> = {
    workspace: 'Graf',
    workflow: 'Alur',
    evidence: 'Bukti',
    connectors: 'Sumber',
    agents: 'Agen',
  };
  const primaryNav = navGroups[0].items.slice(0, 3).concat(navGroups[1].items.slice(0, 2));
  const moreNav = navGroups.flatMap((group) =>
    group.items.filter((item) => !primaryNav.some((p) => p.id === item.id))
  );

  const selectPage = (page: WorkspacePageId) => {
    setActivePage(page);
    setMoreOpen(false);
  };

  return (
    <div
      data-device={device.kind}
      className="h-dvh w-full flex flex-col bg-[#090D12] text-slate-100 overflow-hidden"
    >
      {/* Top Bar: Brand + Device Mode | Cmd+K Search | Primary CTA + Account */}
      <header className="min-h-12 px-3 md:px-4 py-2 md:py-0 border-b border-slate-800 bg-[#0D131C] flex flex-wrap md:flex-nowrap items-center justify-between gap-2 md:gap-4 shrink-0 no-print">
        <div className="flex items-center gap-2 md:gap-4 min-w-0 flex-1 md:flex-none">
          <button
            type="button"
            onClick={() => selectPage('workspace')}
            className="text-base font-bold tracking-tight text-slate-100 hover:text-cyan-300 whitespace-nowrap shrink-0"
          >
            OpenSignal
          </button>

          <span
            title={`Terdeteksi: ${device.label}${
              device.isTouch ? ' (layar sentuh)' : ''
            } — tata letak ${device.kind} aktif`}
            className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded border border-slate-700 bg-[#111924] text-[10px] font-medium text-slate-400 shrink-0"
          >
            <DeviceIcon className="w-3 h-3 text-cyan-400" aria-hidden="true" />
            <span>{device.label}</span>
          </span>

          <select
            aria-label="Pilih Investigasi Aktif"
            value={bundle.investigation.id}
            onChange={(e) => {
              setPreferredRunId(null);
              setPreferredWorkflowSubTab('design');
              loadInvestigation(e.target.value);
            }}
            className="hidden md:block bg-[#141D28] border border-slate-800 rounded-md px-2.5 py-1 text-xs text-slate-100 max-w-[240px] truncate focus:outline-none focus:border-cyan-500"
          >
            {investigations.map((inv) => (
              <option key={inv.id} value={inv.id}>
                {inv.title}
              </option>
            ))}
          </select>

          {loadingBundle && (
            <span className="hidden md:inline text-xs text-cyan-400 whitespace-nowrap">Memuat...</span>
          )}
        </div>

        <button
          type="button"
          onClick={() => setCommandOpen(true)}
          className="hidden md:flex items-center justify-between gap-6 px-3 py-1.5 rounded-lg border border-slate-800 bg-[#111924] hover:border-slate-700 text-xs text-slate-400 w-72 transition-colors"
        >
          <span className="inline-flex items-center gap-2">
            <Search className="w-3.5 h-3.5 text-slate-500" />
            <span>Cari entitas, klaim, halaman...</span>
          </span>
          <kbd className="text-[11px] font-mono text-slate-500">⌘K</kbd>
        </button>

        <div className="flex items-center gap-1.5 md:gap-2.5 shrink-0">
          {actorId && (
            <span className="hidden lg:inline-flex items-center gap-1.5 text-xs text-slate-400">
              <UserCheck className="w-3.5 h-3.5 text-slate-500" />
              <span>{actorId}</span>
            </span>
          )}

          <button
            type="button"
            onClick={() => setCommandOpen(true)}
            aria-label="Cari entitas, klaim, atau halaman"
            className="md:hidden inline-flex items-center justify-center w-9 h-9 rounded-md border border-slate-700 bg-[#141D28] text-slate-300"
          >
            <Search className="w-4 h-4" />
          </button>

          <button
            type="button"
            onClick={() => setNewInvOpen(true)}
            className="inline-flex items-center gap-1.5 px-2.5 md:px-3 py-1.5 text-xs font-semibold rounded-md bg-cyan-600 hover:bg-cyan-500 text-white whitespace-nowrap shrink-0 min-h-9"
          >
            <Plus className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">Investigasi Baru</span>
          </button>

          <button
            type="button"
            onClick={() => logout()}
            title="Keluar sesi autentikasi"
            className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs rounded-md border border-slate-700 bg-[#141D28] hover:bg-slate-800 text-slate-300 hover:text-white whitespace-nowrap shrink-0 min-h-9"
          >
            <LogOut className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">Keluar</span>
          </button>
        </div>

        {/* Mobile: full-width investigation selector on its own row */}
        <div className="md:hidden w-full order-last flex items-center gap-2">
          <label htmlFor="mobile-investigation" className="sr-only">
            Pilih Investigasi Aktif
          </label>
          <select
            id="mobile-investigation"
            value={bundle.investigation.id}
            onChange={(e) => {
              setPreferredRunId(null);
              setPreferredWorkflowSubTab('design');
              loadInvestigation(e.target.value);
            }}
            className="flex-1 min-w-0 bg-[#141D28] border border-slate-800 rounded-md px-2.5 py-1.5 text-xs text-slate-100 truncate focus:outline-none focus:border-cyan-500"
          >
            {investigations.map((inv) => (
              <option key={inv.id} value={inv.id}>
                {inv.title}
              </option>
            ))}
          </select>
          {loadingBundle && <span className="text-xs text-cyan-400 whitespace-nowrap">Memuat…</span>}
        </div>
      </header>

      {/* Main Navigation Rail + Active Page Content */}
      <div className="flex-1 min-h-0 flex flex-col md:flex-row overflow-hidden">
        {/* Desktop-only left navigation rail */}
        <nav
          aria-label="Navigasi Utama OpenSignal"
          className="hidden md:flex md:w-52 md:flex-col md:border-r border-slate-800 bg-[#0C1118] gap-3 p-2.5 md:overflow-y-auto shrink-0 no-print"
        >
          {navGroups.map((group) => (
            <div key={group.label} className="flex md:flex-col gap-1 shrink-0">
              <div className="hidden md:block px-3 pt-1 pb-0.5 text-[11px] font-medium text-slate-500">
                {group.label}
              </div>
              {group.items.map((item) => {
                const Icon = item.Icon;
                const active = activePage === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => selectPage(item.id)}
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
            </div>
          ))}
        </nav>

        {/* Active View Viewport */}
        <main className="flex-1 min-w-0 min-h-0 overflow-hidden bg-[#090D12] pb-16 md:pb-0">
          {activePage === 'workspace' && (
            <IntelligenceWorkstationView
              key={`${bundle.investigation.id}:${focusEntityId || ''}:${focusClaimId || ''}`}
              bundle={bundle}
              agents={agents}
              focusEntityId={focusEntityId}
              focusClaimId={focusClaimId}
              onOpenEvidence={(evId) => {
                setFocusEvidenceId(evId || null);
                setActivePage('evidence');
              }}
              onOpenWorkflow={() => setActivePage('workflow')}
              onOpenAgents={() => setActivePage('agents')}
            />
          )}

          {activePage === 'workflow' && (
            <WorkflowWorkspace
              key={`${bundle.investigation.id}:${preferredRunId || ''}`}
              bundle={bundle}
              initialSubTab={preferredWorkflowSubTab}
              initialRunId={preferredRunId}
              onRefreshBundle={refreshActiveBundle}
              onNavigateSettings={() => setActivePage('settings')}
            />
          )}

          {activePage === 'evidence' && (
            <EvidenceExplorerView
              key={`${bundle.investigation.id}:${focusEvidenceId || ''}`}
              bundle={bundle}
              initialEvidenceId={focusEvidenceId}
              onFocusEntity={(entId) => {
                setFocusEntityId(entId);
                setFocusClaimId(null);
                setActivePage('workspace');
              }}
              onFocusClaim={(claimId) => {
                setFocusClaimId(claimId);
                setFocusEntityId(null);
                setActivePage('workspace');
              }}
            />
          )}

          {activePage === 'connectors' && (
            <ConnectorManagerView
              connectors={initialConnectors}
              activeInvestigationId={bundle.investigation.id}
              onRefreshBundle={refreshActiveBundle}
            />
          )}

          {activePage === 'agents' && (
            <AgentControlCenterView
              key={bundle.investigation.id}
              bundle={bundle}
              agents={agents}
              onRefreshBundle={refreshActiveBundle}
              onNavigateSettings={() => setActivePage('settings')}
            />
          )}

          {activePage === 'analytics' && (
            <AnalyticsView analytics={analytics} bundle={bundle} />
          )}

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
              onCreateNew={() => setNewInvOpen(true)}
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

      {/* Mobile bottom navigation: all 9 pages stay reachable */}
      <nav
        aria-label="Navigasi Seluler"
        className="md:hidden fixed bottom-0 inset-x-0 z-40 border-t border-slate-800 bg-[#0C1118]/95 backdrop-blur supports-[backdrop-filter]:bg-[#0C1118]/80 no-print safe-area-bottom"
      >
        <div className="flex items-stretch">
          {primaryNav.map((item) => {
            const Icon = item.Icon;
            const active = activePage === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => selectPage(item.id)}
                aria-current={active ? 'page' : undefined}
                className={`flex-1 flex flex-col items-center justify-center gap-0.5 pt-2 pb-1.5 min-h-[56px] text-[10px] font-medium ${
                  active ? 'text-cyan-300' : 'text-slate-400'
                }`}
              >
                <Icon className={`w-5 h-5 ${active ? 'text-cyan-300' : 'text-slate-400'}`} />
                <span className="leading-none">{shortLabels[item.id] ?? item.label}</span>
              </button>
            );
          })}
          <button
            type="button"
            onClick={() => setMoreOpen(true)}
            aria-label="Halaman lainnya"
            aria-expanded={moreOpen}
            className={`flex-1 flex flex-col items-center justify-center gap-0.5 pt-2 pb-1.5 min-h-[56px] text-[10px] font-medium ${
              moreNav.some((i) => i.id === activePage) ? 'text-cyan-300' : 'text-slate-400'
            }`}
          >
            <Ellipsis className="w-5 h-5" />
            <span className="leading-none">Lainnya</span>
          </button>
        </div>
      </nav>

      {moreOpen && (
        <div
          className="md:hidden fixed inset-0 z-50 bg-black/70 flex items-end"
          role="dialog"
          aria-modal="true"
          aria-label="Halaman Lainnya"
          onClick={() => setMoreOpen(false)}
        >
          <div
            className="w-full bg-[#0E141C] border-t border-slate-700 rounded-t-2xl p-4 pb-6 space-y-3 max-h-[80vh] overflow-y-auto safe-area-bottom"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between">
              <div className="text-sm font-semibold text-slate-100">Halaman Lainnya</div>
              <button
                type="button"
                onClick={() => setMoreOpen(false)}
                aria-label="Tutup menu"
                className="p-1.5 rounded-md text-slate-400 hover:text-slate-100"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="grid grid-cols-2 gap-2">
              {moreNav.map((item) => {
                const Icon = item.Icon;
                const active = activePage === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => selectPage(item.id)}
                    className={`flex items-center gap-2 px-3 py-3 rounded-lg border text-xs font-medium min-h-[48px] ${
                      active
                        ? 'bg-[#162231] text-cyan-300 border-cyan-900/60'
                        : 'bg-[#121923] text-slate-300 border-slate-800'
                    }`}
                  >
                    <Icon className="w-4 h-4" />
                    <span>{item.label}</span>
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      )}

      {/* Cmd+K Command Palette & New Investigation Modal */}
      <CommandPaletteModal
        open={commandOpen}
        onClose={() => setCommandOpen(false)}
        bundle={bundle}
        onNavigate={(page) => setActivePage(page)}
        onFocusEntity={(entId) => {
          setFocusEntityId(entId);
          setFocusClaimId(null);
          setActivePage('workspace');
        }}
        onFocusClaim={(claimId) => {
          setFocusClaimId(claimId);
          setFocusEntityId(null);
          setActivePage('workspace');
        }}
        onOpenNewInvestigation={() => setNewInvOpen(true)}
      />

      <NewInvestigationModal
        open={newInvOpen}
        onClose={() => setNewInvOpen(false)}
        onCreateInvestigation={handleCreateInvestigation}
      />
    </div>
  );
}
