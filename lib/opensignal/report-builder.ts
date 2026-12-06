import { computeDeterministicAnalytics, type DeterministicAnalyticsSummary } from './analytics';
import { buildManualAccessRequests, type ManualAccessRequest } from './manual-access';
import type {
  AgentRunRecord,
  ClaimRecord,
  ConnectorRunRecord,
  DocumentRecord,
  EntityRecord,
  EpistemicLabel,
  EvidenceRecord,
  InvestigationRecord,
  RelationshipRecord,
} from './types';

export interface AnalyticalParagraph {
  heading: string;
  paragraph: string;
}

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
  analyticalParagraphs: AnalyticalParagraph[];
  manualAccessRequests: ManualAccessRequest[];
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

export interface HighlightSegment {
  text: string;
  highlighted: boolean;
}

export function parseHighlightSegments(input: string): HighlightSegment[] {
  const segments: HighlightSegment[] = [];
  const regex = /(?:==([\s\S]+?)==|<mark>([\s\S]+?)<\/mark>)/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = regex.exec(input)) !== null) {
    if (match.index > lastIndex) {
      segments.push({ text: input.slice(lastIndex, match.index), highlighted: false });
    }
    const content = (match[1] ?? match[2] ?? '').trim();
    if (content) {
      segments.push({ text: content, highlighted: true });
    }
    lastIndex = regex.lastIndex;
  }

  if (lastIndex < input.length) {
    segments.push({ text: input.slice(lastIndex), highlighted: false });
  }

  return segments.length > 0 ? segments : [{ text: input, highlighted: false }];
}

