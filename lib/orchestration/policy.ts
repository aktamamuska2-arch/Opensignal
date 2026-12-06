import { CONNECTOR_MAP } from '@/lib/connectors/registry';
import type { AutonomyMode, RunGuardrails } from '@/lib/opensignal/types';

export const DEFAULT_GUARDRAILS: RunGuardrails = {
  maxRounds: 5,
  maxConnectorCalls: 24,
  maxTokensBudget: 36000,
  maxParallelTasks: 4,
};

export function normalizeGuardrails(input?: Partial<RunGuardrails> | null): RunGuardrails {
  return {
    maxRounds: clampInt(input?.maxRounds, 1, 6, DEFAULT_GUARDRAILS.maxRounds),
    maxConnectorCalls: clampInt(input?.maxConnectorCalls, 1, 60, DEFAULT_GUARDRAILS.maxConnectorCalls),
    maxTokensBudget: clampInt(input?.maxTokensBudget, 500, 120000, DEFAULT_GUARDRAILS.maxTokensBudget),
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
  hasCrucialNewInformation?: boolean;
}): { allowed: boolean; reason?: string; forcedRoundSix?: boolean } {
  const {
    guardrails,
    currentRound,
    connectorCallsUsed,
    tokensUsed,
    hasCrucialNewInformation,
  } = params;

  if (currentRound > 6) {
    return {
      allowed: false,
      reason: 'Batas maksimal absolut putaran (6) tercapai.',
    };
  }

  const isConditionalRoundSix =
    currentRound === 6 && guardrails.maxRounds === 5 && Boolean(hasCrucialNewInformation);

  if (currentRound > guardrails.maxRounds && !isConditionalRoundSix) {
    return {
      allowed: false,
      reason:
        currentRound === 6 && guardrails.maxRounds === 5
          ? 'Putaran ke-6 tidak diaktifkan karena tidak ada informasi baru yang krusial pada putaran ke-5.'
          : `Batas putaran guardrail tercapai (${guardrails.maxRounds}).`,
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
  return { allowed: true, forcedRoundSix: isConditionalRoundSix };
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

  // SEMI_AUTONOMOUS: Tier-1/2 search connectors (incl. Tavily, Firecrawl Keyless, Groq, Gemini last resort)
  // run automatically unless an arbitrary host fetch (`public_url_fetch`) or unvetted new target is requested
  const connector = CONNECTOR_MAP.get(connectorId);
  if (!connector || !connector.enabled) {
    return 'REQUIRE_APPROVAL';
  }
  if (connectorId === 'public_url_fetch' || isNewDomainOrUrl) {
    return 'REQUIRE_APPROVAL';
  }
  if (
    connector.authClass === 'FREE_NO_AUTH' ||
    connectorId === 'groq_web_search' ||
    connectorId === 'tavily_search' ||
    connectorId === 'firecrawl_keyless' ||
    connectorId === 'gemini_web_search'
  ) {
    return 'AUTO_EXECUTE';
  }
  return 'REQUIRE_APPROVAL';
}
