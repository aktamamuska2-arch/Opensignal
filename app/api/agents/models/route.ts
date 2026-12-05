import { NextResponse } from 'next/server';
import { discoverGroqModels } from '@/lib/agents/groq-config';

export async function GET() {
  const result = await discoverGroqModels();
  return NextResponse.json(result);
}
