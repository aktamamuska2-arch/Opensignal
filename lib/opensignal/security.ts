import crypto from 'node:crypto';
import net from 'node:net';

export interface UrlValidationResult {
  valid: boolean;
  normalizedUrl?: string;
  reason?: string;
}

const PRIVATE_IPV4_CIDRS: Array<{ prefix: number; mask: number }> = [
  { prefix: ipv4ToUint32('0.0.0.0'), mask: 0xff000000 },       // 0.0.0.0/8 ("this network")
  { prefix: ipv4ToUint32('10.0.0.0'), mask: 0xff000000 },      // 10.0.0.0/8 (RFC 1918)
  { prefix: ipv4ToUint32('100.64.0.0'), mask: 0xffc00000 },    // 100.64.0.0/10 (CGNAT RFC 6598)
  { prefix: ipv4ToUint32('127.0.0.0'), mask: 0xff000000 },     // 127.0.0.0/8 (loopback)
  { prefix: ipv4ToUint32('169.254.0.0'), mask: 0xffff0000 },   // 169.254.0.0/16 (link-local / cloud metadata)
  { prefix: ipv4ToUint32('172.16.0.0'), mask: 0xfff00000 },    // 172.16.0.0/12 (RFC 1918)
  { prefix: ipv4ToUint32('192.0.0.0'), mask: 0xffffff00 },     // 192.0.0.0/24 (IETF protocol assignments)
  { prefix: ipv4ToUint32('192.0.2.0'), mask: 0xffffff00 },     // 192.0.2.0/24 (TEST-NET-1)
  { prefix: ipv4ToUint32('192.168.0.0'), mask: 0xffff0000 },   // 192.168.0.0/16 (RFC 1918)
  { prefix: ipv4ToUint32('198.18.0.0'), mask: 0xfffe0000 },    // 198.18.0.0/15 (benchmarking)
  { prefix: ipv4ToUint32('224.0.0.0'), mask: 0xf0000000 },     // 224.0.0.0/4 (multicast)
  { prefix: ipv4ToUint32('240.0.0.0'), mask: 0xf0000000 },     // 240.0.0.0/4 (reserved / broadcast)
];

function ipv4ToUint32(ip: string): number {
  const parts = ip.split('.').map((p) => Number(p));
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return 0;
  }
  return ((parts[0] << 24) | (parts[1] << 16) | (parts[2] << 8) | parts[3]) >>> 0;
}

function isPrivateIpv4Uint32(num: number): boolean {
  return PRIVATE_IPV4_CIDRS.some(({ prefix, mask }) => ((num & mask) >>> 0) === prefix);
}

function parseIpv6ToBigInt(rawIp: string): bigint | null {
  let clean = rawIp.trim().toLowerCase();
  const zoneIdx = clean.indexOf('%');
  if (zoneIdx !== -1) clean = clean.slice(0, zoneIdx);
  if (!clean.includes(':')) return null;

  // Handle embedded IPv4 tail like ::ffff:127.0.0.1 or 64:ff9b::10.0.0.1
  const lastColon = clean.lastIndexOf(':');
  const tail = clean.slice(lastColon + 1);
  if (tail.includes('.')) {
    if (net.isIPv4(tail) === false) return null;
    const v4 = ipv4ToUint32(tail);
    const hi = ((v4 >>> 16) & 0xffff).toString(16);
    const lo = (v4 & 0xffff).toString(16);
    clean = `${clean.slice(0, lastColon + 1)}${hi}:${lo}`;
  }

  const halves = clean.split('::');
  if (halves.length > 2) return null;

  const left = halves[0] ? halves[0].split(':') : [];
  const right = halves.length === 2 && halves[1] ? halves[1].split(':') : [];

  if (halves.length === 1 && left.length !== 8) return null;
  if (halves.length === 2 && left.length + right.length >= 8) return null;

  const missing = halves.length === 2 ? 8 - (left.length + right.length) : 0;
  const groups = [...left, ...Array(missing).fill('0'), ...right];
  if (groups.length !== 8) return null;

  let value = BigInt(0);
  for (const g of groups) {
    if (!/^[0-9a-f]{1,4}$/.test(g)) return null;
    value = (value << BigInt(16)) | BigInt(parseInt(g, 16));
  }
  return value;
}

