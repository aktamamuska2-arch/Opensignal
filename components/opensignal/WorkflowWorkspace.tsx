'use client';

import React, { useState } from 'react';
import { Activity, History, PenTool } from 'lucide-react';
import { DesignCanvas } from './DesignCanvas';
import { LiveInvestigationCanvas } from './LiveInvestigationCanvas';
import { ReplayView } from './ReplayView';
import type { InvestigationBundle } from '@/lib/db/types';

export type WorkspaceSubTab = 'design' | 'live' | 'replay';

interface WorkflowWorkspaceProps {
  bundle: InvestigationBundle;
  initialSubTab?: WorkspaceSubTab;
  initialRunId?: string | null;
  onRefreshBundle: () => Promise<void>;
  onNavigateSettings: () => void;
}

export function WorkflowWorkspace({
  bundle,
  initialSubTab = 'design',
  initialRunId = null,
  onRefreshBundle,
  onNavigateSettings,
}: WorkflowWorkspaceProps) {
  const [subTab, setSubTab] = useState<WorkspaceSubTab>(initialSubTab);
  const [activeRunId, setActiveRunId] = useState<string | null>(
    initialRunId ?? (bundle.runs ?? [])[0]?.id ?? null
  );

  return (
    <div className="h-full flex flex-col bg-[#090D12] overflow-hidden">
      {/* Dual Canvas + Replay Sub-Navigation */}
      <div className="min-h-10 px-2 md:px-4 py-1 border-b border-slate-800 bg-[#0B1017] flex items-center justify-between gap-2 shrink-0">
        <div className="flex items-center gap-1 overflow-x-auto no-scrollbar min-w-0">
          <button
            type="button"
            onClick={() => setSubTab('design')}
            className={`inline-flex items-center gap-1.5 px-2.5 md:px-3 py-1.5 md:py-1 rounded-md text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
              subTab === 'design'
                ? 'bg-[#172333] text-cyan-300 border border-cyan-900/60'
                : 'text-slate-400 hover:text-slate-200 border border-transparent'
            }`}
          >
            <PenTool className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">Kanvas Desain</span>
            <span className="sm:hidden">Desain</span>
          </button>

          <button
            type="button"
            onClick={() => setSubTab('live')}
            className={`inline-flex items-center gap-1.5 px-2.5 md:px-3 py-1.5 md:py-1 rounded-md text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
              subTab === 'live'
                ? 'bg-[#172333] text-cyan-300 border border-cyan-900/60'
                : 'text-slate-400 hover:text-slate-200 border border-transparent'
            }`}
          >
            <Activity className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">Eksekusi Langsung</span>
            <span className="sm:hidden">Eksekusi</span>
          </button>

          <button
            type="button"
            onClick={() => setSubTab('replay')}
            className={`inline-flex items-center gap-1.5 px-2.5 md:px-3 py-1.5 md:py-1 rounded-md text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
              subTab === 'replay'
                ? 'bg-[#172333] text-cyan-300 border border-cyan-900/60'
                : 'text-slate-400 hover:text-slate-200 border border-transparent'
            }`}
          >
            <History className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">Replay Kronologis</span>
            <span className="sm:hidden">Replay</span>
          </button>
        </div>

        <div className="hidden md:flex items-center gap-4 text-xs text-slate-400 tabular-nums">
          <span>{(bundle.versions ?? []).length} versi</span>
          <span>{(bundle.runs ?? []).length} eksekusi</span>
          <span>
            {(bundle.proposals ?? []).filter((p) => p.status === 'PENDING').length} usulan tertunda
          </span>
        </div>
      </div>

      <div className="flex-1 min-h-0 overflow-hidden">
        {subTab === 'design' && (
          <DesignCanvas
            key={`${bundle.investigation.id}:${bundle.investigation.active_version_id || 'draft'}`}
            bundle={bundle}
            onRefreshBundle={onRefreshBundle}
            onNavigateSettings={onNavigateSettings}
            onOpenLiveRun={(runId) => {
              if (runId) setActiveRunId(runId);
              setSubTab('live');
            }}
          />
        )}

        {subTab === 'live' && (
          <LiveInvestigationCanvas
            bundle={bundle}
            activeRunId={activeRunId}
            onSelectRunId={setActiveRunId}
            onRefreshBundle={onRefreshBundle}
            onOpenDesign={() => setSubTab('design')}
            onOpenReplay={(runId) => {
              setActiveRunId(runId);
              setSubTab('replay');
            }}
          />
        )}

        {subTab === 'replay' && (
          <ReplayView
            bundle={bundle}
            selectedRunId={activeRunId}
            onSelectRunId={(runId) => setActiveRunId(runId)}
            onForkedRun={(newRunId) => {
              setActiveRunId(newRunId);
              setSubTab('live');
            }}
            onRefreshBundle={onRefreshBundle}
          />
        )}
      </div>
    </div>
  );
}
