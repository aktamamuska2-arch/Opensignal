import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { recordAudit, requireAuth } from '@/lib/auth/session';
import { executeConnector, testConnectorHealth } from '@/lib/connectors/engine';
import { CONNECTOR_REGISTRY } from '@/lib/connectors/registry';

const ConnectorActionSchema = z.object({
  action: z.enum(['test', 'execute']),
  connectorId: z.string().min(1),
  investigationId: z.string().optional(),
  params: z.record(z.string(), z.unknown()).optional(),
});

export async function GET(req: NextRequest) {
  const auth = requireAuth(req);
  if (!auth.ok) return auth.response;
  return NextResponse.json({ connectors: CONNECTOR_REGISTRY });
}

export async function POST(req: NextRequest) {
  const auth = requireAuth(req);
  if (!auth.ok) return auth.response;

  try {
    const body = await req.json();
    const parsed = ConnectorActionSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: 'Permintaan konektor tidak valid.', details: parsed.error.flatten() },
        { status: 400 }
      );
    }

    if (parsed.data.action === 'test') {
      const result = await testConnectorHealth(parsed.data.connectorId);
      recordAudit({
        req,
        actorId: auth.session.actorId,
        action: 'TEST_CONNECTOR',
        resourceType: 'connector',
        resourceId: parsed.data.connectorId,
        status: result.ok ? 'ALLOW' : 'ERROR',
      });
      return NextResponse.json(result);
    }

    const result = await executeConnector({
      connectorId: parsed.data.connectorId,
      investigationId: parsed.data.investigationId || 'ad-hoc',
      params: parsed.data.params || {},
    });
    recordAudit({
      req,
      actorId: auth.session.actorId,
      action: 'EXECUTE_CONNECTOR',
      resourceType: 'connector',
      resourceId: parsed.data.connectorId,
      status: result.error ? 'ERROR' : 'ALLOW',
    });
    return NextResponse.json(result);
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Gagal menjalankan konektor.' },
      { status: 500 }
    );
  }
}
