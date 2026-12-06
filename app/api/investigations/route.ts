import crypto from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { generateAIDynamicWorkflow, type StrategyPlanResult } from '@/lib/agents/strategy-planner';
import { recordAudit, requireAuth } from '@/lib/auth/session';
import { getRepository } from '@/lib/db/sqlite';
import {
  AutonomyModeSchema,
  RunGuardrailsSchema,
  validateWorkflowBlueprint,
} from '@/lib/opensignal/workflow-validation';
import { startLangGraphRun } from '@/lib/orchestration/langgraph-runtime';
import type { InvestigationRecord, WorkflowEdge, WorkflowNode } from '@/lib/opensignal/types';

const CreateInvestigationSchema = z.object({
  mode: z.enum(['ai_dynamic', 'manual']).default('ai_dynamic'),
  title: z.string().max(160).optional(),
  objective: z.string().min(3).max(2000),
  constraints: z.array(z.string()).default([]),
  freeConstraintText: z.string().max(1000).optional(),
  scope: z.array(z.string()).optional(),
  autonomyMode: AutonomyModeSchema.default('SEMI_AUTONOMOUS'),
  guardrails: RunGuardrailsSchema.partial().optional(),
  autoStart: z.boolean().default(true),
  template: z
    .enum(['domain_infra', 'news_narrative', 'software_cve', 'blank'])
    .default('domain_infra'),
  templateId: z.string().optional(),
  initialTarget: z.string().optional(),
});