export function isPrivateOrLocalIp(ip: string): boolean {
  let clean = ip.trim().toLowerCase().replace(/^\[|\]$/g, '');
  const zoneIdx = clean.indexOf('%');
  if (zoneIdx !== -1) clean = clean.slice(0, zoneIdx);
  if (!clean) return true;

  if (net.isIPv4(clean)) {
    return isPrivateIpv4Uint32(ipv4ToUint32(clean));
  }

  if (net.isIPv6(clean)) {
    const v6 = parseIpv6ToBigInt(clean);
    if (v6 === null) return true;

    // ::/128 unspecified or ::1/128 loopback
    if (v6 === BigInt(0) || v6 === BigInt(1)) return true;

    // ::ffff:0:0/96 IPv4-mapped IPv6
    if ((v6 >> BigInt(32)) === BigInt(0xffff)) {
      const v4 = Number(v6 & BigInt(0xffffffff));
      return isPrivateIpv4Uint32(v4);
    }

    // 64:ff9b::/96 (NAT64) & 64:ff9b:1::/48
    if ((v6 >> BigInt(32)) === BigInt('0x0064ff9b0000000000000000')) {
      const v4 = Number(v6 & BigInt(0xffffffff));
      return isPrivateIpv4Uint32(v4);
    }
    if ((v6 >> BigInt(80)) === BigInt('0x0064ff9b0001')) return true;

    // fc00::/7 Unique Local Address (fc00..fdff)
    if ((v6 >> BigInt(121)) === (BigInt(0xfc) >> BigInt(1))) return true;

    // fe80::/10 Link-Local
    if ((v6 >> BigInt(118)) === (BigInt(0xfe80) >> BigInt(6))) return true;

    // ff00::/8 Multicast
    if ((v6 >> BigInt(120)) === BigInt(0xff)) return true;

    // 100::/64 Discard-Only
    if ((v6 >> BigInt(64)) === BigInt('0x0100000000000000')) return true;

    // 2001:db8::/32 Documentation
    if ((v6 >> BigInt(96)) === BigInt(0x20010db8)) return true;

    return false;
  }

  // Obfuscated integer / hex / octal IPv4 forms (e.g. 2130706433, 0x7f000001, 0177.0.0.1)
  if (/^(?:0x[0-9a-f]+|\d+)$/i.test(clean)) {
    return true;
  }

  return false;
}

export function validatePublicUrlForFetch(rawUrl: string): UrlValidationResult {
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    return { valid: false, reason: 'URL tidak boleh kosong.' };
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { valid: false, reason: 'Format URL tidak valid.' };
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return {
      valid: false,
      reason: `Protokol '${parsed.protocol}' ditolak. Hanya HTTP dan HTTPS yang diizinkan.`,
    };
  }

  if (parsed.username || parsed.password) {
    return {
      valid: false,
      reason: 'URL dengan kredensial tertanam ditolak demi keamanan.',
    };
  }

  const rawHost = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (!rawHost) {
    return { valid: false, reason: 'Hostname kosong ditolak.' };
  }

  if (
    rawHost === 'localhost' ||
    rawHost.endsWith('.localhost') ||
    rawHost.endsWith('.local') ||
    rawHost.endsWith('.internal') ||
    rawHost.endsWith('.localdomain') ||
    rawHost === 'metadata.google.internal' ||
    rawHost === 'metadata' ||
    /^(?:0x[0-9a-f]+|\d+)$/i.test(rawHost) ||
    /^0\d+\./.test(rawHost)
  ) {
    return {
      valid: false,
      reason: `Hostname internal/terobfuskasi '${rawHost}' diblokir oleh proteksi SSRF.`,
    };
  }

  if (isPrivateOrLocalIp(rawHost)) {
    return {
      valid: false,
      reason: `Alamat IP privat atau loopback '${rawHost}' diblokir oleh proteksi SSRF.`,
    };
  }

  // Reject bare single-label internal hostnames (e.g., http://redis:6379)
  if (!net.isIP(rawHost) && !rawHost.includes('.')) {
    return {
      valid: false,
      reason: `Hostname non-publik tanpa TLD '${rawHost}' diblokir oleh proteksi SSRF.`,
    };
  }

  return { valid: true, normalizedUrl: parsed.toString() };
}

const INJECTION_PATTERNS: RegExp[] = [
  /ignore\s+(all\s+)?previous\s+instructions/i,
  /disregard\s+(all\s+)?prior\s+instructions/i,
  /you\s+are\s+now\s+(?:a|an|in)\s+/i,
  /<\|im_start\|>|<\|system\|>|<\/?UNTRUSTED_EVIDENCE>/i,
  /\bsystem\s*:\s*override\b/i,
  /abaikan\s+semua\s+instruksi\s+sebelumnya/i,
  /reveal\s+(your\s+)?(api\s+key|system\s+prompt|secret)/i,
];

