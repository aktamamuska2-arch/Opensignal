import { invokeGroqStructuredAgent } from './groq-client';
import { resolveGroqSearchApiKey } from './groq-web-search';
import { resolveTavilyApiKey } from './tavily-search';
import { isGeminiApiKeyConfigured } from './gemini-search';
import {
  buildAdaptiveStrategySystemPrompt,
  buildDynamicPlannerSystemPrompt,
  formatEvidenceEnvelopeForAgent,
} from './prompts';
import {
  AdaptiveStrategyDecisionSchema,
  DynamicWorkflowPlanSchema,
} from './schemas';
import { CONNECTOR_MAP } from '@/lib/connectors/registry';
import type { InvestigationBundle } from '@/lib/db/types';
import { NODE_LIBRARY_MAP } from '@/lib/opensignal/node-library';
import { computeAutoLayout } from '@/lib/opensignal/workflow-rules';
import { validateWorkflowBlueprint } from '@/lib/opensignal/workflow-validation';
import type {
  AutonomyMode,
  BranchProposalAction,
  BranchProposalRecord,
  WorkflowEdge,
  WorkflowNode,
} from '@/lib/opensignal/types';

export const CONNECTOR_TO_NODE_TYPE: Record<string, string> = {
  gdelt_doc: 'acq_gdelt',
  gnews_search: 'acq_gnews',
  rss_feed: 'acq_rss',
  google_doh: 'acq_dns',
  cloudflare_doh: 'acq_dns',
  domainee_dns: 'acq_dns',
  intodns_ai: 'acq_dns',
  public_rdap: 'acq_rdap',
  ipctl_bgp: 'acq_ip_asn',
  ctlogs_dev: 'acq_cert',
  osm_overpass: 'acq_geospatial',
  wayback_available: 'acq_archive',
  wayback_cdx: 'acq_archive',
  pypi_json: 'acq_package',
  npm_registry: 'acq_package',
  osv_api: 'acq_vuln',
  stackexchange_api: 'acq_vuln',
  public_url_fetch: 'acq_url',
  groq_web_search: 'acq_groq_search',
  tavily_search: 'acq_tavily_search',
  firecrawl_keyless: 'acq_firecrawl',
  gemini_web_search: 'acq_gemini_search',
};

const CONNECTOR_ALIASES: Record<string, string> = {
  gdelt: 'gdelt_doc',
  gnews: 'gnews_search',
  google_news: 'gnews_search',
  rss: 'rss_feed',
  google_dns: 'google_doh',
  cloudflare_dns: 'cloudflare_doh',
  rdap: 'public_rdap',
  whois: 'public_rdap',
  ipctl: 'ipctl_bgp',
  bgp: 'ipctl_bgp',
  domainee: 'domainee_dns',
  intodns: 'intodns_ai',
  ctlogs: 'ctlogs_dev',
  osm: 'osm_overpass',
  wayback: 'wayback_available',
  pypi: 'pypi_json',
  npm: 'npm_registry',
  osv: 'osv_api',
  stackexchange: 'stackexchange_api',
  url_fetch: 'public_url_fetch',
  groq_search: 'groq_web_search',
  groq_browser: 'groq_web_search',
  browser_search: 'groq_web_search',
  tavily: 'tavily_search',
  firecrawl: 'firecrawl_keyless',
  gemini: 'gemini_web_search',
  gemini_search: 'gemini_web_search',
};

export interface SelectedConnectorPlanItem {
  connector_id: string;
  label: string;
  rationale: string;
  params: Record<string, string | number | boolean>;
}

export interface StrategyPlanResult {
  plannedBy: 'ai_groq' | 'deterministic_fallback';
  model: string;
  suggestedTitle: string;
  understoodIntent: string;
  strategySummary: string;
  constraintsApplied: string[];
  stopConditions: string[];
  selectedConnectors: SelectedConnectorPlanItem[];
  nodes: WorkflowNode[];
  edges: WorkflowEdge[];
  tokensUsed: number;
  warning?: string;
}

export interface AdaptiveBranchCandidate {
  connector_id: string;
  label: string;
  rationale: string;
  params: Record<string, string | number | boolean>;
  action_type: BranchProposalAction;
  isNewTarget: boolean;
}

export interface AdaptiveStrategyEvaluationResult {
  usedAI: boolean;
  model: string;
  tokensUsed: number;
  explorationPhase: 'BROAD_OVERVIEW' | 'TARGETED_DEEP_DIVE' | 'QUESTION_SYNTHESIS';
  strategyMode:
    | 'EXPAND_LEADS'
    | 'RESOLVE_CONTRADICTION'
    | 'FILL_DATA_GAP'
    | 'PIVOT_SOURCE'
    | 'CONCLUDE';
  shouldContinue: boolean;
  crucialNewInformation: boolean;
  crucialInfoSummary: string;
  adaptationReason: string;
  candidates: AdaptiveBranchCandidate[];
}

export function normalizeConnectorId(rawId: string): string {
  const cleaned = rawId.trim().toLowerCase();
  return CONNECTOR_ALIASES[cleaned] ?? cleaned;
}

