import { useEffect, useMemo, useState } from 'react';
import {
  createColumnHelper,
  flexRender,
  getCoreRowModel,
  getSortedRowModel,
  useReactTable,
  type SortingState,
} from '@tanstack/react-table';
import {
  ArrowUpDown,
  Ban,
  BarChart3,
  Download,
  RefreshCw,
  Save,
  Search,
  StickyNote,
  Trash2,
  Trophy,
} from 'lucide-react';
import type {
  DashenLocalAnalyticsResponse,
  DashenLocalGroupStatDto,
  DashenLocalTrendPointDto,
  DashenMatchNoteDto,
} from '@/types/api';
import { apiGet, apiPost, ApiError } from '@/lib/api';
import { downloadCsv, formatDateTime, formatNumber, formatUnixTime } from '@/lib/utils';
import { Badge, Button, Card, Input, SegmentedControl } from '@/components/ui/primitives';
import { useToast } from '@/components/ui/toast';
import { formatPct, getMatchResultMeta, getRoleBadgeClass, getRoleShortLabel, QUICK_NOTE_TAGS } from './statsHelpers';

const groupColHelper = createColumnHelper<DashenLocalGroupStatDto>();

function TrendLineSvg({ points }: { points: DashenLocalTrendPointDto[] }) {
  if (!points || points.length === 0) {
    return <div className="py-10 text-center text-xs text-zinc-500">暂无近期走势数据</div>;
  }

  const width = 680;
  const height = 168;
  const padX = 32;
  const padTop = 18;
  const padBottom = 26;

  const series = points.map((p, idx) => ({
    idx,
    yVal: Number.isFinite(Number(p.netDelta)) ? Number(p.netDelta) : 0,
    p,
  }));

  const minY = Math.min(0, ...series.map((s) => s.yVal));
  const maxY = Math.max(0, ...series.map((s) => s.yVal));
  const spanY = Math.max(1, maxY - minY);

  const xOf = (idx: number) =>
    series.length === 1 ? width / 2 : padX + (idx / (series.length - 1)) * (width - padX * 2);
  const yOf = (val: number) => height - padBottom - ((val - minY) / spanY) * (height - padTop - padBottom);

  const zeroY = yOf(0);
  const polyPoints = series.map((s) => `${xOf(s.idx).toFixed(1)},${yOf(s.yVal).toFixed(1)}`).join(' ');

  return (
    <svg viewBox={`0 0 ${width} ${height}`} className="w-full h-[168px] select-none">
      <line
        x1={padX}
        y1={zeroY}
        x2={width - padX}
        y2={zeroY}
        stroke="#3f3f46"
        strokeDasharray="4 4"
        strokeWidth="1"
      />
      <text x={padX - 6} y={zeroY + 3} textAnchor="end" fill="#71717a" fontSize="10">
        0
      </text>
      <text x={padX - 6} y={padTop + 3} textAnchor="end" fill="#71717a" fontSize="10">
        {maxY > 0 ? `+${maxY}` : maxY}
      </text>
      <text x={padX - 6} y={height - padBottom + 3} textAnchor="end" fill="#71717a" fontSize="10">
        {minY}
      </text>
      <text x={padX} y={height - 6} textAnchor="start" fill="#52525b" fontSize="9.5">
        较早
      </text>
      <text x={width - padX} y={height - 6} textAnchor="end" fill="#52525b" fontSize="9.5">
        最新
      </text>
      <polyline fill="none" stroke="#f59e0b" strokeWidth="2.2" strokeLinejoin="round" strokeLinecap="round" points={polyPoints} />
      {series.map((s) => {
        const cx = xOf(s.idx);
        const cy = yOf(s.yVal);
        const fill = s.p.result === 'win' ? '#10b981' : s.p.result === 'loss' ? '#f43f5e' : '#71717a';
        const resLabel = s.p.result === 'win' ? '胜' : s.p.result === 'loss' ? '负' : '平';
        return (
          <circle key={s.p.matchId || s.idx} cx={cx} cy={cy} r={3.4} fill={fill} stroke="#09090b" strokeWidth="1.2">
            <title>
              {`${s.p.mapName || '-'} · ${s.p.heroName || '-'} · ${resLabel} · K/D/A ${s.p.kills}/${s.p.deaths}/${s.p.assists} · 净胜 ${s.yVal >= 0 ? `+${s.yVal}` : s.yVal}`}
            </title>
          </circle>
        );
      })}
    </svg>
  );
}

