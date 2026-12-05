import crypto from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { assertInvestigationAccess, recordAudit, requireAuth } from '@/lib/auth/session';
import { getRepository } from '@/lib/db/sqlite';
import { validateWorkflowBlueprint } from '@/lib/opensignal/workflow-validation';

const PublishVersionSchema = z.object({
  label: z.string().min(1).max(120).optional(),
  nodes: z.array(z.unknown()),
  edges: z.array(z.unknown()),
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

  return NextResponse.json({
    versions: repo.listWorkflowVersions(id),
    activeVersionId: bundle!.investigation.active_version_id ?? null,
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
    const body = await req.json();
    const parsed = PublishVersionSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: 'Payload versi blueprint tidak valid.', details: parsed.error.flatten() },
        { status: 400 }
      );
    }

    const check = validateWorkflowBlueprint({
      nodes: parsed.data.nodes,
      edges: parsed.data.edges,
    });
    if (!check.valid) {
      return NextResponse.json(
        { error: 'Blueprint gagal validasi skema.', details: check.errors },
        { status: 400 }
      );
    }

    const existingVersions = repo.listWorkflowVersions(id);
    const nextNumber = existingVersions.reduce((m, v) => Math.max(m, v.version_number), 0) + 1;
    const newVersion = repo.createWorkflowVersion({
      id: `ver-${crypto.randomUUID().slice(0, 12)}`,
      investigation_id: id,
      version_number: nextNumber,
      label: parsed.data.label?.trim() || `v${nextNumber}`,
      nodes: check.nodes!,
      edges: check.edges!,
      created_by: auth.session.actorId,
      is_published: true,
      created_at: new Date().toISOString(),
    });

    repo.updateInvestigation(id, {
      active_version_id: newVersion.id,
      workflow_nodes: check.nodes!,
      workflow_edges: check.edges!,
    });

    recordAudit({
      req,
      actorId: auth.session.actorId,
      action: 'PUBLISH_WORKFLOW_VERSION',
      resourceType: 'workflow_version',
      resourceId: newVersion.id,
      status: 'ALLOW',
      details: { investigationId: id, versionNumber: nextNumber },
    });

    return NextResponse.json(
      {
        version: newVersion,
        versions: repo.listWorkflowVersions(id),
      },
      { status: 201 }
    );
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Gagal menerbitkan versi blueprint.' },
      { status: 500 }
    );
  }
}