function buildTemplateGraph(
  template: string,
  target = 'example.org'
): { nodes: WorkflowNode[]; edges: WorkflowEdge[] } {
  if (template === 'blank') return { nodes: [], edges: [] };

  if (template === 'news_narrative') {
    return {
      nodes: [
        {
          id: 'n-recon',
          type: 'osintNode',
          position: { x: 40, y: 40 },
          data: {
            nodeType: 'intel_recon',
            label: 'Agen Recon',
            category: 'intelligence',
            agentRole: 'recon',
            status: 'IDLE',
            config: { maxBranches: 4, prioritizeFreeNoAuth: true },
          },
        },
        {
          id: 'n-gnews',
          type: 'osintNode',
          position: { x: 344, y: 40 },
          data: {
            nodeType: 'acq_gnews',
            label: 'Google News (GNews)',
            category: 'acquisition',
            connectorId: 'gnews_search',
            status: 'IDLE',
            config: { query: target || 'cyber infrastructure', language: 'id', country: 'ID', period: '7d', maxResults: 8 },
          },
        },
        {
          id: 'n-gdelt',
          type: 'osintNode',
          position: { x: 344, y: 196 },
          data: {
            nodeType: 'acq_gdelt',
            label: 'Pencarian GDELT',
            category: 'acquisition',
            connectorId: 'gdelt_doc',
            status: 'IDLE',
            config: { query: target || 'cyber infrastructure', maxRecords: 8, timespan: '7d' },
          },
        },
        {
          id: 'n-norm',
          type: 'osintNode',
          position: { x: 648, y: 112 },
          data: {
            nodeType: 'proc_normalizer',
            label: 'Normalisasi Konten',
            category: 'processing',
            status: 'IDLE',
            config: { isolatePromptInjection: true },
          },
        },
        {
          id: 'n-analyst',
          type: 'osintNode',
          position: { x: 344, y: 340 },
          data: {
            nodeType: 'intel_analyst',
            label: 'Agen Analyst',
            category: 'intelligence',
            agentRole: 'analyst',
            status: 'IDLE',
            config: { strictEvidenceCitations: true },
          },
        },
        {
          id: 'n-auditor',
          type: 'osintNode',
          position: { x: 648, y: 340 },
          data: {
            nodeType: 'intel_auditor',
            label: 'Agen Auditor',
            category: 'intelligence',
            agentRole: 'auditor',
            status: 'IDLE',
            config: { challengeClaims: true },
          },
        },
      ],
      edges: [
        { id: 'e1', source: 'n-recon', target: 'n-gnews', label: 'Kueri Berita' },
        { id: 'e2', source: 'n-recon', target: 'n-gdelt', label: 'Kueri Global' },
        { id: 'e3', source: 'n-gnews', target: 'n-norm', label: 'Dokumen' },
        { id: 'e4', source: 'n-gdelt', target: 'n-norm', label: 'Dokumen' },
        { id: 'e5', source: 'n-norm', target: 'n-analyst', label: 'Bukti' },
        { id: 'e6', source: 'n-analyst', target: 'n-auditor', label: 'Temuan' },
      ],
    };
  }

  if (template === 'software_cve') {
    return {
      nodes: [
        {
          id: 'n-pkg',
          type: 'osintNode',
          position: { x: 40, y: 40 },
          data: {
            nodeType: 'acq_package',
            label: 'Registri Paket (PyPI/npm)',
            category: 'acquisition',
            connectorId: 'npm_registry',
            status: 'IDLE',
            config: { ecosystem: 'npm', packageName: target || 'lodash' },
          },
        },
        {
          id: 'n-osv',
          type: 'osintNode',
          position: { x: 40, y: 196 },
          data: {
            nodeType: 'acq_vuln',
            label: 'Pencarian Kerentanan OSV',
            category: 'acquisition',
            connectorId: 'osv_api',
            status: 'IDLE',
            config: { ecosystem: 'npm', packageName: target || 'lodash' },
          },
        },
        {
          id: 'n-norm',
          type: 'osintNode',
          position: { x: 344, y: 112 },
          data: {
            nodeType: 'proc_normalizer',
            label: 'Normalisasi Konten',
            category: 'processing',
            status: 'IDLE',
            config: { isolatePromptInjection: true },
          },
        },
        {
          id: 'n-ner',
          type: 'osintNode',
          position: { x: 648, y: 112 },
          data: {
            nodeType: 'proc_entity_extract',
            label: 'Ekstraksi Entitas (NER)',
            category: 'processing',
            status: 'IDLE',
            config: { extractDomains: true, extractIps: true, extractCves: true },
          },
        },
      ],
      edges: [
        { id: 'e1', source: 'n-pkg', target: 'n-norm', label: 'Metadata' },
        { id: 'e2', source: 'n-osv', target: 'n-norm', label: 'CVE' },
        { id: 'e3', source: 'n-norm', target: 'n-ner', label: 'Bukti' },
      ],
    };
  }

  // Default: domain_infra (compact 2-row layout)
  return {
    nodes: [
      {
        id: 'n-dns',
        type: 'osintNode',
        position: { x: 40, y: 40 },
        data: {
          nodeType: 'acq_dns',
          label: 'Lookup DNS (DoH)',
          category: 'acquisition',
          connectorId: 'google_doh',
          status: 'IDLE',
          config: { target: target || 'example.org', recordTypes: 'A,MX,TXT,NS', provider: 'google' },
        },
      },
      {
        id: 'n-wb',
        type: 'osintNode',
        position: { x: 40, y: 196 },
        data: {
          nodeType: 'acq_archive',
          label: 'Arsip Historis Wayback',
          category: 'acquisition',
          connectorId: 'wayback_available',
          status: 'IDLE',
          config: { url: target || 'example.org', limit: 10 },
        },
      },
      {
        id: 'n-norm',
        type: 'osintNode',
        position: { x: 344, y: 112 },
        data: {
          nodeType: 'proc_normalizer',
          label: 'Normalisasi Konten',
          category: 'processing',
          status: 'IDLE',
          config: { isolatePromptInjection: true },
        },
      },
      {
        id: 'n-ner',
        type: 'osintNode',
        position: { x: 648, y: 40 },
        data: {
          nodeType: 'proc_entity_extract',
          label: 'Ekstraksi Entitas (NER)',
          category: 'processing',
          status: 'IDLE',
          config: { extractDomains: true, extractIps: true, extractCves: true },
        },
      },
      {
        id: 'n-analyst',
        type: 'osintNode',
        position: { x: 344, y: 340 },
        data: {
          nodeType: 'intel_analyst',
          label: 'Agen Analyst',
          category: 'intelligence',
          agentRole: 'analyst',
          status: 'IDLE',
          config: { strictEvidenceCitations: true },
        },
      },
      {
        id: 'n-auditor',
        type: 'osintNode',
        position: { x: 648, y: 340 },
        data: {
          nodeType: 'intel_auditor',
          label: 'Agen Auditor',
          category: 'intelligence',
          agentRole: 'auditor',
          status: 'IDLE',
          config: { challengeClaims: true },
        },
      },
    ],
    edges: [
      { id: 'e1', source: 'n-dns', target: 'n-norm', label: 'Rekaman DNS' },
      { id: 'e2', source: 'n-wb', target: 'n-norm', label: 'Arsip Web' },
      { id: 'e3', source: 'n-norm', target: 'n-ner', label: 'Bukti' },
      { id: 'e4', source: 'n-norm', target: 'n-analyst', label: 'Bukti' },
      { id: 'e5', source: 'n-analyst', target: 'n-auditor', label: 'Temuan' },
    ],
  };
}

export async function GET(req: NextRequest) {
  const auth = requireAuth(req);
  if (!auth.ok) return auth.response;

  const repo = getRepository();
  const list = repo.listInvestigations(
    auth.session.role === 'admin' ? undefined : auth.session.actorId
  );
  return NextResponse.json({ investigations: list });
}

