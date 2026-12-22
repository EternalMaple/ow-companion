import { useEffect, useRef, useState } from 'react';
import { RefreshCw, Swords, Trophy } from 'lucide-react';
import type { DashenShareDailyDto, DashenSharePartnerDto, DashenShareReportResponse } from '@/types/api';
import { apiGet, apiPost, ApiError } from '@/lib/api';
import { formatDuration, formatNumber, safeImageUrl } from '@/lib/utils';
import { Badge, Button, Card, SegmentedControl } from '@/components/ui/primitives';
import { formatPct, getRoleShortLabel, QUEUE_OPTIONS, type QueueKey } from './statsHelpers';

// Module-level cache so switching tabs keeps report alive
const reportMemoryCache = new Map<string, DashenShareReportResponse>();

function PartnerAvatar({ url, name }: { url?: string; name?: string }) {
  const [failed, setFailed] = useState(false);
  const safe = safeImageUrl(url);
  if (safe && !failed) {
    return (
      <img
        src={safe}
        alt=""
        onError={() => setFailed(true)}
        className="h-6 w-6 rounded-full object-cover bg-zinc-800 shrink-0"
      />
    );
  }
  return (
    <div className="h-6 w-6 rounded-full bg-zinc-800 shrink-0 flex items-center justify-center text-[10px] font-bold text-zinc-400">
      {(name || '?').slice(0, 1).toUpperCase()}
    </div>
  );
}

function DailyStackedBarsSvg({ daily }: { daily: DashenShareDailyDto[] }) {
  if (!daily || daily.length === 0) {
    return <div className="py-8 text-center text-xs text-zinc-500">暂无每日对局分布</div>;
  }

  const width = 620;
  const height = 160;
  const padX = 32;
  const padTop = 18;
  const padBottom = 34;
  const chartH = height - padTop - padBottom;
  const maxTotal = Math.max(1, ...daily.map((d) => d.total || d.wins + d.losses + d.draws));
  const midTick = Math.ceil(maxTotal / 2);
  const step = (width - padX * 2) / Math.max(1, daily.length);
  const barW = Math.min(34, Math.max(14, step * 0.58));

  return (
    <svg viewBox={`0 0 ${width} ${height}`} className="w-full h-[160px] select-none">
      {[0, midTick, maxTotal].filter((v, idx, arr) => arr.indexOf(v) === idx).map((tick) => {
        const y = padTop + chartH - (tick / maxTotal) * chartH;
        return (
          <g key={`grid-${tick}`}>
            <line
              x1={padX}
              y1={y}
              x2={width - padX}
              y2={y}
              stroke={tick === 0 ? '#3f3f46' : '#27272a'}
              strokeDasharray={tick === 0 ? undefined : '3 3'}
              strokeWidth="1"
            />
            <text x={padX - 6} y={y + 3} textAnchor="end" fill="#52525b" fontSize="9">
              {tick}
            </text>
          </g>
        );
      })}
      {daily.map((d, i) => {
        const cx = padX + step * i + step / 2;
        const x = cx - barW / 2;
        const wins = Math.max(0, d.wins || 0);
        const draws = Math.max(0, d.draws || 0);
        const losses = Math.max(0, d.losses || 0);
        const total = wins + draws + losses;

        const hWin = (wins / maxTotal) * chartH;
        const hDraw = (draws / maxTotal) * chartH;
        const hLoss = (losses / maxTotal) * chartH;

        const yLoss = padTop + chartH - hLoss;
        const yDraw = yLoss - hDraw;
        const yWin = yDraw - hWin;

        const dateLabel = (d.date || '').replace(/^\d{4}-/, '');

        return (
          <g key={d.date || i}>
            <title>{`${d.date}: ${wins}胜 / ${losses}负 / ${draws}平 (${formatPct(d.winRate, 0)})`}</title>
            {hLoss > 0 && <rect x={x} y={yLoss} width={barW} height={hLoss} fill="#f43f5e" rx="1.5" />}
            {hDraw > 0 && <rect x={x} y={yDraw} width={barW} height={hDraw} fill="#71717a" rx="1.5" />}
            {hWin > 0 && <rect x={x} y={yWin} width={barW} height={hWin} fill="#10b981" rx="1.5" />}
            {total > 0 && (
              <text x={cx} y={Math.max(10, yWin - 4)} textAnchor="middle" fill="#a1a1aa" fontSize="10">
                {total}
              </text>
            )}
            <text x={cx} y={height - 17} textAnchor="middle" fill="#71717a" fontSize="9.5">
              {dateLabel}
            </text>
            <text x={cx} y={height - 6} textAnchor="middle" fill="#52525b" fontSize="8.5">
              {`${wins}/${losses}${draws > 0 ? `/${draws}` : ''}`}
            </text>
          </g>
        );
      })}
    </svg>
  );
}

