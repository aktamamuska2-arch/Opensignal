import dns from 'node:dns/promises';
import { CONNECTOR_MAP } from './registry';
import {
  buildGNewsRssUrl,
  decodeGoogleNewsUrl,
  extractArticleFromHtml,
  normalizeGNewsLocale,
  parseGNewsRssXml,
} from './gnews';
import { resolveGroqSearchApiKey, runGroqBrowserSearch } from '@/lib/agents/groq-web-search';
import {
  resolveTavilyApiKey,
  runTavilyExtract,
  runTavilySearch,
} from '@/lib/agents/tavily-search';
import {
  runFirecrawlKeylessScrape,
  runFirecrawlKeylessSearch,
} from '@/lib/agents/firecrawl-keyless';
import {
  isGeminiApiKeyConfigured,
  runGeminiLastResortSearch,
} from '@/lib/agents/gemini-search';
import {
  isPrivateOrLocalIp,
  sanitizeExternalText,
  sha256Hash,
  validatePublicUrlForFetch,
} from '@/lib/opensignal/security';
import type {
  CollectionMetadata,
  ConnectorDefinition,
  DocumentRecord,
  ExecutionState,
} from '@/lib/opensignal/types';

export interface DnsLookupRecord {
  address: string;
  family?: number;
}

export type DnsLookupFn = (hostname: string) => Promise<DnsLookupRecord[]>;

export interface ConnectorExecutionInput {
  connectorId: string;
  investigationId: string;
  params: Record<string, unknown>;
  abortSignal?: AbortSignal;
  budgetTracker?: { used: number; max: number };
  dnsLookupFn?: DnsLookupFn;
  fetchFn?: typeof fetch;
  geminiGenerateFn?: Parameters<typeof runGeminiLastResortSearch>[0]['generateContentFn'];
}

export interface ConnectorExecutionResult {
  connectorId: string;
  requestSignature: string;
  status: ExecutionState;
  cached: boolean;
  executionTimeMs: number;
  documents: DocumentRecord[];
  rawSummary: string;
  error?: string;
}

interface CacheEntry {
  expiresAt: number;
  documents: DocumentRecord[];
  rawSummary: string;
}

interface CircuitState {
  failures: number;
  openedUntil: number;
}

interface PolicyFetchOptions {
  abortSignal?: AbortSignal;
  dnsLookupFn?: DnsLookupFn;
  fetchFn?: typeof fetch;
  /** Absolute epoch ms after which no attempt or retry may start. */
  deadline?: number;
}

function assertDeadline(deadline: number | undefined): void {
  if (deadline !== undefined && Date.now() >= deadline) {
    throw new Error(
      'Batas waktu total permintaan konektor terlampaui: sumber terlalu lambat atau tidak merespons.'
    );
  }
}

const responseCache = new Map<string, CacheEntry>();
const circuitBreakers = new Map<string, CircuitState>();
const connectorCallTimestamps = new Map<string, number[]>();
const connectorNextAllowedAt = new Map<string, number>();
const connectorCooldownUntil = new Map<string, number>();
const connectorUnreachableUntil = new Map<string, number>();

/** Providers such as GDELT keep throttling an IP for a while after a burst; fail fast instead of re-waiting. */
const THROTTLE_COOLDOWN_MS = 60_000;
/** After a network failure, avoid stacking more slow timeout attempts on every click. */
const UNREACHABLE_COOLDOWN_MS = 15_000;

const MAX_RESPONSE_BYTES = 1_500_000;
const MAX_REDIRECT_HOPS = 5;
const RATE_WINDOW_MS = 60_000;

export function __resetConnectorStateForTests(): void {
  responseCache.clear();
  circuitBreakers.clear();
  connectorCallTimestamps.clear();
  connectorNextAllowedAt.clear();
  connectorCooldownUntil.clear();
  connectorUnreachableUntil.clear();
}

function getUnreachableRemainingMs(connectorId: string): number {
  return Math.max(0, (connectorUnreachableUntil.get(connectorId) ?? 0) - Date.now());
}

function getCooldownRemainingMs(connectorId: string): number {
  return Math.max(0, (connectorCooldownUntil.get(connectorId) ?? 0) - Date.now());
}

function cooldownMessage(connector: ConnectorDefinition, remainingMs: number): string {
  return `HTTP 429 RATE_LIMITED: ${connector.name} sedang membatasi permintaan dari alamat ini. Coba lagi dalam ${Math.ceil(
    remainingMs / 1000
  )} detik.`;
}

function stripHtmlTags(html: string): string {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function decodeXmlEntities(str: string): string {
  return str
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'");
}

interface GdeltArticle {
  url?: string;
  title?: string;
  seendate?: string;
  domain?: string;
  language?: string;
}

/**
 * GDELT answers throttling and malformed queries with HTTP 200 + plain text.
 * Treat non-JSON payloads as errors instead of letting JSON.parse report the wrong cause.
 */
function parseGdeltArticles(text: string, status: number): GdeltArticle[] {
  const trimmed = text.trim();
  if (!trimmed.startsWith('{')) {
    if (/limit requests|too many requests|rate limit/i.test(trimmed)) {
      throw new Error(
        'HTTP 429 RATE_LIMITED: GDELT membatasi 1 permintaan setiap 5 detik. Tunggu ±6 detik lalu coba lagi.'
      );
    }
    throw new Error(
      `GDELT mengembalikan respons bukan JSON (HTTP ${status}): ${trimmed.slice(0, 180) || '(kosong)'}`
    );
  }
  const data = JSON.parse(trimmed) as { articles?: GdeltArticle[] };
  return Array.isArray(data.articles) ? data.articles : [];
}

function assertNotAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw new Error('Eksekusi konektor dibatalkan (AbortSignal).');
  }
}

async function defaultDnsLookup(hostname: string): Promise<DnsLookupRecord[]> {
  return dns.lookup(hostname, { all: true });
}

export async function resolveAndAssertPublicHost(
  urlStr: string,
  dnsLookupFn: DnsLookupFn = defaultDnsLookup
): Promise<void> {
  const check = validatePublicUrlForFetch(urlStr);
  if (!check.valid) {
    throw new Error(check.reason || 'URL tidak valid.');
  }
  const parsed = new URL(urlStr);

  // If hostname is already a valid IPv4 literal, validatePublicUrlForFetch already vetted it.
  if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(parsed.hostname)) {
    return;
  }
  // If hostname is bracketed IPv6 literal, unwrap and check
  if (parsed.hostname.startsWith('[') && parsed.hostname.endsWith(']')) {
    const bare = parsed.hostname.slice(1, -1);
    if (isPrivateOrLocalIp(bare)) {
      throw new Error(`Alamat IPv6 privat/lokal diblokir (${bare}).`);
    }
    return;
  }

  let records: DnsLookupRecord[];
  try {
    records = await dnsLookupFn(parsed.hostname);
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    throw new Error(
      `Resolusi DNS untuk '${parsed.hostname}' gagal (fail-closed) dan diblokir: ${detail}`
    );
  }

  if (!Array.isArray(records) || records.length === 0) {
    throw new Error(
      `Resolusi DNS untuk '${parsed.hostname}' tidak menghasilkan alamat IP dan diblokir (fail-closed).`
    );
  }

  for (const r of records) {
    if (!r?.address || isPrivateOrLocalIp(r.address)) {
      throw new Error(
        `Resolusi DNS untuk '${parsed.hostname}' mengarah ke IP privat/lokal (${r?.address || 'kosong'}) dan diblokir.`
      );
    }
  }
}

async function awaitMinInterval(
  connector: ConnectorDefinition,
  abortSignal?: AbortSignal
): Promise<void> {
  const gap = connector.minIntervalMs ?? 0;
  if (gap <= 0) return;

  const nextAllowed = connectorNextAllowedAt.get(connector.id) ?? 0;
  // Never block a request for longer than one spacing window: report it as throttled instead.
  const waitMs = Math.min(nextAllowed - Date.now(), gap + 1_000);
  if (waitMs > 0) {
    await new Promise((resolve) => setTimeout(resolve, waitMs));
    assertNotAborted(abortSignal);
  }
  connectorNextAllowedAt.set(connector.id, Date.now() + gap);
}

