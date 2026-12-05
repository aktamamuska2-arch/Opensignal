import crypto from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { recordAudit, requireAuth } from '@/lib/auth/session';
import { getRepository } from '@/lib/db/sqlite';
import { validateWorkflowBlueprint } from '@/lib/opensignal/workflow-validation';
import type { InvestigationRecord, WorkflowEdge, WorkflowNode } from '@/lib/opensignal/types';

const CreateInvestigationSchema = z.object({
  title: z.string().min(2).max(160),
  objective: z.string().min(3).max(2000),
  scope: z.array(z.string()).default(['DNS', 'Berita', 'Arsip']),
  template: z.enum(['domain_infra', 'news_narrative', 'software_cve', 'blank']).default('domain_infra'),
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
          position: { x: 40, y: 120 },
          data: {
            nodeType: 'intel_recon',
            label: 'Agen 01: Recon Agent',
            category: 'intelligence',
            agentRole: 'recon',
            status: 'IDLE',
            config: { maxBranches: 4, prioritizeFreeNoAuth: true },
          },
        },
        {
          id: 'n-gdelt',
          type: 'osintNode',
          position: { x: 350, y: 120 },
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
          position: { x: 660, y: 120 },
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
          position: { x: 970, y: 120 },
          data: {
            nodeType: 'intel_analyst',
            label: 'Agen 02: Analyst Agent',
            category: 'intelligence',
            agentRole: 'analyst',
            status: 'IDLE',
            config: { strictEvidenceCitations: true },
          },
        },
        {
          id: 'n-auditor',
          type: 'osintNode',
          position: { x: 1280, y: 120 },
          data: {
            nodeType: 'intel_auditor',
            label: 'Agen 03: Auditor Agent',
            category: 'intelligence',
            agentRole: 'auditor',
            status: 'IDLE',
            config: { challengeClaims: true },
          },
        },
      ],
      edges: [
        { id: 'e1', source: 'n-recon', target: 'n-gdelt', label: 'Kueri Berita' },
        { id: 'e2', source: 'n-gdelt', target: 'n-norm', label: 'Dokumen' },
        { id: 'e3', source: 'n-norm', target: 'n-analyst', label: 'Bukti' },
        { id: 'e4', source: 'n-analyst', target: 'n-auditor', label: 'Temuan' },
      ],
    };
  }

  if (template === 'software_cve') {
    return {
      nodes: [
        {
          id: 'n-pkg',
          type: 'osintNode',
          position: { x: 40, y: 60 },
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
          position: { x: 40, y: 210 },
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
          position: { x: 370, y: 130 },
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
          position: { x: 680, y: 130 },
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

  // Default: domain_infra
  return {
    nodes: [
      {
        id: 'n-dns',
        type: 'osintNode',
        position: { x: 40, y: 50 },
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
        position: { x: 40, y: 210 },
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
        position: { x: 360, y: 130 },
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
        position: { x: 670, y: 50 },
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
        position: { x: 670, y: 210 },
        data: {
          nodeType: 'intel_analyst',
          label: 'Agen 02: Analyst Agent',
          category: 'intelligence',
          agentRole: 'analyst',
          status: 'IDLE',
          config: { strictEvidenceCitations: true },
        },
      },
      {
        id: 'n-auditor',
        type: 'osintNode',
        position: { x: 980, y: 210 },
        data: {
          nodeType: 'intel_auditor',
          label: 'Agen 03: Auditor Agent',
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
  const list = repo.listInvestigations(auth.session.role === 'admin' ? undefined : auth.session.actorId);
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
    let tpl = buildTemplateGraph(parsed.data.template, parsed.data.initialTarget);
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

    const invId = `inv-${crypto.randomUUID().slice(0, 12)}`;
    const versionId = `ver-${crypto.randomUUID().slice(0, 12)}`;

    const inv: InvestigationRecord = {
      id: invId,
      title: parsed.data.title.trim(),
      objective: parsed.data.objective.trim(),
      scope: parsed.data.scope,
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
    if (repo.listWorkflowVersions(invId).length === 0) {
      repo.createWorkflowVersion({
        id: versionId,
        investigation_id: invId,
        version_number: 1,
        label: 'v1 (Awal)',
        nodes: tpl.nodes,
        edges: tpl.edges,
        created_by: auth.session.actorId,
        is_published: true,
        created_at: now,
      });
    }

    recordAudit({
      req,
      actorId: auth.session.actorId,
      action: 'CREATE_INVESTIGATION',
      resourceType: 'investigation',
      resourceId: invId,
      status: 'ALLOW',
      details: { title: inv.title },
    });

    return NextResponse.json({ investigation: created }, { status: 201 });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Gagal membuat investigasi.' },
      { status: 500 }
    );
  }
}
