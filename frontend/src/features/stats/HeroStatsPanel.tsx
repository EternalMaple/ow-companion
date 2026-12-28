import { useMemo, useState } from 'react';
import {
  createColumnHelper,
  flexRender,
  getCoreRowModel,
  getSortedRowModel,
  useReactTable,
  type SortingState,
} from '@tanstack/react-table';
import { ArrowUpDown, Download, Search } from 'lucide-react';
import type { DashenHeroStatDto } from '@/types/api';
import { downloadCsv, formatDuration, formatNumber, safeImageUrl } from '@/lib/utils';
import { Badge, Button, Card, Input, Select, SegmentedControl } from '@/components/ui/primitives';
import {
  formatPct,
  getRoleBadgeClass,
  getRoleShortLabel,
  HERO_QUEUE_OPTIONS,
  normalizeQueueKey,
  normalizeRoleFilter,
  type QueueKey,
} from './statsHelpers';

interface HeroStatRow extends DashenHeroStatDto {
  mKills: number;
  mAssists: number;
  mDeaths: number;
  mFinalHits: number;
  mHeroDamage: number;
  mHealing: number;
  mResistDamage: number;
}

const colHelper = createColumnHelper<HeroStatRow>();

function pickHeroMetric(
  h: DashenHeroStatDto,
  metricMode: 'avg' | 'per10' | 'total',
  key: 'kills' | 'assists' | 'deaths' | 'finalHits' | 'heroDamage' | 'healing' | 'resistDamage',
): number {
  if (metricMode === 'total') return Number(h[key]) || 0;
  if (metricMode === 'per10') {
    let v = 0;
    if (key === 'kills') v = h.per10Kills;
    else if (key === 'assists') v = h.per10Assists;
    else if (key === 'deaths') v = h.per10Deaths;
    else if (key === 'finalHits') v = h.per10FinalHits;
    else if (key === 'heroDamage') v = h.per10HeroDamage;
    else if (key === 'healing') v = h.per10Healing;
    else v = h.per10ResistDamage;
    if (v > 0) return v;
    if (h.playTimeSec > 0 && h[key] > 0) return (h[key] / h.playTimeSec) * 600;
    return 0;
  }
  let v = 0;
  if (key === 'kills') v = h.aveKills;
  else if (key === 'assists') v = h.aveAssists;
  else if (key === 'deaths') v = h.aveDeaths;
  else if (key === 'finalHits') v = h.aveFinalHits;
  else if (key === 'heroDamage') v = h.aveHeroDamage;
  else if (key === 'healing') v = h.aveHealing;
  else v = h.aveResistDamage;
  if (v > 0) return v;
  if (h.games > 0 && h[key] > 0) return h[key] / h.games;
  return 0;
}

