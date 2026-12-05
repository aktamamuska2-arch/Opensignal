import { NextRequest } from 'next/server';
import { z } from 'zod';
import { runSevenPhaseOrchestration, runWorkflowDAG, type StreamEvent } from '@/lib/agents/orchestrator';
import { assertInvestigationAccess, recordAudit, requireAuth } from '@/lib/auth/session';
import { getRepository } from '@/lib/db/sqlite';

const RunRequestSchema = z.object({
  mode: z.enum(['workflow', 'orchestrator']).default('workflow'),
  targetNodeId: z.string().optional(),
  targetQuery: z.string().optional(),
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

  let parsedBody: z.infer<typeof RunRequestSchema> = { mode: 'workflow' };
  try {
    const raw = await req.json();
    const res = RunRequestSchema.safeParse(raw);
    if (res.success) parsedBody = res.data;
  } catch {
    // Allow empty body defaulting to workflow mode
  }

  recordAudit({
    req,
    actorId: auth.session.actorId,
    action: 'RUN_INVESTIGATION_STREAM',
    resourceType: 'investigation',
    resourceId: id,
    status: 'ALLOW',
    details: { mode: parsedBody.mode, targetNodeId: parsedBody.targetNodeId ?? null },
  });

  const encoder = new TextEncoder();

  const stream = new ReadableStream({
    async start(controller) {
      const send = (ev: StreamEvent) => {
        try {
          controller.enqueue(
            encoder.encode(`event: ${ev.type}\ndata: ${JSON.stringify(ev.payload)}\n\n`)
          );
        } catch {
          // Ignore enqueue after closed
        }
      };

      try {
        if (parsedBody.mode === 'orchestrator') {
          await runSevenPhaseOrchestration({
            investigationId: id,
            targetQuery: parsedBody.targetQuery || '',
            emit: send,
          });
        } else {
          await runWorkflowDAG({
            investigationId: id,
            targetNodeId: parsedBody.targetNodeId,
            emit: send,
          });
        }
      } finally {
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
