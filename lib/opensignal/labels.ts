import type {
  AgentRole,
  ConnectorAuthClass,
  EntityType,
  EpistemicLabel,
  RelationshipEpistemicStatus,
  VerificationStatus,
} from './types';

export const AUTH_CLASS_LABELS: Record<ConnectorAuthClass, string> = {
  FREE_NO_AUTH: 'Gratis · tanpa kunci',
  FREE_WITH_API_KEY: 'Gratis · perlu kunci API',
  PAID_OR_RESTRICTED: 'Terbatas / berbayar',
  LOCAL_SELF_HOSTED: 'Lokal / mandiri',
};

export const AGENT_CONNECTION_LABELS: Record<
  'CONNECTED' | 'MISSING' | 'INVALID' | 'FALLBACK',
  string
> = {
  CONNECTED: 'Terhubung',
  MISSING: 'Belum diatur',
  INVALID: 'Kunci tidak valid',
  FALLBACK: 'Kunci cadangan',
};

export interface AgentVisualIdentity {
  role: AgentRole;
  shortName: string;
  title: string;
  colorVar: string;
  hex: string;
  badgeClass: string;
  textClass: string;
  borderClass: string;
  dotClass: string;
  permissionSummary: string;
}

export const AGENT_IDENTITIES: Record<AgentRole, AgentVisualIdentity> = {
  recon: {
    role: 'recon',
    shortName: 'Recon',
    title: 'Agen Recon',
    colorVar: 'var(--os-agent-recon)',
    hex: '#38BDF8',
    badgeClass: 'text-sky-300 bg-sky-950/50 border-sky-800/70',
    textClass: 'text-sky-300',
    borderClass: 'border-sky-500/40',
    dotClass: 'bg-sky-400',
    permissionSummary: 'Merencanakan cabang akuisisi dan memilih konektor sumber terbuka.',
  },
  analyst: {
    role: 'analyst',
    shortName: 'Analyst',
    title: 'Agen Analyst',
    colorVar: 'var(--os-agent-analyst)',
    hex: '#A78BFA',
    badgeClass: 'text-violet-300 bg-violet-950/50 border-violet-800/70',
    textClass: 'text-violet-300',
    borderClass: 'border-violet-500/40',
    dotClass: 'bg-violet-400',
    permissionSummary: 'Mengekstrak entitas, relasi, dan klaim hanya dari bukti tersimpan.',
  },
  auditor: {
    role: 'auditor',
    shortName: 'Auditor',
    title: 'Agen Auditor',
    colorVar: 'var(--os-agent-auditor)',
    hex: '#F59E0B',
    badgeClass: 'text-amber-300 bg-amber-950/50 border-amber-800/70',
    textClass: 'text-amber-300',
    borderClass: 'border-amber-500/40',
    dotClass: 'bg-amber-400',
    permissionSummary: 'Menguji silang klaim terhadap bukti mentah dan mencatat celah audit.',
  },
};

export interface EntityTypeMeta {
  type: EntityType;
  label: string;
  hex: string;
  cssVar: string;
  shape: 'circle' | 'rounded' | 'diamond' | 'hexagon';
}

