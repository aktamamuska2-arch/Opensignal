'use client';

import React, { useMemo, useState } from 'react';
import {
  ChevronDown,
  ChevronUp,
  Download,
  ExternalLink,
  Focus,
  RotateCcw,
  Search,
} from 'lucide-react';
import { useAuth } from './AuthContext';
import { ForceKnowledgeGraph } from './ForceKnowledgeGraph';
import {
  EpistemicLabelText,
  ExecutionStateIndicator,
  VerificationStatusText,
} from './StatusBadge';
import {
  AGENT_IDENTITIES,
  EPISTEMIC_STATUS_LABELS,
  formatPropertyKey,
  formatRelationshipLabel,
  formatTimestamp,
  getEntityMeta,
} from '@/lib/opensignal/labels';
import type { InvestigationBundle } from '@/lib/db/types';
import type {
  AgentConfigStatus,
  AgentRole,
  ClaimRecord,
  EntityRecord,
  RelationshipEpistemicStatus,
  RelationshipRecord,
} from '@/lib/opensignal/types';

export interface IntelligenceWorkstationProps {
  bundle: InvestigationBundle;
  agents?: AgentConfigStatus[];
  focusEntityId?: string | null;
  focusClaimId?: string | null;
  onOpenEvidence?: (evidenceId?: string) => void;
  onOpenWorkflow?: () => void;
  onOpenAgents?: () => void;
}

