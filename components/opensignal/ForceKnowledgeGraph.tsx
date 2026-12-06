'use client';

import React, { useCallback, useMemo, useRef, useState } from 'react';
import {
  Building2,
  FileText,
  Globe,
  Lock,
  MapPin,
  Maximize2,
  Network,
  Package,
  RotateCcw,
  Server,
  ShieldAlert,
  Sparkles,
  User,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import {
  EPISTEMIC_STATUS_LABELS,
  formatRelationshipLabel,
  getEntityMeta,
} from '@/lib/opensignal/labels';
import type {
  EntityRecord,
  RelationshipEpistemicStatus,
  RelationshipRecord,
} from '@/lib/opensignal/types';

export interface ForceKnowledgeGraphProps {
  entities: EntityRecord[];
  relationships: RelationshipRecord[];
  selectedEntityId: string | null;
  selectedRelId: string | null;
  isolatedNodeId: string | null;
  verifiedEntityIds?: Set<string>;
  disputedEntityIds?: Set<string>;
  onSelectEntity: (entityId: string) => void;
  onSelectRel: (relId: string) => void;
  onResetIsolation?: () => void;
}

const VIEW_W = 920;
const VIEW_H = 580;

function hashStr(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0) / 4294967295;
}

function computeForcePositions(
  entities: EntityRecord[],
  edges: RelationshipRecord[],
  isolatedNodeId: string | null
): Map<string, { x: number; y: number }> {
  const n = entities.length;
  const posMap = new Map<string, { x: number; y: number }>();
  if (n === 0) return posMap;

  const indexById = new Map<string, number>();
  const degree = new Float64Array(n);
  entities.forEach((e, i) => indexById.set(e.id, i));

  const edgePairs: Array<[number, number]> = [];
  for (const r of edges) {
    const u = indexById.get(r.source_entity_id);
    const v = indexById.get(r.target_entity_id);
    if (u !== undefined && v !== undefined && u !== v) {
      edgePairs.push([u, v]);
      degree[u] += 1;
      degree[v] += 1;
    }
  }

  const cx = VIEW_W / 2;
  const cy = VIEW_H / 2;
  const xs = new Float64Array(n);
  const ys = new Float64Array(n);
  const vxs = new Float64Array(n);
  const vys = new Float64Array(n);

  // Initial deterministic spiral placement with hubs closer to center
  const maxDeg = Math.max(1, ...Array.from(degree));
  const baseRadius = n <= 8 ? 110 : n <= 32 ? 190 : 258;
  entities.forEach((e, i) => {
    if (isolatedNodeId && e.id === isolatedNodeId) {
      xs[i] = cx;
      ys[i] = cy;
      return;
    }
    const degRatio = degree[i] / maxDeg;
    const h1 = hashStr(e.id);
    const angle = i * 2.3999632 + h1 * 0.45;
    const radialScale = (1 - degRatio * 0.48) * (0.38 + 0.62 * Math.sqrt((i + 1) / n));
    xs[i] = cx + Math.cos(angle) * baseRadius * radialScale;
    ys[i] = cy + Math.sin(angle) * (baseRadius * 0.74) * radialScale;
  });

  // Damped force-directed relaxation (repulsion + spring attraction + center gravity)
  const iterations = n > 100 ? 72 : 84;
  const repulsionK = n > 80 ? 2300 : 3000;
  const idealLen = n > 80 ? 64 : n > 24 ? 86 : 120;
  const springK = 0.045;
  const gravityK = n > 80 ? 0.011 : 0.012;
  const minCollisionDist = n > 80 ? 33 : 42;

  for (let iter = 0; iter < iterations; iter++) {
    const temp = 1 - iter / iterations;
    const fxs = new Float64Array(n);
    const fys = new Float64Array(n);

    // Pairwise repulsion & collision guard
    for (let i = 0; i < n; i++) {
      for (let j = i + 1; j < n; j++) {
        let dx = xs[i] - xs[j];
        let dy = ys[i] - ys[j];
        let distSq = dx * dx + dy * dy;
        if (distSq < 1) {
          dx = 0.5 + (i % 3) * 0.2;
          dy = 0.5 + (j % 3) * 0.2;
          distSq = dx * dx + dy * dy;
        }
        const dist = Math.sqrt(distSq);
        let force = repulsionK / distSq;
        if (dist < minCollisionDist) {
          force += (minCollisionDist - dist) * 0.35;
        }
        const fx = (dx / dist) * force;
        const fy = (dy / dist) * force;
        fxs[i] += fx;
        fys[i] += fy;
        fxs[j] -= fx;
        fys[j] -= fy;
      }
    }

    // Spring attraction along edges so connected nodes (e.g. IP <-> ASN) cluster together
    for (let k = 0; k < edgePairs.length; k++) {
      const [u, v] = edgePairs[k];
      const dx = xs[v] - xs[u];
      const dy = ys[v] - ys[u];
      const dist = Math.sqrt(dx * dx + dy * dy) || 1;
      const force = (dist - idealLen) * springK;
      const fx = (dx / dist) * force;
      const fy = (dy / dist) * force;
      fxs[u] += fx;
      fys[u] += fy;
      fxs[v] -= fx;
      fys[v] -= fy;
    }

    // Gentle center gravity
    for (let i = 0; i < n; i++) {
      fxs[i] += (cx - xs[i]) * gravityK;
      fys[i] += (cy - ys[i]) * gravityK;
    }

    // Integrate velocities
    const maxStep = 18 * (0.35 + 0.65 * temp);
    for (let i = 0; i < n; i++) {
      if (isolatedNodeId && entities[i].id === isolatedNodeId) {
        xs[i] = cx;
        ys[i] = cy;
        continue;
      }
      vxs[i] = (vxs[i] + fxs[i]) * 0.62;
      vys[i] = (vys[i] + fys[i]) * 0.62;
      const mag = Math.sqrt(vxs[i] * vxs[i] + vys[i] * vys[i]);
      if (mag > maxStep) {
        vxs[i] = (vxs[i] / mag) * maxStep;
        vys[i] = (vys[i] / mag) * maxStep;
      }
      xs[i] = Math.max(42, Math.min(VIEW_W - 42, xs[i] + vxs[i]));
      ys[i] = Math.max(40, Math.min(VIEW_H - 40, ys[i] + vys[i]));
    }
  }

  entities.forEach((e, i) => {
    posMap.set(e.id, { x: xs[i], y: ys[i] });
  });

  return posMap;
}