function enforceConnectorRateLimit(connector: ConnectorDefinition): void {
  const now = Date.now();
  const limit = Math.max(1, connector.rateLimit.requestsPerMinute);
  const windowStart = now - RATE_WINDOW_MS;
  const recent = (connectorCallTimestamps.get(connector.id) ?? []).filter((ts) => ts > windowStart);

  if (recent.length >= limit) {
    connectorCallTimestamps.set(connector.id, recent);
    throw new Error(
      `HTTP 429 RATE_LIMITED: Batas laju konektor ${connector.id} (${limit} permintaan/menit) tercapai.`
    );
  }

  recent.push(now);
  connectorCallTimestamps.set(connector.id, recent);
}

async function readResponseTextWithLimit(
  res: Response,
  maxBytes: number,
  abortSignal?: AbortSignal
): Promise<string> {
  const contentLengthHeader = res.headers?.get?.('content-length');
  if (contentLengthHeader) {
    const declared = Number(contentLengthHeader);
    if (Number.isFinite(declared) && declared > maxBytes) {
      await res.body?.cancel?.().catch(() => {});
      throw new Error(`Ukuran respons melebihi batas aman (${maxBytes} byte).`);
    }
  }

  if (res.body && typeof res.body.getReader === 'function') {
    const reader = res.body.getReader();
    const chunks: Uint8Array[] = [];
    let totalBytes = 0;

    try {
      while (true) {
        assertNotAborted(abortSignal);
        const { done, value } = await reader.read();
        if (done) break;
        if (value) {
          totalBytes += value.byteLength;
          if (totalBytes > maxBytes) {
            await reader.cancel('Respons melebihi batas ukuran aman.').catch(() => {});
            throw new Error(`Ukuran respons melebihi batas aman (${maxBytes} byte).`);
          }
          chunks.push(value);
        }
      }
    } finally {
      reader.releaseLock?.();
    }

    const combined = new Uint8Array(totalBytes);
    let offset = 0;
    for (const chunk of chunks) {
      combined.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return new TextDecoder('utf-8').decode(combined);
  }

  const buf = await res.arrayBuffer();
  if (buf.byteLength > maxBytes) {
    throw new Error(`Ukuran respons melebihi batas aman (${maxBytes} byte).`);
  }
  return new TextDecoder('utf-8').decode(buf);
}

async function fetchWithPolicy(
  connector: ConnectorDefinition,
  url: string,
  init: RequestInit = {},
  retries = 2,
  policyOpts: PolicyFetchOptions = {}
): Promise<{ status: number; text: string; contentType: string }> {
  const fetchImpl = policyOpts.fetchFn ?? fetch;
  const dnsLookupFn = policyOpts.dnsLookupFn ?? defaultDnsLookup;
  const externalSignal = policyOpts.abortSignal;

  assertNotAborted(externalSignal);
  assertDeadline(policyOpts.deadline);
  await awaitMinInterval(connector, externalSignal);
  assertNotAborted(externalSignal);
  assertDeadline(policyOpts.deadline);
  enforceConnectorRateLimit(connector);

  let currentUrl = url;
  let currentInit: RequestInit = { ...init };

  for (let hop = 0; hop <= MAX_REDIRECT_HOPS; hop++) {
    assertNotAborted(externalSignal);
    await resolveAndAssertPublicHost(currentUrl, dnsLookupFn);

    const timeoutController = new AbortController();
    const onExternalAbort = () => timeoutController.abort(externalSignal?.reason);
    if (externalSignal) {
      if (externalSignal.aborted) {
        throw new Error('Eksekusi konektor dibatalkan (AbortSignal).');
      }
      externalSignal.addEventListener('abort', onExternalAbort, { once: true });
    }
    let timedOut = false;
    const attemptTimeoutMs = policyOpts.deadline
      ? Math.max(1_000, Math.min(connector.timeoutMs, policyOpts.deadline - Date.now()))
      : connector.timeoutMs;
    const timer = setTimeout(() => {
      timedOut = true;
      timeoutController.abort(new Error('Timeout konektor.'));
    }, attemptTimeoutMs);

    try {
      let res: Response;
      try {
        res = await fetchImpl(currentUrl, {
          ...currentInit,
          redirect: 'manual',
          signal: timeoutController.signal,
          headers: {
            'User-Agent': 'OpenSignal-OSINT-Research/1.0 (+public-interest-research)',
            ...(currentInit.headers || {}),
          },
        });
      } catch (fetchErr) {
        if (externalSignal?.aborted) {
          throw new Error('Eksekusi konektor dibatalkan (AbortSignal).');
        }
        if (timedOut) {
          throw new Error(
            `Waktu tunggu konektor habis (${attemptTimeoutMs} ms): sumber tidak merespons tepat waktu.`
          );
        }
        const detail = fetchErr instanceof Error ? fetchErr.message : String(fetchErr);
        const cause = (fetchErr as { cause?: unknown })?.cause;
        const causeCode =
          cause && typeof cause === 'object' && 'code' in cause
            ? String((cause as { code?: unknown }).code || '')
            : '';

        // Transient socket resets (common on slow, heavily loaded public APIs) are retried.
        const backoff = (connector.minIntervalMs ?? 800) + Math.floor(Math.random() * 250);
        const enoughTimeLeft =
          policyOpts.deadline === undefined || Date.now() + backoff + 2_000 < policyOpts.deadline;
        if (retries > 0 && enoughTimeLeft) {
          await new Promise((r) => setTimeout(r, backoff));
          return fetchWithPolicy(connector, url, init, retries - 1, policyOpts);
        }

        throw new Error(
          `Koneksi ke sumber gagal${causeCode ? ` (${causeCode})` : ''}: ${detail}`
        );
      }

      // Check manual redirect statuses
      if (res.status >= 300 && res.status < 400) {
        const location = res.headers?.get?.('location');
        await res.body?.cancel?.().catch(() => {});
        if (!location) {
          throw new Error(`Pengalihan HTTP ${res.status} tanpa header Location.`);
        }
        if (hop >= MAX_REDIRECT_HOPS) {
          throw new Error(`Terlalu banyak pengalihan (maksimal ${MAX_REDIRECT_HOPS} hop).`);
        }
        const resolvedNext = new URL(location, currentUrl).toString();
        await resolveAndAssertPublicHost(resolvedNext, dnsLookupFn);
        currentUrl = resolvedNext;
        if (res.status === 301 || res.status === 302 || res.status === 303) {
          currentInit = {
            ...currentInit,
            method: 'GET',
            body: undefined,
          };
        }
        continue;
      }

      if ((res.status === 429 || res.status >= 500) && retries > 0) {
        await res.body?.cancel?.().catch(() => {});
        const retryAfter = Number(res.headers?.get?.('retry-after') || '0');
        const jitter = Math.floor(Math.random() * 250);
        const waitMs = connector.minIntervalMs
          ? connector.minIntervalMs + jitter
          : Math.min(2500, Math.max(200, retryAfter * 1000) + jitter);
        const enoughTimeLeft =
          policyOpts.deadline === undefined || Date.now() + waitMs + 2_000 < policyOpts.deadline;
        if (enoughTimeLeft) {
          await new Promise((r) => setTimeout(r, waitMs));
          return fetchWithPolicy(connector, url, init, retries - 1, policyOpts);
        }
      }

      const text = await readResponseTextWithLimit(res, MAX_RESPONSE_BYTES, externalSignal);
      return {
        status: res.status,
        text,
        contentType: res.headers?.get?.('content-type') || 'text/plain',
      };
    } finally {
      clearTimeout(timer);
      if (externalSignal) {
        externalSignal.removeEventListener('abort', onExternalAbort);
      }
    }
  }

  throw new Error(`Terlalu banyak pengalihan (maksimal ${MAX_REDIRECT_HOPS} hop).`);
}

function makeDoc(params: {
  investigationId: string;
  connector: ConnectorDefinition;
  title: string;
  url: string;
  publishedAt: string | null;
  excerpt: string;
  httpStatus: number | null;
  language?: string;
}): DocumentRecord {
  const now = new Date().toISOString();
  const { sanitized, injectionFlagged } = sanitizeExternalText(params.excerpt, 3500);
  const contentHash = sha256Hash(`${params.connector.id}|${params.url}|${sanitized}`);
  const id = `doc-${sha256Hash(`${params.investigationId}|${contentHash}`).slice(0, 14)}`;

  const metadata: CollectionMetadata = {
    source_id: params.connector.id,
    source_name: params.connector.name,
    source_url: params.url,
    collected_at: now,
    published_at: params.publishedAt,
    retrieval_method: `HTTP_${params.connector.method}`,
    content_hash: contentHash,
    license_or_usage_policy: params.connector.usageLimitations,
    http_status: params.httpStatus,
  };

  return {
    id,
    investigation_id: params.investigationId,
    source_id: params.connector.id,
    source_name: params.connector.name,
    title: params.title.slice(0, 240),
    canonical_url: params.url,
    published_at: params.publishedAt,
    collected_at: now,
    content_hash: contentHash,
    language: params.language || 'en',
    content_reference: `${params.connector.id}:${contentHash.slice(0, 10)}`,
    raw_excerpt: sanitized,
    collection_metadata: metadata,
    injection_flagged: injectionFlagged,
    is_demo: false,
  };
}

export async function testConnectorHealth(
  connectorId: string,
  policyOpts: PolicyFetchOptions = {}
): Promise<{
  connectorId: string;
  ok: boolean;
  status: ExecutionState;
  latencyMs: number;
  message: string;
}> {
  const connector = CONNECTOR_MAP.get(connectorId);
  if (!connector) {
    return {
      connectorId,
      ok: false,
      status: 'FAILED',
      latencyMs: 0,
      message: 'Konektor tidak terdaftar.',
    };
  }
  if (!connector.enabled) {
    return {
      connectorId,
      ok: false,
      status: 'IDLE',
      latencyMs: 0,
      message: `Konektor memerlukan otorisasi: ${connector.authRequirement}`,
    };
  }

  const cooldownMs = getCooldownRemainingMs(connectorId);
  if (cooldownMs > 0) {
    return {
      connectorId,
      ok: false,
      status: 'RATE_LIMITED',
      latencyMs: 0,
      message: cooldownMessage(connector, cooldownMs),
    };
  }

  const unreachableMs = getUnreachableRemainingMs(connectorId);
  if (unreachableMs > 0) {
    return {
      connectorId,
      ok: false,
      status: 'FAILED',
      latencyMs: 0,
      message: `Sumber terakhir kali tidak dapat dijangkau. Coba lagi dalam ${Math.ceil(
        unreachableMs / 1000
      )} detik.`,
    };
  }

  const started = Date.now();
  const healthPolicyOpts: PolicyFetchOptions = {
    ...policyOpts,
    deadline: policyOpts.deadline ?? started + connector.timeoutMs + 2_000,
  };
  try {
    let probeUrl = connector.endpoint;
    if (connector.id === 'google_doh') probeUrl = 'https://dns.google/resolve?name=example.org&type=A';
    else if (connector.id === 'cloudflare_doh') probeUrl = 'https://cloudflare-dns.com/dns-query?name=example.org&type=A';
    else if (connector.id === 'public_rdap') probeUrl = 'https://rdap.org/domain/example.org';
    else if (connector.id === 'ipctl_bgp') probeUrl = 'https://api.ipctl.io/v1/ip/93.184.215.14';
    else if (connector.id === 'domainee_dns') probeUrl = 'https://api.domainee.dev/v1/tools/dns-provider-lookup?domain=example.org';
    else if (connector.id === 'ctlogs_dev') probeUrl = 'https://api.ctlogs.dev/v1/certs?domain=example.org';
    else if (connector.id === 'wayback_available') probeUrl = 'https://archive.org/wayback/available?url=example.org';
    else if (connector.id === 'wayback_cdx') probeUrl = 'https://web.archive.org/cdx/search/cdx?url=example.org&output=json&limit=1';
    else if (connector.id === 'pypi_json') probeUrl = 'https://pypi.org/pypi/requests/json';
    else if (connector.id === 'npm_registry') probeUrl = 'https://registry.npmjs.org/next/latest';
    else if (connector.id === 'gdelt_doc')
      probeUrl =
        'https://api.gdeltproject.org/api/v2/doc/doc?query=sourcelang%3Aenglish&mode=ArtList&maxrecords=1&timespan=1d&format=json';
    else if (connector.id === 'gnews_search')
      probeUrl = 'https://news.google.com/rss?hl=en-US&gl=US&ceid=US:en';
    else if (connector.id === 'groq_web_search')
      probeUrl = 'https://api.groq.com/openai/v1/models/openai%2Fgpt-oss-120b';
    else if (connector.id === 'tavily_search')
      probeUrl = 'https://api.tavily.com/search';
    else if (connector.id === 'firecrawl_keyless')
      probeUrl = 'https://api.firecrawl.dev/v2/search';
    else if (connector.id === 'gemini_web_search')
      probeUrl = 'https://generativelanguage.googleapis.com/v1beta/models/gemini-4-hydrogen';
    else if (connector.id === 'stackexchange_api') probeUrl = 'https://api.stackexchange.com/2.3/info?site=stackoverflow';

    const init: RequestInit = {};
    if (connector.id === 'cloudflare_doh') {
      init.headers = { Accept: 'application/dns-json' };
    } else if (connector.id === 'groq_web_search') {
      const groqKey = resolveGroqSearchApiKey();
      if (!groqKey) {
        return {
          connectorId,
          ok: false,
          status: 'FAILED',
          latencyMs: 0,
          message: 'Kunci API Groq belum dikonfigurasi untuk groq_web_search (openai/gpt-oss-120b).',
        };
      }
      init.headers = { Authorization: `Bearer ${groqKey}` };
    } else if (connector.id === 'tavily_search') {
      const tavilyKey = resolveTavilyApiKey();
      init.method = 'POST';
      init.headers = tavilyKey
        ? { 'Content-Type': 'application/json', Authorization: `Bearer ${tavilyKey}` }
        : { 'Content-Type': 'application/json', 'X-Tavily-Access-Mode': 'keyless' };
      init.body = JSON.stringify({ query: 'OSINT security check', max_results: 1 });
    } else if (connector.id === 'firecrawl_keyless') {
      init.method = 'POST';
      init.headers = { 'Content-Type': 'application/json' };
      init.body = JSON.stringify({ query: 'example.org', limit: 1 });
    } else if (connector.id === 'gemini_web_search') {
      if (!isGeminiApiKeyConfigured()) {
        return {
          connectorId,
          ok: false,
          status: 'FAILED',
          latencyMs: 0,
          message: 'GEMINI_API_KEY belum tersedia di environment server untuk pencarian jalan terakhir.',
        };
      }
      init.headers = {
        'x-goog-api-key': process.env.GEMINI_API_KEY!.trim(),
        'User-Agent': 'aistudio-build',
      };
    } else if (connector.id === 'osv_api') {
      init.method = 'POST';
      init.headers = { 'Content-Type': 'application/json' };
      init.body = JSON.stringify({ package: { name: 'lodash', ecosystem: 'npm' } });
    } else if (connector.id === 'osm_overpass') {
      init.method = 'POST';
      init.headers = { 'Content-Type': 'application/x-www-form-urlencoded' };
      init.body = 'data=' + encodeURIComponent('[out:json][timeout:5];node(around:100,-6.2,106.8);out 1;');
    } else if (connector.id === 'intodns_ai') {
      init.method = 'POST';
      init.headers = { 'Content-Type': 'application/json' };
      init.body = JSON.stringify({ domain: 'example.org' });
    }

    const res = await fetchWithPolicy(connector, probeUrl, init, 0, healthPolicyOpts);
    const latencyMs = Date.now() - started;

    // Some providers reply 200 with an error/limitation notice in plain text.
    if (connector.id === 'gdelt_doc' && !res.text.trim().startsWith('{')) {
      const throttled = /limit requests|too many requests/i.test(res.text);
      if (throttled) {
        connectorCooldownUntil.set(connector.id, Date.now() + THROTTLE_COOLDOWN_MS);
      }
      return {
        connectorId,
        ok: false,
        status: throttled ? 'RATE_LIMITED' : 'FAILED',
        latencyMs,
        message: throttled
          ? `GDELT sedang membatasi (HTTP ${res.status}, ${latencyMs} ms): 1 permintaan / 5 detik. Coba lagi sebentar.`
          : `GDELT menolak kueri probe (HTTP ${res.status}): ${res.text.trim().slice(0, 160)}`,
      };
    }

    const ok = res.status >= 200 && res.status < 400;
    return {
      connectorId,
      ok,
      status: res.status === 429 ? 'RATE_LIMITED' : ok ? 'COMPLETED' : 'FAILED',
      latencyMs,
      message: ok
        ? `Terhubung (HTTP ${res.status}, ${latencyMs} ms).`
        : `Endpoint merespons HTTP ${res.status}.`,
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Koneksi ke endpoint gagal.';
    if (/Koneksi ke sumber gagal|Waktu tunggu konektor|Batas waktu total/.test(message)) {
      connectorUnreachableUntil.set(connectorId, Date.now() + UNREACHABLE_COOLDOWN_MS);
    }
    return {
      connectorId,
      ok: false,
      status: 'FAILED',
      latencyMs: Date.now() - started,
      message,
    };
  }
}

export async function executeConnector(
  input: ConnectorExecutionInput
): Promise<ConnectorExecutionResult> {
  const started = Date.now();
  const connector = CONNECTOR_MAP.get(input.connectorId);

  if (!connector) {
    return {
      connectorId: input.connectorId,
      requestSignature: `${input.connectorId}:invalid`,
      status: 'FAILED',
      cached: false,
      executionTimeMs: 0,
      documents: [],
      rawSummary: 'Konektor tidak ditemukan.',
      error: 'Konektor tidak terdaftar.',
    };
  }

  if (!connector.enabled) {
    return {
      connectorId: input.connectorId,
      requestSignature: `${input.connectorId}:disabled`,
      status: 'FAILED',
      cached: false,
      executionTimeMs: 0,
      documents: [],
      rawSummary: `Konektor dinonaktifkan (${connector.authRequirement}).`,
      error: `Konektor '${connector.name}' memerlukan kredensial/izin resmi.`,
    };
  }

  const sigPayload = JSON.stringify(input.params);
  const rawTargetHint =
    typeof input.params.url === 'string'
      ? input.params.url
      : typeof input.params.feedUrl === 'string'
        ? input.params.feedUrl
        : typeof input.params.target === 'string'
          ? input.params.target
          : typeof input.params.domain === 'string'
            ? input.params.domain
            : typeof input.params.query === 'string'
              ? input.params.query
              : '';
  const cleanTargetHint = rawTargetHint.trim().slice(0, 180);
  const requestSignature = cleanTargetHint
    ? `${connector.id}:${sha256Hash(sigPayload).slice(0, 12)}:${cleanTargetHint}`
    : `${connector.id}:${sha256Hash(sigPayload).slice(0, 12)}`;

  if (input.abortSignal?.aborted) {
    return {
      connectorId: connector.id,
      requestSignature,
      status: 'CANCELLED',
      cached: false,
      executionTimeMs: Date.now() - started,
      documents: [],
      rawSummary: 'Eksekusi dibatalkan sebelum dimulai.',
      error: 'Eksekusi konektor dibatalkan (AbortSignal).',
    };
  }

  // Fail fast while the provider is still throttling or unreachable
  const unreachableMs = getUnreachableRemainingMs(connector.id);
  if (unreachableMs > 0) {
    const msg = `Sumber ${connector.name} terakhir kali tidak dapat dijangkau. Coba lagi dalam ${Math.ceil(
      unreachableMs / 1000
    )} detik.`;
    return {
      connectorId: connector.id,
      requestSignature,
      status: 'FAILED',
      cached: false,
      executionTimeMs: Date.now() - started,
      documents: [],
      rawSummary: msg,
      error: msg,
    };
  }

  const cooldownMs = getCooldownRemainingMs(connector.id);
  if (cooldownMs > 0) {
    return {
      connectorId: connector.id,
      requestSignature,
      status: 'RATE_LIMITED',
      cached: false,
      executionTimeMs: Date.now() - started,
      documents: [],
      rawSummary: cooldownMessage(connector, cooldownMs),
      error: cooldownMessage(connector, cooldownMs),
    };
  }

  // Check circuit breaker
  const cb = circuitBreakers.get(connector.id);
  if (cb && cb.openedUntil > Date.now()) {
    return {
      connectorId: connector.id,
      requestSignature,
      status: 'FAILED',
      cached: false,
      executionTimeMs: Date.now() - started,
      documents: [],
      rawSummary: 'Circuit breaker aktif sementara akibat kegagalan berulang pada sumber.',
      error: 'Sumber sementara dibatasi oleh circuit breaker (tunggu beberapa detik).',
    };
  }

  // Check cache
  const cached = responseCache.get(requestSignature);
  if (cached && cached.expiresAt > Date.now()) {
    const clonedDocs = cached.documents.map((d) => ({
      ...d,
      investigation_id: input.investigationId,
    }));
    return {
      connectorId: connector.id,
      requestSignature,
      status: 'CACHED',
      cached: true,
      executionTimeMs: Date.now() - started,
      documents: clonedDocs,
      rawSummary: `${cached.rawSummary} (dari cache)`,
    };
  }

  // Enforce guardrail call budget prior to external network call
  if (input.budgetTracker) {
    if (input.budgetTracker.used >= input.budgetTracker.max) {
      return {
        connectorId: connector.id,
        requestSignature,
        status: 'FAILED',
        cached: false,
        executionTimeMs: Date.now() - started,
        documents: [],
        rawSummary: `Batas guardrail pemanggilan konektor (${input.budgetTracker.max}) tercapai.`,
        error: `BUDGET_EXCEEDED: Kuota maksimal ${input.budgetTracker.max} pemanggilan konektor telah tercapai.`,
      };
    }
    input.budgetTracker.used += 1;
  }

  const policyOpts: PolicyFetchOptions = {
    abortSignal: input.abortSignal,
    dnsLookupFn: input.dnsLookupFn,
    fetchFn: input.fetchFn,
    // Hard ceiling so a slow/unreachable provider never leaves the request hanging.
    deadline:
      started +
      (connector.id === 'gdelt_doc' ||
      connector.id === 'groq_web_search' ||
      connector.id === 'tavily_search' ||
      connector.id === 'firecrawl_keyless' ||
      connector.id === 'gemini_web_search'
        ? 34_000
        : connector.id === 'gnews_search'
          ? 24_000
          : connector.timeoutMs * 2 + 5_000),
  };

  try {
    const docs: DocumentRecord[] = [];
    let summary = '';

    if (connector.id === 'google_doh' || connector.id === 'cloudflare_doh') {
      const target = String(input.params.target || input.params.domain || 'example.org').trim();
      const types = String(input.params.recordTypes || 'A,MX,TXT,NS')
        .split(',')
        .map((s) => s.trim().toUpperCase())
        .filter(Boolean)
        .slice(0, 5);

      const answers: string[] = [];
      let lastStatus = 200;
      for (const rType of types) {
        const url =
          connector.id === 'google_doh'
            ? `https://dns.google/resolve?name=${encodeURIComponent(target)}&type=${encodeURIComponent(rType)}`
            : `https://cloudflare-dns.com/dns-query?name=${encodeURIComponent(target)}&type=${encodeURIComponent(rType)}`;
        const res = await fetchWithPolicy(
          connector,
          url,
          connector.id === 'cloudflare_doh' ? { headers: { Accept: 'application/dns-json' } } : {},
          2,
          policyOpts
        );
        lastStatus = res.status;
        if (res.status === 429) throw new Error('HTTP 429 Rate Limit dari penyedia DoH.');
        const data = JSON.parse(res.text) as { Answer?: Array<{ name: string; type: number; TTL: number; data: string }> };
        if (Array.isArray(data.Answer)) {
          for (const ans of data.Answer) {
            answers.push(`[${rType}] ${ans.name} -> ${ans.data} (TTL ${ans.TTL})`);
          }
        }
      }

      const excerpt =
        answers.length > 0
          ? `Hasil resolusi DNS untuk ${target}: ${answers.join(' | ')}`
          : `Tidak ditemukan rekaman DNS (${types.join(', ')}) untuk ${target}.`;

      docs.push(
        makeDoc({
          investigationId: input.investigationId,
          connector,
          title: `Rekaman DNS ${target} (${types.join(', ')})`,
          url: `${connector.endpoint}?name=${encodeURIComponent(target)}`,
          publishedAt: null,
          excerpt,
          httpStatus: lastStatus,
        })
      );
      summary = `${answers.length} rekaman DNS diperoleh untuk ${target}.`;
    } else if (connector.id === 'public_rdap') {
      const target = String(input.params.target || 'example.org').trim();
      const isIp = /^\d{1,3}(\.\d{1,3}){3}$/.test(target) || target.includes(':');
      const url = isIp
        ? `https://rdap.arin.net/registry/ip/${encodeURIComponent(target)}`
        : `https://rdap.org/domain/${encodeURIComponent(target)}`;

      const res = await fetchWithPolicy(connector, url, {}, 2, policyOpts);
      if (res.status === 429) throw new Error('HTTP 429 Rate Limit dari server RDAP.');
      if (res.status >= 400) throw new Error(`Server RDAP mengembalikan HTTP ${res.status}.`);
      const json = JSON.parse(res.text) as Record<string, unknown>;
      const statusList = Array.isArray(json.status) ? json.status.join(', ') : '-';
      const handle = String(json.handle || json.ldhName || target);
      const events = Array.isArray(json.events)
        ? (json.events as Array<{ eventAction?: string; eventDate?: string }>)
            .slice(0, 5)
            .map((e) => `${e.eventAction}: ${e.eventDate}`)
            .join('; ')
        : '';

      docs.push(
        makeDoc({
          investigationId: input.investigationId,
          connector,
          title: `Data RDAP ${target}`,
          url,
          publishedAt: null,
          excerpt: `RDAP Handle: ${handle}. Status: ${statusList}. Peristiwa registrasi: ${events || 'tidak tersedia'}.`,
          httpStatus: res.status,
        })
      );
      summary = `Rekaman RDAP berhasil diambil untuk ${target}.`;
    } else if (connector.id === 'ipctl_bgp') {
      const target = String(input.params.target || '93.184.215.14').trim();
      const isAsn = /^AS\d+$/i.test(target);
      const url = isAsn
        ? `https://api.ipctl.io/v1/asn/${encodeURIComponent(target.toUpperCase())}`
        : `https://api.ipctl.io/v1/ip/${encodeURIComponent(target)}`;
      const res = await fetchWithPolicy(connector, url, {}, 2, policyOpts);
      if (res.status === 429) throw new Error('HTTP 429 Kuota ipctl.io tercapai.');
      if (res.status >= 400) throw new Error(`ipctl.io merespons HTTP ${res.status}.`);
      const parsed = JSON.parse(res.text) as Record<string, unknown>;
      docs.push(
        makeDoc({
          investigationId: input.investigationId,
          connector,
          title: `Intelijen Jaringan ipctl.io: ${target}`,
          url,
          publishedAt: null,
          excerpt: JSON.stringify(parsed).slice(0, 2200),
          httpStatus: res.status,
        })
      );
      summary = `Informasi IP/ASN/BGP diambil dari ipctl.io untuk ${target}.`;
    } else if (connector.id === 'domainee_dns') {
      const domain = String(input.params.target || input.params.domain || 'example.org').trim();
      const url = `https://api.domainee.dev/v1/tools/dns-provider-lookup?domain=${encodeURIComponent(domain)}`;
      const res = await fetchWithPolicy(connector, url, {}, 2, policyOpts);
      if (res.status >= 400) throw new Error(`Domainee API merespons HTTP ${res.status}.`);
      docs.push(
        makeDoc({
          investigationId: input.investigationId,
          connector,
          title: `Penyedia DNS untuk ${domain}`,
          url,
          publishedAt: null,
          excerpt: res.text.slice(0, 2000),
          httpStatus: res.status,
        })
      );
      summary = `Lookup penyedia DNS Domainee selesai untuk ${domain}.`;
    } else if (connector.id === 'intodns_ai') {
      const domain = String(input.params.target || input.params.domain || 'example.org').trim();
      const res = await fetchWithPolicy(
        connector,
        connector.endpoint,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ domain }),
        },
        2,
        policyOpts
      );
      if (res.status >= 400) throw new Error(`IntoDNS.ai merespons HTTP ${res.status}.`);
      docs.push(
        makeDoc({
          investigationId: input.investigationId,
          connector,
          title: `Audit DNS & Email IntoDNS.ai: ${domain}`,
          url: connector.endpoint,
          publishedAt: null,
          excerpt: res.text.slice(0, 2200),
          httpStatus: res.status,
        })
      );
      summary = `Audit IntoDNS.ai selesai untuk ${domain}.`;
    } else if (connector.id === 'ctlogs_dev') {
      const domain = String(input.params.domain || input.params.target || 'example.org').trim();
      const limit = Math.min(20, Number(input.params.limit || 10));
      const url = `https://api.ctlogs.dev/v1/certs?domain=${encodeURIComponent(domain)}`;
      const res = await fetchWithPolicy(connector, url, {}, 2, policyOpts);
      if (res.status >= 400) throw new Error(`ctlogs.dev merespons HTTP ${res.status}.`);
      const parsed = JSON.parse(res.text) as unknown;
      const list = Array.isArray(parsed)
        ? parsed.slice(0, limit)
        : Array.isArray((parsed as { certs?: unknown[] }).certs)
          ? (parsed as { certs: unknown[] }).certs.slice(0, limit)
          : [parsed];
      docs.push(
        makeDoc({
          investigationId: input.investigationId,
          connector,
          title: `Sertifikat CT Logs: ${domain}`,
          url,
          publishedAt: null,
          excerpt: `Ditemukan ${list.length} entri sertifikat CT untuk ${domain}: ${JSON.stringify(list).slice(0, 2200)}`,
          httpStatus: res.status,
        })
      );
      summary = `${list.length} entri CT logs diambil untuk ${domain}.`;
    } else if (connector.id === 'gdelt_doc') {
      const query = String(input.params.query || 'cyber infrastructure').trim();
      const maxRecords = Math.min(15, Number(input.params.maxRecords || 8));
      const timespan = String(input.params.timespan || '7d');
      const url = `https://api.gdeltproject.org/api/v2/doc/doc?query=${encodeURIComponent(
        query
      )}&mode=ArtList&maxrecords=${maxRecords}&timespan=${encodeURIComponent(timespan)}&format=json`;
      const res = await fetchWithPolicy(connector, url, {}, 2, policyOpts);
      if (res.status === 429) {
        throw new Error(
          'HTTP 429 RATE_LIMITED: GDELT membatasi 1 permintaan setiap 5 detik. Tunggu ±6 detik lalu coba lagi.'
        );
      }
      if (res.status >= 400) throw new Error(`GDELT API merespons HTTP ${res.status}.`);
      const articles = parseGdeltArticles(res.text, res.status).slice(0, maxRecords);
      for (const art of articles) {
        if (!art.url) continue;
        docs.push(
          makeDoc({
            investigationId: input.investigationId,
            connector,
            title: art.title || art.url,
            url: art.url,
            publishedAt: art.seendate || null,
            excerpt: `Artikel berita GDELT dari domain ${art.domain || 'tidak diketahui'}: "${art.title || '-'}" (terlihat: ${art.seendate || '-'}). Sumber: GDELT 2.0 DOC API.`,
            httpStatus: res.status,
            language: (art.language || 'en').slice(0, 5).toLowerCase(),
          })
        );
      }
      summary = `${docs.length} artikel berita publik diambil dari GDELT untuk "${query}".`;
    } else if (connector.id === 'gnews_search') {
      const query = String(input.params.query || '').trim();
      const topic = String(input.params.topic || '').trim();
      const period = String(input.params.period || '7d').trim();
      const maxResults = Math.min(15, Math.max(1, Number(input.params.maxResults || 8)));
      const locale = normalizeGNewsLocale(
        input.params.language ? String(input.params.language) : undefined,
        input.params.country ? String(input.params.country) : undefined
      );
      const rssUrl = buildGNewsRssUrl({
        query: query || (!topic ? 'teknologi siber indonesia' : ''),
        topic,
        language: locale.language,
        country: locale.country,
        period,
        maxResults,
      });

      const res = await fetchWithPolicy(connector, rssUrl, {}, 2, policyOpts);
      if (res.status >= 400) {
        throw new Error(`Google News RSS merespons HTTP ${res.status}.`);
      }

      const items = parseGNewsRssXml(res.text, maxResults);
      // Decode canonical publisher URLs for top articles without exceeding connector deadline
      const decodeBudget = Math.min(items.length, 6);
      const decodeHelper = async (targetUrl: string, reqInit?: RequestInit) => {
        const r = await fetchWithPolicy(connector, targetUrl, reqInit || {}, 0, {
          ...policyOpts,
          deadline: Math.min(policyOpts.deadline ?? Date.now() + 10_000, Date.now() + 6_000),
        });
        return { status: r.status, text: r.text };
      };

      const decodedUrls = await Promise.all(
        items.map((item, idx) =>
          idx < decodeBudget
            ? decodeGoogleNewsUrl(item.link, decodeHelper).catch(() => item.link)
            : Promise.resolve(item.link)
        )
      );

      for (let i = 0; i < items.length; i++) {
        const item = items[i];
        const canonicalUrl = decodedUrls[i] || item.link;
        const publisherInfo = item.publisher ? `Penerbit: ${item.publisher}` : 'Penerbit: Google News';
        const excerptParts = [
          item.title,
          publisherInfo,
          item.publishedAt ? `Terbit: ${item.publishedAt}` : '',
          item.description && item.description !== item.title ? item.description : '',
          canonicalUrl !== item.link ? `URL Asli: ${canonicalUrl}` : '',
        ].filter(Boolean);

        docs.push(
          makeDoc({
            investigationId: input.investigationId,
            connector,
            title: item.title,
            url: canonicalUrl,
            publishedAt: item.publishedAt,
            excerpt: excerptParts.join(' | '),
            httpStatus: res.status,
            language: locale.language,
          })
        );
      }

      const decodedCount = decodedUrls.filter((u, idx) => u !== items[idx]?.link).length;
      summary = `${docs.length} berita Google News (${locale.country}:${locale.language}) diambil${
        decodedCount > 0 ? ` (${decodedCount} URL penerbit asli terdekode)` : ''
      }.`;
    } else if (connector.id === 'rss_feed') {
      const feedUrl = String(
        input.params.feedUrl || 'https://www.cisa.gov/cybersecurity-advisories/all.xml'
      ).trim();
      const limit = Math.min(15, Number(input.params.limit || 8));
      const res = await fetchWithPolicy(connector, feedUrl, {}, 2, policyOpts);
      if (res.status >= 400) throw new Error(`RSS host merespons HTTP ${res.status}.`);
      const itemRegex = /<(?:item|entry)[\s\S]*?<\/(?:item|entry)>/gi;
      const items = (res.text.match(itemRegex) || []).slice(0, limit);
      for (const item of items) {
        const titleMatch = item.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
        const linkMatch =
          item.match(/<link[^>]*href=["']([^"']+)["']/i) ||
          item.match(/<link[^>]*>([\s\S]*?)<\/link>/i);
        const descMatch =
          item.match(/<description[^>]*>([\s\S]*?)<\/description>/i) ||
          item.match(/<summary[^>]*>([\s\S]*?)<\/summary>/i);
        const dateMatch =
          item.match(/<pubDate[^>]*>([\s\S]*?)<\/pubDate>/i) ||
          item.match(/<updated[^>]*>([\s\S]*?)<\/updated>/i);

        const title = decodeXmlEntities(stripHtmlTags(titleMatch?.[1] || 'Item RSS'));
        const link = decodeXmlEntities((linkMatch?.[1] || feedUrl).trim());
        const desc = decodeXmlEntities(stripHtmlTags(descMatch?.[1] || title));
        const pub = dateMatch?.[1]?.trim() || null;

        docs.push(
          makeDoc({
            investigationId: input.investigationId,
            connector,
            title,
            url: link.startsWith('http') ? link : feedUrl,
            publishedAt: pub,
            excerpt: desc,
            httpStatus: res.status,
          })
        );
      }
      summary = `${docs.length} item RSS/Atom diekstrak dari umpan.`;
    } else if (connector.id === 'osm_overpass') {
      const lat = Number(input.params.lat ?? -6.2);
      const lon = Number(input.params.lon ?? 106.8166);
      const radius = Math.min(5000, Math.max(100, Number(input.params.radiusMeters ?? 1500)));
      const amenity = String(input.params.amenity || 'telecom').replace(/[^a-zA-Z0-9_-]/g, '');
      const ql = `[out:json][timeout:10];(node["amenity"="${amenity}"](around:${radius},${lat},${lon});node["telecom"](around:${radius},${lat},${lon}););out 15;`;
      const res = await fetchWithPolicy(
        connector,
        connector.endpoint,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: 'data=' + encodeURIComponent(ql),
        },
        2,
        policyOpts
      );
      if (res.status >= 400) throw new Error(`Overpass API merespons HTTP ${res.status}.`);
      const parsed = JSON.parse(res.text) as { elements?: Array<Record<string, unknown>> };
      const elements = Array.isArray(parsed.elements) ? parsed.elements.slice(0, 15) : [];
      docs.push(
        makeDoc({
          investigationId: input.investigationId,
          connector,
          title: `Data Geospasial OSM (${lat}, ${lon}, r=${radius}m)`,
          url: `${connector.endpoint}?q=${encodeURIComponent(amenity)}`,
          publishedAt: null,
          excerpt: `Ditemukan ${elements.length} node spasial di sekitar (${lat}, ${lon}): ${JSON.stringify(elements).slice(0, 2200)}`,
          httpStatus: res.status,
        })
      );
      summary = `${elements.length} fitur geospasial diambil dari OpenStreetMap Overpass.`;
    } else if (connector.id === 'wayback_available' || connector.id === 'wayback_cdx') {
      const target = String(input.params.url || input.params.target || 'example.org').trim();
      const limit = Math.min(15, Number(input.params.limit || 8));
      const url =
        connector.id === 'wayback_available'
          ? `https://archive.org/wayback/available?url=${encodeURIComponent(target)}`
          : `https://web.archive.org/cdx/search/cdx?url=${encodeURIComponent(
              target
            )}&output=json&limit=${limit}`;
      const res = await fetchWithPolicy(connector, url, {}, 2, policyOpts);
      if (res.status >= 400) throw new Error(`Wayback API merespons HTTP ${res.status}.`);
      docs.push(
        makeDoc({
          investigationId: input.investigationId,
          connector,
          title: `Arsip Wayback Machine: ${target}`,
          url,
          publishedAt: null,
          excerpt: res.text.slice(0, 2500),
          httpStatus: res.status,
        })
      );
      summary = `Snapshot historis Wayback Machine diambil untuk ${target}.`;
    } else if (connector.id === 'pypi_json' || connector.id === 'npm_registry') {
      const pkg = String(input.params.packageName || 'next').trim();
      const ecosystem = String(
        input.params.ecosystem || (connector.id === 'pypi_json' ? 'pypi' : 'npm')
      ).toLowerCase();
      const isPypi = connector.id === 'pypi_json';
      // npm serves the full packument (often >1.5MB); the /latest manifest is small and sufficient.
      const effectiveUrl = isPypi
        ? `https://pypi.org/pypi/${encodeURIComponent(pkg)}/json`
        : `https://registry.npmjs.org/${encodeURIComponent(pkg)}/latest`;
      const res = await fetchWithPolicy(connector, effectiveUrl, {}, 2, policyOpts);
      if (res.status >= 400) throw new Error(`Registri paket merespons HTTP ${res.status}.`);
      const data = JSON.parse(res.text) as Record<string, unknown>;
      const latestVersion = isPypi
        ? (data.info as { version?: string } | undefined)?.version
        : typeof data.version === 'string'
          ? data.version
          : undefined;
      const desc = isPypi
        ? (data.info as { summary?: string } | undefined)?.summary
        : typeof data.description === 'string'
          ? data.description
          : '';
      docs.push(
        makeDoc({
          investigationId: input.investigationId,
          connector,
          title: `Paket ${ecosystem}: ${pkg} (${latestVersion || 'versi?'})`,
          url: effectiveUrl,
          publishedAt: null,
          excerpt: `Paket ${pkg} (${ecosystem}), versi terbaru: ${latestVersion || '-'}. Deskripsi: ${desc || '-'}.`,
          httpStatus: res.status,
        })
      );
      summary = `Metadata paket ${pkg} (${ecosystem}) diperoleh.`;
    } else if (connector.id === 'osv_api') {
      const pkg = String(input.params.packageName || 'lodash').trim();
      const ecosystem = String(input.params.ecosystem || 'npm');
      const res = await fetchWithPolicy(
        connector,
        connector.endpoint,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ package: { name: pkg, ecosystem } }),
        },
        2,
        policyOpts
      );
      if (res.status >= 400) throw new Error(`OSV API merespons HTTP ${res.status}.`);
      const data = JSON.parse(res.text) as {
        vulns?: Array<{ id: string; summary?: string; published?: string }>;
      };
      const vulns = Array.isArray(data.vulns) ? data.vulns.slice(0, 10) : [];
      for (const v of vulns) {
        docs.push(
          makeDoc({
            investigationId: input.investigationId,
            connector,
            title: `Kerentanan ${v.id} pada ${pkg} (${ecosystem})`,
            url: `https://osv.dev/vulnerability/${encodeURIComponent(v.id)}`,
            publishedAt: v.published || null,
            excerpt: `${v.id}: ${v.summary || 'Advisori kerentanan OSV.'}`,
            httpStatus: res.status,
          })
        );
      }
      if (vulns.length === 0) {
        docs.push(
          makeDoc({
            investigationId: input.investigationId,
            connector,
            title: `Hasil OSV ${pkg} (${ecosystem}): 0 CVE tercatat`,
            url: `https://osv.dev/list?q=${encodeURIComponent(pkg)}`,
            publishedAt: null,
            excerpt: `Tidak ditemukan catatan kerentanan aktif di OSV untuk ${pkg} (${ecosystem}).`,
            httpStatus: res.status,
          })
        );
      }
      summary = `${vulns.length} catatan kerentanan OSV ditemukan untuk ${pkg}.`;
    } else if (connector.id === 'stackexchange_api') {
      const q = String(input.params.query || 'dnssec').trim();
      const url = `https://api.stackexchange.com/2.3/search/advanced?order=desc&sort=relevance&q=${encodeURIComponent(
        q
      )}&site=stackoverflow&pagesize=5`;
      const res = await fetchWithPolicy(connector, url, {}, 2, policyOpts);
      if (res.status >= 400) throw new Error(`StackExchange API merespons HTTP ${res.status}.`);
      const data = JSON.parse(res.text) as {
        items?: Array<{ title?: string; link?: string; creation_date?: number; score?: number }>;
      };
      for (const item of data.items || []) {
        if (!item.link) continue;
        docs.push(
          makeDoc({
            investigationId: input.investigationId,
            connector,
            title: item.title || 'Diskusi StackOverflow',
            url: item.link,
            publishedAt: item.creation_date
              ? new Date(item.creation_date * 1000).toISOString()
              : null,
            excerpt: `Diskusi teknis StackOverflow (skor ${item.score ?? 0}): ${item.title || ''}`,
            httpStatus: res.status,
          })
        );
      }
      summary = `${docs.length} diskusi teknis StackOverflow diambil.`;
    } else if (connector.id === 'public_url_fetch') {
      const targetUrl = String(input.params.url || 'https://example.org').trim();
      let directRes: { status: number; text: string; contentType: string } | null = null;
      let directError: Error | null = null;

      try {
        directRes = await fetchWithPolicy(connector, targetUrl, {}, 2, policyOpts);
      } catch (err) {
        directError = err instanceof Error ? err : new Error('Gagal mengambil URL publik.');
        const errMsg = directError.message;
        if (
          input.fetchFn ||
          input.abortSignal?.aborted ||
          /SSRF|privat|lokal|fail-closed|diblokir|batas aman|AbortSignal|URL tidak valid|Protokol|Kredensial dalam URL/i.test(
            errMsg
          )
        ) {
          throw directError;
        }
      }

      let extractedTitle = targetUrl;
      let extractedPublishedAt: string | null = null;
      let extractedExcerpt = '';
      let effectiveStatus = directRes?.status ?? 200;
      let needsEscalation = false;

      if (directError) {
        needsEscalation = true;
      } else if (directRes) {
        if (directRes.status >= 400) {
          needsEscalation = true;
        } else {
          const isHtml =
            /html/i.test(directRes.contentType) ||
            /<html|<article|<body/i.test(directRes.text.slice(0, 600));
          if (isHtml) {
            const extracted = extractArticleFromHtml(directRes.text, targetUrl);
            extractedTitle = extracted.title;
            extractedPublishedAt = extracted.publishedAt;
            extractedExcerpt = extracted.text || stripHtmlTags(directRes.text).slice(0, 2800);
          } else {
            extractedExcerpt = directRes.text.slice(0, 2800);
          }
          if (
            extractedExcerpt.trim().length < 140 ||
            /enable javascript|cloudflare|just a moment|access denied|attention required/i.test(
              extractedExcerpt.slice(0, 400)
            )
          ) {
            needsEscalation = true;
          }
        }
      }

      if (needsEscalation && !input.fetchFn) {
        await resolveAndAssertPublicHost(targetUrl, policyOpts.dnsLookupFn);
        let escalated = false;
        try {
          const fcRes = await runFirecrawlKeylessScrape({
            url: targetUrl,
            abortSignal: input.abortSignal,
          });
          if (fcRes.markdown.trim().length > extractedExcerpt.trim().length) {
            extractedTitle = fcRes.title || extractedTitle;
            extractedExcerpt = fcRes.markdown.slice(0, 3200);
            effectiveStatus = 200;
            escalated = true;
            summary = `Ekstraksi URL via fallback Firecrawl Keyless berhasil untuk ${targetUrl}.`;
          }
        } catch {
          // Continue to Tavily Extract fallback
        }

        if (!escalated && resolveTavilyApiKey()) {
          try {
            const tvItems = await runTavilyExtract({
              urls: [targetUrl],
              abortSignal: input.abortSignal,
            });
            const first = tvItems[0];
            if (first && first.rawContent.trim().length > extractedExcerpt.trim().length) {
              extractedExcerpt = first.rawContent.slice(0, 3200);
              effectiveStatus = 200;
              escalated = true;
              summary = `Ekstraksi URL via fallback Tavily Extract berhasil untuk ${targetUrl}.`;
            }
          } catch {
            // Fall back to reporting original fetch outcome
          }
        }

        if (!escalated && directError) {
          throw directError;
        }
        if (!escalated && directRes && directRes.status >= 400) {
          throw new Error(`Host publik merespons HTTP ${directRes.status}.`);
        }
      } else if (directError) {
        throw directError;
      } else if (directRes && directRes.status >= 400) {
        throw new Error(`Host publik merespons HTTP ${directRes.status}.`);
      }

      docs.push(
        makeDoc({
          investigationId: input.investigationId,
          connector,
          title: extractedTitle,
          url: targetUrl,
          publishedAt: extractedPublishedAt,
          excerpt: extractedExcerpt,
          httpStatus: effectiveStatus,
        })
      );
      if (!summary) {
        summary = `Ekstraksi artikel/dokumen publik selesai dari ${targetUrl}.`;
      }
    } else if (connector.id === 'groq_web_search') {
      const query = String(input.params.query || '').trim();
      const focus = input.params.focus ? String(input.params.focus).trim() : undefined;
      const language = input.params.language ? String(input.params.language).trim() : 'id';
      const result = await runGroqBrowserSearch({
        query,
        focus,
        language,
        abortSignal: input.abortSignal,
        fetchFn: input.fetchFn,
      });

      for (const cit of result.citations) {
        const snippetPart = cit.snippet ? `Ringkasan sumber: ${cit.snippet}` : '';
        const excerpt = [
          `[Tier 2 Discovery: Groq browser_search (${result.model})]`,
          `Judul: ${cit.title}`,
          `Domain: ${cit.domain || '-'}`,
          `URL: ${cit.url}`,
          snippetPart,
        ]
          .filter(Boolean)
          .join(' | ');

        docs.push(
          makeDoc({
            investigationId: input.investigationId,
            connector,
            title: cit.title || cit.url,
            url: cit.url,
            publishedAt: null,
            excerpt,
            httpStatus: 200,
            language: language.slice(0, 5),
          })
        );
      }

      if (result.summary) {
        docs.push(
          makeDoc({
            investigationId: input.investigationId,
            connector,
            title: `Sintesis Penemuan Web Tier 2: ${query.slice(0, 120)}`,
            url: `https://console.groq.com/docs/browser-search?q=${encodeURIComponent(query)}`,
            publishedAt: null,
            excerpt: `[Ringkasan Penemuan Groq browser_search — petunjuk awal untuk verifikasi lanjutan] ${result.summary}`,
            httpStatus: 200,
            language: language.slice(0, 5),
          })
        );
      }

      summary = `${result.citations.length} tautan penemuan web Tier 2 ditemukan via Groq browser_search (${result.model}).`;
    } else if (connector.id === 'tavily_search') {
      const query = String(input.params.query || '').trim();
      const topicRaw = String(input.params.topic || 'general');
      const topic: 'general' | 'news' | 'finance' =
        topicRaw === 'news' || topicRaw === 'finance' ? topicRaw : 'general';
      const searchDepth = input.params.searchDepth === 'advanced' ? 'advanced' : 'basic';
      const maxResults =
        typeof input.params.maxResults === 'number' ? input.params.maxResults : 7;
      const timeRangeRaw = typeof input.params.timeRange === 'string' ? input.params.timeRange : undefined;
      const timeRange =
        timeRangeRaw === 'day' ||
        timeRangeRaw === 'week' ||
        timeRangeRaw === 'month' ||
        timeRangeRaw === 'year'
          ? timeRangeRaw
          : undefined;

      const tvRes = await runTavilySearch({
        query,
        topic,
        searchDepth,
        maxResults,
        timeRange,
        includeAnswer: true,
        abortSignal: input.abortSignal,
        fetchFn: input.fetchFn,
      });

      for (const item of tvRes.results) {
        docs.push(
          makeDoc({
            investigationId: input.investigationId,
            connector,
            title: item.title,
            url: item.url,
            publishedAt: item.publishedDate,
            excerpt: `[Tavily Search (${tvRes.mode}, skor ${item.score.toFixed(2)})] ${item.content}`,
            httpStatus: 200,
          })
        );
      }

      if (tvRes.answer) {
        docs.push(
          makeDoc({
            investigationId: input.investigationId,
            connector,
            title: `Sintesis Tavily: ${query.slice(0, 110)}`,
            url: `https://api.tavily.com/search?q=${encodeURIComponent(query)}`,
            publishedAt: null,
            excerpt: `[Ringkasan Jawaban Tavily (${tvRes.mode})] ${tvRes.answer}`,
            httpStatus: 200,
          })
        );
      }

      summary = `${tvRes.results.length} sumber web ditemukan via Tavily Search (${tvRes.mode}).`;
    } else if (connector.id === 'firecrawl_keyless') {
      const targetUrl =
        typeof input.params.url === 'string' ? input.params.url.trim() : '';
      const mode =
        input.params.mode === 'scrape' || (targetUrl && !input.params.query)
          ? 'scrape'
          : 'search';

      if (mode === 'scrape') {
        if (!targetUrl) {
          throw new Error('Parameter url wajib diisi untuk mode scrape pada firecrawl_keyless.');
        }
        await resolveAndAssertPublicHost(targetUrl, policyOpts.dnsLookupFn);
        const scraped = await runFirecrawlKeylessScrape({
          url: targetUrl,
          abortSignal: input.abortSignal,
          fetchFn: input.fetchFn,
        });
        docs.push(
          makeDoc({
            investigationId: input.investigationId,
            connector,
            title: scraped.title,
            url: scraped.url,
            publishedAt: null,
            excerpt:
              scraped.markdown.slice(0, 3200) ||
              scraped.description ||
              `Halaman ${scraped.url} tidak menghasilkan markdown.`,
            httpStatus: 200,
          })
        );
        summary = `Scrape markdown Firecrawl Keyless selesai untuk ${scraped.url}.`;
      } else {
        const query = String(input.params.query || targetUrl || '').trim();
        const limit = typeof input.params.limit === 'number' ? input.params.limit : 5;
        const fcRes = await runFirecrawlKeylessSearch({
          query,
          limit,
          abortSignal: input.abortSignal,
          fetchFn: input.fetchFn,
        });

        for (const item of fcRes.items) {
          const snippet = (item.markdown || item.description || '').slice(0, 2200);
          docs.push(
            makeDoc({
              investigationId: input.investigationId,
              connector,
              title: item.title,
              url: item.url,
              publishedAt: null,
              excerpt: `[Firecrawl Keyless Search] ${snippet || item.url}`,
              httpStatus: 200,
            })
          );
        }
        summary = `${fcRes.items.length} sumber web ditemukan via Firecrawl Keyless.`;
      }
    } else if (connector.id === 'gemini_web_search') {
      const query = String(input.params.query || '').trim();
      const focus = input.params.focus ? String(input.params.focus).trim() : undefined;
      const language = input.params.language ? String(input.params.language).trim() : 'id';

      const gmRes = await runGeminiLastResortSearch({
        query,
        focus,
        language,
        abortSignal: input.abortSignal,
        generateContentFn: input.geminiGenerateFn,
      });

      for (const cit of gmRes.citations) {
        docs.push(
          makeDoc({
            investigationId: input.investigationId,
            connector,
            title: cit.title || cit.url,
            url: cit.url,
            publishedAt: null,
            excerpt: `[Last-Resort Google Search Grounding via ${gmRes.model}] Domain: ${cit.domain || '-'} | URL: ${cit.url}`,
            httpStatus: 200,
            language: language.slice(0, 5),
          })
        );
      }

      if (gmRes.summary) {
        docs.push(
          makeDoc({
            investigationId: input.investigationId,
            connector,
            title: `Pencarian Jalan Terakhir (Gemini Search): ${query.slice(0, 100)}`,
            url: `https://www.google.com/search?q=${encodeURIComponent(query)}`,
            publishedAt: null,
            excerpt: `[Sintesis Grounding Gemini (${gmRes.model}) — Pencarian Jalan Terakhir] ${gmRes.summary}`,
            httpStatus: 200,
            language: language.slice(0, 5),
          })
        );
      }

      summary = `${gmRes.citations.length} sitasi Google Search ditemukan via Gemini Last-Resort (${gmRes.model}).`;
    }

    // Reset circuit breaker on success
    circuitBreakers.delete(connector.id);
    responseCache.set(requestSignature, {
      expiresAt: Date.now() + connector.cacheTtlSeconds * 1000,
      documents: docs,
      rawSummary: summary,
    });

    return {
      connectorId: connector.id,
      requestSignature,
      status: 'COMPLETED',
      cached: false,
      executionTimeMs: Date.now() - started,
      documents: docs,
      rawSummary: summary,
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Kegagalan eksekusi konektor.';
    const isAborted = input.abortSignal?.aborted || msg.includes('AbortSignal');
    if (!isAborted) {
      const cur = circuitBreakers.get(connector.id) ?? { failures: 0, openedUntil: 0 };
      const nextFailures = cur.failures + 1;
      circuitBreakers.set(connector.id, {
        failures: nextFailures,
        openedUntil: nextFailures >= 3 ? Date.now() + 30_000 : 0,
      });
    }

    const isRateLimited = msg.includes('429') || msg.includes('RATE_LIMITED');
    if (isRateLimited) {
      connectorCooldownUntil.set(connector.id, Date.now() + THROTTLE_COOLDOWN_MS);
    } else if (/Koneksi ke sumber gagal|Waktu tunggu konektor|Batas waktu total/.test(msg)) {
      connectorUnreachableUntil.set(connector.id, Date.now() + UNREACHABLE_COOLDOWN_MS);
    }
    return {
      connectorId: connector.id,
      requestSignature,
      status: isAborted ? 'CANCELLED' : isRateLimited ? 'RATE_LIMITED' : 'FAILED',
      cached: false,
      executionTimeMs: Date.now() - started,
      documents: [],
      rawSummary: `Konektor ${connector.name} gagal: ${msg}`,
      error: msg,
    };
  }
}