function buildDeterministicEvaluativeParagraphs(params: {
  investigation: InvestigationRecord;
  analytics: DeterministicAnalyticsSummary;
  safeFindings: StructuredIntelligenceReport['keyFindings'];
  disputedCount: number;
  verifiedFactsCount: number;
  sourceReliabilityAssessment: StructuredIntelligenceReport['sourceReliabilityAssessment'];
  auditorOverallAssessment?: string | null;
  manualAccessRequests: ManualAccessRequest[];
}): AnalyticalParagraph[] {
  const {
    investigation,
    analytics,
    safeFindings,
    disputedCount,
    verifiedFactsCount,
    sourceReliabilityAssessment,
    auditorOverallAssessment,
    manualAccessRequests,
  } = params;

  if (analytics.counts.collectedDocuments === 0 && safeFindings.length === 0) {
    return [
      {
        heading: 'Kesiapan Akuisisi & Cakupan Awal',
        paragraph: `Investigasi terhadap objektif "${investigation.objective}" ==belum memiliki basis bukti primer yang memadai untuk menghasilkan evaluasi substantif== karena belum ada dokumen yang berhasil diakuisisi secara otomatis. Pada fase ini, gambaran lintas variabel belum terbentuk sehingga setiap dugaan awal masih bersifat spekulatif sampai jalur akuisisi menyeluruh maupun penelaahan manual dijalankan.`,
      },
      {
        heading: 'Evaluasi Kesenjangan Informasi',
        paragraph:
          manualAccessRequests.length > 0
            ? `Keterbatasan akses otomatis pada ${manualAccessRequests.length} sumber kunci ==mengharuskan verifikasi manual langsung oleh analis agar konteks persoalan tidak timpang== sebelum kesimpulan investigasi ditetapkan.`
            : `==Diperlukan eksekusi alur kerja eksplorasi awal lintas variabel== agar agen dapat memetakan konteks umum sebelum mengerucut ke pertanyaan spesifik pengguna.`,
      },
    ];
  }

  const dominantSource = sourceReliabilityAssessment[0];
  const toneLabels: Record<string, string> = {
    positive: 'cenderung positif/konstruktif',
    negative: 'bermuatan kritis atau negatif',
    neutral: 'informatif dan netral',
    mixed: 'terbelah secara campuran',
  };
  const toneDesc = toneLabels[analytics.mediaTone.dominantTone] ?? 'beragam';
  const topEntities = analytics.entityDisambiguation.canonicalGroups
    .slice(0, 3)
    .map((g) => g.canonicalValue);

  const p1Highlight =
    dominantSource && dominantSource.sharePercent > 65
      ? `==lanskap informasi saat ini masih sangat bertumpu pada satu kanal dominan (${dominantSource.sourceName}, ${dominantSource.sharePercent}%) sehingga berisiko memunculkan sudut pandang tunggal==`
      : `==keterkaitan lintas ${analytics.counts.uniqueSources} sumber independen memperlihatkan pola interaksi antar variabel dengan nada pemberitaan ${toneDesc}==`;

  const paragraph1 = `Dalam pemetaan menyeluruh terhadap objektif "${investigation.objective}", korpus investigasi menghimpun ${analytics.counts.uniqueDocuments} dokumen unik yang terhubung melalui ${analytics.entityDisambiguation.canonicalEntitiesCount} entitas kanonis${
    topEntities.length > 0 ? ` dengan poros utama pada ${topEntities.join(', ')}` : ''
  }. Secara makro, ${p1Highlight}. Meskipun terdapat ${analytics.expressedOpinions.opinionStatementCount} ekspresi opini di dalam wacana yang terekam, pola tersebut mencerminkan dinamika liputan sampel semata dan tidak dapat disamakan dengan sentimen populasi secara luas.`;

  const topVerified = safeFindings.find((f) => f.epistemicLabel === 'FACT');
  const topClaim = safeFindings[0];
  const p2Core = topVerified
    ? `==temuan paling kokoh menunjukkan bahwa ${topVerified.statement.replace(/\.$/, '')} dengan dukungan bukti terverifikasi langsung==`
    : topClaim
      ? `==klaim utama mengenai "${topClaim.statement.replace(/\.$/, '')}" baru berstatus ${topClaim.epistemicLabel} dan belum mencapai ambang kepastian faktual penuh==`
      : `==relasi bukti yang terkumpul belum membentuk rantai verifikasi faktual yang tuntas==`;

  const paragraph2 = `Evaluasi kedalaman bukti antara klaim dan rujukan primer mengungkapkan komposisi ${verifiedFactsCount} temuan faktual terkonfirmasi serta ${disputedCount} klaim yang masih menyisakan catatan ketidaklengkapan atau kontradiksi audit. Melalui penyaringan tersebut, ${p2Core}. Selain itu, deteksi terhadap ${analytics.counts.duplicateDocuments} duplikasi konten mempertegas pentingnya membedakan pengulangan sindikasi dari konfirmasi independen agar bobot keyakinan analitis tetap proporsional.`;

  const hasAccessGaps = manualAccessRequests.length > 0;
  const p3Highlight =
    disputedCount > 0 || hasAccessGaps
      ? `==kesimpulan terhadap pertanyaan inti pengguna harus ditempatkan secara hati-hati karena masih terdapat celah verifikasi dan ${hasAccessGaps ? `${manualAccessRequests.length} sumber yang tidak terjangkau secara otomatis` : `${disputedCount} klaim yang memerlukan triangulasi lanjut`}==`
      : `==seluruh jalur pembuktian utama saling menguatkan dan memadai untuk menjawab pertanyaan inti pengguna secara terukur==`;

  const auditorTail = auditorOverallAssessment
    ? ` Penilaian menyeluruh Auditor menegaskan bahwa ${auditorOverallAssessment.charAt(0).toLowerCase() + auditorOverallAssessment.slice(1).replace(/\.$/, '')}.`
    : '';

  const paragraph3 = `Menjawab langsung fokus pertanyaan dalam investigasi ini, ${p3Highlight}.${auditorTail} Dengan demikian, analisis akhir menempatkan bobot tertinggi pada jejak bukti yang terverifikasi lintas variabel sambil menjaga jarak kritis terhadap narasi yang belum memiliki konfirmasi primer.`;

  return [
    { heading: 'Gambaran Luas & Dinamika Antar Variabel', paragraph: paragraph1 },
    { heading: 'Evaluasi Kekuatan Bukti & Ketegangan Temuan', paragraph: paragraph2 },
    { heading: 'Kesimpulan Evaluatif terhadap Objektif', paragraph: paragraph3 },
  ];
}

