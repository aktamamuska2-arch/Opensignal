import crypto from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';
import { recordAudit, requireAuth } from '@/lib/auth/session';
import { getRepository } from '@/lib/db/sqlite';
import { WorkflowTemplatePayloadSchema, validateWorkflowBlueprint } from '@/lib/opensignal/workflow-validation';

export async function GET(req: NextRequest) {
  const auth = requireAuth(req);
  if (!auth.ok) return auth.response;

  const repo = getRepository();
  return NextResponse.json({ templates: repo.listWorkflowTemplates() });
}

export async function POST(req: NextRequest) {
  const auth = requireAuth(req);
  if (!auth.ok) return auth.response;

  try {
    const body = await req.json();
    const parsed = WorkflowTemplatePayloadSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: 'Payload template tidak valid.', details: parsed.error.flatten() },
        { status: 400 }
      );
    }

    const check = validateWorkflowBlueprint({
      nodes: parsed.data.nodes,
      edges: parsed.data.edges,
    });
    if (!check.valid) {
      return NextResponse.json(
        { error: 'Graf template melanggar skema alur kerja.', details: check.errors },
        { status: 400 }
      );
    }

    const repo = getRepository();
    const tpl = repo.createWorkflowTemplate({
      id: `tpl-${crypto.randomUUID().slice(0, 12)}`,
      name: parsed.data.name.trim(),
      description: parsed.data.description.trim(),
      category: parsed.data.category.trim(),
      nodes: check.nodes!,
      edges: check.edges!,
      created_by: auth.session.actorId,
      is_builtin: false,
      created_at: new Date().toISOString(),
    });

    recordAudit({
      req,
      actorId: auth.session.actorId,
      action: 'CREATE_WORKFLOW_TEMPLATE',
      resourceType: 'workflow_template',
      resourceId: tpl.id,
      status: 'ALLOW',
    });

    return NextResponse.json({ template: tpl }, { status: 201 });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Gagal membuat template.' },
      { status: 500 }
    );
  }
}

export async function DELETE(req: NextRequest) {
  const auth = requireAuth(req);
  if (!auth.ok) return auth.response;

  const id = req.nextUrl.searchParams.get('id');
  if (!id) {
    return NextResponse.json({ error: 'Parameter id template diperlukan.' }, { status: 400 });
  }

  const repo = getRepository();
  const tpl = repo.getWorkflowTemplate(id);
  if (!tpl) {
    return NextResponse.json({ error: 'Template tidak ditemukan.' }, { status: 404 });
  }
  if (tpl.is_builtin) {
    return NextResponse.json({ error: 'Template bawaan tidak dapat dihapus.' }, { status: 403 });
  }

  const deleted = repo.deleteWorkflowTemplate(id);
  return NextResponse.json({ deleted });
}
