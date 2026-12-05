import crypto from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import {
  getAuthMode,
  hashPasscode,
  issueSessionToken,
  recordAudit,
} from '@/lib/auth/session';
import { getRepository } from '@/lib/db/sqlite';

const SetupSchema = z.object({
  passcode: z.string().min(8).max(128),
  actorId: z.string().min(2).max(60).default('default-analyst'),
});

export async function POST(req: NextRequest) {
  try {
    const mode = getAuthMode();
    if (mode === 'env_token') {
      return NextResponse.json(
        { error: 'OPENSIGNAL_ACCESS_TOKEN aktif di environment; setup passcode dinonaktifkan.' },
        { status: 409 }
      );
    }

    const body = await req.json();
    const parsed = SetupSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: 'Passcode minimal 8 karakter.', details: parsed.error.flatten() },
        { status: 400 }
      );
    }

    const repo = getRepository();
    const { salt, hash } = hashPasscode(parsed.data.passcode);
    const now = new Date().toISOString();
    const claimed = repo.claimAuthCredential({
      id: `cred-${crypto.randomUUID().slice(0, 12)}`,
      actor_id: parsed.data.actorId.trim(),
      salt,
      password_hash: hash,
      role: 'admin',
      created_at: now,
      last_login_at: now,
    });

    if (!claimed) {
      recordAudit({
        req,
        actorId: parsed.data.actorId,
        action: 'AUTH_SETUP_CLAIM',
        resourceType: 'auth_credentials',
        resourceId: parsed.data.actorId,
        status: 'DENY',
        details: { reason: 'already_claimed' },
      });
      return NextResponse.json(
        { error: 'Passcode awal sudah diklaim sebelumnya. Silakan masuk.' },
        { status: 409 }
      );
    }

    const session = issueSessionToken(parsed.data.actorId.trim(), 'admin');
    recordAudit({
      req,
      actorId: parsed.data.actorId.trim(),
      action: 'AUTH_SETUP_CLAIM',
      resourceType: 'auth_credentials',
      resourceId: parsed.data.actorId.trim(),
      status: 'ALLOW',
    });

    return NextResponse.json({
      ok: true,
      token: session.token,
      expiresAt: session.expiresAt,
      actorId: parsed.data.actorId.trim(),
      role: 'admin',
    });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Gagal mengatur passcode awal.' },
      { status: 500 }
    );
  }
}