export function buildStructuredReport(params: {
  investigation: InvestigationRecord;
  documents: DocumentRecord[];
  evidence: EvidenceRecord[];
  entities: EntityRecord[];
  relationships: RelationshipRecord[];
  claims: ClaimRecord[];
  agentRuns: AgentRunRecord[];
  connectorRuns?: ConnectorRunRecord[];
}): StructuredIntelligenceReport {
  const {
    investigation,
    documents,
    evidence,
    entities,
    relationships,
    claims,
    agentRuns,
    connectorRuns = [],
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

  const sortedAgentRuns = [...agentRuns].sort((a, b) =>
    b.start_time.localeCompare(a.start_time)
  );
  const latestAuditorRun = sortedAgentRuns.find(
    (r) => r.agent_role === 'auditor' && r.output_json && !r.output_json.evaluative_report
  );
  const latestReportRun = sortedAgentRuns.find(
    (r) =>
      r.output_json &&
      typeof r.output_json.evaluative_report === 'object' &&
      r.output_json.evaluative_report !== null
  );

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

  const manualAccessRequests = buildManualAccessRequests({
    investigation,
    connectorRuns,
    documents,
    agentRuns: sortedAgentRuns,
  });

  const aiParagraphsRaw = (
    latestReportRun?.output_json?.evaluative_report as
      | { analytical_paragraphs?: Array<{ heading?: unknown; paragraph?: unknown }> }
      | undefined
  )?.analytical_paragraphs;

  const aiParagraphs: AnalyticalParagraph[] = Array.isArray(aiParagraphsRaw)
    ? aiParagraphsRaw
        .filter(
          (p): p is { heading: string; paragraph: string } =>
            typeof p?.heading === 'string' &&
            typeof p?.paragraph === 'string' &&
            p.paragraph.trim().length > 30
        )
        .map((p) => ({ heading: p.heading.trim(), paragraph: p.paragraph.trim() }))
    : [];

  const auditorOverallAssessment =
    typeof latestAuditorRun?.output_json?.overall_assessment === 'string'
      ? latestAuditorRun.output_json.overall_assessment
      : null;

  const analyticalParagraphs =
    aiParagraphs.length >= 2
      ? aiParagraphs
      : buildDeterministicEvaluativeParagraphs({
          investigation,
          analytics,
          safeFindings,
          disputedCount,
          verifiedFactsCount,
          sourceReliabilityAssessment,
          auditorOverallAssessment,
          manualAccessRequests,
        });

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
    analyticalParagraphs,
    manualAccessRequests,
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

function toMarkdownHighlight(text: string): string {
  return text.replace(/==([\s\S]+?)==/g, '<mark>$1</mark>');
}

export function reportToMarkdown(report: StructuredIntelligenceReport, title: string): string {
  const lines: string[] = [];
  lines.push(`# Laporan Intelijen OpenSignal: ${title}`);
  lines.push(
    `_Dibuat pada ${report.generatedAt} · ${
      report.isDemoData ? 'Data Contoh (Demo)' : 'Hasil Akuisisi Aktif'
    }_`
  );
  lines.push('');
  lines.push(`**Objektif:** ${report.objective || '-'}`);
  lines.push('');

  for (const section of report.analyticalParagraphs) {
    lines.push(`## ${section.heading}`);
    lines.push(toMarkdownHighlight(section.paragraph));
    lines.push('');
  }

  if (report.manualAccessRequests.length > 0) {
    lines.push('## Permohonan Akses & Telaah Manual Pengguna');
    lines.push(
      'Beberapa sumber berikut tidak dapat diakses secara otomatis oleh sistem sehingga memerlukan penelaahan manual dari Anda:'
    );
    lines.push('');
    for (const req of report.manualAccessRequests) {
      lines.push(`### ${req.sourceName}`);
      lines.push(
        `Situs target: ${req.targetUrl}. Alasan kendala: ${req.reason} Dampak terhadap investigasi: ${req.impactNote}`
      );
      lines.push('**Tips Penelaahan Manual:**');
      for (const tip of req.tips) {
        lines.push(`- ${tip}`);
      }
      lines.push('');
    }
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
