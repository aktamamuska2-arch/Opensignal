import { CONNECTOR_MAP } from '@/lib/connectors/registry';
import type { AutonomyMode, RunGuardrails } from '@/lib/opensignal/types';

export const DEFAULT_GUARDRAILS: RunGuardrails = {
  maxRounds: 3,
  maxConnectorCalls: 14,
  maxTokensBudget: 24000,
  maxParallelTasks: 4,
};

export function normalizeGuardrails(input?: Partial<RunGuardrails> | null): RunGuardrails {
  return {
    maxRounds: clampInt(input?.maxRounds, 1, 4, DEFAULT_GUARDRAILS.maxRounds),
    maxConnectorCalls: clampInt(input?.maxConnectorCalls, 1, 40, DEFAULT_GUARDRAILS.maxConnectorCalls),
    maxTokensBudget: clampInt(input?.maxTokensBudget, 500, 64000, DEFAULT_GUARDRAILS.maxTokensBudget),
    maxParallelTasks: clampInt(input?.maxParallelTasks, 1, 8, DEFAULT_GUARDRAILS.maxParallelTasks),
  };
}

function clampInt(val: unknown, min: number, max: number, fallback: number): number {
  const num = Number(val);
  if (!Number.isFinite(num)) return fallback;
  return Math.max(min, Math.min(max, Math.round(num)));
}

export function evaluateRunBudget(params: {
  guardrails: RunGuardrails;
  currentRound: number;
  connectorCallsUsed: number;
  tokensUsed: number;
}): { allowed: boolean; reason?: string } {
  const { guardrails, currentRound, connectorCallsUsed, tokensUsed } = params;
  if (currentRound > guardrails.maxRounds) {
    return {
      allowed: false,
      reason: `Batas putaran guardrail tercapai (${guardrails.maxRounds}).`,
    };
  }
  if (connectorCallsUsed >= guardrails.maxConnectorCalls) {
    return {
      allowed: false,
      reason: `Batas panggilan konektor guardrail tercapai (${connectorCallsUsed}/${guardrails.maxConnectorCalls}).`,
    };
  }
  if (tokensUsed >= guardrails.maxTokensBudget) {
    return {
      allowed: false,
      reason: `Batas anggaran token AI guardrail tercapai (${tokensUsed}/${guardrails.maxTokensBudget}).`,
    };
  }
  return { allowed: true };
}

export function classifyProposalAction(params: {
  autonomyMode: AutonomyMode;
  connectorId: string;
  isNewDomainOrUrl?: boolean;
}): 'AUTO_EXECUTE' | 'REQUIRE_APPROVAL' {
  const { autonomyMode, connectorId, isNewDomainOrUrl } = params;
  if (autonomyMode === 'AUTONOMOUS') {
    return 'AUTO_EXECUTE';
  }
  if (autonomyMode === 'SUPERVISED') {
    return 'REQUIRE_APPROVAL';
  }

  // SEMI_AUTONOMOUS: Tier-1 keyless metadata/search and Tier-2 Groq browser_search run automatically
  // unless an arbitrary host fetch (`public_url_fetch`) or unvetted new target (`isNewDomainOrUrl`) is requested
  const connector = CONNECTOR_MAP.get(connectorId);
  if (!connector || !connector.enabled) {
    return 'REQUIRE_APPROVAL';
  }
  if (connectorId === 'public_url_fetch' || isNewDomainOrUrl) {
    return 'REQUIRE_APPROVAL';
  }
  if (connector.authClass === 'FREE_NO_AUTH' || connectorId === 'groq_web_search') {
    return 'AUTO_EXECUTE';
  }
  return 'REQUIRE_APPROVAL';
}
