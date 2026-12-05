import { NextRequest, NextResponse } from 'next/server';
import { extractBearerToken, recordAudit, verifySessionToken } from '@/lib/auth/session';

export async function POST(req: NextRequest) {
  const session = verifySessionToken(extractBearerToken(req));
  if (session) {
    recordAudit({
      req,
      actorId: session.actorId,
      action: 'AUTH_LOGOUT',
      resourceType: 'session',
      resourceId: session.actorId,
      status: 'ALLOW',
    });
  }
  return NextResponse.json({ ok: true });
}
