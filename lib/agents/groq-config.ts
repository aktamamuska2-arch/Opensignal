import { getRepository } from '@/lib/db/sqlite';
import { maskSecret } from '@/lib/opensignal/security';
import type { AgentConfigStatus, AgentRole, GroqModelInfo } from '@/lib/opensignal/types';

export const AGENT_ROLE_META: Record<
  AgentRole,
  { label: string; responsibility: string; envKeyName: string; envModelName: string }
> = {
  recon: {
    label: 'Agen 01 — Recon Agent',
    responsibility:
      'Penemuan Intelijen & Perencanaan Investigasi: memecah objektif, menyusun kueri, memilih konektor OSINT bebas-daftar, dan merencanakan cabang pencarian tanpa memalsukan hasil.',
    envKeyName: 'GROQ_RECON_API_KEY',
    envModelName: 'GROQ_RECON_MODEL',
  },
  analyst: {
    label: 'Agen 02 — Analyst Agent',
    responsibility:
      'Analisis Bukti & Interpretasi Intelijen: melakukan NER, resolusi entitas, ekstraksi relasi, klaster topik, linimasa, dan analisis sentimen terbatas hanya pada bukti yang sudah dikumpulkan.',
    envKeyName: 'GROQ_ANALYST_API_KEY',
    envModelName: 'GROQ_ANALYST_MODEL',
  },
  auditor: {
    label: 'Agen 03 — Auditor Agent',
    responsibility:
      'Verifikasi Independen & Analisis Adversarial: menantang klaim Analyst terhadap bukti mentah, mendeteksi kontradiksi, sindikasi duplikat, bias sumber, dan prompt injection.',
    envKeyName: 'GROQ_AUDITOR_API_KEY',
    envModelName: 'GROQ_AUDITOR_MODEL',
  },
};

export interface ResolvedAgentCredential {
  role: AgentRole;
  apiKey: string | null;
  keySource: 'env' | 'runtime' | 'shared_fallback' | 'missing';
  model: string;
  maxTokensBudget: number;
}

export const DEFAULT_GROQ_MODEL = 'qwen/qwen3.8-27b';

export const DEFAULT_GROQ_MODEL_BY_ROLE: Record<AgentRole, string> = {
  recon: 'openai/gpt-oss-120b',
  analyst: 'qwen/qwen3.8-27b',
  auditor: 'openai/gpt-oss-120b',
};

export function getDefaultModelForRole(role: AgentRole): string {
  return DEFAULT_GROQ_MODEL_BY_ROLE[role] ?? DEFAULT_GROQ_MODEL;
}

export function normalizeGroqModel(model?: string, role: AgentRole = 'analyst'): string {
  const fallback = getDefaultModelForRole(role);
  if (!model || !model.trim()) return fallback;
  const trimmed = model.trim();
  const lower = trimmed.toLowerCase();
  if (
    lower === 'qwen3.8-27b' ||
    lower === 'qwen-3.8-27b' ||
    lower === 'qwen3.8' ||
    lower === 'qwen-27b' ||
    lower === 'qwen 3.8 27b'
  ) {
    return 'qwen/qwen3.8-27b';
  }
  if (lower === 'gpt-oss-120b' || lower === 'openai/gpt-oss-120b') {
    return 'openai/gpt-oss-120b';
  }
  if (lower === 'gpt-oss-20b' || lower === 'openai/gpt-oss-20b') {
    return 'openai/gpt-oss-20b';
  }
  if (lower.includes('llama')) return fallback;
  return trimmed;
}

export function resolveAgentCredential(role: AgentRole): ResolvedAgentCredential {
  const repo = getRepository();
  const stored = repo.getAgentSettings(role);
  const globalCfg = repo.getGlobalSettings();

  const envKeyMap: Record<AgentRole, string | undefined> = {
    recon: process.env.GROQ_RECON_API_KEY,
    analyst: process.env.GROQ_ANALYST_API_KEY,
    auditor: process.env.GROQ_AUDITOR_API_KEY,
  };

  const envModelMap: Record<AgentRole, string | undefined> = {
    recon: process.env.GROQ_RECON_MODEL,
    analyst: process.env.GROQ_ANALYST_MODEL,
    auditor: process.env.GROQ_AUDITOR_MODEL,
  };

  let apiKey: string | null = null;
  let keySource: ResolvedAgentCredential['keySource'] = 'missing';

  const roleEnvVal = envKeyMap[role]?.trim();
  const genericEnvKey = process.env.GROQ_API_KEY?.trim() || null;

  if (roleEnvVal) {
    apiKey = roleEnvVal;
    keySource = 'env';
  } else if (stored.runtimeApiKey?.trim()) {
    apiKey = stored.runtimeApiKey.trim();
    keySource = 'runtime';
  } else if (genericEnvKey) {
    // Universal GROQ_API_KEY environment variable provided by user
    apiKey = genericEnvKey;
    keySource = 'env';
  } else if (globalCfg.sharedKeyFallbackEnabled) {
    // Explicit opt-in shared-key fallback while keeping 3 distinct agent identities & budgets
    const candidates: Array<string | undefined> = [
      process.env.GROQ_API_KEY,
      process.env.GROQ_RECON_API_KEY,
      process.env.GROQ_ANALYST_API_KEY,
      process.env.GROQ_AUDITOR_API_KEY,
      repo.getAgentSettings('recon').runtimeApiKey ?? undefined,
      repo.getAgentSettings('analyst').runtimeApiKey ?? undefined,
      repo.getAgentSettings('auditor').runtimeApiKey ?? undefined,
    ];
    const found = candidates.find((c) => Boolean(c && c.trim()));
    if (found) {
      apiKey = found.trim();
      keySource = 'shared_fallback';
    }
  }

  const rawModel =
    stored.model ||
    envModelMap[role] ||
    process.env.GROQ_MODEL ||
    getDefaultModelForRole(role);
  const model = normalizeGroqModel(rawModel, role);

  return {
    role,
    apiKey,
    keySource,
    model,
    maxTokensBudget: stored.maxTokensBudget || 4096,
  };
}

