import { NextRequest, NextResponse } from 'next/server';
import { getAuthStatus } from '@/lib/auth/session';

export async function GET(req: NextRequest) {
  return NextResponse.json(getAuthStatus(req));
}
