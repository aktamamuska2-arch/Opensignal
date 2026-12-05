import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { assertInvestigationAccess, recordAudit, requireAuth } from '@/lib/auth/session';
import { getRepository } from '@/lib/db/sqlite';
import { AutonomyModeSchema, RunGuardrailsSchema } from '@/lib/opensignal/workflow-validation';
import { forkRunFromCheckpointOrEvent } from '@/lib/orchestration/langgraph-runtime';

const ForkSchema = z.object({
  checkpointId: z.string().optional(),
  afterEventSeq: z.number().int().nonnegative().optional(),
  autonomyMode: AutonomyModeSchema.optional(),
  guardrails: RunGuardrailsSchema.partial().optional(),
});

export async function POST(
  req: NextRequest,
  context: { params: Promise<{ id: string; runId: string }> }
) {
  const auth = requireAuth(req);
  if (!auth.ok) return auth.response;

  const { id, runId } = await context.params;
  const repo = getRepository();
  const bundle = repo.getInvestigationBundle(id);
  const access = assertInvestigationAccess(auth.session, bundle?.investigation);
  if (!access.ok) return access.response;

  try {
    const body = await req.json().catch(() => ({}));
    const parsed = ForkSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json({ error: 'Parameter fork tidak valid.' }, { status: 400 });
    }

    const result = await forkRunFromCheckpointOrEvent({
      sourceRunId: runId,
      checkpointId: parsed.data.checkpointId,
      afterEventSeq: parsed.data.afterEventSeq,
      autonomyMode: parsed.data.autonomyMode,
      guardrails: parsed.data.guardrails,
      actorId: auth.session.actorId,
    });

    recordAudit({
      req,
      actorId: auth.session.actorId,
      action: 'FORK_INVESTIGATION_RUN',
      resourceType: 'investigation_run',
      resourceId: result.forkedRun.id,
      status: 'ALLOW',
      details: { sourceRunId: runId, afterEventSeq: parsed.data.afterEventSeq },
    });

    return NextResponse.json(result, { status: 201 });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Gagal melakukan fork run.' },
      { status: 400 }
    );
  }
}
