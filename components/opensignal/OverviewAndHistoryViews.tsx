'use client';

import React from 'react';
import { FolderOpen, GitBranch, Plus, Trash2 } from 'lucide-react';
import { ExecutionStateIndicator } from './StatusBadge';
import { formatTimestamp } from '@/lib/opensignal/labels';
import type { InvestigationRecord } from '@/lib/opensignal/types';

export function InvestigationHistoryView({
  investigations,
  activeId,
  onSelect,
  onDelete,
  onCreateNew,
}: {
  investigations: InvestigationRecord[];
  activeId: string;
  onSelect: (id: string) => void;
  onDelete: (id: string) => Promise<void>;
  onCreateNew?: () => void;
}) {
  return (
    <div className="p-4 md:p-6 max-w-6xl mx-auto space-y-5 h-full overflow-y-auto">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-bold text-slate-100">Riwayat Investigasi</h1>
          <p className="text-xs text-slate-400 mt-0.5">
            Daftar seluruh sesi investigasi, alur kerja, dan bukti tersimpan.
          </p>
        </div>

        {onCreateNew && (
          <button
            type="button"
            onClick={onCreateNew}
            className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-cyan-600 hover:bg-cyan-500 text-xs font-semibold text-white"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>Investigasi Baru</span>
          </button>
        )}
      </div>

      <div className="border border-slate-800 rounded-xl bg-[#101721] overflow-x-auto">
        <table className="w-full text-left border-collapse text-xs">
          <thead>
            <tr className="border-b border-slate-800 bg-[#141D28] text-slate-400">
              <th className="py-2.5 px-4 font-medium">Judul Investigasi</th>
              <th className="py-2.5 px-4 font-medium w-36">Sumber Data</th>
              <th className="py-2.5 px-4 font-medium w-32">Status</th>
              <th className="py-2.5 px-4 font-medium w-28">Langkah Alur</th>
              <th className="py-2.5 px-4 font-medium w-40">Diperbarui</th>
              <th className="py-2.5 px-4 font-medium text-right w-36">Aksi</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-800/70">
            {investigations.map((inv) => (
              <tr
                key={inv.id}
                className={`hover:bg-[#141D29] transition-colors ${
                  inv.id === activeId ? 'bg-[#13202E]' : ''
                }`}
              >
                <td className="py-3 px-4">
                  <div className="font-semibold text-slate-100">{inv.title}</div>
                  <div className="text-xs text-slate-400 truncate max-w-md mt-0.5">
                    {inv.objective}
                  </div>
                </td>
                <td className="py-3 px-4 text-xs">
                  <span className={inv.is_demo ? 'text-amber-300' : 'text-emerald-300'}>
                    {inv.is_demo ? 'Data contoh' : 'Investigasi aktif'}
                  </span>
                </td>
                <td className="py-3 px-4">
                  <ExecutionStateIndicator state={inv.status} />
                </td>
                <td className="py-3 px-4 font-mono tabular-nums text-slate-300">
                  {inv.workflow_nodes.length} langkah
                </td>
                <td className="py-3 px-4 text-slate-400 tabular-nums whitespace-nowrap">
                  {formatTimestamp(inv.updated_at)}
                </td>
                <td className="py-3 px-4 text-right space-x-1.5 whitespace-nowrap">
                  <button
                    type="button"
                    onClick={() => onSelect(inv.id)}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md border border-slate-700 bg-[#151E2A] text-slate-200 hover:border-cyan-500/70 hover:text-white"
                  >
                    <FolderOpen className="w-3.5 h-3.5 text-cyan-400" />
                    <span>{inv.id === activeId ? 'Aktif' : 'Buka'}</span>
                  </button>
                  {investigations.length > 1 && (
                    <button
                      type="button"
                      aria-label={`Hapus ${inv.title}`}
                      onClick={() => onDelete(inv.id)}
                      className="inline-flex items-center p-1.5 rounded-md border border-slate-800 text-slate-400 hover:text-rose-400"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

export function WorkflowQuickNavIcon() {
  return <GitBranch className="w-4 h-4" />;
}
