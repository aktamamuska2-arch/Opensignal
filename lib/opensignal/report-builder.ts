import { computeDeterministicAnalytics, type DeterministicAnalyticsSummary } from './analytics';
import type {
  AgentRunRecord,
  ClaimRecord,
  DocumentRecord,
  EntityRecord,
  EpistemicLabel,
  EvidenceRecord,
  InvestigationRecord,
  RelationshipRecord,
} from './types';

export interface StructuredIntelligenceReport {
  generatedAt: string;
  isDemoData: boolean;
  objective: string;
  scopeAndPeriod: {
    scope: string[];
    createdAt: string;
    updatedAt: string;
    totalDocuments: number;
    uniqueDocuments: number;
    uniqueSources: number;
  };
  executiveSummary: string;
  keyFindings: Array<{
    id: string;
    statement: string;
    epistemicLabel: EpistemicLabel;
    verificationStatus: string;
    confidence: number;
    evidenceIds: string[];
  }>;
  statisticalObservations: string[];
  mediaToneAnalysis: DeterministicAnalyticsSummary['mediaTone'];
  expressedOpinionsSummary: DeterministicAnalyticsSummary['expressedOpinions'];
  publicSentimentDisclaimer: DeterministicAnalyticsSummary['publicSentimentAssessment'];
  entityDisambiguationSummary: DeterministicAnalyticsSummary['entityDisambiguation'];
  entityNetworkSummary: Array<{
    source: string;
    relationship: string;
    target: string;
    status: string;
    confidence: number;
    evidenceIds: string[];
  }>;
  timeline: Array<{
    timestamp: string;
    description: string;
    sourceName: string;
    evidenceId?: string;
  }>;
  supportingEvidence: EvidenceRecord[];
  contradictoryOrDisputed: Array<{
    claimId: string;
    assertion: string;
    verificationStatus: string;
    auditorNotes: string;
    evidenceIds: string[];
  }>;
  sourceReliabilityAssessment: Array<{
    sourceName: string;
    documentCount: number;
    duplicateCount: number;
    sharePercent: number;
    assessment: string;
  }>;
  uncertaintiesAndLimitations: string[];
  followUpSuggestions: string[];
}