function GroupStatsTable({
  title,
  rows,
  showSubLabel,
  exportName,
}: {
  title: string;
  rows: DashenLocalGroupStatDto[];
  showSubLabel?: boolean;
  exportName: string;
}) {
  const [sorting, setSorting] = useState<SortingState>([{ id: 'games', desc: true }]);

  const columns = useMemo(
    () => [
      groupColHelper.accessor('label', {
        header: showSubLabel ? '地图 / 擅长英雄' : '英雄 / 职责',
        cell: (info) => {
          const r = info.row.original;
          return (
            <div>
              <div className="font-medium text-zinc-100">{r.label}</div>
              {r.subLabel && (
                <div className={`text-[10px] ${showSubLabel ? 'text-amber-300/90' : 'text-zinc-400'}`}>{r.subLabel}</div>
              )}
            </div>
          );
        },
      }),
      groupColHelper.accessor('games', {
        header: '场次',
        cell: (info) => <span className="tabular-nums font-medium text-zinc-200">{info.getValue()}</span>,
      }),
      groupColHelper.accessor('winRate', {
        header: '胜率',
        cell: (info) => {
          const r = info.row.original;
          const v = Number(info.getValue()) || 0;
          const isHigh = v >= 50;
          return (
            <span className={`tabular-nums font-semibold ${isHigh ? 'text-emerald-400' : 'text-zinc-300'}`}>
              {formatPct(v, 1)}
              <span className="ml-1 text-[10px] font-normal text-zinc-500">
                ({r.wins}/{r.losses}{r.draws > 0 ? `/${r.draws}` : ''})
              </span>
            </span>
          );
        },
      }),
      groupColHelper.accessor('draws', {
        header: '平局',
        cell: (info) => <span className="tabular-nums text-zinc-500">{info.getValue() || 0}</span>,
      }),
      groupColHelper.accessor('avgKills', {
        header: '均K',
        cell: (info) => <span className="tabular-nums text-zinc-200">{formatNumber(info.getValue(), 1)}</span>,
      }),
      groupColHelper.accessor('avgDeaths', {
        header: '均D',
        cell: (info) => <span className="tabular-nums text-zinc-400">{formatNumber(info.getValue(), 1)}</span>,
      }),
      groupColHelper.accessor('avgDamage', {
        header: '均伤',
        cell: (info) => <span className="tabular-nums text-zinc-200">{formatNumber(info.getValue())}</span>,
      }),
      groupColHelper.accessor('avgHealing', {
        header: '均疗',
        cell: (info) => <span className="tabular-nums text-zinc-300">{formatNumber(info.getValue())}</span>,
      }),
    ],
    [showSubLabel],
  );

  const table = useReactTable({
    data: rows,
    columns,
    state: { sorting },
    onSortingChange: setSorting,
    getCoreRowModel: getCoreRowModel(),
    getSortedRowModel: getSortedRowModel(),
  });

  const handleExport = () => {
    downloadCsv(
      exportName,
      ['名称', '副标签', '场次', '胜', '负', '平', '胜率', '均消灭', '均死亡', '均伤害', '均治疗'],
      rows.map((r) => [
        r.label,
        r.subLabel,
        r.games,
        r.wins,
        r.losses,
        r.draws,
        formatPct(r.winRate, 1),
        r.avgKills.toFixed(1),
        r.avgDeaths.toFixed(1),
        Math.round(r.avgDamage),
        Math.round(r.avgHealing),
      ]),
    );
  };

  return (
    <Card className="overflow-hidden">
      <div className="flex items-center justify-between border-b border-zinc-800 px-3.5 py-2.5">
        <span className="text-xs font-semibold text-zinc-100">
          {title} <span className="text-zinc-500 font-normal">({rows.length})</span>
        </span>
        <Button variant="ghost" size="xs" onClick={handleExport} disabled={rows.length === 0}>
          <Download className="h-3 w-3" />
          导出 CSV
        </Button>
      </div>
      <div className="overflow-x-auto">
        <table className="w-full text-left text-xs">
          <thead className="border-b border-zinc-800 bg-zinc-900/90 text-[11px] text-zinc-400">
            {table.getHeaderGroups().map((hg) => (
              <tr key={hg.id}>
                {hg.headers.map((header) => (
                  <th key={header.id} className="px-3 py-2 font-medium whitespace-nowrap">
                    <button
                      type="button"
                      onClick={header.column.getToggleSortingHandler()}
                      className="inline-flex items-center gap-1 hover:text-zinc-100 cursor-pointer"
                    >
                      {flexRender(header.column.columnDef.header, header.getContext())}
                      <ArrowUpDown className="h-3 w-3 opacity-55" />
                    </button>
                  </th>
                ))}
              </tr>
            ))}
          </thead>
          <tbody className="divide-y divide-zinc-800/60">
            {table.getRowModel().rows.length === 0 ? (
              <tr>
                <td colSpan={columns.length} className="py-10 text-center text-zinc-500">
                  暂无数据
                </td>
              </tr>
            ) : (
              table.getRowModel().rows.map((row) => (
                <tr key={row.id} className="hover:bg-zinc-900/60">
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
  );
}

export function AnalyticsView({ onNotesChanged }: { onNotesChanged?: () => void } = {}) {
  const { toast } = useToast();
  const [tab, setTab] = useState<'overview' | 'maps' | 'notes'>('overview');
  const [analytics, setAnalytics] = useState<DashenLocalAnalyticsResponse | null>(null);
  const [notesMap, setNotesMap] = useState<Record<string, DashenMatchNoteDto>>({});
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [search, setSearch] = useState('');

  const [editingId, setEditingId] = useState<string | null>(null);
  const [editText, setEditText] = useState('');
  const [editTags, setEditTags] = useState<string[]>([]);

  const loadAll = async () => {
    setLoading(true);
    setError('');
    try {
      const [aResp, nResp] = await Promise.all([
        apiGet<DashenLocalAnalyticsResponse>('/api/dashen/local-analytics'),
        apiGet<{ notes?: Record<string, DashenMatchNoteDto> }>('/api/dashen/match-notes'),
      ]);
      setAnalytics(aResp);
      setNotesMap(nResp.notes || {});
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '加载本地分析失败');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadAll();
  }, []);

  const filteredMaps = useMemo(() => {
    const q = search.trim().toLowerCase();
    const list = analytics?.maps || [];
    if (!q) return list;
    return list.filter((m) => m.label.toLowerCase().includes(q) || (m.subLabel || '').toLowerCase().includes(q));
  }, [analytics, search]);

  const filteredHeroes = useMemo(() => {
    const q = search.trim().toLowerCase();
    const list = analytics?.heroes || [];
    if (!q) return list;
    return list.filter((h) => h.label.toLowerCase().includes(q));
  }, [analytics, search]);

  const notesList = useMemo(() => {
    const q = search.trim().toLowerCase();
    return Object.values(notesMap)
      .sort((a, b) => Date.parse(b.updatedAt || '') - Date.parse(a.updatedAt || ''))
      .filter((n) => {
        if (!q) return true;
        return (
          (n.matchId || '').toLowerCase().includes(q) ||
          (n.note || '').toLowerCase().includes(q) ||
          (n.tags || []).some((t) => t.toLowerCase().includes(q))
        );
      });
  }, [notesMap, search]);

  const handleSaveNote = async (matchId: string, note: string, tags: string[]) => {
    try {
      const resp = await apiPost<{ ok: boolean; note?: DashenMatchNoteDto | null; deleted?: boolean }>(
        '/api/dashen/match-notes',
        { matchId, note, tags },
      );
      setNotesMap((prev) => {
        const next = { ...prev };
        if (resp.deleted || !resp.note) {
          delete next[matchId];
        } else {
          next[matchId] = resp.note;
        }
        return next;
      });
      setEditingId(null);
      onNotesChanged?.();
      toast(resp.deleted || !resp.note ? '已删除笔记' : '已更新笔记', 'success');
    } catch (err) {
      toast(err instanceof ApiError ? err.message : '操作失败', 'error');
    }
  };

  const handleExportCombinedCsv = () => {
    const headers = ['类型', '名称', '副标签', '场次', '胜', '负', '平', '胜率', '均消灭', '均死亡', '均伤害', '均治疗'];
    const mapRows = (analytics?.maps || []).map((r) => [
      '地图',
      r.label,
      r.subLabel,
      r.games,
      r.wins,
      r.losses,
      r.draws,
      formatPct(r.winRate, 1),
      r.avgKills.toFixed(1),
      r.avgDeaths.toFixed(1),
      Math.round(r.avgDamage),
      Math.round(r.avgHealing),
    ]);
    const heroRows = (analytics?.heroes || []).map((r) => [
      '英雄',
      r.label,
      r.subLabel,
      r.games,
      r.wins,
      r.losses,
      r.draws,
      formatPct(r.winRate, 1),
      r.avgKills.toFixed(1),
      r.avgDeaths.toFixed(1),
      Math.round(r.avgDamage),
      Math.round(r.avgHealing),
    ]);
    downloadCsv('ow_local_analytics_combined.csv', headers, [...mapRows, ...heroRows]);
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-base font-semibold text-zinc-50 flex items-center gap-2">
            <BarChart3 className="h-4.5 w-4.5 text-amber-400" />
            本地深度分析与复盘
            <Badge variant="outline">0 网络请求</Badge>
          </h1>
          <p className="mt-0.5 text-xs text-zinc-400">
            完全基于本地已缓存对局详情与复盘笔记实时统计，秒开不触发大神频控。
          </p>
        </div>
        <Button variant="default" size="sm" onClick={loadAll} disabled={loading}>
          <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
          重新计算
        </Button>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2">
        <SegmentedControl
          value={tab}
          onChange={setTab}
          options={[
            { value: 'overview', label: '概览与走势' },
            { value: 'maps', label: '地图与英雄榜' },
            { value: 'notes', label: '复盘笔记', badge: Object.keys(notesMap).length },
          ]}
        />
        {tab !== 'overview' && (
          <div className="relative min-w-[200px] max-w-xs flex-1">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-zinc-500" />
            <Input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={tab === 'notes' ? '搜索笔记内容、标签或 ID...' : '搜索地图或英雄...'}
              className="pl-8"
            />
          </div>
        )}
      </div>

      {error && (
        <div className="rounded-lg border border-rose-500/35 bg-rose-500/10 px-3 py-2 text-xs text-rose-200">{error}</div>
      )}

      {tab === 'overview' && analytics && (
        <div className="space-y-4">
          {analytics.notice && (
            <div className="rounded-lg border border-amber-500/25 bg-amber-500/8 px-3 py-2 text-xs text-amber-200">
              {analytics.notice}
            </div>
          )}

          {analytics.selfMatches === 0 && (
            <Card className="p-4 text-center space-y-1.5 border-dashed border-zinc-700/80">
              <div className="text-xs font-semibold text-zinc-200">尚未检测到本人对局样本</div>
              <p className="text-[11px] text-zinc-400">
                请先在「国服战绩」页面登录并查询自己的对局，然后点击「缓存前10局详情」或点开任意对局详情，即可自动生成离线胜率与走势分析。
              </p>
            </Card>
          )}

          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            <Card className="p-3">
              <div className="text-[11px] text-zinc-400">已缓存对局</div>
              <div className="mt-1 text-lg font-semibold text-zinc-100 tabular-nums">{analytics.totalCachedMatches}</div>
            </Card>
            <Card className="p-3">
              <div className="text-[11px] text-zinc-400">本人样本场次</div>
              <div className="mt-1 text-lg font-semibold text-zinc-100 tabular-nums">{analytics.selfMatches}</div>
            </Card>
            <Card className="p-3">
              <div className="text-[11px] text-zinc-400">本地样本胜率</div>
              <div className="mt-1 text-lg font-semibold text-emerald-400 tabular-nums">
                {formatPct(analytics.winRate, 1)}
              </div>
              <div className="text-[10px] text-zinc-500 tabular-nums">
                {analytics.wins}胜 / {analytics.losses}负 / {analytics.draws}平
              </div>
            </Card>
            <Card className="p-3">
              <div className="text-[11px] text-zinc-400">含 Ban 局样本</div>
              <div className="mt-1 text-lg font-semibold text-amber-300 tabular-nums">{analytics.banEnabledMatches}</div>
            </Card>
          </div>

          <Card className="p-4">
            <div className="mb-2 flex items-center justify-between">
              <span className="text-xs font-semibold text-zinc-100">近 30 局净胜负走势</span>
              <span className="text-[11px] text-zinc-500">悬停节点查看地图、英雄与结果</span>
            </div>
            <TrendLineSvg points={analytics.recentTrend || []} />
          </Card>

          {analytics.records && analytics.records.length > 0 && (
            <div className="space-y-2">
              <div className="flex items-center gap-1.5 text-xs font-semibold text-zinc-200">
                <Trophy className="h-3.5 w-3.5 text-amber-400" />
                个人本地纪录墙
              </div>
              <div className="grid grid-cols-2 lg:grid-cols-3 gap-3">
                {analytics.records.slice(0, 6).map((rec) => {
                  const resMeta = rec.result ? getMatchResultMeta(rec.result) : null;
                  return (
                    <Card key={rec.key} className="p-3 hover:border-amber-500/35 transition-colors">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[11px] text-zinc-400 truncate">{rec.title}</span>
                        {resMeta && resMeta.key !== 'unknown' && (
                          <Badge variant={resMeta.badgeVariant} className="text-[10px] px-1.5 py-0">
                            {resMeta.label}
                          </Badge>
                        )}
                      </div>
                      <div className="mt-1 text-lg font-bold text-amber-300 tabular-nums">{rec.valueText}</div>
                      <div className="mt-1 flex items-center justify-between text-[11px] text-zinc-500">
                        <span className="truncate">{rec.heroName || '-'} · {rec.mapName || '-'}</span>
                        <span className="tabular-nums shrink-0">{formatUnixTime(rec.beginTs)}</span>
                      </div>
                    </Card>
                  );
                })}
              </div>
            </div>
          )}

          <div className="grid grid-cols-1 lg:grid-cols-3 gap-3">
            <Card className="p-3.5 space-y-2.5">
              <div className="text-xs font-semibold text-zinc-200">开黑人数胜率</div>
              {(analytics.partySizes || []).length === 0 ? (
                <div className="py-4 text-center text-xs text-zinc-500">暂无数据</div>
              ) : (
                <div className="space-y-2.5">
                  {analytics.partySizes.map((ps) => {
                    const wr = Math.max(0, Math.min(100, Number(ps.winRate) || 0));
                    return (
                      <div key={ps.key} className="space-y-1 text-xs tabular-nums">
                        <div className="flex items-center justify-between">
                          <span className="text-zinc-300">{ps.label}</span>
                          <span className="flex items-center gap-2">
                            <span className="text-zinc-500 text-[11px]">
                              {ps.wins}胜{ps.losses}负{ps.draws > 0 ? `${ps.draws}平` : ''}
                            </span>
                            <span className={`font-semibold w-11 text-right ${wr >= 50 ? 'text-emerald-400' : 'text-rose-400'}`}>
                              {formatPct(ps.winRate, 0)}
                            </span>
                          </span>
                        </div>
                        <div className="h-1.5 w-full overflow-hidden rounded-full bg-zinc-800">
                          <div className={`h-full rounded-full ${wr >= 50 ? 'bg-emerald-500' : 'bg-rose-500/80'}`} style={{ width: `${wr}%` }} />
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </Card>

            <Card className="p-3.5 space-y-2.5">
              <div className="text-xs font-semibold text-zinc-200">时段胜率分布</div>
              {(analytics.timeBuckets || []).length === 0 ? (
                <div className="py-4 text-center text-xs text-zinc-500">暂无数据</div>
              ) : (
                <div className="space-y-2.5">
                  {analytics.timeBuckets.map((tb) => {
                    const wr = Math.max(0, Math.min(100, Number(tb.winRate) || 0));
                    return (
                      <div key={tb.key} className="space-y-1 text-xs tabular-nums">
                        <div className="flex items-center justify-between">
                          <span className="text-zinc-300">{tb.label}</span>
                          <span className="flex items-center gap-2">
                            <span className="text-zinc-500 text-[11px]">
                              {tb.wins}胜{tb.losses}负{tb.draws > 0 ? `${tb.draws}平` : ''}
                            </span>
                            <span className="font-semibold text-amber-300 w-11 text-right">
                              {formatPct(tb.winRate, 0)}
                            </span>
                          </span>
                        </div>
                        <div className="h-1.5 w-full overflow-hidden rounded-full bg-zinc-800">
                          <div className="h-full rounded-full bg-amber-400/90" style={{ width: `${wr}%` }} />
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </Card>

            <Card className="p-3.5 space-y-2">
              <div className="flex items-center gap-1.5 text-xs font-semibold text-zinc-200">
                <Ban className="h-3.5 w-3.5 text-rose-400" />
                常见被 Ban 英雄
              </div>
              {(analytics.topBannedHeroes || []).length === 0 ? (
                <div className="py-4 text-center text-xs text-zinc-500">暂无 Ban 局数据</div>
              ) : (
                <div className="space-y-1.5">
                  {analytics.topBannedHeroes.slice(0, 12).map((b) => (
                    <div key={b.heroName} className="flex items-center justify-between gap-2 text-xs tabular-nums">
                      <span className="flex items-center gap-1.5 min-w-0">
                        <span className="text-zinc-200 truncate">{b.heroName}</span>
                        {b.roleName && (
                          <span className={`rounded border px-1 py-0 text-[9px] leading-3.5 shrink-0 ${getRoleBadgeClass(b.roleName)}`}>
                            {getRoleShortLabel(b.roleName)}
                          </span>
                        )}
                      </span>
                      <span className="flex items-center gap-2 shrink-0">
                        <span className="text-zinc-500">{b.totalBans}次</span>
                        <span className="font-medium text-rose-300 w-11 text-right">{formatPct(b.banRate, 0)}</span>
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </Card>
          </div>
        </div>
      )}

      {tab === 'maps' && (
        <div className="space-y-4">
          <div className="flex justify-end">
            <Button
              variant="default"
              size="xs"
              onClick={handleExportCombinedCsv}
              disabled={!analytics || ((analytics.maps?.length || 0) === 0 && (analytics.heroes?.length || 0) === 0)}
            >
              <Download className="h-3 w-3" />
              导出地图+英雄汇总 CSV
            </Button>
          </div>
          <GroupStatsTable
            title="地图胜率榜"
            rows={filteredMaps}
            showSubLabel
            exportName="ow_local_maps_stats.csv"
          />
          <GroupStatsTable
            title="英雄胜率榜"
            rows={filteredHeroes}
            exportName="ow_local_heroes_stats.csv"
          />
        </div>
      )}

      {tab === 'notes' && (
        <div className="space-y-2.5">
          {notesList.length === 0 ? (
            <Card className="py-12 text-center text-xs text-zinc-500">
              <StickyNote className="mx-auto mb-2 h-6 w-6 text-zinc-700" />
              暂无复盘笔记。可在任意对局详情弹窗底部添加。
            </Card>
          ) : (
            notesList.map((n) => {
              const isEditing = editingId === n.matchId;
              return (
                <Card key={n.matchId} className="p-3.5 space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2 min-w-0">
                      <span className="text-xs font-mono text-zinc-300 truncate">{n.matchId}</span>
                      <span className="text-[11px] text-zinc-500">{formatDateTime(n.updatedAt)}</span>
                    </div>
                    <div className="flex items-center gap-1">
                      {!isEditing && (
                        <Button
                          variant="ghost"
                          size="xs"
                          onClick={() => {
                            setEditingId(n.matchId);
                            setEditText(n.note || '');
                            setEditTags(n.tags || []);
                          }}
                        >
                          编辑
                        </Button>
                      )}
                      <Button
                        variant="ghost"
                        size="xs"
                        className="text-rose-400 hover:text-rose-300"
                        onClick={() => handleSaveNote(n.matchId, '', [])}
                      >
                        <Trash2 className="h-3 w-3" />
                        删除
                      </Button>
                    </div>
                  </div>

                  {isEditing ? (
                    <div className="space-y-2">
                      <div className="flex flex-wrap gap-1.5">
                        {QUICK_NOTE_TAGS.map((tag) => {
                          const active = editTags.includes(tag);
                          return (
                            <button
                              key={tag}
                              type="button"
                              onClick={() =>
                                setEditTags((prev) =>
                                  prev.includes(tag) ? prev.filter((x) => x !== tag) : [...prev, tag],
                                )
                              }
                              className={`rounded-full border px-2 py-0.5 text-[11px] cursor-pointer ${
                                active
                                  ? 'border-amber-500/45 bg-amber-500/18 text-amber-200'
                                  : 'border-zinc-800 bg-zinc-950 text-zinc-400'
                              }`}
                            >
                              {tag}
                            </button>
                          );
                        })}
                      </div>
                      <textarea
                        value={editText}
                        onChange={(e) => setEditText(e.target.value)}
                        rows={3}
                        className="w-full rounded-md border border-zinc-800 bg-zinc-950 px-3 py-2 text-xs text-zinc-100 focus:outline-none focus:border-amber-500/70"
                      />
                      <div className="flex justify-end gap-1.5">
                        <Button variant="ghost" size="xs" onClick={() => setEditingId(null)}>
                          取消
                        </Button>
                        <Button
                          variant="amber"
                          size="xs"
                          onClick={() => handleSaveNote(n.matchId, editText.trim(), editTags)}
                        >
                          <Save className="h-3 w-3" />
                          保存
                        </Button>
                      </div>
                    </div>
                  ) : (
                    <>
                      {n.tags && n.tags.length > 0 && (
                        <div className="flex flex-wrap gap-1">
                          {n.tags.map((t) => (
                            <Badge key={t} variant="amber">{t}</Badge>
                          ))}
                        </div>
                      )}
                      <p className="text-xs text-zinc-200 whitespace-pre-wrap leading-relaxed">
                        {n.note || '（无文字内容）'}
                      </p>
                    </>
                  )}
                </Card>
              );
            })
          )}
        </div>
      )}
    </div>
  );
}
