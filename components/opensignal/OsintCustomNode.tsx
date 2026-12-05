'use client';

import { Handle, Position, type NodeProps } from '@xyflow/react';
import {
  Bot,
  Cpu,
  Database,
  Globe,
  HardDrive,
  Search,
  ShieldAlert,
  ShieldCheck,
} from 'lucide-react';
import { NODE_LIBRARY_MAP } from '@/lib/opensignal/node-library';
import { ExecutionStateIndicator } from './StatusBadge';
import type { WorkflowNodeData } from '@/lib/opensignal/types';

export function OsintCustomNode({
  data,
  selected,
}: NodeProps & { data: WorkflowNodeData }) {
  const meta = NODE_LIBRARY_MAP.get(data.nodeType);
  const inputPorts = meta?.inputPorts ?? [{ id: 'in', label: 'Masukan', dataType: 'any' }];
  const outputPorts = meta?.outputPorts ?? [];

  const categoryColor: Record<string, string> = {
    acquisition: 'text-cyan-400',
    processing: 'text-sky-400',
    intelligence: 'text-teal-400',
    storage: 'text-slate-300',
  };

  const categoryLabel: Record<string, string> = {
    acquisition: 'Akuisisi',
    processing: 'Pemrosesan',
    intelligence: 'Intelijen',
    storage: 'Penyimpanan',
  };

  const Icon =
    data.agentRole === 'recon'
      ? Search
      : data.agentRole === 'analyst'
        ? Bot
        : data.agentRole === 'auditor'
          ? ShieldCheck
          : data.category === 'acquisition'
            ? Globe
            : data.category === 'processing'
              ? Cpu
              : data.category === 'storage'
                ? HardDrive
                : data.nodeType === 'acq_vuln'
                  ? ShieldAlert
                  : Database;

  const isRunning = data.status === 'RUNNING';
  const borderClass = selected
    ? 'border-cyan-400 bg-[#151E2A]'
    : isRunning
      ? 'border-cyan-500/80 bg-[#131B26]'
      : data.status === 'FAILED'
        ? 'border-rose-500/60 bg-[#16141B]'
        : 'border-slate-800 bg-[#111822] hover:border-slate-700';

  return (
    <div
      className={`w-[260px] rounded-lg border transition-colors ${borderClass}`}
      data-testid={`workflow-node-${data.nodeType}`}
    >
      {inputPorts.map((port, idx) => (
        <Handle
          key={port.id}
          type="target"
          position={Position.Left}
          id={port.id}
          title={`${port.label} (${port.dataType})`}
          style={{
            top: `${Math.round(((idx + 1) / (inputPorts.length + 1)) * 100)}%`,
            background: '#06B6D4',
          }}
        />
      ))}

      <div className="px-3 py-2 border-b border-slate-800/80 flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <Icon className={`w-4 h-4 shrink-0 ${categoryColor[data.category] || 'text-cyan-400'}`} />
          <span className="text-[11px] font-medium text-slate-400 truncate">
            {categoryLabel[data.category] || data.category}
          </span>
        </div>
        <ExecutionStateIndicator state={data.status} compact />
      </div>

      <div className="px-3 py-2.5 space-y-1.5">
        <div className="text-sm font-semibold text-slate-100 leading-snug truncate">
          {data.label}
        </div>

        {data.provenanceSource && (
          <div className="text-[11px] font-mono text-slate-400 truncate">
            {data.provenanceSource}
            {data.executionMs !== undefined ? ` · ${data.executionMs}ms` : ''}
          </div>
        )}

        {data.lastError ? (
          <div className="text-[11px] text-rose-300 bg-rose-950/40 border border-rose-900/50 rounded px-2 py-1 line-clamp-2">
            {data.lastError}
          </div>
        ) : data.lastOutputPreview ? (
          <div className="text-[11px] text-slate-300 bg-[#0B1017] border border-slate-800/80 rounded px-2 py-1 line-clamp-2">
            {data.lastOutputPreview}
          </div>
        ) : (
          <div className="text-[11px] text-slate-500 line-clamp-1">
            {meta?.description || 'Siap dieksekusi'}
          </div>
        )}
      </div>

      {outputPorts.map((port, idx) => (
        <Handle
          key={port.id}
          type="source"
          position={Position.Right}
          id={port.id}
          title={`${port.label} (${port.dataType})`}
          style={{
            top: `${Math.round(((idx + 1) / (outputPorts.length + 1)) * 100)}%`,
            background: '#14B8A6',
          }}
        />
      ))}
    </div>
  );
}
