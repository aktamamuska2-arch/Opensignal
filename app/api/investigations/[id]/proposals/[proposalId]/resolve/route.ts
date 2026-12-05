import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { assertInvestigationAccess, recordAudit, requireAuth } from '@/lib/auth/session';
import { getRepository } from '@/lib/db/sqlite';
import { resolveBranchProposalDecision } from '@/lib/orchestration/langgraph-runtime';

const ResolveProposalSchema = z.object({
  decision: z.enum(['APPROVE_RUN_ONLY', 'PROMOTE_TO_WORKFLOW', 'REJECT']),
  note: z.string().max(400).optional(),
});

export async function POST(
  req: NextRequest,
  context: { params: Promise<{ id: string; proposalId: string }> }
) {
  const auth = requireAuth(req);
  if (!auth.ok) return auth.response;

  const { id, proposalId } = await context.params;
  const repo = getRepository();
  const bundle = repo.getInvestigationBundle(id);
  const access = assertInvestigationAccess(auth.session, bundle?.investigation);
  if (!access.ok) return access.response;

  const existingProp = repo.getBranchProposal(proposalId);
  if (!existingProp || existingProp.investigation_id !== id) {
    return NextResponse.json({ error: 'Proposal cabang tidak ditemukan.' }, { status: 404 });
  }

  try {
    const body = await req.json();
    const parsed = ResolveProposalSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json({ error: 'Keputusan persetujuan tidak valid.' }, { status: 400 });
    }

    const result = await resolveBranchProposalDecision({
      proposalId,
      decision: parsed.data.decision,
      actorId: auth.session.actorId,
      note: parsed.data.note,
    });

    recordAudit({
      req,
      actorId: auth.session.actorId,
      action: 'RESOLVE_BRANCH_PROPOSAL',
      resourceType: 'branch_proposal',
      resourceId: proposalId,
      status: 'ALLOW',
      details: {
        decision: parsed.data.decision,
        promotedVersionId: result.promotedVersion?.id ?? null,
        resumed: result.resumed,
      },
    });

    return NextResponse.json(result);
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Gagal menyelesaikan proposal cabang.' },
      { status: 400 }
    );
  }
}
