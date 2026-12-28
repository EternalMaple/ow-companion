import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  Clock,
  Database,
  Download,
  ExternalLink,
  Film,
  History,
  PanelRightClose,
  PanelRightOpen,
  RefreshCw,
  Search,
  ShieldCheck,
  Square,
  Star,
  StickyNote,
  Swords,
  Trash2,
  User,
  Users,
  X,
} from 'lucide-react';
import type {
  DashenAuthStatusResponse,
  DashenBookmarkDto,
  DashenEncounterSummaryDto,
  DashenFriendDto,
  DashenMatchNoteDto,
  DashenMatchSummaryDto,
  DashenPlayerOverview,
  SeasonOption,
  VideoItem,
} from '@/types/api';
import { apiDelete, apiGet, apiPost, ApiError } from '@/lib/api';
import { downloadCsv, formatDuration, formatNumber, formatRelativeTime, formatUnixTime, safeImageUrl } from '@/lib/utils';
import { Badge, Button, Card, Input, Select, SegmentedControl } from '@/components/ui/primitives';
import { useToast } from '@/components/ui/toast';
import { CompareModal } from './CompareModal';
import { FriendsDrawer } from './FriendsDrawer';
import { HeroStatsPanel } from './HeroStatsPanel';
import { MatchDetailSheet } from './MatchDetailSheet';
import { ReportPanel } from './ReportPanel';
import { SeasonRanksModal } from './SeasonRanksModal';
import {
  clearStatsHistory,
  findLinkedPotgVideos,
  findRoleRank,
  formatDelta,
  formatPct,
  formatRatioPct,
  getAvailableQueues,
  getMatchResultMeta,
  getRoleBadgeClass,
  getRoleShortLabel,
  loadStatsHistory,
  normalizeRoleFilter,
  QUEUE_OPTIONS,
  removeStatsHistory,
  resolveQueueSummary,
  saveStatsHistory,
  type QueueKey,
  type StatsHistoryEntry,
} from './statsHelpers';

const DASHEN_SEASONS: { value: string; label: string }[] = [
  { value: '', label: '当前赛季（自动）' },
  { value: '26', label: '第 26 赛季' },
  { value: '25', label: '第 25 赛季' },
  { value: '24', label: '第 24 赛季' },
  { value: '23', label: '第 23 赛季' },
  { value: '22', label: '第 22 赛季' },
  { value: '21', label: '第 21 赛季' },
  { value: '20', label: '第 20 赛季' },
  { value: '19', label: '第 19 赛季' },
  { value: '18', label: '第 18 赛季' },
  { value: '17', label: '第 17 赛季' },
  { value: '16', label: '第 16 赛季' },
  { value: '15', label: '第 15 赛季（国服回归）' },
];

export interface StatsWorkspaceProps {
  authStatus: DashenAuthStatusResponse | null;
  seasons: SeasonOption[];
  videos: VideoItem[];
  isActive?: boolean;
  syncVersion?: number;
  onNotesChanged?: () => void;
  isStandalonePopup?: boolean;
  externalQueryTarget?: { battleTag: string; customerToken?: string; nonce: number } | null;
  externalCompareTarget?: { battleTag: string; customerToken?: string; nonce: number } | null;
  onOpenAuthDialog: () => void;
  onOpenVideo: (videoId: string) => void;
  onAuthChanged: () => void;
}

interface QueryTarget {
  battleTag: string;
  customerToken?: string;
  self?: boolean;
  gameMode?: 'sport' | 'leisure';
  season?: string;
}

function PlayerAvatar({ url, name, className }: { url?: string; name?: string; className: string }) {
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    setFailed(false);
  }, [url]);
  const safe = safeImageUrl(url);
  if (safe && !failed) {
    return (
      <img
        src={safe}
        alt=""
        onError={() => setFailed(true)}
        className={`${className} rounded-lg object-cover bg-zinc-800 shrink-0`}
      />
    );
  }
  return (
    <div className={`${className} rounded-lg bg-zinc-800 shrink-0 flex items-center justify-center text-sm font-bold text-zinc-500`}>
      {(name || '?').slice(0, 1).toUpperCase()}
    </div>
  );
}

