import { z } from 'zod';

export const ReconPlanSchema = z.object({
  objective: z.string().default(''),
  scope: z.array(z.string()).default([]),
  search_queries: z.array(z.string()).default([]),
  selected_connectors: z
    .array(
      z.object({
        connector_id: z.string(),
        params: z.record(z.string(), z.unknown()).default({}),
        rationale: z.string().default(''),
      })
    )
    .default([]),
  planned_operations: z.array(z.string()).default([]),
  expected_evidence: z.array(z.string()).default([]),
  budget_estimate: z
    .object({
      max_connector_calls: z.number().default(5),
      estimated_tokens: z.number().default(1500),
    })
    .default({ max_connector_calls: 5, estimated_tokens: 1500 }),
  stop_conditions: z.array(z.string()).default([]),
});

export type ReconPlanOutput = z.infer<typeof ReconPlanSchema>;

export const AnalystOutputSchema = z.object({
  entities: z
    .array(
      z.object({
        entity_type: z.enum([
          'DOMAIN',
          'IP_ADDRESS',
          'ASN',
          'CERTIFICATE',
          'ORGANIZATION',
          'COMPANY',
          'PUBLIC_INSTITUTION',
          'LOCATION',
          'PUBLIC_EVENT',
          'NEWS_ARTICLE',
          'PUBLIC_REPORT',
          'SOFTWARE_PACKAGE',
          'VULNERABILITY',
          'PUBLIC_FIGURE',
        ]),
        canonical_value: z.string(),
        display_name: z.string(),
        evidence_ids: z.array(z.string()).default([]),
      })
    )
    .default([]),
  relationships: z
    .array(
      z.object({
        source_canonical: z.string(),
        target_canonical: z.string(),
        relationship_type: z.string(),
        epistemic_status: z
          .enum(['FACT', 'SOURCE_REPORTED_CLAIM', 'ANALYTICAL_INTERPRETATION', 'HYPOTHESIS', 'UNVERIFIED'])
          .default('SOURCE_REPORTED_CLAIM'),
        status: z
          .enum(['DIRECTLY_OBSERVED', 'SOURCE_REPORTED', 'INFERRED', 'DISPUTED'])
          .default('SOURCE_REPORTED'),
        confidence: z.number().min(0).max(1).default(0.75),
        evidence_ids: z.array(z.string()).default([]),
      })
    )
    .default([]),
  claims: z
    .array(
      z.object({
        assertion: z.string(),
        epistemic_status: z
          .enum(['FACT', 'SOURCE_REPORTED_CLAIM', 'ANALYTICAL_INTERPRETATION', 'HYPOTHESIS', 'UNVERIFIED'])
          .default('SOURCE_REPORTED_CLAIM'),
        confidence: z.number().min(0).max(1).default(0.75),
        evidence_ids: z.array(z.string()).default([]),
      })
    )
    .default([]),
  topics: z.array(z.string()).default([]),
  sentiment_analysis: z
    .object({
      article_tone: z.string().default('neutral'),
      author_stance: z.string().default('informational'),
      commenter_opinions_present: z.boolean().default(false),
      caveat: z.string().default('Mencerminkan sampel dokumen terkumpul, bukan sentimen populasi luas.'),
    })
    .default({
      article_tone: 'neutral',
      author_stance: 'informational',
      commenter_opinions_present: false,
      caveat: 'Mencerminkan sampel dokumen terkumpul, bukan sentimen populasi luas.',
    }),
  timeline_events: z
    .array(
      z.object({
        timestamp: z.string(),
        event: z.string(),
        evidence_ids: z.array(z.string()).default([]),
      })
    )
    .default([]),
  observed_patterns: z.array(z.string()).default([]),
  unresolved_questions: z.array(z.string()).default([]),
  evidence_references: z.array(z.string()).default([]),
});

export type AnalystOutput = z.infer<typeof AnalystOutputSchema>;

