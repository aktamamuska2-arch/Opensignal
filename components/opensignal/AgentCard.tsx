'use client';

import React, { useState } from 'react';
import {
  Bot,
  ChevronDown,
  ChevronUp,
  KeyRound,
  Search,
  ShieldCheck,
} from 'lucide-react';
import {
  AGENT_CONNECTION_LABELS,
  AGENT_IDENTITIES,
  formatTimestamp,
} from '@/lib/opensignal/labels';
import { ExecutionStateIndicator } from './StatusBadge';
import type {
  AgentConfigStatus,
  AgentRole,
  AgentRunRecord,
  GroqModelInfo,
} from '@/lib/opensignal/types';

interface BaseAgentCardProps {
  agent: AgentConfigStatus;
}

interface SummaryAgentCardProps extends BaseAgentCardProps {
  variant: 'summary';
  latestRun?: AgentRunRecord;
  sessionTokens: number;
}

interface ConfigAgentCardProps extends BaseAgentCardProps {
  variant: 'config';
  apiKey: string;
  model: string;
  maxTokensBudget: number;
  models: GroqModelInfo[];
  modelSource: 'live_groq_api' | 'catalog_fallback';
  testing: boolean;
  testMessage?: string | null;
  onChangeApiKey: (val: string) => void;
  onChangeModel: (val: string) => void;
  onChangeBudget: (val: number) => void;
  onTest: () => void;
}

export type AgentCardProps = SummaryAgentCardProps | ConfigAgentCardProps;

const KEY_SOURCE_LABELS: Record<AgentConfigStatus['keySource'], string> = {
  env: 'Variabel server',
  runtime: 'Kunci khusus tersimpan',
  shared_fallback: 'Kunci cadangan bersama',
  missing: 'Belum terpasang',
};

function AgentRoleIcon({ role }: { role: AgentRole }) {
  if (role === 'recon') return <Search className="w-4 h-4" />;
  if (role === 'analyst') return <Bot className="w-4 h-4" />;
  return <ShieldCheck className="w-4 h-4" />;
}

