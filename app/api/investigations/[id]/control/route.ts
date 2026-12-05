import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { setInvestigationControl } from '@/lib/agents/orchestrator';
import { getRepository } from '@/lib/db/sqlite';

const ControlSchema = z.object({
  action: z.enum(['pause', 'resume', 'cancel']),
});

export async function POST(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const { id } = await context.params;
  const body = await req.json();
  const parsed = ControlSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: 'Aksi kontrol tidak valid.' }, { status: 400 });
  }

  setInvestigationControl(id, parsed.data.action);
  const repo = getRepository();
  if (parsed.data.action === 'pause') {
    repo.updateInvestigation(id, { status: 'PAUSED' });
  } else if (parsed.data.action === 'resume') {
    repo.updateInvestigation(id, { status: 'RUNNING' });
  } else if (parsed.data.action === 'cancel') {
    repo.updateInvestigation(id, { status: 'CANCELLED' });
  }

  return NextResponse.json({ ok: true, action: parsed.data.action });
}