function getEntityLucideIcon(type: string) {
  switch (type) {
    case 'DOMAIN':
      return Globe;
    case 'IP_ADDRESS':
      return Server;
    case 'ASN':
      return Network;
    case 'CERTIFICATE':
      return Lock;
    case 'ORGANIZATION':
    case 'COMPANY':
    case 'PUBLIC_INSTITUTION':
      return Building2;
    case 'VULNERABILITY':
      return ShieldAlert;
    case 'SOFTWARE_PACKAGE':
      return Package;
    case 'LOCATION':
      return MapPin;
    case 'NEWS_ARTICLE':
    case 'PUBLIC_REPORT':
      return FileText;
    case 'PUBLIC_FIGURE':
      return User;
    default:
      return Sparkles;
  }
}

function edgeStrokeStyle(status: RelationshipEpistemicStatus) {
  if (status === 'DIRECTLY_OBSERVED') return { stroke: '#14B8A6', dash: undefined };
  if (status === 'SOURCE_REPORTED') return { stroke: '#38BDF8', dash: undefined };
  if (status === 'INFERRED') return { stroke: '#F59E0B', dash: '6 4' };
  return { stroke: '#F43F5E', dash: '2 4' };
}

export function ForceKnowledgeGraph({
  entities,
  relationships,
  selectedEntityId,
  selectedRelId,
  isolatedNodeId,
  verifiedEntityIds,
  disputedEntityIds,
  onSelectEntity,
  onSelectRel,
  onResetIsolation,
}: ForceKnowledgeGraphProps) {
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [hoveredNodeId, setHoveredNodeId] = useState<string | null>(null);
  const [hoveredRelId, setHoveredRelId] = useState<string | null>(null);
  const [dragOverrides, setDragOverrides] = useState<Record<string, { x: number; y: number }>>({});

  const svgRef = useRef<SVGSVGElement | null>(null);
  const interactionRef = useRef<
    | { mode: 'none' }
    | { mode: 'pan'; startX: number; startY: number; basePanX: number; basePanY: number }
    | { mode: 'drag'; nodeId: string; offsetX: number; offsetY: number }
  >({ mode: 'none' });

  const basePositions = useMemo(
    () => computeForcePositions(entities, relationships, isolatedNodeId),
    [entities, relationships, isolatedNodeId]
  );

  const nodeDegrees = useMemo(() => {
    const counts = new Map<string, number>();
    for (const r of relationships) {
      counts.set(r.source_entity_id, (counts.get(r.source_entity_id) ?? 0) + 1);
      counts.set(r.target_entity_id, (counts.get(r.target_entity_id) ?? 0) + 1);
    }
    return counts;
  }, [relationships]);

  const getPosition = useCallback(
    (id: string) => dragOverrides[id] ?? basePositions.get(id),
    [dragOverrides, basePositions]
  );

  // 1-hop neighbor highlight set when hovering or selecting a node
  const focusNodeId = hoveredNodeId ?? selectedEntityId;
  const focusNeighbors = useMemo(() => {
    if (!focusNodeId) return null;
    const set = new Set<string>([focusNodeId]);
    for (const r of relationships) {
      if (r.source_entity_id === focusNodeId) set.add(r.target_entity_id);
      if (r.target_entity_id === focusNodeId) set.add(r.source_entity_id);
    }
    return set;
  }, [focusNodeId, relationships]);

  const toSvgCoords = useCallback(
    (clientX: number, clientY: number) => {
      const svg = svgRef.current;
      if (!svg) return { x: 0, y: 0 };
      const rect = svg.getBoundingClientRect();
      const normX = (clientX - rect.left) / Math.max(1, rect.width);
      const normY = (clientY - rect.top) / Math.max(1, rect.height);
      const vx = normX * VIEW_W;
      const vy = normY * VIEW_H;
      const cx = VIEW_W / 2;
      const cy = VIEW_H / 2;
      return {
        x: (vx - cx - pan.x) / zoom + cx,
        y: (vy - cy - pan.y) / zoom + cy,
      };
    },
    [pan.x, pan.y, zoom]
  );

  const handlePointerMove = (e: React.PointerEvent<SVGSVGElement>) => {
    const mode = interactionRef.current;
    if (mode.mode === 'pan') {
      const svg = svgRef.current;
      if (!svg) return;
      const rect = svg.getBoundingClientRect();
      const dx = ((e.clientX - mode.startX) / Math.max(1, rect.width)) * VIEW_W;
      const dy = ((e.clientY - mode.startY) / Math.max(1, rect.height)) * VIEW_H;
      setPan({ x: mode.basePanX + dx, y: mode.basePanY + dy });
    } else if (mode.mode === 'drag') {
      const pt = toSvgCoords(e.clientX, e.clientY);
      setDragOverrides((prev) => ({
        ...prev,
        [mode.nodeId]: {
          x: Math.max(28, Math.min(VIEW_W - 28, pt.x - mode.offsetX)),
          y: Math.max(28, Math.min(VIEW_H - 28, pt.y - mode.offsetY)),
        },
      }));
    }
  };

  const handlePointerUp = () => {
    interactionRef.current = { mode: 'none' };
  };

  const handleWheel = (e: React.WheelEvent<SVGSVGElement>) => {
    e.preventDefault();
    const factor = e.deltaY < 0 ? 1.12 : 0.9;
    setZoom((z) => Math.max(0.45, Math.min(2.6, Number((z * factor).toFixed(2)))));
  };

  const handleResetView = () => {
    setZoom(1);
    setPan({ x: 0, y: 0 });
    setDragOverrides({});
  };

  const nodeRadius = entities.length > 75 ? 11 : entities.length > 30 ? 14 : 18;
  const iconSize = entities.length > 75 ? 11 : entities.length > 30 ? 13 : 15;
  const cx = VIEW_W / 2;
  const cy = VIEW_H / 2;
  const transformAttr = `translate(${cx + pan.x}, ${cy + pan.y}) scale(${zoom}) translate(${-cx}, ${-cy})`;

  if (entities.length === 0) {
    return (
      <div className="h-full flex flex-col items-center justify-center text-center p-8">
        <div className="text-sm font-semibold text-slate-200">
          Tidak Ada Entitas yang Cocok
        </div>
        <p className="text-xs text-slate-400 mt-1 max-w-md">
          Sesuaikan filter pencarian, tipe entitas, atau jalankan konektor akuisisi untuk memetakan entitas pada graf.
        </p>
      </div>
    );
  }

  return (
    <div className="relative w-full h-full select-none overflow-hidden bg-[#090D12]">
      {/* Zoom & Reset Floating Controls */}
      <div className="absolute top-3 right-3 z-10 flex items-center gap-1 bg-[#0E141C]/95 border border-slate-800 rounded-lg p-1">
        {isolatedNodeId && onResetIsolation && (
          <button
            type="button"
            onClick={onResetIsolation}
            className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-medium rounded text-amber-300 hover:bg-slate-800"
          >
            <RotateCcw className="w-3 h-3" />
            <span>Tampilkan Semua</span>
          </button>
        )}
        <button
          type="button"
          aria-label="Perbesar Graf"
          onClick={() => setZoom((z) => Math.min(2.6, Number((z * 1.18).toFixed(2))))}
          className="p-1.5 text-slate-300 hover:text-white rounded hover:bg-slate-800"
        >
          <ZoomIn className="w-3.5 h-3.5" />
        </button>
        <span className="text-[11px] font-mono tabular-nums text-slate-400 px-1">
          {Math.round(zoom * 100)}%
        </span>
        <button
          type="button"
          aria-label="Perkecil Graf"
          onClick={() => setZoom((z) => Math.max(0.45, Number((z * 0.85).toFixed(2))))}
          className="p-1.5 text-slate-300 hover:text-white rounded hover:bg-slate-800"
        >
          <ZoomOut className="w-3.5 h-3.5" />
        </button>
        <button
          type="button"
          aria-label="Reset Tampilan Graf"
          onClick={handleResetView}
          className="p-1.5 text-slate-300 hover:text-white rounded hover:bg-slate-800"
          title="Pusatkan ulang graf"
        >
          <Maximize2 className="w-3.5 h-3.5" />
        </button>
      </div>

      {/* Explicit Epistemic Edge & Type Legend */}
      <div className="absolute bottom-3 left-3 z-10 flex flex-wrap items-center gap-x-4 gap-y-1.5 bg-[#0E141C]/90 border border-slate-800/90 rounded-lg px-3 py-1.5 text-[11px] text-slate-300 pointer-events-none">
        {(
          [
            ['DIRECTLY_OBSERVED', '#14B8A6', 'none'],
            ['SOURCE_REPORTED', '#38BDF8', 'none'],
            ['INFERRED', '#F59E0B', '4,3'],
            ['DISPUTED', '#F43F5E', '1.5,2.5'],
          ] as Array<[RelationshipEpistemicStatus, string, string]>
        ).map(([status, color, dash]) => (
          <span key={status} className="inline-flex items-center gap-1.5">
            <svg width="18" height="6" aria-hidden="true">
              <line
                x1="0"
                y1="3"
                x2="18"
                y2="3"
                stroke={color}
                strokeWidth="2"
                strokeDasharray={dash === 'none' ? undefined : dash}
              />
            </svg>
            <span>{EPISTEMIC_STATUS_LABELS[status]}</span>
          </span>
        ))}
      </div>

      <svg
        ref={svgRef}
        viewBox={`0 0 ${VIEW_W} ${VIEW_H}`}
        className="w-full h-full cursor-grab active:cursor-grabbing"
        onWheel={handleWheel}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerLeave={handlePointerUp}
        onPointerDown={(e) => {
          if (e.target === svgRef.current) {
            interactionRef.current = {
              mode: 'pan',
              startX: e.clientX,
              startY: e.clientY,
              basePanX: pan.x,
              basePanY: pan.y,
            };
          }
        }}
      >
        <defs>
          <marker
            id="os-force-arrow"
            viewBox="0 0 10 10"
            refX="20"
            refY="5"
            markerWidth="5"
            markerHeight="5"
            orient="auto-start-reverse"
          >
            <path d="M 0 1 L 10 5 L 0 9 z" fill="#64748B" />
          </marker>
        </defs>

        <g transform={transformAttr}>
          {/* Edges */}
          {relationships.map((rel) => {
            const p1 = getPosition(rel.source_entity_id);
            const p2 = getPosition(rel.target_entity_id);
            if (!p1 || !p2) return null;
            const style = edgeStrokeStyle(rel.status);
            const isSelected = selectedRelId === rel.id;
            const isHovered = hoveredRelId === rel.id;
            const isConnectedToFocus =
              !focusNodeId ||
              rel.source_entity_id === focusNodeId ||
              rel.target_entity_id === focusNodeId;

            const opacity = isSelected || isHovered ? 1 : isConnectedToFocus ? 0.68 : 0.12;
            const showEdgeLabel = isSelected || isHovered || (entities.length <= 16 && isConnectedToFocus);
            const midX = (p1.x + p2.x) / 2;
            const midY = (p1.y + p2.y) / 2;

            return (
              <g
                key={rel.id}
                className="cursor-pointer"
                style={{ opacity, transition: 'opacity 150ms ease' }}
                onMouseEnter={() => setHoveredRelId(rel.id)}
                onMouseLeave={() => setHoveredRelId(null)}
                onClick={(e) => {
                  e.stopPropagation();
                  onSelectRel(rel.id);
                }}
              >
                {/* Invisible wider hit target */}
                <line
                  x1={p1.x}
                  y1={p1.y}
                  x2={p2.x}
                  y2={p2.y}
                  stroke="transparent"
                  strokeWidth={10}
                />
                <line
                  x1={p1.x}
                  y1={p1.y}
                  x2={p2.x}
                  y2={p2.y}
                  stroke={isSelected || isHovered ? '#22D3EE' : style.stroke}
                  strokeWidth={isSelected || isHovered ? 2.4 : 1.25}
                  strokeDasharray={style.dash}
                  markerEnd={entities.length <= 45 || isConnectedToFocus ? 'url(#os-force-arrow)' : undefined}
                />
                {showEdgeLabel && (
                  <g pointerEvents="none">
                    <rect
                      x={midX - 66}
                      y={midY - 9}
                      width={132}
                      height={17}
                      rx={4}
                      fill="#0E141C"
                      stroke={isSelected ? '#22D3EE' : '#1E293B'}
                    />
                    <text
                      x={midX}
                      y={midY + 3}
                      textAnchor="middle"
                      fill="#E2E8F0"
                      fontSize="9"
                    >
                      {formatRelationshipLabel(rel.relationship_type)}
                    </text>
                  </g>
                )}
              </g>
            );
          })}

          {/* Nodes */}
          {entities.map((ent, idx) => {
            const pos = getPosition(ent.id);
            if (!pos) return null;
            const meta = getEntityMeta(ent.entity_type);
            const Icon = getEntityLucideIcon(ent.entity_type);
            const isSelected = selectedEntityId === ent.id;
            const isHovered = hoveredNodeId === ent.id;
            const isNeighbor = focusNeighbors ? focusNeighbors.has(ent.id) : true;

            const isVerified = verifiedEntityIds?.has(ent.id);
            const isDisputed = disputedEntityIds?.has(ent.id);

            const opacity = isNeighbor ? 1 : 0.16;
            const r = isSelected || isHovered ? nodeRadius + 2 : nodeRadius;
            const hexPoints = Array.from({ length: 6 }, (_, k) => {
              const a = (Math.PI / 3) * k - Math.PI / 6;
              return `${pos.x + r * Math.cos(a)},${pos.y + r * Math.sin(a)}`;
            }).join(' ');

            return (
              <g
                key={ent.id}
                className="cursor-pointer os-node-enter"
                style={{
                  opacity,
                  animationDelay: `${Math.min(idx * 4, 160)}ms`,
                  transformOrigin: `${pos.x}px ${pos.y}px`,
                  transition: 'opacity 150ms ease',
                }}
                onMouseEnter={() => setHoveredNodeId(ent.id)}
                onMouseLeave={() => setHoveredNodeId(null)}
                onPointerDown={(e) => {
                  e.stopPropagation();
                  const pt = toSvgCoords(e.clientX, e.clientY);
                  interactionRef.current = {
                    mode: 'drag',
                    nodeId: ent.id,
                    offsetX: pt.x - pos.x,
                    offsetY: pt.y - pos.y,
                  };
                }}
                onClick={(e) => {
                  e.stopPropagation();
                  onSelectEntity(ent.id);
                }}
              >
                {/* Outer verification / selection ring */}
                {(isSelected || isVerified || isDisputed) && (
                  <circle
                    cx={pos.x}
                    cy={pos.y}
                    r={r + 4.5}
                    fill="none"
                    stroke={
                      isSelected ? '#22D3EE' : isDisputed ? '#F43F5E' : '#10B981'
                    }
                    strokeWidth={isSelected ? 1.75 : 1.1}
                    strokeOpacity={isSelected ? 0.9 : 0.55}
                  />
                )}

                {/* Distinct Node Geometry per Entity Type */}
                {meta.shape === 'hexagon' ? (
                  <polygon
                    points={hexPoints}
                    fill="#101721"
                    stroke={meta.hex}
                    strokeWidth={isSelected || isHovered ? 2.4 : 1.75}
                  />
                ) : meta.shape === 'diamond' ? (
                  <rect
                    x={pos.x - r * 0.86}
                    y={pos.y - r * 0.86}
                    width={r * 1.72}
                    height={r * 1.72}
                    rx={3.5}
                    transform={`rotate(45 ${pos.x} ${pos.y})`}
                    fill="#101721"
                    stroke={meta.hex}
                    strokeWidth={isSelected || isHovered ? 2.4 : 1.75}
                  />
                ) : meta.shape === 'rounded' ? (
                  <rect
                    x={pos.x - r}
                    y={pos.y - r}
                    width={r * 2}
                    height={r * 2}
                    rx={5}
                    fill="#101721"
                    stroke={meta.hex}
                    strokeWidth={isSelected || isHovered ? 2.4 : 1.75}
                  />
                ) : (
                  <circle
                    cx={pos.x}
                    cy={pos.y}
                    r={r}
                    fill="#101721"
                    stroke={meta.hex}
                    strokeWidth={isSelected || isHovered ? 2.4 : 1.75}
                  />
                )}

                {/* Crisp Lucide Icon inside node (no truncated text codes) */}
                <Icon
                  x={pos.x - iconSize / 2}
                  y={pos.y - iconSize / 2}
                  width={iconSize}
                  height={iconSize}
                  color={meta.hex}
                  strokeWidth={2}
                />
              </g>
            );
          })}

          {/* Foreground Node Labels Layer (never occluded by adjacent nodes) */}
          <g pointerEvents="none">
            {entities.map((ent) => {
              const pos = getPosition(ent.id);
              if (!pos) return null;
              const isSelected = selectedEntityId === ent.id;
              const isHovered = hoveredNodeId === ent.id;
              const isNeighbor = focusNeighbors ? focusNeighbors.has(ent.id) : true;
              const degree = nodeDegrees.get(ent.id) ?? 0;

              const showLabel =
                isSelected ||
                isHovered ||
                (hoveredNodeId !== null && isNeighbor) ||
                zoom >= 1.28 ||
                entities.length <= 28 ||
                (entities.length <= 45 && degree >= 6 && zoom >= 0.9);

              if (!showLabel) return null;
              const r = isSelected || isHovered ? nodeRadius + 2 : nodeRadius;
              const shortLabel =
                ent.display_name.length > 26
                  ? `${ent.display_name.slice(0, 24)}…`
                  : ent.display_name;

              return (
                <g key={`lbl-${ent.id}`}>
                  <text
                    x={pos.x}
                    y={pos.y + r + 14}
                    textAnchor="middle"
                    fill="#090D12"
                    stroke="#090D12"
                    strokeWidth={4}
                    strokeLinejoin="round"
                    fontSize="10.5"
                    fontWeight={isSelected || isHovered ? '600' : '500'}
                  >
                    {shortLabel}
                  </text>
                  <text
                    x={pos.x}
                    y={pos.y + r + 14}
                    textAnchor="middle"
                    fill={isSelected || isHovered ? '#F8FAFC' : '#CBD5E1'}
                    fontSize="10.5"
                    fontWeight={isSelected || isHovered ? '600' : '500'}
                  >
                    {shortLabel}
                  </text>
                </g>
              );
            })}
          </g>
        </g>
      </svg>
    </div>
  );
}
