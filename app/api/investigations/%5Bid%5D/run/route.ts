import crypto from 'node:crypto';
import { NextRequest } from 'next/server';
import { z } from 'zod';
import { assertInvestigationAccess, recordAudit, requireAuth } from '@/lib/auth/session';
import { getRepository } from '@/lib/db/sqlite';
import { AutonomyModeSchema, RunGuardrailsSchema } from '@/lib/opensignal/workflow-validation';
import { subscribeRunEvents } from '@/lib/orchestration/event-bus';
import { startLangGraphRun } from '@/lib/orchestration/langgraph-runtime';

const RunRequestSchema = z.object({
  mode: z.enum(['workflow', 'orchestrator']).default('workflow'),
  versionId: z.string().optional(),
  targetNodeId: z.string().optional(),
  targetQuery: z.string().optional(),
  autonomyMode: AutonomyModeSchema.default('SEMI_AUTONOMOUS'),
  guardrails: RunGuardrailsSchema.partial().optional(),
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

  let parsedBody: z.infer<typeof RunRequestSchema> = {
    mode: 'workflow',
    autonomyMode: 'SEMI_AUTONOMOUS',
  };
  try {
    const raw = await req.json();
    const res = RunRequestSchema.safeParse(raw);
    if (res.success) parsedBody = res.data;
  } catch {
    // Default empty body
  }

  const runId = `run-${crypto.randomUUID().slice(0, 12)}`;
  recordAudit({
    req,
    actorId: auth.session.actorId,
    action: 'START_LANGGRAPH_RUN',
    resourceType: 'investigation_run',
    resourceId: runId,
    status: 'ALLOW',
    details: { investigationId: id, autonomyMode: parsedBody.autonomyMode },
  });

  const encoder = new TextEncoder();

  const stream = new ReadableStream({
    async start(controller) {
      const writeEvent = (eventName: string, payload: unknown, eventId?: number) => {
        try {
          const idPrefix = eventId !== undefined ? `id: ${eventId}\n` : '';
          controller.enqueue(
            encoder.encode(`${idPrefix}event: ${eventName}\ndata: ${JSON.stringify(payload)}\n\n`)
          );
        } catch {
          // Ignore enqueue after closed
        }
      };

      const unsubscribe = subscribeRunEvents(runId, (ev) => {
        writeEvent('execution_event', ev, ev.seq);
        if (ev.event_type === 'LOG_ENTRY') {
          writeEvent('log', {
            id: ev.id,
            investigation_id: ev.investigation_id,
            timestamp: ev.created_at,
            level: (ev.payload?.level as string) || 'INFO',
            source: (ev.payload?.source as string) || 'LangGraph',
            message: (ev.payload?.message as string) || '',
            details: ev.payload?.details,
          });
        }
      });

      writeEvent('investigation_status', { status: 'RUNNING', runId });

      try {
        const res = await startLangGraphRun({
          runId,
          investigationId: id,
          versionId: parsedBody.versionId,
          targetNodeId: parsedBody.targetNodeId,
          autonomyMode: parsedBody.autonomyMode,
          guardrails: parsedBody.guardrails,
          actorId: auth.session.actorId,
        });
        writeEvent('bundle_updated', {
          investigationId: id,
          runId: res.run.id,
          interrupted: res.interrupted,
          pendingProposals: res.pendingProposals,
        });
        writeEvent('done', {
          runId: res.run.id,
          status: res.run.status,
          interrupted: res.interrupted,
        });
      } catch (err) {
        writeEvent('error', {
          message: err instanceof Error ? err.message : 'Gagal menjalankan LangGraph.',
        });
      } finally {
        unsubscribe();
        try {
          controller.close();
        } catch {
          // Ignore double-close
        }
      }
    },
  });

  return new Response(stream, {
    headers: {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
    },
  });
}
