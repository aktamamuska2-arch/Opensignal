'use client';

import React, { useMemo, useState } from 'react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Legend,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { Download, GitMerge, MessageSquareQuote, Printer } from 'lucide-react';
import { useAuth } from './AuthContext';
import { EpistemicLabelText, VerificationStatusText } from './StatusBadge';
import { buildStructuredReport } from '@/lib/opensignal/report-builder';
import {
  EPISTEMIC_STATUS_LABELS,
  formatRelationshipLabel,
  formatTimestamp,
  getEntityMeta,
} from '@/lib/opensignal/labels';
import type { DeterministicAnalyticsSummary } from '@/lib/opensignal/analytics';
import type { InvestigationBundle } from '@/lib/db/types';

const TONE_COLORS: Record<string, string> = {
  Positif: '#10B981',
  Negatif: '#F43F5E',
  Netral: '#64748B',
  Campuran: '#F59E0B',
};

const TONE_LABELS_ID: Record<string, string> = {
  positive: 'Positif',
  negative: 'Negatif',
  neutral: 'Netral',
  mixed: 'Campuran',
};

export function AnalyticsView({
  analytics,
}: {
  analytics: DeterministicAnalyticsSummary;
}) {
  const mediaToneData = useMemo(
    () => [
      { label: 'Positif', jumlah: analytics.mediaTone.positive, color: TONE_COLORS.Positif },
      { label: 'Negatif', jumlah: analytics.mediaTone.negative, color: TONE_COLORS.Negatif },
      { label: 'Netral', jumlah: analytics.mediaTone.neutral, color: TONE_COLORS.Netral },
      { label: 'Campuran', jumlah: analytics.mediaTone.mixed, color: TONE_COLORS.Campuran },
    ],
    [analytics]
  );

  const hasEnoughTrendPoints = analytics.trendSeries.length >= 3;

  return (
    <div className="p-4 md:p-6 max-w-7xl mx-auto space-y-5 md:space-y-6 h-full overflow-y-auto">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-xl font-bold text-slate-100">Analitik Deterministik</h1>
          <p className="text-xs text-slate-400 mt-0.5">
            Metrik dihitung langsung dari dokumen dan bukti tersimpan — memisahkan nada pemberitaan, opini, dan generalisasi sampel.
          </p>
        </div>

        <div className="text-xs text-slate-400 tabular-nums">
          Sampel: {analytics.publicSentimentAssessment.sampleSizeDocuments} dok ·{' '}
          {analytics.publicSentimentAssessment.sampledSourcesCount} sumber · tidak dapat digeneralisasi ke populasi
        </div>
      </div>

      {/* Distinct Metric Counts */}
      <div className="grid grid-cols-2 sm:grid-cols-5 gap-3">
        <div className="bg-[#101721] border border-slate-800 rounded-xl p-4">
          <div className="text-xs text-slate-400">Dokumen Terkumpul</div>
          <div className="text-2xl font-bold font-mono tabular-nums text-slate-100 mt-1">
            {analytics.counts.collectedDocuments}
          </div>
        </div>
        <div className="bg-[#101721] border border-slate-800 rounded-xl p-4">
          <div className="text-xs text-slate-400">Dokumen Unik</div>
          <div className="text-2xl font-bold font-mono tabular-nums text-slate-100 mt-1">
            {analytics.counts.uniqueDocuments}
          </div>
        </div>
        <div className="bg-[#101721] border border-slate-800 rounded-xl p-4">
          <div className="text-xs text-slate-400">Sumber Independen</div>
          <div className="text-2xl font-bold font-mono tabular-nums text-emerald-300 mt-1">
            {analytics.counts.uniqueSources}
          </div>
        </div>
        <div className="bg-[#101721] border border-slate-800 rounded-xl p-4">
          <div className="text-xs text-slate-400">Entitas Kanonis</div>
          <div className="text-2xl font-bold font-mono tabular-nums text-slate-100 mt-1">
            {analytics.entityDisambiguation.canonicalEntitiesCount}
          </div>
        </div>
        <div className="bg-[#101721] border border-slate-800 rounded-xl p-4">
          <div className="text-xs text-slate-400">Pernyataan Opini</div>
          <div className="text-2xl font-bold font-mono tabular-nums text-amber-300 mt-1">
            {analytics.expressedOpinions.opinionStatementCount}
          </div>
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {/* Trend & Baseline Chart */}
        <div className="bg-[#101721] border border-slate-800 rounded-xl p-5 space-y-3">
          <div className="flex items-start justify-between gap-2">
            <div>
              <h2 className="text-sm font-semibold text-slate-100">
                Tren Dokumen &amp; Garis Dasar Waktu
              </h2>
              <p className="text-xs text-slate-400">
                Frekuensi dokumen dan observasi dibanding rata-rata harian.
              </p>
            </div>
            <span className="text-xs text-slate-400 tabular-nums shrink-0">
              {analytics.trendSeries.length} hari
            </span>
          </div>

          {!hasEnoughTrendPoints ? (
            <div className="h-60 flex flex-col items-center justify-center text-center border border-slate-800/70 rounded-lg bg-[#0B1017] p-4">
              <div className="text-xs font-medium text-slate-300">
                Data rentang waktu belum cukup ({analytics.trendSeries.length} titik hari)
              </div>
              <p className="text-xs text-slate-500 mt-1 max-w-xs">
                Grafik tren ditampilkan setelah terkumpul minimal 3 tanggal pengamatan berbeda.
              </p>
            </div>
          ) : (
            <div className="h-60">
              <ResponsiveContainer width="100%" height="100%">
                <LineChart data={analytics.trendSeries}>
                  <CartesianGrid stroke="#1E293B" strokeDasharray="3 3" />
                  <XAxis dataKey="date" stroke="#64748B" fontSize={11} />
                  <YAxis stroke="#64748B" fontSize={11} allowDecimals={false} />
                  <Tooltip
                    contentStyle={{
                      backgroundColor: '#0E141C',
                      borderColor: '#1E293B',
                      fontSize: '12px',
                    }}
                  />
                  <Legend wrapperStyle={{ fontSize: '12px' }} />
                  <Line
                    type="monotone"
                    dataKey="documents"
                    name="Dokumen"
                    stroke="#06B6D4"
                    strokeWidth={2}
                    dot={{ r: 3 }}
                    isAnimationActive={false}
                  />
                  <Line
                    type="monotone"
                    dataKey="observations"
                    name="Observasi"
                    stroke="#10B981"
                    strokeWidth={2}
                    dot={{ r: 3 }}
                    isAnimationActive={false}
                  />
                  <Line
                    type="monotone"
                    dataKey="baseline"
                    name="Garis dasar"
                    stroke="#F59E0B"
                    strokeDasharray="4 4"
                    dot={false}
                    isAnimationActive={false}
                  />
                </LineChart>
              </ResponsiveContainer>
            </div>
          )}
        </div>

        {/* Media Tone Distribution with Semantic Colors */}
        <div className="bg-[#101721] border border-slate-800 rounded-xl p-5 space-y-3">
          <div className="flex items-start justify-between gap-2">
            <div>
              <h2 className="text-sm font-semibold text-slate-100">
                Nada Media Dokumen Sampel
              </h2>
              <p className="text-xs text-slate-400">
                {analytics.sentimentBreakdown.coverageNote}
              </p>
            </div>
            <span className="text-xs text-slate-300 shrink-0">
              Dominan: {TONE_LABELS_ID[analytics.mediaTone.dominantTone] ?? analytics.mediaTone.dominantTone}
            </span>
          </div>

          <div className="h-56">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={mediaToneData}>
                <CartesianGrid stroke="#1E293B" strokeDasharray="3 3" />
                <XAxis dataKey="label" stroke="#64748B" fontSize={11} />
                <YAxis stroke="#64748B" fontSize={11} allowDecimals={false} />
                <Tooltip
                  contentStyle={{
                    backgroundColor: '#0E141C',
                    borderColor: '#1E293B',
                    fontSize: '12px',
                  }}
                />
                <Bar dataKey="jumlah" name="Jumlah dokumen" radius={[4, 4, 0, 0]} isAnimationActive={false}>
                  {mediaToneData.map((entry) => (
                    <Cell key={entry.label} fill={entry.color} />
                  ))}
                </Bar>
              </BarChart>
            </ResponsiveContainer>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 pt-1 text-[11px] text-slate-400">
            <div className="flex flex-wrap items-center gap-3">
              {mediaToneData.map((item) => (
                <span key={item.label} className="inline-flex items-center gap-1.5">
                  <span
                    className="w-2.5 h-2.5 rounded-sm"
                    style={{ backgroundColor: item.color }}
                  />
                  <span>{item.label}</span>
                </span>
              ))}
            </div>
            <span>n={analytics.publicSentimentAssessment.sampleSizeDocuments} · non-populasi</span>
          </div>
        </div>
      </div>

      {/* Expressed Opinions & Canonical Entity Disambiguation */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <div className="bg-[#101721] border border-slate-800 rounded-xl p-5 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <MessageSquareQuote className="w-4 h-4 text-amber-400" />
              <h2 className="text-sm font-semibold text-slate-100">
                Opini Terekspresikan
              </h2>
            </div>
            <span className="text-xs text-slate-400 tabular-nums">
              {analytics.expressedOpinions.documentsWithOpinions} dok ·{' '}
              {analytics.expressedOpinions.sourceReportedClaimsCount} klaim sumber
            </span>
          </div>
          <p className="text-xs text-slate-400 leading-relaxed">
            {analytics.publicSentimentAssessment.methodologicalStatement}
          </p>
          {analytics.expressedOpinions.sampleStatements.length === 0 ? (
            <div className="text-xs text-slate-500">
              Tidak ada pernyataan opini eksplisit yang terdeteksi pada korpus saat ini.
            </div>
          ) : (
            <div className="divide-y divide-slate-800/70 border-t border-slate-800/70">
              {analytics.expressedOpinions.sampleStatements.map((stmt, idx) => (
                <div key={idx} className="py-2.5 text-xs text-slate-200 leading-relaxed">
                  {stmt}
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="bg-[#101721] border border-slate-800 rounded-xl p-5 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <GitMerge className="w-4 h-4 text-cyan-400" />
              <h2 className="text-sm font-semibold text-slate-100">
                Disambiguasi Entitas Kanonis
              </h2>
            </div>
            <span className="text-xs text-emerald-300 tabular-nums">
              {analytics.entityDisambiguation.rawMentionsCount} →{' '}
              {analytics.entityDisambiguation.canonicalEntitiesCount} kanonis (
              {analytics.entityDisambiguation.mergedAliasesCount} alias digabung)
            </span>
          </div>
          {analytics.entityDisambiguation.canonicalGroups.length === 0 ? (
            <div className="text-xs text-slate-500">Belum ada entitas untuk disambiguasi.</div>
          ) : (
            <div className="divide-y divide-slate-800/70 text-xs max-h-60 overflow-y-auto">
              {analytics.entityDisambiguation.canonicalGroups.slice(0, 10).map((grp) => {
                const meta = getEntityMeta(grp.entityType);
                return (
                  <div
                    key={`${grp.entityType}:${grp.canonicalValue}`}
                    className="py-2 flex items-start justify-between gap-3"
                  >
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <span
                          className="w-2 h-2 rounded-full shrink-0"
                          style={{ backgroundColor: meta.hex }}
                        />
                        <span className="text-slate-400">{meta.label}</span>
                        <span className="font-mono text-slate-100 truncate">
                          {grp.canonicalValue}
                        </span>
                      </div>
                      <div className="text-[11px] text-slate-400 mt-0.5 truncate">
                        Varian: {grp.variants.join(', ')}
                      </div>
                    </div>
                    <span className="font-mono tabular-nums text-slate-300 shrink-0">
                      {grp.evidenceCount} bukti
                    </span>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>

      {/* Topic Keywords & Source Concentration */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <div className="bg-[#101721] border border-slate-800 rounded-xl p-5 space-y-3">
          <h2 className="text-sm font-semibold text-slate-100">
            Kata Kunci &amp; Istilah Ko-okurensi
          </h2>
          {analytics.topicKeywords.length === 0 ? (
            <div className="text-xs text-slate-500">Belum ada kata kunci terekstrak.</div>
          ) : (
            <div className="divide-y divide-slate-800/70 text-xs">
              {analytics.topicKeywords.slice(0, 8).map((kw) => (
                <div key={kw.term} className="py-2 flex items-center justify-between gap-2">
                  <div>
                    <span className="font-medium text-slate-100">{kw.term}</span>
                    <span className="text-slate-500 ml-2">
                      terkait: {kw.coOccurring.join(', ') || '-'}
                    </span>
                  </div>
                  <span className="font-mono tabular-nums text-slate-300">{kw.count}</span>
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="bg-[#101721] border border-slate-800 rounded-xl p-5 space-y-3">
          <h2 className="text-sm font-semibold text-slate-100">
            Konsentrasi &amp; Duplikasi Sumber
          </h2>
          {analytics.sourceMetrics.length === 0 ? (
            <div className="text-xs text-slate-500">Belum ada data sumber.</div>
          ) : (
            <div className="divide-y divide-slate-800/70 text-xs">
              {analytics.sourceMetrics.map((src) => (
                <div key={src.sourceName} className="py-2 flex items-center justify-between gap-2">
                  <span className="text-slate-200 truncate">{src.sourceName}</span>
                  <span className="font-mono tabular-nums text-slate-400 shrink-0">
                    {src.documentCount} dok ({src.sharePercent}%) · {src.duplicateCount} duplikat
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

export function IntelligenceReportView({ bundle }: { bundle: InvestigationBundle }) {
  const { downloadAuthenticatedFile } = useAuth();
  const [downloadingFormat, setDownloadingFormat] = useState<'markdown' | 'json' | null>(null);
  const [exportError, setExportError] = useState<string | null>(null);

  const report = useMemo(
    () =>
      buildStructuredReport({
        investigation: bundle.investigation,
        documents: bundle.documents,
        evidence: bundle.evidence,
        entities: bundle.entities,
        relationships: bundle.relationships,
        claims: bundle.claims,
        agentRuns: bundle.agentRuns,
      }),
    [bundle]
  );

  const handleExport = async (format: 'markdown' | 'json') => {
    setExportError(null);
    setDownloadingFormat(format);
    try {
      const ext = format === 'markdown' ? 'md' : 'json';
      await downloadAuthenticatedFile(
        `/api/investigations/${bundle.investigation.id}/export?format=${format}`,
        `opensignal-${bundle.investigation.id}.${ext}`
      );
    } catch (err) {
      setExportError(err instanceof Error ? err.message : 'Gagal mengekspor laporan.');
    } finally {
      setDownloadingFormat(null);
    }
  };

  const supportingClaimsCount = report.keyFindings.filter(
    (f) => f.evidenceIds.length > 0
  ).length;

  return (
    <div className="p-4 md:p-6 h-full overflow-y-auto">
      <div className="max-w-[72ch] mx-auto space-y-6">
        <div className="flex flex-wrap items-center justify-between gap-4 no-print">
          <div>
            <h1 className="text-xl font-bold text-slate-100">Laporan Intelijen Terstruktur</h1>
            <p className="text-xs text-slate-400 mt-0.5">
              Setiap temuan disertai status epistemik eksplisit dan referensi bukti asal.
            </p>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={downloadingFormat !== null}
              onClick={() => handleExport('markdown')}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-700 bg-[#141D28] text-xs font-medium text-slate-200 hover:bg-slate-800 disabled:opacity-50"
            >
              <Download className="w-3.5 h-3.5" />
              <span>{downloadingFormat === 'markdown' ? 'Mengunduh...' : 'Markdown'}</span>
            </button>
            <button
              type="button"
              disabled={downloadingFormat !== null}
              onClick={() => handleExport('json')}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-700 bg-[#141D28] text-xs font-medium text-slate-200 hover:bg-slate-800 disabled:opacity-50"
            >
              <Download className="w-3.5 h-3.5" />
              <span>{downloadingFormat === 'json' ? 'Mengunduh...' : 'JSON'}</span>
            </button>
            <button
              type="button"
              onClick={() => window.print()}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-cyan-600 hover:bg-cyan-500 text-xs font-semibold text-white"
            >
              <Printer className="w-3.5 h-3.5" />
              <span>Cetak / PDF</span>
            </button>
          </div>
        </div>

        {exportError && (
          <div className="px-4 py-2 rounded-lg border border-rose-800/70 bg-rose-950/30 text-xs text-rose-200 no-print">
            {exportError}
          </div>
        )}

        <article className="bg-[#101721] border border-slate-800 rounded-xl p-6 md:p-8 space-y-7">
          <div className="border-b border-slate-800 pb-5 space-y-1.5">
            <div className="text-xs text-slate-400 tabular-nums">
              {report.isDemoData ? 'Data Contoh (Demo)' : 'Hasil Akuisisi Aktif'} ·{' '}
              {formatTimestamp(report.generatedAt)}
            </div>
            <h2 className="text-2xl font-bold text-slate-100 leading-tight">
              {bundle.investigation.title}
            </h2>
          </div>

          <section className="space-y-2">
            <h3 className="text-sm font-semibold text-slate-100">1. Objektif</h3>
            <p className="text-sm text-slate-300 leading-relaxed">{report.objective}</p>
          </section>

          <section className="space-y-2">
            <h3 className="text-sm font-semibold text-slate-100">
              2. Ruang Lingkup &amp; Periode
            </h3>
            <p className="text-sm text-slate-300 leading-relaxed">
              Cakupan: {report.scopeAndPeriod.scope.join(', ')} ·{' '}
              {report.scopeAndPeriod.totalDocuments} dokumen ({report.scopeAndPeriod.uniqueDocuments}{' '}
              unik) dari {report.scopeAndPeriod.uniqueSources} sumber independen.
            </p>
          </section>

          <section className="space-y-2">
            <h3 className="text-sm font-semibold text-slate-100">3. Ringkasan Eksekutif</h3>
            <p className="text-sm text-slate-300 leading-relaxed">{report.executiveSummary}</p>
          </section>

          <section className="space-y-3">
            <h3 className="text-sm font-semibold text-slate-100">4. Temuan Utama</h3>
            {report.keyFindings.length === 0 ? (
              <div className="text-xs text-slate-400">Belum ada temuan klaim.</div>
            ) : (
              <div className="divide-y divide-slate-800/80 border-t border-b border-slate-800">
                {report.keyFindings.map((f) => (
                  <div key={f.id} className="py-3 space-y-1.5">
                    <div className="flex flex-wrap items-center gap-2.5">
                      <EpistemicLabelText label={f.epistemicLabel} />
                      <VerificationStatusText status={f.verificationStatus} />
                      <span className="text-xs font-mono tabular-nums text-slate-400">
                        {Math.round(f.confidence * 100)}%
                      </span>
                    </div>
                    <p className="text-sm text-slate-100 leading-relaxed">{f.statement}</p>
                    <div className="text-xs text-slate-500">
                      Referensi bukti: {f.evidenceIds.join(', ') || 'Tidak ada bukti tertaut'}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>

          <section className="space-y-2">
            <h3 className="text-sm font-semibold text-slate-100">
              5. Observasi Statistik &amp; Pemisahan Nada Media
            </h3>
            <ul className="list-disc pl-5 text-sm text-slate-300 space-y-1.5 leading-relaxed">
              {report.statisticalObservations.map((obs, i) => (
                <li key={i}>{obs}</li>
              ))}
            </ul>
            <p className="text-xs text-slate-400 pt-1 leading-relaxed">
              Catatan metodologi: {report.publicSentimentDisclaimer.methodologicalStatement}
            </p>
          </section>

          <section className="space-y-2.5">
            <h3 className="text-sm font-semibold text-slate-100">6. Jaringan Entitas</h3>
            <div className="divide-y divide-slate-800/70 border-t border-b border-slate-800 text-xs">
              {report.entityNetworkSummary.slice(0, 12).map((r, i) => (
                <div key={i} className="py-2 flex flex-wrap items-center justify-between gap-2">
                  <span className="text-slate-200">
                    <span className="font-medium">{r.source}</span>{' '}
                    <span className="text-slate-400">
                      {formatRelationshipLabel(r.relationship)}
                    </span>{' '}
                    <span className="font-medium">{r.target}</span>
                  </span>
                  <span className="text-slate-400">
                    {EPISTEMIC_STATUS_LABELS[r.status as keyof typeof EPISTEMIC_STATUS_LABELS] ||
                      r.status}
                  </span>
                </div>
              ))}
            </div>
          </section>

          <section className="space-y-2.5">
            <h3 className="text-sm font-semibold text-slate-100">7. Linimasa Peristiwa</h3>
            <div className="divide-y divide-slate-800/70 border-t border-b border-slate-800 text-xs">
              {report.timeline.map((t, i) => (
                <div key={i} className="py-2 flex items-start justify-between gap-4">
                  <span className="text-slate-200">{t.description}</span>
                  <span className="text-slate-400 tabular-nums shrink-0">
                    {formatTimestamp(t.timestamp)}
                  </span>
                </div>
              ))}
            </div>
          </section>

          <section className="space-y-2">
            <h3 className="text-sm font-semibold text-slate-100">8. Bukti Pendukung</h3>
            <p className="text-sm text-slate-300 leading-relaxed">
              Sebanyak {supportingClaimsCount} dari {report.keyFindings.length} klaim didukung langsung oleh{' '}
              {bundle.evidence.length} unit kutipan bukti yang berasal dari{' '}
              {report.scopeAndPeriod.uniqueSources} sumber independen.
            </p>
          </section>

          <section className="space-y-2.5">
            <h3 className="text-sm font-semibold text-slate-100">
              9. Bukti Kontradiktif &amp; Catatan Audit
            </h3>
            {report.contradictoryOrDisputed.length === 0 ? (
              <div className="text-xs text-slate-400">
                Tidak ada kontradiksi atau sengketa audit terbuka.
              </div>
            ) : (
              <div className="divide-y divide-slate-800/70 border-t border-b border-slate-800">
                {report.contradictoryOrDisputed.map((c) => (
                  <div key={c.claimId} className="py-2.5 space-y-1 text-xs">
                    <VerificationStatusText status={c.verificationStatus} />
                    <div className="text-sm text-slate-100">{c.assertion}</div>
                    {c.auditorNotes && <div className="text-slate-400">{c.auditorNotes}</div>}
                  </div>
                ))}
              </div>
            )}
          </section>

          <section className="space-y-3">
            <h3 className="text-sm font-semibold text-slate-100">
              10. Penilaian Keandalan Sumber &amp; Disambiguasi Entitas
            </h3>
            <div className="space-y-4 text-xs">
              <div className="divide-y divide-slate-800/70 border-t border-b border-slate-800">
                {report.sourceReliabilityAssessment.length === 0 ? (
                  <div className="py-2 text-slate-500">Belum ada sumber terukur.</div>
                ) : (
                  report.sourceReliabilityAssessment.map((src) => (
                    <div key={src.sourceName} className="py-2 space-y-0.5">
                      <div className="flex justify-between font-medium text-slate-200 tabular-nums">
                        <span>{src.sourceName}</span>
                        <span className="text-slate-400">
                          {src.documentCount} dok ({src.sharePercent}%) · {src.duplicateCount}{' '}
                          duplikat
                        </span>
                      </div>
                      <div className="text-slate-400">{src.assessment}</div>
                    </div>
                  ))
                )}
              </div>

              <div className="divide-y divide-slate-800/70 border-t border-b border-slate-800">
                {report.entityDisambiguationSummary.canonicalGroups.slice(0, 8).map((g) => {
                  const meta = getEntityMeta(g.entityType);
                  return (
                    <div
                      key={`${g.entityType}:${g.canonicalValue}`}
                      className="py-2 flex items-start justify-between gap-3"
                    >
                      <div className="min-w-0">
                        <div className="text-slate-200 font-medium">
                          {meta.label}: <span className="font-mono">{g.canonicalValue}</span>
                        </div>
                        <div className="text-slate-400 truncate">
                          Varian: {g.variants.join(', ')}
                        </div>
                      </div>
                      <span className="text-slate-400 tabular-nums shrink-0">
                        {g.evidenceCount} bukti
                      </span>
                    </div>
                  );
                })}
              </div>
            </div>
          </section>

          <section className="space-y-2">
            <h3 className="text-sm font-semibold text-slate-100">
              11. Keterbatasan Metodologis
            </h3>
            <ul className="list-disc pl-5 text-sm text-slate-300 space-y-1.5 leading-relaxed">
              {report.uncertaintiesAndLimitations.map((u, i) => (
                <li key={`u-${i}`}>{u}</li>
              ))}
            </ul>
          </section>

          <section className="space-y-2">
            <h3 className="text-sm font-semibold text-slate-100">12. Saran Tindak Lanjut</h3>
            <ul className="list-disc pl-5 text-sm text-slate-300 space-y-1.5 leading-relaxed">
              {report.followUpSuggestions.map((f, i) => (
                <li key={`f-${i}`}>{f}</li>
              ))}
            </ul>
          </section>
        </article>
      </div>
    </div>
  );
}
