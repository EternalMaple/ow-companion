import { useEffect, useMemo, useRef, useState } from 'react';
import {
  createColumnHelper,
  flexRender,
  getCoreRowModel,
  getSortedRowModel,
  useReactTable,
  type ColumnDef,
  type SortingState,
} from '@tanstack/react-table';
import { ArrowUpDown, Ban, Copy, Film, RefreshCw, Save, Shield, Swords, Trash2, Users } from 'lucide-react';
import type {
  DashenMatchDetailResponse,
  DashenMatchNoteDto,
  DashenMatchPlayerDto,
  VideoItem,
} from '@/types/api';
import { apiGet, apiPost, ApiError } from '@/lib/api';
import { copyTextSafe, formatDuration, formatNumber, formatUnixTime, safeImageUrl } from '@/lib/utils';
import { Sheet } from '@/components/ui/dialog';
import { Badge, Button, SegmentedControl } from '@/components/ui/primitives';
import { useToast } from '@/components/ui/toast';
import {
  findLinkedPotgVideos,
  formatPct,
  getMatchResultMeta,
  getPartyBadgeColor,
  getPartyBadgeLabel,
  getRoleBadgeClass,
  getRoleShortLabel,
  QUICK_NOTE_TAGS,
} from './statsHelpers';

export interface MatchDetailSheetProps {
  open: boolean;
  onClose: () => void;
  matchId: string | null;
  customerToken: string;
  gameMode: string;
  season?: string;
  videos?: VideoItem[];
  onOpenVideo?: (videoId: string) => void;
  initialNote?: DashenMatchNoteDto | null;
  isStandalonePopup?: boolean;
  onNoteSaved: (matchId: string, note: DashenMatchNoteDto | null) => void;
  onNavigatePlayer?: (target: { battleTag: string; customerToken?: string }) => void;
  onOpenCompare?: (target: { battleTag: string; customerToken?: string }) => void;
}

const playerColHelper = createColumnHelper<DashenMatchPlayerDto>();

function sortPlayersByParty(players: DashenMatchPlayerDto[]): DashenMatchPlayerDto[] {
  return [...players].sort((a, b) => {
    const ga = a.partyGroup > 0 ? a.partyGroup : 9999;
    const gb = b.partyGroup > 0 ? b.partyGroup : 9999;
    if (ga !== gb) return ga - gb;
    if (a.isSelf !== b.isSelf) return a.isSelf ? -1 : 1;
    return 0;
  });
}

function summarizeParties(players: DashenMatchPlayerDto[]): { label: string; count: number }[] {
  const counts = new Map<number, number>();
  for (const p of players) {
    if (p.partyGroup > 0) counts.set(p.partyGroup, (counts.get(p.partyGroup) || 0) + 1);
  }
  const sizeCounts = new Map<number, number>();
  for (const size of counts.values()) {
    if (size >= 2) sizeCounts.set(size, (sizeCounts.get(size) || 0) + 1);
  }
  const labelOf = (s: number) => (s === 2 ? '双排' : s === 3 ? '三排' : s === 4 ? '四排' : s === 5 ? '五排' : `${s}排`);
  return Array.from(sizeCounts.entries())
    .sort((a, b) => a[0] - b[0])
    .map(([size, count]) => ({ label: labelOf(size), count }));
}

