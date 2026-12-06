'use client';

import React, { useMemo, useState } from 'react';
import { ExternalLink, FileText, Network, Search, ShieldAlert } from 'lucide-react';
import { EpistemicLabelText, VerificationStatusText } from './StatusBadge';
import { formatTimestamp, getEntityMeta } from '@/lib/opensignal/labels';
import type { InvestigationBundle } from '@/lib/db/types';

export function EvidenceExplorerView({
  bundle,
  initialEvidenceId = null,
  onFocusEntity,
  onFocusClaim,
}: {
  bundle: InvestigationBundle;
  initialEvidenceId?: string | null;
  onFocusEntity?: (entityId: string) => void;
  onFocusClaim?: (claimId: string) => void;
}) {
  const [tab, setTab] = useState<'evidence' | 'documents' | 'claims'>('evidence');
  const [query, setQuery] = useState('');
  const [selectedEvidenceId, setSelectedEvidenceId] = useState<string | null>(
    initialEvidenceId ?? bundle.evidence[0]?.id ?? null
  );
  const [selectedDocId, setSelectedDocId] = useState<string | null>(
    bundle.documents[0]?.id ?? null
  );
  const [selectedClaimId, setSelectedClaimId] = useState<string | null>(
    bundle.claims[0]?.id ?? null
  );

  const { entities: bundleEntities, claims: bundleClaims } = bundle;

  // Build reverse lookup: evidenceId -> linked entities & claims
  const entitiesByEvidence = useMemo(() => {
    const map = new Map<string, typeof bundleEntities>();
    for (const ent of bundleEntities) {
      for (const evId of ent.evidence_ids) {
        const arr = map.get(evId) ?? [];
        arr.push(ent);
        map.set(evId, arr);
      }
    }
    return map;
  }, [bundleEntities]);

  const claimsByEvidence = useMemo(() => {
    const map = new Map<string, typeof bundleClaims>();
    for (const claim of bundleClaims) {
      for (const evId of claim.evidence_ids) {
        const arr = map.get(evId) ?? [];
        arr.push(claim);
        map.set(evId, arr);
      }
    }
    return map;
  }, [bundleClaims]);

  const filteredEvidence = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return bundle.evidence;
    return bundle.evidence.filter(
      (e) =>
        e.excerpt.toLowerCase().includes(q) ||
        e.provenance.source_name.toLowerCase().includes(q) ||
        e.id.toLowerCase().includes(q)
    );
  }, [bundle.evidence, query]);

  const filteredDocs = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return bundle.documents;
    return bundle.documents.filter(
      (d) =>
        d.title.toLowerCase().includes(q) ||
        d.source_name.toLowerCase().includes(q) ||
        d.raw_excerpt.toLowerCase().includes(q)
    );
  }, [bundle.documents, query]);

  const filteredClaims = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return bundle.claims;
    return bundle.claims.filter(
      (c) =>
        c.assertion.toLowerCase().includes(q) ||
        c.verification_status.toLowerCase().includes(q) ||
        c.epistemic_status.toLowerCase().includes(q)
    );
  }, [bundle.claims, query]);

  const activeEvidence =
    filteredEvidence.find((e) => e.id === selectedEvidenceId) ?? filteredEvidence[0] ?? null;
  const activeDoc =
    filteredDocs.find((d) => d.id === selectedDocId) ?? filteredDocs[0] ?? null;
  const activeClaim =
    filteredClaims.find((c) => c.id === selectedClaimId) ?? filteredClaims[0] ?? null;

  return (
    <div className="flex flex-col h-full bg-[#090D12] overflow-hidden">
      {/* Header & Tabs */}
      <div className="px-4 py-3 md:px-6 md:py-4 border-b border-slate-800 bg-[#0D131B] flex flex-wrap items-center justify-between gap-3 md:gap-4 shrink-0">
        <div>
          <h1 className="text-lg font-bold text-slate-100">Bukti, Dokumen &amp; Klaim</h1>
          <p className="text-xs text-slate-400 mt-0.5">
            Telusuri kutipan bukti sumber dan klik tautan entitas atau klaim untuk melompat ke graf.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <div className="flex items-center gap-1 p-1 bg-[#101721] border border-slate-800 rounded-lg">
            <button
              type="button"
              onClick={() => setTab('evidence')}
              className={`px-3 py-1 text-xs font-medium rounded-md whitespace-nowrap ${
                tab === 'evidence'
                  ? 'bg-[#182434] text-cyan-300'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              Unit Bukti ({filteredEvidence.length})
            </button>
            <button
              type="button"
              onClick={() => setTab('documents')}
              className={`px-3 py-1 text-xs font-medium rounded-md whitespace-nowrap ${
                tab === 'documents'
                  ? 'bg-[#182434] text-cyan-300'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              Dokumen ({filteredDocs.length})
            </button>
            <button
              type="button"
              onClick={() => setTab('claims')}
              className={`px-3 py-1 text-xs font-medium rounded-md whitespace-nowrap ${
                tab === 'claims'
                  ? 'bg-[#182434] text-cyan-300'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              Klaim ({filteredClaims.length})
            </button>
          </div>

          <div className="relative">
            <Search className="w-3.5 h-3.5 text-slate-500 absolute left-3 top-2" />
            <input
              aria-label="Cari bukti, dokumen, atau klaim"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Saring kutipan, sumber, klaim..."
              className="bg-[#101721] border border-slate-800 rounded-lg pl-8 pr-3 py-1.5 text-xs text-slate-100 w-full sm:w-64 focus:outline-none focus:border-cyan-500"
            />
          </div>
        </div>
      </div>

      {/* Split Table + Detail Inspector */}
      <div className="flex-1 min-h-0 flex flex-col md:flex-row overflow-hidden">
        {/* Left High-Density Table */}
        <div className="flex-1 min-w-0 min-h-0 overflow-auto">
          {tab === 'evidence' && (
            <table className="w-full min-w-[680px] text-left border-collapse text-xs">
              <thead className="sticky top-0 bg-[#0D131B] border-b border-slate-800 text-slate-400 z-10">
                <tr>
                  <th className="py-2.5 px-4 font-medium w-28">ID Bukti</th>
                  <th className="py-2.5 px-4 font-medium">Kutipan</th>
                  <th className="py-2.5 px-4 font-medium w-40">Sumber</th>
                  <th className="py-2.5 px-4 font-medium w-44">Tautan Graf</th>
                  <th className="py-2.5 px-4 font-medium w-36">Dikumpulkan</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/70">
                {filteredEvidence.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="py-8 px-4 text-center text-slate-500">
                      Tidak ada unit bukti yang cocok.
                    </td>
                  </tr>
                ) : (
                  filteredEvidence.map((ev) => {
                    const selected = activeEvidence?.id === ev.id;
                    const linkedEnts = entitiesByEvidence.get(ev.id) ?? [];
                    const linkedClaims = claimsByEvidence.get(ev.id) ?? [];
                    return (
                      <tr
                        key={ev.id}
                        onClick={() => setSelectedEvidenceId(ev.id)}
                        className={`cursor-pointer transition-colors ${
                          selected ? 'bg-[#142030]' : 'hover:bg-[#101721]'
                        }`}
                      >
                        <td className="py-3 px-4 align-top font-mono">
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              setSelectedEvidenceId(ev.id);
                              if (linkedEnts[0] && onFocusEntity) {
                                onFocusEntity(linkedEnts[0].id);
                              } else if (linkedClaims[0] && onFocusClaim) {
                                onFocusClaim(linkedClaims[0].id);
                              }
                            }}
                            title="Klik untuk membuka simpul terkait di Graf"
                            className="text-cyan-400 hover:text-cyan-300 hover:underline text-left"
                          >
                            {ev.id}
                          </button>
                        </td>
                        <td className="py-3 px-4 align-top text-slate-200 leading-relaxed">
                          <div className="line-clamp-2">{ev.excerpt}</div>
                        </td>
                        <td className="py-3 px-4 align-top text-slate-300">
                          {ev.provenance.source_name}
                        </td>
                        <td className="py-3 px-4 align-top">
                          <div className="flex flex-wrap gap-1">
                            {linkedEnts.slice(0, 2).map((ent) => (
                              <button
                                key={ent.id}
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  onFocusEntity?.(ent.id);
                                }}
                                className="inline-flex items-center gap-1 text-[11px] text-cyan-300 hover:underline truncate max-w-[150px]"
                              >
                                <Network className="w-3 h-3 shrink-0" />
                                <span className="truncate">{ent.display_name}</span>
                              </button>
                            ))}
                            {linkedEnts.length === 0 && linkedClaims[0] && (
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  onFocusClaim?.(linkedClaims[0].id);
                                }}
                                className="text-[11px] text-cyan-300 hover:underline"
                              >
                                Lihat klaim →
                              </button>
                            )}
                          </div>
                        </td>
                        <td className="py-3 px-4 align-top text-slate-400 tabular-nums whitespace-nowrap">
                          {formatTimestamp(ev.provenance.collected_at)}
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          )}

          {tab === 'documents' && (
            <table className="w-full min-w-[560px] text-left border-collapse text-xs">
              <thead className="sticky top-0 bg-[#0D131B] border-b border-slate-800 text-slate-400 z-10">
                <tr>
                  <th className="py-2.5 px-4 font-medium">Dokumen Sumber</th>
                  <th className="py-2.5 px-4 font-medium w-44">Sumber</th>
                  <th className="py-2.5 px-4 font-medium w-24">HTTP</th>
                  <th className="py-2.5 px-4 font-medium w-36">Dikumpulkan</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/70">
                {filteredDocs.map((doc) => {
                  const selected = activeDoc?.id === doc.id;
                  return (
                    <tr
                      key={doc.id}
                      onClick={() => setSelectedDocId(doc.id)}
                      className={`cursor-pointer transition-colors ${
                        selected ? 'bg-[#142030]' : 'hover:bg-[#101721]'
                      }`}
                    >
                      <td className="py-3 px-4 align-top">
                        <div className="flex items-center gap-2 font-medium text-slate-100">
                          <FileText className="w-3.5 h-3.5 text-teal-400 shrink-0" />
                          <span>{doc.title}</span>
                          {doc.injection_flagged && (
                            <span className="inline-flex items-center gap-1 text-[11px] text-amber-300">
                              <ShieldAlert className="w-3 h-3" />
                              <span>Injeksi diisolasi</span>
                            </span>
                          )}
                        </div>
                        <div className="text-[11px] text-slate-500 truncate max-w-xl mt-0.5">
                          {doc.canonical_url}
                        </div>
                      </td>
                      <td className="py-3 px-4 align-top text-slate-300">{doc.source_name}</td>
                      <td className="py-3 px-4 align-top font-mono tabular-nums text-slate-400">
                        {doc.collection_metadata.http_status ?? '-'}
                      </td>
                      <td className="py-3 px-4 align-top text-slate-400 tabular-nums whitespace-nowrap">
                        {formatTimestamp(doc.collected_at)}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}

          {tab === 'claims' && (
            <table className="w-full min-w-[600px] text-left border-collapse text-xs">
              <thead className="sticky top-0 bg-[#0D131B] border-b border-slate-800 text-slate-400 z-10">
                <tr>
                  <th className="py-2.5 px-4 font-medium w-36">Status Epistemik</th>
                  <th className="py-2.5 px-4 font-medium">Pernyataan Klaim</th>
                  <th className="py-2.5 px-4 font-medium w-44">Verifikasi Audit</th>
                  <th className="py-2.5 px-4 font-medium w-24 text-right">Keyakinan</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/70">
                {filteredClaims.map((claim) => {
                  const selected = activeClaim?.id === claim.id;
                  return (
                    <tr
                      key={claim.id}
                      onClick={() => setSelectedClaimId(claim.id)}
                      className={`cursor-pointer transition-colors ${
                        selected ? 'bg-[#142030]' : 'hover:bg-[#101721]'
                      }`}
                    >
                      <td className="py-3 px-4 align-top">
                        <EpistemicLabelText label={claim.epistemic_status} />
                      </td>
                      <td className="py-3 px-4 align-top text-slate-100 leading-relaxed">
                        {claim.assertion}
                      </td>
                      <td className="py-3 px-4 align-top">
                        <VerificationStatusText status={claim.verification_status} />
                      </td>
                      <td className="py-3 px-4 align-top text-right font-mono tabular-nums text-slate-200">
                        {Math.round(claim.confidence * 100)}%
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </div>

        {/* Right Detail Inspector Pane */}
        <aside className="w-full md:w-88 shrink-0 border-t md:border-t-0 md:border-l border-slate-800 bg-[#0D131B] p-4 overflow-y-auto space-y-4 max-h-[42vh] md:max-h-none">
          {tab === 'evidence' && activeEvidence && (
            <>
              <div className="flex items-center justify-between gap-2">
                <span className="font-mono text-xs text-cyan-400">{activeEvidence.id}</span>
                {activeEvidence.provenance.source_url.startsWith('http') && (
                  <a
                    href={activeEvidence.provenance.source_url}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1 text-xs text-cyan-400 hover:underline"
                  >
                    <span>Buka sumber</span>
                    <ExternalLink className="w-3.5 h-3.5" />
                  </a>
                )}
              </div>

              <p className="text-sm text-slate-100 leading-relaxed">{activeEvidence.excerpt}</p>

              <div className="divide-y divide-slate-800/80 border-t border-b border-slate-800 text-xs">
                <div className="py-2 flex justify-between gap-2">
                  <span className="text-slate-400">Sumber</span>
                  <span className="text-slate-200">{activeEvidence.provenance.source_name}</span>
                </div>
                <div className="py-2 flex justify-between gap-2">
                  <span className="text-slate-400">Dikumpulkan</span>
                  <span className="text-slate-200 tabular-nums">
                    {formatTimestamp(activeEvidence.provenance.collected_at)}
                  </span>
                </div>
                <div className="py-2 flex justify-between gap-2">
                  <span className="text-slate-400">Lokasi sumber</span>
                  <span className="text-slate-300 font-mono text-[11px]">
                    {activeEvidence.location_in_source}
                  </span>
                </div>
                <div className="py-2 flex justify-between gap-2">
                  <span className="text-slate-400">Hash SHA-256</span>
                  <span className="text-slate-300 font-mono text-[11px]">
                    {activeEvidence.provenance.content_hash.slice(0, 16)}…
                  </span>
                </div>
              </div>

              {/* Cross-links to Graph Entities & Claims */}
              <div className="space-y-2">
                <div className="text-xs font-semibold text-slate-300">
                  Entitas Terhubung ({(entitiesByEvidence.get(activeEvidence.id) ?? []).length})
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {(entitiesByEvidence.get(activeEvidence.id) ?? []).map((ent) => {
                    const meta = getEntityMeta(ent.entity_type);
                    return (
                      <button
                        key={ent.id}
                        type="button"
                        onClick={() => onFocusEntity?.(ent.id)}
                        className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-[#131C28] hover:bg-[#192536] border border-slate-800 text-xs text-slate-200"
                      >
                        <span
                          className="w-2 h-2 rounded-full shrink-0"
                          style={{ backgroundColor: meta.hex }}
                        />
                        <span>{ent.display_name}</span>
                      </button>
                    );
                  })}
                </div>
              </div>

              {(claimsByEvidence.get(activeEvidence.id) ?? []).length > 0 && (
                <div className="space-y-2 pt-2 border-t border-slate-800">
                  <div className="text-xs font-semibold text-slate-300">Klaim Terhubung</div>
                  <div className="space-y-1.5">
                    {(claimsByEvidence.get(activeEvidence.id) ?? []).map((cl) => (
                      <button
                        key={cl.id}
                        type="button"
                        onClick={() => onFocusClaim?.(cl.id)}
                        className="w-full text-left p-2.5 rounded-md bg-[#111924] hover:bg-[#172231] border border-slate-800 text-xs text-slate-200 space-y-1"
                      >
                        <EpistemicLabelText label={cl.epistemic_status} />
                        <div className="line-clamp-2">{cl.assertion}</div>
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </>
          )}

          {tab === 'documents' && activeDoc && (
            <>
              <div className="text-sm font-semibold text-slate-100">{activeDoc.title}</div>
              <p className="text-xs text-slate-200 leading-relaxed">{activeDoc.raw_excerpt}</p>
              <div className="divide-y divide-slate-800/80 border-t border-b border-slate-800 text-xs">
                <div className="py-2 flex justify-between gap-2">
                  <span className="text-slate-400">Sumber</span>
                  <span className="text-slate-200">{activeDoc.source_name}</span>
                </div>
                <div className="py-2 flex justify-between gap-2">
                  <span className="text-slate-400">Dikumpulkan</span>
                  <span className="text-slate-200 tabular-nums">
                    {formatTimestamp(activeDoc.collected_at)}
                  </span>
                </div>
                <div className="py-2 flex justify-between gap-2">
                  <span className="text-slate-400">Bahasa</span>
                  <span className="text-slate-300 uppercase">{activeDoc.language}</span>
                </div>
                <div className="py-2 flex justify-between gap-2">
                  <span className="text-slate-400">Hash konten</span>
                  <span className="text-slate-300 font-mono text-[11px]">
                    {activeDoc.content_hash.slice(0, 16)}…
                  </span>
                </div>
              </div>
            </>
          )}

          {tab === 'claims' && activeClaim && (
            <>
              <div className="flex flex-wrap items-center gap-2">
                <EpistemicLabelText label={activeClaim.epistemic_status} />
                <VerificationStatusText status={activeClaim.verification_status} />
              </div>
              <p className="text-sm text-slate-100 leading-relaxed">{activeClaim.assertion}</p>
              {activeClaim.auditor_notes && (
                <div className="text-xs text-slate-300 border-t border-slate-800 pt-3">
                  <span className="text-amber-300 font-medium">Catatan Auditor: </span>
                  {activeClaim.auditor_notes}
                </div>
              )}
              {onFocusClaim && (
                <button
                  type="button"
                  onClick={() => onFocusClaim(activeClaim.id)}
                  className="w-full py-2 px-3 rounded-md bg-cyan-600 hover:bg-cyan-500 text-xs font-semibold text-white"
                >
                  Buka di Ruang Kerja Graf
                </button>
              )}
            </>
          )}
        </aside>
      </div>
    </div>
  );
}
