'use client';

import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  Database,
  Loader2,
  PauseCircle,
  XCircle,
} from 'lucide-react';
import type { ExecutionState } from '@/lib/opensignal/types';

export function ExecutionStateIndicator({
  state,
  compact = false,
}: {
  state: ExecutionState | 'PAUSED' | 'CANCELLED';
  compact?: boolean;
}) {
  const map: Record<
    string,
    { label: string; color: string; Icon: typeof Clock; spin?: boolean }
  > = {
    IDLE: { label: 'Siaga', color: 'text-slate-400', Icon: Clock },
    QUEUED: { label: 'Antre', color: 'text-sky-400', Icon: Clock },
    RUNNING: { label: 'Berjalan', color: 'text-cyan-400', Icon: Loader2, spin: true },
    COMPLETED: { label: 'Selesai', color: 'text-teal-400', Icon: CheckCircle2 },
    FAILED: { label: 'Gagal', color: 'text-rose-400', Icon: XCircle },
    PARTIALLY_COMPLETED: {
      label: 'Parsial',
      color: 'text-amber-400',
      Icon: AlertTriangle,
    },
    RATE_LIMITED: { label: 'Batas Laju', color: 'text-amber-400', Icon: AlertTriangle },
    CACHED: { label: 'Cache', color: 'text-cyan-300', Icon: Database },
    AWAITING_APPROVAL: {
      label: 'Menunggu Persetujuan',
      color: 'text-amber-300',
      Icon: PauseCircle,
    },
    SKIPPED: { label: 'Dilewati', color: 'text-slate-500', Icon: Clock },
    PAUSED: { label: 'Dijeda', color: 'text-amber-400', Icon: PauseCircle },
    CANCELLED: { label: 'Dibatalkan', color: 'text-slate-400', Icon: XCircle },
  };

  const info = map[state] || map.IDLE;
  const Icon = info.Icon;

  return (
    <span
      className={`inline-flex items-center gap-1.5 text-xs font-medium whitespace-nowrap shrink-0 ${info.color}`}
    >
      <Icon className={`w-3.5 h-3.5 ${info.spin ? 'animate-spin' : ''}`} />
      {!compact && <span>{info.label}</span>}
      {compact && <span className="font-mono text-[11px]">{state}</span>}
    </span>
  );
}

export function EpistemicLabelText({ label }: { label: string }) {
  const map: Record<string, { text: string; cls: string }> = {
    FACT: { text: 'FACT', cls: 'text-teal-300 border-teal-800/70 bg-teal-950/40' },
    SOURCE_REPORTED_CLAIM: {
      text: 'SOURCE-REPORTED CLAIM',
      cls: 'text-cyan-300 border-cyan-800/70 bg-cyan-950/40',
    },
    ANALYTICAL_INTERPRETATION: {
      text: 'ANALYTICAL INTERPRETATION',
      cls: 'text-sky-300 border-sky-800/70 bg-sky-950/40',
    },
    HYPOTHESIS: {
      text: 'HYPOTHESIS',
      cls: 'text-amber-300 border-amber-800/70 bg-amber-950/40',
    },
    UNVERIFIED: {
      text: 'UNVERIFIED',
      cls: 'text-slate-300 border-slate-700 bg-slate-900',
    },
  };
  const item = map[label] || map.UNVERIFIED;
  return (
    <span
      className={`inline-block px-1.5 py-0.5 text-[10px] font-mono font-medium rounded border whitespace-nowrap ${item.cls}`}
    >
      {item.text}
    </span>
  );
}
