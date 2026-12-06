'use client';

import { Handle, Position, useViewport, type NodeProps } from '@xyflow/react';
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
import { AGENT_IDENTITIES } from '@/lib/opensignal/labels';
import { ExecutionStateIndicator } from './StatusBadge';
import type { WorkflowNodeData } from '@/lib/opensignal/types';

function NodeRoleIcon({
  data,
  accentHex,
}: {
  data: WorkflowNodeData;
  accentHex: string;
}) {
  const style = { color: accentHex };
  if (data.agentRole === 'recon') return <Search className="w-4 h-4 shrink-0" style={style} />;
  if (data.agentRole === 'analyst') return <Bot className="w-4 h-4 shrink-0" style={style} />;
  if (data.agentRole === 'auditor') return <ShieldCheck className="w-4 h-4 shrink-0" style={style} />;
  if (data.category === 'acquisition') return <Globe className="w-4 h-4 shrink-0" style={style} />;
  if (data.category === 'processing') return <Cpu className="w-4 h-4 shrink-0" style={style} />;
  if (data.category === 'storage') return <HardDrive className="w-4 h-4 shrink-0" style={style} />;
  if (data.nodeType === 'acq_vuln') return <ShieldAlert className="w-4 h-4 shrink-0" style={style} />;
  return <Database className="w-4 h-4 shrink-0" style={style} />;
}

export function OsintCustomNode({
  data,
  selected,
}: NodeProps & { data: WorkflowNodeData }) {
  const { zoom } = useViewport();
  const isCompactZoom = zoom < 0.65;

  const meta = NODE_LIBRARY_MAP.get(data.nodeType);
  const inputPorts = meta?.inputPorts ?? [{ id: 'in', label: 'Masukan', dataType: 'any' }];
  const outputPorts = meta?.outputPorts ?? [];

  const agentIdentity = data.agentRole ? AGENT_IDENTITIES[data.agentRole] : null;

  const categoryColor: Record<string, string> = {
    acquisition: '#14B8A6',
    processing: '#38BDF8',
    intelligence: '#A78BFA',
    storage: '#94A3B8',
  };

  const accentHex = agentIdentity?.hex ?? categoryColor[data.category] ?? '#06B6D4';

  const categoryLabel: Record<string, string> = {
    acquisition: 'Akuisisi',
    processing: 'Pemrosesan',
    intelligence: agentIdentity ? agentIdentity.shortName : 'Intelijen',
    storage: 'Penyimpanan',
  };

  const isRunning = data.status === 'RUNNING';
  const borderClass = selected
    ? 'border-cyan-400 bg-[#151F2B]'
    : isRunning
      ? 'border-cyan-500/80 bg-[#131C28]'
      : data.status === 'FAILED'
        ? 'border-rose-500/70 bg-[#171219]'
        : 'border-slate-800 bg-[#101721] hover:border-slate-700';

  const statusBarHex =
    data.status === 'COMPLETED' || data.status === 'CACHED'
      ? '#10B981'
      : data.status === 'RUNNING'
        ? '#06B6D4'
        : data.status === 'FAILED'
          ? '#F43F5E'
          : data.status === 'AWAITING_APPROVAL' || data.status === 'PARTIALLY_COMPLETED'
            ? '#F59E0B'
            : '#334155';

  return (
    <div
      className={`w-[228px] rounded-lg border transition-colors ${borderClass}`}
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

      {isCompactZoom ? (
        <div className="p-3 space-y-2">
          <div className="flex items-center gap-2">
            <NodeRoleIcon data={data} accentHex={accentHex} />
            <span className="text-sm font-semibold text-slate-100 truncate">{data.label}</span>
          </div>
          <div
            className="h-1 w-full rounded-full"
            style={{ backgroundColor: statusBarHex }}
          />
        </div>
      ) : (
        <>
          <div className="px-3 py-2 border-b border-slate-800/80 flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <NodeRoleIcon data={data} accentHex={accentHex} />
              <span className="text-[11px] font-medium text-slate-400 truncate">
                {categoryLabel[data.category] || data.category}
              </span>
            </div>
            <ExecutionStateIndicator state={data.status} compact />
          </div>

          <div className="px-3 py-2.5 space-y-1.5">
            <div className="text-[13px] font-semibold text-slate-100 leading-snug truncate">
              {data.label}
            </div>

            {data.provenanceSource && (
              <div className="text-[11px] text-slate-400 truncate tabular-nums">
                {data.provenanceSource}
                {data.executionMs !== undefined ? ` · ${data.executionMs} ms` : ''}
              </div>
            )}

            {data.lastError ? (
              <div className="text-[11px] text-rose-300 line-clamp-2 pt-0.5">
                {data.lastError}
              </div>
            ) : data.lastOutputPreview ? (
              <div className="text-[11px] text-slate-300 line-clamp-2 pt-0.5">
                {data.lastOutputPreview}
              </div>
            ) : (
              <div className="text-[11px] text-slate-500 line-clamp-1">
                {meta?.description || 'Siap dieksekusi'}
              </div>
            )}
          </div>
        </>
      )}

      {outputPorts.map((port, idx) => (
        <Handle
          key={port.id}
          type="source"
          position={Position.Right}
          id={port.id}
          title={`${port.label} (${port.dataType})`}
          style={{
            top: `${Math.round(((idx + 1) / (outputPorts.length + 1)) * 100)}%`,
            background: accentHex,
          }}
        />
      ))}
    </div>
  );
}