export function AgentCard(props: AgentCardProps) {
  const { agent } = props;
  const identity = AGENT_IDENTITIES[agent.role];
  const [jsonExpanded, setJsonExpanded] = useState(false);

  const connectionStatusKey =
    agent.connectionStatus === 'UNTESTED'
      ? agent.configured
        ? 'CONNECTED'
        : 'MISSING'
      : agent.connectionStatus;
  const connectionLabel =
    AGENT_CONNECTION_LABELS[
      connectionStatusKey === 'CONNECTED' && agent.keySource === 'shared_fallback'
        ? 'FALLBACK'
        : (connectionStatusKey as 'CONNECTED' | 'MISSING' | 'INVALID' | 'FALLBACK')
    ] || 'Belum diatur';

  const statusColor =
    connectionStatusKey === 'CONNECTED'
      ? 'text-emerald-400'
      : connectionStatusKey === 'MISSING'
        ? 'text-amber-400'
        : 'text-rose-400';

  const statusDot =
    connectionStatusKey === 'CONNECTED'
      ? 'bg-emerald-400'
      : connectionStatusKey === 'MISSING'
        ? 'bg-amber-400'
        : 'bg-rose-400';

  if (props.variant === 'summary') {
    const { latestRun, sessionTokens } = props;
    const formattedJson = latestRun?.output_json
      ? JSON.stringify(latestRun.output_json, null, 2)
      : null;

    return (
      <div className="bg-[var(--os-surface)] border border-[var(--os-border)] rounded-xl p-5 flex flex-col justify-between gap-4">
        <div className="space-y-3.5">
          {/* Header with distinct agent identity */}
          <div className="flex items-start justify-between gap-3">
            <div className="flex items-center gap-2.5 min-w-0">
              <div
                className="w-8 h-8 rounded-lg flex items-center justify-center shrink-0 border"
                style={{
                  backgroundColor: `${identity.hex}14`,
                  borderColor: `${identity.hex}44`,
                  color: identity.hex,
                }}
              >
                <AgentRoleIcon role={agent.role} />
              </div>
              <div className="min-w-0">
                <div className="text-sm font-semibold text-slate-100 truncate">
                  {identity.title}
                </div>
                <div className="text-xs font-mono text-slate-400 truncate">{agent.model}</div>
              </div>
            </div>

            <span className={`inline-flex items-center gap-1.5 text-xs font-medium shrink-0 ${statusColor}`}>
              <span className={`w-1.5 h-1.5 rounded-full ${statusDot}`} />
              <span>{connectionLabel}</span>
            </span>
          </div>

          <p className="text-xs text-slate-300 leading-relaxed">{identity.permissionSummary}</p>

          {/* Clean single-elevation key-value table (no nested card inside card) */}
          <div className="divide-y divide-slate-800/70 border-t border-b border-slate-800/80 text-xs">
            <div className="py-2 flex items-center justify-between gap-2">
              <span className="text-slate-400">Eksekusi terakhir</span>
              <ExecutionStateIndicator state={latestRun?.execution_status || 'IDLE'} />
            </div>
            <div className="py-2 flex items-center justify-between gap-2">
              <span className="text-slate-400">Token sesi</span>
              <span className="font-mono tabular-nums text-slate-200">
                {sessionTokens.toLocaleString('id-ID')} token
              </span>
            </div>
            <div className="py-2 flex items-center justify-between gap-2">
              <span className="text-slate-400">Sumber kunci</span>
              <span className="text-slate-300">{KEY_SOURCE_LABELS[agent.keySource]}</span>
            </div>
            {latestRun?.end_time && (
              <div className="py-2 flex items-center justify-between gap-2">
                <span className="text-slate-400">Selesai pada</span>
                <span className="text-slate-300 tabular-nums">
                  {formatTimestamp(latestRun.end_time)}
                </span>
              </div>
            )}
          </div>

          {latestRun?.output_reference && (
            <div className="text-xs text-slate-300 leading-relaxed">
              <span className="text-slate-400">Ringkasan keluaran: </span>
              <span>{latestRun.output_reference}</span>
            </div>
          )}

          {latestRun?.error_message && (
            <div className="text-xs text-rose-300 bg-rose-950/30 border border-rose-900/50 rounded-lg px-3 py-2">
              {latestRun.error_message}
            </div>
          )}

          {formattedJson && (
            <div className="space-y-1.5">
              <div className="flex items-center justify-between">
                <span className="text-xs font-medium text-slate-400">
                  Keluaran terstruktur
                </span>
                <button
                  type="button"
                  onClick={() => setJsonExpanded((v) => !v)}
                  className="inline-flex items-center gap-1 text-xs text-cyan-400 hover:text-cyan-300"
                >
                  <span>{jsonExpanded ? 'Ringkas' : 'Perluas penuh'}</span>
                  {jsonExpanded ? (
                    <ChevronUp className="w-3.5 h-3.5" />
                  ) : (
                    <ChevronDown className="w-3.5 h-3.5" />
                  )}
                </button>
              </div>
              <pre
                className={`text-[11px] font-mono text-slate-300 bg-[#090D12] border border-slate-800/80 rounded-lg p-3 whitespace-pre-wrap break-words overflow-y-auto ${
                  jsonExpanded ? 'max-h-96' : 'max-h-36'
                }`}
              >
                {formattedJson}
              </pre>
            </div>
          )}
        </div>
      </div>
    );
  }

  // Config variant for SettingsView
  const {
    apiKey,
    model,
    maxTokensBudget,
    models,
    modelSource,
    testing,
    testMessage,
    onChangeApiKey,
    onChangeModel,
    onChangeBudget,
    onTest,
  } = props;

  const selectedModelMeta = models.find((m) => m.id === model);
  const role = agent.role;

  return (
    <div className="bg-[var(--os-surface)] border border-[var(--os-border)] rounded-xl p-5 flex flex-col justify-between gap-4">
      <div className="space-y-4">
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <div
              className="w-8 h-8 rounded-lg flex items-center justify-center shrink-0 border"
              style={{
                backgroundColor: `${identity.hex}14`,
                borderColor: `${identity.hex}44`,
                color: identity.hex,
              }}
            >
              <AgentRoleIcon role={agent.role} />
            </div>
            <div className="min-w-0">
              <div className="text-sm font-semibold text-slate-100">{identity.title}</div>
              <div className="text-xs text-slate-400">{KEY_SOURCE_LABELS[agent.keySource]}</div>
            </div>
          </div>

          <span className={`inline-flex items-center gap-1.5 text-xs font-medium shrink-0 ${statusColor}`}>
            <span className={`w-1.5 h-1.5 rounded-full ${statusDot}`} />
            <span>{connectionLabel}</span>
          </span>
        </div>

        <p className="text-xs text-slate-400 leading-relaxed">{identity.permissionSummary}</p>

        <div className="space-y-1.5">
          <label htmlFor={`key-${role}`} className="block text-xs font-medium text-slate-300">
            Kunci API Groq (opsional)
          </label>
          <div className="relative">
            <KeyRound className="w-3.5 h-3.5 text-slate-500 absolute left-2.5 top-2.5" />
            <input
              id={`key-${role}`}
              type="password"
              autoComplete="off"
              value={apiKey}
              onChange={(e) => onChangeApiKey(e.target.value)}
              placeholder={
                agent.maskedKey
                  ? `Tersimpan (${agent.maskedKey}) — isi untuk mengganti`
                  : 'Masukkan kunci gsk_...'
              }
              className="w-full bg-[#141D28] border border-slate-800 rounded-lg pl-8 pr-3 py-2 text-xs text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-cyan-500"
            />
          </div>
        </div>

        <div className="space-y-1.5">
          <label htmlFor={`model-${role}`} className="block text-xs font-medium text-slate-300">
            Model ({modelSource === 'live_groq_api' ? 'Katalog aktif Groq' : 'Katalog referensi'})
          </label>
          <select
            id={`model-${role}`}
            value={model}
            onChange={(e) => onChangeModel(e.target.value)}
            className="w-full bg-[#141D28] border border-slate-800 rounded-lg px-2.5 py-2 text-xs font-mono text-slate-100 focus:outline-none focus:border-cyan-500"
          >
            {!models.some((m) => m.id === model) && <option value={model}>{model}</option>}
            {models.map((m) => (
              <option key={m.id} value={m.id}>
                {m.id}
              </option>
            ))}
          </select>

          {selectedModelMeta && (
            <div className="text-[11px] text-slate-400">
              Dukungan:{' '}
              {[
                selectedModelMeta.supportsToolCalling && 'Pemanggilan alat',
                selectedModelMeta.supportsJsonMode && 'Mode JSON',
                selectedModelMeta.supportsStructuredOutputs && 'Skema terstruktur',
              ]
                .filter(Boolean)
                .join(' · ') || 'Generasi teks'}
            </div>
          )}
        </div>

        <div className="space-y-1.5">
          <label htmlFor={`budget-${role}`} className="block text-xs font-medium text-slate-300">
            Batas token per panggilan
          </label>
          <input
            id={`budget-${role}`}
            type="number"
            min={256}
            max={32768}
            value={maxTokensBudget}
            onChange={(e) => onChangeBudget(Number(e.target.value))}
            className="w-full bg-[#141D28] border border-slate-800 rounded-lg px-2.5 py-2 text-xs font-mono tabular-nums text-slate-100 focus:outline-none focus:border-cyan-500"
          />
        </div>
      </div>

      <div className="space-y-2 pt-3 border-t border-slate-800/80">
        <button
          type="button"
          disabled={testing}
          onClick={onTest}
          className="w-full py-2 px-3 rounded-lg border border-slate-700 bg-[#141D28] text-xs font-medium text-slate-200 hover:border-cyan-500/60 hover:text-white disabled:opacity-40 transition-colors"
        >
          {testing ? 'Menguji koneksi...' : 'Uji koneksi agen'}
        </button>
        {(testMessage || agent.lastError) && (
          <div className="text-xs text-slate-300 break-words">
            {testMessage || agent.lastError}
          </div>
        )}
      </div>
    </div>
  );
}