export function getAllAgentStatuses(): AgentConfigStatus[] {
  const repo = getRepository();
  return (['recon', 'analyst', 'auditor'] as AgentRole[]).map((role) => {
    const meta = AGENT_ROLE_META[role];
    const cred = resolveAgentCredential(role);
    const stored = repo.getAgentSettings(role);

    let connectionStatus: AgentConfigStatus['connectionStatus'] = 'MISSING';
    if (cred.apiKey) {
      if (stored.lastTestOk === true) connectionStatus = 'CONNECTED';
      else if (stored.lastTestOk === false) connectionStatus = 'INVALID';
      else connectionStatus = 'UNTESTED';
    }

    return {
      role,
      label: meta.label,
      responsibility: meta.responsibility,
      configured: Boolean(cred.apiKey),
      keySource: cred.keySource,
      maskedKey: maskSecret(cred.apiKey),
      model: cred.model,
      maxTokensBudget: cred.maxTokensBudget,
      connectionStatus,
      lastTestedAt: stored.lastTestedAt,
      lastError: stored.lastTestError,
    };
  });
}

export function inferModelCapabilities(id: string, ownedBy = 'Groq'): GroqModelInfo {
  const lower = id.toLowerCase();
  const isCompound = lower.includes('compound');
  const isGptOss = lower.includes('gpt-oss');
  const isWhisper = lower.includes('whisper');

  return {
    id,
    owned_by: ownedBy,
    supportsToolCalling: !isWhisper,
    supportsParallelToolCalling: !isWhisper && isGptOss,
    supportsJsonMode: !isWhisper,
    supportsStructuredOutputs: !isWhisper && isGptOss,
    supportsBrowserTools: isCompound || isGptOss,
  };
}

