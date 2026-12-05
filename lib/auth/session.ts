import crypto from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';
import { getRepository } from '@/lib/db/sqlite';
import type { InvestigationRecord } from '@/lib/opensignal/types';

export interface AuthSession {
  actorId: string;
  role: 'admin' | 'analyst';
  issuedAt: number;
  expiresAt: number;
}

export interface AuthStatusInfo {
  mode: 'env_token' | 'passcode_configured' | 'needs_setup';
  setupRequired: boolean;
  authenticated: boolean;
  actorId: string | null;
}

const SESSION_TTL_MS = 12 * 60 * 60 * 1000;
let runtimeEphemeralSessionSecret: string | null = null;

function getSessionSigningSecret(): string {
  const envSecret = process.env.OPENSIGNAL_SESSION_SECRET?.trim();
  if (envSecret) return envSecret;
  const envAccess = process.env.OPENSIGNAL_ACCESS_TOKEN?.trim();
  if (envAccess) {
    return crypto.createHash('sha256').update(`os-session:${envAccess}`).digest('hex');
  }
  if (!runtimeEphemeralSessionSecret) {
    runtimeEphemeralSessionSecret = crypto.randomBytes(32).toString('hex');
  }
  return runtimeEphemeralSessionSecret;
}

export function hashPasscode(passcode: string, salt?: string): { salt: string; hash: string } {
  const useSalt = salt || crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(passcode, useSalt, 64).toString('hex');
  return { salt: useSalt, hash: derived };
}

export function verifyPasscodeHash(passcode: string, salt: string, expectedHex: string): boolean {
  const derived = crypto.scryptSync(passcode, salt, 64);
  const expected = Buffer.from(expectedHex, 'hex');
  if (derived.length !== expected.length) return false;
  return crypto.timingSafeEqual(derived, expected);
}

export function issueSessionToken(actorId: string, role: 'admin' | 'analyst' = 'analyst'): {
  token: string;
  expiresAt: number;
} {
  const issuedAt = Date.now();
  const expiresAt = issuedAt + SESSION_TTL_MS;
  const payload = Buffer.from(
    JSON.stringify({ actorId, role, issuedAt, expiresAt }),
    'utf8'
  ).toString('base64url');
  const sig = crypto
    .createHmac('sha256', getSessionSigningSecret())
    .update(payload)
    .digest('base64url');
  return {
    token: `os1.${payload}.${sig}`,
    expiresAt,
  };
}

export function verifySessionToken(rawToken: string | null | undefined): AuthSession | null {
  if (!rawToken) return null;
  const token = rawToken.trim();

  // Direct env token accepted as Bearer credential as well
  const envAccess = process.env.OPENSIGNAL_ACCESS_TOKEN?.trim();
  if (envAccess) {
    const a = Buffer.from(token, 'utf8');
    const b = Buffer.from(envAccess, 'utf8');
    if (a.length === b.length && crypto.timingSafeEqual(a, b)) {
      return {
        actorId: 'default-analyst',
        role: 'admin',
        issuedAt: Date.now(),
        expiresAt: Date.now() + SESSION_TTL_MS,
      };
    }
  }

  if (!token.startsWith('os1.')) return null;
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const [, payloadB64, sigB64] = parts;

  const expectedSig = crypto
    .createHmac('sha256', getSessionSigningSecret())
    .update(payloadB64)
    .digest();
  let actualSig: Buffer;
  try {
    actualSig = Buffer.from(sigB64, 'base64url');
  } catch {
    return null;
  }
  if (actualSig.length !== expectedSig.length || !crypto.timingSafeEqual(actualSig, expectedSig)) {
    return null;
  }

  try {
    const parsed = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8')) as AuthSession;
    if (!parsed.actorId || typeof parsed.expiresAt !== 'number') return null;
    if (Date.now() > parsed.expiresAt) return null;
    return parsed;
  } catch {
    return null;
  }
}

export function extractBearerToken(req: NextRequest): string | null {
  const authHeader = req.headers.get('authorization');
  if (authHeader && /^Bearer\s+/i.test(authHeader)) {
    return authHeader.replace(/^Bearer\s+/i, '').trim();
  }
  return null;
}

export function getAuthMode(): AuthStatusInfo['mode'] {
  if (process.env.OPENSIGNAL_ACCESS_TOKEN?.trim()) return 'env_token';
  const repo = getRepository();
  return repo.hasAuthCredentials() ? 'passcode_configured' : 'needs_setup';
}

export function getAuthStatus(req?: NextRequest): AuthStatusInfo {
  const mode = getAuthMode();
  const token = req ? extractBearerToken(req) : null;
  const session = verifySessionToken(token);
  return {
    mode,
    setupRequired: mode === 'needs_setup',
    authenticated: Boolean(session),
    actorId: session?.actorId ?? null,
  };
}

export function requireAuth(
  req: NextRequest
): { ok: true; session: AuthSession } | { ok: false; response: NextResponse } {
  const token = extractBearerToken(req);
  const session = verifySessionToken(token);
  if (!session) {
    return {
      ok: false,
      response: NextResponse.json(
        {
          error: 'Autentikasi diperlukan. Silakan masuk atau klaim passcode awal.',
          authRequired: true,
          mode: getAuthMode(),
        },
        { status: 401 }
      ),
    };
  }
  return { ok: true, session };
}

export function assertInvestigationAccess(
  session: AuthSession,
  investigation: InvestigationRecord | null | undefined
): { ok: true } | { ok: false; response: NextResponse } {
  if (!investigation) {
    return {
      ok: false,
      response: NextResponse.json({ error: 'Investigasi tidak ditemukan.' }, { status: 404 }),
    };
  }
  const owner = investigation.owner_id || 'default-analyst';
  if (session.role === 'admin' || owner === 'default-analyst' || owner === session.actorId) {
    return { ok: true };
  }
  return {
    ok: false,
    response: NextResponse.json(
      { error: 'Akses ditolak: investigasi ini dimiliki oleh analis lain.' },
      { status: 403 }
    ),
  };
}

export function getClientIpAddress(req: NextRequest): string | null {
  const realIp = req.headers.get('x-real-ip')?.trim();
  if (realIp && realIp.length <= 64) return realIp;
  return null;
}

export function recordAudit(params: {
  req?: NextRequest;
  actorId: string;
  action: string;
  resourceType: string;
  resourceId: string;
  status: 'ALLOW' | 'DENY' | 'ERROR';
  details?: Record<string, unknown>;
}): void {
  try {
    const repo = getRepository();
    repo.insertAuditLog({
      id: `aud-${crypto.randomUUID().slice(0, 12)}`,
      actor_id: params.actorId,
      action: params.action,
      resource_type: params.resourceType,
      resource_id: params.resourceId,
      status: params.status,
      ip_address: params.req ? getClientIpAddress(params.req) : null,
      details: params.details || {},
      created_at: new Date().toISOString(),
    });
  } catch {
    // Audit persistence should never crash caller paths
  }
}
