import { validatePublicUrlForFetch } from '@/lib/opensignal/security';

export interface FirecrawlSearchItem {
  url: string;
  title: string;
  description: string;
  markdown: string;
}

export interface FirecrawlScrapeResult {
  url: string;
  title: string;
  description: string;
  markdown: string;
}

/**
 * Firecrawl Keyless v2 REST API client (no API key / no Authorization header required).
 * Enforces strict SSRF validation on every input and output URL.
 */
export async function runFirecrawlKeylessSearch(input: {
  query: string;
  limit?: number;
  abortSignal?: AbortSignal;
  fetchFn?: typeof fetch;
}): Promise<{ query: string; items: FirecrawlSearchItem[] }> {
  const query = input.query.trim();
  if (!query) {
    throw new Error('Parameter query wajib diisi untuk firecrawl_keyless.');
  }

  const fetchImpl = input.fetchFn ?? fetch;
  const controller = new AbortController();
  const timeoutId = setTimeout(
    () => controller.abort(new Error('Timeout Firecrawl Keyless Search (25s).')),
    25_000
  );
  const onExternalAbort = () => controller.abort(input.abortSignal?.reason);
  if (input.abortSignal) {
    if (input.abortSignal.aborted) {
      clearTimeout(timeoutId);
      throw new Error('Eksekusi firecrawl_keyless dibatalkan (AbortSignal).');
    }
    input.abortSignal.addEventListener('abort', onExternalAbort, { once: true });
  }

  try {
    const res = await fetchImpl('https://api.firecrawl.dev/v2/search', {
      method: 'POST',
      signal: controller.signal,
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        query,
        limit: Math.min(8, Math.max(1, input.limit ?? 5)),
      }),
    });

    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      if (res.status === 429) {
        throw new Error(
          `HTTP 429 RATE_LIMITED: Kuota Firecrawl Keyless per IP tercapai. ${errText.slice(0, 180)}`
        );
      }
      throw new Error(`Firecrawl Keyless Search gagal (HTTP ${res.status}): ${errText.slice(0, 220)}`);
    }

    const payload = (await res.json()) as {
      success?: boolean;
      error?: string;
      data?: {
        web?: Array<{
          url?: string;
          title?: string;
          description?: string;
          markdown?: string;
        }>;
      };
    };

    if (payload.success === false) {
      throw new Error(`Firecrawl Keyless Search ditolak: ${payload.error || 'unknown error'}`);
    }

    const items: FirecrawlSearchItem[] = [];
    for (const row of payload.data?.web ?? []) {
      const url = typeof row.url === 'string' ? row.url.trim() : '';
      if (!url || !validatePublicUrlForFetch(url).valid) continue;
      items.push({
        url,
        title: typeof row.title === 'string' && row.title.trim() ? row.title.trim() : url,
        description: typeof row.description === 'string' ? row.description.trim() : '',
        markdown: typeof row.markdown === 'string' ? row.markdown.trim() : '',
      });
    }

    return { query, items };
  } finally {
    clearTimeout(timeoutId);
    if (input.abortSignal) {
      input.abortSignal.removeEventListener('abort', onExternalAbort);
    }
  }
}

export async function runFirecrawlKeylessScrape(input: {
  url: string;
  abortSignal?: AbortSignal;
  fetchFn?: typeof fetch;
}): Promise<FirecrawlScrapeResult> {
  const urlCheck = validatePublicUrlForFetch(input.url);
  if (!urlCheck.valid || !urlCheck.normalizedUrl) {
    throw new Error(urlCheck.reason || 'URL tidak lolos validasi SSRF.');
  }

  const targetUrl = urlCheck.normalizedUrl;
  const fetchImpl = input.fetchFn ?? fetch;
  const controller = new AbortController();
  const timeoutId = setTimeout(
    () => controller.abort(new Error('Timeout Firecrawl Keyless Scrape (25s).')),
    25_000
  );
  const onExternalAbort = () => controller.abort(input.abortSignal?.reason);
  if (input.abortSignal) {
    if (input.abortSignal.aborted) {
      clearTimeout(timeoutId);
      throw new Error('Eksekusi Firecrawl Keyless Scrape dibatalkan (AbortSignal).');
    }
    input.abortSignal.addEventListener('abort', onExternalAbort, { once: true });
  }

  try {
    const res = await fetchImpl('https://api.firecrawl.dev/v2/scrape', {
      method: 'POST',
      signal: controller.signal,
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        url: targetUrl,
        formats: ['markdown'],
      }),
    });

    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      if (res.status === 429) {
        throw new Error(
          `HTTP 429 RATE_LIMITED: Kuota Firecrawl Keyless Scrape tercapai. ${errText.slice(0, 180)}`
        );
      }
      throw new Error(`Firecrawl Keyless Scrape gagal (HTTP ${res.status}): ${errText.slice(0, 220)}`);
    }

    const payload = (await res.json()) as {
      success?: boolean;
      error?: string;
      data?: {
        markdown?: string;
        metadata?: {
          title?: string;
          description?: string;
          sourceURL?: string;
        };
      };
    };

    if (payload.success === false) {
      throw new Error(`Firecrawl Keyless Scrape gagal: ${payload.error || 'unknown error'}`);
    }

    const markdown = typeof payload.data?.markdown === 'string' ? payload.data.markdown.trim() : '';
    const title =
      typeof payload.data?.metadata?.title === 'string' && payload.data.metadata.title.trim()
        ? payload.data.metadata.title.trim()
        : targetUrl;
    const description =
      typeof payload.data?.metadata?.description === 'string'
        ? payload.data.metadata.description.trim()
        : '';

    return {
      url: targetUrl,
      title,
      description,
      markdown,
    };
  } finally {
    clearTimeout(timeoutId);
    if (input.abortSignal) {
      input.abortSignal.removeEventListener('abort', onExternalAbort);
    }
  }
}
