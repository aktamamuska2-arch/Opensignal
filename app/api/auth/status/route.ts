import { NextRequest, NextResponse } from 'next/server';
import { getAuthStatus } from '@/lib/auth/session';

export async function GET(req: NextRequest) {
  // Never let a browser/proxy cache auth state, otherwise a fresh login still looks signed out.
  return NextResponse.json(getAuthStatus(req), {
    headers: { 'Cache-Control': 'no-store, max-age=0' },
  });
}
