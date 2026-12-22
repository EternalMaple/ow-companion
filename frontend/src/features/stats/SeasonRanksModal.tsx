import { useEffect, useState } from 'react';
import { Award, Download, Loader2, RefreshCw } from 'lucide-react';
import type { DashenSeasonRanksResponse, DashenSeasonRoleRankDto } from '@/types/api';
import { apiPost, ApiError } from '@/lib/api';
import { downloadCsv } from '@/lib/utils';
import { Dialog } from '@/components/ui/dialog';
import { Badge, Button, Card } from '@/components/ui/primitives';
import { useToast } from '@/components/ui/toast';
import { formatPct } from './statsHelpers';

export interface SeasonRanksModalProps {
  open: boolean;
  onClose: () => void;
  battleTag: string;
  customerToken: string;
  bnetId?: string;
  isSelf?: boolean;
  onAuthChanged?: () => void;
}

const ROLE_COLUMNS: { key: 'tank' | 'damage' | 'support' | 'open'; label: string }[] = [
  { key: 'tank', label: '重装' },
  { key: 'damage', label: '输出' },
  { key: 'support', label: '支援' },
  { key: 'open', label: '6v6 开放职责' },
];

function findSeasonRole(roles: DashenSeasonRoleRankDto[], key: string): DashenSeasonRoleRankDto | undefined {
  return roles.find((r) => (r.roleKey || '').toLowerCase() === key);
}

