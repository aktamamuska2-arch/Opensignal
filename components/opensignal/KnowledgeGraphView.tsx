'use client';

import React, { useMemo, useState } from 'react';
import {
  Download,
  ExternalLink,
  Focus,
  RotateCcw,
  Search,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { useAuth } from './AuthContext';
import { EpistemicLabelText } from './StatusBadge';
import type { InvestigationBundle } from '@/lib/db/types';
import type {
  EntityRecord,
  RelationshipEpistemicStatus,
  RelationshipRecord,
} from '@/lib/opensignal/types';

export function KnowledgeGraphView({ bundle }: { bundle: InvestigationBundle }) {
  const { downloadAuthenticatedFile } = useAuth();
  const [exportingFormat, setExportingFormat] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [entityTypeFilter, setEntityTypeFilter] = useState<string>('ALL');
  const [minConfidence, setMinConfidence] = useState<number>(0);
  const [visibleStatuses, setVisibleStatuses] = useState<Record<RelationshipEpistemicStatus, boolean>>({
    DIRECTLY_OBSERVED: true,
    SOURCE_REPORTED: true,
    INFERRED: true,
    DISPUTED: true,
  });

  const [selectedEntityId, setSelectedEntityId] = useState<string | null>(
    bundle.entities[0]?.id ?? null
  );
  const [selectedRelId, setSelectedRelId] = useState<string | null>(null);
  const [isolatedNodeId, setIsolatedNodeId] = useState<string | null>(null);
  const [zoom, setZoom] = useState(1);

  const entityTypes = useMemo(() => {
    const set = new Set(bundle.entities.map((e) => e.entity_type));
    return ['ALL', ...Array.from(set)];
  }, [bundle.entities]);

  const filteredRelationships = useMemo(() => {
    return bundle.relationships.filter((r) => {
      if (!visibleStatuses[r.status]) return false;
      if (r.confidence < minConfidence) return false;
      if (isolatedNodeId) {
        return r.source_entity_id === isolatedNodeId || r.target_entity_id === isolatedNodeId;
      }
      return true;
    });
  }, [bundle.relationships, visibleStatuses, minConfidence, isolatedNodeId]);

  const filteredEntities = useMemo(() => {
    const q = search.trim().toLowerCase();
    const connectedIds = new Set<string>();
    if (isolatedNodeId) {
      connectedIds.add(isolatedNodeId);
      for (const r of filteredRelationships) {
        connectedIds.add(r.source_entity_id);
        connectedIds.add(r.target_entity_id);
      }
    }

    return bundle.entities.filter((e) => {
      if (isolatedNodeId && !connectedIds.has(e.id)) return false;
      if (entityTypeFilter !== 'ALL' && e.entity_type !== entityTypeFilter) return false;
      if (
        q &&
        !e.display_name.toLowerCase().includes(q) &&
        !e.canonical_value.toLowerCase().includes(q) &&
        !e.entity_type.toLowerCase().includes(q)
      ) {
        return false;
      }
      return true;
    });
  }, [bundle.entities, entityTypeFilter, search, isolatedNodeId, filteredRelationships]);

  // Deterministic circular/force-balanced positions in 800x520 SVG coordinate space
  const nodePositions = useMemo(() => {
    const map = new Map<string, { x: number; y: number }>();
    const cx = 420;
    const cy = 260;
    const count = filteredEntities.length;
    filteredEntities.forEach((ent, idx) => {
      if (isolatedNodeId && ent.id === isolatedNodeId) {
        map.set(ent.id, { x: cx, y: cy });
        return;
      }
      const angle = (idx / Math.max(1, count)) * Math.PI * 2 - Math.PI / 2;
      const rx = count <= 4 ? 170 : 250;
      const ry = count <= 4 ? 130 : 185;
      map.set(ent.id, {
        x: cx + Math.cos(angle) * rx,
        y: cy + Math.sin(angle) * ry,
      });
    });
    return map;
  }, [filteredEntities, isolatedNodeId]);

  const visibleEntityIds = useMemo(
    () => new Set(filteredEntities.map((e) => e.id)),
    [filteredEntities]
  );

  const visibleEdges = useMemo(
    () =>
      filteredRelationships.filter(
        (r) => visibleEntityIds.has(r.source_entity_id) && visibleEntityIds.has(r.target_entity_id)
      ),
    [filteredRelationships, visibleEntityIds]
  );

  const selectedEntity: EntityRecord | null =
    bundle.entities.find((e) => e.id === selectedEntityId) ?? null;

  const selectedRel: RelationshipRecord | null =
    bundle.relationships.find((r) => r.id === selectedRelId) ?? null;

  const entityNeighbors = useMemo(() => {
    if (!selectedEntity) return [];
    const rels = bundle.relationships.filter(
      (r) => r.source_entity_id === selectedEntity.id || r.target_entity_id === selectedEntity.id
    );
    return rels.map((r) => {
      const otherId =
        r.source_entity_id === selectedEntity.id ? r.target_entity_id : r.source_entity_id;
      const other = bundle.entities.find((e) => e.id === otherId);
      return { rel: r, neighbor: other };
    });
  }, [selectedEntity, bundle.relationships, bundle.entities]);

  const activeEvidenceIds = useMemo(() => {
    if (selectedRel) return selectedRel.evidence_ids;
    if (selectedEntity) return selectedEntity.evidence_ids;
    return [];
  }, [selectedRel, selectedEntity]);

  const linkedEvidence = useMemo(
    () => bundle.evidence.filter((e) => activeEvidenceIds.includes(e.id)),
    [bundle.evidence, activeEvidenceIds]
  );

  const entityColor = (type: string) => {
    if (type === 'DOMAIN') return '#14B8A6';
    if (type === 'IP_ADDRESS' || type === 'ASN') return '#06B6D4';
    if (type === 'VULNERABILITY') return '#F43F5E';
    if (type === 'ORGANIZATION' || type === 'COMPANY' || type === 'PUBLIC_INSTITUTION')
      return '#8B5CF6';
    return '#38BDF8';
  };

  const edgeStrokeStyle = (status: RelationshipEpistemicStatus) => {
    if (status === 'DIRECTLY_OBSERVED') return { stroke: '#14B8A6', dash: undefined };
    if (status === 'SOURCE_REPORTED') return { stroke: '#38BDF8', dash: undefined };
    if (status === 'INFERRED') return { stroke: '#D97706', dash: '6 4' };
    return { stroke: '#F43F5E', dash: '2 4' };
  };

  return (
    <div className="flex flex-col h-full bg-[#090D12]">
      {/* Filter & Export Bar */}
      <div className="px-4 py-2.5 border-b border-slate-800 bg-[#0E141C] flex flex-wrap items-center justify-between gap-3 shrink-0">
        <div className="flex flex-wrap items-center gap-2.5">
          <div className="relative">
            <Search className="w-3.5 h-3.5 text-slate-500 absolute left-2.5 top-2" />
            <input
              aria-label="Cari simpul entitas"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Cari domain, IP, ASN, organisasi..."
              className="bg-[#141D28] border border-slate-800 rounded pl-8 pr-3 py-1 text-xs text-slate-100 w-56 focus:outline-none focus:border-cyan-500"
            />
          </div>

          <select
            aria-label="Filter tipe entitas"
            value={entityTypeFilter}
            onChange={(e) => setEntityTypeFilter(e.target.value)}
            className="bg-[#141D28] border border-slate-800 rounded px-2.5 py-1 text-xs text-slate-200"
          >
            {entityTypes.map((t) => (
              <option key={t} value={t}>
                {t === 'ALL' ? 'Semua Tipe Entitas' : t}
              </option>
            ))}
          </select>

          <label className="flex items-center gap-2 text-xs text-slate-400">
            <span>Min. Keyakinan:</span>
            <input
              type="range"
              min={0}
              max={1}
              step={0.1}
              value={minConfidence}
              onChange={(e) => setMinConfidence(Number(e.target.value))}
              className="w-20 accent-cyan-500"
            />
            <span className="font-mono tabular-nums text-slate-200">
              {Math.round(minConfidence * 100)}%
            </span>
          </label>

          <div className="flex items-center gap-1">
            {(
              [
                ['DIRECTLY_OBSERVED', 'Teramati'],
                ['SOURCE_REPORTED', 'Dilaporkan'],
                ['INFERRED', 'Inferensi'],
                ['DISPUTED', 'Disengketakan'],
              ] as Array<[RelationshipEpistemicStatus, string]>
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                onClick={() =>
                  setVisibleStatuses((prev) => ({ ...prev, [key]: !prev[key] }))
                }
                className={`px-2 py-1 text-[11px] rounded border transition-colors whitespace-nowrap ${
                  visibleStatuses[key]
                    ? 'border-cyan-800 bg-cyan-950/40 text-cyan-200'
                    : 'border-slate-800 bg-[#141D28] text-slate-500'
                }`}
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        <div className="flex items-center gap-1.5">
          {isolatedNodeId && (
            <button
              type="button"
              onClick={() => setIsolatedNodeId(null)}
              className="inline-flex items-center gap-1 px-2.5 py-1 text-xs rounded border border-amber-800/70 bg-amber-950/30 text-amber-300"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              <span>Reset Subgraf</span>
            </button>
          )}
          {(
            [
              ['graph_json', 'JSON', 'json'],
              ['csv', 'CSV', 'csv'],
              ['graphml', 'GraphML', 'graphml'],
            ] as const
          ).map(([fmt, label, ext]) => (
            <button
              key={fmt}
              type="button"
              disabled={exportingFormat !== null}
              onClick={async () => {
                setExportingFormat(fmt);
                try {
                  await downloadAuthenticatedFile(
                    `/api/investigations/${bundle.investigation.id}/export?format=${fmt}`,
                    `opensignal-graph-${bundle.investigation.id}.${ext}`
                  );
                } finally {
                  setExportingFormat(null);
                }
              }}
              className="inline-flex items-center gap-1 px-2.5 py-1 text-xs rounded border border-slate-800 bg-[#141D28] text-slate-300 hover:text-white disabled:opacity-50"
            >
              <Download className="w-3.5 h-3.5" />
              <span>{exportingFormat === fmt ? '...' : label}</span>
            </button>
          ))}
        </div>
      </div>

      {/* Main Split: Entity List + Graph Canvas + Right Inspector */}
      <div className="flex-1 min-h-0 flex overflow-hidden">
        {/* Entity Sidebar */}
        <aside className="w-60 border-r border-slate-800 bg-[#0D131B] flex flex-col min-h-0 shrink-0">
          <div className="px-3 py-2 border-b border-slate-800 flex items-center justify-between text-xs">
            <span className="font-semibold text-slate-200">Entitas</span>
            <span className="font-mono tabular-nums text-slate-400">
              {filteredEntities.length} simpul
            </span>
          </div>
          <div className="flex-1 overflow-y-auto p-2 space-y-1">
            {filteredEntities.length === 0 ? (
              <div className="p-3 text-xs text-slate-500">
                Tidak ada entitas yang cocok dengan filter saat ini.
              </div>
            ) : (
              filteredEntities.map((ent) => (
                <button
                  key={ent.id}
                  type="button"
                  onClick={() => {
                    setSelectedEntityId(ent.id);
                    setSelectedRelId(null);
                  }}
                  className={`w-full text-left px-2.5 py-2 rounded border transition-colors flex items-center justify-between gap-2 ${
                    selectedEntityId === ent.id
                      ? 'border-cyan-600/80 bg-[#15202E]'
                      : 'border-transparent hover:bg-[#131B25]'
                  }`}
                >
                  <span className="text-xs text-slate-100 truncate">
                    {ent.display_name}
                  </span>
                  <span className="text-[10px] font-mono text-slate-400 shrink-0">
                    {ent.entity_type}
                  </span>
                </button>
              ))
            )}
          </div>
        </aside>

        {/* Center Graph Visualization */}
        <div
          className="flex-1 relative bg-[#090D12] overflow-hidden"
          data-testid="knowledge-graph-canvas"
        >
          <div className="absolute top-3 right-3 z-10 flex items-center gap-1 bg-[#111822] border border-slate-800 rounded p-1">
            <button
              type="button"
              aria-label="Perbesar Graf"
              onClick={() => setZoom((z) => Math.min(1.8, Number((z + 0.15).toFixed(2))))}
              className="p-1.5 text-slate-300 hover:text-white"
            >
              <ZoomIn className="w-3.5 h-3.5" />
            </button>
            <span className="text-[11px] font-mono tabular-nums text-slate-400 px-1">
              {Math.round(zoom * 100)}%
            </span>
            <button
              type="button"
              aria-label="Perkecil Graf"
              onClick={() => setZoom((z) => Math.max(0.5, Number((z - 0.15).toFixed(2))))}
              className="p-1.5 text-slate-300 hover:text-white"
            >
              <ZoomOut className="w-3.5 h-3.5" />
            </button>
          </div>

          {filteredEntities.length === 0 ? (
            <div className="h-full flex flex-col items-center justify-center text-center p-8">
              <div className="text-sm font-semibold text-slate-200">
                Belum Ada Entitas di Grafik Pengetahuan
              </div>
              <p className="text-xs text-slate-400 mt-1 max-w-md">
                Jalankan konektor akuisisi dan normalisasi bukti di Ruang Kerja Investigasi atau Pusat Kontrol Agen untuk mengekstrak entitas dan relasi.
              </p>
            </div>
          ) : (
            <svg
              viewBox="0 0 840 520"
              className="w-full h-full select-none"
              style={{ transform: `scale(${zoom})`, transformOrigin: 'center center' }}
            >
              <defs>
                <marker
                  id="os-arrow"
                  viewBox="0 0 10 10"
                  refX="22"
                  refY="5"
                  markerWidth="6"
                  markerHeight="6"
                  orient="auto-start-reverse"
                >
                  <path d="M 0 1 L 10 5 L 0 9 z" fill="#475569" />
                </marker>
              </defs>

              {visibleEdges.map((rel) => {
                const p1 = nodePositions.get(rel.source_entity_id);
                const p2 = nodePositions.get(rel.target_entity_id);
                if (!p1 || !p2) return null;
                const style = edgeStrokeStyle(rel.status);
                const isSelected = selectedRelId === rel.id;
                const midX = (p1.x + p2.x) / 2;
                const midY = (p1.y + p2.y) / 2;

                return (
                  <g
                    key={rel.id}
                    className="cursor-pointer"
                    onClick={() => setSelectedRelId(rel.id)}
                  >
                    <line
                      x1={p1.x}
                      y1={p1.y}
                      x2={p2.x}
                      y2={p2.y}
                      stroke={isSelected ? '#22D3EE' : style.stroke}
                      strokeWidth={isSelected ? 3 : 1.75}
                      strokeDasharray={style.dash}
                      strokeOpacity={0.85}
                      markerEnd="url(#os-arrow)"
                    />
                    <rect
                      x={midX - 78}
                      y={midY - 10}
                      width={156}
                      height={18}
                      rx={4}
                      fill="#0E141B"
                      stroke={isSelected ? '#22D3EE' : '#1E293B'}
                    />
                    <text
                      x={midX}
                      y={midY + 3}
                      textAnchor="middle"
                      fill="#CBD5E1"
                      fontSize="9"
                      fontFamily="monospace"
                    >
                      {rel.relationship_type.slice(0, 24)}
                    </text>
                  </g>
                );
              })}

              {filteredEntities.map((ent) => {
                const pos = nodePositions.get(ent.id);
                if (!pos) return null;
                const isSelected = selectedEntityId === ent.id;
                const color = entityColor(ent.entity_type);

                return (
                  <g
                    key={ent.id}
                    className="cursor-pointer"
                    onClick={() => {
                      setSelectedEntityId(ent.id);
                      setSelectedRelId(null);
                    }}
                  >
                    {isSelected && (
                      <circle
                        cx={pos.x}
                        cy={pos.y}
                        r={27}
                        fill="none"
                        stroke="#22D3EE"
                        strokeWidth={1.5}
                        strokeOpacity={0.7}
                      />
                    )}
                    <circle
                      cx={pos.x}
                      cy={pos.y}
                      r={20}
                      fill="#111822"
                      stroke={color}
                      strokeWidth={2.5}
                    />
                    <text
                      x={pos.x}
                      y={pos.y + 3}
                      textAnchor="middle"
                      fill="#F1F5F9"
                      fontSize="9"
                      fontFamily="monospace"
                      fontWeight="600"
                    >
                      {ent.entity_type.slice(0, 4)}
                    </text>
                    <text
                      x={pos.x}
                      y={pos.y + 35}
                      textAnchor="middle"
                      fill="#E2E8F0"
                      fontSize="11"
                      fontWeight="500"
                    >
                      {ent.display_name.slice(0, 28)}
                    </text>
                  </g>
                );
              })}
            </svg>
          )}
        </div>

        {/* Right Inspector Panel (with radial neighbor preview & evidence provenance) */}
        <aside className="w-72 lg:w-80 border-l border-slate-800 bg-[#0D131B] flex flex-col min-h-0 shrink-0">
          <div className="px-3.5 py-2.5 border-b border-slate-800 flex items-center justify-between">
            <span className="text-xs font-semibold text-slate-200">
              {selectedRel ? 'Detail Relasi & Bukti' : 'Inspektor Entitas'}
            </span>
            {selectedEntity && !selectedRel && (
              <button
                type="button"
                onClick={() =>
                  setIsolatedNodeId((cur) =>
                    cur === selectedEntity.id ? null : selectedEntity.id
                  )
                }
                className="inline-flex items-center gap-1 text-[11px] text-cyan-400 hover:text-cyan-300"
              >
                <Focus className="w-3.5 h-3.5" />
                <span>{isolatedNodeId === selectedEntity.id ? 'Tampilkan Semua' : 'Isolasi Subgraf'}</span>
              </button>
            )}
          </div>

          <div className="flex-1 overflow-y-auto p-3.5 space-y-4">
            {selectedRel ? (
              <div className="space-y-3">
                <div className="text-xs font-mono text-cyan-300 break-all">
                  {selectedRel.relationship_type}
                </div>
                <div className="flex items-center gap-2">
                  <EpistemicLabelText label={selectedRel.epistemic_status} />
                  <span className="text-[11px] font-mono text-slate-400">
                    {selectedRel.status} · {Math.round(selectedRel.confidence * 100)}%
                  </span>
                </div>
                <div className="text-xs text-slate-400 space-y-1 bg-[#111822] border border-slate-800 rounded p-2.5">
                  <div>Sumber: {selectedRel.source_name}</div>
                  <div className="font-mono text-[11px]">
                    Observasi: {selectedRel.observation_timestamp}
                  </div>
                </div>
              </div>
            ) : selectedEntity ? (
              <>
                <div>
                  <div className="text-sm font-semibold text-slate-100 break-all">
                    {selectedEntity.display_name}
                  </div>
                  <div className="text-[11px] font-mono text-slate-400 mt-0.5">
                    {selectedEntity.entity_type} · {selectedEntity.canonical_value}
                  </div>
                </div>

                {/* Properties Table */}
                <div className="border border-slate-800 rounded bg-[#101620] divide-y divide-slate-800/70 text-xs">
                  <div className="px-2.5 py-1.5 flex justify-between gap-2">
                    <span className="text-slate-400">first_seen</span>
                    <span className="font-mono text-slate-200 text-[11px]">
                      {selectedEntity.first_seen.slice(0, 10)}
                    </span>
                  </div>
                  <div className="px-2.5 py-1.5 flex justify-between gap-2">
                    <span className="text-slate-400">last_seen</span>
                    <span className="font-mono text-slate-200 text-[11px]">
                      {selectedEntity.last_seen.slice(0, 10)}
                    </span>
                  </div>
                  {Object.entries(selectedEntity.properties).map(([k, v]) => (
                    <div key={k} className="px-2.5 py-1.5 flex justify-between gap-2">
                      <span className="text-slate-400">{k}</span>
                      <span className="font-mono text-slate-200 text-[11px] truncate">
                        {String(v)}
                      </span>
                    </div>
                  ))}
                </div>

                {/* Radial Neighbor Preview */}
                <div className="border border-slate-800 rounded bg-[#0A0F15] p-2.5">
                  <div className="text-[11px] font-semibold text-slate-300 mb-1.5 tabular-nums">
                    {entityNeighbors.length} entitas tetangga
                  </div>
                  <svg viewBox="0 0 220 140" className="w-full h-32">
                    {entityNeighbors.map((item, idx) => {
                      const angle =
                        (idx / Math.max(1, entityNeighbors.length)) * Math.PI * 2;
                      const nx = 110 + Math.cos(angle) * 48;
                      const ny = 70 + Math.sin(angle) * 44;
                      return (
                        <g key={item.rel.id}>
                          <line
                            x1={110}
                            y1={70}
                            x2={nx}
                            y2={ny}
                            stroke="#334155"
                            strokeWidth={1.2}
                          />
                          <circle cx={nx} cy={ny} r={6} fill="#14B8A6" />
                        </g>
                      );
                    })}
                    <circle cx={110} cy={70} r={10} fill="#06B6D4" />
                  </svg>

                  <div className="space-y-1 mt-2">
                    {entityNeighbors.map(({ rel, neighbor }) => (
                      <button
                        key={rel.id}
                        type="button"
                        onClick={() => setSelectedRelId(rel.id)}
                        className="w-full text-left px-2 py-1 rounded bg-[#111822] hover:bg-[#172130] border border-slate-800 text-[11px] flex items-center justify-between gap-1.5"
                      >
                        <span className="text-slate-300 truncate">
                          {rel.relationship_type}
                        </span>
                        <span className="font-mono text-cyan-300 truncate">
                          {neighbor?.display_name || '-'}
                        </span>
                      </button>
                    ))}
                  </div>
                </div>
              </>
            ) : (
              <div className="text-xs text-slate-500">
                Pilih simpul atau garis relasi pada graf untuk memeriksa bukti pendukung.
              </div>
            )}

            {/* Provenance Evidence Drawer */}
            <div className="space-y-2 pt-2 border-t border-slate-800">
              <div className="text-xs font-semibold text-slate-200">
                Bukti Sumber Terhubung ({linkedEvidence.length})
              </div>
              {linkedEvidence.length === 0 ? (
                <div className="text-xs text-slate-500">
                  Tidak ada bukti terlampir pada item ini.
                </div>
              ) : (
                linkedEvidence.map((ev) => (
                  <div
                    key={ev.id}
                    className="p-2.5 rounded border border-slate-800 bg-[#101620] space-y-1.5"
                  >
                    <div className="flex items-center justify-between gap-2 text-[11px]">
                      <span className="font-mono text-cyan-400">{ev.id}</span>
                      <span className="text-slate-400 truncate">
                        {ev.provenance.source_name}
                      </span>
                    </div>
                    <p className="text-xs text-slate-200 leading-relaxed">{ev.excerpt}</p>
                    <div className="flex items-center justify-between text-[10px] font-mono text-slate-500">
                      <span className="truncate max-w-[160px]">
                        hash: {ev.provenance.content_hash.slice(0, 12)}
                      </span>
                      {ev.provenance.source_url.startsWith('http') && (
                        <a
                          href={ev.provenance.source_url}
                          target="_blank"
                          rel="noreferrer"
                          className="inline-flex items-center gap-1 text-cyan-400 hover:underline"
                        >
                          <span>Sumber</span>
                          <ExternalLink className="w-3 h-3" />
                        </a>
                      )}
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>
        </aside>
      </div>
    </div>
  );
}