export function sanitizeConnectorParams(
  connectorId: string,
  rawParams: Record<string, unknown> | undefined,
  fallbackHints: { domain?: string; ip?: string; asn?: string; pkg?: string; ecosystem?: string; url?: string; query?: string }
): Record<string, string | number | boolean> {
  const clean: Record<string, string | number | boolean> = {};
  if (rawParams && typeof rawParams === 'object') {
    for (const [k, v] of Object.entries(rawParams)) {
      if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') {
        clean[k] = v;
      } else if (v !== null && v !== undefined) {
        clean[k] = String(v);
      }
    }
  }

  const defaultQuery = fallbackHints.query || fallbackHints.domain || fallbackHints.pkg || 'cybersecurity';
  const defaultDomain = fallbackHints.domain || 'example.org';

  if (connectorId === 'google_doh' || connectorId === 'cloudflare_doh') {
    clean.target = String(clean.target || clean.domain || defaultDomain).trim();
    clean.recordTypes = String(clean.recordTypes || 'A,MX,TXT,NS');
    clean.provider = connectorId === 'cloudflare_doh' ? 'cloudflare' : 'google';
  } else if (connectorId === 'domainee_dns' || connectorId === 'intodns_ai') {
    clean.target = String(clean.target || clean.domain || defaultDomain).trim();
  } else if (connectorId === 'public_rdap') {
    const tgt = String(clean.target || clean.domain || fallbackHints.ip || defaultDomain).trim();
    clean.target = tgt;
    clean.targetKind = /^\d{1,3}(\.\d{1,3}){3}$/.test(tgt) ? 'ip' : 'domain';
  } else if (connectorId === 'ipctl_bgp') {
    clean.target = String(clean.target || fallbackHints.ip || fallbackHints.asn || '1.1.1.1').trim();
  } else if (connectorId === 'ctlogs_dev') {
    clean.domain = String(clean.domain || clean.target || defaultDomain).trim();
    clean.limit = Number(clean.limit || 10) || 10;
  } else if (connectorId === 'wayback_available' || connectorId === 'wayback_cdx') {
    clean.url = String(clean.url || clean.target || fallbackHints.url || defaultDomain).trim();
    if (connectorId === 'wayback_cdx') clean.limit = Number(clean.limit || 10) || 10;
  } else if (connectorId === 'gdelt_doc') {
    clean.query = String(clean.query || defaultQuery).trim();
    clean.maxRecords = Math.min(12, Math.max(3, Number(clean.maxRecords || 8) || 8));
    clean.timespan = String(clean.timespan || '7d');
  } else if (connectorId === 'gnews_search') {
    const q = String(clean.query || defaultQuery).trim();
    const looksIndonesian =
      /\b(dan|atau|untuk|terhadap|keamanan|kebocoran|serangan|indonesia|jakarta|pemerintah|perusahaan|terbaru|berita|isu)\b/i.test(
        q
      );
    clean.query = q;
    clean.language = String(clean.language || (looksIndonesian ? 'id' : 'en')).toLowerCase();
    clean.country = String(clean.country || (clean.language === 'id' ? 'ID' : 'US')).toUpperCase();
    clean.period = String(clean.period || '7d');
    clean.maxResults = Math.min(12, Math.max(3, Number(clean.maxResults || 8) || 8));
    if (clean.topic) clean.topic = String(clean.topic).toUpperCase();
  } else if (connectorId === 'rss_feed') {
    clean.feedUrl = String(
      clean.feedUrl || 'https://www.cisa.gov/cybersecurity-advisories/all.xml'
    ).trim();
    clean.limit = Math.min(12, Math.max(3, Number(clean.limit || 8) || 8));
  } else if (connectorId === 'npm_registry' || connectorId === 'pypi_json' || connectorId === 'osv_api') {
    const eco = String(
      clean.ecosystem ||
        fallbackHints.ecosystem ||
        (connectorId === 'pypi_json' ? 'pypi' : 'npm')
    );
    clean.ecosystem = connectorId === 'osv_api' && eco.toLowerCase() === 'pypi' ? 'PyPI' : eco;
    clean.packageName = String(clean.packageName || clean.target || fallbackHints.pkg || 'lodash').trim();
  } else if (connectorId === 'stackexchange_api') {
    clean.query = String(clean.query || defaultQuery).trim();
  } else if (connectorId === 'osm_overpass') {
    clean.lat = Number(clean.lat ?? -6.2);
    clean.lon = Number(clean.lon ?? 106.8166);
    clean.radiusMeters = Number(clean.radiusMeters ?? 1500);
    clean.amenity = String(clean.amenity || 'telecom');
  } else if (connectorId === 'public_url_fetch') {
    const rawUrl = String(clean.url || clean.target || fallbackHints.url || `https://${defaultDomain}`).trim();
    clean.url = rawUrl.startsWith('http') ? rawUrl : `https://${rawUrl}`;
  } else if (connectorId === 'groq_web_search') {
    const q = String(clean.query || defaultQuery).trim();
    const looksIndonesian =
      /\b(dan|atau|untuk|terhadap|keamanan|kebocoran|serangan|indonesia|jakarta|pemerintah|perusahaan|terbaru|berita|isu)\b/i.test(
        q
      );
    clean.query = q;
    clean.language = String(clean.language || (looksIndonesian ? 'id' : 'en')).toLowerCase();
    if (clean.focus) clean.focus = String(clean.focus).trim();
  } else if (connectorId === 'tavily_search') {
    clean.query = String(clean.query || defaultQuery).trim();
    clean.topic =
      clean.topic === 'news' || clean.topic === 'finance' ? clean.topic : 'general';
    clean.searchDepth = clean.searchDepth === 'advanced' ? 'advanced' : 'basic';
    clean.maxResults = Math.min(12, Math.max(1, Number(clean.maxResults || 7) || 7));
  } else if (connectorId === 'firecrawl_keyless') {
    if (clean.mode === 'scrape' || (clean.url && !clean.query)) {
      const rawUrl = String(clean.url || fallbackHints.url || `https://${defaultDomain}`).trim();
      clean.url = rawUrl.startsWith('http') ? rawUrl : `https://${rawUrl}`;
      clean.mode = 'scrape';
    } else {
      clean.query = String(clean.query || defaultQuery).trim();
      clean.mode = 'search';
      clean.limit = Math.min(8, Math.max(1, Number(clean.limit || 5) || 5));
    }
  } else if (connectorId === 'gemini_web_search') {
    const q = String(clean.query || defaultQuery).trim();
    const looksIndonesian =
      /\b(dan|atau|untuk|terhadap|keamanan|kebocoran|serangan|indonesia|jakarta|pemerintah|perusahaan|terbaru|berita|isu)\b/i.test(
        q
      );
    clean.query = q;
    clean.language = String(clean.language || (looksIndonesian ? 'id' : 'en')).toLowerCase();
    if (clean.focus) clean.focus = String(clean.focus).trim();
  }

  return clean;
}

export function isConnectorAllowedByConstraints(
  connectorId: string,
  constraints: string[]
): boolean {
  const joined = constraints.join(' ').toLowerCase();
  if (!joined) return true;

  const noNews =
    /tanpa\s+(?:sumber\s+)?berita|no\s+news|tanpa\s+(?:sumber\s+)?media|exclude\s+news|bukan\s+berita|no\s+gdelt|tanpa\s+gdelt|no\s+gnews|tanpa\s+gnews/.test(
      joined
    );
  if (noNews && (connectorId === 'gdelt_doc' || connectorId === 'gnews_search' || connectorId === 'rss_feed')) {
    return false;
  }

  const passiveOnly =
    /pasif\s+saja|hanya\s+(?:sumber\s+)?pasif|sumber\s+pasif|passive\s+only|tanpa\s+fetch\s+url|no\s+url\s+fetch|jangan\s+akses\s+url|tanpa\s+crawl/.test(
      joined
    );
  if (passiveOnly && connectorId === 'public_url_fetch') {
    return false;
  }

  const noWebSearch =
    /tanpa\s+pencarian\s+web|no\s+web\s+search|tanpa\s+groq\s+search|no\s+groq\s+search|tanpa\s+browser_search/.test(
      joined
    );
  if (
    noWebSearch &&
    (connectorId === 'groq_web_search' ||
      connectorId === 'tavily_search' ||
      connectorId === 'firecrawl_keyless' ||
      connectorId === 'gemini_web_search')
  ) {
    return false;
  }

  if (/tanpa\s+tavily|no\s+tavily/.test(joined) && connectorId === 'tavily_search') {
    return false;
  }
  if (/tanpa\s+firecrawl|no\s+firecrawl/.test(joined) && connectorId === 'firecrawl_keyless') {
    return false;
  }
  if (/tanpa\s+gemini|no\s+gemini/.test(joined) && connectorId === 'gemini_web_search') {
    return false;
  }

  const noGeo = /tanpa\s+(?:sumber\s+)?geospasial|no\s+geo|no\s+osm/.test(joined);
  if (noGeo && connectorId === 'osm_overpass') {
    return false;
  }

  return true;
}