export function SeasonRanksModal({
  open,
  onClose,
  battleTag,
  customerToken,
  bnetId,
  isSelf,
  onAuthChanged,
}: SeasonRanksModalProps) {
  const { toast } = useToast();
  const [data, setData] = useState<DashenSeasonRanksResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  const fetchSeasonRanks = async (opts: { cacheOnly?: boolean; refresh?: boolean }) => {
    setLoading(true);
    setError('');
    try {
      const resp = await apiPost<DashenSeasonRanksResponse>('/api/dashen/season-ranks', {
        battleTag,
        customerToken,
        bnetId: bnetId || '',
        self: !!isSelf,
        cacheOnly: !!opts.cacheOnly,
        refresh: !!opts.refresh,
      });
      setData(resp);
      if (resp.abortedByRateLimit) {
        onAuthChanged?.();
      }
      if (!opts.cacheOnly) {
        toast(
          `已汇总 ${resp.seasons.length} 个赛季（缓存 ${resp.cacheHits} · 新查 ${resp.fetchedCount}）`,
          resp.abortedByRateLimit ? 'info' : 'success',
        );
      }
    } catch (err) {
      const msg = err instanceof ApiError ? err.message : '加载全赛季段位失败';
      setError(msg);
      if (err instanceof ApiError && (err.status === 403 || err.status === 429)) {
        onAuthChanged?.();
      }
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (!open) return;
    setData(null);
    setError('');
    fetchSeasonRanks({ cacheOnly: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, customerToken, battleTag]);

  const handleExportCsv = () => {
    if (!data || data.seasons.length === 0) return;
    const fmt = (r?: DashenSeasonRoleRankDto) => {
      if (!r || !r.isRanked) return '-';
      return r.peakRank && r.peakRank !== '无' && r.peakRank !== r.currentRank
        ? `${r.currentRank} (最高 ${r.peakRank})`
        : r.currentRank;
    };
    downloadCsv(
      `ow_season_ranks_${battleTag || 'player'}.csv`,
      ['赛季', '重装', '输出', '支援', '6v6 开放职责', '总场次', '胜场', '胜率'],
      data.seasons.map((s) => [
        `S${s.season}`,
        fmt(findSeasonRole(s.roles, 'tank')),
        fmt(findSeasonRole(s.roles, 'damage')),
        fmt(findSeasonRole(s.roles, 'support')),
        fmt(findSeasonRole(s.roles, 'open')),
        s.totalGames,
        s.totalWins,
        s.totalGames > 0 ? formatPct(s.winRate, 1) : '-',
      ]),
    );
  };

  return (
    <Dialog
      open={open}
      onClose={onClose}
      maxWidth="max-w-4xl"
      title={
        <div className="flex items-center gap-2">
          <Award className="h-4 w-4 text-amber-400" />
          <span>全赛季竞技段位汇总</span>
          {battleTag && <Badge variant="outline">{battleTag}</Badge>}
        </div>
      }
      description="国服回归 S15–S26 各赛季职责结算与最高段位；历史已结束赛季拉取一次后永久本地缓存，不重复触发接口。"
      footer={
        <>
          <Button
            variant="outline"
            size="sm"
            onClick={handleExportCsv}
            disabled={!data || data.seasons.length === 0}
          >
            <Download className="h-3.5 w-3.5" />
            导出 CSV
          </Button>
          <Button
            variant="outline"
            size="sm"
            onClick={() => fetchSeasonRanks({ refresh: true })}
            disabled={loading}
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            刷新最新赛季
          </Button>
          <Button
            variant="amber"
            size="sm"
            onClick={() => fetchSeasonRanks({ cacheOnly: false, refresh: false })}
            disabled={loading}
          >
            {loading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Award className="h-3.5 w-3.5" />}
            {data && data.remainingCount > 0 ? `拉取缺失赛季 (${data.remainingCount})` : '拉取/补全全赛季'}
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        {error && (
          <div className="rounded-lg border border-rose-500/35 bg-rose-500/10 px-3 py-2 text-xs text-rose-200">
            {error}
          </div>
        )}

        {data?.notice && (
          <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-200">
            {data.notice}
          </div>
        )}

        {/* Career Peak Ranks */}
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
          {ROLE_COLUMNS.map((rc) => {
            const peak = data?.careerPeaks?.find((p) => p.roleKey === rc.key);
            return (
              <Card key={rc.key} className="p-3 space-y-1">
                <div className="text-[11px] text-zinc-400">{rc.label} · 生涯最高</div>
                <div className={`text-sm font-semibold ${peak ? 'text-amber-300' : 'text-zinc-500'}`}>
                  {peak ? peak.peakRank : '暂无记录'}
                </div>
                <div className="text-[10px] text-zinc-500">
                  {peak ? `达成于第 ${peak.peakSeason} 赛季` : '点击下方拉取历史赛季'}
                </div>
              </Card>
            );
          })}
        </div>

        {/* Per-season matrix */}
        <Card className="overflow-hidden">
          <div className="overflow-x-auto max-h-[380px] overflow-y-auto">
            <table className="w-full text-left text-xs">
              <thead className="sticky top-0 z-10 border-b border-zinc-800 bg-zinc-900/95 text-[11px] text-zinc-400">
                <tr>
                  <th className="px-3 py-2.5 font-medium whitespace-nowrap">赛季</th>
                  {ROLE_COLUMNS.map((rc) => (
                    <th key={rc.key} className="px-3 py-2.5 font-medium whitespace-nowrap">
                      {rc.label}
                    </th>
                  ))}
                  <th className="px-3 py-2.5 font-medium text-right whitespace-nowrap">竞技场次 / 胜率</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-zinc-800/65">
                {loading && (!data || data.seasons.length === 0) ? (
                  <tr>
                    <td colSpan={6} className="py-10 text-center text-zinc-400">
                      <span className="inline-flex items-center gap-2">
                        <Loader2 className="h-4 w-4 animate-spin text-amber-400" />
                        正在温和节流查询历史赛季段位（约每季 0.7 秒防限流）...
                      </span>
                    </td>
                  </tr>
                ) : !data || data.seasons.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="py-10 text-center text-zinc-500">
                      本地尚无该玩家的历史赛季缓存，点击右下角「拉取/补全全赛季」开始按需汇总
                    </td>
                  </tr>
                ) : (
                  data.seasons.map((s) => (
                    <tr key={s.season} className={s.hasData ? 'hover:bg-zinc-900/65' : 'opacity-55'}>
                      <td className="px-3 py-2 whitespace-nowrap">
                        <div className="flex items-center gap-1.5">
                          <span className="font-semibold text-zinc-100 tabular-nums">S{s.season}</span>
                          {s.fromCache && (
                            <span className="rounded border border-zinc-800 bg-zinc-950 px-1 text-[9.5px] text-zinc-500">
                              缓存
                            </span>
                          )}
                        </div>
                      </td>
                      {ROLE_COLUMNS.map((rc) => {
                        const r = findSeasonRole(s.roles, rc.key);
                        const hasPeakDiff = !!(r?.peakRank && r.peakRank !== '无' && r.peakRank !== r.currentRank);
                        return (
                          <td key={rc.key} className="px-3 py-2 whitespace-nowrap">
                            {r && r.isRanked ? (
                              <div>
                                <div className="font-medium text-zinc-100">{r.currentRank}</div>
                                <div className="text-[10px] text-zinc-500 tabular-nums">
                                  {hasPeakDiff ? `最高 ${r.peakRank}` : `${r.games}场 · ${formatPct(r.winRate, 0)}`}
                                </div>
                              </div>
                            ) : (
                              <span className="text-zinc-600">-</span>
                            )}
                          </td>
                        );
                      })}
                      <td className="px-3 py-2 text-right whitespace-nowrap tabular-nums">
                        {s.totalGames > 0 ? (
                          <div>
                            <span className="text-zinc-200 font-medium">{s.totalGames}场</span>
                            <span className={`ml-1.5 font-semibold ${s.winRate >= 50 ? 'text-emerald-400' : 'text-zinc-400'}`}>
                              {formatPct(s.winRate, 1)}
                            </span>
                          </div>
                        ) : (
                          <span className="text-zinc-600">无记录</span>
                        )}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </Card>
      </div>
    </Dialog>
  );
}
