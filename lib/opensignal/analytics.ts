import type {
  ClaimRecord,
  DocumentRecord,
  EntityRecord,
  EntityType,
  EvidenceRecord,
  RelationshipRecord,
} from './types';

export interface DeterministicAnalyticsSummary {
  counts: {
    collectedDocuments: number;
    uniqueDocuments: number;
    duplicateDocuments: number;
    uniqueSources: number;
    totalObservations: number;
    analyzedOpinionStatements: number;
    totalEntities: number;
    totalRelationships: number;
    totalClaims: number;
  };
  trendSeries: Array<{
    date: string;
    documents: number;
    observations: number;
    baseline: number;
    anomalySpike: boolean;
  }>;
  sentimentBreakdown: {
    positive: number;
    negative: number;
    neutral: number;
    mixed: number;
    coverageNote: string;
  };
  mediaTone: {
    positive: number;
    negative: number;
    neutral: number;
    mixed: number;
    dominantTone: 'positive' | 'negative' | 'neutral' | 'mixed';
  };
  expressedOpinions: {
    opinionStatementCount: number;
    documentsWithOpinions: number;
    sourceReportedClaimsCount: number;
    sampleStatements: string[];
  };
  publicSentimentAssessment: {
    isGeneralizableToPopulation: false;
    sampleSizeDocuments: number;
    sampledSourcesCount: number;
    biasRiskNote: string;
    methodologicalStatement: string;
  };
  entityDisambiguation: {
    rawMentionsCount: number;
    canonicalEntitiesCount: number;
    mergedAliasesCount: number;
    canonicalGroups: Array<{
      entityType: EntityType;
      canonicalValue: string;
      variants: string[];
      evidenceCount: number;
    }>;
  };
  topicKeywords: Array<{
    term: string;
    count: number;
    coOccurring: string[];
  }>;
  entityMetrics: Array<{
    id: string;
    displayName: string;
    canonicalValue: string;
    entityType: string;
    frequency: number;
    sourceDiversity: number;
    firstSeen: string;
    lastSeen: string;
  }>;
  sourceMetrics: Array<{
    sourceName: string;
    documentCount: number;
    uniqueHashes: number;
    duplicateCount: number;
    sharePercent: number;
  }>;
}

const STOPWORDS = new Set([
  'the', 'and', 'for', 'that', 'with', 'this', 'from', 'are', 'was', 'were',
  'have', 'has', 'had', 'not', 'but', 'you', 'all', 'can', 'her', 'his',
  'they', 'their', 'will', 'one', 'about', 'which', 'when', 'there', 'into',
  'dan', 'yang', 'untuk', 'dari', 'dengan', 'pada', 'ini', 'itu', 'adalah',
  'atau', 'dalam', 'tidak', 'akan', 'juga', 'oleh', 'sebagai', 'ke', 'di',
  'http', 'https', 'www', 'com', 'org', 'net', 'json', 'html', 'null', 'true',
]);

const POSITIVE_LEXICON = [
  'verified', 'stable', 'secure', 'resolved', 'valid', 'compliant', 'terverifikasi',
  'aman', 'stabil', 'resmi', 'pulih', 'meningkat', 'transparan', 'protected',
];

const NEGATIVE_LEXICON = [
  'vulnerability', 'breach', 'attack', 'critical', 'expired', 'failed', 'error',
  'kerentanan', 'serangan', 'gagal', 'konflik', 'risiko', 'terganggu', 'disputed',
  'cve', 'malicious', 'suspicious', 'leak',
];

const OPINION_MARKER_REGEX =
  /\b(opini|komentar|menilai|diduga|claims|argues|reportedly|opinion|menurut|dikatakan|spokesperson|berpendapat|menyatakan|mengkritik)\b/i;