export const ENTITY_TYPE_META: Record<EntityType, EntityTypeMeta> = {
  DOMAIN: {
    type: 'DOMAIN',
    label: 'Domain',
    hex: '#14B8A6',
    cssVar: 'var(--os-ent-domain)',
    shape: 'circle',
  },
  IP_ADDRESS: {
    type: 'IP_ADDRESS',
    label: 'Alamat IP',
    hex: '#3B82F6',
    cssVar: 'var(--os-ent-ip)',
    shape: 'rounded',
  },
  ASN: {
    type: 'ASN',
    label: 'Jaringan ASN',
    hex: '#F97316',
    cssVar: 'var(--os-ent-asn)',
    shape: 'hexagon',
  },
  CERTIFICATE: {
    type: 'CERTIFICATE',
    label: 'Sertifikat TLS',
    hex: '#EAB308',
    cssVar: 'var(--os-ent-cert)',
    shape: 'diamond',
  },
  ORGANIZATION: {
    type: 'ORGANIZATION',
    label: 'Organisasi',
    hex: '#A855F7',
    cssVar: 'var(--os-ent-org)',
    shape: 'rounded',
  },
  COMPANY: {
    type: 'COMPANY',
    label: 'Perusahaan',
    hex: '#A855F7',
    cssVar: 'var(--os-ent-org)',
    shape: 'rounded',
  },
  PUBLIC_INSTITUTION: {
    type: 'PUBLIC_INSTITUTION',
    label: 'Institusi Publik',
    hex: '#A855F7',
    cssVar: 'var(--os-ent-org)',
    shape: 'rounded',
  },
  VULNERABILITY: {
    type: 'VULNERABILITY',
    label: 'Kerentanan (CVE)',
    hex: '#F43F5E',
    cssVar: 'var(--os-ent-vuln)',
    shape: 'diamond',
  },
  SOFTWARE_PACKAGE: {
    type: 'SOFTWARE_PACKAGE',
    label: 'Paket Perangkat Lunak',
    hex: '#10B981',
    cssVar: 'var(--os-ent-pkg)',
    shape: 'rounded',
  },
  LOCATION: {
    type: 'LOCATION',
    label: 'Lokasi',
    hex: '#84CC16',
    cssVar: 'var(--os-ent-loc)',
    shape: 'circle',
  },
  PUBLIC_EVENT: {
    type: 'PUBLIC_EVENT',
    label: 'Peristiwa Publik',
    hex: '#EC4899',
    cssVar: 'var(--os-ent-event)',
    shape: 'diamond',
  },
  NEWS_ARTICLE: {
    type: 'NEWS_ARTICLE',
    label: 'Artikel Berita',
    hex: '#6366F1',
    cssVar: 'var(--os-ent-doc)',
    shape: 'rounded',
  },
  PUBLIC_REPORT: {
    type: 'PUBLIC_REPORT',
    label: 'Laporan Publik',
    hex: '#6366F1',
    cssVar: 'var(--os-ent-doc)',
    shape: 'rounded',
  },
  PUBLIC_FIGURE: {
    type: 'PUBLIC_FIGURE',
    label: 'Tokoh Publik',
    hex: '#EC4899',
    cssVar: 'var(--os-ent-event)',
    shape: 'circle',
  },
};

export function getEntityMeta(type: string): EntityTypeMeta {
  return (
    ENTITY_TYPE_META[type as EntityType] ?? {
      type: 'DOMAIN',
      label: type.replace(/_/g, ' ').toLowerCase(),
      hex: '#94A3B8',
      cssVar: 'var(--os-text-muted)',
      shape: 'circle',
    }
  );
}

const RELATIONSHIP_LABELS: Record<string, string> = {
  DOMAIN_RESOLVES_TO_IP: 'me-resolve ke',
  IP_ANNOUNCED_BY_ASN: 'diumumkan oleh',
  ORGANIZATION_PUBLISHED_DOCUMENT: 'menerbitkan catatan untuk',
  DOMAIN_HAS_CERTIFICATE: 'memiliki sertifikat TLS',
  SUBDOMAIN_OF: 'merupakan subdomain dari',
  HOSTED_IN_LOCATION: 'berlokasi di',
  PACKAGE_HAS_VULNERABILITY: 'terdampak kerentanan',
  MAINTAINED_BY: 'dikelola oleh',
  MENTIONS_ENTITY: 'menyebutkan',
  LOCATED_IN: 'berlokasi di',
  ASSOCIATED_WITH: 'terkait dengan',
  REPORTS_EVENT: 'melaporkan peristiwa',
  DEPENDENCY_OF: 'bergantung pada',
  SHARES_INFRASTRUCTURE: 'berbagi infrastruktur dengan',
};

export function formatRelationshipLabel(raw: string): string {
  const mapped = RELATIONSHIP_LABELS[raw];
  if (mapped) return mapped;
  return raw.replace(/_/g, ' ').toLowerCase();
}

export const EPISTEMIC_STATUS_LABELS: Record<RelationshipEpistemicStatus, string> = {
  DIRECTLY_OBSERVED: 'Teramati langsung',
  SOURCE_REPORTED: 'Dilaporkan sumber',
  INFERRED: 'Inferensi analitis',
  DISPUTED: 'Disengketakan',
};

