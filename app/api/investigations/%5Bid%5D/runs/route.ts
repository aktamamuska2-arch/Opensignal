import crypto from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { assertInvestigationAccess, recordAudit, requireAuth } from '@/lib/auth/session';
import { getRepository } from '@/lib/db/sqlite';
import { AutonomyModeSchema, RunGuardrailsSchema } from '@/lib/opensignal/workflow-validation';
import { startLangGraphRun } from '@/lib/orchestration/langgraph-runtime';

const StartRunSchema = z.object({
  versionId: z.string().optional(),
  targetNodeId: z.string().optional(),
  autonomyMode: AutonomyModeSchema.default('SEMI_AUTONOMOUS'),
  guardrails: RunGuardrailsSchema.partial().optional(),
  waitForCompletion: z.boolean().default(false),
});

export async function GET(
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

  const runs = repo.listInvestigationRuns(id);
  const activeRunId = req.nextUrl.searchParams.get('runId') || runs[0]?.id || null;
  const tasks = activeRunId ? repo.listRuntimeTasks(activeRunId) : [];
  const proposals = repo.listBranchProposals(id, activeRunId ?? undefined);

  return NextResponse.json({
    runs,
    activeRunId,
    tasks,
    proposals,
  });
}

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

  try {
    const body = await req.json().catch(() => ({}));
    const parsed = StartRunSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: 'Parameter eksekusi tidak valid.', details: parsed.error.flatten() },
        { status: 400 }
      );
    }

    const runId = `run-${crypto.randomUUID().slice(0, 12)}`;
    recordAudit({
      req,
      actorId: auth.session.actorId,
      action: 'CREATE_INVESTIGATION_RUN',
      resourceType: 'investigation_run',
      resourceId: runId,
      status: 'ALLOW',
      details: {
        investigationId: id,
        autonomyMode: parsed.data.autonomyMode,
        versionId: parsed.data.versionId ?? bundle!.investigation.active_version_id ?? null,
      },
    });

    if (parsed.data.waitForCompletion) {
      const outcome = await startLangGraphRun({
        runId,
        investigationId: id,
        versionId: parsed.data.versionId,
        targetNodeId: parsed.data.targetNodeId,
        autonomyMode: parsed.data.autonomyMode,
        guardrails: parsed.data.guardrails,
        actorId: auth.session.actorId,
      });
      return NextResponse.json(
        {
          run: outcome.run,
          interrupted: outcome.interrupted,
          pendingProposals: outcome.pendingProposals,
          tasks: repo.listRuntimeTasks(runId),
        },
        { status: 201 }
      );
    }

    // Async execution: fire LangGraph runner and return runId + SSE event stream URL immediately
    void startLangGraphRun({
      runId,
      investigationId: id,
      versionId: parsed.data.versionId,
      targetNodeId: parsed.data.targetNodeId,
      autonomyMode: parsed.data.autonomyMode,
      guardrails: parsed.data.guardrails,
      actorId: auth.session.actorId,
    }).catch(() => {});

    // Give synchronous initialization (createInvestigationRun + RUN_STARTED) one microtask tick
    await new Promise((r) => setTimeout(r, 25));
    const createdRun = repo.getInvestigationRun(runId);

    return NextResponse.json(
      {
        runId,
        run: createdRun,
        streamUrl: `/api/investigations/${id}/runs/${runId}/events?stream=1`,
      },
      { status: 201 }
    );
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Gagal memulai eksekusi LangGraph.' },
      { status: 500 }
    );
  }
}
