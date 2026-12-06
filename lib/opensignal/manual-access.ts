import type {
  AgentRunRecord,
  ConnectorRunRecord,
  DocumentRecord,
  InvestigationRecord,
} from './types';

export interface ManualAccessRequest {
  id: string;
  sourceName: string;
  targetUrl: string;
  reason: string;
  impactNote: string;
  tips: string[];
}

function parseConnectorSignatureTarget(
  sig: string,
  connectorId: string
): { url?: string; target?: string; query?: string } {
  const idx = sig.indexOf(':');
  let raw = idx >= 0 ? sig.slice(idx + 1).trim() : sig.trim();
  // Strip optional 12-char SHA-256 hash prefix (`connectorId:<12hex>:<target>`)
  const hashPrefixed = raw.match(/^[a-f0-9]{12}:(.*)$/i);
  if (hashPrefixed) {
    raw = hashPrefixed[1].trim();
  }
  if (!raw || /^[a-f0-9]{12}$/i.test(raw)) return {};

  // Try JSON object inside signature if present
  if (raw.startsWith('{')) {
    try {
      const parsed = JSON.parse(raw) as Record<string, unknown>;
      return {
        url: typeof parsed.url === 'string' ? parsed.url : typeof parsed.feedUrl === 'string' ? parsed.feedUrl : undefined,
        target: typeof parsed.target === 'string' ? parsed.target : typeof parsed.domain === 'string' ? parsed.domain : undefined,
        query: typeof parsed.query === 'string' ? parsed.query : undefined,
      };
    } catch {
      // fall through
    }
  }

  if (raw.startsWith('http://') || raw.startsWith('https://')) {
    return { url: raw };
  }
  if (connectorId === 'ctlogs_dev' || connectorId.includes('doh') || connectorId === 'public_rdap') {
    return { target: raw.split(',')[0]?.trim() };
  }
  return { query: raw };
}

function resolveTargetFromWorkflowNodes(
  investigation: InvestigationRecord,
  connectorId: string
): { url?: string; target?: string; query?: string } {
  const nodeTypeByConnector: Record<string, string[]> = {
    public_url_fetch: ['acq_url'],
    rss_feed: ['acq_rss'],
    gnews_search: ['acq_gnews'],
    gdelt_doc: ['acq_news'],
    groq_web_search: ['acq_groq_search'],
    tavily_search: ['acq_tavily_search'],
    firecrawl_keyless: ['acq_firecrawl'],
    gemini_web_search: ['acq_gemini_search'],
    cloudflare_doh: ['acq_dns'],
    google_doh: ['acq_dns'],
    ctlogs_dev: ['acq_cert'],
    public_rdap: ['acq_rdap'],
    wayback_available: ['acq_wayback'],
    wayback_cdx: ['acq_wayback'],
    ipctl_bgp: ['acq_ip_asn'],
  };
  const matchingTypes = nodeTypeByConnector[connectorId] || [];
  for (const node of investigation.workflow_nodes || []) {
    if (!matchingTypes.includes(node.data?.nodeType || '')) continue;
    const cfg = (node.data?.config || {}) as Record<string, unknown>;
    const url =
      typeof cfg.url === 'string' && cfg.url.trim()
        ? cfg.url.trim()
        : typeof cfg.feedUrl === 'string' && cfg.feedUrl.trim()
          ? cfg.feedUrl.trim()
          : undefined;
    const target =
      typeof cfg.target === 'string' && cfg.target.trim()
        ? cfg.target.trim()
        : typeof cfg.domain === 'string' && cfg.domain.trim()
          ? cfg.domain.trim()
          : undefined;
    const query =
      typeof cfg.query === 'string' && cfg.query.trim() ? cfg.query.trim() : undefined;
    if (url || target || query) {
      return { url, target, query };
    }
  }
  return {};
}