export function buildStructuredReport(params: {
  investigation: InvestigationRecord;
  documents: DocumentRecord[];
  evidence: EvidenceRecord[];
  entities: EntityRecord[];
  relationships: RelationshipRecord[];
  claims: ClaimRecord[];
  agentRuns: AgentRunRecord[];
}): StructuredIntelligenceReport {
  const {
    investigation,
    documents,
    evidence,
    entities,
    relationships,
    claims,
    agentRuns,
  } = params;

  const analytics = computeDeterministicAnalytics({
    documents,
    evidence,
    entities,
    relationships,
    claims,
  });

  const entityMap = new Map(entities.map((e) => [e.id, e]));

  // Enforce epistemic safety: unverified / unsupported / rejected claims can NEVER be labeled FACT
  const safeFindings = claims.map((c) => {
    let safeLabel: EpistemicLabel = c.epistemic_status;
    if (
      c.verification_status === 'UNVERIFIED' ||
      c.verification_status === 'UNSUPPORTED' ||
      c.verification_status === 'REJECTED'
    ) {
      if (safeLabel === 'FACT') {
        safeLabel = c.verification_status === 'UNVERIFIED' ? 'UNVERIFIED' : 'HYPOTHESIS';
      }
    }
    if (c.evidence_ids.length === 0 && safeLabel === 'FACT') {
      safeLabel = 'UNVERIFIED';
    }
    return {
      id: c.id,
      statement: c.assertion,
      epistemicLabel: safeLabel,
      verificationStatus: c.verification_status,
      confidence: c.confidence,
      evidenceIds: c.evidence_ids,
    };
  });

  const verifiedFactsCount = safeFindings.filter((f) => f.epistemicLabel === 'FACT').length;
  const disputedCount = claims.filter(
    (c) =>
      c.verification_status === 'CONFLICTING_EVIDENCE' ||
      c.verification_status === 'UNSUPPORTED' ||
      c.verification_status === 'REJECTED'
  ).length;

  const executiveSummary =
    documents.length === 0
      ? `Investigasi "${investigation.title}" belum memiliki dokumen sumber yang diakuisisi. Jalankan konektor akuisisi atau orkestrasi agen untuk mengumpulkan bukti primer.`
      : `Investigasi "${investigation.title}" mengumpulkan ${analytics.counts.collectedDocuments} dokumen (${analytics.counts.uniqueDocuments} unik) dari ${analytics.counts.uniqueSources} sumber berbeda, menghasilkan ${analytics.entityDisambiguation.canonicalEntitiesCount} entitas kanonis (dari ${analytics.counts.totalEntities} penyebutan), ${analytics.counts.totalRelationships} relasi graf, dan ${verifiedFactsCount} temuan berstatus FACT (${disputedCount} temuan memiliki catatan konflik/ketidakcukupan bukti dari Auditor).`;

  const statisticalObservations = [
    `Dokumen terkumpul: ${analytics.counts.collectedDocuments} dokumen (${analytics.counts.uniqueDocuments} unik, ${analytics.counts.duplicateDocuments} duplikat terdeteksi).`,
    `Cakupan sumber: ${analytics.counts.uniqueSources} sumber independen menghasilkan ${analytics.counts.totalObservations} unit observasi bukti.`,
    `Nada media dokumen sampel: dominan ${analytics.mediaTone.dominantTone} (${analytics.mediaTone.positive} positif, ${analytics.mediaTone.negative} negatif, ${analytics.mediaTone.neutral} netral, ${analytics.mediaTone.mixed} campuran).`,
    `Pernyataan bermuatan opini yang terekspresikan: ${analytics.expressedOpinions.opinionStatementCount} pernyataan di ${analytics.expressedOpinions.documentsWithOpinions} dokumen (${analytics.expressedOpinions.sourceReportedClaimsCount} klaim dilaporkan sumber).`,
    `Disambiguasi entitas kanonis: ${analytics.entityDisambiguation.canonicalEntitiesCount} entitas kanonis (${analytics.entityDisambiguation.mergedAliasesCount} alias digabungkan).`,
  ];

  const entityNetworkSummary = relationships.map((r) => ({
    source: entityMap.get(r.source_entity_id)?.display_name ?? r.source_entity_id,
    relationship: r.relationship_type,
    target: entityMap.get(r.target_entity_id)?.display_name ?? r.target_entity_id,
    status: r.status,
    confidence: r.confidence,
    evidenceIds: r.evidence_ids,
  }));

  const timeline = documents
    .map((d) => ({
      timestamp: d.published_at || d.collected_at,
      description: `${d.title} (${d.source_name})`,
      sourceName: d.source_name,
      evidenceId: evidence.find((e) => e.document_id === d.id)?.id,
    }))
    .sort((a, b) => a.timestamp.localeCompare(b.timestamp));

  const contradictoryOrDisputed = claims
    .filter(
      (c) =>
        c.verification_status === 'CONFLICTING_EVIDENCE' ||
        c.verification_status === 'UNSUPPORTED' ||
        c.verification_status === 'REJECTED' ||
        c.verification_status === 'SUPPORTED_BUT_INCOMPLETE'
    )
    .map((c) => ({
      claimId: c.id,
      assertion: c.assertion,
      verificationStatus: c.verification_status,
      auditorNotes:
        c.auditor_notes || 'Memerlukan bukti primer tambahan atau verifikasi silang.',
      evidenceIds: c.evidence_ids,
    }));

  const sourceReliabilityAssessment = analytics.sourceMetrics.map((s) => ({
    sourceName: s.sourceName,
    documentCount: s.documentCount,
    duplicateCount: s.duplicateCount,
    sharePercent: s.sharePercent,
    assessment:
      s.sharePercent > 65
        ? 'Konsentrasi sumber tinggi — berisiko bias pemilihan sumber tunggal.'
        : 'Kontribusi sumber seimbang dalam cakupan investigasi.',
  }));

  const latestAuditorRun = [...agentRuns]
    .reverse()
    .find((r) => r.agent_role === 'auditor' && r.output_json);

  const followUpSuggestions: string[] = [];
  if (
    latestAuditorRun?.output_json &&
    Array.isArray(latestAuditorRun.output_json.recommended_followup)
  ) {
    for (const item of latestAuditorRun.output_json.recommended_followup) {
      if (typeof item === 'string' && item.trim()) followUpSuggestions.push(item.trim());
    }
  }
  if (followUpSuggestions.length === 0) {
    followUpSuggestions.push(
      'Lakukan verifikasi silang terhadap klaim berstatus UNVERIFIED atau SUPPORTED_BUT_INCOMPLETE menggunakan konektor sumber primer tambahan.'
    );
  }

  const uncertaintiesAndLimitations: string[] = [
    analytics.publicSentimentAssessment.methodologicalStatement,
    analytics.publicSentimentAssessment.biasRiskNote,
    'Observasi hanya mencerminkan sumber publik yang dapat diakses melalui API terbuka tanpa autentikasi atau yang diotorisasi secara eksplisit.',
  ];
  if (investigation.is_demo) {
    uncertaintiesAndLimitations.unshift(
      'PERHATIAN: Investigasi ini memuat data contoh (demo) bawaan untuk demonstrasi alur kerja sebelum akuisisi langsung dijalankan.'
    );
  }

  return {
    generatedAt: investigation.updated_at || investigation.created_at,
    isDemoData: investigation.is_demo,
    objective: investigation.objective,
    scopeAndPeriod: {
      scope: investigation.scope,
      createdAt: investigation.created_at,
      updatedAt: investigation.updated_at,
      totalDocuments: analytics.counts.collectedDocuments,
      uniqueDocuments: analytics.counts.uniqueDocuments,
      uniqueSources: analytics.counts.uniqueSources,
    },
    executiveSummary,
    keyFindings: safeFindings,
    statisticalObservations,
    mediaToneAnalysis: analytics.mediaTone,
    expressedOpinionsSummary: analytics.expressedOpinions,
    publicSentimentDisclaimer: analytics.publicSentimentAssessment,
    entityDisambiguationSummary: analytics.entityDisambiguation,
    entityNetworkSummary,
    timeline,
    supportingEvidence: evidence,
    contradictoryOrDisputed,
    sourceReliabilityAssessment,
    uncertaintiesAndLimitations,
    followUpSuggestions,
  };
}