export function ReportPanel({
  gameMode,
  authorized,
  cacheResetKey,
  onSelectPlayer,
  onOpenCompare,
}: {
  gameMode: string;
  authorized: boolean;
  cacheResetKey?: string;
  onSelectPlayer: (target: { battleTag: string; customerToken?: string }) => void;
  onOpenCompare: (target: { battleTag: string; customerToken?: string }) => void;
}) {
  const [timeType, setTimeType] = useState<'sevenDays' | 'today'>('sevenDays');
  const [roleType, setRoleType] = useState<QueueKey>('preset');
  const cacheKey = `${cacheResetKey || 'auth'}|${gameMode || 'sport'}|${roleType}|${timeType}`;
  const [report, setReport] = useState<DashenShareReportResponse | null>(() => reportMemoryCache.get(cacheKey) || null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const reqSeqRef = useRef(0);
  const prevResetRef = useRef(cacheResetKey);

  useEffect(() => {
    if (prevResetRef.current !== cacheResetKey) {
      prevResetRef.current = cacheResetKey;
      reqSeqRef.current++;
      reportMemoryCache.clear();
      setReport(null);
      setError('');
    }
  }, [cacheResetKey]);

  const loadReport = async (force = false) => {
    if (!authorized) return;
    if (!force && reportMemoryCache.has(cacheKey)) {
      setReport(reportMemoryCache.get(cacheKey)!);
      setError('');
      return;
    }
    const seq = ++reqSeqRef.current;
    setLoading(true);
    setError('');
    try {
      const q = new URLSearchParams({
        gameMode: gameMode || 'sport',
        roleType,
        timeType,
      });
      if (force) q.set('refresh', 'true');
      const resp = await apiGet<DashenShareReportResponse>(`/api/dashen/share-report?${q.toString()}`);
      if (seq !== reqSeqRef.current) return;
      reportMemoryCache.set(cacheKey, resp);
      setReport(resp);
    } catch (err) {
      if (seq !== reqSeqRef.current) return;
      setError(err instanceof ApiError ? err.message : '加载近7天战报失败');
    } finally {
      if (seq === reqSeqRef.current) setLoading(false);
    }
  };

  useEffect(() => {
    loadReport(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [authorized, cacheKey]);

  const handleOpenPartner = async (p: DashenSharePartnerDto) => {
    try {
      await apiPost('/api/dashen/open-player-window', {
        battleTag: p.battleTag,
        customerToken: p.customerToken || '',
        gameMode: gameMode || 'sport',
      });
    } catch {
      onSelectPlayer({ battleTag: p.battleTag, customerToken: p.customerToken });
    }
  };

  const draws = report ? Math.max(0, (report.totalGames || 0) - (report.wins || 0) - (report.losses || 0)) : 0;

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <SegmentedControl
          value={timeType}
          onChange={setTimeType}
          options={[
            { value: 'sevenDays', label: '近7天' },
            { value: 'today', label: '今日' },
          ]}
        />
        <SegmentedControl value={roleType} onChange={setRoleType} options={QUEUE_OPTIONS} />
        {report?.fromCache && <Badge variant="outline">缓存</Badge>}
        <Button variant="default" size="sm" onClick={() => loadReport(true)} disabled={loading || !authorized} className="ml-auto">
          <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
          刷新战报
        </Button>
      </div>

      {error && (
        <div className="rounded-lg border border-rose-500/35 bg-rose-500/10 px-3 py-2 text-xs text-rose-200">{error}</div>
      )}

      {loading && !report ? (
        <Card className="py-14 text-center text-xs text-zinc-500">正在拉取战报统计...</Card>
      ) : !report ? (
        <Card className="py-14 text-center text-xs text-zinc-500">暂无战报数据</Card>
      ) : (
        <div className="space-y-3">
          {report.notice && (
            <div className="rounded-lg border border-amber-500/25 bg-amber-500/8 px-3 py-2 text-xs text-amber-200">
              {report.notice}
            </div>
          )}

          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
            <Card className="p-3">
              <div className="text-[11px] text-zinc-400">总场次 / 时长</div>
              <div className="mt-1 text-base font-semibold text-zinc-100 tabular-nums">{report.totalGames} 场</div>
              <div className="text-[10px] text-zinc-500 tabular-nums">{formatDuration(report.gameTimeSec)}</div>
            </Card>
            <Card className="p-3">
              <div className="text-[11px] text-zinc-400">胜率</div>
              <div className="mt-1 text-base font-semibold text-emerald-400 tabular-nums">{formatPct(report.winRate, 1)}</div>
              <div className="text-[10px] text-zinc-500 tabular-nums">
                {report.wins}胜 / {report.losses}负{draws > 0 ? ` / ${draws}平` : ''}
              </div>
            </Card>
            <Card className="p-3">
              <div className="text-[11px] text-zinc-400">场均 K / A / D</div>
              <div className="mt-1 text-base font-semibold text-zinc-100 tabular-nums">
                {formatNumber(report.aveKills, 1)} / {formatNumber(report.aveAssists, 1)} / {formatNumber(report.aveDeaths, 1)}
              </div>
              <div className="text-[10px] text-zinc-500">{report.dateRange || (timeType === 'today' ? '今日' : '近7天')}</div>
            </Card>
            <Card className="p-3">
              <div className="text-[11px] text-zinc-400">场均伤害 / 治疗</div>
              <div className="mt-1 text-base font-semibold text-amber-300 tabular-nums">{formatNumber(report.aveDamage)}</div>
              <div className="text-[10px] text-zinc-400 tabular-nums">治疗 {formatNumber(report.aveHealing)} · 抵挡 {formatNumber(report.aveResistDamage)}</div>
            </Card>
          </div>

          <Card className="p-3.5">
            <div className="mb-1.5 flex items-center justify-between">
              <span className="text-xs font-semibold text-zinc-200">每日胜负平分布</span>
              <div className="flex items-center gap-3 text-[10px] text-zinc-400">
                <span className="inline-flex items-center gap-1"><span className="h-2 w-2 rounded-xs bg-emerald-500" />胜</span>
                <span className="inline-flex items-center gap-1"><span className="h-2 w-2 rounded-xs bg-rose-500" />负</span>
                <span className="inline-flex items-center gap-1"><span className="h-2 w-2 rounded-xs bg-zinc-500" />平</span>
              </div>
            </div>
            <DailyStackedBarsSvg daily={report.daily || []} />
          </Card>

          {report.heroTop3 && report.heroTop3.length > 0 && (
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
              {report.heroTop3.slice(0, 3).map((h, i) => {
                const icon = safeImageUrl(h.heroIcon);
                return (
                  <Card key={`${h.heroName}-${i}`} className="p-3 flex items-center gap-2.5">
                    {icon ? (
                      <img src={icon} alt="" className="h-10 w-10 rounded-md object-cover bg-zinc-800 shrink-0" />
                    ) : (
                      <div className="h-10 w-10 rounded-md bg-zinc-800 shrink-0 flex items-center justify-center">
                        <Trophy className="h-4 w-4 text-amber-400" />
                      </div>
                    )}
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5">
                        <Badge variant="amber">TOP {i + 1}</Badge>
                        <span className="text-xs font-semibold text-zinc-100 truncate">{h.heroName}</span>
                      </div>
                      <div className="mt-1 text-[11px] text-zinc-400 tabular-nums">
                        {h.roleName && <span className="mr-1 text-zinc-500">{getRoleShortLabel(h.roleName)} ·</span>}
                        {h.games}场 · <span className="text-emerald-400 font-medium">{formatPct(h.winRate, 0)}</span> · {formatNumber(h.aveKills, 1)}/{formatNumber(h.aveDeaths, 1)}
                        {h.playTimeSec > 0 && <span className="ml-1 text-zinc-500">· {formatDuration(h.playTimeSec)}</span>}
                      </div>
                    </div>
                  </Card>
                );
              })}
            </div>
          )}

          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            <Card className="p-3.5 space-y-2">
              <div className="text-xs font-semibold text-emerald-400">最佳拍档</div>
              {(report.bestPartners || []).length === 0 ? (
                <div className="py-4 text-center text-xs text-zinc-500">暂无数据</div>
              ) : (
                <div className="space-y-1.5">
                  {report.bestPartners.map((p) => (
                    <div key={`bp-${p.bnetId || p.battleTag}`} className="flex items-center justify-between gap-2 text-xs">
                      <button
                        type="button"
                        onClick={() => handleOpenPartner(p)}
                        className="flex items-center gap-2 min-w-0 font-medium text-zinc-100 hover:text-amber-300 cursor-pointer"
                      >
                        <PartnerAvatar url={p.iconUrl} name={p.battleTag} />
                        <span className="truncate">{p.battleTag}</span>
                      </button>
                      <div className="flex items-center gap-2 shrink-0 tabular-nums">
                        <span className="text-zinc-500 text-[11px]">{p.wins}胜{p.losses}负</span>
                        <span className="font-semibold text-emerald-400">{formatPct(p.winRate, 0)}</span>
                        <button
                          type="button"
                          title="PK"
                          onClick={() => onOpenCompare({ battleTag: p.battleTag, customerToken: p.customerToken })}
                          className="text-zinc-500 hover:text-amber-300 cursor-pointer"
                        >
                          <Swords className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </Card>

            <Card className="p-3.5 space-y-2">
              <div className="text-xs font-semibold text-rose-400">待磨合搭档</div>
              {(report.worstPartners || []).length === 0 ? (
                <div className="py-4 text-center text-xs text-zinc-500">暂无数据</div>
              ) : (
                <div className="space-y-1.5">
                  {report.worstPartners.map((p) => (
                    <div key={`wp-${p.bnetId || p.battleTag}`} className="flex items-center justify-between gap-2 text-xs">
                      <button
                        type="button"
                        onClick={() => handleOpenPartner(p)}
                        className="flex items-center gap-2 min-w-0 font-medium text-zinc-100 hover:text-amber-300 cursor-pointer"
                      >
                        <PartnerAvatar url={p.iconUrl} name={p.battleTag} />
                        <span className="truncate">{p.battleTag}</span>
                      </button>
                      <div className="flex items-center gap-2 shrink-0 tabular-nums">
                        <span className="text-zinc-500 text-[11px]">{p.wins}胜{p.losses}负</span>
                        <span className="font-semibold text-rose-400">{formatPct(p.winRate, 0)}</span>
                        <button
                          type="button"
                          title="PK"
                          onClick={() => onOpenCompare({ battleTag: p.battleTag, customerToken: p.customerToken })}
                          className="text-zinc-500 hover:text-amber-300 cursor-pointer"
                        >
                          <Swords className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </Card>
          </div>

          {report.ratingDist && report.ratingDist.length > 0 && (
            <Card className="p-3.5 space-y-2">
              <div className="text-xs font-semibold text-zinc-200">表现评级分布</div>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                {report.ratingDist.map((rd) => (
                  <div key={rd.label} className="rounded-md border border-zinc-800/80 bg-zinc-950/60 p-2.5 text-center">
                    <div className="text-[11px] text-zinc-400 truncate">{rd.label}</div>
                    <div className="mt-0.5 text-sm font-semibold text-amber-300 tabular-nums">{rd.count} 局</div>
                    <div className="text-[10px] text-zinc-500 tabular-nums">{formatPct(rd.rate, 1)}</div>
                  </div>
                ))}
              </div>
            </Card>
          )}

          {report.teamSizes && report.teamSizes.length > 0 && (
            <div className="grid grid-cols-2 sm:grid-cols-5 gap-2">
              {report.teamSizes.map((ts) => {
                const wr = Math.max(0, Math.min(100, Number(ts.winRate) || 0));
                return (
                  <Card key={ts.sizeLabel || ts.size} className="p-2.5 text-center space-y-1">
                    <div className="text-[11px] text-zinc-400">{ts.sizeLabel || `${ts.size}排`}</div>
                    <div className={`text-sm font-semibold tabular-nums ${wr >= 50 ? 'text-emerald-400' : 'text-zinc-100'}`}>
                      {formatPct(ts.winRate, 0)}
                    </div>
                    <div className="h-1 w-full overflow-hidden rounded-full bg-zinc-800">
                      <div className={`h-full rounded-full ${wr >= 50 ? 'bg-emerald-500' : 'bg-rose-500/80'}`} style={{ width: `${wr}%` }} />
                    </div>
                    <div className="text-[10px] text-zinc-500 tabular-nums">{ts.wins}/{ts.games}场</div>
                  </Card>
                );
              })}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
