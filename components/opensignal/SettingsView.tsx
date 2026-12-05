'use client';

import React, { useEffect, useState } from 'react';
import { CheckCircle2, KeyRound, RefreshCw, Save, ShieldAlert } from 'lucide-react';
import { useAuth } from './AuthContext';
import type { AgentConfigStatus, AgentRole, GroqModelInfo } from '@/lib/opensignal/types';

export function SettingsView({
  agents,
  globalSettings,
  onReloadSettings,
}: {
  agents: AgentConfigStatus[];
  globalSettings: { sharedKeyFallbackEnabled: boolean; maxOrchestratorRounds: number };
  onReloadSettings: () => Promise<void>;
}) {
  const { authFetch } = useAuth();
  const [models, setModels] = useState<GroqModelInfo[]>([]);
  const [modelSource, setModelSource] = useState<'live_groq_api' | 'catalog_fallback'>('catalog_fallback');
  const [modelNote, setModelNote] = useState<string | null>(null);

  const [formState, setFormState] = useState<
    Record<AgentRole, { apiKey: string; model: string; maxTokensBudget: number }>
  >(() => {
    const init = {
      recon: { apiKey: '', model: 'qwen/qwen3.8-27b', maxTokensBudget: 4096 },
      analyst: { apiKey: '', model: 'qwen/qwen3.8-27b', maxTokensBudget: 4096 },
      auditor: { apiKey: '', model: 'qwen/qwen3.8-27b', maxTokensBudget: 4096 },
    };
    for (const a of agents) {
      init[a.role] = {
        apiKey: '',
        model: a.model || 'qwen/qwen3.8-27b',
        maxTokensBudget: a.maxTokensBudget,
      };
    }
    return init;
  });

  const [sharedFallback, setSharedFallback] = useState(
    globalSettings.sharedKeyFallbackEnabled
  );
  const [maxRounds, setMaxRounds] = useState(globalSettings.maxOrchestratorRounds);
  const [saving, setSaving] = useState(false);
  const [testingRole, setTestingRole] = useState<AgentRole | null>(null);
  const [testMessages, setTestMessages] = useState<Record<string, string>>({});
  const [saveFeedback, setSaveFeedback] = useState<string | null>(null);

  const loadModels = async () => {
    const res = await authFetch('/api/agents/models');
    const data = await res.json();
    if (Array.isArray(data.models)) setModels(data.models);
    setModelSource(data.source || 'catalog_fallback');
    setModelNote(data.note || null);
  };

  useEffect(() => {
    let active = true;
    authFetch('/api/agents/models')
      .then((res) => res.json())
      .then((data) => {
        if (!active) return;
        if (Array.isArray(data.models)) setModels(data.models);
        setModelSource(data.source || 'catalog_fallback');
        setModelNote(data.note || null);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [authFetch]);

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setSaveFeedback(null);
    try {
      const payload = {
        agents: (['recon', 'analyst', 'auditor'] as AgentRole[]).map((role) => ({
          role,
          apiKey: formState[role].apiKey.trim() || undefined,
          model: formState[role].model,
          maxTokensBudget: Number(formState[role].maxTokensBudget),
        })),
        globalSettings: {
          sharedKeyFallbackEnabled: sharedFallback,
          maxOrchestratorRounds: maxRounds,
        },
      };
      const res = await authFetch('/api/agents/config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      if (!res.ok) throw new Error('Gagal menyimpan konfigurasi.');
      setSaveFeedback('Konfigurasi 3 agen Groq disimpan aman di sisi server.');
      await onReloadSettings();
      await loadModels();
    } catch (err) {
      setSaveFeedback(err instanceof Error ? err.message : 'Gagal menyimpan.');
    } finally {
      setSaving(false);
    }
  };

  const handleTestAgent = async (role: AgentRole) => {
    setTestingRole(role);
    try {
      const res = await authFetch('/api/agents/test', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          role,
          apiKey: formState[role].apiKey.trim() || undefined,
          model: formState[role].model,
        }),
      });
      const data = await res.json();
      setTestMessages((prev) => ({
        ...prev,
        [role]: data.result?.message || 'Pengujian selesai.',
      }));
      await onReloadSettings();
    } finally {
      setTestingRole(null);
    }
  };

  return (
    <div className="p-6 max-w-6xl mx-auto space-y-6 h-full overflow-y-auto">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-bold text-slate-100">
            Pengaturan 3 API Groq & Sistem
          </h1>
          <p className="text-xs text-slate-400 mt-0.5">
            Konfigurasikan 3 kredensial & model Groq independen untuk Agen Recon, Analyst, dan Auditor. Rahasia hanya disimpan di server dan tidak pernah dikirim kembali ke browser.
          </p>
        </div>

        <button
          type="button"
          onClick={loadModels}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-700 bg-[#141D28] text-xs text-slate-200 hover:bg-slate-800"
        >
          <RefreshCw className="w-3.5 h-3.5 text-cyan-400" />
          <span>Muat Ulang Daftar Model Groq</span>
        </button>
      </div>

      {modelNote && (
        <div className="px-4 py-2.5 rounded-lg border border-amber-800/70 bg-amber-950/30 text-xs text-amber-200">
          {modelNote}
        </div>
      )}

      <form onSubmit={handleSave} className="space-y-6">
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
          {agents.map((ag) => {
            const role = ag.role;
            const envName =
              role === 'recon'
                ? 'GROQ_RECON_API_KEY'
                : role === 'analyst'
                  ? 'GROQ_ANALYST_API_KEY'
                  : 'GROQ_AUDITOR_API_KEY';
            const selectedModelMeta = models.find((m) => m.id === formState[role].model);

            return (
              <div
                key={role}
                className="bg-[#101721] border border-slate-800 rounded-xl p-5 space-y-4 flex flex-col justify-between"
              >
                <div className="space-y-3">
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <div className="text-sm font-semibold text-slate-100">
                        {ag.label}
                      </div>
                      <div className="text-[11px] font-mono text-slate-400">
                        {envName} (atau GROQ_API_KEY)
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

                  <p className="text-xs text-slate-400 leading-relaxed">
                    {ag.responsibility}
                  </p>

                  <div className="space-y-1">
                    <label
                      htmlFor={`key-${role}`}
                      className="block text-xs text-slate-300"
                    >
                      Kunci API Groq (Opsional Override Runtime)
                    </label>
                    <div className="relative">
                      <KeyRound className="w-3.5 h-3.5 text-slate-500 absolute left-2.5 top-2.5" />
                      <input
                        id={`key-${role}`}
                        type="password"
                        autoComplete="off"
                        value={formState[role].apiKey}
                        onChange={(e) =>
                          setFormState((prev) => ({
                            ...prev,
                            [role]: { ...prev[role], apiKey: e.target.value },
                          }))
                        }
                        placeholder={
                          ag.maskedKey
                            ? `Tersimpan (${ag.maskedKey}) — isi untuk ganti`
                            : 'gsk_...'
                        }
                        className="w-full bg-[#141D28] border border-slate-800 rounded pl-8 pr-3 py-1.5 text-xs font-mono text-slate-100 focus:outline-none focus:border-cyan-500"
                      />
                    </div>
                    <div className="text-[10px] font-mono text-slate-500">
                      Sumber aktif: {ag.keySource}
                    </div>
                  </div>

                  <div className="space-y-1">
                    <label
                      htmlFor={`model-${role}`}
                      className="block text-xs text-slate-300"
                    >
                      Pemilihan Model ({modelSource === 'live_groq_api' ? 'Live Groq' : 'Referensi'})
                    </label>
                    <select
                      id={`model-${role}`}
                      value={formState[role].model}
                      onChange={(e) =>
                        setFormState((prev) => ({
                          ...prev,
                          [role]: { ...prev[role], model: e.target.value },
                        }))
                      }
                      className="w-full bg-[#141D28] border border-slate-800 rounded px-2.5 py-1.5 text-xs font-mono text-slate-100"
                    >
                      {!models.some((m) => m.id === formState[role].model) && (
                        <option value={formState[role].model}>
                          {formState[role].model}
                        </option>
                      )}
                      {models.map((m) => (
                        <option key={m.id} value={m.id}>
                          {m.id}
                        </option>
                      ))}
                    </select>

                    {selectedModelMeta && (
                      <div className="text-[10px] font-mono text-slate-400 pt-1">
                        Kapabilitas:{' '}
                        {[
                          selectedModelMeta.supportsToolCalling && 'ToolCalling',
                          selectedModelMeta.supportsJsonMode && 'JSON',
                          selectedModelMeta.supportsStructuredOutputs && 'Structured',
                          selectedModelMeta.supportsBrowserTools && 'Browser',
                        ]
                          .filter(Boolean)
                          .join(' · ')}
                      </div>
                    )}
                  </div>

                  <div className="space-y-1">
                    <label
                      htmlFor={`budget-${role}`}
                      className="block text-xs text-slate-300"
                    >
                      Anggaran Maks Token per Panggilan
                    </label>
                    <input
                      id={`budget-${role}`}
                      type="number"
                      min={256}
                      max={32768}
                      value={formState[role].maxTokensBudget}
                      onChange={(e) =>
                        setFormState((prev) => ({
                          ...prev,
                          [role]: {
                            ...prev[role],
                            maxTokensBudget: Number(e.target.value),
                          },
                        }))
                      }
                      className="w-full bg-[#141D28] border border-slate-800 rounded px-2.5 py-1.5 text-xs font-mono tabular-nums text-slate-100"
                    />
                  </div>
                </div>

                <div className="space-y-2 pt-2 border-t border-slate-800">
                  <button
                    type="button"
                    disabled={testingRole === role}
                    onClick={() => handleTestAgent(role)}
                    className="w-full py-1.5 px-3 rounded border border-cyan-800 bg-cyan-950/30 text-xs font-medium text-cyan-300 hover:bg-cyan-900/40 disabled:opacity-40"
                  >
                    {testingRole === role ? 'Menguji Koneksi...' : 'Uji Koneksi Agen'}
                  </button>
                  {(testMessages[role] || ag.lastError) && (
                    <div className="text-[11px] font-mono text-slate-300 break-words">
                      {testMessages[role] || ag.lastError}
                    </div>
                  )}
                </div>
              </div>
            );
          })}
        </div>

        {/* Global Orchestrator & Rate Limit Policy */}
        <div className="bg-[#101721] border border-slate-800 rounded-xl p-5 space-y-4">
          <h2 className="text-sm font-semibold text-slate-100">
            Kebijakan Orkestrasi, Batas Laju & Persistensi
          </h2>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <label className="flex items-start gap-3 p-3 rounded-lg border border-slate-800 bg-[#0B1017] cursor-pointer">
              <input
                type="checkbox"
                checked={sharedFallback}
                onChange={(e) => setSharedFallback(e.target.checked)}
                className="mt-1 accent-cyan-500"
              />
              <div className="space-y-1">
                <div className="text-xs font-semibold text-slate-200">
                  Izinkan Fallback Kunci Bersama (Eksplisit)
                </div>
                <p className="text-[11px] text-slate-400">
                  Jika aktif dan satu agen belum punya kunci sendiri, agen dapat memakai kunci Groq lain yang tersedia sambil tetap mempertahankan identitas & prompt terpisah. Catatan: 3 kunci dari organisasi Groq yang sama tetap berbagi batas laju tingkat organisasi.
                </p>
              </div>
            </label>

            <div className="p-3 rounded-lg border border-slate-800 bg-[#0B1017] space-y-2">
              <label
                htmlFor="max-rounds"
                className="block text-xs font-semibold text-slate-200"
              >
                Batas Maksimal Putaran Analisis Celah (1–3)
              </label>
              <input
                id="max-rounds"
                type="number"
                min={1}
                max={3}
                value={maxRounds}
                onChange={(e) => setMaxRounds(Math.min(3, Math.max(1, Number(e.target.value))))}
                className="w-28 bg-[#141D28] border border-slate-800 rounded px-2.5 py-1 text-xs font-mono tabular-nums text-slate-100"
              />
              <p className="text-[11px] text-slate-400">
                Mencegah loop agen tak terbatas antara Auditor dan Recon.
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-slate-800">
            <div className="flex items-center gap-2 text-xs text-slate-400">
              <ShieldAlert className="w-4 h-4 text-teal-400" />
              <span>Persistensi aktif: SQLite (lapisan abstraksi siap migrasi ke PostgreSQL).</span>
            </div>

            <button
              type="submit"
              disabled={saving}
              className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-cyan-600 hover:bg-cyan-500 text-xs font-semibold text-white disabled:opacity-50"
            >
              <Save className="w-4 h-4" />
              <span>{saving ? 'Menyimpan...' : 'Simpan Pengaturan'}</span>
            </button>
          </div>

          {saveFeedback && (
            <div className="flex items-center gap-2 text-xs text-teal-300">
              <CheckCircle2 className="w-4 h-4" />
              <span>{saveFeedback}</span>
            </div>
          )}
        </div>
      </form>
    </div>
  );
}
