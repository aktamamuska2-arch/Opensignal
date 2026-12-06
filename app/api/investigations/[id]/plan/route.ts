import crypto from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { generateAIDynamicWorkflow } from '@/lib/agents/strategy-planner';
import { assertInvestigationAccess, recordAudit, requireAuth } from '@/lib/auth/session';
import { getRepository } from '@/lib/db/sqlite';
import { AutonomyModeSchema, RunGuardrailsSchema } from '@/lib/opensignal/workflow-validation';
import { startLangGraphRun } from '@/lib/orchestration/langgraph-runtime';

const ReplanSchema = z.object({
  objective: z.string().min(3).max(2000).optional(),
  constraints: z.array(z.string()).optional(),
  freeConstraintText: z.string().max(1000).optional(),
  autonomyMode: AutonomyModeSchema.default('SEMI_AUTONOMOUS'),
  guardrails: RunGuardrailsSchema.partial().optional(),
  autoStart: z.boolean().default(false),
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

  try {
    const raw = await req.json().catch(() => ({}));
    const parsed = ReplanSchema.safeParse(raw);
    if (!parsed.success) {
      return NextResponse.json(
        { error: 'Parameter penyusunan strategi AI tidak valid.', details: parsed.error.flatten() },
        { status: 400 }
      );
    }

    const inv = bundle!.investigation;
    const objective = parsed.data.objective?.trim() || inv.objective;
    const constraints = parsed.data.constraints ?? inv.scope ?? [];

    const strategyPlan = await generateAIDynamicWorkflow({
      objective,
      constraints,
      freeConstraintText: parsed.data.freeConstraintText,
      title: inv.title,
      autonomyMode: parsed.data.autonomyMode,
    });

    const existingVersions = repo.listWorkflowVersions(id);
    const nextVersionNumber =
      existingVersions.reduce((m, v) => Math.max(m, v.version_number), 0) + 1;
    const versionId = `ver-${crypto.randomUUID().slice(0, 12)}`;
    const now = new Date().toISOString();

    const version = repo.createWorkflowVersion({
      id: versionId,
      investigation_id: id,
      version_number: nextVersionNumber,
      label:
        strategyPlan.plannedBy === 'ai_groq'
          ? `v${nextVersionNumber} (Strategi AI)`
          : `v${nextVersionNumber} (Strategi Otomatis)`,
      nodes: strategyPlan.nodes,
      edges: strategyPlan.edges,
      created_by: auth.session.actorId,
      is_published: true,
      created_at: now,
    });

    const updatedScope =
      strategyPlan.constraintsApplied.length > 0 ? strategyPlan.constraintsApplied : constraints;

    const updatedInv = repo.updateInvestigation(id, {
      objective,
      scope: updatedScope,
      active_version_id: version.id,
      workflow_nodes: strategyPlan.nodes,
      workflow_edges: strategyPlan.edges,
    });

    repo.insertAgentRun({
      id: `ar-replan-${crypto.randomUUID().slice(0, 10)}`,
      investigation_id: id,
      agent_role: 'recon',
      model: strategyPlan.model,
      start_time: now,
      end_time: new Date().toISOString(),
      execution_status: 'COMPLETED',
      token_usage: {
        prompt_tokens: 0,
        completion_tokens: 0,
        total_tokens: strategyPlan.tokensUsed,
      },
      input_reference: `replan; objective=${objective.slice(0, 140)}`,
      output_reference: `version=v${nextVersionNumber}; connectors=${strategyPlan.selectedConnectors
        .map((c) => c.connector_id)
        .join(',')}`,
      output_json: {
        planned_by: strategyPlan.plannedBy,
        understood_intent: strategyPlan.understoodIntent,
        strategy_summary: strategyPlan.strategySummary,
        constraints_applied: strategyPlan.constraintsApplied,
        stop_conditions: strategyPlan.stopConditions,
        selected_connectors: strategyPlan.selectedConnectors,
      },
      error_message: strategyPlan.warning ?? null,
    });

    repo.insertLog({
      id: `log-replan-${crypto.randomUUID().slice(0, 10)}`,
      investigation_id: id,
      timestamp: now,
      level: strategyPlan.plannedBy === 'ai_groq' ? 'SUCCESS' : 'INFO',
      source: 'Perencana Strategi AI',
      message: `Menyusun ulang workflow ${version.label}: ${strategyPlan.strategySummary}`,
    });

    let startedRunId: string | null = null;
    let startedRun = null;
    if (parsed.data.autoStart && strategyPlan.nodes.length > 0) {
      startedRunId = `run-${crypto.randomUUID().slice(0, 12)}`;
      void startLangGraphRun({
        runId: startedRunId,
        investigationId: id,
        versionId: version.id,
        autonomyMode: parsed.data.autonomyMode,
        guardrails: parsed.data.guardrails,
        actorId: auth.session.actorId,
      }).catch(() => {});

      await new Promise((r) => setTimeout(r, 25));
      startedRun = repo.getInvestigationRun(startedRunId);
    }

    recordAudit({
      req,
      actorId: auth.session.actorId,
      action: 'AI_REPLAN_WORKFLOW',
      resourceType: 'investigation',
      resourceId: id,
      status: 'ALLOW',
      details: {
        versionId: version.id,
        plannedBy: strategyPlan.plannedBy,
        runId: startedRunId,
      },
    });

    return NextResponse.json({
      investigation: updatedInv,
      version,
      runId: startedRunId,
      run: startedRun,
      strategyPlan,
    });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Gagal menyusun ulang workflow AI.' },
      { status: 500 }
    );
  }
}