function TeamTable({
  title,
  players,
  metricMode,
  density,
  durationSec,
  accentClass,
  sorting,
  onSortingChange,
  onClickPlayer,
  onOpenCompare,
}: {
  title: string;
  players: DashenMatchPlayerDto[];
  metricMode: 'total' | 'per10';
  density: 'compact' | 'full';
  durationSec: number;
  accentClass: string;
  sorting: SortingState;
  onSortingChange: (updater: SortingState | ((old: SortingState) => SortingState)) => void;
  onClickPlayer: (p: DashenMatchPlayerDto) => void;
  onOpenCompare?: (target: { battleTag: string; customerToken?: string }) => void;
}) {
  const factor = metricMode === 'per10' && durationSec >= 60 ? 600 / durationSec : 1;
  const teamDamageSum = useMemo(() => Math.max(1, players.reduce((s, p) => s + (Number(p.heroDamage) || 0), 0)), [players]);
  const teamHealSum = useMemo(() => Math.max(1, players.reduce((s, p) => s + (Number(p.healing) || 0), 0)), [players]);
  const partySummary = useMemo(() => summarizeParties(players), [players]);
  const displayPlayers = useMemo(
    () => (sorting.length === 0 ? sortPlayersByParty(players) : players),
    [players, sorting.length],
  );

  const columns = useMemo(
    () => {
      const base: ColumnDef<DashenMatchPlayerDto, any>[] = [
        playerColHelper.accessor('battleTag', {
          header: '玩家 / 英雄',
          cell: (info) => {
            const p = info.row.original;
            const icon = safeImageUrl(p.heroIcon);
            const isOtherRoleFallback = !!(p.isRanked && p.rankRoleName);
            const rankParts = [p.rankText];
            if (p.rankRoleName) rankParts.push(p.rankRoleName);
            if (p.rankSeason) rankParts.push(`S${p.rankSeason}`);
            const rankBadgeText = p.isRanked && p.rankText
              ? rankParts.filter(Boolean).join(' · ')
              : p.rankText || '';
            return (
              <div className="flex items-center gap-2 min-w-[185px]">
                {icon ? (
                  <img src={icon} alt="" className="h-7 w-7 rounded object-cover bg-zinc-800 shrink-0" />
                ) : (
                  <div className="h-7 w-7 rounded bg-zinc-800 shrink-0" />
                )}
                <div className="min-w-0">
                  <div className="flex items-center gap-1 flex-wrap">
                    <button
                      type="button"
                      onClick={() => onClickPlayer(p)}
                      className={`text-xs font-medium truncate max-w-[125px] hover:underline cursor-pointer ${
                        p.isSelf ? 'text-amber-300 font-semibold' : 'text-zinc-100'
                      }`}
                    >
                      {p.battleTag || '未知玩家'}
                    </button>
                    {p.isSelf && <Badge variant="amber">本人</Badge>}
                    {p.partyGroup > 0 && (
                      <span className={`rounded border px-1 py-0 text-[10px] leading-4 ${getPartyBadgeColor(p.partyGroup)}`}>
                        {getPartyBadgeLabel(p.partyGroup)}
                      </span>
                    )}
                    {p.encounterCount >= 2 && (
                      <Badge variant="info" title={p.encounterSummaryText || ''}>
                        遇{p.encounterCount}
                      </Badge>
                    )}
                  </div>
                  <div className="flex items-center gap-1 text-[10px] text-zinc-400 flex-wrap">
                    <span className={`rounded border px-1 leading-4 ${getRoleBadgeClass(p.roleName)}`}>
                      {getRoleShortLabel(p.roleName)}
                    </span>
                    <span>{p.heroName || '-'}</span>
                    {rankBadgeText && (
                      <span
                        title={
                          isOtherRoleFallback
                            ? `该玩家本局游玩职责暂无段位，以下为其他职责参考段位（${p.rankRoleName}）`
                            : undefined
                        }
                        className={`rounded border px-1 leading-4 text-[9.5px] ${
                          isOtherRoleFallback
                            ? 'border-sky-500/35 bg-sky-500/10 text-sky-200'
                            : p.isRanked
                              ? 'border-amber-500/35 bg-amber-500/10 text-amber-200'
                              : 'border-zinc-700/80 bg-zinc-900 text-zinc-500'
                        }`}
                      >
                        {rankBadgeText}
                      </span>
                    )}
                  </div>
                </div>
              </div>
            );
          },
        }),
        playerColHelper.accessor('kills', {
          header: 'K',
          cell: (info) => {
            const p = info.row.original;
            return (
              <span className={`tabular-nums ${p.killMax ? 'text-amber-300 font-semibold' : 'text-zinc-200'}`}>
                {formatNumber(info.getValue() * factor, metricMode === 'per10' ? 1 : 0)}
              </span>
            );
          },
        }),
        playerColHelper.accessor('assists', {
          header: 'A',
          cell: (info) => (
            <span className="tabular-nums text-zinc-300">
              {formatNumber(info.getValue() * factor, metricMode === 'per10' ? 1 : 0)}
            </span>
          ),
        }),
        playerColHelper.accessor('deaths', {
          header: 'D',
          cell: (info) => (
            <span className="tabular-nums text-zinc-400">
              {formatNumber(info.getValue() * factor, metricMode === 'per10' ? 1 : 0)}
            </span>
          ),
        }),
        playerColHelper.accessor('finalHits', {
          header: '终结',
          cell: (info) => (
            <span className="tabular-nums text-zinc-300">
              {formatNumber(info.getValue() * factor, metricMode === 'per10' ? 1 : 0)}
            </span>
          ),
        }),
        playerColHelper.accessor('heroDamage', {
          header: '伤害',
          cell: (info) => {
            const p = info.row.original;
            const share = Math.max(0, Math.min(100, ((Number(info.getValue()) || 0) / teamDamageSum) * 100));
            return (
              <div className="inline-flex flex-col items-end gap-0.5 min-w-[54px]">
                <span className={`tabular-nums ${p.heroDamageMax ? 'text-amber-300 font-semibold' : 'text-zinc-200'}`}>
                  {formatNumber(info.getValue() * factor)}
                </span>
                <div className="h-1 w-12 overflow-hidden rounded-full bg-zinc-800" title={`队内占比 ${share.toFixed(1)}%`}>
                  <div className="h-full rounded-full bg-amber-400/80" style={{ width: `${share}%` }} />
                </div>
              </div>
            );
          },
        }),
        playerColHelper.accessor('healing', {
          header: '治疗',
          cell: (info) => {
            const p = info.row.original;
            const share = Math.max(0, Math.min(100, ((Number(info.getValue()) || 0) / teamHealSum) * 100));
            return (
              <div className="inline-flex flex-col items-end gap-0.5 min-w-[54px]">
                <span className={`tabular-nums ${p.cureMax ? 'text-emerald-300 font-semibold' : 'text-zinc-200'}`}>
                  {formatNumber(info.getValue() * factor)}
                </span>
                <div className="h-1 w-12 overflow-hidden rounded-full bg-zinc-800" title={`队内占比 ${share.toFixed(1)}%`}>
                  <div className="h-full rounded-full bg-emerald-400/80" style={{ width: `${share}%` }} />
                </div>
              </div>
            );
          },
        }),
        playerColHelper.accessor('resistDamage', {
          header: '抵挡',
          cell: (info) => {
            const p = info.row.original;
            return (
              <span className={`tabular-nums ${p.resistDamageMax ? 'text-sky-300 font-semibold' : 'text-zinc-300'}`}>
                {formatNumber(info.getValue() * factor)}
              </span>
            );
          },
        }),
      ];

      if (density === 'full') {
        base.push(
          playerColHelper.accessor('damageTaken', {
            header: '承伤',
            cell: (info) => (
              <span className="tabular-nums text-rose-300/85">
                {formatNumber(info.getValue() * factor)}
              </span>
            ),
          }),
          playerColHelper.accessor('healingTaken', {
            header: '受疗',
            cell: (info) => (
              <span className="tabular-nums text-emerald-300/85">
                {formatNumber(info.getValue() * factor)}
              </span>
            ),
          }),
          playerColHelper.accessor('objectiveTimeSec', {
            header: '目标时间',
            cell: (info) => (
              <span className="tabular-nums text-zinc-400">
                {info.getValue() > 0 ? formatDuration(info.getValue()) : '-'}
              </span>
            ),
          }),
          playerColHelper.accessor('endorsedCount', {
            header: '获赞',
            cell: (info) => (
              <span className="tabular-nums text-amber-300/80">
                {info.getValue() > 0 ? info.getValue() : '-'}
              </span>
            ),
          }),
        );
      }

      base.push(
        playerColHelper.display({
          id: 'pk',
          header: '',
          cell: (info) => {
            const p = info.row.original;
            if (!onOpenCompare || p.isSelf || (!p.battleTag && !p.customerToken)) return null;
            return (
              <button
                type="button"
                title="与该玩家 PK"
                onClick={() => onOpenCompare({ battleTag: p.battleTag, customerToken: p.customerToken })}
                className="rounded p-1 text-zinc-500 hover:bg-zinc-800 hover:text-amber-300 cursor-pointer"
              >
                <Swords className="h-3.5 w-3.5" />
              </button>
            );
          },
        }),
      );

      return base;
    },
    [density, factor, metricMode, onClickPlayer, onOpenCompare, teamDamageSum, teamHealSum],
  );

  const table = useReactTable({
    data: displayPlayers,
    columns,
    state: { sorting },
    onSortingChange,
    getCoreRowModel: getCoreRowModel(),
    getSortedRowModel: getSortedRowModel(),
  });

  return (
    <div className="rounded-lg border border-zinc-800/90 bg-zinc-900/40 overflow-hidden">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-zinc-800/80 px-3 py-2">
        <div className="flex items-center gap-2 flex-wrap">
          <span className={`text-xs font-semibold ${accentClass}`}>{title}</span>
          {partySummary.length > 0 && (
            <span className="inline-flex items-center gap-1 rounded border border-zinc-700/80 bg-zinc-950/70 px-1.5 py-0.5 text-[10px] text-zinc-300">
              <Users className="h-2.5 w-2.5 text-amber-400" />
              {partySummary.map((ps) => `${ps.label} ×${ps.count}`).join(' · ')}
            </span>
          )}
        </div>
        <span className="text-[11px] text-zinc-500 tabular-nums">{players.length} 名玩家</span>
      </div>
      <div className="overflow-x-auto">
        <table className="w-full text-left text-xs">
          <thead className="bg-zinc-950/60 text-[11px] text-zinc-400">
            {table.getHeaderGroups().map((hg) => (
              <tr key={hg.id}>
                {hg.headers.map((header) => {
                  const canSort = header.column.getCanSort();
                  return (
                    <th key={header.id} className="px-2.5 py-2 font-medium whitespace-nowrap">
                      {canSort ? (
                        <button
                          type="button"
                          onClick={header.column.getToggleSortingHandler()}
                          className="inline-flex items-center gap-0.5 hover:text-zinc-100 cursor-pointer"
                        >
                          {flexRender(header.column.columnDef.header, header.getContext())}
                          <ArrowUpDown className="h-2.5 w-2.5 opacity-55" />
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
          <tbody className="divide-y divide-zinc-800/60">
            {table.getRowModel().rows.map((row) => (
              <tr
                key={row.id}
                className={row.original.isSelf ? 'bg-amber-500/8 hover:bg-amber-500/12' : 'hover:bg-zinc-800/35'}
              >
                {row.getVisibleCells().map((cell) => (
                  <td key={cell.id} className="px-2.5 py-2 whitespace-nowrap">
                    {flexRender(cell.column.columnDef.cell, cell.getContext())}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

export function MatchDetailSheet({
  open,
  onClose,
  matchId,
  customerToken,
  gameMode,
  season,
  videos,
  onOpenVideo,
  initialNote,
  isStandalonePopup,
  onNoteSaved,
  onNavigatePlayer,
  onOpenCompare,
}: MatchDetailSheetProps) {
  const { toast } = useToast();
  const [detail, setDetail] = useState<DashenMatchDetailResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [ranksLoading, setRanksLoading] = useState(false);
  const [error, setError] = useState('');
  const [metricMode, setMetricMode] = useState<'total' | 'per10'>('total');
  const [density, setDensity] = useState<'compact' | 'full'>('full');
  const [sharedSorting, setSharedSorting] = useState<SortingState>([]);

  const [noteText, setNoteText] = useState('');
  const [noteTags, setNoteTags] = useState<string[]>([]);
  const [savingNote, setSavingNote] = useState(false);

  const reqSeqRef = useRef(0);
  const activeMatchIdRef = useRef<string | null>(matchId);
  activeMatchIdRef.current = matchId;

  useEffect(() => {
    setNoteText(initialNote?.note || '');
    setNoteTags(initialNote?.tags || []);
  }, [matchId, initialNote]);

  useEffect(() => {
    if (!open || !matchId) return;
    const seq = ++reqSeqRef.current;
    setLoading(true);
    setError('');
    setDetail(null);
    setSharedSorting([]);
    setMetricMode('total');

    const q = new URLSearchParams({ matchId, gameMode: gameMode || 'sport' });
    if (customerToken) q.set('customerToken', customerToken);

    apiGet<DashenMatchDetailResponse>(`/api/dashen/match-detail?${q.toString()}`)
      .then((resp) => {
        if (seq !== reqSeqRef.current) return;
        setDetail(resp);
      })
      .catch((err) => {
        if (seq !== reqSeqRef.current) return;
        setError(err instanceof ApiError ? err.message : '加载对局详情失败');
      })
      .finally(() => {
        if (seq === reqSeqRef.current) setLoading(false);
      });
  }, [open, matchId, customerToken, gameMode]);

  const handleLoadRanks = async () => {
    if (!detail) return;
    const reqMatchId = detail.matchId;
    const alliesLen = detail.allies?.length || 0;
    const enemiesLen = detail.enemies?.length || 0;
    const allPlayers = [...(detail.allies || []), ...(detail.enemies || [])];
    const unranked = allPlayers.filter((p) => !p.isRanked && p.customerToken);
    if (unranked.length === 0) {
      toast('本局玩家段位已补全或无可查询凭证', 'info');
      return;
    }

    const modeDisplay = detail.gameModeZh || detail.gameMode || gameMode || 'sport';
    const is6v6OrOpen = (alliesLen + enemiesLen > 10) || /开放|6v6/i.test(String(modeDisplay));

    setRanksLoading(true);
    try {
      const resp = await apiPost<{
        ranks?: Record<string, { rankText: string; rankSeason: string; rankRoleName?: string; isRanked: boolean }>;
        fromCacheCount?: number;
        fetchedCount?: number;
        notice?: string;
      }>(
        '/api/dashen/match-ranks',
        {
          matchId: reqMatchId,
          gameMode: detail.gameMode || gameMode || 'sport',
          is6v6OrOpen,
          players: unranked.map((p) => ({
            customerToken: p.customerToken,
            bnetId: p.bnetId || '',
            roleName: p.roleName || '',
            heroName: p.heroName || '',
          })),
        },
      );
      if (activeMatchIdRef.current !== reqMatchId) return;
      const map = resp.ranks || {};
      let updatedCount = 0;
      const applyRank = (p: DashenMatchPlayerDto): DashenMatchPlayerDto => {
        const hit = map[p.customerToken] || map[p.bnetId] || map[p.battleTag];
        if (!hit || !hit.rankText) return p;
        updatedCount++;
        return {
          ...p,
          rankText: hit.rankText,
          rankSeason: hit.rankSeason,
          rankRoleName: hit.rankRoleName || '',
          isRanked: hit.isRanked,
        };
      };
      setDetail((prev) => {
        if (!prev || prev.matchId !== reqMatchId) return prev;
        return {
          ...prev,
          allies: (prev.allies || []).map(applyRank),
          enemies: (prev.enemies || []).map(applyRank),
        };
      });
      const cachePart = typeof resp.fromCacheCount === 'number' || typeof resp.fetchedCount === 'number'
        ? ` · 缓存命中 ${resp.fromCacheCount ?? 0} / 新查 ${resp.fetchedCount ?? 0}`
        : '';
      const noticePart = resp.notice ? `（${resp.notice}）` : '';
      toast(`补全 ${updatedCount} 人${cachePart}${noticePart}`, updatedCount > 0 ? 'success' : 'info');
    } catch (err) {
      if (activeMatchIdRef.current !== reqMatchId) return;
      toast(err instanceof ApiError ? err.message : '补全段位失败', 'error');
    } finally {
      setRanksLoading(false);
    }
  };

  const handleClickPlayer = async (p: DashenMatchPlayerDto) => {
    if (!p.battleTag && !p.customerToken) return;
    if (isStandalonePopup && onNavigatePlayer) {
      onNavigatePlayer({ battleTag: p.battleTag, customerToken: p.customerToken });
      onClose();
      return;
    }
    try {
      await apiPost('/api/dashen/open-player-window', {
        battleTag: p.battleTag,
        customerToken: p.customerToken,
        gameMode: detail?.gameMode || gameMode || 'sport',
        season: season || '',
      });
    } catch (err) {
      if (err instanceof ApiError && (err.status === 404 || err.status === 405 || err.status === 501)) {
        onNavigatePlayer?.({ battleTag: p.battleTag, customerToken: p.customerToken });
        onClose();
      } else {
        toast(err instanceof ApiError ? err.message : '打开独立玩家窗口失败', 'error');
      }
    }
  };

  const handleCopySummary = async () => {
    if (!detail) return;
    const selfP = [...(detail.allies || []), ...(detail.enemies || [])].find((p) => p.isSelf);
    const lines = [
      `【守望先锋国服战绩】${detail.mapName || '未知地图'} · ${detail.resultText || '-'} (${detail.teamScore}:${detail.opponentScore})`,
      `模式：${detail.gameModeZh || detail.gameMode}${detail.rankRangeText ? ` · 分段 ${detail.rankRangeText}` : ''} · 时长 ${formatDuration(detail.durationSec)}`,
    ];
    if (selfP) {
      lines.push(
        `本人：${selfP.battleTag} (${selfP.heroName}) · K/A/D ${selfP.kills}/${selfP.assists}/${selfP.deaths} · 终结 ${selfP.finalHits} · 伤害 ${formatNumber(selfP.heroDamage)} · 治疗 ${formatNumber(selfP.healing)} · 抵挡 ${formatNumber(selfP.resistDamage)}`,
      );
    }
    if (noteText.trim() || noteTags.length > 0) {
      lines.push(`笔记：${noteTags.length ? `[${noteTags.join('/')}] ` : ''}${noteText.trim()}`);
    }
    const ok = await copyTextSafe(lines.join('\n'));
    toast(ok ? '已复制战绩摘要到剪贴板' : '复制失败，请手动选中复制', ok ? 'success' : 'error');
  };

  const toggleNoteTag = (tag: string) => {
    setNoteTags((prev) => (prev.includes(tag) ? prev.filter((x) => x !== tag) : [...prev, tag]));
  };

  const handleSaveNote = async (clear = false) => {
    if (!matchId) return;
    setSavingNote(true);
    try {
      const resp = await apiPost<{ ok: boolean; note?: DashenMatchNoteDto | null; deleted?: boolean }>(
        '/api/dashen/match-notes',
        {
          matchId,
          note: clear ? '' : noteText.trim(),
          tags: clear ? [] : noteTags,
        },
      );
      if (clear || resp.deleted || !resp.note) {
        setNoteText('');
        setNoteTags([]);
        onNoteSaved(matchId, null);
        toast('已清除本局笔记', 'info');
      } else {
        onNoteSaved(matchId, resp.note);
        toast('已保存复盘笔记', 'success');
      }
    } catch (err) {
      toast(err instanceof ApiError ? err.message : '保存笔记失败', 'error');
    } finally {
      setSavingNote(false);
    }
  };

  const totals = useMemo(() => {
    if (!detail) return null;
    const sum = (list: DashenMatchPlayerDto[], fn: (p: DashenMatchPlayerDto) => number) =>
      list.reduce((acc, p) => acc + (Number(fn(p)) || 0), 0);
    const allies = detail.allies || [];
    const enemies = detail.enemies || [];
    return [
      { label: '总消灭', a: sum(allies, (p) => p.kills), b: sum(enemies, (p) => p.kills) },
      { label: '总死亡', a: sum(allies, (p) => p.deaths), b: sum(enemies, (p) => p.deaths) },
      { label: '总伤害', a: sum(allies, (p) => p.heroDamage), b: sum(enemies, (p) => p.heroDamage) },
      { label: '总治疗', a: sum(allies, (p) => p.healing), b: sum(enemies, (p) => p.healing) },
      { label: '总抵挡', a: sum(allies, (p) => p.resistDamage), b: sum(enemies, (p) => p.resistDamage) },
      { label: '总承伤', a: sum(allies, (p) => p.damageTaken), b: sum(enemies, (p) => p.damageTaken) },
      { label: '总受疗', a: sum(allies, (p) => p.healingTaken), b: sum(enemies, (p) => p.healingTaken) },
    ];
  }, [detail]);

  const linkedVideos = useMemo(() => {
    if (isStandalonePopup || !detail || !videos || videos.length === 0) return [];
    const selfP = [...(detail.allies || []), ...(detail.enemies || [])].find((p) => p.isSelf);
    return findLinkedPotgVideos(
      { beginTs: detail.beginTs, durationSec: detail.durationSec, heroName: selfP?.heroName, mapName: detail.mapName },
      videos,
    );
  }, [detail, isStandalonePopup, videos]);

  const canPer10 = (detail?.durationSec || 0) >= 60;
  const resMeta = getMatchResultMeta(undefined, detail?.resultText);

  return (
    <Sheet
      open={open}
      onClose={onClose}
      width={density === 'full' ? 'max-w-6xl' : 'max-w-4xl'}
      title={
        <span className="inline-flex items-center gap-2 flex-wrap">
          <span>{detail?.mapName || '对局详情'}</span>
          {detail && <Badge variant={resMeta.badgeVariant}>{resMeta.label}</Badge>}
          {detail?.fromCache && <Badge variant="outline">缓存</Badge>}
        </span>
      }
      description={
        detail
          ? `${detail.gameModeZh || detail.gameMode} · 比分 ${detail.teamScore}:${detail.opponentScore}${
              detail.rankRangeText ? ` · 分段 ${detail.rankRangeText}` : ''
            } · ${formatDuration(detail.durationSec)} · ${formatUnixTime(detail.beginTs)}`
          : '正在拉取对局 10 人数据...'
      }
    >
      <div className="space-y-4">
        {loading && (
          <div className="py-16 text-center text-xs text-zinc-500">正在加载对局详情...</div>
        )}

        {error && (
          <div className="rounded-lg border border-rose-500/35 bg-rose-500/10 px-3 py-2 text-xs text-rose-200">{error}</div>
        )}

        {detail && (
          <>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2">
                <SegmentedControl
                  value={density}
                  onChange={setDensity}
                  options={[
                    { value: 'full', label: '全字段视图' },
                    { value: 'compact', label: '精简视图' },
                  ]}
                />
                <SegmentedControl
                  value={metricMode}
                  onChange={(next) => {
                    if (next === 'per10' && !canPer10) return;
                    setMetricMode(next);
                  }}
                  options={[
                    { value: 'total', label: '本局总量' },
                    { value: 'per10', label: canPer10 ? '每10分钟' : '每10分(短局禁用)' },
                  ]}
                />
                {sharedSorting.length > 0 && (
                  <Button variant="ghost" size="xs" onClick={() => setSharedSorting([])}>
                    恢复组排顺序
                  </Button>
                )}
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                {linkedVideos.length > 0 && onOpenVideo && (
                  <Button
                    variant="amber"
                    size="sm"
                    onClick={() => onOpenVideo(linkedVideos[0].id)}
                  >
                    <Film className="h-3.5 w-3.5" />
                    {linkedVideos.length > 1 ? `${linkedVideos.length} 段高光` : '关联高光'}
                  </Button>
                )}
                <Button variant="default" size="sm" onClick={handleCopySummary}>
                  <Copy className="h-3.5 w-3.5" />
                  复制摘要
                </Button>
                <Button variant="default" size="sm" onClick={handleLoadRanks} disabled={ranksLoading}>
                  {ranksLoading ? <RefreshCw className="h-3.5 w-3.5 animate-spin" /> : <Shield className="h-3.5 w-3.5 text-amber-400" />}
                  {ranksLoading ? '查询段位中...' : '补全段位'}
                </Button>
              </div>
            </div>

            {((detail.teamBanHeroes?.length || 0) > 0 || (detail.enemyBanHeroes?.length || 0) > 0) && (
              <div className="flex flex-wrap items-center gap-3 rounded-lg border border-zinc-800/90 bg-zinc-900/40 px-3 py-2 text-xs">
                <span className="inline-flex items-center gap-1 text-zinc-400">
                  <Ban className="h-3.5 w-3.5 text-rose-400" />
                  禁用英雄
                </span>
                {detail.teamBanHeroes?.length > 0 && (
                  <div className="flex items-center gap-1 flex-wrap">
                    <span className="text-[11px] text-emerald-400">我方:</span>
                    {detail.teamBanHeroes.map((h) => (
                      <Badge key={`tb-${h}`} variant="outline">{h}</Badge>
                    ))}
                  </div>
                )}
                {detail.enemyBanHeroes?.length > 0 && (
                  <div className="flex items-center gap-1 flex-wrap">
                    <span className="text-[11px] text-rose-400">敌方:</span>
                    {detail.enemyBanHeroes.map((h) => (
                      <Badge key={`eb-${h}`} variant="outline">{h}</Badge>
                    ))}
                  </div>
                )}
              </div>
            )}

            {detail.selfHeroSwaps && detail.selfHeroSwaps.length > 0 && (
              <div className="rounded-lg border border-zinc-800/90 bg-zinc-900/40 p-3 space-y-2">
                <div className="text-[11px] font-semibold text-zinc-300">本人换人明细</div>
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">
                  {detail.selfHeroSwaps.map((s, idx) => (
                    <div key={`${s.heroName}-${idx}`} className="rounded-md border border-zinc-800/80 bg-zinc-950/60 p-2.5 space-y-1 text-[11px]">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-semibold text-amber-300 truncate">{s.heroName}</span>
                        <span className="text-zinc-400 tabular-nums shrink-0">
                          {formatDuration(s.useTimeSec)} ({formatPct(s.useTimeRate, 0)})
                        </span>
                      </div>
                      <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-zinc-300 tabular-nums">
                        <span>K/A/D {s.kills}/{s.assists}/{s.deaths}</span>
                        <span>终结 {s.finalHits}</span>
                      </div>
                      <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-zinc-400 tabular-nums">
                        <span>伤 {formatNumber(s.heroDamage)}</span>
                        <span>疗 {formatNumber(s.healing)}</span>
                        <span>挡 {formatNumber(s.resistDamage)}</span>
                      </div>
                      <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-zinc-500 tabular-nums text-[10px]">
                        <span>命中 {s.weaponAccuracy > 0 ? formatPct(s.weaponAccuracy, 1) : '-'}</span>
                        <span>暴击 {s.critAccuracy > 0 ? formatPct(s.critAccuracy, 1) : '-'}</span>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {totals && (
              <div className="space-y-1.5">
                {metricMode === 'per10' && (
                  <div className="text-[10px] text-zinc-500">以下队伍对比为「本局总量」</div>
                )}
                <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-7 gap-2">
                  {totals.map((t) => {
                    const sum = Math.max(1, t.a + t.b);
                    const pctA = (t.a / sum) * 100;
                    return (
                      <div key={t.label} className="rounded-lg border border-zinc-800/90 bg-zinc-900/40 p-2">
                        <div className="text-[10px] text-zinc-400">{t.label}</div>
                        <div className="mt-0.5 flex items-center justify-between text-[11px] font-semibold tabular-nums">
                          <span className="text-emerald-400">{formatNumber(t.a)}</span>
                          <span className="text-rose-400">{formatNumber(t.b)}</span>
                        </div>
                        <div className="mt-1 flex h-1.5 w-full overflow-hidden rounded-full bg-rose-500/45">
                          <div className="h-full bg-emerald-500" style={{ width: `${pctA}%` }} />
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            <TeamTable
              title="我方队伍"
              players={detail.allies || []}
              metricMode={metricMode}
              density={density}
              durationSec={detail.durationSec}
              accentClass="text-emerald-400"
              sorting={sharedSorting}
              onSortingChange={setSharedSorting}
              onClickPlayer={handleClickPlayer}
              onOpenCompare={onOpenCompare}
            />

            <TeamTable
              title="敌方队伍"
              players={detail.enemies || []}
              metricMode={metricMode}
              density={density}
              durationSec={detail.durationSec}
              accentClass="text-rose-400"
              sorting={sharedSorting}
              onSortingChange={setSharedSorting}
              onClickPlayer={handleClickPlayer}
              onOpenCompare={onOpenCompare}
            />

            <div className="rounded-lg border border-zinc-800/90 bg-zinc-900/45 p-3.5 space-y-2.5">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-zinc-200">本局复盘笔记</span>
                {(noteText || noteTags.length > 0) && (
                  <Button variant="ghost" size="xs" onClick={() => handleSaveNote(true)} disabled={savingNote}>
                    <Trash2 className="h-3 w-3" />
                    清空
                  </Button>
                )}
              </div>
              <div className="flex flex-wrap gap-1.5">
                {QUICK_NOTE_TAGS.map((tag) => {
                  const active = noteTags.includes(tag);
                  return (
                    <button
                      key={tag}
                      type="button"
                      onClick={() => toggleNoteTag(tag)}
                      className={`rounded-full border px-2.5 py-0.5 text-[11px] transition-colors cursor-pointer ${
                        active
                          ? 'border-amber-500/45 bg-amber-500/18 text-amber-200'
                          : 'border-zinc-800 bg-zinc-950 text-zinc-400 hover:border-zinc-700 hover:text-zinc-200'
                      }`}
                    >
                      {tag}
                    </button>
                  );
                })}
              </div>
              <textarea
                value={noteText}
                onChange={(e) => setNoteText(e.target.value)}
                rows={3}
                placeholder="记录本局得失、阵容克制或高光时刻..."
                className="w-full rounded-md border border-zinc-800 bg-zinc-950 px-3 py-2 text-xs text-zinc-100 placeholder:text-zinc-500 focus:outline-none focus:border-amber-500/70 focus:ring-1 focus:ring-amber-500/40 resize-y"
              />
              <div className="flex justify-end">
                <Button variant="amber" size="sm" onClick={() => handleSaveNote(false)} disabled={savingNote}>
                  <Save className="h-3.5 w-3.5" />
                  {savingNote ? '保存中...' : '保存笔记'}
                </Button>
              </div>
            </div>
          </>
        )}
      </div>
    </Sheet>
  );
}
