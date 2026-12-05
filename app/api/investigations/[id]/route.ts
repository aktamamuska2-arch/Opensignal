import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { assertInvestigationAccess, recordAudit, requireAuth } from '@/lib/auth/session';
import { getRepository } from '@/lib/db/sqlite';
import { computeDeterministicAnalytics } from '@/lib/opensignal/analytics';
import { validateWorkflowBlueprint } from '@/lib/opensignal/workflow-validation';

const PatchInvestigationSchema = z.object({
  title: z.string().min(1).max(160).optional(),
  objective: z.string().min(1).max(2000).optional(),
  scope: z.array(z.string()).optional(),
  workflow_nodes: z.array(z.unknown()).optional(),
  workflow_edges: z.array(z.unknown()).optional(),
  active_version_id: z.string().optional(),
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
  if (!access.ok) {
    recordAudit({
      req,
      actorId: auth.session.actorId,
      action: 'READ_INVESTIGATION',
      resourceType: 'investigation',
      resourceId: id,
      status: 'DENY',
    });
    return access.response;
  }

  const analytics = computeDeterministicAnalytics({
    documents: bundle!.documents,
    evidence: bundle!.evidence,
    entities: bundle!.entities,
    relationships: bundle!.relationships,
    claims: bundle!.claims,
  });

  return NextResponse.json({ ...bundle, analytics });
}

export async function PATCH(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const auth = requireAuth(req);
  if (!auth.ok) return auth.response;

  const { id } = await context.params;
  try {
    const repo = getRepository();
    const existing = repo.getInvestigationBundle(id);
    const access = assertInvestigationAccess(auth.session, existing?.investigation);
    if (!access.ok) return access.response;

    const body = await req.json();
    const parsed = PatchInvestigationSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: 'Payload pembaruan tidak valid.', details: parsed.error.flatten() },
        { status: 400 }
      );
    }

    if (parsed.data.workflow_nodes !== undefined || parsed.data.workflow_edges !== undefined) {
      const check = validateWorkflowBlueprint({
        nodes: parsed.data.workflow_nodes ?? existing!.investigation.workflow_nodes,
        edges: parsed.data.workflow_edges ?? existing!.investigation.workflow_edges,
      });
      if (!check.valid) {
        return NextResponse.json(
          { error: 'Blueprint alur kerja tidak memenuhi skema.', details: check.errors },
          { status: 400 }
        );
      }
      const updated = repo.updateInvestigation(id, {
        ...(parsed.data.title !== undefined ? { title: parsed.data.title } : {}),
        ...(parsed.data.objective !== undefined ? { objective: parsed.data.objective } : {}),
        ...(parsed.data.scope !== undefined ? { scope: parsed.data.scope } : {}),
        ...(parsed.data.active_version_id !== undefined ? { active_version_id: parsed.data.active_version_id } : {}),
        workflow_nodes: check.nodes!,
        workflow_edges: check.edges!,
      });
      return NextResponse.json({ investigation: updated });
    }

    const updated = repo.updateInvestigation(id, {
      title: parsed.data.title,
      objective: parsed.data.objective,
      scope: parsed.data.scope,
      active_version_id: parsed.data.active_version_id,
    });
    return NextResponse.json({ investigation: updated });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Gagal memperbarui investigasi.' },
      { status: 500 }
    );
  }
}

export async function DELETE(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const auth = requireAuth(req);
  if (!auth.ok) return auth.response;

  const { id } = await context.params;
  const repo = getRepository();
  const existing = repo.getInvestigationBundle(id);
  const access = assertInvestigationAccess(auth.session, existing?.investigation);
  if (!access.ok) return access.response;

  const ok = repo.deleteInvestigation(id);
  if (!ok) {
    return NextResponse.json({ error: 'Investigasi tidak ditemukan.' }, { status: 404 });
  }
  recordAudit({
    req,
    actorId: auth.session.actorId,
    action: 'DELETE_INVESTIGATION',
    resourceType: 'investigation',
    resourceId: id,
    status: 'ALLOW',
  });
  return NextResponse.json({ deleted: true });
}
