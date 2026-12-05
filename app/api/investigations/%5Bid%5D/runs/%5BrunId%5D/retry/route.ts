import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { assertInvestigationAccess, recordAudit, requireAuth } from '@/lib/auth/session';
import { getRepository } from '@/lib/db/sqlite';
import { retryRuntimeTaskIdempotent } from '@/lib/orchestration/langgraph-runtime';

const RetrySchema = z.object({
  taskId: z.string().min(1),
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
    const body = await req.json();
    const parsed = RetrySchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json({ error: 'taskId wajib diisi.' }, { status: 400 });
    }

    const res = await retryRuntimeTaskIdempotent({
      runId,
      taskId: parsed.data.taskId,
      actorId: auth.session.actorId,
    });

    recordAudit({
      req,
      actorId: auth.session.actorId,
      action: 'RETRY_RUNTIME_TASK',
      resourceType: 'runtime_task',
      resourceId: parsed.data.taskId,
      status: 'ALLOW',
      details: { runId, idempotentHit: res.idempotentHit },
    });

    return NextResponse.json(res);
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Gagal mencoba ulang tugas.' },
      { status: 400 }
    );
  }
}
