import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { getRepository } from '@/lib/db/sqlite';
import { computeDeterministicAnalytics } from '@/lib/opensignal/analytics';

const PatchInvestigationSchema = z.object({
  title: z.string().min(1).max(160).optional(),
  objective: z.string().min(1).max(2000).optional(),
  scope: z.array(z.string()).optional(),
  workflow_nodes: z.array(z.any()).optional(),
  workflow_edges: z.array(z.any()).optional(),
});

export async function GET(
  _req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const { id } = await context.params;
  const repo = getRepository();
  const bundle = repo.getInvestigationBundle(id);
  if (!bundle) {
    return NextResponse.json({ error: 'Investigasi tidak ditemukan.' }, { status: 404 });
  }

  const analytics = computeDeterministicAnalytics({
    documents: bundle.documents,
    evidence: bundle.evidence,
    entities: bundle.entities,
    relationships: bundle.relationships,
    claims: bundle.claims,
  });

  return NextResponse.json({ ...bundle, analytics });
}

export async function PATCH(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const { id } = await context.params;
  try {
    const body = await req.json();
    const parsed = PatchInvestigationSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: 'Payload pembaruan tidak valid.', details: parsed.error.flatten() },
        { status: 400 }
      );
    }
    const repo = getRepository();
    const updated = repo.updateInvestigation(id, parsed.data);
    if (!updated) {
      return NextResponse.json({ error: 'Investigasi tidak ditemukan.' }, { status: 404 });
    }
    return NextResponse.json({ investigation: updated });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Gagal memperbarui investigasi.' },
      { status: 500 }
    );
  }
}

export async function DELETE(
  _req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const { id } = await context.params;
  const repo = getRepository();
  const ok = repo.deleteInvestigation(id);
  if (!ok) {
    return NextResponse.json({ error: 'Investigasi tidak ditemukan.' }, { status: 404 });
  }
  return NextResponse.json({ deleted: true });
}