export async function POST(req: NextRequest) {
  const auth = requireAuth(req);
  if (!auth.ok) return auth.response;

  try {
    const body = await req.json();
    const parsed = CreateInvestigationSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: 'Input investigasi tidak valid.', details: parsed.error.flatten() },
        { status: 400 }
      );
    }

    const repo = getRepository();
    const now = new Date().toISOString();
    const combinedConstraints = Array.from(
      new Set([
        ...(parsed.data.constraints ?? []),
        ...(parsed.data.scope ?? []),
      ].filter(Boolean))
    );

    let tpl: { nodes: WorkflowNode[]; edges: WorkflowEdge[] };
    let strategyPlan: StrategyPlanResult | null = null;
    let effectiveTitle = parsed.data.title?.trim() || '';
    let effectiveScope = combinedConstraints;

    if (parsed.data.mode === 'ai_dynamic') {
      strategyPlan = await generateAIDynamicWorkflow({
        objective: parsed.data.objective.trim(),
        constraints: combinedConstraints,
        freeConstraintText: parsed.data.freeConstraintText,
        title: effectiveTitle || undefined,
        autonomyMode: parsed.data.autonomyMode,
      });
      tpl = { nodes: strategyPlan.nodes, edges: strategyPlan.edges };
      if (!effectiveTitle) {
        effectiveTitle = strategyPlan.suggestedTitle;
      }
      effectiveScope =
        strategyPlan.constraintsApplied.length > 0
          ? strategyPlan.constraintsApplied
          : combinedConstraints.length > 0
            ? combinedConstraints
            : strategyPlan.selectedConnectors.map((c) => c.connector_id);
    } else {
      tpl = buildTemplateGraph(parsed.data.template, parsed.data.initialTarget);
      if (parsed.data.templateId) {
        const savedTpl = repo.getWorkflowTemplate(parsed.data.templateId);
        if (savedTpl) {
          tpl = { nodes: savedTpl.nodes, edges: savedTpl.edges };
        }
      }
      if (tpl.nodes.length > 0) {
        const check = validateWorkflowBlueprint(tpl);
        if (!check.valid) {
          return NextResponse.json(
            { error: 'Template alur kerja tidak valid.', details: check.errors },
            { status: 400 }
          );
        }
      }
      if (!effectiveTitle) {
        effectiveTitle = `Investigasi: ${parsed.data.objective.trim().slice(0, 64)}`;
      }
      if (effectiveScope.length === 0) {
        effectiveScope = ['DNS', 'Berita', 'Arsip'];
      }
    }

    const invId = `inv-${crypto.randomUUID().slice(0, 12)}`;
    const versionId = `ver-${crypto.randomUUID().slice(0, 12)}`;

    const inv: InvestigationRecord = {
      id: invId,
      title: effectiveTitle,
      objective: parsed.data.objective.trim(),
      scope: effectiveScope,
      status: 'IDLE',
      is_demo: false,
      owner_id: auth.session.actorId,
      active_version_id: versionId,
      created_at: now,
      updated_at: now,
      workflow_nodes: tpl.nodes,
      workflow_edges: tpl.edges,
    };

    const created = repo.createInvestigation(inv);
    const versions = repo.listWorkflowVersions(invId);
    const activeVersion = versions[versions.length - 1] ?? null;

    if (strategyPlan) {
      repo.insertAgentRun({
        id: `ar-plan-${crypto.randomUUID().slice(0, 10)}`,
        investigation_id: invId,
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
        input_reference: `objective=${parsed.data.objective.trim().slice(0, 140)}`,
        output_reference: `plannedBy=${strategyPlan.plannedBy}; connectors=${strategyPlan.selectedConnectors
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
        id: `log-plan-${crypto.randomUUID().slice(0, 10)}`,
        investigation_id: invId,
        timestamp: now,
        level: strategyPlan.plannedBy === 'ai_groq' ? 'SUCCESS' : 'INFO',
        source:
          strategyPlan.plannedBy === 'ai_groq'
            ? `Perencana Strategi AI (${strategyPlan.model})`
            : 'Perencana Strategi Otomatis',
        message: `${strategyPlan.understoodIntent} — Memilih ${strategyPlan.selectedConnectors.length} sumber: ${strategyPlan.selectedConnectors
          .map((c) => c.connector_id)
          .join(', ')}.`,
        details: strategyPlan.strategySummary,
      });
    }

    let startedRunId: string | null = null;
    let startedRun = null;

    if (parsed.data.mode === 'ai_dynamic' && parsed.data.autoStart && tpl.nodes.length > 0) {
      startedRunId = `run-${crypto.randomUUID().slice(0, 12)}`;
      void startLangGraphRun({
        runId: startedRunId,
        investigationId: invId,
        versionId: activeVersion?.id ?? versionId,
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
      action: 'CREATE_INVESTIGATION',
      resourceType: 'investigation',
      resourceId: invId,
      status: 'ALLOW',
      details: {
        title: inv.title,
        mode: parsed.data.mode,
        plannedBy: strategyPlan?.plannedBy ?? 'manual',
        runId: startedRunId,
      },
    });

    return NextResponse.json(
      {
        investigation: repo.getInvestigationBundle(invId)?.investigation ?? created,
        version: activeVersion,
        runId: startedRunId,
        run: startedRun,
        strategyPlan,
      },
      { status: 201 }
    );
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Gagal membuat investigasi.' },
      { status: 500 }
    );
  }
}
