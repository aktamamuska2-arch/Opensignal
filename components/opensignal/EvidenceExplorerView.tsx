'use client';

import React, { useMemo, useState } from 'react';
import { ExternalLink, FileText, Search, ShieldAlert } from 'lucide-react';
import { EpistemicLabelText } from './StatusBadge';
import type { InvestigationBundle } from '@/lib/db/types';

export function EvidenceExplorerView({ bundle }: { bundle: InvestigationBundle }) {
  const [tab, setTab] = useState<'evidence' | 'documents' | 'claims'>('evidence');
  const [query, setQuery] = useState('');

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
        c.verification_status.toLowerCase().includes(q)
    );
  }, [bundle.claims, query]);

  return (
    <div className="p-6 max-w-7xl mx-auto space-y-5 h-full overflow-y-auto">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-bold text-slate-100">Penjelajah Bukti & Provenans</h1>
          <p className="text-xs text-slate-400 mt-0.5">
            Dokumen sumber asli disimpan terpisah dari interpretasi AI agar setiap temuan dapat ditelusuri ke asal pengumpulannya.
          </p>
        </div>

        <div className="relative">
          <Search className="w-3.5 h-3.5 text-slate-500 absolute left-3 top-2.5" />
          <input
            aria-label="Cari bukti atau dokumen"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Cari kutipan, hash, sumber, atau klaim..."
            className="bg-[#101721] border border-slate-800 rounded-lg pl-8 pr-3 py-1.5 text-xs text-slate-100 w-72 focus:outline-none focus:border-cyan-500"
          />
        </div>
      </div>

      <div className="flex items-center gap-1 p-1 bg-[#101721] border border-slate-800 rounded-lg w-fit">
        <button
          type="button"
          onClick={() => setTab('evidence')}
          className={`px-3 py-1.5 text-xs font-medium rounded-md whitespace-nowrap ${
            tab === 'evidence' ? 'bg-[#182434] text-cyan-300' : 'text-slate-400 hover:text-slate-200'
          }`}
        >
          Unit Bukti ({filteredEvidence.length})
        </button>
        <button
          type="button"
          onClick={() => setTab('documents')}
          className={`px-3 py-1.5 text-xs font-medium rounded-md whitespace-nowrap ${
            tab === 'documents' ? 'bg-[#182434] text-cyan-300' : 'text-slate-400 hover:text-slate-200'
          }`}
        >
          Dokumen Sumber Asli ({filteredDocs.length})
        </button>
        <button
          type="button"
          onClick={() => setTab('claims')}
          className={`px-3 py-1.5 text-xs font-medium rounded-md whitespace-nowrap ${
            tab === 'claims' ? 'bg-[#182434] text-cyan-300' : 'text-slate-400 hover:text-slate-200'
          }`}
        >
          Klaim & Status Audit ({filteredClaims.length})
        </button>
      </div>

      {tab === 'evidence' && (
        <div className="space-y-3">
          {filteredEvidence.length === 0 ? (
            <div className="p-8 text-center border border-slate-800 rounded-xl bg-[#101721] text-xs text-slate-400">
              Belum ada unit bukti tersimpan untuk filter ini.
            </div>
          ) : (
            filteredEvidence.map((ev) => (
              <div
                key={ev.id}
                className="p-4 rounded-xl border border-slate-800 bg-[#101721] space-y-2"
              >
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                  <div className="flex items-center gap-2">
                    <span className="font-mono text-cyan-400">{ev.id}</span>
                    <span className="text-slate-500">·</span>
                    <span className="font-medium text-slate-200">{ev.provenance.source_name}</span>
                    <span className="text-slate-500">·</span>
                    <span className="font-mono text-[11px] text-slate-400">
                      {ev.provenance.collected_at}
                    </span>
                  </div>
                  {ev.provenance.source_url.startsWith('http') && (
                    <a
                      href={ev.provenance.source_url}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-1 text-cyan-400 hover:underline"
                    >
                      <span>Tautan Sumber</span>
                      <ExternalLink className="w-3.5 h-3.5" />
                    </a>
                  )}
                </div>
                <p className="text-sm text-slate-200 leading-relaxed bg-[#0A0F15] border border-slate-800/80 rounded p-3">
                  {ev.excerpt}
                </p>
                <div className="text-[11px] font-mono text-slate-500 flex flex-wrap gap-4">
                  <span>Dokumen: {ev.document_id}</span>
                  <span>Lokasi: {ev.location_in_source}</span>
                  <span>SHA-256: {ev.provenance.content_hash.slice(0, 20)}...</span>
                </div>
              </div>
            ))
          )}
        </div>
      )}

      {tab === 'documents' && (
        <div className="space-y-3">
          {filteredDocs.map((doc) => (
            <div
              key={doc.id}
              className="p-4 rounded-xl border border-slate-800 bg-[#101721] space-y-2"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 min-w-0">
                  <FileText className="w-4 h-4 text-teal-400 shrink-0" />
                  <span className="text-sm font-semibold text-slate-100 truncate">
                    {doc.title}
                  </span>
                </div>
                <div className="flex items-center gap-2 text-[11px] font-mono">
                  {doc.injection_flagged && (
                    <span className="inline-flex items-center gap-1 text-amber-300 border border-amber-800 bg-amber-950/40 px-2 py-0.5 rounded">
                      <ShieldAlert className="w-3 h-3" />
                      <span>Pola Injeksi Diisolasi</span>
                    </span>
                  )}
                  <span className="text-slate-400">HTTP {doc.collection_metadata.http_status ?? '-'}</span>
                  <span className="text-slate-500">{doc.language}</span>
                </div>
              </div>
              <p className="text-xs text-slate-300 leading-relaxed">{doc.raw_excerpt}</p>
              <div className="text-[11px] font-mono text-slate-500 flex flex-wrap gap-4">
                <span>Sumber: {doc.source_name}</span>
                <span>Dikumpulkan: {doc.collected_at}</span>
                <span>Hash: {doc.content_hash.slice(0, 16)}</span>
                <span className="truncate max-w-md">{doc.canonical_url}</span>
              </div>
            </div>
          ))}
        </div>
      )}

      {tab === 'claims' && (
        <div className="space-y-3">
          {filteredClaims.map((c) => (
            <div
              key={c.id}
              className="p-4 rounded-xl border border-slate-800 bg-[#101721] space-y-2"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <EpistemicLabelText label={c.epistemic_status} />
                  <span className="text-xs font-mono text-cyan-300">
                    {c.verification_status}
                  </span>
                </div>
                <span className="text-xs font-mono tabular-nums text-slate-400">
                  Keyakinan: {Math.round(c.confidence * 100)}% · Bukti: {c.evidence_ids.length}
                </span>
              </div>
              <p className="text-sm text-slate-100">{c.assertion}</p>
              {c.auditor_notes && (
                <div className="text-xs text-slate-300 bg-[#0A0F15] border border-slate-800 rounded p-2.5">
                  <span className="text-amber-300 font-medium">Catatan Auditor: </span>
                  {c.auditor_notes}
                </div>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
