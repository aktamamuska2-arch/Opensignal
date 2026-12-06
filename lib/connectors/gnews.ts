import { validatePublicUrlForFetch } from '@/lib/opensignal/security';

export interface GNewsSearchParams {
  query?: string;
  topic?: string;
  language?: string;
  country?: string;
  period?: string;
  maxResults?: number;
}

export interface GNewsArticleItem {
  title: string;
  link: string;
  decodedUrl: string;
  publishedAt: string | null;
  description: string;
  publisher: string | null;
  publisherUrl: string | null;
}

export interface ExtractedHtmlArticle {
  title: string;
  description: string;
  publishedAt: string | null;
  author: string | null;
  text: string;
}

const VALID_GNEWS_TOPICS = new Set([
  'WORLD',
  'NATION',
  'BUSINESS',
  'TECHNOLOGY',
  'ENTERTAINMENT',
  'SPORTS',
  'SCIENCE',
  'HEALTH',
]);

export function decodeHtmlXmlEntities(input: string): string {
  return input
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&#(\d+);/g, (_, code) => {
      const n = Number(code);
      return Number.isFinite(n) ? String.fromCodePoint(n) : _;
    })
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => {
      const n = parseInt(hex, 16);
      return Number.isFinite(n) ? String.fromCodePoint(n) : _;
    })
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&nbsp;/g, ' ');
}

function stripTags(html: string): string {
  return decodeHtmlXmlEntities(html)
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function normalizeGNewsLocale(language?: string, country?: string): {
  language: string;
  country: string;
  hl: string;
  gl: string;
  ceid: string;
} {
  const cleanLang = (language || 'id')
    .trim()
    .toLowerCase()
    .replace(/[^a-z-]/g, '')
    .split('-')[0] || 'id';
  const cleanCountry = (country || (cleanLang === 'id' ? 'ID' : 'US'))
    .trim()
    .toUpperCase()
    .replace(/[^A-Z]/g, '')
    .slice(0, 2) || 'US';

  const hl = cleanLang === 'en' && cleanCountry === 'US' ? 'en-US' : cleanLang;
  const gl = cleanCountry;
  const ceid = `${gl}:${cleanLang}`;
  return { language: cleanLang, country: gl, hl, gl, ceid };
}

export function buildGNewsRssUrl(params: GNewsSearchParams): string {
  const { hl, gl, ceid } = normalizeGNewsLocale(params.language, params.country);
  const rawQuery = (params.query || '').trim();
  const rawTopic = (params.topic || '').trim().toUpperCase();
  const period = (params.period || '').trim();

  if (rawQuery) {
    let q = rawQuery;
    if (period && !/\b(?:when|after|before):/i.test(q)) {
      const safePeriod = period.replace(/[^0-9a-zA-Z]/g, '');
      if (safePeriod) {
        q = `${q} when:${safePeriod}`;
      }
    }
    return `https://news.google.com/rss/search?q=${encodeURIComponent(q)}&hl=${encodeURIComponent(
      hl
    )}&gl=${encodeURIComponent(gl)}&ceid=${encodeURIComponent(ceid)}`;
  }

  if (rawTopic && VALID_GNEWS_TOPICS.has(rawTopic)) {
    return `https://news.google.com/rss/headlines/section/topic/${rawTopic}?hl=${encodeURIComponent(
      hl
    )}&gl=${encodeURIComponent(gl)}&ceid=${encodeURIComponent(ceid)}`;
  }

  return `https://news.google.com/rss?hl=${encodeURIComponent(hl)}&gl=${encodeURIComponent(
    gl
  )}&ceid=${encodeURIComponent(ceid)}`;
}

export function parseGNewsRssXml(xml: string, maxResults = 10): GNewsArticleItem[] {
  const items: GNewsArticleItem[] = [];
  const itemMatches = xml.match(/<item[\s\S]*?<\/item>/gi) || [];
  const limit = Math.max(1, Math.min(30, maxResults));

  for (const itemXml of itemMatches.slice(0, limit)) {
    const titleRaw = itemXml.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] || '';
    const linkRaw = itemXml.match(/<link[^>]*>([\s\S]*?)<\/link>/i)?.[1] || '';
    const pubDateRaw = itemXml.match(/<pubDate[^>]*>([\s\S]*?)<\/pubDate>/i)?.[1] || '';
    const descRaw = itemXml.match(/<description[^>]*>([\s\S]*?)<\/description>/i)?.[1] || '';
    const sourceMatch = itemXml.match(
      /<source(?:\s+url=["']([^"']+)["'])?[^>]*>([\s\S]*?)<\/source>/i
    );

    const title = stripTags(titleRaw) || 'Artikel Berita Google News';
    const link = decodeHtmlXmlEntities(linkRaw).trim();
    if (!link || !link.startsWith('http')) continue;

    const description = stripTags(descRaw);
    const publisher = sourceMatch?.[2] ? stripTags(sourceMatch[2]) : null;
    const publisherUrl = sourceMatch?.[1] ? decodeHtmlXmlEntities(sourceMatch[1]).trim() : null;

    let publishedAt: string | null = null;
    if (pubDateRaw.trim()) {
      const parsedDate = new Date(pubDateRaw.trim());
      publishedAt = Number.isNaN(parsedDate.getTime())
        ? pubDateRaw.trim()
        : parsedDate.toISOString();
    }

    items.push({
      title,
      link,
      decodedUrl: link,
      publishedAt,
      description,
      publisher,
      publisherUrl,
    });
  }

  return items;
}