export function HeroStatsPanel({ heroStats }: { heroStats: DashenHeroStatDto[] }) {
  const [queueFilter, setQueueFilter] = useState<'all' | QueueKey>('all');
  const [roleFilter, setRoleFilter] = useState<'all' | 'tank' | 'damage' | 'support'>('all');
  const [search, setSearch] = useState('');
  const [metricMode, setMetricMode] = useState<'avg' | 'per10' | 'total'>('avg');
  const [sorting, setSorting] = useState<SortingState>([{ id: 'games', desc: true }]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return (heroStats || []).filter((h) => {
      if (queueFilter !== 'all') {
        const hk = (h.queueType || '').toLowerCase();
        if (hk !== 'all' && normalizeQueueKey(hk) !== queueFilter) return false;
      }
      if (roleFilter !== 'all' && normalizeRoleFilter(h.roleName) !== roleFilter) return false;
      if (q && !(h.heroName || '').toLowerCase().includes(q)) return false;
      return true;
    });
  }, [heroStats, queueFilter, roleFilter, search]);

  // 每次切换 metricMode 重新投影 data 引用，避免 TanStack Table row._valuesCache 复用旧口径缓存。
  const tableRows = useMemo<HeroStatRow[]>(
    () =>
      filtered.map((h) => ({
        ...h,
        mKills: pickHeroMetric(h, metricMode, 'kills'),
        mAssists: pickHeroMetric(h, metricMode, 'assists'),
        mDeaths: pickHeroMetric(h, metricMode, 'deaths'),
        mFinalHits: pickHeroMetric(h, metricMode, 'finalHits'),
        mHeroDamage: pickHeroMetric(h, metricMode, 'heroDamage'),
        mHealing: pickHeroMetric(h, metricMode, 'healing'),
        mResistDamage: pickHeroMetric(h, metricMode, 'resistDamage'),
      })),
    [filtered, metricMode],
  );

  const columns = useMemo(() => {
    const digits = metricMode === 'total' ? 0 : 1;

    return [
      colHelper.accessor('heroName', {
        header: '英雄',
        cell: (info) => {
          const h = info.row.original;
          const icon = safeImageUrl(h.iconUrl);
          return (
            <div className="flex items-center gap-2 min-w-[145px]">
              {icon ? (
                <img src={icon} alt="" className="h-6 w-6 rounded object-cover bg-zinc-800 shrink-0" />
              ) : (
                <div className="h-6 w-6 rounded bg-zinc-800 shrink-0" />
              )}
              <div className="min-w-0">
                <div className="flex items-center gap-1.5">
                  <span className="font-medium text-zinc-100 truncate">{h.heroName}</span>
                  {h.heroLevel > 0 && (
                    <span className="text-[10px] text-zinc-400 tabular-nums shrink-0">Lv.{h.heroLevel}</span>
                  )}
                  {queueFilter === 'all' && (h.queueType === 'preset' || h.queueType === 'open') && (
                    <Badge variant="outline" className="text-[9px] px-1 py-0 leading-3.5">
                      {normalizeQueueKey(h.queueType) === 'open' ? '开放' : '预设'}
                    </Badge>
                  )}
                </div>
                {(h.heroRankText || (h.heroRankScore && h.heroRankScore > 0)) && (
                  <div className="text-[10px] text-amber-300/90 truncate tabular-nums">
                    {[h.heroRankText, h.heroRankScore && h.heroRankScore > 0 ? `${h.heroRankScore}分` : ''].filter(Boolean).join(' · ')}
                  </div>
                )}
              </div>
            </div>
          );
        },
      }),
      colHelper.accessor('roleName', {
        header: '职责',
        cell: (info) => (
          <span className={`rounded border px-1.5 py-0.5 text-[10px] ${getRoleBadgeClass(info.getValue())}`}>
            {getRoleShortLabel(info.getValue())}
          </span>
        ),
      }),
      colHelper.accessor('games', {
        header: '场次/胜场',
        cell: (info) => {
          const h = info.row.original;
          return (
            <div className="tabular-nums text-right">
              <span className="font-medium text-zinc-100">{formatNumber(info.getValue())}</span>
              <span className="ml-1 text-[10px] text-zinc-500">({formatNumber(h.wins)}胜)</span>
            </div>
          );
        },
      }),
      colHelper.accessor('playTimeSec', {
        header: '时长',
        cell: (info) => (
          <span className="tabular-nums text-[11px] text-zinc-400">
            {info.getValue() > 0 ? formatDuration(info.getValue()) : '-'}
          </span>
        ),
      }),
      colHelper.accessor('winRate', {
        header: '胜率',
        cell: (info) => {
          const v = Number(info.getValue()) || 0;
          const pctWidth = Math.max(0, Math.min(100, v));
          const good = v >= 50;
          return (
            <div className="inline-flex flex-col items-end gap-0.5 min-w-[58px]">
              <span className={`tabular-nums font-semibold ${good ? 'text-emerald-400' : 'text-zinc-300'}`}>
                {formatPct(info.getValue(), 1)}
              </span>
              <div className="h-1 w-12 overflow-hidden rounded-full bg-zinc-800">
                <div
                  className={`h-full rounded-full ${good ? 'bg-emerald-500' : 'bg-rose-500/80'}`}
                  style={{ width: `${pctWidth}%` }}
                />
              </div>
            </div>
          );
        },
      }),
      colHelper.accessor('mKills', {
        id: 'kills',
        header: '消灭',
        cell: (info) => <span className="tabular-nums text-zinc-200">{formatNumber(info.getValue(), digits)}</span>,
      }),
      colHelper.accessor('mAssists', {
        id: 'assists',
        header: '助攻',
        cell: (info) => <span className="tabular-nums text-zinc-300">{formatNumber(info.getValue(), digits)}</span>,
      }),
      colHelper.accessor('mDeaths', {
        id: 'deaths',
        header: '死亡',
        cell: (info) => <span className="tabular-nums text-zinc-400">{formatNumber(info.getValue(), digits)}</span>,
      }),
      colHelper.accessor('mFinalHits', {
        id: 'finalHits',
        header: '终结',
        cell: (info) => <span className="tabular-nums text-zinc-300">{formatNumber(info.getValue(), digits)}</span>,
      }),
      colHelper.accessor('mHeroDamage', {
        id: 'heroDamage',
        header: '伤害',
        cell: (info) => <span className="tabular-nums text-zinc-200">{formatNumber(info.getValue())}</span>,
      }),
      colHelper.accessor('mHealing', {
        id: 'healing',
        header: '治疗',
        cell: (info) => <span className="tabular-nums text-zinc-300">{formatNumber(info.getValue())}</span>,
      }),
      colHelper.accessor('mResistDamage', {
        id: 'resistDamage',
        header: '抵挡',
        cell: (info) => <span className="tabular-nums text-zinc-400">{formatNumber(info.getValue())}</span>,
      }),
      colHelper.accessor('weaponAccuracy', {
        header: '命中率',
        cell: (info) => {
          const v = info.getValue();
          return <span className="tabular-nums text-[11px] text-zinc-300">{v > 0 ? formatPct(v, 1) : '-'}</span>;
        },
      }),
      colHelper.accessor('critAccuracy', {
        header: '暴击率',
        cell: (info) => {
          const v = info.getValue();
          return <span className="tabular-nums text-[11px] text-zinc-400">{v > 0 ? formatPct(v, 1) : '-'}</span>;
        },
      }),
    ];
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [metricMode, queueFilter]);

  const table = useReactTable({
    data: tableRows,
    columns,
    state: { sorting },
    onSortingChange: setSorting,
    getCoreRowModel: getCoreRowModel(),
    getSortedRowModel: getSortedRowModel(),
  });

  const handleExport = () => {
    const modeLabel = metricMode === 'total' ? '累计' : metricMode === 'per10' ? '每10分钟' : '场均';
    const sortedRows = table.getRowModel().rows.map((r) => r.original);
    const digits = metricMode === 'total' ? 0 : 1;
    downloadCsv(
      `ow_season_heroes_${modeLabel}.csv`,
      ['英雄', '等级', '英雄段位', '英雄评分', '职责', '队列', '场次', '胜场', '时长(秒)', '胜率', `${modeLabel}消灭`, `${modeLabel}助攻`, `${modeLabel}死亡`, `${modeLabel}终结`, `${modeLabel}伤害`, `${modeLabel}治疗`, `${modeLabel}抵挡`, '命中率', '暴击率'],
      sortedRows.map((h) => [
        h.heroName,
        h.heroLevel || '',
        h.heroRankText || '',
        h.heroRankScore && h.heroRankScore > 0 ? h.heroRankScore : '',
        getRoleShortLabel(h.roleName),
        normalizeQueueKey(h.queueType) === 'open' ? '6v6 开放职责' : '预设职责',
        h.games,
        h.wins,
        h.playTimeSec,
        formatPct(h.winRate, 1),
        h.mKills.toFixed(digits),
        h.mAssists.toFixed(digits),
        h.mDeaths.toFixed(digits),
        h.mFinalHits.toFixed(digits),
        Math.round(h.mHeroDamage),
        Math.round(h.mHealing),
        Math.round(h.mResistDamage),
        h.weaponAccuracy > 0 ? formatPct(h.weaponAccuracy, 1) : '-',
        h.critAccuracy > 0 ? formatPct(h.critAccuracy, 1) : '-',
      ]),
    );
  };

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <SegmentedControl value={queueFilter} onChange={setQueueFilter} options={HERO_QUEUE_OPTIONS} />
        <Select
          value={roleFilter}
          onChange={(e) => setRoleFilter(e.target.value as 'all' | 'tank' | 'damage' | 'support')}
        >
          <option value="all">全部职责</option>
          <option value="tank">重装</option>
          <option value="damage">输出</option>
          <option value="support">支援</option>
        </Select>
        <div className="relative min-w-[140px] max-w-[220px] flex-1">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-zinc-500" />
          <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="搜索英雄..." className="pl-8" />
        </div>
        <div className="ml-auto flex items-center gap-2">
          <SegmentedControl
            value={metricMode}
            onChange={setMetricMode}
            options={[
              { value: 'avg', label: '场均' },
              { value: 'per10', label: '每10分钟' },
              { value: 'total', label: '赛季累计' },
            ]}
          />
          <Button variant="default" size="sm" onClick={handleExport} disabled={filtered.length === 0}>
            <Download className="h-3.5 w-3.5" />
            导出 CSV
          </Button>
        </div>
      </div>

      <Card className="overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-zinc-800 bg-zinc-900/95 text-[11px] text-zinc-400">
              {table.getHeaderGroups().map((hg) => (
                <tr key={hg.id}>
                  {hg.headers.map((header, idx) => {
                    const alignRight = idx >= 2;
                    return (
                      <th key={header.id} className={`px-2.5 py-2.5 font-medium whitespace-nowrap ${alignRight ? 'text-right' : ''}`}>
                        <button
                          type="button"
                          onClick={header.column.getToggleSortingHandler()}
                          className={`inline-flex items-center gap-1 hover:text-zinc-100 cursor-pointer ${alignRight ? 'justify-end' : ''}`}
                        >
                          {flexRender(header.column.columnDef.header, header.getContext())}
                          <ArrowUpDown className="h-3 w-3 opacity-50" />
                        </button>
                      </th>
                    );
                  })}
                </tr>
              ))}
            </thead>
            <tbody className="divide-y divide-zinc-800/65">
              {table.getRowModel().rows.length === 0 ? (
                <tr>
                  <td colSpan={columns.length} className="py-12 text-center text-zinc-500">
                    当前筛选条件下暂无赛季英雄数据
                  </td>
                </tr>
              ) : (
                table.getRowModel().rows.map((row) => (
                  <tr key={row.id} className="hover:bg-zinc-900/70 transition-colors">
                    {row.getVisibleCells().map((cell, idx) => (
                      <td
                        key={cell.id}
                        className={`px-2.5 py-2 whitespace-nowrap ${idx >= 2 ? 'text-right' : ''}`}
                      >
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