export function reportToMarkdown(report: StructuredIntelligenceReport, title: string): string {
  const lines: string[] = [];
  lines.push(`# Laporan Intelijen OpenSignal: ${title}`);
  lines.push(`- Dibuat pada: ${report.generatedAt}`);
  lines.push(`- Status Data: ${report.isDemoData ? 'DATA CONTOH (DEMO)' : 'HASIL AKUISISI NYATA'}`);
  lines.push('');
  lines.push('## 1. Objektif Investigasi');
  lines.push(report.objective || '-');
  lines.push('');
  lines.push('## 2. Ruang Lingkup & Periode Pengumpulan');
  lines.push(`- Cakupan: ${report.scopeAndPeriod.scope.join(', ') || 'Umum'}`);
  lines.push(`- Periode: ${report.scopeAndPeriod.createdAt} s/d ${report.scopeAndPeriod.updatedAt}`);
  lines.push(
    `- Volume: ${report.scopeAndPeriod.totalDocuments} dokumen (${report.scopeAndPeriod.uniqueDocuments} unik) dari ${report.scopeAndPeriod.uniqueSources} sumber`
  );
  lines.push('');
  lines.push('## 3. Ringkasan Eksekutif');
  lines.push(report.executiveSummary);
  lines.push('');
  lines.push('## 4. Temuan Utama');
  if (report.keyFindings.length === 0) {
    lines.push('_Belum ada klaim yang diekstrak._');
  } else {
    for (const f of report.keyFindings) {
      lines.push(
        `- **[${f.epistemicLabel}]** (${f.verificationStatus}, keyakinan ${Math.round(
          f.confidence * 100
        )}%): ${f.statement} _(Bukti: ${f.evidenceIds.join(', ') || 'tidak ada'})_`
      );
    }
  }
  lines.push('');
  lines.push('## 5. Observasi Statistik Deterministik & Sentimen Media vs Opini');
  for (const obs of report.statisticalObservations) {
    lines.push(`- ${obs}`);
  }
  lines.push(`- Batas Generalisasi Populasi: ${report.publicSentimentDisclaimer.methodologicalStatement}`);
  lines.push('');
  lines.push('## 6. Jaringan Entitas & Disambiguasi Kanonis');
  lines.push(
    `- Entitas Kanonis: ${report.entityDisambiguationSummary.canonicalEntitiesCount} grup (${report.entityDisambiguationSummary.mergedAliasesCount} alias digabungkan)`
  );
  for (const rel of report.entityNetworkSummary) {
    lines.push(
      `- ${rel.source} —[${rel.relationship} | ${rel.status}]→ ${rel.target} (Bukti: ${
        rel.evidenceIds.join(', ') || '-'
      })`
    );
  }
  lines.push('');
  lines.push('## 7. Linimasa Observasi');
  for (const t of report.timeline) {
    lines.push(`- \`${t.timestamp}\` — ${t.description}`);
  }
  lines.push('');
  lines.push('## 8. Bukti Pendukung');
  for (const ev of report.supportingEvidence) {
    lines.push(`- **${ev.id}** (${ev.provenance.source_name}): "${ev.excerpt.slice(0, 200)}"`);
  }
  lines.push('');
  lines.push('## 9. Bukti Kontradiktif / Catatan Audit');
  if (report.contradictoryOrDisputed.length === 0) {
    lines.push('- Tidak ada kontradiksi kritis yang tercatat.');
  } else {
    for (const c of report.contradictoryOrDisputed) {
      lines.push(`- **${c.verificationStatus}**: ${c.assertion} — _${c.auditorNotes}_`);
    }
  }
  lines.push('');
  lines.push('## 10. Penilaian Keandalan Sumber & Disambiguasi Entitas');
  for (const s of report.sourceReliabilityAssessment) {
    lines.push(
      `- **${s.sourceName}**: ${s.documentCount} dokumen (${s.sharePercent}%, ${s.duplicateCount} duplikat) — ${s.assessment}`
    );
  }
  for (const g of report.entityDisambiguationSummary.canonicalGroups.slice(0, 8)) {
    lines.push(
      `- Kanonis [${g.entityType}] **${g.canonicalValue}** (${g.evidenceCount} bukti; varian: ${g.variants.join(', ')})`
    );
  }
  lines.push('');
  lines.push('## 11. Ketidakpastian & Keterbatasan');
  for (const u of report.uncertaintiesAndLimitations) {
    lines.push(`- ${u}`);
  }
  lines.push('');
  lines.push('## 12. Saran Riset Lanjutan');
  for (const s of report.followUpSuggestions) {
    lines.push(`- ${s}`);
  }

  return lines.join('\n');
}

