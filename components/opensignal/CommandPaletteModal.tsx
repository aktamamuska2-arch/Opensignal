'use client';

import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  BarChart3,
  Bot,
  Database,
  FileText,
  History,
  Network,
  PlugZap,
  Plus,
  Search,
  Settings,
  ShieldCheck,
  Workflow,
  X,
} from 'lucide-react';
import { getEntityMeta } from '@/lib/opensignal/labels';
import type { InvestigationBundle } from '@/lib/db/types';
import type { WorkspacePageId } from './OpenSignalShell';

export interface CommandPaletteProps {
  open: boolean;
  onClose: () => void;
  bundle: InvestigationBundle;
  onNavigate: (page: WorkspacePageId) => void;
  onFocusEntity: (entityId: string) => void;
  onFocusClaim: (claimId: string) => void;
  onOpenNewInvestigation: () => void;
}

export function CommandPaletteModal({
  open,
  onClose,
  bundle,
  onNavigate,
  onFocusEntity,
  onFocusClaim,
  onOpenNewInvestigation,
}: CommandPaletteProps) {
  const [query, setQuery] = useState('');
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const timer = setTimeout(() => inputRef.current?.focus(), 20);
    return () => clearTimeout(timer);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  const navTargets: Array<{ id: WorkspacePageId; label: string; group: string; Icon: typeof Network }> =
    useMemo(
      () => [
        { id: 'workspace', label: 'Ruang Kerja Graf', group: 'Investigasi', Icon: Network },
        { id: 'workflow', label: 'Alur Kerja', group: 'Investigasi', Icon: Workflow },
        { id: 'evidence', label: 'Bukti & Klaim', group: 'Investigasi', Icon: Database },
        { id: 'analytics', label: 'Analitik', group: 'Investigasi', Icon: BarChart3 },
        { id: 'reports', label: 'Laporan', group: 'Investigasi', Icon: FileText },
        { id: 'connectors', label: 'Sumber Data', group: 'Sistem', Icon: PlugZap },
        { id: 'agents', label: '3 Agen Groq', group: 'Sistem', Icon: Bot },
        { id: 'history', label: 'Riwayat', group: 'Sistem', Icon: History },
        { id: 'settings', label: 'Pengaturan', group: 'Sistem', Icon: Settings },
      ],
      []
    );

  const q = query.trim().toLowerCase();

  const matchingNav = useMemo(
    () =>
      navTargets.filter(
        (n) => !q || n.label.toLowerCase().includes(q) || n.group.toLowerCase().includes(q)
      ),
    [navTargets, q]
  );

  const matchingEntities = useMemo(() => {
    const list = bundle.entities.filter((e) => {
      if (!q) return true;
      return (
        e.display_name.toLowerCase().includes(q) ||
        e.canonical_value.toLowerCase().includes(q) ||
        getEntityMeta(e.entity_type).label.toLowerCase().includes(q)
      );
    });
    return list.slice(0, q ? 12 : 6);
  }, [bundle.entities, q]);

  const matchingClaims = useMemo(() => {
    const list = bundle.claims.filter((c) => {
      if (!q) return true;
      return c.assertion.toLowerCase().includes(q) || c.id.toLowerCase().includes(q);
    });
    return list.slice(0, q ? 8 : 3);
  }, [bundle.claims, q]);

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 bg-black/70 flex items-start justify-center pt-[12vh] p-4"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label="Palet Perintah OpenSignal"
    >
      <div
        className="w-full max-w-xl bg-[#0E141C] border border-slate-700/80 rounded-xl shadow-2xl overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center gap-2.5 px-4 py-3 border-b border-slate-800">
          <Search className="w-4 h-4 text-cyan-400 shrink-0" />
          <input
            ref={inputRef}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Cari entitas, klaim, atau pindah halaman..."
            className="flex-1 bg-transparent text-sm text-slate-100 placeholder:text-slate-500 focus:outline-none"
          />
          <button
            type="button"
            onClick={onClose}
            aria-label="Tutup pencarian cepat"
            className="p-1 text-slate-400 hover:text-slate-100 rounded"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="max-h-[60vh] overflow-y-auto p-2 space-y-3">
          {/* Quick Actions */}
          <div>
            <div className="px-2.5 py-1 text-[11px] font-medium text-slate-500">Aksi Cepat</div>
            <button
              type="button"
              onClick={() => {
                onClose();
                onOpenNewInvestigation();
              }}
              className="w-full flex items-center justify-between px-3 py-2 rounded-lg text-xs text-slate-200 hover:bg-[#15202E] text-left"
            >
              <span className="inline-flex items-center gap-2">
                <Plus className="w-3.5 h-3.5 text-cyan-400" />
                <span>Buat Investigasi Baru</span>
              </span>
              <span className="text-[11px] text-slate-500">Modal</span>
            </button>
          </div>

          {/* Entities */}
          {matchingEntities.length > 0 && (
            <div>
              <div className="px-2.5 py-1 text-[11px] font-medium text-slate-500">
                Entitas di Graf ({bundle.entities.length})
              </div>
              <div className="space-y-0.5">
                {matchingEntities.map((ent) => {
                  const meta = getEntityMeta(ent.entity_type);
                  return (
                    <button
                      key={ent.id}
                      type="button"
                      onClick={() => {
                        onFocusEntity(ent.id);
                        onClose();
                      }}
                      className="w-full flex items-center justify-between gap-3 px-3 py-2 rounded-lg text-xs text-slate-200 hover:bg-[#15202E] text-left"
                    >
                      <span className="inline-flex items-center gap-2 min-w-0">
                        <span
                          className="w-2 h-2 rounded-full shrink-0"
                          style={{ backgroundColor: meta.hex }}
                        />
                        <span className="truncate">{ent.display_name}</span>
                      </span>
                      <span className="text-[11px] text-slate-400 shrink-0">{meta.label}</span>
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {/* Claims */}
          {matchingClaims.length > 0 && (
            <div>
              <div className="px-2.5 py-1 text-[11px] font-medium text-slate-500">
                Klaim Audit ({bundle.claims.length})
              </div>
              <div className="space-y-0.5">
                {matchingClaims.map((claim) => (
                  <button
                    key={claim.id}
                    type="button"
                    onClick={() => {
                      onFocusClaim(claim.id);
                      onClose();
                    }}
                    className="w-full flex items-center justify-between gap-3 px-3 py-2 rounded-lg text-xs text-slate-200 hover:bg-[#15202E] text-left"
                  >
                    <span className="inline-flex items-center gap-2 min-w-0">
                      <ShieldCheck className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                      <span className="truncate">{claim.assertion}</span>
                    </span>
                    <span className="text-[11px] font-mono tabular-nums text-slate-400 shrink-0">
                      {Math.round(claim.confidence * 100)}%
                    </span>
                  </button>
                ))}
              </div>
            </div>
          )}

          {/* Views */}
          {matchingNav.length > 0 && (
            <div>
              <div className="px-2.5 py-1 text-[11px] font-medium text-slate-500">Halaman</div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-0.5">
                {matchingNav.map((item) => {
                  const Icon = item.Icon;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => {
                        onNavigate(item.id);
                        onClose();
                      }}
                      className="flex items-center justify-between px-3 py-2 rounded-lg text-xs text-slate-300 hover:text-white hover:bg-[#15202E] text-left"
                    >
                      <span className="inline-flex items-center gap-2">
                        <Icon className="w-3.5 h-3.5 text-slate-400" />
                        <span>{item.label}</span>
                      </span>
                      <span className="text-[11px] text-slate-500">{item.group}</span>
                    </button>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

const PRESET_CONSTRAINTS = [
  'Fokus infrastruktur & DNS',
  'Hanya sumber pasif (tanpa fetch URL)',
  'Tanpa sumber berita',
  'Sertakan berita & narasi',
  'Fokus kerentanan CVE',
  'Fokus paket & rantai pasok',
];

export interface CreateInvestigationFormPayload {
  mode: 'ai_dynamic' | 'manual';
  title?: string;
  objective: string;
  constraints: string[];
  freeConstraintText?: string;
  autonomyMode: 'SUPERVISED' | 'SEMI_AUTONOMOUS' | 'AUTONOMOUS';
  autoStart: boolean;
  scope?: string[];
  template?: 'domain_infra' | 'news_narrative' | 'software_cve' | 'blank';
  initialTarget?: string;
}

export function NewInvestigationModal({
  open,
  onClose,
  onCreateInvestigation,
}: {
  open: boolean;
  onClose: () => void;
  onCreateInvestigation: (payload: CreateInvestigationFormPayload) => Promise<void>;
}) {
  const [objective, setObjective] = useState('');
  const [selectedConstraints, setSelectedConstraints] = useState<string[]>([]);
  const [freeConstraintText, setFreeConstraintText] = useState('');
  const [title, setTitle] = useState('');
  const [autonomyMode, setAutonomyMode] = useState<'SUPERVISED' | 'SEMI_AUTONOMOUS' | 'AUTONOMOUS'>(
    'SEMI_AUTONOMOUS'
  );
  const [autoStart, setAutoStart] = useState(true);

  // Advanced manual workflow fallback
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [manualMode, setManualMode] = useState(false);
  const [target, setTarget] = useState('');
  const [template, setTemplate] = useState<
    'domain_infra' | 'news_narrative' | 'software_cve' | 'blank'
  >('domain_infra');

  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  if (!open) return null;

  const toggleConstraint = (item: string) => {
    setSelectedConstraints((prev) =>
      prev.includes(item) ? prev.filter((c) => c !== item) : [...prev, item]
    );
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (objective.trim().length < 3) {
      setFormError('Objektif investigasi wajib diisi (minimal 3 karakter).');
      return;
    }
    if (manualMode && title.trim().length < 2) {
      setFormError('Pada mode manual, judul investigasi wajib diisi.');
      return;
    }

    setFormError(null);
    setSubmitting(true);
    try {
      await onCreateInvestigation(
        manualMode
          ? {
              mode: 'manual',
              title: title.trim(),
              objective: objective.trim(),
              constraints: selectedConstraints,
              freeConstraintText: freeConstraintText.trim() || undefined,
              autonomyMode,
              autoStart: false,
              scope:
                selectedConstraints.length > 0
                  ? selectedConstraints
                  : template === 'domain_infra'
                    ? ['DNS', 'RDAP', 'Arsip Wayback']
                    : template === 'news_narrative'
                      ? ['Berita GDELT', 'Narasi Media']
                      : template === 'software_cve'
                        ? ['Registri Paket', 'CVE OSV']
                        : ['Umum'],
              template,
              initialTarget: target.trim() || 'example.org',
            }
          : {
              mode: 'ai_dynamic',
              title: title.trim() || undefined,
              objective: objective.trim(),
              constraints: selectedConstraints,
              freeConstraintText: freeConstraintText.trim() || undefined,
              autonomyMode,
              autoStart,
            }
      );
      setTitle('');
      setObjective('');
      setSelectedConstraints([]);
      setFreeConstraintText('');
      setTarget('');
      setManualMode(false);
      setAdvancedOpen(false);
      onClose();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Gagal membuat investigasi.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-black/70 flex items-center justify-center p-4"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label="Buat Investigasi Dinamis Berbasis AI"
    >
      <form
        onSubmit={handleSubmit}
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-xl bg-[#0E141C] border border-slate-700/80 rounded-xl shadow-2xl overflow-hidden flex flex-col max-h-[90vh]"
      >
        <div className="px-5 py-3.5 border-b border-slate-800 flex items-center justify-between shrink-0">
          <div>
            <h2 className="text-sm font-semibold text-slate-100">
              {manualMode
                ? 'Investigasi Baru (Workflow Manual · Lanjutan)'
                : 'Investigasi Baru Berbasis Strategi AI'}
            </h2>
            <p className="text-[11px] text-slate-400 mt-0.5">
              {manualMode
                ? 'Mulai dari templat atau kanvas kosong untuk menyusun simpul manual.'
                : 'Masukkan objektif dan batasan. OpenSignal akan memilih sumber, menyusun workflow, dan beradaptasi otomatis.'}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Tutup modal"
            className="p-1 text-slate-400 hover:text-slate-100 rounded"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 space-y-4 overflow-y-auto">
          {formError && (
            <div className="text-xs text-rose-300 bg-rose-950/40 border border-rose-900/60 rounded-lg px-3 py-2">
              {formError}
            </div>
          )}

          <div className="space-y-1.5">
            <label htmlFor="modal-inv-obj" className="block text-xs font-medium text-slate-200">
              Objektif Investigasi <span className="text-cyan-400">*</span>
            </label>
            <textarea
              id="modal-inv-obj"
              rows={3}
              value={objective}
              onChange={(e) => setObjective(e.target.value)}
              placeholder="Contoh: Telusuri infrastruktur domain cloudflare.com, sertifikat TLS, IP/ASN terkait, serta kerentanan atau advisori keamanan terbaru."
              className="w-full bg-[#141D28] border border-slate-800 rounded-lg px-3 py-2 text-xs text-slate-100 focus:outline-none focus:border-cyan-500"
            />
          </div>

          <div className="space-y-2">
            <div className="text-xs font-medium text-slate-200">
              Batasan &amp; Cakupan Investigasi
            </div>
            <div className="flex flex-wrap gap-1.5">
              {PRESET_CONSTRAINTS.map((item) => {
                const active = selectedConstraints.includes(item);
                return (
                  <button
                    key={item}
                    type="button"
                    onClick={() => toggleConstraint(item)}
                    className={`px-2.5 py-1 rounded-md text-[11px] font-medium border transition-colors ${
                      active
                        ? 'bg-cyan-950/50 border-cyan-600/80 text-cyan-200'
                        : 'bg-[#141D28] border-slate-800 text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    {item}
                  </button>
                );
              })}
            </div>
            <input
              aria-label="Batasan tambahan bebas"
              value={freeConstraintText}
              onChange={(e) => setFreeConstraintText(e.target.value)}
              placeholder="Batasan tambahan (opsional, mis. hanya domain .org, jangan akses URL langsung)"
              className="w-full bg-[#141D28] border border-slate-800 rounded-lg px-3 py-2 text-xs text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-cyan-500"
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <label htmlFor="modal-inv-title" className="block text-xs font-medium text-slate-300">
                Judul investigasi {manualMode ? '*' : '(opsional)'}
              </label>
              <input
                id="modal-inv-title"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder={
                  manualMode
                    ? 'Mis. Audit Infrastruktur Manual'
                    : 'Otomatis dibuat oleh AI jika dikosongkan'
                }
                className="w-full bg-[#141D28] border border-slate-800 rounded-lg px-3 py-2 text-xs text-slate-100 focus:outline-none focus:border-cyan-500"
              />
            </div>

            <div className="space-y-1.5">
              <label htmlFor="modal-inv-autonomy" className="block text-xs font-medium text-slate-300">
                Mode otonomi cabang dinamis
              </label>
              <select
                id="modal-inv-autonomy"
                value={autonomyMode}
                onChange={(e) =>
                  setAutonomyMode(
                    e.target.value as 'SUPERVISED' | 'SEMI_AUTONOMOUS' | 'AUTONOMOUS'
                  )
                }
                className="w-full bg-[#141D28] border border-slate-800 rounded-lg px-2.5 py-2 text-xs text-slate-100 focus:outline-none focus:border-cyan-500"
              >
                <option value="SEMI_AUTONOMOUS">Semi-Otonom (rekomendasi)</option>
                <option value="SUPERVISED">Terawasi (minta persetujuan tiap cabang)</option>
                <option value="AUTONOMOUS">Otonom (perluasan cabang otomatis)</option>
              </select>
            </div>
          </div>

          {!manualMode && (
            <label className="flex items-center gap-2 text-xs text-slate-300 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={autoStart}
                onChange={(e) => setAutoStart(e.target.checked)}
                className="rounded border-slate-700 bg-[#141D28] text-cyan-500 focus:ring-cyan-500"
              />
              <span>Langsung jalankan eksekusi LangGraph setelah AI menyusun workflow</span>
            </label>
          )}

          {/* Advanced Manual Workflow Section (Collapsed by default) */}
          <div className="pt-2 border-t border-slate-800/80">
            <button
              type="button"
              onClick={() => setAdvancedOpen((v) => !v)}
              className="text-xs font-medium text-slate-400 hover:text-cyan-300 flex items-center justify-between w-full py-1"
            >
              <span>Opsi Lanjutan: Workflow Manual / Templat Statis</span>
              <span className="text-[11px] font-mono">{advancedOpen ? 'Tutup ▲' : 'Buka ▼'}</span>
            </button>

            {advancedOpen && (
              <div className="mt-2.5 p-3 rounded-lg border border-slate-800 bg-[#0B1017] space-y-3">
                <label className="flex items-center gap-2 text-xs text-slate-200 cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={manualMode}
                    onChange={(e) => setManualMode(e.target.checked)}
                    className="rounded border-slate-700 bg-[#141D28] text-cyan-500 focus:ring-cyan-500"
                  />
                  <span>Gunakan mode Workflow Manual (lewati penyusunan otomatis AI)</span>
                </label>

                {manualMode && (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div className="space-y-1.5">
                      <label
                        htmlFor="modal-inv-tpl"
                        className="block text-xs font-medium text-slate-300"
                      >
                        Templat alur kerja
                      </label>
                      <select
                        id="modal-inv-tpl"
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
                        className="w-full bg-[#141D28] border border-slate-800 rounded-lg px-2.5 py-2 text-xs text-slate-100 focus:outline-none focus:border-cyan-500"
                      >
                        <option value="domain_infra">Infrastruktur Domain &amp; Arsip</option>
                        <option value="news_narrative">Berita &amp; Narasi (GDELT)</option>
                        <option value="software_cve">Paket &amp; Kerentanan (OSV)</option>
                        <option value="blank">Kanvas Kosong</option>
                      </select>
                    </div>
                    <div className="space-y-1.5">
                      <label
                        htmlFor="modal-inv-target"
                        className="block text-xs font-medium text-slate-300"
                      >
                        Target awal
                      </label>
                      <input
                        id="modal-inv-target"
                        value={target}
                        onChange={(e) => setTarget(e.target.value)}
                        placeholder="example.org / lodash"
                        className="w-full bg-[#141D28] border border-slate-800 rounded-lg px-3 py-2 text-xs font-mono text-slate-100 focus:outline-none focus:border-cyan-500"
                      />
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>
        </div>

        <div className="px-5 py-3.5 border-t border-slate-800 flex items-center justify-end gap-2 bg-[#0B1017] shrink-0">
          <button
            type="button"
            onClick={onClose}
            className="px-3 py-1.5 rounded-lg border border-slate-700 text-xs font-medium text-slate-300 hover:text-white"
          >
            Batal
          </button>
          <button
            type="submit"
            disabled={submitting}
            className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-lg bg-cyan-600 hover:bg-cyan-500 text-xs font-semibold text-white disabled:opacity-50"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>
              {submitting
                ? manualMode
                  ? 'Membuat...'
                  : 'Menyusun Strategi AI...'
                : manualMode
                  ? 'Buat Workflow Manual'
                  : autoStart
                    ? 'Analisis & Jalankan Otomatis (AI)'
                    : 'Susun Strategi AI'}
            </span>
          </button>
        </div>
      </form>
    </div>
  );
}