export function normalizeEntityCanonical(entityType: EntityType, rawValue: string): string {
  const trimmed = rawValue.trim();
  if (!trimmed) return '';

  if (entityType === 'DOMAIN') {
    let host = trimmed
      .toLowerCase()
      .replace(/^https?:\/\//i, '')
      .split('/')[0]
      .split('?')[0]
      .split('#')[0]
      .replace(/:\d+$/, '')
      .replace(/\.+$/, '');
    if (host.startsWith('www.') && host.split('.').length > 2) {
      host = host.slice(4);
    }
    return host;
  }

  if (entityType === 'IP_ADDRESS') {
    if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(trimmed)) {
      return trimmed
        .split('.')
        .map((oct) => String(Number(oct)))
        .join('.');
    }
    return trimmed.toLowerCase();
  }

  if (entityType === 'ASN') {
    const digits = trimmed.replace(/^as/i, '').trim();
    return /^\d+$/.test(digits) ? `AS${digits}` : trimmed.toUpperCase();
  }

  if (entityType === 'VULNERABILITY') {
    return trimmed.toUpperCase().replace(/\s+/g, '');
  }

  if (
    entityType === 'ORGANIZATION' ||
    entityType === 'COMPANY' ||
    entityType === 'PUBLIC_INSTITUTION'
  ) {
    return trimmed
      .toLowerCase()
      .replace(/[.,]+/g, ' ')
      .replace(/\b(pt|tbk|inc|ltd|llc|corp|corporation|gmbh|foundation)\b/gi, '')
      .replace(/\s+/g, ' ')
      .trim();
  }

  return trimmed.toLowerCase().replace(/\s+/g, ' ');
}

function classifyTextSentiment(text: string): 'positive' | 'negative' | 'neutral' | 'mixed' {
  const lower = text.toLowerCase();
  let pos = 0;
  let neg = 0;
  for (const w of POSITIVE_LEXICON) {
    if (lower.includes(w)) pos++;
  }
  for (const w of NEGATIVE_LEXICON) {
    if (lower.includes(w)) neg++;
  }
  if (pos > 0 && neg > 0) return 'mixed';
  if (pos > neg) return 'positive';
  if (neg > pos) return 'negative';
  return 'neutral';
}