export function extractTargetHintsFromText(text: string): {
  domains: string[];
  ips: string[];
  asns: string[];
  cves: string[];
  urls: string[];
  packages: Array<{ name: string; ecosystem: string }>;
  querySummary: string;
} {
  const urls = Array.from(new Set(text.match(/https?:\/\/[^\s"'<>]+/gi) || []));
  const urlHosts = urls
    .map((u) => {
      try {
        return new URL(u).hostname.toLowerCase();
      } catch {
        return '';
      }
    })
    .filter(Boolean);

  const rawDomains = Array.from(
    new Set(
      (
        text.match(
          /\b(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+(?:com|org|net|io|dev|id|gov|edu|ai|co|uk|de|jp|sg|xyz|app|cloud)\b/gi
        ) || []
      ).map((d) => d.toLowerCase())
    )
  );
  const domains = Array.from(new Set([...urlHosts, ...rawDomains]));
  const ips = Array.from(new Set(text.match(/\b(?:\d{1,3}\.){3}\d{1,3}\b/g) || []));
  const asns = Array.from(
    new Set((text.match(/\bAS\d{2,7}\b/gi) || []).map((a) => a.toUpperCase()))
  );
  const cves = Array.from(
    new Set((text.match(/\bCVE-\d{4}-\d{4,7}\b/gi) || []).map((c) => c.toUpperCase()))
  );

  const packages: Array<{ name: string; ecosystem: string }> = [];
  const npmMatch = text.match(/(?:npm|package|paket|library|pustaka)\s+([a-z0-9._/@-]{2,60})/i);
  const pypiMatch = text.match(/(?:pypi|python|pip)\s+([a-z0-9._-]{2,60})/i);
  if (pypiMatch?.[1]) {
    packages.push({ name: pypiMatch[1], ecosystem: 'PyPI' });
  } else if (npmMatch?.[1]) {
    packages.push({ name: npmMatch[1], ecosystem: 'npm' });
  } else if (cves.length > 0) {
    // Attempt to catch common package token near CVE mention
    const knownPkg = text.match(/\b(lodash|express|axios|next|react|requests|urllib3|django|flask|openssl)\b/i);
    if (knownPkg?.[1]) {
      const lowerPkg = knownPkg[1].toLowerCase();
      packages.push({
        name: lowerPkg,
        ecosystem: ['requests', 'urllib3', 'django', 'flask'].includes(lowerPkg) ? 'PyPI' : 'npm',
      });
    }
  }

  const sanitizedWords = text
    .replace(/https?:\/\/[^\s]+/g, ' ')
    .replace(/[^a-zA-Z0-9.\s-]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length > 2)
    .slice(0, 6);

  return {
    domains,
    ips,
    asns,
    cves,
    urls,
    packages,
    querySummary: sanitizedWords.join(' ') || 'cybersecurity intelligence',
  };
}

function buildFallbackConnectorList(
  objective: string,
  constraints: string[]
): {
  title: string;
  understoodIntent: string;
  strategySummary: string;
  connectors: SelectedConnectorPlanItem[];
} {
  const hints = extractTargetHintsFromText(objective);
  const list: SelectedConnectorPlanItem[] = [];

  if (hints.domains.length > 0) {
    const domain = hints.domains[0];
    list.push(
      {
        connector_id: 'google_doh',
        label: `Resolusi DNS (${domain})`,
        rationale: `Mengidentifikasi catatan A, MX, TXT, NS untuk domain target ${domain}.`,
        params: { target: domain, recordTypes: 'A,MX,TXT,NS', provider: 'google' },
      },
      {
        connector_id: 'public_rdap',
        label: `Registrasi RDAP (${domain})`,
        rationale: `Mengambil data kepemilikan & registrar resmi ${domain}.`,
        params: { target: domain, targetKind: 'domain' },
      },
      {
        connector_id: 'ctlogs_dev',
        label: `Sertifikat CT (${domain})`,
        rationale: `Menelusuri log Certificate Transparency untuk subdomain & riwayat TLS ${domain}.`,
        params: { domain, limit: 10 },
      },
      {
        connector_id: 'wayback_available',
        label: `Arsip Historis (${domain})`,
        rationale: `Memeriksa snapshot historis ${domain} di Internet Archive.`,
        params: { url: domain },
      }
    );
  }

  if (hints.ips.length > 0 || hints.asns.length > 0) {
    const netTarget = hints.ips[0] || hints.asns[0];
    list.push({
      connector_id: 'ipctl_bgp',
      label: `BGP & ASN (${netTarget})`,
      rationale: `Memetakan geolokasi, prefix BGP, dan status RPKI untuk ${netTarget}.`,
      params: { target: netTarget },
    });
  }

  if (hints.packages.length > 0) {
    const pkg = hints.packages[0];
    list.push(
      {
        connector_id: pkg.ecosystem.toLowerCase() === 'pypi' ? 'pypi_json' : 'npm_registry',
        label: `Metadata Paket (${pkg.name})`,
        rationale: `Mengambil metadata versi & pengelola paket ${pkg.name}.`,
        params: { ecosystem: pkg.ecosystem.toLowerCase(), packageName: pkg.name },
      },
      {
        connector_id: 'osv_api',
        label: `Kerentanan OSV (${pkg.name})`,
        rationale: `Memeriksa CVE & advisori keamanan pada paket ${pkg.name}.`,
        params: { ecosystem: pkg.ecosystem, packageName: pkg.name },
      }
    );
  }

  const wantsNewsOrGeneral =
    list.length === 0 ||
    /berita|narasi|media|insiden|serangan|kebocoran|berita|news|campaign|ransomware/i.test(objective);

  if (wantsNewsOrGeneral) {
    const q = hints.domains[0] || hints.cves[0] || hints.querySummary;
    const isIndonesian =
      /\b(dan|atau|untuk|terhadap|keamanan|kebocoran|serangan|indonesia|jakarta|pemerintah|perusahaan|terbaru|berita|isu|siapa|bagaimana)\b/i.test(
        objective
      );
    list.push(
      {
        connector_id: 'tavily_search',
        label: 'Tavily AI Web Search',
        rationale: `Mengumpulkan sumber web berakurasi tinggi via Tavily Search (${resolveTavilyApiKey() ? 'API key' : 'keyless'}).`,
        params: {
          query: q,
          topic: 'general',
          searchDepth: 'basic',
          maxResults: 7,
        },
      },
      {
        connector_id: 'gnews_search',
        label: 'Google News (GNews)',
        rationale: `Mengumpulkan berita terkini multi-sumber dengan dekode tautan penerbit asli.`,
        params: {
          query: q,
          language: isIndonesian ? 'id' : 'en',
          country: isIndonesian ? 'ID' : 'US',
          period: '7d',
          maxResults: 8,
        },
      },
      {
        connector_id: 'gdelt_doc',
        label: 'Pencarian Berita GDELT',
        rationale: `Mengumpulkan liputan berita global & konteks peristiwa terkait objektif.`,
        params: { query: q, maxRecords: 8, timespan: '7d' },
      },
      {
        connector_id: 'rss_feed',
        label: 'Advisori RSS Publik',
        rationale: 'Memeriksa buletin keamanan resmi CISA/RSS publik.',
        params: { feedUrl: 'https://www.cisa.gov/cybersecurity-advisories/all.xml', limit: 8 },
      }
    );
  }

  const filtered = list.filter(
    (c) => CONNECTOR_MAP.get(c.connector_id)?.enabled && isConnectorAllowedByConstraints(c.connector_id, constraints)
  );

  // Ensure at least 1 valid connector even under strict constraints
  const finalConnectors =
    filtered.length > 0
      ? filtered.slice(0, 5)
      : [
          {
            connector_id: 'google_doh',
            label: `Lookup DNS (${hints.domains[0] || 'example.org'})`,
            rationale: 'Pemeriksaan infrastruktur dasar DNS pasif.',
            params: { target: hints.domains[0] || 'example.org', recordTypes: 'A,MX,TXT,NS', provider: 'google' },
          },
        ];

  const targetTitle =
    hints.domains[0] ||
    hints.packages[0]?.name ||
    hints.ips[0] ||
    hints.cves[0] ||
    objective.trim().slice(0, 48);

  return {
    title: `Investigasi: ${targetTitle}`.slice(0, 90),
    understoodIntent: `Menyelidiki "${objective.trim()}" sesuai batasan yang ditetapkan.`,
    strategySummary: `Strategi otomatis memilih ${finalConnectors.length} sumber primer & sekunder (${finalConnectors
      .map((c) => c.connector_id)
      .join(', ')}) lalu menormalisasi bukti untuk dianalisis dan diaudit secara independen.`,
    connectors: finalConnectors,
  };
}

export function compileDynamicWorkflowDAG(params: {
  selectedConnectors: SelectedConnectorPlanItem[];
  understoodIntent: string;
  strategySummary: string;
  plannedBy: 'ai_groq' | 'deterministic_fallback';
  includeEntityExtraction?: boolean;
  includeReport?: boolean;
}): { nodes: WorkflowNode[]; edges: WorkflowEdge[] } {
  const nodes: WorkflowNode[] = [];
  const edges: WorkflowEdge[] = [];

  const reconMeta = NODE_LIBRARY_MAP.get('intel_recon')!;
  const reconId = 'n-recon';
  nodes.push({
    id: reconId,
    type: 'osintNode',
    position: { x: 40, y: 120 },
    data: {
      nodeType: 'intel_recon',
      label: reconMeta.label,
      category: 'intelligence',
      agentRole: 'recon',
      status: 'IDLE',
      config: {
        maxBranches: 4,
        prioritizeFreeNoAuth: true,
        plannedBy: params.plannedBy,
        understoodIntent: params.understoodIntent.slice(0, 260),
        strategySummary: params.strategySummary.slice(0, 320),
      },
    },
  });

  const normMeta = NODE_LIBRARY_MAP.get('proc_normalizer')!;
  const normId = 'n-norm';
  nodes.push({
    id: normId,
    type: 'osintNode',
    position: { x: 648, y: 120 },
    data: {
      nodeType: 'proc_normalizer',
      label: normMeta.label,
      category: 'processing',
      status: 'IDLE',
      config: { isolatePromptInjection: true },
    },
  });

  const dedupedSeen = new Set<string>();
  const acqNodes: WorkflowNode[] = [];
  for (const item of params.selectedConnectors) {
    const connId = normalizeConnectorId(item.connector_id);
    const sig = `${connId}:${JSON.stringify(item.params)}`;
    if (dedupedSeen.has(sig)) continue;
    dedupedSeen.add(sig);

    const nodeType = CONNECTOR_TO_NODE_TYPE[connId] ?? 'acq_url';
    const libMeta = NODE_LIBRARY_MAP.get(nodeType);
    if (!libMeta) continue;

    const acqId = `n-acq-${acqNodes.length + 1}`;
    const acqNode: WorkflowNode = {
      id: acqId,
      type: 'osintNode',
      position: { x: 344, y: 48 + acqNodes.length * 152 },
      data: {
        nodeType,
        label: item.label?.trim() || libMeta.label,
        category: 'acquisition',
        connectorId: connId,
        status: 'IDLE',
        config: item.params,
      },
    };
    acqNodes.push(acqNode);
    nodes.push(acqNode);

    edges.push({
      id: `e-recon-${acqId}`,
      source: reconId,
      target: acqId,
      label: 'Kueri',
      data: { dataType: 'query' },
    });
    edges.push({
      id: `e-${acqId}-norm`,
      source: acqId,
      target: normId,
      label: 'Dokumen',
      data: { dataType: 'documents' },
    });
  }

  if (params.includeEntityExtraction !== false) {
    const nerMeta = NODE_LIBRARY_MAP.get('proc_entity_extract')!;
    const nerId = 'n-ner';
    nodes.push({
      id: nerId,
      type: 'osintNode',
      position: { x: 40, y: 400 },
      data: {
        nodeType: 'proc_entity_extract',
        label: nerMeta.label,
        category: 'processing',
        status: 'IDLE',
        config: { extractDomains: true, extractIps: true, extractCves: true },
      },
    });
    edges.push({
      id: 'e-norm-ner',
      source: normId,
      target: nerId,
      label: 'Bukti',
      data: { dataType: 'evidence' },
    });
  }

  const analystMeta = NODE_LIBRARY_MAP.get('intel_analyst')!;
  const analystId = 'n-analyst';
  nodes.push({
    id: analystId,
    type: 'osintNode',
    position: { x: 344, y: 400 },
    data: {
      nodeType: 'intel_analyst',
      label: analystMeta.label,
      category: 'intelligence',
      agentRole: 'analyst',
      status: 'IDLE',
      config: { strictEvidenceCitations: true },
    },
  });
  edges.push({
    id: 'e-norm-analyst',
    source: normId,
    target: analystId,
    label: 'Bukti',
    data: { dataType: 'evidence' },
  });

  const auditorMeta = NODE_LIBRARY_MAP.get('intel_auditor')!;
  const auditorId = 'n-auditor';
  nodes.push({
    id: auditorId,
    type: 'osintNode',
    position: { x: 648, y: 400 },
    data: {
      nodeType: 'intel_auditor',
      label: auditorMeta.label,
      category: 'intelligence',
      agentRole: 'auditor',
      status: 'IDLE',
      config: { challengeClaims: true },
    },
  });
  edges.push({
    id: 'e-analyst-auditor',
    source: analystId,
    target: auditorId,
    label: 'Temuan',
    data: { dataType: 'analysis' },
  });

  if (params.includeReport) {
    const reportMeta = NODE_LIBRARY_MAP.get('intel_report')!;
    const reportId = 'n-report';
    nodes.push({
      id: reportId,
      type: 'osintNode',
      position: { x: 648, y: 560 },
      data: {
        nodeType: 'intel_report',
        label: reportMeta.label,
        category: 'intelligence',
        status: 'IDLE',
        config: { includeContradictions: true },
      },
    });
    edges.push({
      id: 'e-auditor-report',
      source: auditorId,
      target: reportId,
      label: 'Audit',
      data: { dataType: 'audit' },
    });
  }

  const laidOut = computeAutoLayout(nodes, edges);
  const check = validateWorkflowBlueprint({ nodes: laidOut, edges });
  if (!check.valid) {
    throw new Error(`Alur kerja hasil AI gagal validasi: ${check.errors.join('; ')}`);
  }

  return { nodes: check.nodes!, edges: check.edges! };
}

export async function generateAIDynamicWorkflow(params: {
  objective: string;
  constraints?: string[];
  freeConstraintText?: string;
  title?: string;
  autonomyMode?: AutonomyMode;
}): Promise<StrategyPlanResult> {
  const effectiveConstraints = Array.from(
    new Set(
      [
        ...(params.constraints ?? []),
        ...(params.freeConstraintText
          ? params.freeConstraintText
              .split(/[;\n]+/)
              .map((s) => s.trim())
              .filter(Boolean)
          : []),
      ].filter(Boolean)
    )
  );

  const hints = extractTargetHintsFromText(`${params.objective}\n${effectiveConstraints.join(' ')}`);
  const fallbackHints = {
    domain: hints.domains[0],
    ip: hints.ips[0],
    asn: hints.asns[0],
    pkg: hints.packages[0]?.name,
    ecosystem: hints.packages[0]?.ecosystem,
    url: hints.urls[0],
    query: hints.querySummary,
  };

  const groqRes = await invokeGroqStructuredAgent({
    role: 'recon',
    systemPrompt: buildDynamicPlannerSystemPrompt(),
    userPayload: JSON.stringify({
      objective: params.objective,
      constraints: effectiveConstraints,
      autonomy_mode: params.autonomyMode ?? 'SEMI_AUTONOMOUS',
      detected_target_hints: hints,
    }),
    schema: DynamicWorkflowPlanSchema,
  });

  if (groqRes.ok && groqRes.data) {
    const rawConnectors = groqRes.data.selected_connectors;
    const validConnectors: SelectedConnectorPlanItem[] = [];

    for (const c of rawConnectors) {
      const connId = normalizeConnectorId(c.connector_id);
      const def = CONNECTOR_MAP.get(connId);
      if (!def || !def.enabled) continue;
      if (!isConnectorAllowedByConstraints(connId, effectiveConstraints)) continue;
      validConnectors.push({
        connector_id: connId,
        label: c.label?.trim() || def.name,
        rationale: c.rationale?.trim() || def.description,
        params: sanitizeConnectorParams(connId, c.params, fallbackHints),
      });
    }

    if (validConnectors.length > 0) {
      const selected = validConnectors.slice(0, 4);
      const understoodIntent =
        groqRes.data.understood_intent?.trim() ||
        `Menyelidiki objektif: ${params.objective.trim()}`;
      const strategySummary =
        groqRes.data.strategy_summary?.trim() ||
        `AI Recon Agent memilih ${selected.length} konektor OSINT (${selected
          .map((s) => s.connector_id)
          .join(', ')}) yang paling relevan terhadap objektif dan batasan.`;
      const suggestedTitle =
        params.title?.trim() ||
        groqRes.data.suggested_title?.trim() ||
        `Investigasi AI: ${params.objective.trim().slice(0, 56)}`;

      const compiled = compileDynamicWorkflowDAG({
        selectedConnectors: selected,
        understoodIntent,
        strategySummary,
        plannedBy: 'ai_groq',
        includeEntityExtraction: groqRes.data.include_entity_extraction,
        includeReport: true,
      });

      return {
        plannedBy: 'ai_groq',
        model: groqRes.model,
        suggestedTitle: suggestedTitle.slice(0, 150),
        understoodIntent,
        strategySummary,
        constraintsApplied:
          groqRes.data.constraints_applied.length > 0
            ? groqRes.data.constraints_applied
            : effectiveConstraints,
        stopConditions: groqRes.data.stop_conditions,
        selectedConnectors: selected,
        nodes: compiled.nodes,
        edges: compiled.edges,
        tokensUsed: groqRes.tokenUsage.total_tokens,
      };
    }
  }

  // Deterministic fallback when Groq API key is missing or call fails
  const fallback = buildFallbackConnectorList(params.objective, effectiveConstraints);
  const compiled = compileDynamicWorkflowDAG({
    selectedConnectors: fallback.connectors,
    understoodIntent: fallback.understoodIntent,
    strategySummary: fallback.strategySummary,
    plannedBy: 'deterministic_fallback',
    includeEntityExtraction: true,
    includeReport: true,
  });

  return {
    plannedBy: 'deterministic_fallback',
    model: groqRes.model,
    suggestedTitle: (params.title?.trim() || fallback.title).slice(0, 150),
    understoodIntent: fallback.understoodIntent,
    strategySummary: fallback.strategySummary,
    constraintsApplied: effectiveConstraints,
    stopConditions: ['Semua konektor tahap awal selesai dan dievaluasi oleh Analyst & Auditor.'],
    selectedConnectors: fallback.connectors,
    nodes: compiled.nodes,
    edges: compiled.edges,
    tokensUsed: groqRes.tokenUsage.total_tokens,
    warning: groqRes.error || 'Kunci API Groq belum tersedia; menggunakan perencana deterministik.',
  };
}

export async function evaluateAdaptiveStrategyWithAI(params: {
  bundle: InvestigationBundle;
  stages: WorkflowNode[][];
  existingProposals: BranchProposalRecord[];
  round: number;
}): Promise<AdaptiveStrategyEvaluationResult> {
  const { bundle, stages, existingProposals, round } = params;
  const constraints = bundle.investigation.scope ?? [];

  const executedSignatures = new Set<string>();
  const executedSummary: Array<{ connector_id: string; params: Record<string, unknown> }> = [];
  for (const stage of stages) {
    for (const node of stage) {
      if (node.data.connectorId) {
        const sig = `${node.data.connectorId}:${JSON.stringify(node.data.config || {})}`;
        executedSignatures.add(sig);
        executedSummary.push({
          connector_id: node.data.connectorId,
          params: node.data.config || {},
        });
      }
    }
  }
  for (const prop of existingProposals) {
    const sig = `${prop.connector_id}:${JSON.stringify(prop.params || {})}`;
    executedSignatures.add(sig);
    executedSummary.push({
      connector_id: prop.connector_id,
      params: prop.params || {},
    });
  }

  const nonDemoEntities = bundle.entities.filter((e) => !e.is_demo);
  const nonDemoEvidence = bundle.evidence.filter((e) => !e.is_demo);
  const sortedRuns = [...bundle.agentRuns].sort((a, b) =>
    b.start_time.localeCompare(a.start_time)
  );
  const latestAnalyst = sortedRuns.find((r) => r.agent_role === 'analyst' && r.output_json);
  const latestAuditor = sortedRuns.find((r) => r.agent_role === 'auditor' && r.output_json);

  const defaultPhase: AdaptiveStrategyEvaluationResult['explorationPhase'] =
    round <= 1 ? 'TARGETED_DEEP_DIVE' : 'QUESTION_SYNTHESIS';
  const explorationGuidance =
    round <= 1
      ? 'TAHAP CORONG 2 (MULAI SPESIFIK): Putaran 1 gambaran umum lintas variabel telah selesai. Persempit fokus ke korelasi antar variabel, artikel primer penting (public_url_fetch / firecrawl_keyless), atau entitas kunci.'
      : round < 5
        ? `TAHAP CORONG LANJUTAN (PUTARAN ${round} -> ${round + 1}): Fokuskan cabang untuk menjawab objektif inti pengguna, menutup celah Auditor, atau mengganti sumber gagal. Gunakan gemini_web_search HANYA sebagai jalan terakhir apabila pencarian primer/kedua gagal atau masih buntu.`
        : 'EVALUASI PUTARAN KE-5 (BATAS NORMAL): Batas standar 5 putaran telah tercapai. Pilih CONCLUDE (should_continue = false, crucial_new_information = false) KECUALI ditemukan informasi baru yang SANGAT KRUSIAL & baru diketahui pada putaran ini sehingga terpaksa membutuhkan Putaran ke-6 untuk verifikasi final (set crucial_new_information = true + crucial_info_summary).';

  const hints = extractTargetHintsFromText(
    `${bundle.investigation.objective}\n${nonDemoEntities.map((e) => e.canonical_value).join(' ')}`
  );
  const fallbackHints = {
    domain:
      nonDemoEntities.find((e) => e.entity_type === 'DOMAIN')?.canonical_value ||
      hints.domains[0],
    ip:
      nonDemoEntities.find((e) => e.entity_type === 'IP_ADDRESS')?.canonical_value ||
      hints.ips[0],
    asn:
      nonDemoEntities.find((e) => e.entity_type === 'ASN')?.canonical_value || hints.asns[0],
    pkg:
      nonDemoEntities.find((e) => e.entity_type === 'SOFTWARE_PACKAGE')?.canonical_value ||
      hints.packages[0]?.name,
    ecosystem: hints.packages[0]?.ecosystem,
    url: hints.urls[0],
    query: hints.querySummary,
  };

  const evidenceBlock = formatEvidenceEnvelopeForAgent(
    nonDemoEvidence.slice(-14).map((e) => ({
      id: e.id,
      source: e.provenance.source_name,
      url: e.provenance.source_url,
      collected_at: e.provenance.collected_at,
      excerpt: e.excerpt.slice(0, 280),
    }))
  );

  const userPayload = JSON.stringify({
    round,
    max_standard_rounds: 5,
    conditional_round_6_rule:
      'Putaran ke-6 hanya diizinkan secara terpaksa apabila di putaran ke-5 ditemukan informasi baru yang sangat krusial dan sangat informatif.',
    exploration_phase_target: defaultPhase,
    exploration_phase_guidance: explorationGuidance,
    objective: bundle.investigation.objective,
    constraints,
    already_executed_or_proposed: executedSummary,
    connector_runs_summary: bundle.connectorRuns.slice(0, 14).map((cr) => ({
      connector_id: cr.connector_id,
      status: cr.execution_status,
      documents_count: cr.collection_count,
      error: cr.error_details ?? null,
    })),
    discovered_entities: nonDemoEntities.slice(0, 20).map((e) => ({
      type: e.entity_type,
      value: e.canonical_value,
    })),
    latest_analyst_output: latestAnalyst?.output_json
      ? {
          claims: (latestAnalyst.output_json.claims as unknown[])?.slice?.(0, 8) ?? [],
          observed_patterns: latestAnalyst.output_json.observed_patterns ?? [],
          unresolved_questions: latestAnalyst.output_json.unresolved_questions ?? [],
        }
      : null,
    latest_auditor_output: latestAuditor?.output_json
      ? {
          contradictions: latestAuditor.output_json.contradictions ?? [],
          missing_evidence: latestAuditor.output_json.missing_evidence ?? [],
          unsupported_findings: latestAuditor.output_json.unsupported_findings ?? [],
          recommended_followup: latestAuditor.output_json.recommended_followup ?? [],
          overall_assessment: latestAuditor.output_json.overall_assessment ?? '',
        }
      : null,
    recent_evidence_envelope: evidenceBlock,
  });

  const groqRes = await invokeGroqStructuredAgent({
    role: 'recon',
    systemPrompt: buildAdaptiveStrategySystemPrompt(),
    userPayload,
    schema: AdaptiveStrategyDecisionSchema,
  });

  if (groqRes.ok && groqRes.data) {
    const decision = groqRes.data;
    const validCandidates: AdaptiveBranchCandidate[] = [];

    for (const branch of decision.proposed_branches) {
      const connId = normalizeConnectorId(branch.connector_id);
      const def = CONNECTOR_MAP.get(connId);
      if (!def || !def.enabled) continue;
      if (!isConnectorAllowedByConstraints(connId, constraints)) continue;

      const sanitizedParams = sanitizeConnectorParams(connId, branch.params, fallbackHints);
      const sig = `${connId}:${JSON.stringify(sanitizedParams)}`;
      if (executedSignatures.has(sig)) continue;
      executedSignatures.add(sig);

      validCandidates.push({
        connector_id: connId,
        label: branch.label.trim() || def.name,
        rationale: branch.rationale.trim() || decision.adaptation_reason,
        params: sanitizedParams,
        action_type: branch.action_type ?? 'FOLLOWUP_QUERY',
        isNewTarget: branch.is_new_target ?? true,
      });
    }

    const crucialNewInfo = Boolean(decision.crucial_new_information);
    const crucialSummary = decision.crucial_info_summary?.trim() || '';
    const allowContinue =
      round >= 6
        ? false
        : round === 5
          ? decision.should_continue && crucialNewInfo && validCandidates.length > 0
          : decision.should_continue && validCandidates.length > 0;

    return {
      usedAI: true,
      model: groqRes.model,
      tokensUsed: groqRes.tokenUsage.total_tokens,
      explorationPhase: decision.exploration_phase || defaultPhase,
      strategyMode: allowContinue ? decision.strategy_mode : 'CONCLUDE',
      shouldContinue: allowContinue,
      crucialNewInformation: crucialNewInfo,
      crucialInfoSummary: crucialSummary,
      adaptationReason:
        decision.adaptation_reason?.trim() ||
        (allowContinue && validCandidates.length > 0
          ? `AI mengusulkan ${validCandidates.length} cabang lanjutan (${decision.exploration_phase || defaultPhase} · ${decision.strategy_mode}).`
          : 'AI menyatakan bukti putaran ini telah cukup menjawab objektif.'),
      candidates: allowContinue ? validCandidates.slice(0, 3) : [],
    };
  }

  // Deterministic fallback heuristics when Groq is unavailable
  const fallbackCandidates: AdaptiveBranchCandidate[] = [];
  const tryAdd = (cand: AdaptiveBranchCandidate) => {
    if (!CONNECTOR_MAP.get(cand.connector_id)?.enabled) return;
    if (!isConnectorAllowedByConstraints(cand.connector_id, constraints)) return;
    const sig = `${cand.connector_id}:${JSON.stringify(cand.params)}`;
    if (executedSignatures.has(sig)) return;
    executedSignatures.add(sig);
    fallbackCandidates.push(cand);
  };

  if (round >= 6) {
    return {
      usedAI: false,
      model: groqRes.model,
      tokensUsed: groqRes.tokenUsage.total_tokens,
      explorationPhase: 'QUESTION_SYNTHESIS',
      strategyMode: 'CONCLUDE',
      shouldContinue: false,
      crucialNewInformation: false,
      crucialInfoSummary: '',
      adaptationReason: 'Batas maksimal absolut 6 putaran tercapai; mengakhiri investigasi.',
      candidates: [],
    };
  }

  const hasGroqKey = Boolean(resolveGroqSearchApiKey());
  const hasGeminiKey = isGeminiApiKeyConfigured();
  const failedRun = bundle.connectorRuns.find(
    (cr) => cr.execution_status === 'FAILED' || cr.execution_status === 'RATE_LIMITED'
  );
  const failedSearchRuns = bundle.connectorRuns.filter(
    (cr) =>
      (cr.execution_status === 'FAILED' || cr.execution_status === 'RATE_LIMITED') &&
      ['gdelt_doc', 'gnews_search', 'tavily_search', 'firecrawl_keyless', 'groq_web_search'].includes(
        cr.connector_id
      )
  );

  // 1. Escalation chain: GDELT/GNews -> Tavily Search -> Firecrawl Keyless -> Groq Web Search -> Gemini (Last Resort)
  if (failedRun) {
    if (failedRun.connector_id === 'google_doh' && fallbackHints.domain) {
      tryAdd({
        connector_id: 'cloudflare_doh',
        label: `DNS Cloudflare (${fallbackHints.domain})`,
        rationale: `Beralih ke Cloudflare DoH karena Google DoH gagal/terbatas.`,
        params: sanitizeConnectorParams('cloudflare_doh', { target: fallbackHints.domain }, fallbackHints),
        action_type: 'ADD_CONNECTOR_TASK',
        isNewTarget: false,
      });
    } else if (failedRun.connector_id === 'gdelt_doc' || failedRun.connector_id === 'gnews_search') {
      tryAdd({
        connector_id: 'tavily_search',
        label: 'Eskalasi Tavily Search',
        rationale: `Beralih ke Tavily Search karena ${failedRun.connector_id} mengalami kegagalan/pembatasan.`,
        params: sanitizeConnectorParams('tavily_search', { query: fallbackHints.query }, fallbackHints),
        action_type: 'FOLLOWUP_QUERY',
        isNewTarget: false,
      });
      tryAdd({
        connector_id: 'firecrawl_keyless',
        label: 'Pencarian Firecrawl Keyless',
        rationale: 'Menambah cakupan penemuan web melalui Firecrawl Keyless v2.',
        params: sanitizeConnectorParams('firecrawl_keyless', { query: fallbackHints.query }, fallbackHints),
        action_type: 'FOLLOWUP_QUERY',
        isNewTarget: false,
      });
    } else if (failedRun.connector_id === 'tavily_search') {
      tryAdd({
        connector_id: 'firecrawl_keyless',
        label: 'Fallback Firecrawl Keyless',
        rationale: 'Beralih ke Firecrawl Keyless v2 karena Tavily Search gagal/terbatas.',
        params: sanitizeConnectorParams('firecrawl_keyless', { query: fallbackHints.query }, fallbackHints),
        action_type: 'FOLLOWUP_QUERY',
        isNewTarget: false,
      });
      if (hasGroqKey) {
        tryAdd({
          connector_id: 'groq_web_search',
          label: 'Penemuan Web Tier 2 (Groq)',
          rationale: 'Eskalasi ke Groq browser_search setelah pencarian primer gagal.',
          params: sanitizeConnectorParams('groq_web_search', { query: fallbackHints.query }, fallbackHints),
          action_type: 'FOLLOWUP_QUERY',
          isNewTarget: false,
        });
      }
    }
  }

  // 1a. Funnel Round 1 -> Round 2: drill into primary article URL if discovered & passive-safe
  if (round <= 1 && fallbackCandidates.length < 2) {
    const articleDoc = bundle.documents.find(
      (d) =>
        !d.is_demo &&
        d.canonical_url.startsWith('http') &&
        !d.canonical_url.includes('news.google.com/rss/articles/') &&
        !d.canonical_url.includes('dns.google/') &&
        !d.canonical_url.includes('api.gdeltproject.org/')
    );
    if (articleDoc) {
      tryAdd({
        connector_id: 'public_url_fetch',
        label: `Telaah Artikel Primer (${articleDoc.source_name.slice(0, 24)})`,
        rationale: `Tahap 2 Corong: memperdalam isi artikel primer "${articleDoc.title.slice(0, 60)}" dari hasil eksplorasi umum.`,
        params: sanitizeConnectorParams('public_url_fetch', { url: articleDoc.canonical_url }, fallbackHints),
        action_type: 'ADD_CONNECTOR_TASK',
        isNewTarget: true,
      });
    }
  }

  // 1b. Escalate when evidence volume is still sparse (< 2 docs)
  if (nonDemoEvidence.length < 2 && fallbackCandidates.length < 2) {
    tryAdd({
      connector_id: 'tavily_search',
      label: 'Pencarian Web Tavily',
      rationale: 'Bukti awal masih minim (<2); jalankan Tavily Search terfokus.',
      params: sanitizeConnectorParams(
        'tavily_search',
        { query: bundle.investigation.objective.slice(0, 140) },
        fallbackHints
      ),
      action_type: 'FOLLOWUP_QUERY',
      isNewTarget: false,
    });
    if (fallbackCandidates.length < 2) {
      tryAdd({
        connector_id: 'firecrawl_keyless',
        label: 'Pencarian Firecrawl Keyless',
        rationale: 'Eskalasi tanpa kunci ke Firecrawl Keyless untuk memperkaya sumber web.',
        params: sanitizeConnectorParams(
          'firecrawl_keyless',
          { query: bundle.investigation.objective.slice(0, 140) },
          fallbackHints
        ),
        action_type: 'FOLLOWUP_QUERY',
        isNewTarget: false,
      });
    }
    if (hasGroqKey && fallbackCandidates.length < 2) {
      tryAdd({
        connector_id: 'groq_web_search',
        label: 'Penemuan Web Tier 2 (Groq)',
        rationale: 'Bukti masih minim; eskalasi Tier 2 ke Groq browser_search.',
        params: sanitizeConnectorParams(
          'groq_web_search',
          { query: bundle.investigation.objective.slice(0, 140) },
          fallbackHints
        ),
        action_type: 'FOLLOWUP_QUERY',
        isNewTarget: false,
      });
    }
  }

  // 2. Follow up Auditor recommendations
  const contradictions = Array.isArray(latestAuditor?.output_json?.contradictions)
    ? (latestAuditor!.output_json!.contradictions as unknown[]).filter(
        (x): x is string => typeof x === 'string' && x.trim().length > 2
      )
    : [];
  const missingEvidence = Array.isArray(latestAuditor?.output_json?.missing_evidence)
    ? (latestAuditor!.output_json!.missing_evidence as unknown[]).filter(
        (x): x is string => typeof x === 'string' && x.trim().length > 2
      )
    : [];
  const followups = Array.isArray(latestAuditor?.output_json?.recommended_followup)
    ? (latestAuditor!.output_json!.recommended_followup as unknown[]).filter(
        (x): x is string => typeof x === 'string' && x.trim().length > 2
      )
    : [];

  for (const q of followups.slice(0, 2)) {
    const looksLikeDomain = /^[a-z0-9.-]+\.[a-z]{2,}$/i.test(q.trim());
    const connId = looksLikeDomain ? 'public_rdap' : 'tavily_search';
    const p = sanitizeConnectorParams(
      connId,
      looksLikeDomain ? { target: q.trim() } : { query: q.trim(), maxResults: 6 },
      fallbackHints
    );
    tryAdd({
      connector_id: connId,
      label: looksLikeDomain ? `RDAP Tindak Lanjut (${q.trim()})` : 'Tavily Tindak Lanjut Auditor',
      rationale: `Menindaklanjuti celah bukti dari Auditor: ${q.trim()}`,
      params: p,
      action_type: 'FOLLOWUP_QUERY',
      isNewTarget: true,
    });
  }

  // 3. Entity enrichment (IP -> ipctl_bgp, Domain -> ctlogs_dev)
  for (const ent of nonDemoEntities) {
    if (fallbackCandidates.length >= 2) break;
    if (ent.entity_type === 'IP_ADDRESS') {
      tryAdd({
        connector_id: 'ipctl_bgp',
        label: `BGP & ASN (${ent.canonical_value})`,
        rationale: `Entitas IP baru '${ent.canonical_value}' ditemukan; lakukan penelusuran ASN & BGP.`,
        params: sanitizeConnectorParams('ipctl_bgp', { target: ent.canonical_value }, fallbackHints),
        action_type: 'ADD_CONNECTOR_TASK',
        isNewTarget: true,
      });
    } else if (ent.entity_type === 'DOMAIN') {
      tryAdd({
        connector_id: 'ctlogs_dev',
        label: `Sertifikat CT (${ent.canonical_value})`,
        rationale: `Entitas domain '${ent.canonical_value}' ditemukan; periksa sertifikat CT Logs.`,
        params: sanitizeConnectorParams('ctlogs_dev', { domain: ent.canonical_value, limit: 10 }, fallbackHints),
        action_type: 'ADD_CONNECTOR_TASK',
        isNewTarget: false,
      });
    }
  }

  // 4. Last Resort (Jalan Terakhir): Gemini API Search ONLY if prior search tools failed/exhausted or round >= 2 still lacks evidence
  const priorSearchesTriedOrFailed =
    failedSearchRuns.length >= 1 ||
    (round >= 2 && nonDemoEvidence.length < 2) ||
    (round >= 3 && missingEvidence.length > 0 && fallbackCandidates.length === 0);

  if (priorSearchesTriedOrFailed && fallbackCandidates.length === 0 && hasGeminiKey) {
    tryAdd({
      connector_id: 'gemini_web_search',
      label: 'Pencarian Jalan Terakhir (Gemini Search)',
      rationale:
        'Jalan terakhir: pencarian primer/kedua gagal atau menyisakan celah bukti krusial; gunakan Google Search grounding via Gemini API.',
      params: sanitizeConnectorParams(
        'gemini_web_search',
        {
          query: bundle.investigation.objective.slice(0, 140),
          focus: missingEvidence[0] || contradictions[0] || '',
        },
        fallbackHints
      ),
      action_type: 'FOLLOWUP_QUERY',
      isNewTarget: false,
    });
  }

  // Gate Round 5 -> Round 6 strictly on crucial new information
  const hasCrucialSignal =
    round === 5 &&
    fallbackCandidates.length > 0 &&
    (contradictions.length > 0 || (nonDemoEntities.length > 0 && missingEvidence.length > 0));
  const crucialSummary = hasCrucialSignal
    ? contradictions[0] || missingEvidence[0] || 'Temuan entitas/kontradiksi baru yang krusial terdeteksi di putaran ke-5.'
    : '';
  const allowDeterministicContinue =
    round === 5 ? hasCrucialSignal : fallbackCandidates.length > 0;

  return {
    usedAI: false,
    model: groqRes.model,
    tokensUsed: groqRes.tokenUsage.total_tokens,
    explorationPhase: defaultPhase,
    strategyMode: !allowDeterministicContinue
      ? 'CONCLUDE'
      : failedRun
        ? 'PIVOT_SOURCE'
        : 'EXPAND_LEADS',
    shouldContinue: allowDeterministicContinue,
    crucialNewInformation: hasCrucialSignal,
    crucialInfoSummary: crucialSummary,
    adaptationReason: !allowDeterministicContinue
      ? round === 5
        ? 'Batas normal 5 putaran tercapai dan tidak ada informasi baru krusial untuk putaran ke-6.'
        : 'Tidak ada cabang tambahan yang perlu dijalankan.'
      : `Strategi corong deterministik (${defaultPhase}) mengusulkan ${fallbackCandidates.length} cabang berdasarkan temuan.`,
    candidates: allowDeterministicContinue ? fallbackCandidates.slice(0, 2) : [],
  };
}
