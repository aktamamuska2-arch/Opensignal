import crypto from 'node:crypto';
import { NextRequest } from 'next/server';
import { z } from 'zod';
import { runSevenPhaseOrchestration, runWorkflowDAG, type StreamEvent } from '@/lib/agents/orchestrator';
import { generateAIDynamicWorkflow } from '@/lib/agents/strategy-planner';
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
          if (bundle!.investigation.workflow_nodes.length === 0) {
            const plan = await generateAIDynamicWorkflow({
              objective: bundle!.investigation.objective,
              constraints: bundle!.investigation.scope,
              title: bundle!.investigation.title,
            });
            const verId = `ver-${crypto.randomUUID().slice(0, 12)}`;
            const existingVers = repo.listWorkflowVersions(id);
            const verNum = existingVers.reduce((m, v) => Math.max(m, v.version_number), 0) + 1;
            const version = repo.createWorkflowVersion({
              id: verId,
              investigation_id: id,
              version_number: verNum,
              label: `v${verNum} (Strategi AI)`,
              nodes: plan.nodes,
              edges: plan.edges,
              created_by: auth.session.actorId,
              is_published: true,
              created_at: new Date().toISOString(),
            });
            repo.updateInvestigation(id, {
              active_version_id: version.id,
              workflow_nodes: plan.nodes,
              workflow_edges: plan.edges,
            });
          }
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
