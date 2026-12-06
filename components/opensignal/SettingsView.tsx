'use client';

import React, { useEffect, useState } from 'react';
import { CheckCircle2, RefreshCw, Save, ShieldCheck } from 'lucide-react';
import { useAuth } from './AuthContext';
import { AgentCard } from './AgentCard';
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
  const [modelSource, setModelSource] = useState<'live_groq_api' | 'catalog_fallback'>(
    'catalog_fallback'
  );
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
    <div className="p-4 md:p-6 max-w-6xl mx-auto space-y-5 md:space-y-6 h-full overflow-y-auto">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-bold text-slate-100">Pengaturan Agen &amp; Sistem</h1>
          <p className="text-xs text-slate-400 mt-0.5">
            Atur kunci API Groq terenkripsi dan pemilihan model per agen. Rahasia tetap berada di sisi server.
          </p>
        </div>

        <button
          type="button"
          onClick={loadModels}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-700 bg-[#141D28] text-xs text-slate-200 hover:bg-slate-800"
        >
          <RefreshCw className="w-3.5 h-3.5 text-cyan-400" />
          <span>Muat ulang model Groq</span>
        </button>
      </div>

      {modelNote && (
        <div className="px-4 py-2.5 rounded-lg border border-slate-800 bg-[#0E141C] text-xs text-slate-300">
          {modelNote}
        </div>
      )}

      <form onSubmit={handleSave} className="space-y-6">
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
          {agents.map((ag) => (
            <AgentCard
              key={ag.role}
              variant="config"
              agent={ag}
              apiKey={formState[ag.role].apiKey}
              model={formState[ag.role].model}
              maxTokensBudget={formState[ag.role].maxTokensBudget}
              models={models}
              modelSource={modelSource}
              testing={testingRole === ag.role}
              testMessage={testMessages[ag.role]}
              onChangeApiKey={(val) =>
                setFormState((prev) => ({
                  ...prev,
                  [ag.role]: { ...prev[ag.role], apiKey: val },
                }))
              }
              onChangeModel={(val) =>
                setFormState((prev) => ({
                  ...prev,
                  [ag.role]: { ...prev[ag.role], model: val },
                }))
              }
              onChangeBudget={(val) =>
                setFormState((prev) => ({
                  ...prev,
                  [ag.role]: { ...prev[ag.role], maxTokensBudget: val },
                }))
              }
              onTest={() => handleTestAgent(ag.role)}
            />
          ))}
        </div>

        {/* Global Orchestrator & Persistence Policy */}
        <div className="bg-[#101721] border border-slate-800 rounded-xl p-5 space-y-4">
          <h2 className="text-sm font-semibold text-slate-100">
            Kebijakan Orkestrasi &amp; Penyimpanan
          </h2>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <label className="flex items-start gap-3 p-3 rounded-lg bg-[#0B1017] cursor-pointer">
              <input
                type="checkbox"
                checked={sharedFallback}
                onChange={(e) => setSharedFallback(e.target.checked)}
                className="mt-0.5 accent-cyan-500"
              />
              <div className="space-y-1">
                <div className="text-xs font-semibold text-slate-200">
                  Izinkan kunci cadangan bersama
                </div>
                <p className="text-xs text-slate-400 leading-relaxed">
                  Jika agen belum memiliki kunci khusus, gunakan kunci Groq lain yang terpasang sambil mempertahankan peran dan prompt terpisah.
                </p>
              </div>
            </label>

            <div className="p-3 rounded-lg bg-[#0B1017] space-y-2">
              <label
                htmlFor="max-rounds"
                className="block text-xs font-semibold text-slate-200"
              >
                Batas maksimal putaran analisis celah (1–5 normal, maks 6 darurat)
              </label>
              <input
                id="max-rounds"
                type="number"
                min={1}
                max={6}
                value={maxRounds}
                onChange={(e) => setMaxRounds(Math.min(6, Math.max(1, Number(e.target.value))))}
                className="w-24 bg-[#141D28] border border-slate-800 rounded-md px-2.5 py-1 text-xs font-mono tabular-nums text-slate-100"
              />
              <p className="text-xs text-slate-400">
                Batas standar 5 putaran; putaran ke-6 hanya aktif saat terpaksa ada temuan baru yang krusial.
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 pt-3 border-t border-slate-800">
            <div className="flex items-center gap-2 text-xs text-slate-400">
              <ShieldCheck className="w-4 h-4 text-emerald-400" />
              <span>Kunci API dienkripsi di penyimpanan server.</span>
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
            <div className="flex items-center gap-2 text-xs text-emerald-300">
              <CheckCircle2 className="w-4 h-4" />
              <span>{saveFeedback}</span>
            </div>
          )}
        </div>
      </form>
    </div>
  );
}