export async function discoverGroqModels(): Promise<{
  source: 'live_groq_api' | 'catalog_fallback';
  models: GroqModelInfo[];
  note?: string;
}> {
  // Find any configured key purely for reading public model list from Groq
  const anyCred = (['recon', 'analyst', 'auditor'] as AgentRole[])
    .map((r) => resolveAgentCredential(r))
    .find((c) => Boolean(c.apiKey));

  if (!anyCred?.apiKey) {
    return {
      source: 'catalog_fallback',
      note: 'Daftar model langsung akan dimuat dari https://api.groq.com/openai/v1/models setelah minimal satu kunci tersedia.',
      models: [
        inferModelCapabilities('openai/gpt-oss-120b', 'OpenAI'),
        inferModelCapabilities('qwen/qwen3.8-27b', 'Alibaba Cloud'),
        inferModelCapabilities('openai/gpt-oss-20b', 'OpenAI'),
        inferModelCapabilities('qwen3.8-27b', 'Alibaba Cloud'),
        inferModelCapabilities('qwen-qwq-32b', 'Alibaba Cloud'),
        inferModelCapabilities('qwen-2.5-coder-32b', 'Alibaba Cloud'),
      ],
    };
  }

  try {
    const res = await fetch('https://api.groq.com/openai/v1/models', {
      headers: {
        Authorization: `Bearer ${anyCred.apiKey}`,
      },
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) {
      throw new Error(`Groq models endpoint merespons HTTP ${res.status}`);
    }
    const payload = (await res.json()) as {
      data?: Array<{ id: string; owned_by?: string; context_window?: number }>;
    };
    const rawList = Array.isArray(payload.data) ? payload.data : [];
    const models = rawList
      .filter((m) => !m.id.toLowerCase().includes('whisper') && !m.id.toLowerCase().includes('guard'))
      .map((m) => ({
        ...inferModelCapabilities(m.id, m.owned_by || 'Groq'),
        context_window: m.context_window,
      }))
      .sort((a, b) => {
        const rank = (id: string) => {
          if (id === 'openai/gpt-oss-120b') return 0;
          if (id === 'qwen/qwen3.8-27b') return 1;
          if (id === 'openai/gpt-oss-20b') return 2;
          if (id.includes('qwen3.8')) return 3;
          if (id.toLowerCase().includes('qwen')) return 4;
          return 5;
        };
        const ra = rank(a.id);
        const rb = rank(b.id);
        if (ra !== rb) return ra - rb;
        return a.id.localeCompare(b.id);
      });

    return { source: 'live_groq_api', models };
  } catch (err) {
    return {
      source: 'catalog_fallback',
      note: `Gagal mengambil daftar model langsung dari Groq (${err instanceof Error ? err.message : 'kesalahan jaringan'}). Menampilkan daftar referensi default.`,
      models: [
        inferModelCapabilities('openai/gpt-oss-120b', 'OpenAI'),
        inferModelCapabilities('qwen/qwen3.8-27b', 'Alibaba Cloud'),
        inferModelCapabilities('openai/gpt-oss-20b', 'OpenAI'),
      ],
    };
  }
}

export async function testAgentConnection(
  role: AgentRole,
  options?: { apiKey?: string; model?: string }
): Promise<{
  role: AgentRole;
  ok: boolean;
  status: AgentConfigStatus['connectionStatus'];
  model: string;
  latencyMs: number;
  message: string;
}> {
  const repo = getRepository();
  const cred = resolveAgentCredential(role);
  const now = new Date().toISOString();

  const apiKey = options?.apiKey?.trim() || cred.apiKey;
  const rawModel = options?.model?.trim() || cred.model || getDefaultModelForRole(role);
  const model = normalizeGroqModel(rawModel, role);

  if (!apiKey) {
    repo.saveAgentSettings({
      role,
      lastTestedAt: now,
      lastTestOk: false,
      lastTestError: 'API key tidak tersedia.',
    });
    return {
      role,
      ok: false,
      status: 'MISSING',
      model,
      latencyMs: 0,
      message: `Kunci API untuk ${AGENT_ROLE_META[role].label} belum dikonfigurasi. Masukkan kunci API di atas atau atur GROQ_API_KEY.`,
    };
  }

  const started = Date.now();
  let lastError = '';

  // Test 1: Try OpenAI Chat Completions endpoint on Groq
  try {
    const res = await fetch('https://api.groq.com/openai/v1/chat/completions', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        model,
        messages: [{ role: 'user', content: 'ping' }],
        max_tokens: 16,
        temperature: 0,
      }),
      signal: AbortSignal.timeout(10000),
    });

    if (res.ok) {
      const latencyMs = Date.now() - started;
      repo.saveAgentSettings({
        role,
        runtimeApiKey: options?.apiKey?.trim() ? options.apiKey.trim() : undefined,
        model,
        lastTestedAt: now,
        lastTestOk: true,
        lastTestError: null,
      });

      return {
        role,
        ok: true,
        status: 'CONNECTED',
        model,
        latencyMs,
        message: `Terhubung ke Groq via Chat API (${model}, ${latencyMs} ms).`,
      };
    } else {
      const errBody = await res.text();
      lastError = errBody.replace(/gsk_[A-Za-z0-9_-]+/g, '[REDACTED]').slice(0, 240);
    }
  } catch (err) {
    lastError = (err instanceof Error ? err.message : 'Kesalahan jaringan').replace(
      /gsk_[A-Za-z0-9_-]+/g,
      '[REDACTED]'
    );
  }

  // Test 2: Try OpenAI Responses API on Groq (client.responses.create pattern)
  try {
    const res2 = await fetch('https://api.groq.com/openai/v1/responses', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        model,
        input: 'ping',
      }),
      signal: AbortSignal.timeout(10000),
    });

    if (res2.ok) {
      const latencyMs = Date.now() - started;
      repo.saveAgentSettings({
        role,
        runtimeApiKey: options?.apiKey?.trim() ? options.apiKey.trim() : undefined,
        model,
        lastTestedAt: now,
        lastTestOk: true,
        lastTestError: null,
      });

      return {
        role,
        ok: true,
        status: 'CONNECTED',
        model,
        latencyMs,
        message: `Terhubung ke Groq via Responses API (${model}, ${latencyMs} ms).`,
      };
    } else {
      const errBody2 = await res2.text();
      const safeErr2 = errBody2.replace(/gsk_[A-Za-z0-9_-]+/g, '[REDACTED]').slice(0, 240);
      lastError = lastError ? `${lastError}; ${safeErr2}` : safeErr2;
    }
  } catch (err2) {
    const safeMsg2 = (err2 instanceof Error ? err2.message : '').replace(
      /gsk_[A-Za-z0-9_-]+/g,
      '[REDACTED]'
    );
    if (safeMsg2) lastError = `${lastError}; ${safeMsg2}`;
  }

  const latencyMs = Date.now() - started;
  repo.saveAgentSettings({
    role,
    lastTestedAt: now,
    lastTestOk: false,
    lastTestError: lastError,
  });

  return {
    role,
    ok: false,
    status: 'INVALID',
    model,
    latencyMs,
    message: `Koneksi gagal: ${lastError}`,
  };
}
