import { NextRequest, NextResponse } from 'next/server';
import { assertInvestigationAccess, recordAudit, requireAuth } from '@/lib/auth/session';
import { getRepository } from '@/lib/db/sqlite';
import {
  buildStructuredReport,
  graphToCsv,
  graphToGraphML,
  reportToMarkdown,
} from '@/lib/opensignal/report-builder';

export async function GET(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const auth = requireAuth(req);
  if (!auth.ok) return auth.response;

  const { id } = await context.params;
  const format = req.nextUrl.searchParams.get('format') || 'json';
  const repo = getRepository();
  const bundle = repo.getInvestigationBundle(id);

  const access = assertInvestigationAccess(auth.session, bundle?.investigation);
  if (!access.ok) return access.response;

  recordAudit({
    req,
    actorId: auth.session.actorId,
    action: 'EXPORT_INVESTIGATION',
    resourceType: 'investigation',
    resourceId: id,
    status: 'ALLOW',
    details: { format },
  });

  const report = buildStructuredReport({
    investigation: bundle!.investigation,
    documents: bundle!.documents,
    evidence: bundle!.evidence,
    entities: bundle!.entities,
    relationships: bundle!.relationships,
    claims: bundle!.claims,
    agentRuns: bundle!.agentRuns,
    connectorRuns: bundle!.connectorRuns,
  });

  if (format === 'markdown') {
    const md = reportToMarkdown(report, bundle!.investigation.title);
    return new NextResponse(md, {
      headers: {
        'Content-Type': 'text/markdown; charset=utf-8',
        'Content-Disposition': `attachment; filename="opensignal-${id}.md"`,
      },
    });
  }

  if (format === 'graphml') {
    const xml = graphToGraphML(bundle!.entities, bundle!.relationships);
    return new NextResponse(xml, {
      headers: {
        'Content-Type': 'application/xml; charset=utf-8',
        'Content-Disposition': `attachment; filename="opensignal-graph-${id}.graphml"`,
      },
    });
  }

  if (format === 'csv') {
    const csv = graphToCsv(bundle!.entities, bundle!.relationships);
    return new NextResponse(csv, {
      headers: {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': `attachment; filename="opensignal-graph-${id}.csv"`,
      },
    });
  }

  if (format === 'graph_json') {
    return NextResponse.json({
      investigation_id: id,
      entities: bundle!.entities,
      relationships: bundle!.relationships,
    });
  }

  return NextResponse.json({ report });
}