export function IntelligenceWorkstationView({
  bundle,
  agents = [],
  focusEntityId = null,
  focusClaimId = null,
  onOpenEvidence,
  onOpenWorkflow,
  onOpenAgents,
}: IntelligenceWorkstationProps) {
  const { downloadAuthenticatedFile } = useAuth();
  const [exportingFormat, setExportingFormat] = useState<string | null>(null);
  const [exportMenuOpen, setExportMenuOpen] = useState(false);
  const [directoryTab, setDirectoryTab] = useState<'entities' | 'claims'>(
    focusClaimId && !focusEntityId ? 'claims' : 'entities'
  );
  const [search, setSearch] = useState('');
  const [entityTypeFilter, setEntityTypeFilter] = useState<string>('ALL');
  const [minConfidence, setMinConfidence] = useState<number>(0);
  const [visibleStatuses, setVisibleStatuses] = useState<
    Record<RelationshipEpistemicStatus, boolean>
  >({
    DIRECTLY_OBSERVED: true,
    SOURCE_REPORTED: true,
    INFERRED: true,
    DISPUTED: true,
  });

  const [selectedEntityId, setSelectedEntityId] = useState<string | null>(
    focusEntityId ?? bundle.entities[0]?.id ?? null
  );
  const [selectedClaimId, setSelectedClaimId] = useState<string | null>(focusClaimId);
  const [selectedRelId, setSelectedRelId] = useState<string | null>(null);
  const [isolatedNodeId, setIsolatedNodeId] = useState<string | null>(null);
  const [dockExpanded, setDockExpanded] = useState(false);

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
        !getEntityMeta(e.entity_type).label.toLowerCase().includes(q)
      ) {
        return false;
      }
      return true;
    });
  }, [bundle.entities, entityTypeFilter, search, isolatedNodeId, filteredRelationships]);

  const filteredClaims = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return bundle.claims;
    return bundle.claims.filter(
      (c) =>
        c.assertion.toLowerCase().includes(q) ||
        c.epistemic_status.toLowerCase().includes(q)
    );
  }, [bundle.claims, search]);

  const visibleEntityIds = useMemo(
    () => new Set(filteredEntities.map((e) => e.id)),
    [filteredEntities]
  );

  const visibleEdges = useMemo(
    () =>
      filteredRelationships.filter(
        (r) =>
          visibleEntityIds.has(r.source_entity_id) && visibleEntityIds.has(r.target_entity_id)
      ),
    [filteredRelationships, visibleEntityIds]
  );

  // Derive outer ring markers for entities tied to verified vs disputed edges
  const { verifiedEntityIds, disputedEntityIds } = useMemo(() => {
    const verified = new Set<string>();
    const disputed = new Set<string>();
    for (const r of bundle.relationships) {
      if (r.status === 'DISPUTED') {
        disputed.add(r.source_entity_id);
        disputed.add(r.target_entity_id);
      } else if (r.status === 'DIRECTLY_OBSERVED' && r.evidence_ids.length > 0) {
        verified.add(r.source_entity_id);
      }
    }
    return { verifiedEntityIds: verified, disputedEntityIds: disputed };
  }, [bundle.relationships]);

  const selectedEntity: EntityRecord | null =
    bundle.entities.find((e) => e.id === selectedEntityId) ?? null;

  const selectedClaim: ClaimRecord | null =
    bundle.claims.find((c) => c.id === selectedClaimId) ?? null;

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
    if (selectedClaim) return selectedClaim.evidence_ids;
    if (selectedRel) return selectedRel.evidence_ids;
    if (selectedEntity) return selectedEntity.evidence_ids;
    return [];
  }, [selectedClaim, selectedRel, selectedEntity]);

  const linkedEvidence = useMemo(
    () => bundle.evidence.filter((e) => activeEvidenceIds.includes(e.id)),
    [bundle.evidence, activeEvidenceIds]
  );

  const { agentRuns } = bundle;

  const latestAgentRunByRole = useMemo(() => {
    const sorted = [...agentRuns].sort((a, b) => b.start_time.localeCompare(a.start_time));
    const map: Partial<Record<AgentRole, (typeof agentRuns)[0]>> = {};
    for (const r of sorted) {
      if (!map[r.agent_role]) map[r.agent_role] = r;
    }
    return map;
  }, [agentRuns]);

  return (
    <div className="flex flex-col h-full bg-[#090D12] overflow-hidden">
      {/* Compact Workstation Control Bar (single row on desktop) */}
      <div className="px-4 py-2 border-b border-slate-800 bg-[#0E141C] flex flex-wrap xl:flex-nowrap items-center justify-between gap-2 shrink-0">
        <div className="flex flex-wrap xl:flex-nowrap items-center gap-2 min-w-0">
          <div className="relative">
            <Search className="w-3.5 h-3.5 text-slate-500 absolute left-2.5 top-2" />
            <input
              aria-label="Saring entitas atau klaim"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Saring domain, IP, ASN, klaim..."
              className="bg-[#141D28] border border-slate-800 rounded-md pl-8 pr-2.5 py-1 text-xs text-slate-100 w-44 xl:w-48 focus:outline-none focus:border-cyan-500"
            />
          </div>

          {directoryTab === 'entities' && (
            <select
              aria-label="Filter tipe entitas"
              value={entityTypeFilter}
              onChange={(e) => setEntityTypeFilter(e.target.value)}
              className="bg-[#141D28] border border-slate-800 rounded-md px-2 py-1 text-xs text-slate-200 focus:outline-none focus:border-cyan-500"
            >
              {entityTypes.map((t) => (
                <option key={t} value={t}>
                  {t === 'ALL' ? 'Semua tipe entitas' : getEntityMeta(t).label}
                </option>
              ))}
            </select>
          )}

          <label className="hidden lg:flex items-center gap-1.5 text-xs text-slate-400 whitespace-nowrap">
            <span>Keyakinan ≥</span>
            <input
              type="range"
              min={0}
              max={1}
              step={0.1}
              value={minConfidence}
              onChange={(e) => setMinConfidence(Number(e.target.value))}
              className="w-14 accent-cyan-500"
            />
            <span className="font-mono tabular-nums text-slate-200 w-8">
              {Math.round(minConfidence * 100)}%
            </span>
          </label>

          <div className="flex items-center gap-1 overflow-x-auto no-scrollbar max-w-full">
            {(
              [
                ['DIRECTLY_OBSERVED', 'Teramati', '#14B8A6', 'none'],
                ['SOURCE_REPORTED', 'Dilaporkan', '#38BDF8', 'none'],
                ['INFERRED', 'Inferensi', '#F59E0B', '3,2'],
                ['DISPUTED', 'Disengketakan', '#F43F5E', '1.5,2'],
              ] as Array<[RelationshipEpistemicStatus, string, string, string]>
            ).map(([key, label, color, dash]) => {
              const active = visibleStatuses[key];
              return (
                <button
                  key={key}
                  type="button"
                  onClick={() =>
                    setVisibleStatuses((prev) => ({ ...prev, [key]: !prev[key] }))
                  }
                  className={`inline-flex items-center gap-1.5 px-2 py-1 text-xs rounded-md border transition-colors whitespace-nowrap ${
                    active
                      ? 'border-slate-700 bg-[#151F2B] text-slate-100'
                      : 'border-slate-800/70 bg-transparent text-slate-500'
                  }`}
                >
                  <svg width="14" height="6" aria-hidden="true">
                    <line
                      x1="0"
                      y1="3"
                      x2="14"
                      y2="3"
                      stroke={active ? color : '#475569'}
                      strokeWidth="2"
                      strokeDasharray={dash === 'none' ? undefined : dash}
                    />
                  </svg>
                  <span>{label}</span>
                </button>
              );
            })}
          </div>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          {isolatedNodeId && (
            <button
              type="button"
              onClick={() => setIsolatedNodeId(null)}
              className="inline-flex items-center gap-1 px-2.5 py-1 text-xs rounded-md border border-amber-700/70 bg-amber-950/30 text-amber-300 whitespace-nowrap"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              <span>Reset subgraf</span>
            </button>
          )}

          <div className="relative">
            <button
              type="button"
              disabled={exportingFormat !== null}
              onClick={() => setExportMenuOpen((v) => !v)}
              className="inline-flex items-center gap-1.5 px-2.5 py-1 text-xs rounded-md border border-slate-800 bg-[#141D28] text-slate-200 hover:border-slate-700 disabled:opacity-50 whitespace-nowrap"
            >
              <Download className="w-3.5 h-3.5" />
              <span>{exportingFormat ? 'Mengekspor...' : 'Ekspor'}</span>
              <ChevronDown className="w-3 h-3 text-slate-400" />
            </button>
            {exportMenuOpen && (
              <div className="absolute right-0 mt-1.5 w-36 bg-[#101721] border border-slate-700 rounded-lg shadow-xl py-1 z-30">
                {(
                  [
                    ['graph_json', 'Graf JSON', 'json'],
                    ['csv', 'Tabel CSV', 'csv'],
                    ['graphml', 'GraphML XML', 'graphml'],
                  ] as const
                ).map(([fmt, label, ext]) => (
                  <button
                    key={fmt}
                    type="button"
                    onClick={async () => {
                      setExportMenuOpen(false);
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
                    className="w-full text-left px-3 py-1.5 text-xs text-slate-200 hover:bg-[#17212E]"
                  >
                    {label}
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Flowsint-Style 3-Panel Split: Left Directory | Center Graph | Right Inspector */}
      <div className="flex-1 min-h-0 flex flex-col lg:flex-row overflow-y-auto lg:overflow-hidden">
        {/* LEFT PANEL */}
        <aside className="w-full h-[30vh] lg:h-auto lg:w-72 border-b lg:border-b-0 lg:border-r border-slate-800 bg-[#0D131B] flex flex-col min-h-0 shrink-0">
          <div className="p-2 border-b border-slate-800 flex items-center gap-1">
            <button
              type="button"
              onClick={() => setDirectoryTab('entities')}
              className={`flex-1 py-1.5 px-2 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                directoryTab === 'entities'
                  ? 'bg-[#162333] text-cyan-300'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              Entitas ({filteredEntities.length})
            </button>
            <button
              type="button"
              onClick={() => setDirectoryTab('claims')}
              className={`flex-1 py-1.5 px-2 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                directoryTab === 'claims'
                  ? 'bg-[#162333] text-cyan-300'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              Klaim ({filteredClaims.length})
            </button>
          </div>

          <div className="flex-1 overflow-y-auto p-1.5 space-y-0.5">
            {directoryTab === 'entities' ? (
              filteredEntities.length === 0 ? (
                <div className="p-3 text-xs text-slate-500">
                  Tidak ada entitas yang cocok dengan filter.
                </div>
              ) : (
                filteredEntities.map((ent) => {
                  const meta = getEntityMeta(ent.entity_type);
                  const active = selectedEntityId === ent.id && !selectedClaimId;
                  return (
                    <button
                      key={ent.id}
                      type="button"
                      onClick={() => {
                        setSelectedEntityId(ent.id);
                        setSelectedClaimId(null);
                        setSelectedRelId(null);
                      }}
                      className={`w-full text-left px-2.5 py-2 rounded-md transition-colors flex items-center justify-between gap-2 ${
                        active
                          ? 'bg-[#152232] text-white'
                          : 'text-slate-300 hover:bg-[#131B26]'
                      }`}
                    >
                      <span className="inline-flex items-center gap-2 min-w-0">
                        <span
                          className="w-2 h-2 rounded-full shrink-0"
                          style={{ backgroundColor: meta.hex }}
                        />
                        <span className="text-xs truncate">{ent.display_name}</span>
                      </span>
                      <span className="text-[11px] text-slate-400 shrink-0">{meta.label}</span>
                    </button>
                  );
                })
              )
            ) : filteredClaims.length === 0 ? (
              <div className="p-3 text-xs text-slate-500">Belum ada klaim yang cocok.</div>
            ) : (
              filteredClaims.map((claim) => {
                const active = selectedClaimId === claim.id;
                return (
                  <button
                    key={claim.id}
                    type="button"
                    onClick={() => {
                      setSelectedClaimId(claim.id);
                      setSelectedRelId(null);
                    }}
                    className={`w-full text-left px-2.5 py-2 rounded-md transition-colors space-y-1 ${
                      active ? 'bg-[#152232] text-white' : 'text-slate-300 hover:bg-[#131B26]'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <EpistemicLabelText label={claim.epistemic_status} />
                      <span className="text-[11px] font-mono tabular-nums text-slate-400">
                        {Math.round(claim.confidence * 100)}%
                      </span>
                    </div>
                    <div className="text-xs leading-snug line-clamp-2">{claim.assertion}</div>
                  </button>
                );
              })
            )}
          </div>
        </aside>

        {/* CENTER PANEL: Living Force-Directed Graph */}
        <div
          className="h-[55vh] shrink-0 lg:h-auto lg:flex-1 min-w-0 relative"
          data-testid="knowledge-graph-canvas"
        >
          <ForceKnowledgeGraph
            entities={filteredEntities}
            relationships={visibleEdges}
            selectedEntityId={selectedEntityId}
            selectedRelId={selectedRelId}
            isolatedNodeId={isolatedNodeId}
            verifiedEntityIds={verifiedEntityIds}
            disputedEntityIds={disputedEntityIds}
            onSelectEntity={(id) => {
              setSelectedEntityId(id);
              setSelectedClaimId(null);
              setSelectedRelId(null);
            }}
            onSelectRel={(id) => {
              setSelectedRelId(id);
              setSelectedClaimId(null);
            }}
            onResetIsolation={() => setIsolatedNodeId(null)}
          />
        </div>

        {/* RIGHT INSPECTOR PANEL */}
        <aside className="w-full h-[45vh] lg:h-auto lg:w-88 border-t lg:border-t-0 lg:border-l border-slate-800 bg-[#0D131B] flex flex-col min-h-0 shrink-0">
          <div className="px-4 py-2.5 border-b border-slate-800 flex items-center justify-between">
            <span className="text-xs font-semibold text-slate-200">
              {selectedClaim
                ? 'Inspektor Klaim'
                : selectedRel
                  ? 'Inspektor Relasi'
                  : 'Inspektor Entitas'}
            </span>
            {selectedEntity && !selectedRel && !selectedClaim && (
              <button
                type="button"
                onClick={() =>
                  setIsolatedNodeId((cur) =>
                    cur === selectedEntity.id ? null : selectedEntity.id
                  )
                }
                className="inline-flex items-center gap-1 text-xs text-cyan-400 hover:text-cyan-300"
              >
                <Focus className="w-3.5 h-3.5" />
                <span>
                  {isolatedNodeId === selectedEntity.id ? 'Tampilkan semua' : 'Isolasi subgraf'}
                </span>
              </button>
            )}
          </div>

          <div className="flex-1 overflow-y-auto p-4 space-y-4">
            {selectedClaim ? (
              <div className="space-y-3">
                <div className="flex flex-wrap items-center gap-2">
                  <EpistemicLabelText label={selectedClaim.epistemic_status} />
                  <VerificationStatusText status={selectedClaim.verification_status} />
                  <span className="text-xs font-mono tabular-nums text-slate-400">
                    {Math.round(selectedClaim.confidence * 100)}%
                  </span>
                </div>
                <p className="text-sm text-slate-100 leading-relaxed">{selectedClaim.assertion}</p>
                {selectedClaim.auditor_notes && (
                  <div className="text-xs text-slate-300 border-t border-slate-800 pt-2.5">
                    <span className="text-amber-300 font-medium">Catatan Auditor: </span>
                    {selectedClaim.auditor_notes}
                  </div>
                )}
              </div>
            ) : selectedRel ? (
              <div className="space-y-3">
                <div className="text-sm font-semibold text-slate-100">
                  {formatRelationshipLabel(selectedRel.relationship_type)}
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <EpistemicLabelText label={selectedRel.epistemic_status} />
                  <span className="text-xs text-slate-300">
                    {EPISTEMIC_STATUS_LABELS[selectedRel.status]}
                  </span>
                  <span className="text-xs font-mono tabular-nums text-slate-400">
                    {Math.round(selectedRel.confidence * 100)}%
                  </span>
                </div>
                <div className="divide-y divide-slate-800/70 border-t border-b border-slate-800 text-xs">
                  <div className="py-2 flex justify-between gap-2">
                    <span className="text-slate-400">Sumber</span>
                    <span className="text-slate-200 text-right">{selectedRel.source_name}</span>
                  </div>
                  <div className="py-2 flex justify-between gap-2">
                    <span className="text-slate-400">Teramati pada</span>
                    <span className="text-slate-200 tabular-nums">
                      {formatTimestamp(selectedRel.observation_timestamp)}
                    </span>
                  </div>
                </div>
              </div>
            ) : selectedEntity ? (
              <>
                <div className="space-y-1">
                  <div className="flex items-center gap-2">
                    <span
                      className="w-2.5 h-2.5 rounded-full shrink-0"
                      style={{ backgroundColor: getEntityMeta(selectedEntity.entity_type).hex }}
                    />
                    <span className="text-xs text-slate-400">
                      {getEntityMeta(selectedEntity.entity_type).label}
                    </span>
                  </div>
                  <div className="text-sm font-semibold text-slate-100 break-words">
                    {selectedEntity.display_name}
                  </div>
                  <div className="text-xs font-mono text-slate-400 break-all">
                    {selectedEntity.canonical_value}
                  </div>
                </div>

                {/* Clean flat key-value metadata table */}
                <div className="divide-y divide-slate-800/70 border-t border-b border-slate-800 text-xs">
                  <div className="py-2 flex justify-between gap-3">
                    <span className="text-slate-400">Pertama terlihat</span>
                    <span className="text-slate-200 tabular-nums">
                      {formatTimestamp(selectedEntity.first_seen, false)}
                    </span>
                  </div>
                  <div className="py-2 flex justify-between gap-3">
                    <span className="text-slate-400">Terakhir terlihat</span>
                    <span className="text-slate-200 tabular-nums">
                      {formatTimestamp(selectedEntity.last_seen, false)}
                    </span>
                  </div>
                  {Object.entries(selectedEntity.properties).map(([k, v]) => (
                    <div key={k} className="py-2 flex justify-between gap-3">
                      <span className="text-slate-400">{formatPropertyKey(k)}</span>
                      <span className="text-slate-200 font-mono text-[11px] truncate text-right">
                        {String(v)}
                      </span>
                    </div>
                  ))}
                </div>

                {/* Neighbors */}
                <div className="space-y-2">
                  <div className="text-xs font-semibold text-slate-300 tabular-nums">
                    Tetangga Terhubung ({entityNeighbors.length})
                  </div>
                  {entityNeighbors.length === 0 ? (
                    <div className="text-xs text-slate-500">Belum ada relasi langsung.</div>
                  ) : (
                    <div className="space-y-1 max-h-48 overflow-y-auto">
                      {entityNeighbors.slice(0, 16).map(({ rel, neighbor }) => (
                        <button
                          key={rel.id}
                          type="button"
                          onClick={() => {
                            if (neighbor) {
                              setSelectedEntityId(neighbor.id);
                              setSelectedRelId(null);
                            } else {
                              setSelectedRelId(rel.id);
                            }
                          }}
                          className="w-full text-left px-2.5 py-1.5 rounded-md bg-[#111924] hover:bg-[#172231] text-xs flex items-center justify-between gap-2"
                        >
                          <span className="text-slate-400 truncate">
                            {formatRelationshipLabel(rel.relationship_type)}
                          </span>
                          <span className="text-cyan-300 font-medium truncate shrink-0 max-w-[140px]">
                            {neighbor?.display_name || '-'}
                          </span>
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              </>
            ) : (
              <div className="text-xs text-slate-500">
                Pilih simpul, relasi, atau klaim untuk meninjau bukti sumber.
              </div>
            )}

            {/* Provenance Evidence Section */}
            <div className="space-y-2.5 pt-3 border-t border-slate-800">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-slate-200">
                  Bukti Terhubung ({linkedEvidence.length})
                </span>
                {onOpenEvidence && linkedEvidence.length > 0 && (
                  <button
                    type="button"
                    onClick={() => onOpenEvidence(linkedEvidence[0].id)}
                    className="text-xs text-cyan-400 hover:text-cyan-300"
                  >
                    Buka penjelajah →
                  </button>
                )}
              </div>

              {linkedEvidence.length === 0 ? (
                <div className="text-xs text-slate-500">Tidak ada bukti tertaut.</div>
              ) : (
                <div className="divide-y divide-slate-800/80 border-t border-slate-800/80">
                  {linkedEvidence.map((ev) => (
                    <div key={ev.id} className="py-2.5 space-y-1.5">
                      <div className="flex items-center justify-between gap-2 text-xs">
                        {onOpenEvidence ? (
                          <button
                            type="button"
                            onClick={() => onOpenEvidence(ev.id)}
                            className="font-mono text-cyan-400 hover:text-cyan-300 hover:underline"
                          >
                            {ev.id}
                          </button>
                        ) : (
                          <span className="font-mono text-slate-300">{ev.id}</span>
                        )}
                        <span className="text-slate-400 truncate">
                          {ev.provenance.source_name}
                        </span>
                      </div>
                      <p className="text-xs text-slate-200 leading-relaxed">{ev.excerpt}</p>
                      <div className="flex items-center justify-between text-[11px] text-slate-500">
                        <span>{formatTimestamp(ev.provenance.collected_at)}</span>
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
                  ))}
                </div>
              )}
            </div>
          </div>
        </aside>
      </div>

      {/* Collapsible Bottom Agent & Execution Logs Dock */}
      <div className="border-t border-slate-800 bg-[#0C1119] shrink-0">
        <div className="h-9 px-4 flex items-center justify-between gap-4">
          <div className="flex items-center gap-4 min-w-0">
            <button
              type="button"
              onClick={() => setDockExpanded((v) => !v)}
              className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-200 hover:text-white whitespace-nowrap"
            >
              {dockExpanded ? (
                <ChevronDown className="w-3.5 h-3.5 text-slate-400" />
              ) : (
                <ChevronUp className="w-3.5 h-3.5 text-slate-400" />
              )}
              <span>Aktivitas Agen &amp; Log ({bundle.logs.length})</span>
            </button>

            <div className="hidden md:flex items-center gap-3 text-xs">
              {(['recon', 'analyst', 'auditor'] as AgentRole[]).map((role) => {
                const identity = AGENT_IDENTITIES[role];
                const latest = latestAgentRunByRole[role];
                const cfg = agents.find((a) => a.role === role);
                const status = latest?.execution_status || (cfg?.configured ? 'COMPLETED' : 'IDLE');
                return (
                  <span key={role} className="inline-flex items-center gap-1.5 text-slate-300">
                    <span
                      className="w-2 h-2 rounded-full"
                      style={{ backgroundColor: identity.hex }}
                    />
                    <span>{identity.shortName}:</span>
                    <ExecutionStateIndicator state={status} compact />
                  </span>
                );
              })}
            </div>
          </div>

          <div className="flex items-center gap-3 text-xs shrink-0">
            {onOpenWorkflow && (
              <button
                type="button"
                onClick={onOpenWorkflow}
                className="text-slate-400 hover:text-cyan-300 whitespace-nowrap"
              >
                Alur Kerja →
              </button>
            )}
            {onOpenAgents && (
              <button
                type="button"
                onClick={onOpenAgents}
                className="text-slate-400 hover:text-cyan-300 whitespace-nowrap"
              >
                Kontrol 3 Agen →
              </button>
            )}
          </div>
        </div>

        {dockExpanded && (
          <div className="h-44 border-t border-slate-800/80 px-4 py-2.5 overflow-auto">
            {bundle.logs.length === 0 ? (
              <div className="text-xs text-slate-500 py-4 text-center">
                Belum ada catatan eksekusi pada investigasi ini.
              </div>
            ) : (
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="text-slate-500 border-b border-slate-800/70">
                    <th className="py-1 pr-3 font-medium w-36">Waktu</th>
                    <th className="py-1 pr-3 font-medium w-40">Sumber</th>
                    <th className="py-1 font-medium">Catatan Eksekusi</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/50">
                  {bundle.logs.slice(0, 12).map((log) => (
                    <tr key={log.id}>
                      <td className="py-1.5 pr-3 text-slate-400 tabular-nums whitespace-nowrap">
                        {formatTimestamp(log.timestamp)}
                      </td>
                      <td className="py-1.5 pr-3 text-slate-300 whitespace-nowrap">
                        {log.source}
                      </td>
                      <td
                        className={`py-1.5 ${
                          log.level === 'ERROR'
                            ? 'text-rose-300'
                            : log.level === 'WARN'
                              ? 'text-amber-300'
                              : 'text-slate-300'
                        }`}
                      >
                        {log.message}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
