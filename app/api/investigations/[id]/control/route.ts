import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { setInvestigationControl } from '@/lib/agents/orchestrator';
import { assertInvestigationAccess, recordAudit, requireAuth } from '@/lib/auth/session';
import { getRepository } from '@/lib/db/sqlite';
import {
  cancelLangGraphRun,
  pauseLangGraphRun,
  resumeLangGraphRun,
} from '@/lib/orchestration/langgraph-runtime';

const ControlSchema = z.object({
  action: z.enum(['pause', 'resume', 'cancel']),
  runId: z.string().optional(),
});

export async function POST(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const auth = requireAuth(req);
  if (!auth.ok) return auth.response;

  const { id } = await context.params;
  const repo = getRepository();
  const bundle = repo.getInvestigationBundle(id);
  const access = assertInvestigationAccess(auth.session, bundle?.investigation);
  if (!access.ok) return access.response;

  const body = await req.json();
  const parsed = ControlSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: 'Aksi kontrol tidak valid.' }, { status: 400 });
  }

  setInvestigationControl(id, parsed.data.action);

  const runs = repo.listInvestigationRuns(id);
  const targetRun = parsed.data.runId
    ? runs.find((r) => r.id === parsed.data.runId)
    : runs.find(
        (r) => r.status === 'RUNNING' || r.status === 'PAUSED' || r.status === 'AWAITING_APPROVAL'
      ) ?? runs[0];

  if (parsed.data.action === 'pause') {
    if (targetRun) pauseLangGraphRun(targetRun.id, auth.session.actorId);
    repo.updateInvestigation(id, { status: 'PAUSED' });
  } else if (parsed.data.action === 'cancel') {
    if (targetRun) cancelLangGraphRun(targetRun.id, auth.session.actorId);
    repo.updateInvestigation(id, { status: 'CANCELLED' });
  } else if (parsed.data.action === 'resume') {
    if (targetRun && targetRun.status === 'AWAITING_APPROVAL') {
      await resumeLangGraphRun({ runId: targetRun.id, actorId: auth.session.actorId });
    } else if (targetRun) {
      repo.updateInvestigationRun(targetRun.id, { status: 'RUNNING' });
      repo.updateInvestigation(id, { status: 'RUNNING' });
    } else {
      repo.updateInvestigation(id, { status: 'RUNNING' });
    }
  }

  recordAudit({
    req,
    actorId: auth.session.actorId,
    action: `CONTROL_${parsed.data.action.toUpperCase()}`,
    resourceType: 'investigation_run',
    resourceId: targetRun?.id ?? id,
    status: 'ALLOW',
  });

  return NextResponse.json({ ok: true, action: parsed.data.action, runId: targetRun?.id ?? null });
}
