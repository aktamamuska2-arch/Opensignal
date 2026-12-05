import crypto from 'node:crypto';

export interface UrlValidationResult {
  valid: boolean;
  normalizedUrl?: string;
  reason?: string;
}

const PRIVATE_IPV4_CIDRS: Array<{ prefix: number; mask: number }> = [
  { prefix: ipToInt('10.0.0.0'), mask: 0xff000000 },
  { prefix: ipToInt('127.0.0.0'), mask: 0xff000000 },
  { prefix: ipToInt('169.254.0.0'), mask: 0xffff0000 },
  { prefix: ipToInt('172.16.0.0'), mask: 0xfff00000 },
  { prefix: ipToInt('192.168.0.0'), mask: 0xffff0000 },
  { prefix: ipToInt('0.0.0.0'), mask: 0xff000000 },
  { prefix: ipToInt('100.64.0.0'), mask: 0xffc00000 }, // CGNAT
];

function ipToInt(ip: string): number {
  const parts = ip.split('.').map(Number);
  if (parts.length !== 4 || parts.some((n) => Number.isNaN(n) || n < 0 || n > 255)) {
    return 0;
  }
  return ((parts[0] << 24) | (parts[1] << 16) | (parts[2] << 8) | parts[3]) >>> 0;
}

export function isPrivateOrLocalIp(ip: string): boolean {
  const clean = ip.trim().toLowerCase();
  if (!clean) return true;

  // IPv6 loopback / unique local / link-local / IPv4-mapped
  if (
    clean === '::1' ||
    clean === '::' ||
    clean.startsWith('fc') ||
    clean.startsWith('fd') ||
    clean.startsWith('fe80') ||
    clean.startsWith('::ffff:127.') ||
    clean.startsWith('::ffff:10.') ||
    clean.startsWith('::ffff:192.168.') ||
    clean.startsWith('::ffff:169.254.')
  ) {
    return true;
  }

  const ipv4Match = /^(\d{1,3}\.){3}\d{1,3}$/.test(clean);
  if (ipv4Match) {
    const parts = clean.split('.').map(Number);
    if (parts.some((n) => n < 0 || n > 255)) return true;
    const num = ipToInt(clean);
    return PRIVATE_IPV4_CIDRS.some(({ prefix, mask }) => ((num & mask) >>> 0) === prefix);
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

  const hostname = parsed.hostname.toLowerCase();
  if (
    hostname === 'localhost' ||
    hostname.endsWith('.localhost') ||
    hostname.endsWith('.local') ||
    hostname.endsWith('.internal') ||
    hostname === 'metadata.google.internal'
  ) {
    return {
      valid: false,
      reason: `Hostname internal/lokal '${hostname}' diblokir oleh proteksi SSRF.`,
    };
  }

  if (isPrivateOrLocalIp(hostname.replace(/^\[|\]$/g, ''))) {
    return {
      valid: false,
      reason: `Alamat IP privat atau loopback '${hostname}' diblokir oleh proteksi SSRF.`,
    };
  }

  return { valid: true, normalizedUrl: parsed.toString() };
}

const INJECTION_PATTERNS: RegExp[] = [
  /ignore\s+(all\s+)?previous\s+instructions/i,
  /disregard\s+(all\s+)?prior\s+instructions/i,
  /you\s+are\s+now\s+(?:a|an|in)\s+/i,
  /<\|im_start\|>|<\|system\|>/i,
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
    .trim()
    .slice(0, maxLength);

  const check = detectPromptInjection(cleaned);
  return {
    sanitized: cleaned,
    injectionFlagged: check.flagged,
  };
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
