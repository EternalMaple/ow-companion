import { useEffect, useMemo, useRef, useState } from 'react';
import { Award, RefreshCw, Search, Star, Swords, Users } from 'lucide-react';
import type { DashenBookmarkDto, DashenFriendDto, DashenFriendsResponse } from '@/types/api';
import { apiGet, ApiError } from '@/lib/api';
import { formatDuration, formatNumber, safeImageUrl } from '@/lib/utils';
import { Sheet } from '@/components/ui/dialog';
import { Badge, Button, Input, Select } from '@/components/ui/primitives';
import { formatPct } from './statsHelpers';

export interface FriendsDrawerProps {
  open: boolean;
  onClose: () => void;
  gameMode: string;
  season: string;
  cacheResetKey?: string;
  bookmarks: DashenBookmarkDto[];
  onToggleBookmark: (entry: { battleTag: string; customerToken?: string; bnetId?: string }) => void;
  onSelectPlayer: (target: { battleTag: string; customerToken?: string }) => void;
  onOpenCompare: (target: { battleTag: string; customerToken?: string }) => void;
  onLoadedFriends?: (friends: DashenFriendDto[]) => void;
}

type FriendsRespWithNotice = DashenFriendsResponse & { notice?: string };

function FriendAvatar({ url, name, className }: { url?: string; name?: string; className: string }) {
  const [failed, setFailed] = useState(false);
  const safe = safeImageUrl(url);
  if (safe && !failed) {
    return (
      <img
        src={safe}
        alt=""
        onError={() => setFailed(true)}
        className={`${className} rounded-full object-cover bg-zinc-800 shrink-0`}
      />
    );
  }
  return (
    <div className={`${className} rounded-full bg-zinc-800 shrink-0 flex items-center justify-center text-xs font-bold text-zinc-400`}>
      {(name || '?').slice(0, 1).toUpperCase()}
    </div>
  );
}