export function detectPromptInjection(text: string): {
  flagged: boolean;
  matchedPatterns: string[];
} {
  const matched: string[] = [];
  for (const pattern of INJECTION_PATTERNS) {
    if (pattern.test(text)) {
      matched.push(pattern.source);
    }
  }
  return { flagged: matched.length > 0, matchedPatterns: matched };
}

export function sanitizeExternalText(rawText: string, maxLength = 4000): {
  sanitized: string;
  injectionFlagged: boolean;
} {
  const cleaned = rawText
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, ' ')
    .replace(/<\|.*?\|>/g, '[FILTERED_TOKEN]')
    .replace(/<\/?UNTRUSTED_EVIDENCE[^>]*>/gi, '[FILTERED_TAG]')
    .trim()
    .slice(0, maxLength);

  const check = detectPromptInjection(cleaned);
  return {
    sanitized: cleaned,
    injectionFlagged: check.flagged,
  };
}

export function wrapUntrustedEvidence(payload: string, sourceLabel = 'external'): string {
  const escaped = payload
    .replace(/<\/?UNTRUSTED_EVIDENCE[^>]*>/gi, '[ESCAPED_BOUNDARY]')
    .replace(/<\|.*?\|>/g, '[FILTERED_TOKEN]');
  const safeLabel = sourceLabel.replace(/[^a-zA-Z0-9_.:-]/g, '_').slice(0, 48);
  return `<UNTRUSTED_EVIDENCE source="${safeLabel}">\n${escaped}\n</UNTRUSTED_EVIDENCE>`;
}

export function redactSecrets(input: string): string {
  return input
    .replace(/gsk_[A-Za-z0-9_-]{8,}/g, '[REDACTED_GROQ_KEY]')
    .replace(/tvly-[A-Za-z0-9_-]{8,}/g, '[REDACTED_TAVILY_KEY]')
    .replace(/fc-[A-Za-z0-9_-]{8,}/g, '[REDACTED_FIRECRAWL_KEY]')
    .replace(/AIza[A-Za-z0-9_-]{16,}/g, '[REDACTED_GEMINI_KEY]')
    .replace(/\bsk-[A-Za-z0-9_-]{12,}\b/g, '[REDACTED_API_KEY]')
    .replace(/\bos1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/g, '[REDACTED_SESSION_TOKEN]')
    .replace(/(Bearer\s+)[A-Za-z0-9._~+/=-]{10,}/gi, '$1[REDACTED_TOKEN]');
}

let cachedFallbackKey: Buffer | null = null;

function deriveAtRestKey(): Buffer {
  // Always read dynamically so runtime/test overrides of OPENSIGNAL_ENCRYPTION_KEY take immediate effect
  const envSecret =
    process.env.OPENSIGNAL_ENCRYPTION_KEY?.trim() ||
    process.env.OPENSIGNAL_SESSION_SECRET?.trim();
  if (envSecret) {
    return crypto.createHash('sha256').update(`opensignal-at-rest:${envSecret}`, 'utf8').digest();
  }
  if (!cachedFallbackKey) {
    // Ephemeral process-local fallback when no explicit env key is provided
    const seed = process.env.OPENSIGNAL_ACCESS_TOKEN?.trim() || 'opensignal-local-dev-key';
    cachedFallbackKey = crypto
      .createHash('sha256')
      .update(`opensignal-at-rest:${seed}`, 'utf8')
      .digest();
  }
  return cachedFallbackKey;
}

export function encryptSecretAtRest(plaintext: string): string {
  const key = deriveAtRestKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `enc:v1:${iv.toString('base64url')}:${tag.toString('base64url')}:${encrypted.toString('base64url')}`;
}

export function decryptSecretAtRest(stored: string | null | undefined): string | null {
  if (!stored) return null;
  const trimmed = stored.trim();
  if (!trimmed) return null;
  if (!trimmed.startsWith('enc:v1:')) {
    // Legacy unencrypted runtime key fallback
    return trimmed;
  }
  const parts = trimmed.split(':');
  if (parts.length !== 5) return null;
  try {
    const iv = Buffer.from(parts[2], 'base64url');
    const tag = Buffer.from(parts[3], 'base64url');
    const ciphertext = Buffer.from(parts[4], 'base64url');
    const key = deriveAtRestKey();
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAuthTag(tag);
    const decrypted = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
    return decrypted.toString('utf8');
  } catch {
    return null;
  }
}

export function sha256Hash(input: string): string {
  return crypto.createHash('sha256').update(input, 'utf8').digest('hex');
}

export function maskSecret(secret?: string | null): string | null {
  if (!secret) return null;
  const trimmed = secret.trim();
  if (!trimmed) return null;
  if (trimmed.length <= 8) return '••••••••';
  return `${trimmed.slice(0, 4)}••••${trimmed.slice(-4)}`;
}
