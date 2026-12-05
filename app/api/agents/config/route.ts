import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { getAllAgentStatuses } from '@/lib/agents/groq-config';
import { recordAudit, requireAuth } from '@/lib/auth/session';
import { getRepository } from '@/lib/db/sqlite';

const UpdateAgentConfigSchema = z.object({
  agents: z
    .array(
      z.object({
        role: z.enum(['recon', 'analyst', 'auditor']),
        apiKey: z.string().optional(),
        clearRuntimeKey: z.boolean().optional(),
        model: z.string().min(1).optional(),
        maxTokensBudget: z.number().min(256).max(32768).optional(),
      })
    )
    .optional(),
  globalSettings: z
    .object({
      sharedKeyFallbackEnabled: z.boolean().optional(),
      maxOrchestratorRounds: z.number().min(1).max(3).optional(),
    })
    .optional(),
});

export async function GET(req: NextRequest) {
  const auth = requireAuth(req);
  if (!auth.ok) return auth.response;

  const repo = getRepository();
  return NextResponse.json({
    agents: getAllAgentStatuses(),
    globalSettings: repo.getGlobalSettings(),
  });
}

export async function POST(req: NextRequest) {
  const auth = requireAuth(req);
  if (!auth.ok) return auth.response;

  try {
    const body = await req.json();
    const parsed = UpdateAgentConfigSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: 'Konfigurasi agen tidak valid.', details: parsed.error.flatten() },
        { status: 400 }
      );
    }

    const repo = getRepository();

    if (parsed.data.agents) {
      for (const item of parsed.data.agents) {
        const patch: {
          role: 'recon' | 'analyst' | 'auditor';
          runtimeApiKey?: string | null;
          model?: string;
          maxTokensBudget?: number;
          lastTestOk?: boolean | null;
        } = { role: item.role };

        if (item.clearRuntimeKey) {
          patch.runtimeApiKey = null;
          patch.lastTestOk = null;
        } else if (item.apiKey !== undefined && item.apiKey.trim().length > 0) {
          patch.runtimeApiKey = item.apiKey.trim();
          patch.lastTestOk = null;
        }

        if (item.model) patch.model = item.model.trim();
        if (item.maxTokensBudget !== undefined) patch.maxTokensBudget = item.maxTokensBudget;

        repo.saveAgentSettings(patch);
      }
    }

    if (parsed.data.globalSettings) {
      repo.saveGlobalSettings(parsed.data.globalSettings);
    }

    recordAudit({
      req,
      actorId: auth.session.actorId,
      action: 'UPDATE_AGENT_CONFIG',
      resourceType: 'agent_config',
      resourceId: 'groq',
      status: 'ALLOW',
    });

    return NextResponse.json({
      ok: true,
      agents: getAllAgentStatuses(),
      globalSettings: repo.getGlobalSettings(),
    });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Gagal menyimpan konfigurasi.' },
      { status: 500 }
    );
  }
}
