import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { getAllAgentStatuses, testAgentConnection } from '@/lib/agents/groq-config';

const TestAgentSchema = z.object({
  role: z.enum(['recon', 'analyst', 'auditor']),
  apiKey: z.string().optional(),
  model: z.string().optional(),
});

export async function POST(req: NextRequest) {
  try {
    const body = await req.json();
    const parsed = TestAgentSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json({ error: 'Peran agen tidak valid.' }, { status: 400 });
    }
    const result = await testAgentConnection(parsed.data.role, {
      apiKey: parsed.data.apiKey,
      model: parsed.data.model,
    });
    return NextResponse.json({
      result,
      agents: getAllAgentStatuses(),
    });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Gagal menguji koneksi agen.' },
      { status: 500 }
    );
  }
}
