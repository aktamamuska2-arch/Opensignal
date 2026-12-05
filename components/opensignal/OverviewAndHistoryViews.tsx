'use client';

import React, { useState } from 'react';
import {
  ArrowRight,
  Bot,
  FolderOpen,
  GitBranch,
  Plus,
  Search,
  ShieldCheck,
  Trash2,
} from 'lucide-react';
import { ExecutionStateIndicator } from './StatusBadge';
import type { InvestigationBundle } from '@/lib/db/types';
import type { AgentConfigStatus, InvestigationRecord } from '@/lib/opensignal/types';
import type { DeterministicAnalyticsSummary } from '@/lib/opensignal/analytics';

export function IntelligenceOverviewView({
  bundle,
  analytics,
  agents,
  onCreateInvestigation,
  onOpenWorkspace,
  onOpenAgentCenter,
  onOpenSettings,
}: {
  bundle: InvestigationBundle;
  analytics: DeterministicAnalyticsSummary;
  agents: AgentConfigStatus[];
  onCreateInvestigation: (payload: {
    title: string;
    objective: string;
    scope: string[];
    template: 'domain_infra' | 'news_narrative' | 'software_cve' | 'blank';
    initialTarget: string;
  }) => Promise<void>;
  onOpenWorkspace: () => void;
  onOpenAgentCenter: () => void;
  onOpenSettings: () => void;
}) {
  const [title, setTitle] = useState('');
  const [objective, setObjective] = useState('');
  const [target, setTarget] = useState('');
  const [template, setTemplate] = useState<
    'domain_infra' | 'news_narrative' | 'software_cve' | 'blank'
  >('domain_infra');
  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!title.trim() || !objective.trim()) {
      setFormError('Judul dan objektif investigasi wajib diisi.');
      return;
    }
    setFormError(null);
    setSubmitting(true);
    try {
      await onCreateInvestigation({
        title: title.trim(),
        objective: objective.trim(),
        scope:
          template === 'domain_infra'
            ? ['DNS', 'RDAP', 'Arsip Wayback']
            : template === 'news_narrative'
              ? ['Berita GDELT', 'Narasi Media']
              : template === 'software_cve'
                ? ['Registri Paket', 'CVE OSV']
                : ['Umum'],
        template,
        initialTarget: target.trim() || 'example.org',
      });
      setTitle('');
      setObjective('');
      setTarget('');
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Gagal membuat investigasi.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="p-6 max-w-7xl mx-auto space-y-8 overflow-y-auto h-full">
      {/* Top Hero Workstation Banner + Create Investigation */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-stretch">
        <div className="lg:col-span-7 bg-[#101721] border border-slate-800 rounded-xl p-6 flex flex-col justify-between space-y-6">
          <div className="space-y-3">
            <div className="flex items-center gap-3 text-xs text-slate-400">
              <span>Ruang Kerja Intelijen Terbuka</span>
              <span aria-hidden="true">·</span>
              <span>{bundle.investigation.is_demo ? 'Data Contoh (Demo)' : 'Investigasi Aktif'}</span>
              <span aria-hidden="true">·</span>
              <ExecutionStateIndicator state={bundle.investigation.status} />
            </div>
            <h1 className="text-2xl md:text-3xl font-bold text-slate-100 leading-tight text-balance">
              {bundle.investigation.title}
            </h1>
            <p className="text-sm text-slate-300 leading-relaxed max-w-2xl">
              {bundle.investigation.objective}
            </p>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 pt-4 border-t border-slate-800">
            <div>
              <div className="text-xs text-slate-400">Dokumen Unik</div>
              <div className="text-xl font-semibold font-mono tabular-nums text-slate-100 mt-0.5">
                {analytics.counts.uniqueDocuments}
              </div>
            </div>
            <div>
              <div className="text-xs text-slate-400">Unit Bukti</div>
              <div className="text-xl font-semibold font-mono tabular-nums text-cyan-300 mt-0.5">
                {analytics.counts.totalObservations}
              </div>
            </div>
            <div>
              <div className="text-xs text-slate-400">Entitas Graf</div>
              <div className="text-xl font-semibold font-mono tabular-nums text-teal-300 mt-0.5">
                {analytics.counts.totalEntities}
              </div>
            </div>
            <div>
              <div className="text-xs text-slate-400">Klaim Diaudit</div>
              <div className="text-xl font-semibold font-mono tabular-nums text-slate-100 mt-0.5">
                {analytics.counts.totalClaims}
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-3">
            <button
              type="button"
              onClick={onOpenWorkspace}
              className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-cyan-600 hover:bg-cyan-500 text-sm font-semibold text-white whitespace-nowrap"
            >
              <span>Buka Kanvas Investigasi</span>
              <ArrowRight className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={onOpenAgentCenter}
              className="inline-flex items-center gap-2 px-4 py-2 rounded-lg border border-slate-700 bg-[#151F2C] hover:bg-slate-800 text-sm font-medium text-slate-200 whitespace-nowrap"
            >
              <span>Pusat Kontrol 3 Agen Groq</span>
            </button>
          </div>
        </div>

        {/* Create New Investigation Card */}
        <form
          onSubmit={handleSubmit}
          className="lg:col-span-5 bg-[#101721] border border-slate-800 rounded-xl p-6 space-y-3.5 flex flex-col justify-between"
        >
          <div className="space-y-3">
            <div className="flex items-center justify-between">
              <h2 className="text-base font-semibold text-slate-100">
                Buat Investigasi Baru
              </h2>
              <span className="text-xs text-slate-400">Tersimpan ke SQLite</span>
            </div>

            {formError && (
              <div className="text-xs text-rose-300 bg-rose-950/40 border border-rose-900/60 rounded px-3 py-2">
                {formError}
              </div>
            )}

            <div className="space-y-1">
              <label htmlFor="new-inv-title" className="block text-xs text-slate-300">
                Judul Investigasi
              </label>
              <input
                id="new-inv-title"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="Mis. Audit Infrastruktur Domain cloudflare.com"
                className="w-full bg-[#151E2A] border border-slate-800 rounded px-3 py-2 text-xs text-slate-100 focus:outline-none focus:border-cyan-500"
              />
            </div>

            <div className="space-y-1">
              <label htmlFor="new-inv-obj" className="block text-xs text-slate-300">
                Objektif Riset
              </label>
              <textarea
                id="new-inv-obj"
                rows={2}
                value={objective}
                onChange={(e) => setObjective(e.target.value)}
                placeholder="Jelaskan target publik, pertanyaan riset, dan sumber yang ingin ditelusuri..."
                className="w-full bg-[#151E2A] border border-slate-800 rounded px-3 py-2 text-xs text-slate-100 focus:outline-none focus:border-cyan-500"
              />
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1">
                <label htmlFor="new-inv-tpl" className="block text-xs text-slate-300">
                  Templat Alur Kerja
                </label>
                <select
                  id="new-inv-tpl"
                  value={template}
                  onChange={(e) =>
                    setTemplate(
                      e.target.value as
                        | 'domain_infra'
                        | 'news_narrative'
                        | 'software_cve'
                        | 'blank'
                    )
                  }
                  className="w-full bg-[#151E2A] border border-slate-800 rounded px-2.5 py-2 text-xs text-slate-100"
                >
                  <option value="domain_infra">Infrastruktur Domain & Arsip</option>
                  <option value="news_narrative">Berita & Narasi (GDELT)</option>
                  <option value="software_cve">Paket & Kerentanan (OSV)</option>
                  <option value="blank">Kanvas Kosong</option>
                </select>
              </div>
              <div className="space-y-1">
                <label htmlFor="new-inv-target" className="block text-xs text-slate-300">
                  Target Awal (Domain / Topik)
                </label>
                <input
                  id="new-inv-target"
                  value={target}
                  onChange={(e) => setTarget(e.target.value)}
                  placeholder="example.org / lodash"
                  className="w-full bg-[#151E2A] border border-slate-800 rounded px-3 py-2 text-xs font-mono text-slate-100 focus:outline-none focus:border-cyan-500"
                />
              </div>
            </div>
          </div>

          <button
            type="submit"
            disabled={submitting}
            className="w-full inline-flex items-center justify-center gap-2 py-2 px-4 rounded-lg bg-teal-600 hover:bg-teal-500 text-xs font-semibold text-white disabled:opacity-50"
          >
            <Plus className="w-4 h-4" />
            <span>{submitting ? 'Membuat...' : 'Mulai Investigasi'}</span>
          </button>
        </form>
      </div>

      {/* Division of Labor: 3 Heterogeneous Groq APIs */}
      <div className="space-y-3">
        <div className="flex items-center justify-between">
          <div>
            <h2 className="text-base font-semibold text-slate-100">
              Arsitektur Pembagian Kerja 3 API Groq Heterogen
            </h2>
            <p className="text-xs text-slate-400">
              Setiap agen memiliki kunci API, pemilihan model, instruksi sistem, izin alat, dan skema keluaran terstruktur sendiri untuk mencegah bias konfirmasi.
            </p>
          </div>
          <button
            type="button"
            onClick={onOpenSettings}
            className="text-xs text-cyan-400 hover:text-cyan-300 whitespace-nowrap"
          >
            Kelola 3 Kunci API Groq →
          </button>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          {agents.map((ag) => {
            const Icon =
              ag.role === 'recon'
                ? Search
                : ag.role === 'analyst'
                  ? Bot
                  : ShieldCheck;
            return (
              <div
                key={ag.role}
                className="bg-[#101721] border border-slate-800 rounded-xl p-5 space-y-3"
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="flex items-center gap-2.5">
                    <div className="p-2 rounded-lg bg-[#16202D] text-cyan-400">
                      <Icon className="w-4 h-4" />
                    </div>
                    <div>
                      <div className="text-sm font-semibold text-slate-100">
                        {ag.label}
                      </div>
                      <div className="text-[11px] font-mono text-slate-400">
                        {ag.model}
                      </div>
                    </div>
                  </div>
                  <span
                    className={`text-[11px] font-mono ${
                      ag.connectionStatus === 'CONNECTED'
                        ? 'text-teal-400'
                        : ag.connectionStatus === 'MISSING'
                          ? 'text-amber-400'
                          : ag.connectionStatus === 'INVALID'
                            ? 'text-rose-400'
                            : 'text-sky-400'
                    }`}
                  >
                    {ag.connectionStatus}
                  </span>
                </div>

                <p className="text-xs text-slate-300 leading-relaxed">
                  {ag.responsibility}
                </p>

                <div className="pt-2 border-t border-slate-800/80 flex items-center justify-between text-[11px] font-mono text-slate-400">
                  <span>
                    {ag.role === 'recon'
                      ? 'GROQ_RECON_API_KEY (atau GROQ_API_KEY)'
                      : ag.role === 'analyst'
                        ? 'GROQ_ANALYST_API_KEY (atau GROQ_API_KEY)'
                        : 'GROQ_AUDITOR_API_KEY (atau GROQ_API_KEY)'}
                  </span>
                  <span>{ag.maskedKey || 'Belum diatur'}</span>
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}

export function InvestigationHistoryView({
  investigations,
  activeId,
  onSelect,
  onDelete,
}: {
  investigations: InvestigationRecord[];
  activeId: string;
  onSelect: (id: string) => void;
  onDelete: (id: string) => Promise<void>;
}) {
  return (
    <div className="p-6 max-w-6xl mx-auto space-y-5 h-full overflow-y-auto">
      <div>
        <h1 className="text-xl font-bold text-slate-100">Riwayat Investigasi</h1>
        <p className="text-xs text-slate-400 mt-1">
          Seluruh investigasi, graf alur kerja, dokumen, dan jejak bukti tersimpan persisten di SQLite.
        </p>
      </div>

      <div className="border border-slate-800 rounded-xl bg-[#101721] overflow-hidden">
        <table className="w-full text-left border-collapse text-xs">
          <thead>
            <tr className="border-b border-slate-800 bg-[#141D28] text-slate-400">
              <th className="py-2.5 px-4 font-medium">Judul Investigasi</th>
              <th className="py-2.5 px-4 font-medium">Tipe Data</th>
              <th className="py-2.5 px-4 font-medium">Status</th>
              <th className="py-2.5 px-4 font-medium">Simpul</th>
              <th className="py-2.5 px-4 font-medium">Diperbarui</th>
              <th className="py-2.5 px-4 font-medium text-right">Aksi</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-800/70">
            {investigations.map((inv) => (
              <tr
                key={inv.id}
                className={`hover:bg-[#141D29] ${
                  inv.id === activeId ? 'bg-[#13202E]' : ''
                }`}
              >
                <td className="py-3 px-4">
                  <div className="font-semibold text-slate-100">{inv.title}</div>
                  <div className="text-[11px] text-slate-400 truncate max-w-md">
                    {inv.objective}
                  </div>
                </td>
                <td className="py-3 px-4 font-mono text-[11px]">
                  <span className={inv.is_demo ? 'text-amber-300' : 'text-teal-300'}>
                    {inv.is_demo ? 'Data Contoh (Demo)' : 'Investigasi Nyata'}
                  </span>
                </td>
                <td className="py-3 px-4">
                  <ExecutionStateIndicator state={inv.status} />
                </td>
                <td className="py-3 px-4 font-mono tabular-nums text-slate-300">
                  {inv.workflow_nodes.length}
                </td>
                <td className="py-3 px-4 font-mono tabular-nums text-slate-400">
                  {inv.updated_at.slice(0, 16).replace('T', ' ')}
                </td>
                <td className="py-3 px-4 text-right space-x-2">
                  <button
                    type="button"
                    onClick={() => onSelect(inv.id)}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-cyan-800 bg-cyan-950/30 text-cyan-300 hover:bg-cyan-900/40"
                  >
                    <FolderOpen className="w-3.5 h-3.5" />
                    <span>{inv.id === activeId ? 'Aktif' : 'Buka'}</span>
                  </button>
                  {investigations.length > 1 && (
                    <button
                      type="button"
                      aria-label={`Hapus ${inv.title}`}
                      onClick={() => onDelete(inv.id)}
                      className="inline-flex items-center p-1.5 rounded border border-slate-800 text-slate-400 hover:text-rose-400"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

export function WorkflowQuickNavIcon() {
  return <GitBranch className="w-4 h-4" />;
}
