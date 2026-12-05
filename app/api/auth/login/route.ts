import crypto from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import {
  getAuthMode,
  issueSessionToken,
  recordAudit,
  verifyPasscodeHash,
} from '@/lib/auth/session';
import { getRepository } from '@/lib/db/sqlite';

const LoginSchema = z.object({
  passcode: z.string().min(1).max(256),
  actorId: z.string().min(1).max(60).default('default-analyst'),
});

export async function POST(req: NextRequest) {
  try {
    const body = await req.json();
    const parsed = LoginSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json({ error: 'Format kredensial tidak valid.' }, { status: 400 });
    }

    const mode = getAuthMode();
    if (mode === 'needs_setup') {
      return NextResponse.json(
        { error: 'Belum ada passcode awal. Selesaikan pengaturan awal terlebih dahulu.' },
        { status: 409 }
      );
    }

    if (mode === 'env_token') {
      const envToken = process.env.OPENSIGNAL_ACCESS_TOKEN?.trim() || '';
      const a = Buffer.from(parsed.data.passcode.trim(), 'utf8');
      const b = Buffer.from(envToken, 'utf8');
      const match = a.length === b.length && crypto.timingSafeEqual(a, b);
      if (!match) {
        recordAudit({
          req,
          actorId: parsed.data.actorId,
          action: 'AUTH_LOGIN',
          resourceType: 'session',
          resourceId: 'env_token',
          status: 'DENY',
        });
        return NextResponse.json({ error: 'Token akses tidak sesuai.' }, { status: 401 });
      }
      const session = issueSessionToken(parsed.data.actorId.trim(), 'admin');
      recordAudit({
        req,
        actorId: parsed.data.actorId.trim(),
        action: 'AUTH_LOGIN',
        resourceType: 'session',
        resourceId: 'env_token',
        status: 'ALLOW',
      });
      return NextResponse.json({
        ok: true,
        token: session.token,
        expiresAt: session.expiresAt,
        actorId: parsed.data.actorId.trim(),
        role: 'admin',
      });
    }

    const repo = getRepository();
    const cred = repo.getAuthCredentialByActor(parsed.data.actorId.trim());
    if (!cred || !verifyPasscodeHash(parsed.data.passcode, cred.salt, cred.password_hash)) {
      recordAudit({
        req,
        actorId: parsed.data.actorId.trim(),
        action: 'AUTH_LOGIN',
        resourceType: 'session',
        resourceId: parsed.data.actorId.trim(),
        status: 'DENY',
      });
      return NextResponse.json({ error: 'Passcode atau identitas analis salah.' }, { status: 401 });
    }

    repo.updateAuthLastLogin(cred.actor_id, new Date().toISOString());
    const session = issueSessionToken(cred.actor_id, cred.role);
    recordAudit({
      req,
      actorId: cred.actor_id,
      action: 'AUTH_LOGIN',
      resourceType: 'session',
      resourceId: cred.actor_id,
      status: 'ALLOW',
    });

    return NextResponse.json({
      ok: true,
      token: session.token,
      expiresAt: session.expiresAt,
      actorId: cred.actor_id,
      role: cred.role,
    });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Gagal memproses login.' },
      { status: 500 }
    );
  }
}
