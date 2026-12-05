'use client';

import React, { useMemo, useState } from 'react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { AlertTriangle, Download, GitMerge, MessageSquareQuote, Printer } from 'lucide-react';
import { useAuth } from './AuthContext';
import { EpistemicLabelText } from './StatusBadge';
import { buildStructuredReport } from '@/lib/opensignal/report-builder';
import type { DeterministicAnalyticsSummary } from '@/lib/opensignal/analytics';
import type { InvestigationBundle } from '@/lib/db/types';

export function AnalyticsView({
  analytics,
}: {
  analytics: DeterministicAnalyticsSummary;
}) {
  const mediaToneData = useMemo(
    () => [
      { label: 'Positif', jumlah: analytics.mediaTone.positive },
      { label: 'Negatif', jumlah: analytics.mediaTone.negative },
      { label: 'Netral', jumlah: analytics.mediaTone.neutral },
      { label: 'Campuran', jumlah: analytics.mediaTone.mixed },
    ],
    [analytics]
  );

  return (
    <div className="p-6 max-w-7xl mx-auto space-y-6 h-full overflow-y-auto">
      <div>
        <h1 className="text-xl font-bold text-slate-100">Analitik Intelijen Deterministik</h1>
        <p className="text-xs text-slate-400 mt-0.5">
          Seluruh metrik statistik dihitung secara deterministik dari dokumen dan bukti tersimpan — memisahkan nada media, opini terekspresikan, dan keterbatasan generalisasi populasi.
        </p>
      </div>

      {/* Methodological Population Non-Generalizability Banner */}
      <div className="rounded-xl border border-amber-800/70 bg-amber-950/25 p-4 flex flex-col md:flex-row md:items-center justify-between gap-3">
        <div className="flex items-start gap-3">
          <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
          <div className="space-y-1 text-xs">
            <div className="font-semibold text-amber-200 flex flex-wrap items-center gap-2">
              <span>Penilaian Sentimen Publik &amp; Batas Generalisasi</span>
              <span className="font-mono text-[10px] px-2 py-0.5 rounded border border-amber-700/70 bg-amber-950/60 text-amber-300">
                isGeneralizableToPopulation: {String(analytics.publicSentimentAssessment.isGeneralizableToPopulation)}
              </span>
            </div>
            <p className="text-slate-200 leading-relaxed">
              {analytics.publicSentimentAssessment.methodologicalStatement}
            </p>
            <p className="text-amber-300/90 font-mono text-[11px]">
              {analytics.publicSentimentAssessment.biasRiskNote}
            </p>
          </div>
        </div>
        <div className="text-right font-mono text-[11px] text-slate-300 shrink-0 tabular-nums">
          <div>Sampel: {analytics.publicSentimentAssessment.sampleSizeDocuments} dok</div>
          <div>Sumber: {analytics.publicSentimentAssessment.sampledSourcesCount} sumber</div>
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
          <div className="text-2xl font-bold font-mono tabular-nums text-cyan-300 mt-1">
            {analytics.counts.uniqueDocuments}
          </div>
        </div>
        <div className="bg-[#101721] border border-slate-800 rounded-xl p-4">
          <div className="text-xs text-slate-400">Sumber Independen</div>
          <div className="text-2xl font-bold font-mono tabular-nums text-teal-300 mt-1">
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
          <div>
            <h2 className="text-sm font-semibold text-slate-100">
              Deteksi Tren &amp; Garis Dasar Waktu
            </h2>
            <p className="text-xs text-slate-400">
              Frekuensi dokumen dan observasi dibanding garis dasar rata-rata.
            </p>
          </div>
          <div className="h-60">
            <ResponsiveContainer width="100%" height="100%">
              <LineChart data={analytics.trendSeries}>
                <CartesianGrid stroke="#1E293B" strokeDasharray="3 3" />
                <XAxis dataKey="date" stroke="#64748B" fontSize={11} />
                <YAxis stroke="#64748B" fontSize={11} />
                <Tooltip
                  contentStyle={{
                    backgroundColor: '#0E141C',
                    borderColor: '#1E293B',
                    fontSize: '12px',
                  }}
                />
                <Line
                  type="monotone"
                  dataKey="documents"
                  name="Dokumen"
                  stroke="#06B6D4"
                  strokeWidth={2}
                />
                <Line
                  type="monotone"
                  dataKey="observations"
                  name="Observasi"
                  stroke="#14B8A6"
                  strokeWidth={2}
                />
                <Line
                  type="monotone"
                  dataKey="baseline"
                  name="Garis Dasar"
                  stroke="#D97706"
                  strokeDasharray="4 4"
                />
              </LineChart>
            </ResponsiveContainer>
          </div>
        </div>

        {/* Media Tone Distribution (distinct from Public Sentiment) */}
        <div className="bg-[#101721] border border-slate-800 rounded-xl p-5 space-y-3">
          <div className="flex items-start justify-between gap-2">
            <div>
              <h2 className="text-sm font-semibold text-slate-100">
                Nada Media Dokumen Sampel (Media Tone)
              </h2>
              <p className="text-xs text-slate-400">
                {analytics.sentimentBreakdown.coverageNote}
              </p>
            </div>
            <span className="text-[11px] font-mono px-2 py-0.5 rounded border border-slate-700 bg-[#0A0F15] text-cyan-300 shrink-0">
              Dominan: {analytics.mediaTone.dominantTone}
            </span>
          </div>
          <div className="h-60">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={mediaToneData}>
                <CartesianGrid stroke="#1E293B" strokeDasharray="3 3" />
                <XAxis dataKey="label" stroke="#64748B" fontSize={11} />
                <YAxis stroke="#64748B" fontSize={11} />
                <Tooltip
                  contentStyle={{
                    backgroundColor: '#0E141C',
                    borderColor: '#1E293B',
                    fontSize: '12px',
                  }}
                />
                <Bar dataKey="jumlah" name="Jumlah Dokumen" fill="#14B8A6" radius={[4, 4, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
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
                Opini Terekspresikan (Expressed Opinions)
              </h2>
            </div>
            <span className="text-[11px] font-mono text-slate-400 tabular-nums">
              {analytics.expressedOpinions.documentsWithOpinions} dok ·{' '}
              {analytics.expressedOpinions.sourceReportedClaimsCount} klaim sumber
            </span>
          </div>
          <p className="text-xs text-slate-400">
            Pernyataan opini atau klaim yang dilaporkan sumber dipisahkan dari pengukuran nada dokumen keseluruhan maupun kesimpulan faktual.
          </p>
          {analytics.expressedOpinions.sampleStatements.length === 0 ? (
            <div className="text-xs text-slate-500">
              Tidak ada pernyataan opini eksplisit yang terdeteksi pada korpus saat ini.
            </div>
          ) : (
            <div className="space-y-2">
              {analytics.expressedOpinions.sampleStatements.map((stmt, idx) => (
                <div
                  key={idx}
                  className="p-2.5 rounded border border-slate-800 bg-[#0A0F15] text-xs text-slate-200 leading-relaxed"
                >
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
            <span className="text-[11px] font-mono text-teal-300 tabular-nums">
              {analytics.entityDisambiguation.rawMentionsCount} →{' '}
              {analytics.entityDisambiguation.canonicalEntitiesCount} kanonis (
              {analytics.entityDisambiguation.mergedAliasesCount} alias digabung)
            </span>
          </div>
          {analytics.entityDisambiguation.canonicalGroups.length === 0 ? (
            <div className="text-xs text-slate-500">Belum ada entitas untuk disambiguasi.</div>
          ) : (
            <div className="divide-y divide-slate-800/70 text-xs max-h-60 overflow-y-auto">
              {analytics.entityDisambiguation.canonicalGroups.slice(0, 10).map((grp) => (
                <div
                  key={`${grp.entityType}:${grp.canonicalValue}`}
                  className="py-2 flex items-start justify-between gap-3"
                >
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-[#141D28] border border-slate-700 text-cyan-300">
                        {grp.entityType}
                      </span>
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
              ))}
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
                    <span className="font-mono text-cyan-300 font-medium">{kw.term}</span>
                    <span className="text-slate-500 ml-2">
                      ko-okurensi: {kw.coOccurring.join(', ') || '-'}
                    </span>
                  </div>
                  <span className="font-mono tabular-nums text-slate-200">{kw.count}</span>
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

  return (
    <div className="p-6 max-w-5xl mx-auto space-y-6 h-full overflow-y-auto">
      <div className="flex flex-wrap items-center justify-between gap-4 no-print">
        <div>
          <h1 className="text-xl font-bold text-slate-100">Laporan Intelijen Terstruktur</h1>
          <p className="text-xs text-slate-400 mt-0.5">
            Setiap pernyataan berlabel status epistemik eksplisit; hipotesis belum terverifikasi tidak pernah dipromosikan menjadi fakta.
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
            <span>{downloadingFormat === 'markdown' ? 'Mengunduh...' : 'Ekspor Markdown'}</span>
          </button>
          <button
            type="button"
            disabled={downloadingFormat !== null}
            onClick={() => handleExport('json')}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-700 bg-[#141D28] text-xs font-medium text-slate-200 hover:bg-slate-800 disabled:opacity-50"
          >
            <Download className="w-3.5 h-3.5" />
            <span>{downloadingFormat === 'json' ? 'Mengunduh...' : 'Ekspor JSON'}</span>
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

      <article className="bg-[#101721] border border-slate-800 rounded-xl p-6 md:p-8 space-y-6">
        <div className="border-b border-slate-800 pb-4 space-y-1">
          <div className="text-xs font-mono text-slate-400">
            {report.isDemoData ? 'STATUS: DATA CONTOH (DEMO)' : 'STATUS: HASIL AKUISISI NYATA'} · {report.generatedAt}
          </div>
          <h2 className="text-2xl font-bold text-slate-100">{bundle.investigation.title}</h2>
        </div>

        <section className="space-y-1.5">
          <h3 className="text-sm font-semibold text-cyan-300">1. Objektif &amp; 2. Ruang Lingkup</h3>
          <p className="text-sm text-slate-200 leading-relaxed">{report.objective}</p>
          <div className="text-xs font-mono text-slate-400">
            Cakupan: {report.scopeAndPeriod.scope.join(', ')} · {report.scopeAndPeriod.totalDocuments} dokumen ({report.scopeAndPeriod.uniqueDocuments} unik) dari {report.scopeAndPeriod.uniqueSources} sumber
          </div>
        </section>

        <section className="space-y-1.5">
          <h3 className="text-sm font-semibold text-cyan-300">3. Ringkasan Eksekutif</h3>
          <p className="text-sm text-slate-200 leading-relaxed">{report.executiveSummary}</p>
        </section>

        <section className="space-y-2.5">
          <h3 className="text-sm font-semibold text-cyan-300">4. Temuan Utama</h3>
          {report.keyFindings.length === 0 ? (
            <div className="text-xs text-slate-400">Belum ada temuan klaim.</div>
          ) : (
            <div className="space-y-2">
              {report.keyFindings.map((f) => (
                <div
                  key={f.id}
                  className="p-3 rounded-lg border border-slate-800 bg-[#0B1017] space-y-1"
                >
                  <div className="flex flex-wrap items-center gap-2">
                    <EpistemicLabelText label={f.epistemicLabel} />
                    <span className="text-[11px] font-mono text-slate-400">
                      {f.verificationStatus} · {Math.round(f.confidence * 100)}%
                    </span>
                  </div>
                  <p className="text-sm text-slate-100">{f.statement}</p>
                  <div className="text-[11px] font-mono text-slate-500">
                    Referensi Bukti: {f.evidenceIds.join(', ') || 'Tidak ada bukti tertaut'}
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>

        <section className="space-y-1.5">
          <h3 className="text-sm font-semibold text-cyan-300">5. Observasi Statistik &amp; Pemisahan Nada Media / Opini</h3>
          <ul className="list-disc pl-5 text-xs text-slate-300 space-y-1">
            {report.statisticalObservations.map((obs, i) => (
              <li key={i}>{obs}</li>
            ))}
          </ul>
          <div className="mt-2 p-2.5 rounded border border-amber-800/50 bg-amber-950/20 text-[11px] text-amber-200">
            {report.publicSentimentDisclaimer.methodologicalStatement} (isGeneralizableToPopulation:{' '}
            {String(report.publicSentimentDisclaimer.isGeneralizableToPopulation)})
          </div>
        </section>

        <section className="space-y-2">
          <h3 className="text-sm font-semibold text-cyan-300">
            6. Jaringan Entitas &amp; 7. Linimasa
          </h3>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-xs">
            <div className="border border-slate-800 rounded p-3 bg-[#0B1017] space-y-1.5">
              <div className="font-semibold text-slate-200">Relasi Entitas</div>
              {report.entityNetworkSummary.map((r, i) => (
                <div key={i} className="text-slate-300 font-mono text-[11px]">
                  {r.source} —[{r.relationship}]→ {r.target} ({r.status})
                </div>
              ))}
            </div>
            <div className="border border-slate-800 rounded p-3 bg-[#0B1017] space-y-1.5">
              <div className="font-semibold text-slate-200">Linimasa</div>
              {report.timeline.map((t, i) => (
                <div key={i} className="text-slate-300 text-[11px]">
                  <span className="font-mono text-slate-400">{t.timestamp.slice(0, 16)}</span> — {t.description}
                </div>
              ))}
            </div>
          </div>
        </section>

        <section className="space-y-2">
          <h3 className="text-sm font-semibold text-cyan-300">
            8. Bukti Pendukung &amp; 9. Bukti Kontradiktif / Catatan Audit
          </h3>
          {report.contradictoryOrDisputed.length === 0 ? (
            <div className="text-xs text-slate-400">Tidak ada kontradiksi atau sengketa audit terbuka.</div>
          ) : (
            report.contradictoryOrDisputed.map((c) => (
              <div
                key={c.claimId}
                className="p-3 rounded border border-amber-900/60 bg-amber-950/20 text-xs space-y-1"
              >
                <div className="font-mono text-amber-300">{c.verificationStatus}</div>
                <div className="text-slate-100">{c.assertion}</div>
                <div className="text-slate-400">{c.auditorNotes}</div>
              </div>
            ))
          )}
        </section>

        <section className="space-y-3">
          <h3 className="text-sm font-semibold text-cyan-300">
            10. Penilaian Keandalan Sumber &amp; Disambiguasi Entitas
          </h3>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-xs">
            <div className="border border-slate-800 rounded p-3 bg-[#0B1017] space-y-2">
              <div className="font-semibold text-slate-200">Keandalan &amp; Konsentrasi Sumber</div>
              {report.sourceReliabilityAssessment.length === 0 ? (
                <div className="text-slate-500">Belum ada sumber terukur.</div>
              ) : (
                report.sourceReliabilityAssessment.map((src) => (
                  <div key={src.sourceName} className="space-y-0.5 border-b border-slate-800/60 pb-1.5 last:border-b-0">
                    <div className="flex justify-between font-mono text-[11px] text-slate-200">
                      <span>{src.sourceName}</span>
                      <span>
                        {src.documentCount} dok ({src.sharePercent}%) · {src.duplicateCount} dup
                      </span>
                    </div>
                    <div className="text-[11px] text-slate-400">{src.assessment}</div>
                  </div>
                ))
              )}
            </div>

            <div className="border border-slate-800 rounded p-3 bg-[#0B1017] space-y-2">
              <div className="font-semibold text-slate-200">
                Disambiguasi Kanonis ({report.entityDisambiguationSummary.canonicalEntitiesCount} grup ·{' '}
                {report.entityDisambiguationSummary.mergedAliasesCount} alias digabung)
              </div>
              {report.entityDisambiguationSummary.canonicalGroups.length === 0 ? (
                <div className="text-slate-500">Belum ada grup kanonis.</div>
              ) : (
                report.entityDisambiguationSummary.canonicalGroups.slice(0, 8).map((g) => (
                  <div
                    key={`${g.entityType}:${g.canonicalValue}`}
                    className="space-y-0.5 border-b border-slate-800/60 pb-1.5 last:border-b-0"
                  >
                    <div className="flex justify-between font-mono text-[11px] text-cyan-300">
                      <span>
                        [{g.entityType}] {g.canonicalValue}
                      </span>
                      <span className="text-slate-400">{g.evidenceCount} bukti</span>
                    </div>
                    <div className="text-[11px] text-slate-400 truncate">
                      Varian: {g.variants.join(', ')}
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>
        </section>

        <section className="space-y-1.5">
          <h3 className="text-sm font-semibold text-cyan-300">
            11. Keterbatasan Metodologis &amp; 12. Saran Lanjutan
          </h3>
          <ul className="list-disc pl-5 text-xs text-slate-300 space-y-1">
            {report.uncertaintiesAndLimitations.map((u, i) => (
              <li key={`u-${i}`}>{u}</li>
            ))}
            {report.followUpSuggestions.map((f, i) => (
              <li key={`f-${i}`} className="text-cyan-200">
                Rekomendasi: {f}
              </li>
            ))}
          </ul>
        </section>
      </article>
    </div>
  );
}