/**
 * Attempts offline base64url decoding for legacy Google News RSS article links (`CBMi...`).
 * Modern Google News links carry encrypted `AU_yqL...` payloads and return null here so
 * `decodeGoogleNewsUrl` can resolve them via DotsSplashUi batchexecute.
 */
export function tryDecodeLegacyGNewsBase64Url(googleUrl: string): string | null {
  try {
    const parsed = new URL(googleUrl);
    if (!parsed.hostname.endsWith('news.google.com')) {
      return validatePublicUrlForFetch(googleUrl).valid ? googleUrl : null;
    }
    const parts = parsed.pathname.split('/').filter(Boolean);
    const idx = parts.findIndex((p) => p === 'articles' || p === 'read');
    const token = idx >= 0 ? parts[idx + 1] : parts[parts.length - 1];
    if (!token) return null;

    const normalized = token.replace(/-/g, '+').replace(/_/g, '/');
    const padLen = (4 - (normalized.length % 4)) % 4;
    const buf = Buffer.from(normalized + '='.repeat(padLen), 'base64');
    const rawStr = buf.toString('latin1');

    // Modern Google News tokens contain AU_yqL markers and require batchexecute RPC
    if (rawStr.includes('AU_yqL')) return null;

    const urlMatch = rawStr.match(/https?:\/\/[A-Za-z0-9\-._~:/?#[\]@!$&'()*+,;=%]+/);
    if (!urlMatch) return null;

    const candidate = urlMatch[0];
    if (!validatePublicUrlForFetch(candidate).valid) return null;
    if (new URL(candidate).hostname.endsWith('news.google.com')) return null;
    return candidate;
  } catch {
    return null;
  }
}

export type GNewsFetchFn = (
  url: string,
  init?: RequestInit
) => Promise<{ status: number; text: string }>;

/**
 * Decodes a Google News RSS interstitial link (`https://news.google.com/rss/articles/...`)
 * into its canonical publisher URL, following the `ranahaani/GNews` / `DotsSplashUi` approach.
 */
export async function decodeGoogleNewsUrl(
  googleUrl: string,
  fetchHelper?: GNewsFetchFn
): Promise<string> {
  const legacyDecoded = tryDecodeLegacyGNewsBase64Url(googleUrl);
  if (legacyDecoded) return legacyDecoded;

  if (!fetchHelper) return googleUrl;

  try {
    const parsed = new URL(googleUrl);
    if (!parsed.hostname.endsWith('news.google.com')) {
      return googleUrl;
    }

    const articleRes = await fetchHelper(googleUrl, {
      method: 'GET',
      headers: {
        Accept: 'text/html,application/xhtml+xml',
        'Accept-Language': 'en-US,en;q=0.9,id;q=0.8',
      },
    });
    if (articleRes.status >= 400 || !articleRes.text) {
      return googleUrl;
    }

    const sg = articleRes.text.match(/data-n-a-sg=["']([^"']+)["']/i)?.[1];
    const ts = articleRes.text.match(/data-n-a-ts=["']([^"']+)["']/i)?.[1];
    const id = articleRes.text.match(/data-n-a-id=["']([^"']+)["']/i)?.[1];
    if (!sg || !ts || !id) {
      return googleUrl;
    }

    const safeTs = /^\d+$/.test(ts) ? ts : JSON.stringify(ts);
    const inner = JSON.stringify([
      'garturlreq',
      [
        ['X', 'X', ['X', 'X'], null, null, 1, 1, 'US:en', null, 1, null, null, null, null, null, 0, 1],
        'X',
        'X',
        1,
        [1, 1, 1],
        1,
        1,
        null,
        0,
        0,
        null,
        0,
      ],
      id,
      Number(safeTs),
      sg,
    ]);
    const outer = JSON.stringify([[['Fbv4je', inner]]]);
    const body = `f.req=${encodeURIComponent(outer)}`;

    const rpcRes = await fetchHelper('https://news.google.com/_/DotsSplashUi/data/batchexecute', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8',
      },
      body,
    });
    if (rpcRes.status >= 400 || !rpcRes.text) {
      return googleUrl;
    }

    const match = rpcRes.text.match(/garturlres\\+",\\+"(https?:[^"\\]+)/);
    if (!match?.[1]) {
      return googleUrl;
    }

    const unescaped = match[1]
      .replace(/\\u003d/gi, '=')
      .replace(/\\u0026/gi, '&')
      .replace(/\\\//g, '/');

    return validatePublicUrlForFetch(unescaped).valid ? unescaped : googleUrl;
  } catch {
    return googleUrl;
  }
}

function getMetaContent(html: string, keys: string[]): string | null {
  for (const key of keys) {
    const escaped = key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const regexA = new RegExp(
      `<meta[^>]+(?:name|property)=["']${escaped}["'][^>]+content=["']([\\s\\S]*?)["'][^>]*>`,
      'i'
    );
    const regexB = new RegExp(
      `<meta[^>]+content=["']([\\s\\S]*?)["'][^>]+(?:name|property)=["']${escaped}["'][^>]*>`,
      'i'
    );
    const m = html.match(regexA) || html.match(regexB);
    if (m?.[1]) {
      const cleaned = decodeHtmlXmlEntities(m[1]).replace(/\s+/g, ' ').trim();
      if (cleaned) return cleaned;
    }
  }
  return null;
}

function extractJsonLdSignals(html: string): {
  headline?: string;
  description?: string;
  datePublished?: string;
  author?: string;
  articleBody?: string;
} {
  const scripts = html.match(/<script[^>]+type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi) || [];
  const out: {
    headline?: string;
    description?: string;
    datePublished?: string;
    author?: string;
    articleBody?: string;
  } = {};

  const visit = (node: unknown) => {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) {
      for (const item of node) visit(item);
      return;
    }
    const obj = node as Record<string, unknown>;
    if (!out.headline && typeof obj.headline === 'string') out.headline = obj.headline.trim();
    if (!out.description && typeof obj.description === 'string') out.description = obj.description.trim();
    if (!out.datePublished && typeof obj.datePublished === 'string') {
      out.datePublished = obj.datePublished.trim();
    }
    if (!out.articleBody && typeof obj.articleBody === 'string') {
      out.articleBody = obj.articleBody.trim();
    }
    if (!out.author && obj.author) {
      if (typeof obj.author === 'string') out.author = obj.author.trim();
      else if (Array.isArray(obj.author) && obj.author[0] && typeof obj.author[0] === 'object') {
        const name = (obj.author[0] as Record<string, unknown>).name;
        if (typeof name === 'string') out.author = name.trim();
      } else if (typeof obj.author === 'object') {
        const name = (obj.author as Record<string, unknown>).name;
        if (typeof name === 'string') out.author = name.trim();
      }
    }
    if (obj['@graph']) visit(obj['@graph']);
  };

  for (const scriptTag of scripts.slice(0, 6)) {
    const inner = scriptTag.replace(/^<script[^>]*>/i, '').replace(/<\/script>$/i, '').trim();
    if (!inner) continue;
    try {
      visit(JSON.parse(inner));
    } catch {
      // Ignore malformed JSON-LD script blocks
    }
  }
  return out;
}

/**
 * Smart HTML article extractor for `public_url_fetch`: prioritizes metadata (OpenGraph + JSON-LD)
 * and clean paragraph content inside `<article>`/`<main>` while discarding navigation/chrome noise.
 */
export function extractArticleFromHtml(html: string, fallbackUrl: string): ExtractedHtmlArticle {
  const jsonLd = extractJsonLdSignals(html);
  const ogTitle = getMetaContent(html, ['og:title', 'twitter:title']);
  const titleTag = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1];
  const title = (
    ogTitle ||
    jsonLd.headline ||
    (titleTag ? stripTags(titleTag) : '') ||
    fallbackUrl
  ).slice(0, 240);

  const description =
    getMetaContent(html, ['og:description', 'twitter:description', 'description']) ||
    jsonLd.description ||
    '';

  const publishedRaw =
    getMetaContent(html, ['article:published_time', 'og:published_time', 'pubdate', 'date']) ||
    jsonLd.datePublished ||
    null;

  let publishedAt: string | null = null;
  if (publishedRaw) {
    const d = new Date(publishedRaw);
    publishedAt = Number.isNaN(d.getTime()) ? publishedRaw : d.toISOString();
  }

  const author = getMetaContent(html, ['author', 'article:author']) || jsonLd.author || null;

  const cleanedHtml = html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, ' ')
    .replace(/<(?:nav|header|footer|aside|svg)[\s\S]*?<\/(?:nav|header|footer|aside|svg)>/gi, ' ');

  const articleRegion =
    cleanedHtml.match(/<article[^>]*>([\s\S]*?)<\/article>/i)?.[1] ||
    cleanedHtml.match(/<main[^>]*>([\s\S]*?)<\/main>/i)?.[1] ||
    cleanedHtml;

  const paragraphs = (articleRegion.match(/<p[^>]*>[\s\S]*?<\/p>/gi) || [])
    .map((p) => stripTags(p))
    .filter((p) => p.length >= 30);

  let bodyText = '';
  if (jsonLd.articleBody && jsonLd.articleBody.length > 160) {
    bodyText = decodeHtmlXmlEntities(jsonLd.articleBody).replace(/\s+/g, ' ').trim();
  } else if (paragraphs.length > 0) {
    bodyText = paragraphs.join(' ');
  } else {
    bodyText = stripTags(articleRegion);
  }

  const parts: string[] = [];
  if (description && !bodyText.startsWith(description.slice(0, 60))) {
    parts.push(`Ringkasan: ${description}`);
  }
  if (author) parts.push(`Penulis: ${author}`);
  if (publishedAt) parts.push(`Diterbitkan: ${publishedAt}`);
  if (bodyText) parts.push(bodyText);

  return {
    title,
    description,
    publishedAt,
    author,
    text: parts.join(' | ').slice(0, 3200),
  };
}