function extractUrlsFromText(text: string): string[] {
  return Array.from(new Set(text.match(/https?:\/\/[^\s"'<>)]+/gi) || []));
}

function buildTipsForBlockedWebUrl(url: string): string[] {
  const encodedUrl = encodeURIComponent(url);
  return [
    `Buka langsung tautan ${url} di peramban reguler untuk memverifikasi teks lengkap, tanggal publikasi asli, dan nama penulis atau institusi penerbit.`,
    `Jika halaman terhalang paywall, proteksi anti-bot, atau sudah dihapus, periksa salinan arsip melalui Wayback Machine (https://web.archive.org/web/*/${encodedUrl}) atau telusuri judul lengkap halaman di mesin pencari untuk menemukan rilis pers aslinya.`,
    `Catat kutipan langsung, nomor dokumen/lampiran resmi, atau tautan sumber primer yang dirujuk di dalam halaman tersebut agar klaim dapat dipastikan berasal dari sumber tangan pertama.`,
  ];
}

function buildSiteSpecificMetadata(
  connectorId: string,
  sigInfo: { url?: string; target?: string; query?: string },
  objective: string,
  errorDetails: string
): {
  sourceName: string;
  targetUrl: string;
  reason: string;
  tips: string[];
} {
  const q = encodeURIComponent((sigInfo.query || objective).slice(0, 120));

  if (connectorId === 'public_url_fetch' && sigInfo.url) {
    const cleanUrl = sigInfo.url;
    let hostname = cleanUrl;
    try {
      hostname = new URL(cleanUrl).hostname;
    } catch {
      // keep raw
    }
    return {
      sourceName: `Halaman Web (${hostname})`,
      targetUrl: cleanUrl,
      reason: errorDetails
        ? `Akses otomatis gagal sepenuhnya (${errorDetails}) — kemungkinan terhalang proteksi anti-bot, autentikasi/paywall, rendering JavaScript penuh, atau host tidak dapat dijangkau.`
        : 'Konten halaman tidak dapat diekstrak secara otomatis.',
      tips: buildTipsForBlockedWebUrl(cleanUrl),
    };
  }

  if (connectorId === 'rss_feed' && sigInfo.url) {
    return {
      sourceName: 'Umpan RSS / Buletin Resmi',
      targetUrl: sigInfo.url,
      reason: `Umpan RSS gagal diambil secara otomatis (${errorDetails || 'blokir/timeout/format tidak standar'}).`,
      tips: [
        `Buka tautan sumber ${sigInfo.url} atau kunjungi beranda resmi penerbit untuk melihat daftar rilis/advisori terbaru.`,
        `Periksa stempel waktu terbit, tingkat keparahan/status resmi, dan dokumen PDF atau buletin lampiran yang tercantum.`,
      ],
    };
  }

  if (connectorId === 'gnews_search' || connectorId === 'gdelt_doc') {
    const isGdelt = connectorId === 'gdelt_doc';
    return {
      sourceName: isGdelt ? 'Indeks Berita Global GDELT' : 'Google News (GNews)',
      targetUrl: `https://news.google.com/search?q=${q}`,
      reason: `Kueri berita otomatis gagal diakses atau terkena pembatasan laju (${errorDetails || 'RATE_LIMITED / FAILED'}).`,
      tips: [
        `Telusuri langsung di Google News atau mesin pencari menggunakan kata kunci spesifik dan saring berdasarkan rentang waktu terbaru ("Past week" / "Past month").`,
        `Prioritaskan membandingkan minimal dua media kredibel yang berbeda kepemilikan serta telusuri rilis pers atau situs resmi lembaga yang dikutip di dalam berita.`,
        `Waspadai berita sindikasi yang menyalin naskah identik; periksa tanggal penerbitan paling awal untuk melacak sumber asli.`,
      ],
    };
  }

  if (connectorId === 'ctlogs_dev') {
    const domain = sigInfo.target || 'example.org';
    return {
      sourceName: `Log Sertifikat TLS (${domain})`,
      targetUrl: `https://crt.sh/?q=${encodeURIComponent(domain)}`,
      reason: `Pemeriksaan Certificate Transparency gagal otomatis (${errorDetails || 'timeout/limit'}).`,
      tips: [
        `Buka https://crt.sh/?q=${encodeURIComponent(domain)} di peramban untuk meninjau daftar sertifikat aktif dan subdomain terkait.`,
        `Perhatikan kolom "Logged At", "Not Before/After", dan "Issuer Name" untuk melihat apakah terdapat subdomain baru atau sertifikat tak lazim yang berkaitan dengan insiden.`,
      ],
    };
  }

  if (connectorId === 'public_rdap') {
    const tgt = sigInfo.target || 'example.org';
    return {
      sourceName: `Registri RDAP / WHOIS (${tgt})`,
      targetUrl: `https://lookup.icann.org/en/lookup`,
      reason: `Data registrasi RDAP tidak dapat diambil otomatis (${errorDetails || 'gagal kueri'}).`,
      tips: [
        `Masukkan "${tgt}" pada https://lookup.icann.org/en/lookup untuk memverifikasi registrar, tanggal pembuatan (created), pembaruan terakhir, dan status penguncian domain.`,
        `Bandingkan nameserver dan kontak teknis/organisasi (bila tidak disamarkan) guna mengonfirmasi kepemilikan infrastruktur.`,
      ],
    };
  }

  if (connectorId === 'wayback_available' || connectorId === 'wayback_cdx') {
    const tgt = sigInfo.url || sigInfo.target || 'example.org';
    return {
      sourceName: `Internet Archive Wayback (${tgt})`,
      targetUrl: `https://web.archive.org/web/*/${encodeURIComponent(tgt)}`,
      reason: `Arsip historis Wayback Machine gagal diakses otomatis (${errorDetails || 'timeout'}).`,
      tips: [
        `Buka kalender snapshot di https://web.archive.org/web/*/${encodeURIComponent(tgt)} untuk membandingkan versi halaman sebelum dan sesudah periode investigasi.`,
        `Cek apakah terjadi perubahan mendadak pada pernyataan resmi, kepemilikan halaman, atau penghapusan konten penting.`,
      ],
    };
  }

  if (
    connectorId === 'groq_web_search' ||
    connectorId === 'tavily_search' ||
    connectorId === 'firecrawl_keyless' ||
    connectorId === 'gemini_web_search'
  ) {
    const labelMap: Record<string, string> = {
      groq_web_search: 'Penemuan Web Groq (Tier 2)',
      tavily_search: 'Pencarian Web Tavily AI',
      firecrawl_keyless: 'Firecrawl Keyless Search/Scrape',
      gemini_web_search: 'Pencarian Web Gemini API (Jalan Terakhir)',
    };
    return {
      sourceName: labelMap[connectorId] || 'Pencarian Web Terbuka',
      targetUrl: sigInfo.url || `https://duckduckgo.com/?q=${q}`,
      reason: `Eksekusi ${labelMap[connectorId] || connectorId} gagal atau dibatasi (${errorDetails || 'API tidak tersedia / rate limit'}).`,
      tips: [
        `Lakukan pencarian web manual menggunakan operator lanjutan seperti site:.go.id, site:.org, atau tanda kutip ganda "..." untuk menelusuri dokumen primer.`,
        `Unduh dan baca langsung laporan resmi (PDF/siaran pers) dari situs otoritas terkait untuk memverifikasi angka, tanggal, dan konteks penuh.`,
      ],
    };
  }

  return {
    sourceName: `Sumber Konektor (${connectorId})`,
    targetUrl: sigInfo.url || `https://duckduckgo.com/?q=${q}`,
    reason: `Konektor "${connectorId}" gagal mengakses sumber secara otomatis (${errorDetails || 'FAILED'}).`,
    tips: [
      `Periksa situs atau basis data resmi sumber terkait secara manual di peramban untuk memastikan data tidak terlewat.`,
      `Catat tanggal akses dan kutipan langsung dari sumber primer agar tetap dapat diaudit secara independen.`,
    ],
  };
}

const GATED_PLATFORM_RULES: Array<{
  id: string;
  connectorId: string;
  pattern: RegExp;
  sourceName: string;
  buildUrl: (query: string) => string;
  reason: string;
  tips: string[];
}> = [
  {
    id: 'x_twitter',
    connectorId: 'x_official_api',
    pattern: /\b(twitter\.com|x\.com|twitter|tweet|cuitan|postingan x)\b/i,
    sourceName: 'Platform X (Twitter)',
    buildUrl: (q) => `https://x.com/search?q=${encodeURIComponent(q)}&f=live`,
    reason:
      'Platform X menutup akses tanpa login dan mewajibkan API resmi berbayar sehingga tidak dapat diakses otomatis oleh OpenSignal.',
    tips: [
      'Masuk ke akun X Anda lalu buka tautan pencarian atau akun resmi terkait untuk memeriksa utas asli, bukan sekadar tangkapan layar.',
      'Verifikasi centang verifikasi/afiliasi resmi, stempel waktu unggahan (UTC/WIB), dan apakah ada klarifikasi atau "Community Notes" di bawah unggahan.',
      'Cocokkan tautan yang dibagikan di unggahan X dengan rilis resmi di situs web institusi terkait untuk menghindari disinformasi.',
    ],
  },
  {
    id: 'reddit',
    connectorId: 'reddit_oauth',
    pattern: /\b(reddit\.com|reddit|subreddit|r\/[a-z0-9_]+)\b/i,
    sourceName: 'Forum & Diskusi Reddit',
    buildUrl: (q) => `https://www.reddit.com/search/?q=${encodeURIComponent(q)}`,
    reason:
      'Akses API Reddit memerlukan OAuth khusus dan sering memblokir pengambilan halaman publik otomatis tanpa sesi peramban.',
    tips: [
      'Buka utas terkait secara manual, urutkan komentar berdasarkan "Top" dan "New" untuk melihat apakah klaim awal dibantah oleh moderator atau komunitas.',
      'Periksa riwayat penyuntingan postingan serta tautan sumber primer yang dilampirkan oleh penulis utas.',
    ],
  },
  {
    id: 'linkedin_meta_telegram',
    connectorId: 'gated_social',
    pattern: /\b(linkedin\.com|linkedin|instagram\.com|instagram|facebook\.com|facebook|tiktok\.com|tiktok|t\.me|telegram)\b/i,
    sourceName: 'Platform Media Sosial Tertutup (LinkedIn / Meta / Telegram)',
    buildUrl: (q) => `https://duckduckgo.com/?q=${encodeURIComponent(q)}`,
    reason:
      'Platform jejaring sosial tertutup menerapkan dinding login (login wall) dan proteksi anti-scraping ketat sehingga mustahil diambil otomatis.',
    tips: [
      'Masuk secara manual ke platform terkait dan cari profil resmi organisasi atau tokoh yang bersangkutan.',
      'Perhatikan tanggal bergabung/verifikasi akun, konsistensi pernyataan dengan kanal resmi lain, serta lampiran dokumen atau pernyataan pers asli.',
    ],
  },
];

export function buildManualAccessRequests(params: {
  investigation: InvestigationRecord;
  connectorRuns?: ConnectorRunRecord[];
  documents: DocumentRecord[];
  agentRuns: AgentRunRecord[];
}): ManualAccessRequest[] {
  const { investigation, connectorRuns = [], documents, agentRuns } = params;
  const requests: ManualAccessRequest[] = [];
  const seenKeys = new Set<string>();

  const succeededUrls = new Set(
    documents.filter((d) => !d.is_demo).map((d) => d.canonical_url.toLowerCase())
  );

  // Track latest run status per request_signature so a subsequent retry success clears old failures
  const latestBySignature = new Map<string, ConnectorRunRecord>();
  const sortedConnectorRuns = [...connectorRuns].sort((a, b) =>
    a.created_at.localeCompare(b.created_at)
  );
  for (const run of sortedConnectorRuns) {
    latestBySignature.set(`${run.connector_id}::${run.request_signature}`, run);
  }

  const sortedAgentRuns = [...agentRuns].sort((a, b) =>
    b.start_time.localeCompare(a.start_time)
  );
  const latestAuditor = sortedAgentRuns.find(
    (r) => r.agent_role === 'auditor' && r.output_json && !r.output_json.evaluative_report
  );
  const missingEvidenceList = Array.isArray(latestAuditor?.output_json?.missing_evidence)
    ? (latestAuditor!.output_json!.missing_evidence as unknown[]).filter(
        (x): x is string => typeof x === 'string' && x.trim().length > 0
      )
    : [];

  for (const run of latestBySignature.values()) {
    const isFailure =
      run.execution_status === 'FAILED' ||
      run.execution_status === 'RATE_LIMITED' ||
      (run.collection_count === 0 && Boolean(run.error_details));

    if (!isFailure) continue;

    let sigInfo = parseConnectorSignatureTarget(run.request_signature, run.connector_id);
    if (!sigInfo.url && !sigInfo.target && !sigInfo.query) {
      sigInfo = resolveTargetFromWorkflowNodes(investigation, run.connector_id);
    }
    if (sigInfo.url && succeededUrls.has(sigInfo.url.toLowerCase())) {
      continue;
    }

    const meta = buildSiteSpecificMetadata(
      run.connector_id,
      sigInfo,
      investigation.objective,
      run.error_details || run.execution_status
    );

    const normalizedUrl = meta.targetUrl.toLowerCase().replace(/\/+$/, '');
    const dedupeKey = `${meta.sourceName.toLowerCase()}::${normalizedUrl}`;
    if (
      seenKeys.has(dedupeKey) ||
      seenKeys.has(`target-url::${normalizedUrl}`)
    ) {
      continue;
    }
    seenKeys.add(dedupeKey);
    seenKeys.add(`target-url::${normalizedUrl}`);

    const impactNote =
      missingEvidenceList[0] ||
      'Kegagalan akses otomatis membuat data dari sumber ini belum masuk ke sintesis bukti dan memerlukan penelaahan manual Anda.';

    requests.push({
      id: `manual-${requests.length + 1}`,
      sourceName: meta.sourceName,
      targetUrl: meta.targetUrl,
      reason: meta.reason,
      impactNote,
      tips: meta.tips,
    });
  }

  // Check if objective explicitly named URLs that never entered collected documents
  const explicitUrls = extractUrlsFromText(investigation.objective);
  for (const url of explicitUrls) {
    const lower = url.toLowerCase();
    if (succeededUrls.has(lower)) continue;
    let host = url;
    try {
      host = new URL(url).hostname;
    } catch {
      // ignore
    }
    const dedupeKey = `url::${lower}`;
    if (seenKeys.has(dedupeKey) || requests.some((r) => r.targetUrl.toLowerCase() === lower)) {
      continue;
    }
    // Only flag if either a passive constraint prevented fetching or a fetch didn't yield the doc
    const passiveConstraint = /pasif|no\s+url|tanpa\s+fetch/i.test(
      investigation.scope.join(' ')
    );
    if (passiveConstraint || connectorRuns.some((c) => c.connector_id === 'public_url_fetch')) {
      seenKeys.add(dedupeKey);
      requests.push({
        id: `manual-${requests.length + 1}`,
        sourceName: `Tautan Target Langsung (${host})`,
        targetUrl: url,
        reason: passiveConstraint
          ? 'Batasan investigasi pasif melarang pengambilan URL langsung secara otomatis.'
          : 'Tautan target dari objektif tidak berhasil diakuisisi secara penuh melalui konektor otomatis.',
        impactNote:
          'Isi penuh dari tautan utama yang Anda sebutkan di objektif belum terbaca sistem.',
        tips: buildTipsForBlockedWebUrl(url),
      });
    }
  }

  // Check if objective explicitly asks about login-walled / API-gated platforms
  const objectiveAndScope = `${investigation.objective} ${investigation.scope.join(' ')}`;
  for (const rule of GATED_PLATFORM_RULES) {
    if (!rule.pattern.test(objectiveAndScope)) continue;
    const dedupeKey = `gated::${rule.id}`;
    if (seenKeys.has(dedupeKey)) continue;
    seenKeys.add(dedupeKey);
    const shortQ = investigation.objective.replace(/https?:\/\/[^\s]+/g, '').trim().slice(0, 100);
    requests.push({
      id: `manual-${requests.length + 1}`,
      sourceName: rule.sourceName,
      targetUrl: rule.buildUrl(shortQ || investigation.title),
      reason: rule.reason,
      impactNote:
        'Diskusi atau pernyataan langsung di platform tertutup ini tidak dapat diverifikasi oleh agen otomatis.',
      tips: rule.tips,
    });
  }

  return requests.slice(0, 6);
}