export function FriendsDrawer({
  open,
  onClose,
  gameMode,
  season,
  cacheResetKey,
  bookmarks,
  onToggleBookmark,
  onSelectPlayer,
  onOpenCompare,
  onLoadedFriends,
}: FriendsDrawerProps) {
  const [sortKey, setSortKey] = useState<'match_cnt' | 'win_ratio' | 'max_winning_streak'>('match_cnt');
  const [search, setSearch] = useState('');
  const [data, setData] = useState<FriendsRespWithNotice | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const reqSeqRef = useRef(0);
  const cacheRef = useRef<Map<string, FriendsRespWithNotice>>(new Map());
  const prevResetRef = useRef(cacheResetKey);

  const queryKey = `${gameMode || 'sport'}|${season || ''}|${sortKey}`;

  useEffect(() => {
    if (prevResetRef.current !== cacheResetKey) {
      prevResetRef.current = cacheResetKey;
      reqSeqRef.current++;
      cacheRef.current.clear();
      setData(null);
      setError('');
    }
  }, [cacheResetKey]);

  const loadFriends = async (force = false) => {
    if (!force && cacheRef.current.has(queryKey)) {
      const cached = cacheRef.current.get(queryKey)!;
      setData(cached);
      onLoadedFriends?.(cached.friends || []);
      return;
    }
    const seq = ++reqSeqRef.current;
    setLoading(true);
    setError('');
    try {
      const q = new URLSearchParams({
        gameMode: gameMode || 'sport',
        sortKey,
      });
      if (season) q.set('season', season);
      if (force) q.set('refresh', 'true');
      const resp = await apiGet<FriendsRespWithNotice>(`/api/dashen/friends?${q.toString()}`);
      if (seq !== reqSeqRef.current) return;
      cacheRef.current.set(queryKey, resp);
      setData(resp);
      onLoadedFriends?.(resp.friends || []);
    } catch (err) {
      if (seq !== reqSeqRef.current) return;
      setError(err instanceof ApiError ? err.message : '加载好友列表失败');
    } finally {
      if (seq === reqSeqRef.current) setLoading(false);
    }
  };

  useEffect(() => {
    if (!open) return;
    loadFriends(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, queryKey]);

  const bookmarkedTags = useMemo(
    () => new Set(bookmarks.map((b) => (b.battleTag || '').toLowerCase())),
    [bookmarks],
  );

  const filteredFriends = useMemo(() => {
    const list = data?.friends || [];
    const q = search.trim().toLowerCase();
    if (!q) return list;
    return list.filter(
      (f) =>
        (f.battleTag || '').toLowerCase().includes(q) ||
        (f.rankText || '').toLowerCase().includes(q) ||
        (f.title || '').toLowerCase().includes(q),
    );
  }, [data, search]);

  return (
    <Sheet
      open={open}
      onClose={onClose}
      width="max-w-xl"
      title={
        <span className="inline-flex items-center gap-2 flex-wrap">
          <Users className="h-4 w-4 text-amber-400" />
          国服好友榜单
          {data && (
            <Badge variant="outline" className="tabular-nums">
              {search.trim() ? `${filteredFriends.length} / ${data.friends?.length || 0}` : `${data.friends?.length || 0} 位`}
            </Badge>
          )}
          {data?.fromCache && <Badge variant="outline">缓存</Badge>}
        </span>
      }
      description="点击好友可直接查询战绩，或发起 ⚔ PK 对比。"
    >
      <div className="space-y-3">
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative flex-1 min-w-[160px]">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-zinc-500" />
            <Input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="搜索好友战网 ID 或段位..."
              className="pl-8"
            />
          </div>
          <Select
            value={sortKey}
            onChange={(e) => setSortKey(e.target.value as 'match_cnt' | 'win_ratio' | 'max_winning_streak')}
          >
            <option value="match_cnt">按场次排序</option>
            <option value="win_ratio">按胜率排序</option>
            <option value="max_winning_streak">按最高连胜</option>
          </Select>
          <Button variant="default" size="sm" onClick={() => loadFriends(true)} disabled={loading}>
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            刷新
          </Button>
        </div>

        {data?.notice && (
          <div className="rounded-lg border border-amber-500/25 bg-amber-500/8 px-3 py-2 text-xs text-amber-200">
            {data.notice}
          </div>
        )}

        {error && (
          <div className="rounded-lg border border-rose-500/35 bg-rose-500/10 px-3 py-2 text-xs text-rose-200">
            {error}
          </div>
        )}

        {data?.awards && data.awards.length > 0 && (
          <div className="rounded-lg border border-amber-500/25 bg-amber-500/6 p-3">
            <div className="mb-2 flex items-center gap-1.5 text-[11px] font-semibold text-amber-300">
              <Award className="h-3.5 w-3.5" />
              好友荣誉榜单
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              {data.awards.map((a) => {
                const displayName = a.battleTag || a.bnetId || '未知玩家';
                return (
                  <button
                    key={`${a.awardKey}-${a.bnetId || a.battleTag}`}
                    type="button"
                    onClick={() => {
                      onSelectPlayer({ battleTag: a.battleTag, customerToken: a.customerToken });
                      onClose();
                    }}
                    className="flex items-center gap-2 rounded-md border border-zinc-800/90 bg-zinc-950/70 px-2.5 py-2 text-left hover:border-amber-500/40 transition-colors cursor-pointer"
                  >
                    <FriendAvatar url={a.iconUrl} name={displayName} className="h-7 w-7" />
                    <div className="min-w-0 flex-1">
                      <div className="text-[10px] text-amber-300/90 truncate">{a.awardTitle}</div>
                      <div className="text-xs font-medium text-zinc-100 truncate">{displayName}</div>
                    </div>
                    <div className="text-[11px] font-semibold text-zinc-200 tabular-nums shrink-0">{a.valueText}</div>
                  </button>
                );
              })}
            </div>
          </div>
        )}

        {loading && !data ? (
          <div className="py-12 text-center text-xs text-zinc-500">正在加载国服好友数据...</div>
        ) : filteredFriends.length === 0 ? (
          <div className="py-12 text-center text-xs text-zinc-500">
            {search.trim() ? '未找到匹配的好友' : '暂无可展示的好友战绩'}
          </div>
        ) : (
          <div className="space-y-1.5">
            {filteredFriends.map((f) => {
              const displayName = f.battleTag || f.title || f.bnetId || '未知玩家';
              const isBookmarked = bookmarkedTags.has((f.battleTag || '').toLowerCase());
              return (
                <div
                  key={f.bnetId || f.customerToken || f.battleTag}
                  className="flex items-center gap-3 rounded-lg border border-zinc-800/90 bg-zinc-900/50 px-3 py-2.5 hover:bg-zinc-900 hover:border-zinc-700 transition-colors"
                >
                  <button
                    type="button"
                    onClick={() => {
                      onSelectPlayer({ battleTag: f.battleTag, customerToken: f.customerToken });
                      onClose();
                    }}
                    className="flex items-center gap-2.5 min-w-0 flex-1 text-left cursor-pointer"
                  >
                    <FriendAvatar url={f.iconUrl} name={displayName} className="h-9 w-9" />
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5">
                        <span className="text-xs font-semibold text-zinc-100 truncate">{displayName}</span>
                        {f.isRanked && f.rankText && <Badge variant="amber">{f.rankText}</Badge>}
                      </div>
                      <div className="mt-0.5 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[11px] text-zinc-400 tabular-nums">
                        <span>{formatNumber(f.matchCount)} 场</span>
                        <span className={f.winRate >= 50 ? 'text-emerald-400' : 'text-zinc-300'}>
                          胜率 {formatPct(f.winRate)}
                        </span>
                        {f.maxWinningStreak > 0 && <span>连胜 {f.maxWinningStreak}</span>}
                        {f.playTimeSec > 0 && <span>{formatDuration(f.playTimeSec)}</span>}
                      </div>
                    </div>
                  </button>

                  <div className="flex items-center gap-1 shrink-0">
                    <Button
                      variant="ghost"
                      size="icon"
                      className="h-7 w-7"
                      title={isBookmarked ? '取消收藏车队' : '收藏到车队'}
                      onClick={() =>
                        onToggleBookmark({
                          battleTag: f.battleTag,
                          customerToken: f.customerToken,
                          bnetId: f.bnetId,
                        })
                      }
                    >
                      <Star className={`h-3.5 w-3.5 ${isBookmarked ? 'fill-amber-400 text-amber-400' : 'text-zinc-500'}`} />
                    </Button>
                    <Button
                      variant="default"
                      size="xs"
                      onClick={() => {
                        onOpenCompare({ battleTag: f.battleTag, customerToken: f.customerToken });
                        onClose();
                      }}
                    >
                      <Swords className="h-3 w-3" />
                      PK
                    </Button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </Sheet>
  );
}
