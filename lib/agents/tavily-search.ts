import { validatePublicUrlForFetch } from '@/lib/opensignal/security';

export interface TavilySearchResultItem {
  url: string;
  title: string;
  content: string;
  score: number;
  publishedDate: string | null;
}

export interface TavilySearchResponse {
  query: string;
  answer: string | null;
  mode: 'api_key' | 'keyless';
  results: TavilySearchResultItem[];
}

export interface TavilyExtractItem {
  url: string;
  rawContent: string;
}

export function resolveTavilyApiKey(): string | null {
  const key = process.env.TAVILY_API_KEY?.trim();
  return key && key.length > 0 ? key : null;
}

export async function runTavilySearch(input: {
  query: string;
  searchDepth?: 'basic' | 'advanced';
  topic?: 'general' | 'news' | 'finance';
  maxResults?: number;
  timeRange?: 'day' | 'week' | 'month' | 'year';
  includeAnswer?: boolean;
  abortSignal?: AbortSignal;
  fetchFn?: typeof fetch;
}): Promise<TavilySearchResponse> {
  const query = input.query.trim();
  if (!query) {
    throw new Error('Parameter query wajib diisi untuk tavily_search.');
  }

  const apiKey = resolveTavilyApiKey();
  const fetchImpl = input.fetchFn ?? fetch;
  const controller = new AbortController();
  const timeoutId = setTimeout(
    () => controller.abort(new Error('Timeout Tavily Search (25s).')),
    25_000
  );
  const onExternalAbort = () => controller.abort(input.abortSignal?.reason);
  if (input.abortSignal) {
    if (input.abortSignal.aborted) {
      clearTimeout(timeoutId);
      throw new Error('Eksekusi tavily_search dibatalkan (AbortSignal).');
    }
    input.abortSignal.addEventListener('abort', onExternalAbort, { once: true });
  }

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  };
  if (apiKey) {
    headers.Authorization = `Bearer ${apiKey}`;
  } else {
    // Fallback to Tavily keyless mode per tavily.com/agent-setup/SKILL.md Path E
    headers['X-Tavily-Access-Mode'] = 'keyless';
  }

  const bodyPayload: Record<string, unknown> = {
    query,
    search_depth: input.searchDepth ?? 'basic',
    topic: input.topic ?? 'general',
    max_results: Math.min(12, Math.max(1, input.maxResults ?? 7)),
    include_answer: input.includeAnswer ?? true,
  };
  if (input.timeRange) {
    bodyPayload.time_range = input.timeRange;
  }

  try {
    const res = await fetchImpl('https://api.tavily.com/search', {
      method: 'POST',
      signal: controller.signal,
      headers,
      body: JSON.stringify(bodyPayload),
    });

    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      if (res.status === 429) {
        throw new Error(`HTTP 429 RATE_LIMITED: Batas laju Tavily tercapai. ${errText.slice(0, 160)}`);
      }
      throw new Error(`Tavily Search gagal (HTTP ${res.status}): ${errText.slice(0, 220)}`);
    }

    const payload = (await res.json()) as {
      query?: string;
      answer?: string | null;
      results?: Array<{
        url?: string;
        title?: string;
        content?: string;
        score?: number;
        published_date?: string | null;
      }>;
    };

    const items: TavilySearchResultItem[] = [];
    for (const r of payload.results ?? []) {
      const url = typeof r.url === 'string' ? r.url.trim() : '';
      if (!url || !validatePublicUrlForFetch(url).valid) continue;
      items.push({
        url,
        title: typeof r.title === 'string' && r.title.trim() ? r.title.trim() : url,
        content: typeof r.content === 'string' ? r.content.trim() : '',
        score: typeof r.score === 'number' ? r.score : 0,
        publishedDate: typeof r.published_date === 'string' && r.published_date ? r.published_date : null,
      });
    }

    return {
      query: payload.query || query,
      answer: typeof payload.answer === 'string' && payload.answer.trim() ? payload.answer.trim() : null,
      mode: apiKey ? 'api_key' : 'keyless',
      results: items,
    };
  } finally {
    clearTimeout(timeoutId);
    if (input.abortSignal) {
      input.abortSignal.removeEventListener('abort', onExternalAbort);
    }
  }
}

export async function runTavilyExtract(input: {
  urls: string[];
  abortSignal?: AbortSignal;
  fetchFn?: typeof fetch;
}): Promise<TavilyExtractItem[]> {
  const safeUrls = input.urls
    .map((u) => u.trim())
    .filter((u) => validatePublicUrlForFetch(u).valid)
    .slice(0, 5);

  if (safeUrls.length === 0) {
    throw new Error('URL publik yang valid wajib disediakan untuk Tavily Extract.');
  }

  const apiKey = resolveTavilyApiKey();
  const fetchImpl = input.fetchFn ?? fetch;
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  };
  if (apiKey) {
    headers.Authorization = `Bearer ${apiKey}`;
  } else {
    headers['X-Tavily-Access-Mode'] = 'keyless';
  }

  const res = await fetchImpl('https://api.tavily.com/extract', {
    method: 'POST',
    signal: input.abortSignal,
    headers,
    body: JSON.stringify({ urls: safeUrls }),
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`Tavily Extract gagal (HTTP ${res.status}): ${errText.slice(0, 200)}`);
  }

  const payload = (await res.json()) as {
    results?: Array<{ url?: string; raw_content?: string }>;
  };

  return (payload.results ?? [])
    .filter((r) => typeof r.url === 'string' && typeof r.raw_content === 'string' && r.raw_content.trim())
    .map((r) => ({
      url: String(r.url).trim(),
      rawContent: String(r.raw_content).trim(),
    }));
}
