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
import {
  EPISTEMIC_CLAIM_LABELS,
  VERIFICATION_STATUS_LABELS,
} from '@/lib/opensignal/labels';
import type {
  EpistemicLabel,
  ExecutionState,
  VerificationStatus,
} from '@/lib/opensignal/types';

export function ExecutionStateIndicator({
  state,
  compact = false,
}: {
  state: ExecutionState | 'PAUSED' | 'CANCELLED';
  compact?: boolean;
}) {
  const map: Record<
    string,
    { label: string; shortLabel: string; color: string; dotColor: string; Icon: typeof Clock; spin?: boolean }
  > = {
    IDLE: { label: 'Siaga', shortLabel: 'Siaga', color: 'text-slate-400', dotColor: 'bg-slate-500', Icon: Clock },
    QUEUED: { label: 'Antre', shortLabel: 'Antre', color: 'text-sky-400', dotColor: 'bg-sky-400', Icon: Clock },
    RUNNING: {
      label: 'Berjalan',
      shortLabel: 'Berjalan',
      color: 'text-cyan-400',
      dotColor: 'bg-cyan-400',
      Icon: Loader2,
      spin: true,
    },
    COMPLETED: { label: 'Selesai', shortLabel: 'Selesai', color: 'text-emerald-400', dotColor: 'bg-emerald-400', Icon: CheckCircle2 },
    FAILED: { label: 'Gagal', shortLabel: 'Gagal', color: 'text-rose-400', dotColor: 'bg-rose-400', Icon: XCircle },
    PARTIALLY_COMPLETED: {
      label: 'Parsial',
      shortLabel: 'Parsial',
      color: 'text-amber-400',
      dotColor: 'bg-amber-400',
      Icon: AlertTriangle,
    },
    RATE_LIMITED: { label: 'Batas laju', shortLabel: 'Terbatas', color: 'text-amber-400', dotColor: 'bg-amber-400', Icon: AlertTriangle },
    CACHED: { label: 'Cache', shortLabel: 'Cache', color: 'text-teal-300', dotColor: 'bg-teal-400', Icon: Database },
    AWAITING_APPROVAL: {
      label: 'Menunggu persetujuan',
      shortLabel: 'Menunggu',
      color: 'text-amber-300',
      dotColor: 'bg-amber-400',
      Icon: PauseCircle,
    },
    SKIPPED: { label: 'Dilewati', shortLabel: 'Dilewati', color: 'text-slate-500', dotColor: 'bg-slate-600', Icon: Clock },
    PAUSED: { label: 'Dijeda', shortLabel: 'Dijeda', color: 'text-amber-400', dotColor: 'bg-amber-400', Icon: PauseCircle },
    CANCELLED: { label: 'Dibatalkan', shortLabel: 'Batal', color: 'text-slate-400', dotColor: 'bg-slate-500', Icon: XCircle },
  };

  const info = map[state] || map.IDLE;
  const Icon = info.Icon;

  if (compact) {
    return (
      <span
        className={`inline-flex items-center gap-1.5 text-[11px] font-medium whitespace-nowrap shrink-0 ${info.color}`}
      >
        {info.spin ? (
          <Icon className="w-3 h-3 animate-spin" />
        ) : (
          <span className={`w-1.5 h-1.5 rounded-full ${info.dotColor}`} />
        )}
        <span>{info.shortLabel}</span>
      </span>
    );
  }

  return (
    <span
      className={`inline-flex items-center gap-1.5 text-xs font-medium whitespace-nowrap shrink-0 ${info.color}`}
    >
      <Icon className={`w-3.5 h-3.5 ${info.spin ? 'animate-spin' : ''}`} />
      <span>{info.label}</span>
    </span>
  );
}

export function EpistemicLabelText({ label }: { label: string }) {
  const map: Record<string, { cls: string }> = {
    FACT: { cls: 'text-emerald-300 border-emerald-800/70 bg-emerald-950/40' },
    SOURCE_REPORTED_CLAIM: {
      cls: 'text-sky-300 border-sky-800/70 bg-sky-950/40',
    },
    ANALYTICAL_INTERPRETATION: {
      cls: 'text-violet-300 border-violet-800/70 bg-violet-950/40',
    },
    HYPOTHESIS: {
      cls: 'text-amber-300 border-amber-800/70 bg-amber-950/40',
    },
    UNVERIFIED: {
      cls: 'text-slate-300 border-slate-700 bg-slate-900',
    },
  };
  const item = map[label] || map.UNVERIFIED;
  const text =
    EPISTEMIC_CLAIM_LABELS[label as EpistemicLabel] || label.replace(/_/g, ' ');

  return (
    <span
      className={`inline-block px-1.5 py-0.5 text-[10px] font-semibold tracking-wide rounded border whitespace-nowrap ${item.cls}`}
    >
      {text}
    </span>
  );
}

export function VerificationStatusText({ status }: { status: string }) {
  const colorMap: Record<string, string> = {
    VERIFIED_WITH_EVIDENCE: 'text-emerald-300',
    SUPPORTED_BUT_INCOMPLETE: 'text-sky-300',
    CONFLICTING_EVIDENCE: 'text-amber-300',
    UNVERIFIED: 'text-slate-400',
    UNSUPPORTED: 'text-rose-300',
    REJECTED: 'text-rose-400',
  };
  const label =
    VERIFICATION_STATUS_LABELS[status as VerificationStatus] ||
    status.replace(/_/g, ' ').toLowerCase();
  return (
    <span className={`text-xs font-medium whitespace-nowrap ${colorMap[status] || 'text-slate-400'}`}>
      {label}
    </span>
  );
}