export const AuditorOutputSchema = z.object({
  audited_claims: z
    .array(
      z.object({
        assertion: z.string(),
        verification_status: z.enum([
          'VERIFIED_WITH_EVIDENCE',
          'SUPPORTED_BUT_INCOMPLETE',
          'CONFLICTING_EVIDENCE',
          'UNVERIFIED',
          'UNSUPPORTED',
          'REJECTED',
        ]),
        notes: z.string().default(''),
        evidence_ids: z.array(z.string()).default([]),
      })
    )
    .default([]),
  contradictions: z.array(z.string()).default([]),
  source_assessments: z
    .array(
      z.object({
        source_name: z.string(),
        source_tier: z.enum(['PRIMARY', 'SECONDARY', 'UNKNOWN']).default('SECONDARY'),
        reliability_note: z.string().default(''),
      })
    )
    .default([]),
  duplicate_clusters: z.array(z.string()).default([]),
  unsupported_findings: z.array(z.string()).default([]),
  missing_evidence: z.array(z.string()).default([]),
  recommended_followup: z.array(z.string()).default([]),
  prompt_injection_alerts: z.array(z.string()).default([]),
  overall_assessment: z.string().default('Audit selesai.'),
});

export type AuditorOutput = z.infer<typeof AuditorOutputSchema>;

export const DynamicWorkflowPlanSchema = z.object({
  suggested_title: z.string().default(''),
  understood_intent: z.string().default(''),
  strategy_summary: z.string().default(''),
  extracted_targets: z
    .array(
      z.object({
        kind: z.enum(['domain', 'ip', 'asn', 'package', 'url', 'topic', 'location']),
        value: z.string(),
        ecosystem: z.string().optional(),
      })
    )
    .default([]),
  constraints_applied: z.array(z.string()).default([]),
  selected_connectors: z
    .array(
      z.object({
        connector_id: z.string(),
        label: z.string().default(''),
        params: z.record(z.string(), z.unknown()).default({}),
        rationale: z.string().default(''),
      })
    )
    .default([]),
  include_entity_extraction: z.boolean().default(true),
  include_report: z.boolean().default(true),
  stop_conditions: z.array(z.string()).default([]),
});

export type DynamicWorkflowPlanOutput = z.infer<typeof DynamicWorkflowPlanSchema>;

export const AdaptiveStrategyDecisionSchema = z.object({
  exploration_phase: z
    .enum(['BROAD_OVERVIEW', 'TARGETED_DEEP_DIVE', 'QUESTION_SYNTHESIS'])
    .default('TARGETED_DEEP_DIVE'),
  strategy_mode: z
    .enum([
      'EXPAND_LEADS',
      'RESOLVE_CONTRADICTION',
      'FILL_DATA_GAP',
      'PIVOT_SOURCE',
      'CONCLUDE',
    ])
    .default('CONCLUDE'),
  should_continue: z.boolean().default(false),
  crucial_new_information: z.boolean().default(false),
  crucial_info_summary: z.string().default(''),
  adaptation_reason: z.string().default(''),
  proposed_branches: z
    .array(
      z.object({
        connector_id: z.string(),
        label: z.string(),
        rationale: z.string(),
        action_type: z
          .enum(['ADD_CONNECTOR_TASK', 'FOLLOWUP_QUERY'])
          .default('FOLLOWUP_QUERY'),
        params: z.record(z.string(), z.unknown()).default({}),
        is_new_target: z.boolean().default(true),
      })
    )
    .default([]),
});

export type AdaptiveStrategyDecisionOutput = z.infer<typeof AdaptiveStrategyDecisionSchema>;

export const EvaluativeReportSchema = z.object({
  analytical_paragraphs: z
    .array(
      z.object({
        heading: z.string(),
        paragraph: z.string(),
      })
    )
    .min(2)
    .max(6),
});

export type EvaluativeReportOutput = z.infer<typeof EvaluativeReportSchema>;

