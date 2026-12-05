import { NextRequest, NextResponse } from 'next/server';
import { discoverGroqModels } from '@/lib/agents/groq-config';
import { requireAuth } from '@/lib/auth/session';

export async function GET(req: NextRequest) {
  const auth = requireAuth(req);
  if (!auth.ok) return auth.response;

  const result = await discoverGroqModels();
  return NextResponse.json(result);
}