export function computeDeterministicAnalytics(params: {
  documents: DocumentRecord[];
  evidence: EvidenceRecord[];
  entities: EntityRecord[];
  relationships: RelationshipRecord[];
  claims: ClaimRecord[];
}): DeterministicAnalyticsSummary {
  const { documents, evidence, entities, relationships, claims } = params;

  const uniqueHashes = new Set<string>();
  const uniqueSourcesSet = new Set<string>();
  const sourceGroups = new Map<string, { total: number; hashes: Set<string> }>();
  const dateBuckets = new Map<string, { docs: number; obs: number }>();

  let duplicateDocuments = 0;

  for (const doc of documents) {
    const hash = doc.content_hash || doc.id;
    if (uniqueHashes.has(hash)) {
      duplicateDocuments++;
    } else {
      uniqueHashes.add(hash);
    }
    uniqueSourcesSet.add(doc.source_name);

    const sg = sourceGroups.get(doc.source_name) ?? { total: 0, hashes: new Set<string>() };
    sg.total++;
    sg.hashes.add(hash);
    sourceGroups.set(doc.source_name, sg);

    const dateStr = (doc.published_at || doc.collected_at || new Date().toISOString()).slice(0, 10);
    const bucket = dateBuckets.get(dateStr) ?? { docs: 0, obs: 0 };
    bucket.docs++;
    dateBuckets.set(dateStr, bucket);
  }

  for (const ev of evidence) {
    const dateStr = (ev.provenance?.collected_at || new Date().toISOString()).slice(0, 10);
    const bucket = dateBuckets.get(dateStr) ?? { docs: 0, obs: 0 };
    bucket.obs++;
    dateBuckets.set(dateStr, bucket);
  }

  // Time-series + baseline & anomaly detection
  const sortedDates = Array.from(dateBuckets.keys()).sort();
  const docCounts = sortedDates.map((d) => dateBuckets.get(d)!.docs);
  const meanDocs =
    docCounts.length > 0 ? docCounts.reduce((a, b) => a + b, 0) / docCounts.length : 0;
  const variance =
    docCounts.length > 0
      ? docCounts.reduce((acc, v) => acc + Math.pow(v - meanDocs, 2), 0) / docCounts.length
      : 0;
  const stdDev = Math.sqrt(variance);

  const trendSeries = sortedDates.map((date) => {
    const b = dateBuckets.get(date)!;
    const spike = stdDev > 0 ? b.docs > meanDocs + 1.5 * stdDev : b.docs >= 5 && meanDocs < 2;
    return {
      date,
      documents: b.docs,
      observations: b.obs,
      baseline: Number(meanDocs.toFixed(2)),
      anomalySpike: spike,
    };
  });

  // Separate media/document tone vs expressed opinions across documents, evidence, and claims
  let positive = 0;
  let negative = 0;
  let neutral = 0;
  let mixed = 0;
  let documentsWithOpinions = 0;
  let opinionStatementCount = 0;
  const sampleStatements: string[] = [];

  for (const doc of documents) {
    const text = `${doc.title} ${doc.raw_excerpt}`;
    const s = classifyTextSentiment(text);
    if (s === 'positive') positive++;
    else if (s === 'negative') negative++;
    else if (s === 'mixed') mixed++;
    else neutral++;

    if (OPINION_MARKER_REGEX.test(text)) {
      documentsWithOpinions++;
      opinionStatementCount++;
      if (sampleStatements.length < 5) {
        sampleStatements.push(`${doc.title}: ${doc.raw_excerpt.slice(0, 160)}`);
      }
    }
  }

  for (const ev of evidence) {
    if (OPINION_MARKER_REGEX.test(ev.excerpt)) {
      opinionStatementCount++;
      if (sampleStatements.length < 5) {
        sampleStatements.push(`Bukti ${ev.id}: ${ev.excerpt.slice(0, 160)}`);
      }
    }
  }

  const sourceReportedClaimsCount = claims.filter(
    (c) => c.epistemic_status === 'SOURCE_REPORTED_CLAIM'
  ).length;
  opinionStatementCount += sourceReportedClaimsCount;

  const toneEntries: Array<['positive' | 'negative' | 'neutral' | 'mixed', number]> = [
    ['positive', positive],
    ['negative', negative],
    ['neutral', neutral],
    ['mixed', mixed],
  ];
  toneEntries.sort((a, b) => b[1] - a[1]);
  const dominantTone = documents.length === 0 ? 'neutral' : toneEntries[0][0];

  // Keyword frequency & co-occurrence
  const termCounts = new Map<string, number>();
  const coOccurrence = new Map<string, Map<string, number>>();

  for (const doc of documents) {
    const tokens = Array.from(
      new Set(
        `${doc.title} ${doc.raw_excerpt}`
          .toLowerCase()
          .replace(/[^a-z0-9._-]/g, ' ')
          .split(/\s+/)
          .filter((t) => t.length >= 4 && !STOPWORDS.has(t) && !/^\d+$/.test(t))
      )
    ).slice(0, 25);

    for (const t of tokens) {
      termCounts.set(t, (termCounts.get(t) ?? 0) + 1);
      if (!coOccurrence.has(t)) coOccurrence.set(t, new Map());
      for (const other of tokens) {
        if (other !== t) {
          const m = coOccurrence.get(t)!;
          m.set(other, (m.get(other) ?? 0) + 1);
        }
      }
    }
  }

  const topicKeywords = Array.from(termCounts.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, 12)
    .map(([term, count]) => {
      const co = Array.from((coOccurrence.get(term) ?? new Map()).entries())
        .sort((a, b) => b[1] - a[1])
        .slice(0, 3)
        .map(([k]) => k);
      return { term, count, coOccurring: co };
    });

  // Canonical Entity Disambiguation
  const canonicalGroupsMap = new Map<
    string,
    { entityType: EntityType; canonicalValue: string; variants: Set<string>; evidenceIds: Set<string> }
  >();
  for (const ent of entities) {
    const canonical = normalizeEntityCanonical(ent.entity_type, ent.canonical_value || ent.display_name);
    const key = `${ent.entity_type}:${canonical}`;
    const grp = canonicalGroupsMap.get(key) ?? {
      entityType: ent.entity_type,
      canonicalValue: canonical,
      variants: new Set<string>(),
      evidenceIds: new Set<string>(),
    };
    grp.variants.add(ent.display_name);
    grp.variants.add(ent.canonical_value);
    for (const evId of ent.evidence_ids) grp.evidenceIds.add(evId);
    canonicalGroupsMap.set(key, grp);
  }

  const canonicalGroups = Array.from(canonicalGroupsMap.values())
    .map((g) => ({
      entityType: g.entityType,
      canonicalValue: g.canonicalValue,
      variants: Array.from(g.variants).filter(Boolean),
      evidenceCount: g.evidenceIds.size,
    }))
    .sort((a, b) => b.evidenceCount - a.evidenceCount);

  // Entity frequency & source diversity
  const docSourceMap = new Map(documents.map((d) => [d.id, d.source_name]));
  const evDocMap = new Map(evidence.map((e) => [e.id, e.document_id]));

  const entityMetrics = entities.map((ent) => {
    const relCount = relationships.filter(
      (r) => r.source_entity_id === ent.id || r.target_entity_id === ent.id
    ).length;
    const sources = new Set<string>();
    for (const evId of ent.evidence_ids) {
      const docId = evDocMap.get(evId);
      const src = docId ? docSourceMap.get(docId) : undefined;
      if (src) sources.add(src);
    }
    return {
      id: ent.id,
      displayName: ent.display_name,
      canonicalValue: normalizeEntityCanonical(ent.entity_type, ent.canonical_value || ent.display_name),
      entityType: ent.entity_type,
      frequency: Math.max(1, ent.evidence_ids.length + relCount),
      sourceDiversity: Math.max(1, sources.size),
      firstSeen: ent.first_seen,
      lastSeen: ent.last_seen,
    };
  });

  entityMetrics.sort((a, b) => b.frequency - a.frequency);

  const totalDocs = Math.max(1, documents.length);
  const sourceMetrics = Array.from(sourceGroups.entries())
    .map(([sourceName, info]) => ({
      sourceName,
      documentCount: info.total,
      uniqueHashes: info.hashes.size,
      duplicateCount: info.total - info.hashes.size,
      sharePercent: Number(((info.total / totalDocs) * 100).toFixed(1)),
    }))
    .sort((a, b) => b.documentCount - a.documentCount);

  const topShare = sourceMetrics[0]?.sharePercent ?? 0;
  const biasRiskNote =
    documents.length === 0
      ? 'Belum ada dokumen untuk menilai bias sumber.'
      : topShare > 65
        ? `Konsentrasi sumber tinggi (${sourceMetrics[0]?.sourceName} menyumbang ${topShare}%). Risiko bias perspektif tinggi.`
        : `Sampel berasal dari ${uniqueSourcesSet.size} sumber dengan konsentrasi tertinggi ${topShare}%.`;

  const coverageNote =
    documents.length === 0
      ? 'Belum ada dokumen yang dianalisis.'
      : `Analisis mencakup ${documents.length} dokumen dari ${uniqueSourcesSet.size} sumber; hasil ini mencerminkan nada liputan/rekaman sampel, bukan opini populasi luas.`;

  return {
    counts: {
      collectedDocuments: documents.length,
      uniqueDocuments: uniqueHashes.size,
      duplicateDocuments,
      uniqueSources: uniqueSourcesSet.size,
      totalObservations: evidence.length,
      analyzedOpinionStatements: opinionStatementCount,
      totalEntities: entities.length,
      totalRelationships: relationships.length,
      totalClaims: claims.length,
    },
    trendSeries,
    sentimentBreakdown: {
      positive,
      negative,
      neutral,
      mixed,
      coverageNote,
    },
    mediaTone: {
      positive,
      negative,
      neutral,
      mixed,
      dominantTone,
    },
    expressedOpinions: {
      opinionStatementCount,
      documentsWithOpinions,
      sourceReportedClaimsCount,
      sampleStatements,
    },
    publicSentimentAssessment: {
      isGeneralizableToPopulation: false,
      sampleSizeDocuments: documents.length,
      sampledSourcesCount: uniqueSourcesSet.size,
      biasRiskNote,
      methodologicalStatement:
        'Keterbatasan Metodologis: Nada media dan pernyataan opini pada dokumen OSINT publik BUKAN merupakan survei probabilistik dan TIDAK DAPAT digeneralisasikan sebagai sentimen seluruh populasi masyarakat.',
    },
    entityDisambiguation: {
      rawMentionsCount: entities.length,
      canonicalEntitiesCount: canonicalGroups.length,
      mergedAliasesCount: Math.max(0, entities.length - canonicalGroups.length),
      canonicalGroups,
    },
    topicKeywords,
    entityMetrics,
    sourceMetrics,
  };
}