export function StatsWorkspace({
  authStatus,
  videos,
  isActive = true,
  syncVersion = 0,
  onNotesChanged,
  isStandalonePopup,
  externalQueryTarget,
  externalCompareTarget,
  onOpenAuthDialog,
  onOpenVideo,
  onAuthChanged,
}: StatsWorkspaceProps) {
  const { toast } = useToast();

  // Query state
  const [searchInput, setSearchInput] = useState('');
  const [popoverOpen, setPopoverOpen] = useState(false);
  const [gameMode, setGameMode] = useState<'sport' | 'leisure'>('sport');
  const [season, setSeason] = useState('');
  const [autoRefresh, setAutoRefresh] = useState(false);
  const [railCollapsed, setRailCollapsed] = useState(false);
  const [rankDetailsExpanded, setRankDetailsExpanded] = useState(false);
  const [stripExpanded, setStripExpanded] = useState(true);

  // Active tab & sub-state
  const [activeTab, setActiveTab] = useState<'matches' | 'heroes' | 'report'>('matches');
  const [summaryQueue, setSummaryQueue] = useState<QueueKey>('preset');

  // Data state
  const [overview, setOverview] = useState<DashenPlayerOverview | null>(null);
  const [encounterSummary, setEncounterSummary] = useState<DashenEncounterSummaryDto | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState('');
  const [page, setPage] = useState(1);
  const [currentTarget, setCurrentTarget] = useState<QueryTarget>({ battleTag: '', self: true });
  const [backStack, setBackStack] = useState<QueryTarget[]>([]);
  const [cooldownLeft, setCooldownLeft] = useState(0);

  // Local auxiliary data
  const [bookmarks, setBookmarks] = useState<DashenBookmarkDto[]>([]);
  const [friendsCache, setFriendsCache] = useState<DashenFriendDto[]>([]);
  const [history, setHistory] = useState<StatsHistoryEntry[]>(() => loadStatsHistory());
  const [notesMap, setNotesMap] = useState<Record<string, DashenMatchNoteDto>>({});

  // Match filters
  const [resultFilter, setResultFilter] = useState<'all' | 'win' | 'loss' | 'draw'>('all');
  const [roleFilter, setRoleFilter] = useState<'all' | 'tank' | 'damage' | 'support'>('all');
  const [mapFilter, setMapFilter] = useState('all');
  const [heroSearch, setHeroSearch] = useState('');
  const [onlyWithNote, setOnlyWithNote] = useState(false);
  const [onlyWithPotg, setOnlyWithPotg] = useState(false);

  // Batch cache state
  const [batchCaching, setBatchCaching] = useState(false);
  const [batchProgress, setBatchProgress] = useState({ done: 0, total: 0 });
  const batchStopRef = useRef(false);

  // Modals / Drawers
  const [detailMatchId, setDetailMatchId] = useState<string | null>(null);
  const [friendsOpen, setFriendsOpen] = useState(false);
  const [compareOpen, setCompareOpen] = useState(false);
  const [compareTarget, setCompareTarget] = useState<{ battleTag: string; customerToken?: string } | null>(null);
  const [seasonRanksOpen, setSeasonRanksOpen] = useState(false);
  const [resettingCooldown, setResettingCooldown] = useState(false);

  // Monotonic sequence counters for race-condition isolation
  const playerReqSeqRef = useRef(0);
  const prevAuthKeyRef = useRef<string>('');
  const searchBoxRef = useRef<HTMLDivElement>(null);
  const searchInputFocusedRef = useRef(false);
  const pendingPopupTargetRef = useRef<QueryTarget | null>(null);
  const cacheEpochRef = useRef(0);

  const authKey = authStatus?.authorized
    ? `${authStatus.roleId}:${authStatus.server}:${authStatus.savedBattleTag || ''}:${authStatus.hasSelfCustomerToken ? '1' : '0'}`
    : 'guest';
  const cacheResetKey = `${authKey}|${cacheEpochRef.current}`;

  // Sync cooldown countdown visually every second
  useEffect(() => {
    setCooldownLeft(Math.max(0, Number(authStatus?.cooldownRemainingSec) || 0));
  }, [authStatus?.cooldownRemainingSec]);

  useEffect(() => {
    if (cooldownLeft <= 0) return;
    const t = window.setInterval(() => {
      setCooldownLeft((prev) => {
        if (prev <= 1) {
          onAuthChanged();
          return 0;
        }
        return prev - 1;
      });
    }, 1000);
    return () => window.clearInterval(t);
  }, [cooldownLeft > 0, onAuthChanged]);

  const handleResetCooldown = async () => {
    setResettingCooldown(true);
    try {
      await apiPost('/api/dashen/reset-cooldown', {});
      setCooldownLeft(0);
      setError('');
      onAuthChanged();
      toast('已解除冷却限制，可重新查询', 'info');
    } catch (err) {
      toast(err instanceof ApiError ? err.message : '解除冷却失败', 'error');
    } finally {
      setResettingCooldown(false);
    }
  };

  const loadAuxData = useCallback(async () => {
    try {
      const [bmResp, noteResp] = await Promise.all([
        apiGet<{ bookmarks?: DashenBookmarkDto[] }>('/api/dashen/bookmarks'),
        apiGet<{ notes?: Record<string, DashenMatchNoteDto> }>('/api/dashen/match-notes'),
      ]);
      setBookmarks(bmResp.bookmarks || []);
      setNotesMap(noteResp.notes || {});
    } catch {
      // ignore silently on initial load
    }
  }, []);

  useEffect(() => {
    loadAuxData();
  }, [loadAuxData, syncVersion]);

  // Parse URL params on mount for standalone popup mode
  useEffect(() => {
    if (!isStandalonePopup) return;
    try {
      const sp = new URLSearchParams(window.location.search);
      const token = (sp.get('customerToken') || '').trim();
      const tag = (sp.get('battleTag') || '').trim();
      const modeParam = sp.get('gameMode');
      const seaParam = (sp.get('season') || '').trim();
      if (token || tag) {
        const nextMode = modeParam === 'leisure' ? 'leisure' : 'sport';
        setGameMode(nextMode);
        if (seaParam) setSeason(seaParam);
        if (tag) setSearchInput(tag);
        pendingPopupTargetRef.current = {
          battleTag: tag,
          customerToken: token,
          self: false,
          gameMode: nextMode,
          season: seaParam,
        };
      }
    } catch {
      // ignore invalid URL
    }
  }, [isStandalonePopup]);

  // Close command popover on outside click
  useEffect(() => {
    if (!popoverOpen) return;
    const onDown = (e: MouseEvent) => {
      if (searchBoxRef.current && !searchBoxRef.current.contains(e.target as Node)) {
        setPopoverOpen(false);
      }
    };
    window.addEventListener('mousedown', onDown);
    return () => window.removeEventListener('mousedown', onDown);
  }, [popoverOpen]);

  const queryPlayer = useCallback(
    async (
      target: QueryTarget,
      opts?: {
        pageNum?: number;
        append?: boolean;
        refresh?: boolean;
        silent?: boolean;
        pushBack?: boolean;
        modeOverride?: 'sport' | 'leisure';
        seasonOverride?: string;
      },
    ) => {
      if (!authStatus?.authorized) {
        if (!opts?.silent) onOpenAuthDialog();
        return;
      }

      const mode = opts?.modeOverride ?? target.gameMode ?? gameMode;
      const sea = opts?.seasonOverride ?? target.season ?? season;
      const pageNum = opts?.pageNum ?? 1;
      const append = !!opts?.append;

      if (opts?.pushBack && overview && !append) {
        const prevEntry: QueryTarget = {
          battleTag: overview.battleTag,
          customerToken: overview.customerToken,
          self: currentTarget.self,
          gameMode,
          season,
        };
        setBackStack((prev) => {
          const last = prev[prev.length - 1];
          const sameAsLast =
            last &&
            (last.customerToken || last.battleTag || '').toLowerCase() ===
              (prevEntry.customerToken || prevEntry.battleTag || '').toLowerCase() &&
            last.gameMode === prevEntry.gameMode &&
            last.season === prevEntry.season;
          if (sameAsLast) return prev;
          return [...prev.slice(-19), prevEntry];
        });
      }

      const seq = ++playerReqSeqRef.current;
      if (append) {
        setLoadingMore(true);
      } else if (!opts?.silent) {
        setLoading(true);
        setError('');
      }

      try {
        const resp = await apiPost<DashenPlayerOverview>('/api/dashen/player', {
          battleTag: (target.battleTag || '').trim(),
          customerToken: (target.customerToken || '').trim(),
          gameMode: mode,
          season: sea,
          page: pageNum,
          self: !!target.self,
          refresh: !!opts?.refresh,
        });
        if (seq !== playerReqSeqRef.current) return;

        setCurrentTarget({
          battleTag: resp.battleTag || target.battleTag,
          customerToken: resp.customerToken || target.customerToken,
          self: target.self,
          gameMode: mode,
          season: sea,
        });
        setPage(pageNum);

        if (append) {
          setOverview((prev) => {
            if (!prev) return resp;
            const seen = new Set((prev.matches || []).map((m) => m.matchId));
            const merged = [...(prev.matches || []), ...(resp.matches || []).filter((m) => !seen.has(m.matchId))];
            // Preserve existing overview metadata; only update matches & hasMore
            return { ...prev, hasMore: resp.hasMore, matches: merged };
          });
        } else {
          setOverview(resp);
          // Auto-select available queue tab without cross-falling back
          const availQueues = getAvailableQueues(resp.queueSummaries, resp.summary);
          if (availQueues.length > 0 && !availQueues.includes(summaryQueue)) {
            setSummaryQueue(availQueues[0]);
          }
          if (resp.battleTag && !searchInputFocusedRef.current && !opts?.silent) {
            setSearchInput(resp.battleTag);
          }
          if (resp.battleTag && !opts?.silent) {
            setHistory(saveStatsHistory({ battleTag: resp.battleTag, customerToken: resp.customerToken, bnetId: resp.bnetId }));
          }
          if (isStandalonePopup && resp.battleTag) {
            document.title = `玩家战绩 - ${resp.battleTag}`;
          }
          if (opts?.pushBack) {
            setActiveTab('matches');
          }
          // Load encounter summary in standalone popup mode
          if (isStandalonePopup && resp.bnetId) {
            const cleanId = resp.bnetId.trim();
            apiGet<unknown>(`/api/dashen/encounters?bnetIds=${encodeURIComponent(cleanId)}`)
              .then((encRes) => {
                if (seq !== playerReqSeqRef.current) return;
                let enc: DashenEncounterSummaryDto | null = null;
                if (Array.isArray(encRes)) enc = (encRes[0] as DashenEncounterSummaryDto) || null;
                else if (encRes && typeof encRes === 'object') {
                  const obj = encRes as Record<string, unknown>;
                  if (obj.encounters && typeof obj.encounters === 'object' && !Array.isArray(obj.encounters)) {
                    enc = ((obj.encounters as Record<string, DashenEncounterSummaryDto>)[cleanId]) || null;
                  } else if (Array.isArray(obj.encounters)) {
                    enc = (obj.encounters[0] as DashenEncounterSummaryDto) || null;
                  } else if (obj[cleanId]) {
                    enc = obj[cleanId] as DashenEncounterSummaryDto;
                  }
                }
                setEncounterSummary(enc);
              })
              .catch(() => {
                if (seq === playerReqSeqRef.current) setEncounterSummary(null);
              });
          } else if (!isStandalonePopup) {
            setEncounterSummary(null);
          }
        }
      } catch (err) {
        if (seq !== playerReqSeqRef.current) return;
        const msg = err instanceof ApiError ? err.message : '查询玩家战绩失败';
        if (!opts?.silent) setError(msg);
        if (err instanceof ApiError && (err.status === 403 || err.status === 429)) {
          setAutoRefresh(false);
          onAuthChanged();
        }
      } finally {
        if (seq === playerReqSeqRef.current) {
          setLoading(false);
          setLoadingMore(false);
        }
      }
    },
    [authStatus?.authorized, currentTarget.self, gameMode, isStandalonePopup, onAuthChanged, onOpenAuthDialog, overview, season, summaryQueue],
  );

  // Clear state when auth changes or logged out
  useEffect(() => {
    if (prevAuthKeyRef.current && prevAuthKeyRef.current !== authKey) {
      playerReqSeqRef.current++;
      cacheEpochRef.current++;
      setOverview(null);
      setEncounterSummary(null);
      setFriendsCache([]);
      setCompareOpen(false);
      setCompareTarget(null);
      setError('');
      setBackStack([]);
      setAutoRefresh(false);
      setDetailMatchId(null);
      setCooldownLeft(0);
    }
    prevAuthKeyRef.current = authKey;
  }, [authKey]);

  // Handle external query / compare triggers from EncountersView
  useEffect(() => {
    if (!externalQueryTarget) return;
    setSearchInput(externalQueryTarget.battleTag);
    queryPlayer({
      battleTag: externalQueryTarget.battleTag,
      customerToken: externalQueryTarget.customerToken,
    });
  }, [externalQueryTarget?.nonce]);

  useEffect(() => {
    if (!externalCompareTarget) return;
    setCompareTarget({
      battleTag: externalCompareTarget.battleTag,
      customerToken: externalCompareTarget.customerToken,
    });
    setCompareOpen(true);
  }, [externalCompareTarget?.nonce]);

  // Initial self-query when authorized (unless standalone popup handles external target)
  useEffect(() => {
    if (!authStatus?.authorized || isStandalonePopup || overview || loading) return;
    queryPlayer({ battleTag: '', self: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [authStatus?.authorized, isStandalonePopup]);

  // Replay queued popup target once authStatus arrives
  useEffect(() => {
    if (!isStandalonePopup || !authStatus?.authorized || !pendingPopupTargetRef.current) return;
    const target = pendingPopupTargetRef.current;
    pendingPopupTargetRef.current = null;
    if (target.battleTag) setSearchInput(target.battleTag);
    queryPlayer(target, {
      modeOverride: target.gameMode ?? gameMode,
      seasonOverride: target.season ?? season,
      pushBack: false,
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isStandalonePopup, authStatus?.authorized]);

  // Standalone popup hook from PlayerStatsWindow.cs (consumes __pendingPlayerWindowTarget if injected early)
  useEffect(() => {
    const w = window as unknown as {
      __openPlayerWindowTarget?: (target: { battleTag?: string; customerToken?: string; gameMode?: string; season?: string }) => void;
      __pendingPlayerWindowTarget?: { battleTag?: string; customerToken?: string; gameMode?: string; season?: string } | null;
    };
    const handler = (target: { battleTag?: string; customerToken?: string; gameMode?: string; season?: string }) => {
      if (!target) return;
      const nextMode: 'sport' | 'leisure' =
        target.gameMode === 'leisure' ? 'leisure' : target.gameMode === 'sport' ? 'sport' : gameMode;
      const nextSea = typeof target.season === 'string' ? target.season : season;
      if (nextMode !== gameMode) setGameMode(nextMode);
      if (nextSea !== season) setSeason(nextSea);
      if (target.battleTag) setSearchInput(target.battleTag);
      const qTarget: QueryTarget = {
        battleTag: target.battleTag || '',
        customerToken: target.customerToken || '',
        self: false,
        gameMode: nextMode,
        season: nextSea,
      };
      if (!authStatus?.authorized) {
        pendingPopupTargetRef.current = qTarget;
        return;
      }
      queryPlayer(qTarget, { modeOverride: nextMode, seasonOverride: nextSea, pushBack: !!overview });
    };
    w.__openPlayerWindowTarget = handler;
    if (w.__pendingPlayerWindowTarget) {
      const early = w.__pendingPlayerWindowTarget;
      w.__pendingPlayerWindowTarget = null;
      handler(early);
    }
    return () => {
      if (w.__openPlayerWindowTarget === handler) {
        delete w.__openPlayerWindowTarget;
      }
    };
  }, [authStatus?.authorized, gameMode, overview, queryPlayer, season]);

  // Auto-refresh interval (15s, pauses when inactive/hidden/403/cooldown)
  useEffect(() => {
    if (!autoRefresh || isStandalonePopup || !authStatus?.authorized) return;
    if (authStatus.blocked403 || cooldownLeft > 0) {
      setAutoRefresh(false);
      return;
    }
    const timer = window.setInterval(() => {
      if (!isActive || document.hidden || loading || batchCaching || searchInputFocusedRef.current) return;
      queryPlayer(currentTarget, { pageNum: 1, refresh: false, silent: true });
    }, 15000);
    return () => window.clearInterval(timer);
  }, [autoRefresh, isStandalonePopup, isActive, authStatus?.authorized, authStatus?.blocked403, cooldownLeft, batchCaching, currentTarget, loading, queryPlayer]);

  const handleToggleBookmark = async (entry: { battleTag: string; customerToken?: string; bnetId?: string }) => {
    const matchKey = (entry.customerToken || entry.battleTag || '').toLowerCase();
    const existing = bookmarks.find(
      (b) => ((b.customerToken && entry.customerToken && b.customerToken === entry.customerToken) ||
        (b.battleTag || '').toLowerCase() === (entry.battleTag || '').toLowerCase() ||
        (matchKey && (b.customerToken || b.battleTag || '').toLowerCase() === matchKey)),
    );
    try {
      if (existing) {
        await apiDelete(`/api/dashen/bookmarks?id=${encodeURIComponent(existing.id)}`);
        setBookmarks((prev) => prev.filter((x) => x.id !== existing.id));
        toast(`已取消收藏 ${entry.battleTag}`, 'info');
      } else {
        const resp = await apiPost<{ ok: boolean; bookmark: DashenBookmarkDto }>('/api/dashen/bookmarks', entry);
        if (resp.bookmark) {
          setBookmarks((prev) => [resp.bookmark, ...prev.filter((x) => x.id !== resp.bookmark.id)]);
          toast(`已收藏车队 ${entry.battleTag}`, 'success');
        }
      }
    } catch (err) {
      toast(err instanceof ApiError ? err.message : '操作收藏失败', 'error');
    }
  };

  const handleOpenPlayerPopup = async (entry: { battleTag: string; customerToken?: string }) => {
    try {
      await apiPost('/api/dashen/open-player-window', {
        battleTag: entry.battleTag,
        customerToken: entry.customerToken || '',
        gameMode,
        season,
      });
    } catch (err) {
      if (err instanceof ApiError && (err.status === 404 || err.status === 405 || err.status === 501)) {
        queryPlayer({ battleTag: entry.battleTag, customerToken: entry.customerToken, self: false });
      } else {
        toast(err instanceof ApiError ? err.message : '打开独立窗口失败', 'error');
      }
    }
  };

  const handleBatchCacheTop10 = async () => {
    if (batchCaching) {
      batchStopRef.current = true;
      return;
    }
    const candidates = filteredMatches.length > 0 ? filteredMatches : (overview?.matches || []);
    if (candidates.length === 0) return;

    batchStopRef.current = false;
    setBatchCaching(true);

    try {
      const cachedResp = await apiGet<{ ids?: string[] }>('/api/dashen/cached-match-ids');
      const cachedSet = new Set(cachedResp.ids || []);
      const uncached = candidates.filter((m) => !cachedSet.has(m.matchId)).slice(0, 10);
      if (uncached.length === 0) {
        toast('当前列表中的对局均已缓存', 'info');
        return;
      }

      setBatchProgress({ done: 0, total: uncached.length });
      let done = 0;
      let hitRateLimit = false;

      for (const m of uncached) {
        if (batchStopRef.current) break;
        try {
          const q = new URLSearchParams({ matchId: m.matchId, gameMode: m.gameMode || gameMode });
          if (overview?.customerToken) q.set('customerToken', overview.customerToken);
          await apiGet(`/api/dashen/match-detail?${q.toString()}`);
          done++;
          setBatchProgress({ done, total: uncached.length });
        } catch (err) {
          if (err instanceof ApiError && (err.status === 403 || err.status === 429)) {
            hitRateLimit = true;
            toast(`触发限流冷却，已中止批量缓存：${err.message}`, 'error');
            onAuthChanged();
            break;
          }
          done++;
          setBatchProgress({ done, total: uncached.length });
        }
        if (!batchStopRef.current) {
          await new Promise((r) => window.setTimeout(r, 350));
        }
      }
      if (!hitRateLimit) {
        if (batchStopRef.current) {
          toast('已停止批量缓存', 'info');
        } else {
          toast(`已新缓存 ${done} 局详情`, 'success');
        }
      }
    } finally {
      setBatchCaching(false);
      batchStopRef.current = false;
    }
  };

  const uniqueMaps = useMemo(() => {
    const s = new Set<string>();
    (overview?.matches || []).forEach((m) => {
      if (m.mapName) s.add(m.mapName);
    });
    return Array.from(s).sort();
  }, [overview?.matches]);

  const linkedPotgByMatchId = useMemo(() => {
    const map = new Map<string, VideoItem[]>();
    if (isStandalonePopup || !overview?.matches?.length || videos.length === 0) return map;
    for (const m of overview.matches) {
      const linked = findLinkedPotgVideos(m, videos);
      if (linked.length > 0) map.set(m.matchId, linked);
    }
    return map;
  }, [isStandalonePopup, overview?.matches, videos]);

  const linkedMatchCount = linkedPotgByMatchId.size;

  const filteredMatches = useMemo(() => {
    const q = heroSearch.trim().toLowerCase();
    return (overview?.matches || []).filter((m) => {
      const meta = getMatchResultMeta(m.result, m.resultText);
      if (resultFilter !== 'all' && meta.key !== resultFilter) return false;
      if (roleFilter !== 'all' && normalizeRoleFilter(m.roleName) !== roleFilter) return false;
      if (mapFilter !== 'all' && m.mapName !== mapFilter) return false;
      if (onlyWithNote && !notesMap[m.matchId]) return false;
      if (onlyWithPotg && (linkedPotgByMatchId.get(m.matchId)?.length || 0) === 0) return false;
      if (q && !(m.heroName || '').toLowerCase().includes(q) && !(m.mapName || '').toLowerCase().includes(q)) return false;
      return true;
    });
  }, [overview?.matches, resultFilter, roleFilter, mapFilter, onlyWithNote, onlyWithPotg, linkedPotgByMatchId, heroSearch, notesMap]);

  const handleExportMatchesCsv = () => {
    downloadCsv(
      `ow_matches_${overview?.battleTag || 'player'}.csv`,
      ['对局ID', '结果', '模式', '地图', '英雄', '职责', '比分', 'K', 'A', 'D', '终结', '伤害', '治疗', '抵挡', '时间', '笔记'],
      filteredMatches.map((m) => [
        m.matchId,
        m.resultText || m.result,
        m.gameModeZh || m.gameMode,
        m.mapName,
        m.heroName,
        getRoleShortLabel(m.roleName),
        `${m.teamScore}:${m.opponentScore}`,
        m.kills,
        m.assists,
        m.deaths,
        m.finalHits,
        m.heroDamage,
        m.healing,
        m.resistDamage,
        formatUnixTime(m.beginTs),
        notesMap[m.matchId]?.note || '',
      ]),
    );
  };

  const isCurrentBookmarked = useMemo(() => {
    if (!overview) return false;
    return bookmarks.some(
      (b) =>
        (b.customerToken && overview.customerToken && b.customerToken === overview.customerToken) ||
        (overview.battleTag && (b.battleTag || '').toLowerCase() === overview.battleTag.toLowerCase()),
    );
  }, [bookmarks, overview]);

  const availableQueues = useMemo(
    () => (overview ? getAvailableQueues(overview.queueSummaries, overview.summary) : []),
    [overview],
  );
  const activeQueueKey: QueueKey = availableQueues.includes(summaryQueue)
    ? summaryQueue
    : availableQueues[0] || summaryQueue;
  const activeSummary = overview ? resolveQueueSummary(overview.queueSummaries, overview.summary, activeQueueKey) : null;

  const recentStripData = useMemo(() => {
    const list = overview?.matches || [];
    if (list.length === 0) return null;
    let wins = 0;
    let losses = 0;
    let draws = 0;
    const mapCounts = new Map<string, number>();
    const heroCounts = new Map<string, number>();
    for (const m of list) {
      const k = getMatchResultMeta(m.result, m.resultText).key;
      if (k === 'win') wins++;
      else if (k === 'loss') losses++;
      else if (k === 'draw') draws++;
      if (m.mapName) mapCounts.set(m.mapName, (mapCounts.get(m.mapName) || 0) + 1);
      if (m.heroName) heroCounts.set(m.heroName, (heroCounts.get(m.heroName) || 0) + 1);
    }
    let streakType: 'win' | 'loss' | 'draw' | 'unknown' = 'unknown';
    let streakCount = 0;
    for (const m of list) {
      const k = getMatchResultMeta(m.result, m.resultText).key;
      if (k === 'unknown') break;
      if (streakCount === 0) {
        streakType = k;
        streakCount = 1;
      } else if (k === streakType) {
        streakCount++;
      } else {
        break;
      }
    }
    const topMap = Array.from(mapCounts.entries()).sort((a, b) => b[1] - a[1])[0] || null;
    const topHero = Array.from(heroCounts.entries()).sort((a, b) => b[1] - a[1])[0] || null;
    const decided = wins + losses;
    const winRateRatio = decided > 0 ? wins / decided : 0;
    return {
      blocks: list.slice(0, 20),
      wins,
      losses,
      draws,
      winRateRatio,
      streakType,
      streakCount,
      topMap,
      topHero,
    };
  }, [overview?.matches]);

  const roleCards: { key: 'tank' | 'damage' | 'support' | 'open'; label: string }[] = [
    { key: 'tank', label: '重装' },
    { key: 'damage', label: '输出' },
    { key: 'support', label: '支援' },
    { key: 'open', label: '6v6 开放职责' },
  ];

  const handleNoteSaved = (matchId: string, note: DashenMatchNoteDto | null) => {
    setNotesMap((prev) => {
      const next = { ...prev };
      if (!note) delete next[matchId];
      else next[matchId] = note;
      return next;
    });
    onNotesChanged?.();
  };

  const handleDeleteBookmarkById = async (id: string, tag: string) => {
    try {
      await apiDelete(`/api/dashen/bookmarks?id=${encodeURIComponent(id)}`);
      setBookmarks((prev) => prev.filter((x) => x.id !== id));
      toast(`已移除收藏 ${tag}`, 'info');
    } catch (err) {
      toast(err instanceof ApiError ? err.message : '移除收藏失败', 'error');
    }
  };

  return (
    <div className="space-y-3">
      {/* Compact single-row query header (~48px) */}
      <div className="flex flex-wrap items-center gap-2 rounded-lg border border-zinc-800/90 bg-zinc-900/65 px-3 py-2">
        {isStandalonePopup && backStack.length > 0 && (
          <Button
            variant="default"
            size="sm"
            onClick={() => {
              const prev = backStack[backStack.length - 1];
              setBackStack((s) => s.slice(0, -1));
              if (prev.gameMode) setGameMode(prev.gameMode);
              if (typeof prev.season === 'string') setSeason(prev.season);
              setActiveTab('matches');
              queryPlayer(prev, { modeOverride: prev.gameMode, seasonOverride: prev.season });
            }}
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            返回上一位
          </Button>
        )}

        <div ref={searchBoxRef} className="relative flex-1 min-w-[190px] max-w-xs">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-zinc-500" />
          <Input
            value={searchInput}
            onFocus={() => {
              searchInputFocusedRef.current = true;
              setPopoverOpen(true);
            }}
            onBlur={() => {
              searchInputFocusedRef.current = false;
            }}
            onChange={(e) => setSearchInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                setPopoverOpen(false);
                queryPlayer({ battleTag: searchInput, self: false });
              }
            }}
            placeholder="输入战网 ID（如 Player#51234）"
            className="pl-8"
          />

          {popoverOpen && (
            <div className="absolute left-0 right-0 top-full z-30 mt-1.5 rounded-lg border border-zinc-800 bg-zinc-950 p-2 shadow-2xl space-y-2 max-h-88 overflow-y-auto">
              {bookmarks.length > 0 && (
                <div>
                  <div className="px-2 py-1 text-[10px] font-semibold text-amber-300/90 flex items-center gap-1">
                    <Star className="h-3 w-3 fill-amber-400 text-amber-400" />
                    收藏车队 ({bookmarks.length})
                  </div>
                  <div className="space-y-0.5">
                    {bookmarks.map((b) => (
                      <div
                        key={b.id}
                        className="group flex items-center gap-1 rounded px-2 py-1.5 text-xs text-zinc-200 hover:bg-zinc-900"
                      >
                        <button
                          type="button"
                          onClick={() => {
                            setPopoverOpen(false);
                            queryPlayer({ battleTag: b.battleTag, customerToken: b.customerToken, self: false });
                          }}
                          className="min-w-0 flex-1 text-left cursor-pointer"
                        >
                          <div className="truncate font-medium">{b.battleTag}</div>
                          {b.note && <div className="truncate text-[10px] text-zinc-500">{b.note}</div>}
                        </button>
                        {!isStandalonePopup && (
                          <>
                            <button
                              type="button"
                              title="独立窗口打开"
                              onClick={(e) => {
                                e.stopPropagation();
                                setPopoverOpen(false);
                                handleOpenPlayerPopup({ battleTag: b.battleTag, customerToken: b.customerToken });
                              }}
                              className="rounded p-1 text-zinc-500 hover:bg-zinc-800 hover:text-zinc-200 cursor-pointer"
                            >
                              <ExternalLink className="h-3 w-3" />
                            </button>
                            <button
                              type="button"
                              title="与当前玩家 PK"
                              onClick={(e) => {
                                e.stopPropagation();
                                setPopoverOpen(false);
                                setCompareTarget({ battleTag: b.battleTag, customerToken: b.customerToken });
                                setCompareOpen(true);
                              }}
                              className="rounded p-1 text-zinc-500 hover:bg-zinc-800 hover:text-amber-300 cursor-pointer"
                            >
                              <Swords className="h-3 w-3" />
                            </button>
                          </>
                        )}
                        <button
                          type="button"
                          title="删除收藏"
                          onClick={(e) => {
                            e.stopPropagation();
                            handleDeleteBookmarkById(b.id, b.battleTag);
                          }}
                          className="rounded p-1 text-zinc-500 hover:bg-zinc-800 hover:text-rose-400 cursor-pointer"
                        >
                          <X className="h-3 w-3" />
                        </button>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {history.length > 0 && (
                <div>
                  <div className="px-2 py-1 flex items-center justify-between text-[10px] font-semibold text-zinc-400">
                    <span className="inline-flex items-center gap-1">
                      <History className="h-3 w-3" />
                      最近查询 ({history.length})
                    </span>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        setHistory(clearStatsHistory());
                      }}
                      className="inline-flex items-center gap-0.5 text-zinc-500 hover:text-rose-400 cursor-pointer"
                    >
                      <Trash2 className="h-2.5 w-2.5" />
                      清空历史
                    </button>
                  </div>
                  <div className="space-y-0.5">
                    {history.map((h) => (
                      <div
                        key={h.battleTag}
                        className="flex items-center gap-1 rounded px-2 py-1.5 text-xs text-zinc-300 hover:bg-zinc-900"
                      >
                        <button
                          type="button"
                          onClick={() => {
                            setPopoverOpen(false);
                            queryPlayer({ battleTag: h.battleTag, customerToken: h.customerToken, self: false });
                          }}
                          className="min-w-0 flex-1 truncate text-left cursor-pointer"
                        >
                          {h.battleTag}
                        </button>
                        <button
                          type="button"
                          title="删除此条记录"
                          onClick={(e) => {
                            e.stopPropagation();
                            setHistory(removeStatsHistory(h.battleTag));
                          }}
                          className="rounded p-1 text-zinc-600 hover:bg-zinc-800 hover:text-rose-400 cursor-pointer"
                        >
                          <X className="h-3 w-3" />
                        </button>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {!isStandalonePopup && (
                <button
                  type="button"
                  onClick={() => {
                    setPopoverOpen(false);
                    setFriendsOpen(true);
                  }}
                  className="flex w-full items-center justify-between rounded-md border border-zinc-800/80 bg-zinc-900/60 px-2.5 py-2 text-xs font-medium text-amber-300 hover:bg-zinc-900 cursor-pointer"
                >
                  <span className="inline-flex items-center gap-1.5">
                    <Users className="h-3.5 w-3.5" />
                    浏览国服好友榜单
                  </span>
                  <ChevronRight className="h-3.5 w-3.5" />
                </button>
              )}
            </div>
          )}
        </div>

        <SegmentedControl
          value={gameMode}
          onChange={(next) => {
            setGameMode(next);
            if (authStatus?.authorized) {
              queryPlayer(currentTarget, { modeOverride: next, pageNum: 1 });
            }
          }}
          options={[
            { value: 'sport', label: '竞技比赛' },
            { value: 'leisure', label: '快速游戏' },
          ]}
        />

        <Select
          value={season}
          onChange={(e) => {
            const next = e.target.value;
            setSeason(next);
            if (authStatus?.authorized) {
              queryPlayer(currentTarget, { seasonOverride: next, pageNum: 1 });
            }
          }}
        >
          {DASHEN_SEASONS.map((s) => (
            <option key={s.value || 'auto'} value={s.value}>
              {s.label}
            </option>
          ))}
        </Select>

        <Button
          variant="amber"
          size="sm"
          onClick={() => queryPlayer({ battleTag: searchInput, self: false })}
          disabled={loading}
        >
          {loading ? <RefreshCw className="h-3.5 w-3.5 animate-spin" /> : '查询'}
        </Button>

        {authStatus?.authorized && (
          <Button
            variant="default"
            size="sm"
            onClick={() => queryPlayer({ battleTag: '', self: true })}
            disabled={loading}
          >
            <User className="h-3.5 w-3.5" />
            查自己
          </Button>
        )}

        {!isStandalonePopup && (
          <>
            <Button variant="default" size="sm" onClick={() => setFriendsOpen(true)} disabled={!authStatus?.authorized}>
              <Users className="h-3.5 w-3.5" />
              好友
            </Button>

            <Button
              variant="default"
              size="sm"
              onClick={() => {
                setCompareTarget(null);
                setCompareOpen(true);
              }}
              disabled={!authStatus?.authorized}
            >
              <Swords className="h-3.5 w-3.5" />
              PK
            </Button>

            <Button
              variant={autoRefresh ? 'amber' : 'ghost'}
              size="sm"
              onClick={() => setAutoRefresh((v) => !v)}
              disabled={!authStatus?.authorized}
              title="每 15 秒静默刷新（切换页面、隐藏或限流时自动暂停）"
            >
              <Clock className="h-3.5 w-3.5" />
              自动刷新
            </Button>
          </>
        )}

        <Button
          variant="ghost"
          size="icon"
          className="ml-auto"
          onClick={() => setRailCollapsed((v) => !v)}
          title={railCollapsed ? '展开右侧概览栏' : '收起右侧概览栏'}
        >
          {railCollapsed ? <PanelRightOpen className="h-4 w-4" /> : <PanelRightClose className="h-4 w-4" />}
        </Button>
      </div>

      {/* Standalone Popup Encounter Banner */}
      {isStandalonePopup && encounterSummary && encounterSummary.totalMatches > 0 && (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 rounded-lg border border-sky-500/30 bg-sky-500/10 px-3.5 py-2 text-xs text-sky-200">
          <span className="font-semibold">
            本地相遇记录：共 {encounterSummary.totalMatches} 场
          </span>
          {encounterSummary.allyGames > 0 && (
            <span className="tabular-nums">
              同队 {encounterSummary.allyGames} 场（<span className="text-emerald-300">{encounterSummary.allyWins}胜</span> / <span className="text-rose-300">{encounterSummary.allyLosses}负</span>）
            </span>
          )}
          {encounterSummary.enemyGames > 0 && (
            <span className="tabular-nums">
              对阵 {encounterSummary.enemyGames} 场（<span className="text-emerald-300">{encounterSummary.enemyWins}胜</span> / <span className="text-rose-300">{encounterSummary.enemyLosses}负</span>）
            </span>
          )}
          {encounterSummary.lastMapName && (
            <span className="text-sky-300/80">最近地图：{encounterSummary.lastMapName}</span>
          )}
        </div>
      )}

      {/* Rate-limit / 403 / error alert banner */}
      {(cooldownLeft > 0 || error) && (
        <div className="flex items-center gap-2 rounded-lg border border-rose-500/35 bg-rose-500/10 px-3.5 py-2 text-xs text-rose-200">
          <AlertTriangle className="h-4 w-4 shrink-0 text-rose-400" />
          <span className="flex-1 tabular-nums">
            {cooldownLeft > 0
              ? authStatus?.blocked403
                ? `网易大神接口触发 403 风控保护，自动冷却剩余 ${cooldownLeft} 秒（到期自动恢复）。`
                : `网易大神接口触发限流保护 (429)，冷却剩余 ${cooldownLeft} 秒，请稍后再试。`
              : error}
          </span>
          {(cooldownLeft > 0 || authStatus?.blocked403) ? (
            <Button variant="outline" size="xs" onClick={handleResetCooldown} disabled={resettingCooldown}>
              解除冷却
            </Button>
          ) : (
            <button
              type="button"
              onClick={() => setError('')}
              className="rounded p-0.5 text-rose-300/70 hover:bg-rose-500/20 hover:text-rose-100 cursor-pointer"
              title="关闭提示"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
      )}

      {/* Unauthenticated empty state */}
      {!authStatus?.authorized ? (
        <Card className="py-16 text-center space-y-3">
          <ShieldCheck className="mx-auto h-9 w-9 text-amber-400" />
          <div className="text-sm font-semibold text-zinc-100">尚未连接网易大神国服账号</div>
          <p className="text-xs text-zinc-400 max-w-md mx-auto">
            登录后即可查询自己、好友与同局玩家的快速/竞技战绩、赛季英雄与近 7 天战报。凭证仅使用 Windows DPAPI 本地加密保存。
          </p>
          <Button variant="amber" size="md" onClick={onOpenAuthDialog}>
            立即扫码授权
          </Button>
        </Card>
      ) : (
        /* Main 2-column responsive layout */
        <div
          className={
            railCollapsed
              ? 'grid grid-cols-1 gap-4'
              : 'grid grid-cols-1 xl:grid-cols-[minmax(0,1fr)_320px] gap-4 items-start'
          }
        >
          {/* Left Main Column */}
          <div className="min-w-0 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <SegmentedControl
                value={activeTab}
                onChange={setActiveTab}
                options={[
                  { value: 'matches', label: '最近对局', badge: overview?.matches?.length || 0 },
                  { value: 'heroes', label: '赛季英雄', badge: overview?.heroStats?.length || 0 },
                  { value: 'report', label: '近7天战报' },
                ]}
              />
              {overview?.notice && (
                <span className="text-[11px] text-amber-300/90 truncate max-w-md">{overview.notice}</span>
              )}
            </div>

            {activeTab === 'matches' && (
              <div className="space-y-2.5">
                {/* Compact collapsible RecentAnalyticsStrip */}
                {recentStripData && (
                  <Card className="px-3 py-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        onClick={() => setStripExpanded((v) => !v)}
                        className="inline-flex items-center gap-1 text-[11px] font-semibold text-zinc-200 hover:text-amber-300 cursor-pointer"
                      >
                        近期走势
                        {stripExpanded ? <ChevronUp className="h-3.5 w-3.5 text-zinc-500" /> : <ChevronDown className="h-3.5 w-3.5 text-zinc-500" />}
                      </button>
                      <span className="text-[11px] text-zinc-400 tabular-nums">
                        {recentStripData.wins}胜 {recentStripData.losses}负{recentStripData.draws > 0 ? ` ${recentStripData.draws}平` : ''}
                        <span className={`ml-1 font-semibold ${recentStripData.winRateRatio >= 0.5 ? 'text-emerald-400' : 'text-rose-400'}`}>
                          ({formatRatioPct(recentStripData.winRateRatio, 0)})
                        </span>
                      </span>
                      {recentStripData.streakCount >= 2 && (
                        <Badge variant={recentStripData.streakType === 'win' ? 'win' : recentStripData.streakType === 'loss' ? 'loss' : 'draw'}>
                          {recentStripData.streakType === 'win' ? `${recentStripData.streakCount}连胜` : recentStripData.streakType === 'loss' ? `${recentStripData.streakCount}连败` : `${recentStripData.streakCount}连平`}
                        </Badge>
                      )}
                      {recentStripData.topMap && (
                        <button
                          type="button"
                          onClick={() => setMapFilter((cur) => (cur === recentStripData.topMap![0] ? 'all' : recentStripData.topMap![0]))}
                          className={`rounded-full border px-2 py-0 text-[10px] leading-4.5 cursor-pointer transition-colors ${
                            mapFilter === recentStripData.topMap[0]
                              ? 'border-amber-500/50 bg-amber-500/18 text-amber-200'
                              : 'border-zinc-800 bg-zinc-950/70 text-zinc-400 hover:text-zinc-200'
                          }`}
                          title="点击按此地图筛选"
                        >
                          最常地图: {recentStripData.topMap[0]} ({recentStripData.topMap[1]})
                        </button>
                      )}
                      {recentStripData.topHero && (
                        <button
                          type="button"
                          onClick={() => setHeroSearch((cur) => (cur === recentStripData.topHero![0] ? '' : recentStripData.topHero![0]))}
                          className={`rounded-full border px-2 py-0 text-[10px] leading-4.5 cursor-pointer transition-colors ${
                            heroSearch === recentStripData.topHero[0]
                              ? 'border-amber-500/50 bg-amber-500/18 text-amber-200'
                              : 'border-zinc-800 bg-zinc-950/70 text-zinc-400 hover:text-zinc-200'
                          }`}
                          title="点击按此英雄筛选"
                        >
                          最常英雄: {recentStripData.topHero[0]} ({recentStripData.topHero[1]})
                        </button>
                      )}
                    </div>
                    {stripExpanded && (
                      <div className="mt-2 flex items-center gap-1 overflow-x-auto pb-0.5">
                        {recentStripData.blocks.map((m) => {
                          const k = getMatchResultMeta(m.result, m.resultText).key;
                          const colorClass =
                            k === 'win'
                              ? 'bg-emerald-500/85 hover:bg-emerald-400 text-zinc-950'
                              : k === 'loss'
                                ? 'bg-rose-500/85 hover:bg-rose-400 text-zinc-950'
                                : 'bg-zinc-600 hover:bg-zinc-500 text-zinc-100';
                          const ch = k === 'win' ? '胜' : k === 'loss' ? '负' : k === 'draw' ? '平' : '?';
                          return (
                            <button
                              key={`strip-${m.matchId}`}
                              type="button"
                              onClick={() => setDetailMatchId(m.matchId)}
                              title={`${m.mapName || '-'} · ${m.heroName || '-'} · K/A/D ${m.kills}/${m.assists}/${m.deaths} · ${formatUnixTime(m.beginTs)}`}
                              className={`h-5 w-5 shrink-0 rounded text-[10px] font-bold leading-5 text-center transition-colors cursor-pointer ${colorClass}`}
                            >
                              {ch}
                            </button>
                          );
                        })}
                      </div>
                    )}
                  </Card>
                )}

                {/* Compact filter bar */}
                <div className="flex flex-wrap items-center gap-2">
                  <SegmentedControl
                    value={resultFilter}
                    onChange={setResultFilter}
                    options={[
                      { value: 'all', label: '全部' },
                      { value: 'win', label: '胜' },
                      { value: 'loss', label: '负' },
                      { value: 'draw', label: '平' },
                    ]}
                  />
                  <Select
                    value={roleFilter}
                    onChange={(e) => setRoleFilter(e.target.value as 'all' | 'tank' | 'damage' | 'support')}
                  >
                    <option value="all">全部职责</option>
                    <option value="tank">重装</option>
                    <option value="damage">输出</option>
                    <option value="support">支援</option>
                  </Select>
                  <Select value={mapFilter} onChange={(e) => setMapFilter(e.target.value)}>
                    <option value="all">全部地图</option>
                    {uniqueMaps.map((m) => (
                      <option key={m} value={m}>
                        {m}
                      </option>
                    ))}
                  </Select>
                  <Input
                    value={heroSearch}
                    onChange={(e) => setHeroSearch(e.target.value)}
                    placeholder="筛选英雄或地图..."
                    className="w-36"
                  />
                  <label className="inline-flex items-center gap-1.5 text-xs text-zinc-300 cursor-pointer select-none px-1">
                    <input
                      type="checkbox"
                      checked={onlyWithNote}
                      onChange={(e) => setOnlyWithNote(e.target.checked)}
                      className="accent-amber-500 rounded"
                    />
                    仅看有笔记
                  </label>
                  {!isStandalonePopup && (
                    <label
                      className="inline-flex items-center gap-1.5 text-xs text-zinc-300 cursor-pointer select-none px-1"
                      title="仅显示与本地全场最佳视频成功连携的对局"
                    >
                      <input
                        type="checkbox"
                        checked={onlyWithPotg}
                        onChange={(e) => setOnlyWithPotg(e.target.checked)}
                        className="accent-amber-500 rounded"
                      />
                      仅看有高光{linkedMatchCount > 0 ? ` (${linkedMatchCount})` : ''}
                    </label>
                  )}
                  <span className="text-[11px] text-zinc-500 tabular-nums">
                    显示 {filteredMatches.length} / 共 {overview?.matches?.length || 0} 局 · 第 {page} 页
                  </span>
                  <div className="ml-auto flex items-center gap-1.5">
                    <Button
                      variant="default"
                      size="xs"
                      onClick={handleExportMatchesCsv}
                      disabled={filteredMatches.length === 0}
                    >
                      <Download className="h-3 w-3" />
                      导出 CSV
                    </Button>
                    <Button
                      variant={batchCaching ? 'danger' : 'default'}
                      size="xs"
                      onClick={handleBatchCacheTop10}
                      disabled={!overview?.matches?.length}
                    >
                      {batchCaching ? (
                        <>
                          <Square className="h-3 w-3" />
                          停止 ({batchProgress.done}/{batchProgress.total})
                        </>
                      ) : (
                        <>
                          <Database className="h-3 w-3" />
                          缓存前10局详情
                        </>
                      )}
                    </Button>
                  </div>
                </div>

                {/* High-readability clean 2-line match list */}
                {loading && !overview ? (
                  <Card className="py-16 text-center text-xs text-zinc-500">正在查询国服战绩...</Card>
                ) : filteredMatches.length === 0 ? (
                  <Card className="py-14 text-center space-y-2.5 text-xs text-zinc-500">
                    <div>{overview ? '当前筛选条件下暂无对局记录' : '请输入战网 ID 或点击「查自己」开始查询'}</div>
                    {overview && (overview.matches?.length || 0) === 0 && (
                      <Button
                        variant="default"
                        size="sm"
                        onClick={() => {
                          const nextMode = gameMode === 'sport' ? 'leisure' : 'sport';
                          setGameMode(nextMode);
                          queryPlayer(currentTarget, { modeOverride: nextMode, pageNum: 1 });
                        }}
                      >
                        切换到{gameMode === 'sport' ? '快速游戏' : '竞技比赛'}查询
                      </Button>
                    )}
                  </Card>
                ) : (
                  <div className="space-y-1.5">
                    {filteredMatches.map((m: DashenMatchSummaryDto) => {
                      const res = getMatchResultMeta(m.result, m.resultText);
                      const heroIcon = safeImageUrl(m.heroIcon);
                      const note = notesMap[m.matchId];
                      const linkedVideos = isStandalonePopup ? [] : (linkedPotgByMatchId.get(m.matchId) || []);

                      return (
                        <div
                          key={m.matchId}
                          onClick={() => setDetailMatchId(m.matchId)}
                          className="group relative flex items-center gap-3 overflow-hidden rounded-lg border border-zinc-800/85 bg-zinc-900/55 pl-3 pr-3 py-2 hover:bg-zinc-900 hover:border-zinc-700 transition-colors cursor-pointer"
                        >
                          <span className={`absolute left-0 top-0 bottom-0 w-1 ${res.accentClass}`} />

                          {heroIcon ? (
                            <img src={heroIcon} alt="" className="h-9 w-9 rounded-md object-cover bg-zinc-800 shrink-0" />
                          ) : (
                            <div className="h-9 w-9 rounded-md bg-zinc-800 shrink-0" />
                          )}

                          <div className="min-w-0 flex-1 space-y-0.5">
                            {/* Line 1: Primary */}
                            <div className="flex items-center gap-1.5 flex-wrap">
                              <Badge variant={res.badgeVariant}>{res.label}</Badge>
                              <span className="text-xs font-semibold text-zinc-100 truncate">{m.mapName || '未知地图'}</span>
                              {(m.mapModeZh || m.instanceTypeZh) && (
                                <span className="text-[10px] text-zinc-500">
                                  {[m.mapModeZh, m.instanceTypeZh].filter(Boolean).join(' · ')}
                                </span>
                              )}
                              {m.rankText && (
                                <span className="rounded border border-amber-500/30 bg-amber-500/10 px-1 py-0 text-[10px] leading-4 text-amber-200">
                                  {m.rankText}
                                </span>
                              )}
                              <span className="text-[11px] font-medium text-zinc-300">{m.heroName || '-'}</span>
                              <span className={`rounded border px-1 py-0 text-[10px] leading-4 ${getRoleBadgeClass(m.roleName)}`}>
                                {getRoleShortLabel(m.roleName)}
                              </span>
                              <span className="text-[11px] text-zinc-400 tabular-nums">
                                {m.teamScore}:{m.opponentScore}
                              </span>
                              {m.killMax && <Badge variant="amber">K最多</Badge>}
                              {m.heroDamageMax && <Badge variant="amber">伤最多</Badge>}
                              {m.cureMax && <Badge variant="win">疗最多</Badge>}
                              {m.resistDamageMax && <Badge variant="info">挡最多</Badge>}
                            </div>
                            {/* Line 2: Secondary metrics & notes preview */}
                            <div className="flex items-center gap-x-2.5 gap-y-0.5 flex-wrap text-[10.5px] text-zinc-500 tabular-nums">
                              <span>终结 {formatNumber(m.finalHits)}</span>
                              <span>抵挡 {formatNumber(m.resistDamage)}</span>
                              <span>承伤 {formatNumber(m.damageTaken)}</span>
                              <span>受疗 {formatNumber(m.healingTaken)}</span>
                              {m.durationSec > 0 && <span>· {formatDuration(m.durationSec)}</span>}
                              <span title={formatUnixTime(m.beginTs)}>· {formatRelativeTime(m.beginTs)}</span>
                              {note && (
                                <span className="inline-flex items-center gap-1 text-amber-300/90 max-w-[260px] truncate" title={note.note || note.tags.join('、')}>
                                  <StickyNote className="h-2.5 w-2.5 shrink-0" />
                                  {note.tags.length > 0 && <span>[{note.tags.join('/')}]</span>}
                                  {note.note && <span className="truncate">{note.note}</span>}
                                </span>
                              )}
                            </div>
                          </div>

                          <div className="hidden sm:flex flex-col items-end shrink-0 tabular-nums">
                            <div className="text-xs font-semibold text-zinc-100">
                              {m.kills} <span className="text-zinc-500">/</span> {m.assists} <span className="text-zinc-500">/</span>{' '}
                              <span className="text-zinc-400">{m.deaths}</span>
                            </div>
                            <div className="text-[10px] text-zinc-400">
                              伤 {formatNumber(m.heroDamage)} · 疗 {formatNumber(m.healing)}
                            </div>
                          </div>

                          {linkedVideos.length > 0 && (
                            <Button
                              variant="amber"
                              size="xs"
                              onClick={(e) => {
                                e.stopPropagation();
                                onOpenVideo(linkedVideos[0].id);
                              }}
                              title={`打开关联高光：${linkedVideos[0].fileName}`}
                            >
                              <Film className="h-3 w-3" />
                              {linkedVideos.length > 1 ? `${linkedVideos.length} 段高光` : '关联高光'}
                            </Button>
                          )}

                          <ChevronRight className="h-4 w-4 text-zinc-600 group-hover:text-zinc-300 shrink-0" />
                        </div>
                      );
                    })}
                  </div>
                )}

                {overview?.hasMore && (
                  <div className="flex justify-center pt-1">
                    <Button
                      variant="default"
                      size="sm"
                      disabled={loadingMore}
                      onClick={() => queryPlayer(currentTarget, { pageNum: page + 1, append: true })}
                    >
                      {loadingMore ? <RefreshCw className="h-3.5 w-3.5 animate-spin" /> : null}
                      {loadingMore ? '加载中...' : '加载更多对局'}
                    </Button>
                  </div>
                )}
              </div>
            )}

            {activeTab === 'heroes' && <HeroStatsPanel heroStats={overview?.heroStats || []} />}

            {activeTab === 'report' && (
              <ReportPanel
                gameMode={gameMode}
                authorized={!!authStatus?.authorized}
                cacheResetKey={cacheResetKey}
                onSelectPlayer={(t) => {
                  queryPlayer({ battleTag: t.battleTag, customerToken: t.customerToken, self: false });
                  setActiveTab('matches');
                }}
                onOpenCompare={(t) => {
                  setCompareTarget(t);
                  setCompareOpen(true);
                }}
              />
            )}
          </div>

          {/* Right Sticky Summary Sidebar (320px) */}
          {!railCollapsed && (
            <aside className="space-y-3 xl:sticky xl:top-3">
              {/* Compact Player Identity Card */}
              <Card className="p-3.5 space-y-2.5">
                <div className="flex items-start gap-2.5">
                  <PlayerAvatar url={overview?.iconUrl} name={overview?.battleTag} className="h-11 w-11" />
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5">
                      <span className="text-sm font-semibold text-zinc-50 truncate">{overview?.battleTag || '未查询玩家'}</span>
                      {overview?.fromCache && <Badge variant="outline">缓存</Badge>}
                    </div>
                    <div className="mt-0.5 flex items-center gap-1 text-[11px] text-zinc-400 min-w-0">
                      {safeImageUrl(overview?.titleIconUrl) && (
                        <img src={safeImageUrl(overview?.titleIconUrl)} alt="" className="h-3.5 w-3.5 object-contain shrink-0" />
                      )}
                      <span className="truncate">{overview?.title || '暂无称号'}</span>
                    </div>
                    <div
                      className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[10px] text-zinc-500 tabular-nums"
                      title={overview?.honorUpdatedDate ? `信誉数据更新于 ${overview.honorUpdatedDate}` : undefined}
                    >
                      {(overview?.endorsementLevel || overview?.level) && (
                        <span>赞赏 {overview?.endorsementLevel || overview?.level}</span>
                      )}
                      {overview && overview.honorReceived > 0 && <span>获赞 {overview.honorReceived}</span>}
                      {overview && overview.honorSent > 0 && <span>送赞 {overview.honorSent}</span>}
                      {overview && (overview.honorReceived > 0 || overview.honorSent > 0 || overview.reportedCount > 0) && (
                        <span className={overview.reportedCount > 0 ? 'text-rose-300/90' : ''}>
                          举报 {overview.reportedCount}
                        </span>
                      )}
                      {overview?.gameTimeText && <span>{overview.gameTimeText}</span>}
                    </div>
                    {overview?.honorComment && (
                      <div className="mt-0.5 text-[10px] text-amber-300/85 truncate" title={overview.honorComment}>
                        {overview.honorComment}
                      </div>
                    )}
                  </div>
                </div>

                {overview?.notice && (
                  <div className="rounded-md border border-amber-500/25 bg-amber-500/8 px-2.5 py-1.5 text-[10.5px] leading-relaxed text-amber-200 whitespace-pre-wrap break-words">
                    {overview.notice}
                  </div>
                )}

                {overview && (
                  <div className="flex items-center gap-1.5 pt-1 border-t border-zinc-800/80">
                    <Button
                      variant={isCurrentBookmarked ? 'amber' : 'default'}
                      size="xs"
                      className="flex-1"
                      onClick={() =>
                        handleToggleBookmark({
                          battleTag: overview.battleTag,
                          customerToken: overview.customerToken,
                          bnetId: overview.bnetId,
                        })
                      }
                    >
                      <Star className={`h-3 w-3 ${isCurrentBookmarked ? 'fill-zinc-950' : ''}`} />
                      {isCurrentBookmarked ? '已收藏车队' : '收藏车队'}
                    </Button>
                    <Button
                      variant="default"
                      size="xs"
                      onClick={() => queryPlayer(currentTarget, { pageNum: 1, refresh: true })}
                      disabled={loading}
                    >
                      <RefreshCw className={`h-3 w-3 ${loading ? 'animate-spin' : ''}`} />
                      强制刷新
                    </Button>
                  </div>
                )}
              </Card>

              {/* 4 Compact Role Rank Cards (2x2 grid) with expand toggle */}
              <div className="space-y-1.5">
                <div className="flex items-center justify-between px-0.5">
                  <span className="text-[11px] font-semibold text-zinc-300">职责段位</span>
                  <div className="flex items-center gap-2.5">
                    {overview && (
                      <button
                        type="button"
                        onClick={() => setSeasonRanksOpen(true)}
                        className="text-[10.5px] text-sky-300 hover:text-sky-200 cursor-pointer"
                      >
                        全赛季汇总
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => setRankDetailsExpanded((v) => !v)}
                      className="text-[10.5px] text-amber-300/90 hover:text-amber-200 cursor-pointer"
                    >
                      {rankDetailsExpanded ? '收起' : '详情'}
                    </button>
                  </div>
                </div>
                {overview?.rankFallbackSeason && (
                  <div className="rounded border border-amber-500/25 bg-amber-500/8 px-2 py-1 text-[10px] text-amber-200">
                    当前赛季暂无排位定级，以下为最近排位记录（第 {overview.rankFallbackSeason} 赛季）
                  </div>
                )}
                {gameMode === 'leisure' && overview && (
                  <div className="rounded border border-zinc-800 bg-zinc-900/60 px-2 py-1 text-[10px] text-zinc-400">
                    快速游戏不计入竞技段位，以下为竞技职责段位参考
                  </div>
                )}
                <div className="grid grid-cols-2 gap-2">
                  {roleCards.map((rc) => {
                    const r = findRoleRank(overview?.roleRanks, rc.key);
                    const isRanked = !!(r && r.isRanked && r.currentRank);
                    return (
                      <Card key={rc.key} className="p-2.5 space-y-1">
                        <div className="flex items-center justify-between">
                          <span className="text-[11px] font-medium text-zinc-400">{rc.label}</span>
                          {r && r.games > 0 && (
                            <span className="text-[10px] text-emerald-400 tabular-nums">{formatPct(r.winRate, 0)}</span>
                          )}
                        </div>
                        <div className={`text-xs font-semibold truncate ${isRanked ? 'text-zinc-100' : 'text-zinc-500'}`}>
                          {isRanked ? r!.currentRank : '未定级'}
                        </div>
                        <div className="text-[10px] text-zinc-500 tabular-nums truncate">
                          {r?.peakRank ? `最高 ${r.peakRank}` : r && r.games > 0 ? `${r.games} 场` : '暂无记录'}
                        </div>
                        {r?.frequentHeroNames && r.frequentHeroNames.length > 0 && (
                          <div className="text-[10px] text-amber-300/80 truncate" title={r.frequentHeroNames.slice(0, 4).join(' · ')}>
                            {r.frequentHeroNames.slice(0, 4).join(' · ')}
                          </div>
                        )}
                        {rankDetailsExpanded && r && (r.games > 0 || r.rankSeason) && (
                          <div className="pt-1 mt-1 border-t border-zinc-800/70 space-y-0.5 text-[10px] text-zinc-400 tabular-nums">
                            {r.rankSeason && <div>第 {r.rankSeason} 赛季</div>}
                            {r.games > 0 && <div>{r.wins}胜 / {r.losses}负 · KDA {formatNumber(r.kda, 1)}</div>}
                            {r.maxWinStreak > 0 && <div>最高连胜 {r.maxWinStreak}</div>}
                            {r.coreLabel && r.coreCount > 0 && <div>{r.coreLabel}: {r.coreCount}</div>}
                            {(r.aveKill > 0 || r.aveDeath > 0 || r.aveFinalHit > 0) && (
                              <div>均 {formatNumber(r.aveKill, 1)} / {formatNumber(r.aveDeath, 1)} · 终 {formatNumber(r.aveFinalHit, 1)}</div>
                            )}
                          </div>
                        )}
                      </Card>
                    );
                  })}
                </div>
              </div>

              {/* Season Queue Overview Card (strictly 2 queues: preset | open, only showing queues with matchSum > 0) */}
              <Card className="p-3 space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-zinc-200">赛季概览</span>
                  {availableQueues.length > 1 ? (
                    <SegmentedControl
                      value={activeQueueKey}
                      onChange={setSummaryQueue}
                      options={QUEUE_OPTIONS.filter((o) => availableQueues.includes(o.value))}
                    />
                  ) : availableQueues.length === 1 ? (
                    <Badge variant="outline">
                      {availableQueues[0] === 'open' ? '6v6 开放职责' : '预设职责'}
                    </Badge>
                  ) : null}
                </div>

                {!activeSummary ? (
                  <div className="py-5 text-center text-xs text-zinc-500">
                    暂无赛季队列统计数据
                  </div>
                ) : (
                  <div className="space-y-2">
                    <div className="flex items-baseline justify-between">
                      <div>
                        <span className="text-lg font-bold text-emerald-400 tabular-nums">
                          {formatPct(activeSummary.winRate, 1)}
                        </span>
                        <span className="ml-1 text-[11px] text-zinc-400">胜率</span>
                      </div>
                      <div className="text-[11px] text-zinc-400 tabular-nums">
                        {activeSummary.winSum}胜 / {activeSummary.lossSum}负 ({activeSummary.matchSum}场)
                      </div>
                    </div>

                    <div className="grid grid-cols-2 gap-1.5 text-xs tabular-nums">
                      {[
                        { label: '场均消灭', val: formatNumber(activeSummary.aveKill, 1), d: formatDelta(activeSummary.aveKill, activeSummary.serverKill), tip: activeSummary.serverKill > 0 ? `国服均值 ${formatNumber(activeSummary.serverKill, 1)}` : undefined },
                        { label: '场均死亡', val: formatNumber(activeSummary.aveDeath, 1), d: formatDelta(activeSummary.aveDeath, activeSummary.serverDeath, true), tip: activeSummary.serverDeath > 0 ? `国服均值 ${formatNumber(activeSummary.serverDeath, 1)}` : undefined },
                        { label: '场均助攻', val: formatNumber(activeSummary.aveAssist, 1), d: null, tip: undefined },
                        { label: '场均终结', val: formatNumber(activeSummary.aveFinalHit, 1), d: null, tip: undefined },
                        ...(activeSummary.aveIndividualKill && activeSummary.aveIndividualKill > 0
                          ? [{ label: '场均单杀', val: formatNumber(activeSummary.aveIndividualKill, 1), d: null, tip: undefined }]
                          : []),
                        { label: '场均伤害', val: formatNumber(activeSummary.aveHeroDamage), d: formatDelta(activeSummary.aveHeroDamage, activeSummary.serverDamage), tip: activeSummary.serverDamage > 0 ? `国服均值 ${formatNumber(activeSummary.serverDamage)}` : undefined },
                        { label: '场均治疗', val: formatNumber(activeSummary.aveCure), d: formatDelta(activeSummary.aveCure, activeSummary.serverCure), tip: activeSummary.serverCure > 0 ? `国服均值 ${formatNumber(activeSummary.serverCure)}` : undefined },
                        { label: '场均抵挡', val: formatNumber(activeSummary.aveResistDamage), d: formatDelta(activeSummary.aveResistDamage, activeSummary.serverResistDamage), tip: activeSummary.serverResistDamage > 0 ? `国服均值 ${formatNumber(activeSummary.serverResistDamage)}` : undefined },
                      ].map((item) => (
                        <div key={item.label} title={item.tip} className="rounded border border-zinc-800/75 bg-zinc-950/60 px-2 py-1.5">
                          <div className="text-[10px] text-zinc-500">{item.label}</div>
                          <div className="mt-0.5 flex items-center justify-between gap-1">
                            <span className="font-semibold text-zinc-100">{item.val}</span>
                            {item.d && (
                              <span
                                className={`text-[10px] font-medium ${
                                  item.d.tone === 'good'
                                    ? 'text-emerald-400'
                                    : item.d.tone === 'bad'
                                      ? 'text-rose-400'
                                      : 'text-zinc-500'
                                }`}
                              >
                                {item.d.text}
                              </span>
                            )}
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </Card>

              {/* Recent Form Card (recentMatchCount) */}
              {overview?.recentForm &&
                (overview.recentForm.winRate > 0 ||
                  overview.recentForm.aveKill > 0 ||
                  overview.recentForm.aveDamage > 0) && (
                <Card className="p-3 space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-zinc-200">近期状态</span>
                    <div className="flex items-center gap-1.5">
                      {overview.recentForm.roleName && (
                        <Badge variant="outline">主打 {getRoleShortLabel(overview.recentForm.roleName)}</Badge>
                      )}
                      <span
                        className={`text-xs font-bold tabular-nums ${
                          overview.recentForm.winRate >= 50 ? 'text-emerald-400' : 'text-rose-400'
                        }`}
                      >
                        {formatPct(overview.recentForm.winRate, 1)}
                      </span>
                    </div>
                  </div>
                  <div className="grid grid-cols-2 gap-1.5 text-xs tabular-nums">
                    <div className="rounded border border-zinc-800/75 bg-zinc-950/60 px-2 py-1.5">
                      <div className="text-[10px] text-zinc-500">近期场均消灭</div>
                      <div className="mt-0.5 font-semibold text-zinc-100">
                        {formatNumber(overview.recentForm.aveKill, 1)}
                      </div>
                    </div>
                    <div className="rounded border border-zinc-800/75 bg-zinc-950/60 px-2 py-1.5">
                      <div className="text-[10px] text-zinc-500">近期场均伤害</div>
                      <div className="mt-0.5 font-semibold text-zinc-100">
                        {formatNumber(overview.recentForm.aveDamage)}
                      </div>
                    </div>
                    {overview.recentForm.aveCure > 0 && (
                      <div className="rounded border border-zinc-800/75 bg-zinc-950/60 px-2 py-1.5">
                        <div className="text-[10px] text-zinc-500">近期场均治疗</div>
                        <div className="mt-0.5 font-semibold text-zinc-100">
                          {formatNumber(overview.recentForm.aveCure)}
                        </div>
                      </div>
                    )}
                    {overview.recentForm.aveResistDamage > 0 && (
                      <div className="rounded border border-zinc-800/75 bg-zinc-950/60 px-2 py-1.5">
                        <div className="text-[10px] text-zinc-500">近期场均抵挡</div>
                        <div className="mt-0.5 font-semibold text-zinc-100">
                          {formatNumber(overview.recentForm.aveResistDamage)}
                        </div>
                      </div>
                    )}
                  </div>
                </Card>
              )}

              {/* Frequent Heroes Chips */}
              {overview?.frequentHeroes && overview.frequentHeroes.length > 0 && (
                <Card className="p-3 space-y-2">
                  <div className="text-xs font-semibold text-zinc-200">常用英雄</div>
                  <div className="flex flex-wrap gap-1.5">
                    {overview.frequentHeroes.map((h) => (
                      <Badge key={h.heroGuid || h.heroName} variant="outline">
                        {h.heroName}
                        <span className="text-zinc-500">{getRoleShortLabel(h.roleName)}</span>
                      </Badge>
                    ))}
                  </div>
                </Card>
              )}
            </aside>
          )}
        </div>
      )}

      {/* Slide-over Match Detail Sheet */}
      <MatchDetailSheet
        open={!!detailMatchId}
        onClose={() => setDetailMatchId(null)}
        matchId={detailMatchId}
        customerToken={overview?.customerToken || ''}
        gameMode={gameMode}
        season={season}
        videos={videos}
        onOpenVideo={onOpenVideo}
        initialNote={detailMatchId ? notesMap[detailMatchId] || null : null}
        isStandalonePopup={isStandalonePopup}
        onNoteSaved={handleNoteSaved}
        onNavigatePlayer={(target) => queryPlayer({ ...target, self: false }, { pushBack: true })}
        onOpenCompare={(target) => {
          setCompareTarget(target);
          setCompareOpen(true);
        }}
      />

      {/* Friends Drawer */}
      <FriendsDrawer
        open={friendsOpen}
        onClose={() => setFriendsOpen(false)}
        gameMode={gameMode}
        season={season}
        cacheResetKey={cacheResetKey}
        bookmarks={bookmarks}
        onToggleBookmark={handleToggleBookmark}
        onSelectPlayer={(target) => queryPlayer({ ...target, self: false })}
        onOpenCompare={(target) => {
          setCompareTarget(target);
          setCompareOpen(true);
        }}
        onLoadedFriends={setFriendsCache}
      />

      {/* PK Compare Modal */}
      <CompareModal
        open={compareOpen}
        onClose={() => setCompareOpen(false)}
        leftPlayer={overview}
        initialTarget={compareTarget}
        gameMode={gameMode}
        season={season}
        bookmarks={bookmarks}
        friends={friendsCache}
      />

      {/* All-Season Competitive Rank History Modal */}
      <SeasonRanksModal
        open={seasonRanksOpen}
        onClose={() => setSeasonRanksOpen(false)}
        battleTag={overview?.battleTag || currentTarget.battleTag || ''}
        customerToken={overview?.customerToken || currentTarget.customerToken || ''}
        bnetId={overview?.bnetId || ''}
        isSelf={currentTarget.self}
        onAuthChanged={onAuthChanged}
      />
    </div>
  );
}