function escapeXml(val: string): string {
  return val
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

export function graphToGraphML(
  entities: EntityRecord[],
  relationships: RelationshipRecord[]
): string {
  const lines: string[] = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<graphml xmlns="http://graphml.graphdrawing.org/xmlns">',
    '  <key id="d_type" for="node" attr.name="entity_type" attr.type="string"/>',
    '  <key id="d_label" for="node" attr.name="display_name" attr.type="string"/>',
    '  <key id="e_rel" for="edge" attr.name="relationship_type" attr.type="string"/>',
    '  <key id="e_status" for="edge" attr.name="status" attr.type="string"/>',
    '  <key id="e_ev" for="edge" attr.name="evidence_ids" attr.type="string"/>',
    '  <graph id="opensignal_graph" edgedefault="directed">',
  ];

  for (const ent of entities) {
    lines.push(`    <node id="${escapeXml(ent.id)}">`);
    lines.push(`      <data key="d_type">${escapeXml(ent.entity_type)}</data>`);
    lines.push(`      <data key="d_label">${escapeXml(ent.display_name)}</data>`);
    lines.push('    </node>');
  }

  for (const rel of relationships) {
    lines.push(
      `    <edge id="${escapeXml(rel.id)}" source="${escapeXml(
        rel.source_entity_id
      )}" target="${escapeXml(rel.target_entity_id)}">`
    );
    lines.push(`      <data key="e_rel">${escapeXml(rel.relationship_type)}</data>`);
    lines.push(`      <data key="e_status">${escapeXml(rel.status)}</data>`);
    lines.push(`      <data key="e_ev">${escapeXml(rel.evidence_ids.join(','))}</data>`);
    lines.push('    </edge>');
  }

  lines.push('  </graph>');
  lines.push('</graphml>');
  return lines.join('\n');
}

export function graphToCsv(
  entities: EntityRecord[],
  relationships: RelationshipRecord[]
): string {
  const entityMap = new Map(entities.map((e) => [e.id, e]));
  const rows = [
    'relationship_id,source_entity,source_type,relationship_type,target_entity,target_type,status,confidence,evidence_ids,source_name,observation_timestamp',
  ];
  for (const r of relationships) {
    const src = entityMap.get(r.source_entity_id);
    const tgt = entityMap.get(r.target_entity_id);
    const csvCell = (v: string | number) => `"${String(v).replace(/"/g, '""')}"`;
    rows.push(
      [
        csvCell(r.id),
        csvCell(src?.display_name ?? r.source_entity_id),
        csvCell(src?.entity_type ?? 'UNKNOWN'),
        csvCell(r.relationship_type),
        csvCell(tgt?.display_name ?? r.target_entity_id),
        csvCell(tgt?.entity_type ?? 'UNKNOWN'),
        csvCell(r.status),
        csvCell(r.confidence),
        csvCell(r.evidence_ids.join(';')),
        csvCell(r.source_name),
        csvCell(r.observation_timestamp),
      ].join(',')
    );
  }
  return rows.join('\n');
}