export const VERIFICATION_STATUS_LABELS: Record<VerificationStatus, string> = {
  VERIFIED_WITH_EVIDENCE: 'Terverifikasi bukti',
  SUPPORTED_BUT_INCOMPLETE: 'Didukung · belum lengkap',
  CONFLICTING_EVIDENCE: 'Bukti bertentangan',
  UNVERIFIED: 'Belum diverifikasi',
  UNSUPPORTED: 'Tidak didukung',
  REJECTED: 'Ditolak audit',
};

export const EPISTEMIC_CLAIM_LABELS: Record<EpistemicLabel, string> = {
  FACT: 'FACT',
  SOURCE_REPORTED_CLAIM: 'KLAIM SUMBER',
  ANALYTICAL_INTERPRETATION: 'INTERPRETASI',
  HYPOTHESIS: 'HIPOTESIS',
  UNVERIFIED: 'BELUM TERVERIFIKASI',
};

const CONFIG_KEY_LABELS: Record<string, string> = {
  target: 'Target domain / IP',
  domain: 'Nama domain',
  url: 'URL / domain arsip',
  feedUrl: 'URL umpan RSS / Atom',
  query: 'Kata kunci pencarian',
  packageName: 'Nama paket',
  ecosystem: 'Ekosistem paket',
  recordTypes: 'Tipe rekaman DNS',
  provider: 'Penyedia DoH',
  targetKind: 'Jenis target',
  timespan: 'Rentang waktu',
  period: 'Periode waktu',
  language: 'Bahasa berita',
  country: 'Kode negara',
  topic: 'Topik berita',
  focus: 'Fokus pencarian',
  maxRecords: 'Batas jumlah dokumen',
  maxResults: 'Maks. jumlah hasil',
  limit: 'Batas hasil',
  lat: 'Garis lintang',
  lon: 'Garis bujur',
  radiusMeters: 'Radius pencarian (meter)',
  amenity: 'Kategori infrastruktur',
  maxBranches: 'Maks. cabang eksplorasi',
  prioritizeFreeNoAuth: 'Prioritaskan sumber tanpa kunci',
  isolatePromptInjection: 'Isolasi injeksi prompt',
  strictEvidenceCitations: 'Wajibkan sitasi bukti',
  challengeClaims: 'Uji silang klaim',
  extractDomains: 'Ekstrak domain',
  extractIps: 'Ekstrak alamat IP',
  extractCves: 'Ekstrak pengenal CVE',
  dedupeByHash: 'Deduplikasi berdasar hash',
};

export function formatConfigKey(key: string): string {
  if (CONFIG_KEY_LABELS[key]) return CONFIG_KEY_LABELS[key];
  return key
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .replace(/_/g, ' ')
    .replace(/^./, (c) => c.toUpperCase());
}

export function formatPropertyKey(key: string): string {
  const map: Record<string, string> = {
    first_seen: 'Pertama terlihat',
    last_seen: 'Terakhir terlihat',
    ttl: 'Masa berlaku (TTL)',
    rfc: 'Standar RFC',
    prefix: 'Prefiks jaringan',
    rpki: 'Validasi RPKI',
    holder: 'Pemegang alokasi',
    role: 'Peran',
    country: 'Negara',
    issuer: 'Penerbit sertifikat',
    severity: 'Tingkat keparahan',
    cvss: 'Skor CVSS',
    version: 'Versi',
    registry: 'Registri',
    asn: 'ASN',
    registrar: 'Registrar',
  };
  return map[key] ?? formatConfigKey(key);
}

const MONTH_NAMES = ['Jan', 'Feb', 'Mar', 'Apr', 'Mei', 'Jun', 'Jul', 'Agu', 'Sep', 'Okt', 'Nov', 'Des'];

export function formatTimestamp(iso: string | null | undefined, includeTime = true): string {
  if (!iso) return '-';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const day = String(d.getUTCDate()).padStart(2, '0');
  const mon = MONTH_NAMES[d.getUTCMonth()];
  const yr = d.getUTCFullYear();
  if (!includeTime) return `${day} ${mon} ${yr}`;
  const hh = String(d.getUTCHours()).padStart(2, '0');
  const mm = String(d.getUTCMinutes()).padStart(2, '0');
  return `${day} ${mon} ${yr}, ${hh}:${mm}`;
}
