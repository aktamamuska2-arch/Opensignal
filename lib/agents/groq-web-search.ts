import { resolveAgentCredential } from './groq-config';
import { validatePublicUrlForFetch } from '@/lib/opensignal/security';

export interface GroqWebSearchCitation {
  url: string;
  title: string;
  domain: string;
  snippet: string;
}

export interface GroqWebSearchResult {
  query: string;
  model: string;
  summary: string;
  searchQueries: string[];
  citations: GroqWebSearchCitation[];
  tokenUsage: {
    prompt_tokens: number;
    completion_tokens: number;
    total_tokens: number;
  };
}

interface RawExecutedTool {
  name?: string;
  type?: string;
  arguments?: string;
  output?: string;
}

interface RawGroqMessage {
  content?: string | null;
  executed_tools?: RawExecutedTool[] | null;
}

function normalizeUrlCandidate(raw: string): string {
  return raw.trim().replace(/[),.;\]>"']+$/g, '');
}

/**
 * Parses `message.executed_tools` and `message.content` returned by Groq `openai/gpt-oss-120b`
 * when `tools: [{ type: 'browser_search' }]` is enabled.
 */
export function parseGroqBrowserSearchOutput(message: RawGroqMessage): {
  summary: string;
  searchQueries: string[];
  citations: GroqWebSearchCitation[];
} {
  const summary = typeof message.content === 'string' ? message.content.trim() : '';
  const executedTools = Array.isArray(message.executed_tools) ? message.executed_tools : [];
  const searchQueries: string[] = [];
  const citationMap = new Map<string, GroqWebSearchCitation>();

  for (const tool of executedTools) {
    if (tool?.arguments) {
      try {
        const parsedArgs = JSON.parse(tool.arguments) as { query?: unknown };
        if (typeof parsedArgs.query === 'string' && parsedArgs.query.trim()) {
          searchQueries.push(parsedArgs.query.trim());
        }
      } catch {
        // Ignore non-JSON tool argument string
      }
    }

    const output = typeof tool?.output === 'string' ? tool.output : '';
    if (!output) continue;

    // Example format in Groq browser_search output:
    // L0:
    // L1: URL: https://example.com/news
    // * 【0†Article Title†example.com】 snippet line...
    const urlLines = output.match(/URL:\s*(https?:\/\/[^\s]+)/gi) || [];
    const markerMatches = [...output.matchAll(/【\d+†([^†\n]+)†([^】\n]+)】([^\n]*)/g)];

    for (let i = 0; i < urlLines.length; i++) {
      const rawUrl = urlLines[i].replace(/^URL:\s*/i, '');
      const cleanUrl = normalizeUrlCandidate(rawUrl);
      if (!validatePublicUrlForFetch(cleanUrl).valid) continue;

      let domain = '';
      try {
        domain = new URL(cleanUrl).hostname;
      } catch {
        domain = '';
      }

      const marker = markerMatches[i];
      const title = marker?.[1]?.trim() || domain || cleanUrl;
      const snippet = marker?.[3]?.trim() || '';
      if (!citationMap.has(cleanUrl)) {
        citationMap.set(cleanUrl, {
          url: cleanUrl,
          title,
          domain: marker?.[2]?.trim() || domain,
          snippet,
        });
      }
    }

    // Fallback: extract bare URLs inside tool output if L1: URL: format wasn't matched
    const bareUrls = output.match(/https?:\/\/[^\s"'<>]+/gi) || [];
    for (const raw of bareUrls) {
      const cleanUrl = normalizeUrlCandidate(raw);
      if (!validatePublicUrlForFetch(cleanUrl).valid || citationMap.has(cleanUrl)) continue;
      let domain = '';
      try {
        domain = new URL(cleanUrl).hostname;
      } catch {
        domain = '';
      }
      citationMap.set(cleanUrl, {
        url: cleanUrl,
        title: domain || cleanUrl,
        domain,
        snippet: '',
      });
    }
  }

  // Also collect explicit public URLs referenced in the synthesized answer
  if (summary) {
    const contentUrls = summary.match(/https?:\/\/[^\s"'<>)]+/gi) || [];
    for (const raw of contentUrls) {
      const cleanUrl = normalizeUrlCandidate(raw);
      if (!validatePublicUrlForFetch(cleanUrl).valid || citationMap.has(cleanUrl)) continue;
      let domain = '';
      try {
        domain = new URL(cleanUrl).hostname;
      } catch {
        domain = '';
      }
      citationMap.set(cleanUrl, {
        url: cleanUrl,
        title: domain || cleanUrl,
        domain,
        snippet: '',
      });
    }
  }

  return {
    summary,
    searchQueries,
    citations: Array.from(citationMap.values()).slice(0, 12),
  };
}

export function resolveGroqSearchApiKey(): string | null {
  for (const role of ['recon', 'auditor', 'analyst'] as const) {
    const cred = resolveAgentCredential(role);
    if (cred.apiKey) return cred.apiKey;
  }
  const shared = process.env.GROQ_API_KEY?.trim();
  return shared || null;
}

export async function runGroqBrowserSearch(input: {
  query: string;
  focus?: string;
  language?: string;
  abortSignal?: AbortSignal;
  fetchFn?: typeof fetch;
}): Promise<GroqWebSearchResult> {
  const query = input.query.trim();
  if (!query) {
    throw new Error('Parameter query wajib diisi untuk groq_web_search.');
  }

  const apiKey = resolveGroqSearchApiKey();
  if (!apiKey) {
    throw new Error(
      'Kunci API Groq belum dikonfigurasi untuk Agen Recon/Search (groq_web_search).'
    );
  }

  const fetchImpl = input.fetchFn ?? fetch;
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(new Error('Timeout Groq browser_search (30s).')), 30_000);
  const onExternalAbort = () => controller.abort(input.abortSignal?.reason);
  if (input.abortSignal) {
    if (input.abortSignal.aborted) {
      clearTimeout(timeoutId);
      throw new Error('Eksekusi groq_web_search dibatalkan (AbortSignal).');
    }
    input.abortSignal.addEventListener('abort', onExternalAbort, { once: true });
  }

  const searchPrompt = [
    `Gunakan alat browser_search untuk mencari informasi publik terkini dan faktual tentang: "${query}".`,
    input.focus ? `Fokus tambahan: ${input.focus}.` : '',
    input.language === 'en'
      ? 'Ringkas temuan utama secara faktual beserta URL sumber yang ditemukan.'
      : 'Ringkas temuan utama secara faktual dalam Bahasa Indonesia beserta URL sumber yang ditemukan.',
    'Jangan mengarang URL atau fakta yang tidak muncul dari hasil pencarian.',
  ]
    .filter(Boolean)
    .join(' ');

  try {
    const res = await fetchImpl('https://api.groq.com/openai/v1/chat/completions', {
      method: 'POST',
      signal: controller.signal,
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        model: 'openai/gpt-oss-120b',
        messages: [
          {
            role: 'system',
            content:
              'Kamu adalah mesin penemuan OSINT. Gunakan browser_search untuk menemukan sumber publik relevan dan laporkan ringkasan singkat berbasis URL hasil pencarian.',
          },
          { role: 'user', content: searchPrompt },
        ],
        tools: [{ type: 'browser_search' }],
        tool_choice: 'auto',
        temperature: 0.2,
        max_completion_tokens: 1400,
      }),
    });

    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      if (res.status === 429) {
        throw new Error(
          `HTTP 429 RATE_LIMITED: Kuota Groq browser_search (openai/gpt-oss-120b) tercapai. ${errText.slice(0, 180)}`
        );
      }
      throw new Error(`Groq browser_search gagal (HTTP ${res.status}): ${errText.slice(0, 220)}`);
    }

    const payload = (await res.json()) as {
      model?: string;
      choices?: Array<{ message?: RawGroqMessage }>;
      usage?: {
        prompt_tokens?: number;
        completion_tokens?: number;
        total_tokens?: number;
      };
    };

    const message = payload.choices?.[0]?.message ?? {};
    const parsed = parseGroqBrowserSearchOutput(message);

    return {
      query,
      model: payload.model || 'openai/gpt-oss-120b',
      summary: parsed.summary,
      searchQueries: parsed.searchQueries,
      citations: parsed.citations,
      tokenUsage: {
        prompt_tokens: payload.usage?.prompt_tokens ?? 0,
        completion_tokens: payload.usage?.completion_tokens ?? 0,
        total_tokens: payload.usage?.total_tokens ?? 0,
      },
    };
  } finally {
    clearTimeout(timeoutId);
    if (input.abortSignal) {
      input.abortSignal.removeEventListener('abort', onExternalAbort);
    }
  }
}
