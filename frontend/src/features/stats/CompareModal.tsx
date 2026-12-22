import { useEffect, useMemo, useRef, useState } from 'react';
import { RefreshCw, Swords } from 'lucide-react';
import type { DashenBookmarkDto, DashenFriendDto, DashenPlayerOverview } from '@/types/api';
import { apiPost, ApiError } from '@/lib/api';
import { formatNumber, safeImageUrl } from '@/lib/utils';
import { Dialog } from '@/components/ui/dialog';
import { Badge, Button, Input, SegmentedControl } from '@/components/ui/primitives';
import { findRoleRank, formatPct, QUEUE_OPTIONS, resolveQueueSummary, type QueueKey } from './statsHelpers';

export interface CompareModalProps {
  open: boolean;
  onClose: () => void;
  leftPlayer: DashenPlayerOverview | null;
  initialTarget?: { battleTag: string; customerToken?: string } | null;
  gameMode: string;
  season: string;
  bookmarks: DashenBookmarkDto[];
  friends: DashenFriendDto[];
}

export function CompareModal({
  open,
  onClose,
  leftPlayer,
  initialTarget,
  gameMode,
  season,
  bookmarks,
  friends,
}: CompareModalProps) {
  const [queue, setQueue] = useState<QueueKey>('preset');
  const [targetInput, setTargetInput] = useState('');
  const [rightPlayer, setRightPlayer] = useState<DashenPlayerOverview | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const reqSeqRef = useRef(0);

  const queryRight = async (target: { battleTag?: string; customerToken?: string }) => {
    const tag = (target.battleTag || '').trim();
    const token = (target.customerToken || '').trim();
    if (!tag && !token) return;
    const seq = ++reqSeqRef.current;
    setLoading(true);
    setError('');
    try {
      const resp = await apiPost<DashenPlayerOverview>('/api/dashen/player', {
        battleTag: tag,
        customerToken: token,
        gameMode: gameMode || 'sport',
        season: season || '',
        page: 1,
        self: false,
        refresh: false,
      });
      if (seq !== reqSeqRef.current) return;
      setRightPlayer(resp);
      setTargetInput(resp.battleTag || tag);
    } catch (err) {
      if (seq !== reqSeqRef.current) return;
      setError(err instanceof ApiError ? err.message : '查询对比玩家失败');
    } finally {
      if (seq === reqSeqRef.current) setLoading(false);
    }
  };

  useEffect(() => {
    if (!open) return;
    if (initialTarget && (initialTarget.battleTag || initialTarget.customerToken)) {
      setTargetInput(initialTarget.battleTag || '');
      queryRight(initialTarget);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, initialTarget?.battleTag, initialTarget?.customerToken]);

  useEffect(() => {
    if (!leftPlayer) {
      reqSeqRef.current++;
      setRightPlayer(null);
      setError('');
    }
  }, [leftPlayer]);

  const quickTargets = useMemo(() => {
    const leftTag = (leftPlayer?.battleTag || '').toLowerCase();
    const leftTok = leftPlayer?.customerToken || '';
    const seen = new Set<string>();
    const out: { key: string; battleTag: string; customerToken?: string; isBookmark: boolean }[] = [];
    for (const b of bookmarks) {
      const tag = (b.battleTag || '').trim();
      const tok = (b.customerToken || '').trim();
      const dedupKey = (tok || tag).toLowerCase();
      if (!dedupKey || seen.has(dedupKey)) continue;
      if ((leftTok && tok === leftTok) || (leftTag && tag.toLowerCase() === leftTag)) continue;
      seen.add(dedupKey);
      out.push({ key: `bm-${b.id}`, battleTag: tag, customerToken: tok, isBookmark: true });
    }
    for (const f of friends) {
      const tag = (f.battleTag || '').trim();
      const tok = (f.customerToken || '').trim();
      const dedupKey = (tok || tag).toLowerCase();
      if (!dedupKey || seen.has(dedupKey)) continue;
      if ((leftTok && tok === leftTok) || (leftTag && tag.toLowerCase() === leftTag)) continue;
      seen.add(dedupKey);
      out.push({ key: `fr-${f.bnetId || tag}`, battleTag: tag, customerToken: tok, isBookmark: false });
    }
    return out;
  }, [bookmarks, friends, leftPlayer?.battleTag, leftPlayer?.customerToken]);

  const leftSummary = leftPlayer ? resolveQueueSummary(leftPlayer.queueSummaries, leftPlayer.summary, queue) : null;
  const rightSummary = rightPlayer ? resolveQueueSummary(rightPlayer.queueSummaries, rightPlayer.summary, queue) : null;

  const roleTargets: { key: 'tank' | 'damage' | 'support' | 'open'; label: string }[] = [
    { key: 'tank', label: '重装' },
    { key: 'damage', label: '输出' },
    { key: 'support', label: '支援' },
    { key: 'open', label: '6v6 开放职责' },
  ];

  const kpiRows: {
    label: string;
    leftVal?: number | null;
    rightVal?: number | null;
    format: (v?: number | null) => string;
    lowerIsBetter?: boolean;
  }[] = [
    { label: '胜率', leftVal: leftSummary?.winRate, rightVal: rightSummary?.winRate, format: (v) => formatPct(v, 1) },
    { label: '场次', leftVal: leftSummary?.matchSum, rightVal: rightSummary?.matchSum, format: (v) => formatNumber(v) },
    { label: '场均消灭', leftVal: leftSummary?.aveKill, rightVal: rightSummary?.aveKill, format: (v) => formatNumber(v, 1) },
    { label: '场均助攻', leftVal: leftSummary?.aveAssist, rightVal: rightSummary?.aveAssist, format: (v) => formatNumber(v, 1) },
    { label: '场均死亡', leftVal: leftSummary?.aveDeath, rightVal: rightSummary?.aveDeath, format: (v) => formatNumber(v, 1), lowerIsBetter: true },
    { label: '场均终结', leftVal: leftSummary?.aveFinalHit, rightVal: rightSummary?.aveFinalHit, format: (v) => formatNumber(v, 1) },
    { label: '场均伤害', leftVal: leftSummary?.aveHeroDamage, rightVal: rightSummary?.aveHeroDamage, format: (v) => formatNumber(v) },
    { label: '场均治疗', leftVal: leftSummary?.aveCure, rightVal: rightSummary?.aveCure, format: (v) => formatNumber(v) },
    { label: '场均抵挡', leftVal: leftSummary?.aveResistDamage, rightVal: rightSummary?.aveResistDamage, format: (v) => formatNumber(v) },
  ];

  return (
    <Dialog
      open={open}
      onClose={onClose}
      maxWidth="max-w-3xl"
      title={
        <span className="inline-flex items-center gap-2">
          <Swords className="h-4 w-4 text-amber-400" />
          玩家战绩 PK 对比
        </span>
      }
      description="对比当前玩家与另一位国服玩家的段位与赛季核心数据。"
    >
      <div className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 flex-1 min-w-[240px]">
            <Input
              value={targetInput}
              onChange={(e) => setTargetInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') queryRight({ battleTag: targetInput });
              }}
              placeholder="输入对手战网 ID（如 Player#51234）"
            />
            <Button variant="amber" size="sm" onClick={() => queryRight({ battleTag: targetInput })} disabled={loading}>
              {loading ? <RefreshCw className="h-3.5 w-3.5 animate-spin" /> : '查询对比'}
            </Button>
          </div>
          <SegmentedControl value={queue} onChange={setQueue} options={QUEUE_OPTIONS} />
        </div>

        {quickTargets.length > 0 && (
          <div className="flex flex-wrap items-center gap-1.5 max-h-24 overflow-y-auto">
            <span className="text-[11px] text-zinc-500 mr-1">快捷选择：</span>
            {quickTargets.map((t) => (
              <button
                key={t.key}
                type="button"
                onClick={() => queryRight({ battleTag: t.battleTag, customerToken: t.customerToken })}
                className={
                  t.isBookmark
                    ? 'rounded border border-amber-500/30 bg-amber-500/8 px-2 py-0.5 text-[11px] text-amber-200 hover:bg-amber-500/18 cursor-pointer'
                    : 'rounded border border-zinc-800 bg-zinc-900 px-2 py-0.5 text-[11px] text-zinc-300 hover:border-zinc-700 hover:text-zinc-100 cursor-pointer'
                }
              >
                {t.isBookmark ? `★ ${t.battleTag}` : t.battleTag}
              </button>
            ))}
          </div>
        )}

        {!leftPlayer && (
          <div className="rounded-lg border border-amber-500/30 bg-amber-500/8 px-3 py-2 text-xs text-amber-200">
            请先在主界面查询一位玩家，再发起战绩 PK 对比。
          </div>
        )}

        {error && (
          <div className="rounded-lg border border-rose-500/35 bg-rose-500/10 px-3 py-2 text-xs text-rose-200">{error}</div>
        )}

        <div className="grid grid-cols-[1fr_auto_1fr] items-center gap-3 rounded-lg border border-zinc-800 bg-zinc-900/50 p-3">
          <div className="flex items-center gap-2.5 min-w-0">
            {safeImageUrl(leftPlayer?.iconUrl) ? (
              <img src={safeImageUrl(leftPlayer?.iconUrl)} alt="" className="h-9 w-9 rounded-full object-cover bg-zinc-800 shrink-0" />
            ) : (
              <div className="h-9 w-9 rounded-full bg-zinc-800 shrink-0" />
            )}
            <div className="min-w-0">
              <div className="text-xs font-semibold text-zinc-100 truncate">{leftPlayer?.battleTag || '未加载左侧玩家'}</div>
              <div className="text-[11px] text-zinc-400 truncate">
                {leftPlayer
                  ? [leftPlayer.title || `Lv.${leftPlayer.level || '-'}`, leftPlayer.endorsementLevel ? `赞赏 ${leftPlayer.endorsementLevel}` : '', leftPlayer.gameTimeText || ''].filter(Boolean).join(' · ')
                  : '-'}
              </div>
            </div>
          </div>

          <Badge variant="amber" className="px-2 py-1 text-xs font-bold">
            VS
          </Badge>

          <div className="flex items-center justify-end gap-2.5 min-w-0 text-right">
            <div className="min-w-0">
              <div className="text-xs font-semibold text-zinc-100 truncate">{rightPlayer?.battleTag || '请选择对比玩家'}</div>
              <div className="text-[11px] text-zinc-400 truncate">
                {rightPlayer
                  ? [rightPlayer.title || `Lv.${rightPlayer.level || '-'}`, rightPlayer.endorsementLevel ? `赞赏 ${rightPlayer.endorsementLevel}` : '', rightPlayer.gameTimeText || ''].filter(Boolean).join(' · ')
                  : '支持收藏车队或手动输入'}
              </div>
            </div>
            {safeImageUrl(rightPlayer?.iconUrl) ? (
              <img src={safeImageUrl(rightPlayer?.iconUrl)} alt="" className="h-9 w-9 rounded-full object-cover bg-zinc-800 shrink-0" />
            ) : (
              <div className="h-9 w-9 rounded-full bg-zinc-800 shrink-0" />
            )}
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          <div className="rounded-lg border border-zinc-800 bg-zinc-900/40 overflow-hidden">
            <div className="border-b border-zinc-800 px-3 py-2 text-[11px] font-semibold text-zinc-300">职责段位对比</div>
            <div className="divide-y divide-zinc-800/70">
              {roleTargets.map((rt) => {
                const lr = findRoleRank(leftPlayer?.roleRanks, rt.key);
                const rr = findRoleRank(rightPlayer?.roleRanks, rt.key);
                const lText = lr && lr.isRanked ? lr.currentRank || '未定级' : '未定级';
                const rText = rightPlayer ? (rr && rr.isRanked ? rr.currentRank || '未定级' : '未定级') : '-';
                return (
                  <div key={rt.key} className="grid grid-cols-[1fr_auto_1fr] items-center gap-2 px-3 py-2 text-xs">
                    <div className="min-w-0">
                      <div className="font-medium text-zinc-100 truncate">{lText}</div>
                      {lr && lr.games > 0 && (
                        <div className="text-[10px] text-zinc-500 tabular-nums">
                          {formatPct(lr.winRate, 0)} · KDA {formatNumber(lr.kda, 1)} · {lr.games}场
                        </div>
                      )}
                    </div>
                    <div className="text-[11px] text-zinc-500 whitespace-nowrap">{rt.label}</div>
                    <div className="min-w-0 text-right">
                      <div className="font-medium text-zinc-100 truncate">{rText}</div>
                      {rr && rr.games > 0 && (
                        <div className="text-[10px] text-zinc-500 tabular-nums">
                          {formatPct(rr.winRate, 0)} · KDA {formatNumber(rr.kda, 1)} · {rr.games}场
                        </div>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          <div className="rounded-lg border border-zinc-800 bg-zinc-900/40 overflow-hidden">
            <div className="border-b border-zinc-800 px-3 py-2 text-[11px] font-semibold text-zinc-300">
              {queue === 'preset' ? '预设职责' : '6v6 开放职责'} · 核心数据对比
            </div>
            <div className="divide-y divide-zinc-800/70">
              {kpiRows.map((row) => {
                const l = Number(row.leftVal);
                const r = Number(row.rightVal);
                const hasBoth = rightPlayer && Number.isFinite(l) && Number.isFinite(r) && (l !== 0 || r !== 0);
                const leftWin = hasBoth && (row.lowerIsBetter ? l < r : l > r);
                const rightWin = hasBoth && (row.lowerIsBetter ? r < l : r > l);
                return (
                  <div key={row.label} className="grid grid-cols-[1fr_auto_1fr] items-center gap-2 px-3 py-1.5 text-xs tabular-nums">
                    <div className={leftWin ? 'font-bold text-emerald-400' : 'text-zinc-200'}>
                      {leftSummary ? row.format(row.leftVal) : '-'}
                    </div>
                    <div className="text-[11px] text-zinc-500 whitespace-nowrap">{row.label}</div>
                    <div className={`text-right ${rightWin ? 'font-bold text-emerald-400' : 'text-zinc-200'}`}>
                      {rightSummary ? row.format(row.rightVal) : '-'}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      </div>
    </Dialog>
  );
}
