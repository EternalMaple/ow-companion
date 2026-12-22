import { useEffect, useMemo, useState } from 'react';
import {
  createColumnHelper,
  flexRender,
  getCoreRowModel,
  getSortedRowModel,
  useReactTable,
  type SortingState,
} from '@tanstack/react-table';
import { ArrowUpDown, RefreshCw, Search, Swords, Users } from 'lucide-react';
import type { DashenEncounterSummaryDto } from '@/types/api';
import { apiGet, apiPost, ApiError } from '@/lib/api';
import { formatRelativeTime, formatUnixTime } from '@/lib/utils';
import { Badge, Button, Card, Input, SegmentedControl } from '@/components/ui/primitives';

export interface EncountersViewProps {
  onQueryPlayer: (battleTag: string, customerToken?: string) => void;
  onOpenCompare?: (battleTag: string, customerToken?: string) => void;
}

const colHelper = createColumnHelper<DashenEncounterSummaryDto>();

export function EncountersView({ onQueryPlayer, onOpenCompare }: EncountersViewProps) {
  const [items, setItems] = useState<DashenEncounterSummaryDto[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [filter, setFilter] = useState<'all' | 'ally' | 'enemy'>('all');
  const [search, setSearch] = useState('');
  const [sorting, setSorting] = useState<SortingState>([{ id: 'totalMatches', desc: true }]);

  const loadData = async () => {
    setLoading(true);
    setError('');
    try {
      const resp = await apiGet<{ items?: DashenEncounterSummaryDto[] }>('/api/dashen/encounters?minMatches=2&limit=100');
      setItems(resp.items || []);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '加载常遇玩家失败');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadData();
  }, []);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return items.filter((it) => {
      if (filter === 'ally' && it.allyGames <= 0) return false;
      if (filter === 'enemy' && it.enemyGames <= 0) return false;
      if (q) {
        return (
          (it.battleTag || '').toLowerCase().includes(q) ||
          (it.lastMapName || '').toLowerCase().includes(q)
        );
      }
      return true;
    });
  }, [items, filter, search]);

  const handleOpenPlayer = async (battleTag: string, customerToken?: string) => {
    try {
      await apiPost('/api/dashen/open-player-window', {
        battleTag,
        customerToken: customerToken || '',
        gameMode: 'sport',
      });
    } catch {
      onQueryPlayer(battleTag, customerToken);
    }
  };

  const handleFilterChange = (next: 'all' | 'ally' | 'enemy') => {
    setFilter(next);
    if (next === 'ally') setSorting([{ id: 'allyGames', desc: true }]);
    else if (next === 'enemy') setSorting([{ id: 'enemyGames', desc: true }]);
    else setSorting([{ id: 'totalMatches', desc: true }]);
  };

  const columns = useMemo(
    () => [
      colHelper.accessor('battleTag', {
        header: '玩家',
        cell: (info) => {
          const row = info.row.original;
          return (
            <button
              type="button"
              onClick={() => handleOpenPlayer(row.battleTag, row.customerToken)}
              className="text-left font-medium text-zinc-100 hover:text-amber-300 transition-colors cursor-pointer"
            >
              {row.battleTag}
            </button>
          );
        },
      }),
      colHelper.accessor('totalMatches', {
        header: '总遭遇',
        cell: (info) => <span className="tabular-nums font-semibold text-zinc-100">{info.getValue()}</span>,
      }),
      colHelper.accessor('allyGames', {
        header: '同队战绩',
        cell: (info) => {
          const r = info.row.original;
          if (r.allyGames <= 0) return <span className="text-zinc-600">-</span>;
          const wr = (r.allyWins / Math.max(1, r.allyGames)) * 100;
          return (
            <span className="tabular-nums text-xs">
              <span className="text-emerald-400">{r.allyWins}胜</span> / <span className="text-rose-400">{r.allyLosses}负</span>
              <span className={`ml-1.5 font-medium ${wr >= 50 ? 'text-emerald-400' : 'text-rose-400'}`}>({wr.toFixed(0)}%)</span>
            </span>
          );
        },
      }),
      colHelper.accessor('enemyGames', {
        header: '对阵战绩',
        cell: (info) => {
          const r = info.row.original;
          if (r.enemyGames <= 0) return <span className="text-zinc-600">-</span>;
          const wr = (r.enemyWins / Math.max(1, r.enemyGames)) * 100;
          return (
            <span className="tabular-nums text-xs">
              <span className="text-emerald-400">{r.enemyWins}胜</span> / <span className="text-rose-400">{r.enemyLosses}负</span>
              <span className={`ml-1.5 font-medium ${wr >= 50 ? 'text-emerald-400' : 'text-rose-400'}`}>({wr.toFixed(0)}%)</span>
            </span>
          );
        },
      }),
      colHelper.accessor('lastMapName', {
        header: '最近地图',
        cell: (info) => <span className="text-zinc-300">{info.getValue() || '-'}</span>,
      }),
      colHelper.accessor('lastSeenTs', {
        header: '最近遇见',
        cell: (info) => (
          <span className="tabular-nums text-zinc-400" title={formatUnixTime(info.getValue())}>
            {formatRelativeTime(info.getValue())}
          </span>
        ),
      }),
      colHelper.display({
        id: 'actions',
        header: '操作',
        cell: (info) => {
          const r = info.row.original;
          return (
            <div className="flex items-center justify-end gap-1">
              <Button variant="ghost" size="xs" onClick={() => handleOpenPlayer(r.battleTag, r.customerToken)}>
                查询
              </Button>
              {onOpenCompare && (
                <Button variant="default" size="xs" onClick={() => onOpenCompare(r.battleTag, r.customerToken)}>
                  <Swords className="h-3 w-3" />
                  PK
                </Button>
              )}
            </div>
          );
        },
      }),
    ],
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [onQueryPlayer, onOpenCompare],
  );

  const table = useReactTable({
    data: filtered,
    columns,
    state: { sorting },
    onSortingChange: setSorting,
    getCoreRowModel: getCoreRowModel(),
    getSortedRowModel: getSortedRowModel(),
  });

  const allyLuckyCount = useMemo(() => items.filter((x) => x.allyGames >= 2 && x.allyWins > x.allyLosses).length, [items]);
  const enemyCount = useMemo(() => items.filter((x) => x.enemyGames >= 2).length, [items]);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-base font-semibold text-zinc-50 flex items-center gap-2">
            <Users className="h-4.5 w-4.5 text-amber-400" />
            常遇玩家统计
            <Badge variant="outline">本地 0 请求</Badge>
          </h1>
          <p className="mt-0.5 text-xs text-zinc-400">基于已缓存的对局详情自动统计同队与对阵次数 ≥ 2 场的国服玩家。</p>
        </div>
        <Button variant="default" size="sm" onClick={loadData} disabled={loading}>
          <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
          刷新统计
        </Button>
      </div>

      <div className="grid grid-cols-3 gap-3">
        <Card className="p-3">
          <div className="text-[11px] text-zinc-400">常遇玩家总数</div>
          <div className="mt-1 text-lg font-semibold text-zinc-100 tabular-nums">{items.length}</div>
        </Card>
        <Card className="p-3">
          <div className="text-[11px] text-zinc-400">同队福将 (≥2场且胜多)</div>
          <div className="mt-1 text-lg font-semibold text-emerald-400 tabular-nums">{allyLuckyCount}</div>
        </Card>
        <Card className="p-3">
          <div className="text-[11px] text-zinc-400">常见对手 (≥2场对阵)</div>
          <div className="mt-1 text-lg font-semibold text-amber-300 tabular-nums">{enemyCount}</div>
        </Card>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <SegmentedControl
          value={filter}
          onChange={handleFilterChange}
          options={[
            { value: 'all', label: '全部常遇', badge: items.length },
            { value: 'ally', label: '同队福将' },
            { value: 'enemy', label: '常见对手' },
          ]}
        />
        <div className="relative flex-1 min-w-[200px] max-w-xs">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-zinc-500" />
          <Input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="搜索玩家 ID 或地图..."
            className="pl-8"
          />
        </div>
        <span className="ml-auto text-[11px] text-zinc-500 tabular-nums">
          显示 {filtered.length} / {items.length}
        </span>
      </div>

      {error && (
        <div className="rounded-lg border border-rose-500/35 bg-rose-500/10 px-3 py-2 text-xs text-rose-200">{error}</div>
      )}

      <Card className="overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-zinc-800 bg-zinc-900/90 text-[11px] text-zinc-400">
              {table.getHeaderGroups().map((hg) => (
                <tr key={hg.id}>
                  {hg.headers.map((header) => {
                    const canSort = header.column.getCanSort();
                    return (
                      <th key={header.id} className="px-3 py-2.5 font-medium whitespace-nowrap">
                        {canSort ? (
                          <button
                            type="button"
                            onClick={header.column.getToggleSortingHandler()}
                            className="inline-flex items-center gap-1 hover:text-zinc-100 cursor-pointer"
                          >
                            {flexRender(header.column.columnDef.header, header.getContext())}
                            <ArrowUpDown className="h-3 w-3 opacity-60" />
                          </button>
                        ) : (
                          flexRender(header.column.columnDef.header, header.getContext())
                        )}
                      </th>
                    );
                  })}
                </tr>
              ))}
            </thead>
            <tbody className="divide-y divide-zinc-800/70">
              {loading && items.length === 0 ? (
                <tr>
                  <td colSpan={columns.length} className="py-12 text-center text-zinc-500">
                    正在计算常遇玩家...
                  </td>
                </tr>
              ) : table.getRowModel().rows.length === 0 ? (
                <tr>
                  <td colSpan={columns.length} className="py-12 text-center text-zinc-500">
                    暂无常遇玩家记录，请先在战绩页点开或批量缓存对局详情。
                  </td>
                </tr>
              ) : (
                table.getRowModel().rows.map((row) => (
                  <tr key={row.id} className="hover:bg-zinc-900/60 transition-colors">
                    {row.getVisibleCells().map((cell) => (
                      <td key={cell.id} className="px-3 py-2 whitespace-nowrap">
                        {flexRender(cell.column.columnDef.cell, cell.getContext())}
                      </td>
                    ))}
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </Card>
    </div>
  );
}
