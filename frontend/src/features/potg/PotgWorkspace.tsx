import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  Search,
  Star,
  RotateCcw,
  LayoutGrid,
  Grid3x3,
  BarChart3,
  CheckSquare,
  Play,
  Download,
  FolderOpen,
  Film,
  Trash2,
  ClipboardCopy,
  Tag,
  Sparkles,
  FolderSync,
  Check,
  Zap,
  MessageSquare,
  Smartphone,
  Link2,
  Pencil,
  X,
  Loader2,
  CheckCircle2,
  AlertTriangle,
  Wand2,
} from 'lucide-react';
import { Dialog } from '@/components/ui/dialog';
import { Button, Badge, Card, Input, Progress, Select } from '@/components/ui/primitives';
import { useToast } from '@/components/ui/toast';
import { apiDelete, apiGet, apiPost, mediaThumbUrl, mediaVideoUrl } from '@/lib/api';
import {
  cn,
  copyTextSafe,
  formatBytes,
  formatDuration,
  getVideoDisplayTitle,
  getVideoHero,
  getVideoMap,
} from '@/lib/utils';
import type { ExportJobStatus, ExportRequest, StatusResponse, VideoItem } from '@/types/api';
import { VideoPlayerModal } from './VideoPlayerModal';
import { ExportModal } from './ExportModal';
import { ConcatModal } from './ConcatModal';
import { LibraryStatsModal } from './LibraryStatsModal';
import { LibraryOrganizeModal } from './LibraryOrganizeModal';

export interface PotgWorkspaceProps {
  statusData: StatusResponse | null;
  videos: VideoItem[];
  loading: boolean;
  externalOpenVideoId?: string | null;
  onClearExternalOpenVideo?: () => void;
  onRefresh: () => Promise<void>;
  onOpenMigrateModal: () => void;
  onOpenFfmpegDialog: () => void;
}

type SortKey = 'newest' | 'oldest' | 'largest' | 'longest' | 'hero';
type TimeRangeKey = 'all' | 'today' | '7d' | '30d' | '90d' | 'year' | 'custom';

function getVideoTimestamp(v: VideoItem): number {
  const raw = v.capturedAt || v.lastModified || '';
  const ts = Date.parse(raw);
  return Number.isFinite(ts) ? ts : NaN;
}

function shortenSeasonLabel(label: string): string {
  if (!label) return '';
  const m = /第\s*(\d+)\s*赛季/.exec(label);
  if (m) return `S${m[1]}`;
  return label.length > 8 ? `${label.slice(0, 8)}…` : label;
}

function VideoCardThumb({
  video,
  ffmpegAvailable,
  batchMode,
  activeVideoPath,
}: {
  video: VideoItem;
  ffmpegAvailable: boolean;
  batchMode: boolean;
  activeVideoPath?: string;
}) {
  const [imgFailed, setImgFailed] = useState(false);
  const [vidFailed, setVidFailed] = useState(false);
  const [hoverPreview, setHoverPreview] = useState(false);
  const hoverTimerRef = useRef<number | null>(null);
  const previewVideoRef = useRef<HTMLVideoElement | null>(null);

  const cleanupHover = () => {
    if (hoverTimerRef.current) {
      window.clearTimeout(hoverTimerRef.current);
      hoverTimerRef.current = null;
    }
    const el = previewVideoRef.current;
    if (el) {
      try {
        el.pause();
        el.removeAttribute('src');
        el.load();
      } catch {
        // ignore cleanup errors
      }
    }
    setHoverPreview(false);
  };

  useEffect(() => {
    setImgFailed(false);
    setVidFailed(false);
    cleanupHover();
  }, [video.id, video.mediaVersion, activeVideoPath]);

  useEffect(() => {
    if (batchMode) cleanupHover();
  }, [batchMode]);

  useEffect(() => () => cleanupHover(), []);

  const canShowImg = (video.hasThumb || ffmpegAvailable) && !imgFailed;
  const hero = getVideoHero(video);

  return (
    <div
      className="h-full w-full relative bg-zinc-950"
      onMouseEnter={() => {
        if (batchMode || !canShowImg) return;
        if (hoverTimerRef.current) window.clearTimeout(hoverTimerRef.current);
        hoverTimerRef.current = window.setTimeout(() => {
          setHoverPreview(true);
        }, 550);
      }}
      onMouseLeave={cleanupHover}
    >
      {canShowImg ? (
        <>
          <img
            src={mediaThumbUrl(video.id, video.mediaVersion)}
            alt={getVideoDisplayTitle(video)}
            loading="lazy"
            onError={() => setImgFailed(true)}
            className={cn(
              'h-full w-full object-cover transition-transform duration-300 group-hover:scale-[1.03]',
              hoverPreview && 'opacity-0',
            )}
          />
          {hoverPreview && (
            <video
              ref={previewVideoRef}
              src={mediaVideoUrl(video.id, video.mediaVersion)}
              muted
              playsInline
              autoPlay
              loop
              onLoadedMetadata={(e) => {
                const el = e.currentTarget;
                const d = el.duration || video.durationSec || 0;
                if (d > 1) {
                  el.currentTime = d > 16 ? 4 : Math.min(4, d * 0.25);
                }
              }}
              className="absolute inset-0 h-full w-full object-cover"
            />
          )}
        </>
      ) : !vidFailed ? (
        <video
          src={`${mediaVideoUrl(video.id, video.mediaVersion)}#t=3.8`}
          muted
          preload="metadata"
          playsInline
          onError={() => setVidFailed(true)}
          className="h-full w-full object-cover"
        />
      ) : (
        <div className="h-full w-full flex flex-col items-center justify-center bg-gradient-to-br from-zinc-900 via-zinc-900 to-zinc-800/90 text-zinc-500">
          <Film className="h-7 w-7 opacity-50" />
          <span className="mt-1.5 text-[11px] font-medium text-zinc-400">
            {hero || '守望先锋高光'}
          </span>
        </div>
      )}
    </div>
  );
}

export function PotgWorkspace({
  statusData,
  videos,
  loading,
  externalOpenVideoId,
  onClearExternalOpenVideo,
  onRefresh,
  onOpenMigrateModal,
  onOpenFfmpegDialog,
}: PotgWorkspaceProps) {
  const { toast } = useToast();
  const heroes = statusData?.heroes || [];
  const maps = statusData?.maps || [];
  const presetTags = statusData?.presetTags || [];
  const seasons = statusData?.seasons || [];
  const settings = statusData?.settings || null;
  const activeVideoPath = statusData?.status?.activeVideoPath || '';
  const filteredOutCount = statusData?.filteredOutCount || 0;
  const ffmpegAvailable = !!statusData?.status?.ffmpegAvailable;

  // Filters
  const [search, setSearch] = useState('');
  const [heroFilter, setHeroFilter] = useState('');
  const [mapFilter, setMapFilter] = useState('');
  const [seasonFilter, setSeasonFilter] = useState('');
  const [typeFilter, setTypeFilter] = useState('');
  const [timeRange, setTimeRange] = useState<TimeRangeKey>('all');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [sortBy, setSortBy] = useState<SortKey>('newest');
  const [onlyFav, setOnlyFav] = useState(false);
  const [tagFilter, setTagFilter] = useState('');

  // View density with legacy key migration
  const [density, setDensity] = useState<'standard' | 'compact'>(() => {
    try {
      const saved = localStorage.getItem('ow_potg_density') || localStorage.getItem('ow_grid_density');
      return saved === 'compact' ? 'compact' : 'standard';
    } catch {
      return 'standard';
    }
  });

  useEffect(() => {
    try {
      localStorage.setItem('ow_potg_density', density);
    } catch {
      // ignore storage errors
    }
  }, [density]);

  // Batch mode
  const [batchMode, setBatchMode] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [batchTag, setBatchTag] = useState('');
  const [batchHero, setBatchHero] = useState('');
  const [batchMap, setBatchMap] = useState('');

  // Clear selection when directory changes
  useEffect(() => {
    setSelectedIds(new Set());
  }, [activeVideoPath]);

  // Prune stale IDs on refresh
  useEffect(() => {
    setSelectedIds((prev) => {
      if (prev.size === 0) return prev;
      const valid = new Set(videos.map((v) => v.id));
      let changed = false;
      const next = new Set<string>();
      for (const id of prev) {
        if (valid.has(id)) next.add(id);
        else changed = true;
      }
      return changed ? next : prev;
    });
  }, [videos]);

  // Modals
  const [playerVideo, setPlayerVideo] = useState<VideoItem | null>(null);
  const [exportState, setExportState] = useState<{
    open: boolean;
    videos: VideoItem[];
    mode?: string;
    trimStart?: number | null;
    trimEnd?: number | null;
  }>({ open: false, videos: [] });
  const [concatOpen, setConcatOpen] = useState(false);
  const [statsOpen, setStatsOpen] = useState(false);
  const [organizeOpen, setOrganizeOpen] = useState(false);

  // Quick rename / tag dialogs
  const [renameTarget, setRenameTarget] = useState<VideoItem | null>(null);
  const [renameValue, setRenameValue] = useState('');
  const [tagTargetIds, setTagTargetIds] = useState<string[] | null>(null);
  const [tagInputValue, setTagInputValue] = useState('');

  // Context Menu
  const [ctxMenu, setCtxMenu] = useState<{ x: number; y: number; video: VideoItem } | null>(null);
  const ctxMenuRef = useRef<HTMLDivElement | null>(null);
  const [ctxPos, setCtxPos] = useState<{ left: number; top: number }>({ left: -9999, top: -9999 });

  useLayoutEffect(() => {
    if (!ctxMenu || !ctxMenuRef.current) return;
    const rect = ctxMenuRef.current.getBoundingClientRect();
    const pad = 8;
    const maxLeft = Math.max(pad, window.innerWidth - rect.width - pad);
    const maxTop = Math.max(pad, window.innerHeight - rect.height - pad);
    setCtxPos({
      left: Math.min(Math.max(pad, ctxMenu.x), maxLeft),
      top: Math.min(Math.max(pad, ctxMenu.y), maxTop),
    });
  }, [ctxMenu]);

  useEffect(() => {
    if (!ctxMenu) return;
    const close = () => setCtxMenu(null);
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setCtxMenu(null);
    };
    const onContextOutside = (e: MouseEvent) => {
      if (ctxMenuRef.current && !ctxMenuRef.current.contains(e.target as Node)) {
        setCtxMenu(null);
      }
    };
    window.addEventListener('click', close);
    window.addEventListener('mousedown', onContextOutside);
    window.addEventListener('resize', close);
    window.addEventListener('scroll', close, true);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('click', close);
      window.removeEventListener('mousedown', onContextOutside);
      window.removeEventListener('resize', close);
      window.removeEventListener('scroll', close, true);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [ctxMenu]);

  // Quick Export Toast state
  const [quickJob, setQuickJob] = useState<{
    label: string;
    job: ExportJobStatus;
    running: boolean;
  } | null>(null);
  const quickPollRef = useRef<number | null>(null);
  const quickHideRef = useRef<number | null>(null);
  const quickJobIdRef = useRef<string>('');

  useEffect(() => {
    return () => {
      if (quickPollRef.current) window.clearTimeout(quickPollRef.current);
      if (quickHideRef.current) window.clearTimeout(quickHideRef.current);
      quickJobIdRef.current = '';
    };
  }, []);

  // External open video jump (from Stats)
  useEffect(() => {
    if (!externalOpenVideoId) return;
    const target = videos.find((v) => v.id === externalOpenVideoId);
    if (target) {
      setPlayerVideo(target);
      onClearExternalOpenVideo?.();
    }
  }, [externalOpenVideoId, videos, onClearExternalOpenVideo]);

  const heroCounts = useMemo(() => {
    const map = new Map<string, number>();
    for (const v of videos) {
      const h = getVideoHero(v);
      if (h) map.set(h, (map.get(h) || 0) + 1);
    }
    return Array.from(map.entries())
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'zh-CN'))
      .slice(0, 12);
  }, [videos]);

  const seasonCounts = useMemo(() => {
    const map = new Map<string, number>();
    for (const v of videos) {
      if (v.seasonId) map.set(v.seasonId, (map.get(v.seasonId) || 0) + 1);
    }
    return map;
  }, [videos]);

  const allTags = useMemo(() => {
    const counts = new Map<string, number>();
    for (const t of presetTags) {
      if (t) counts.set(t, 0);
    }
    for (const v of videos) {
      for (const t of v.metadata?.tags || []) {
        if (t) counts.set(t, (counts.get(t) || 0) + 1);
      }
    }
    return Array.from(counts.entries()).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'zh-CN'));
  }, [videos, presetTags]);

  const hasActiveFilters =
    !!search.trim() ||
    !!heroFilter ||
    !!mapFilter ||
    !!seasonFilter ||
    !!typeFilter ||
    timeRange !== 'all' ||
    onlyFav ||
    !!tagFilter;

  const resetFilters = () => {
    setSearch('');
    setHeroFilter('');
    setMapFilter('');
    setSeasonFilter('');
    setTypeFilter('');
    setTimeRange('all');
    setDateFrom('');
    setDateTo('');
    setOnlyFav(false);
    setTagFilter('');
  };

  const filteredVideos = useMemo(() => {
    const q = search.trim().toLowerCase();
    const now = Date.now();
    const yearStart = new Date(new Date().getFullYear(), 0, 1, 0, 0, 0, 0).getTime();
    const todayStart = new Date();
    todayStart.setHours(0, 0, 0, 0);
    const fromTs = dateFrom ? Date.parse(`${dateFrom}T00:00:00`) : NaN;
    const toTs = dateTo ? Date.parse(`${dateTo}T23:59:59.999`) : NaN;

    const list = videos.filter((v) => {
      if (onlyFav && !v.metadata?.favorite) return false;
      const hero = getVideoHero(v);
      const map = getVideoMap(v);
      if (heroFilter && hero !== heroFilter) return false;
      if (mapFilter && map !== mapFilter) return false;
      if (seasonFilter && v.seasonId !== seasonFilter) return false;
      if (typeFilter === '__untagged__') {
        if ((v.metadata?.tags?.length || 0) > 0) return false;
      } else if (typeFilter && v.detectedHighlightType !== typeFilter) {
        return false;
      }
      if (tagFilter && !(v.metadata?.tags || []).includes(tagFilter)) return false;

      if (timeRange !== 'all') {
        const ts = getVideoTimestamp(v);
        if (!Number.isFinite(ts)) return false;
        if (timeRange === 'today' && ts < todayStart.getTime()) return false;
        else if (timeRange === '7d' && now - ts > 7 * 86400_000) return false;
        else if (timeRange === '30d' && now - ts > 30 * 86400_000) return false;
        else if (timeRange === '90d' && now - ts > 90 * 86400_000) return false;
        else if (timeRange === 'year' && ts < yearStart) return false;
        else if (timeRange === 'custom') {
          if (Number.isFinite(fromTs) && ts < fromTs) return false;
          if (Number.isFinite(toTs) && ts > toTs) return false;
        }
      }

      if (q) {
        const hay = [
          v.metadata?.alias,
          v.fileName,
          v.metadata?.notes,
          hero,
          map,
          v.seasonLabel,
          v.detectedHighlightType,
          ...(v.metadata?.tags || []),
        ]
          .filter(Boolean)
          .join(' ')
          .toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    return list.sort((a, b) => {
      const ta = getVideoTimestamp(a);
      const tb = getVideoTimestamp(b);
      const safeA = Number.isFinite(ta) ? ta : 0;
      const safeB = Number.isFinite(tb) ? tb : 0;
      if (sortBy === 'oldest') return safeA - safeB;
      if (sortBy === 'largest') return (b.sizeBytes || 0) - (a.sizeBytes || 0) || safeB - safeA;
      if (sortBy === 'longest') return (b.durationSec || 0) - (a.durationSec || 0) || safeB - safeA;
      if (sortBy === 'hero') return getVideoHero(a).localeCompare(getVideoHero(b), 'zh-CN') || safeB - safeA;
      return safeB - safeA;
    });
  }, [videos, search, heroFilter, mapFilter, seasonFilter, typeFilter, timeRange, dateFrom, dateTo, sortBy, onlyFav, tagFilter]);

  const summary = useMemo(() => {
    let bytes = 0;
    let dur = 0;
    for (const v of filteredVideos) {
      bytes += v.sizeBytes || 0;
      dur += v.durationSec || 0;
    }
    return { count: filteredVideos.length, bytes, dur };
  }, [filteredVideos]);

  // Operate strictly on visible selected items in current sorted gallery order
  const visibleSelectedVideos = useMemo(
    () => filteredVideos.filter((v) => selectedIds.has(v.id)),
    [filteredVideos, selectedIds],
  );
  const hiddenSelectedCount = Math.max(0, selectedIds.size - visibleSelectedVideos.length);

  const toggleSelect = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const handleRevealPath = async (targetPath: string) => {
    try {
      await apiPost('/api/files/reveal', { path: targetPath });
    } catch (err: any) {
      toast(err?.message || '打开文件夹失败', 'error');
    }
  };

  const handleSwitchVideoDir = async () => {
    if (!settings) return;
    try {
      const res = await apiPost<{ path: string }>('/api/dialog/pick-folder', {
        initialDir: activeVideoPath,
      });
      if (!res?.path) return;
      await apiPost('/api/settings', { ...settings, customVideoDir: res.path });
      toast('已切换录像目录', 'success');
      await onRefresh();
    } catch (err: any) {
      toast(err?.message || '切换目录失败', 'error');
    }
  };

  const handleRestoreGameDir = async () => {
    if (!settings) return;
    try {
      await apiPost('/api/settings', { ...settings, customVideoDir: '' });
      toast('已恢复跟随游戏默认录像目录', 'success');
      await onRefresh();
    } catch (err: any) {
      toast(err?.message || '恢复游戏目录失败', 'error');
    }
  };

  const toggleFavorite = async (v: VideoItem) => {
    try {
      await apiPost('/api/videos/batch-meta', {
        ids: [v.id],
        favorite: !v.metadata?.favorite,
      });
      await onRefresh();
    } catch (err: any) {
      toast(err?.message || '操作失败', 'error');
    }
  };

  const handleDeleteOne = async (v: VideoItem) => {
    if (!window.confirm(`确定将「${getVideoDisplayTitle(v)}」移入系统回收站？`)) return;
    try {
      await apiDelete(`/api/videos?name=${encodeURIComponent(v.id)}`);
      toast('已移入系统回收站', 'info');
      await onRefresh();
    } catch (err: any) {
      toast(err?.message || '删除失败', 'error');
    }
  };

  const handleCopyVideoFile = async (v: VideoItem) => {
    try {
      await apiPost('/api/files/copy-clipboard', { path: v.fullPath });
      toast('已复制原视频文件到剪贴板', 'success');
    } catch (err: any) {
      toast(err?.message || '复制文件失败', 'error');
    }
  };

  const handleCopyPath = async (v: VideoItem) => {
    const ok = await copyTextSafe(v.fullPath);
    toast(ok ? '已复制完整文件路径' : '复制失败', ok ? 'success' : 'error');
  };

  const handleQuickExport = async (
    v: VideoItem,
    label: string,
    overrides: Partial<ExportRequest>,
  ) => {
    if (quickJob?.running) {
      toast('已有快速导出任务进行中，请稍候或先取消', 'info');
      return;
    }
    if (!ffmpegAvailable) {
      onOpenFfmpegDialog();
      return;
    }
    if (quickHideRef.current) {
      window.clearTimeout(quickHideRef.current);
      quickHideRef.current = null;
    }
    const defaultOutroVal =
      settings?.defaultOutroMode === 'full'
        ? settings.defaultOutroFullSec
        : settings?.defaultOutroKeepLogoSec ?? 2.2;
    const vHero = (v.metadata?.hero || v.detectedHero || '').trim();
    const vMap = (v.metadata?.map || v.detectedMap || '').trim();
    const vAlias = (v.metadata?.alias || '').trim();
    const vDate = (v.detectedDate || (v.capturedAt || v.lastModified || '').slice(0, 10)).trim();
    const nameParts: string[] = [];
    if (vHero) nameParts.push(vHero);
    if (vMap) nameParts.push(vMap);
    if (vAlias) nameParts.push(vAlias);
    else if (vDate) nameParts.push(vDate);
    if (overrides.vertical9x16) nameParts.push('竖屏');
    else if (overrides.targetSizeMb && overrides.targetSizeMb <= 10) nameParts.push('10MB');
    const quickOutputName =
      nameParts.length > 0
        ? nameParts.join('_')
        : (v.fileName || '').replace(/\.[^.]+$/, '');
    const req: ExportRequest = {
      videoId: v.id,
      mode: 'target_size',
      outputToClipboard: true,
      outputDir: '',
      outputName: quickOutputName,
      overwrite: false,
      customResolution: '1080',
      customFps: '60',
      customCrf: 23,
      targetSizeMb: 24,
      vertical9x16: false,
      verticalStyle: 'blur_bg',
      blurTopAuthor: false,
      blurBottomBattleTag: false,
      gifQuality: 'balanced',
      trimStartSec: settings?.defaultTrimIntro ? settings.defaultIntroSec : null,
      trimEndSec: null,
      trimOutroSec: settings?.defaultTrimOutro ? defaultOutroVal : null,
      audioMode: 'keep',
      speed: 1,
      ...overrides,
    };
    try {
      const started = await apiPost<ExportJobStatus>('/api/export', req);
      quickJobIdRef.current = started.jobId;
      setQuickJob({ label, job: started, running: true });
      let retries = 0;
      const tick = async () => {
        if (quickJobIdRef.current !== started.jobId) return;
        try {
          const st = await apiGet<ExportJobStatus>(`/api/export/status?jobId=${encodeURIComponent(started.jobId)}`);
          if (quickJobIdRef.current !== started.jobId) return;
          retries = 0;
          const isRunning = st.state === 'running';
          setQuickJob({ label, job: st, running: isRunning });
          if (isRunning) {
            quickPollRef.current = window.setTimeout(tick, 350);
          } else if (st.state === 'completed') {
            toast(`${label} 完成，已复制到剪贴板`, 'success');
            quickHideRef.current = window.setTimeout(() => {
              if (quickJobIdRef.current === started.jobId) setQuickJob(null);
            }, 6000);
          } else if (st.state === 'failed') {
            toast(st.message || `${label} 失败`, 'error');
          }
        } catch {
          if (quickJobIdRef.current !== started.jobId) return;
          retries++;
          if (retries <= 3) {
            quickPollRef.current = window.setTimeout(tick, 700);
          } else {
            setQuickJob((prev) => (prev ? { ...prev, running: false } : null));
            toast('查询快速导出进度失败', 'error');
          }
        }
      };
      tick();
    } catch (err: any) {
      toast(err?.message || '启动快速导出失败', 'error');
    }
  };

  const handleCancelQuickExport = async () => {
    if (!quickJob) return;
    try {
      await apiPost(`/api/export/cancel?jobId=${encodeURIComponent(quickJob.job.jobId)}`, {});
      setQuickJob((prev) => (prev ? { ...prev, running: false } : null));
      toast('已取消快速导出', 'info');
    } catch (err: any) {
      toast(err?.message || '取消失败', 'error');
    }
  };

  const handleSaveQuickRename = async () => {
    if (!renameTarget) return;
    try {
      await apiPost('/api/videos/metadata', {
        id: renameTarget.id,
        metadata: {
          ...renameTarget.metadata,
          alias: renameValue.trim(),
        },
      });
      toast('已更新标题', 'success');
      setRenameTarget(null);
      await onRefresh();
    } catch (err: any) {
      toast(err?.message || '更新标题失败', 'error');
    }
  };

  const handleSaveQuickTag = async () => {
    const tag = tagInputValue.trim();
    if (!tagTargetIds || tagTargetIds.length === 0 || !tag) return;
    try {
      const res = await apiPost<{ updated: number }>('/api/videos/batch-tag', {
        ids: tagTargetIds,
        tag,
      });
      toast(`已为 ${res.updated} 个视频添加标签「${tag}」`, 'success');
      setTagTargetIds(null);
      setTagInputValue('');
      await onRefresh();
    } catch (err: any) {
      toast(err?.message || '添加标签失败', 'error');
    }
  };

  const handleBatchTag = async (add: boolean) => {
    const tag = batchTag.trim();
    const ids = visibleSelectedVideos.map((v) => v.id);
    if (!tag || ids.length === 0) return;
    try {
      const res = await apiPost<{ updated: number }>(
        add ? '/api/videos/batch-tag' : '/api/videos/batch-untag',
        { ids, tag },
      );
      toast(add ? `已为 ${res.updated} 个视频添加标签` : `已从 ${res.updated} 个视频移除标签`, 'success');
      setBatchTag('');
      await onRefresh();
    } catch (err: any) {
      toast(err?.message || '批量标签操作失败', 'error');
    }
  };

  const handleBatchMeta = async () => {
    const ids = visibleSelectedVideos.map((v) => v.id);
    if (ids.length === 0 || (!batchHero && !batchMap)) return;
    try {
      const payload: Record<string, any> = { ids };
      if (batchHero) payload.hero = batchHero;
      if (batchMap) payload.map = batchMap;
      const res = await apiPost<{ updated: number }>('/api/videos/batch-meta', payload);
      toast(`已更新 ${res.updated} 个视频的英雄/地图`, 'success');
      setBatchHero('');
      setBatchMap('');
      await onRefresh();
    } catch (err: any) {
      toast(err?.message || '批量更新失败', 'error');
    }
  };

  const handleBatchFavorite = async (fav: boolean) => {
    const ids = visibleSelectedVideos.map((v) => v.id);
    if (ids.length === 0) return;
    try {
      await apiPost('/api/videos/batch-meta', { ids, favorite: fav });
      toast(fav ? '已批量设为收藏' : '已批量取消收藏', 'success');
      await onRefresh();
    } catch (err: any) {
      toast(err?.message || '操作失败', 'error');
    }
  };

  const handleBatchDelete = async (targetVideos: VideoItem[] = visibleSelectedVideos) => {
    const ids = targetVideos.map((v) => v.id);
    if (ids.length === 0) return;
    if (!window.confirm(`确定将选中的 ${ids.length} 个视频移入系统回收站？`)) return;
    try {
      const res = await apiPost<{ deleted: number; failed: number }>('/api/videos/batch-delete', {
        ids,
      });
      if (res.failed > 0) {
        toast(`已移入回收站 ${res.deleted} 个，失败 ${res.failed} 个（已保留选择以便重试）`, 'info');
      } else {
        toast(`已将 ${res.deleted} 个视频移入回收站`, 'success');
        setSelectedIds((prev) => {
          const next = new Set(prev);
          for (const id of ids) next.delete(id);
          return next;
        });
      }
      await onRefresh();
    } catch (err: any) {
      toast(err?.message || '批量删除失败', 'error');
    }
  };

  return (
    <div className="space-y-3">
      {/* Compact Directory & Status Strip */}
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-zinc-800/80 bg-zinc-900/50 px-3 py-2 text-[11px]">
        <div className="flex items-center gap-2 min-w-0">
          <FolderOpen className="h-3.5 w-3.5 text-amber-400 shrink-0" />
          <button
            type="button"
            onClick={() => activeVideoPath && handleRevealPath(activeVideoPath)}
            title="点击在资源管理器中打开"
            className="font-mono text-zinc-200 hover:text-amber-300 truncate max-w-[380px] sm:max-w-[500px] text-left cursor-pointer"
          >
            {activeVideoPath || '未检测到录像目录'}
          </button>
          <Button size="xs" variant="outline" onClick={handleSwitchVideoDir}>
            切换目录
          </Button>
          {settings?.customVideoDir && (
            <Button size="xs" variant="ghost" onClick={handleRestoreGameDir}>
              <RotateCcw className="h-3 w-3" />
              恢复游戏目录
            </Button>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-2 text-zinc-400 tabular-nums shrink-0">
          <span>
            显示 <strong className="text-zinc-100">{summary.count}</strong> / {videos.length} 条
          </span>
          <span>·</span>
          <span>{formatBytes(summary.bytes)}</span>
          <span>·</span>
          <span>{formatDuration(summary.dur)}</span>
          {filteredOutCount > 0 && (
            <Badge variant="outline" className="text-[10px] py-0 text-zinc-400">
              已忽略 {filteredOutCount} 个非守望视频
            </Badge>
          )}
        </div>
      </div>

      {/* Compact Toolbar */}
      <Card className="p-2.5 space-y-2.5">
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative flex-1 min-w-[180px] max-w-xs">
            <Search className="h-3.5 w-3.5 text-zinc-500 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            <Input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="搜索标题、文件名、英雄、地图、赛季、备注、标签..."
              className="pl-8"
            />
          </div>

          <Select value={heroFilter} onChange={(e) => setHeroFilter(e.target.value)}>
            <option value="">全部英雄</option>
            {heroes.map((h) => (
              <option key={h} value={h}>{h}</option>
            ))}
          </Select>

          <Select value={mapFilter} onChange={(e) => setMapFilter(e.target.value)}>
            <option value="">全部地图</option>
            {maps.map((m) => (
              <option key={m} value={m}>{m}</option>
            ))}
          </Select>

          <Select value={seasonFilter} onChange={(e) => setSeasonFilter(e.target.value)}>
            <option value="">全部赛季</option>
            {seasons.map((s) => (
              <option key={s.id} value={s.id}>
                {s.label} ({seasonCounts.get(s.id) || 0})
              </option>
            ))}
          </Select>

          <Select value={typeFilter} onChange={(e) => setTypeFilter(e.target.value)}>
            <option value="">全部类型</option>
            <option value="全场最佳">全场最佳</option>
            <option value="亮眼表现">亮眼表现</option>
            <option value="手动录制">手动录制</option>
            <option value="__untagged__">未打标签</option>
          </Select>

          <Select value={timeRange} onChange={(e) => setTimeRange(e.target.value as TimeRangeKey)}>
            <option value="all">全部时间</option>
            <option value="today">今天</option>
            <option value="7d">近 7 天</option>
            <option value="30d">近 30 天</option>
            <option value="90d">近 90 天</option>
            <option value="year">今年</option>
            <option value="custom">自定义日期</option>
          </Select>

          {timeRange === 'custom' && (
            <div className="flex items-center gap-1">
              <Input type="date" className="w-32" value={dateFrom} onChange={(e) => setDateFrom(e.target.value)} />
              <span className="text-zinc-500 text-xs">至</span>
              <Input type="date" className="w-32" value={dateTo} onChange={(e) => setDateTo(e.target.value)} />
            </div>
          )}

          <Select value={sortBy} onChange={(e) => setSortBy(e.target.value as SortKey)}>
            <option value="newest">最新优先</option>
            <option value="oldest">最早优先</option>
            <option value="largest">体积最大</option>
            <option value="longest">时长最长</option>
            <option value="hero">按英雄排序</option>
          </Select>

          <Button size="sm" variant={onlyFav ? 'amber' : 'outline'} onClick={() => setOnlyFav((v) => !v)}>
            <Star className={cn('h-3.5 w-3.5', onlyFav && 'fill-zinc-950')} />
            仅看收藏
          </Button>

          {hasActiveFilters && (
            <Button size="sm" variant="ghost" onClick={resetFilters}>
              <RotateCcw className="h-3.5 w-3.5" />
              重置筛选
            </Button>
          )}
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-zinc-800/80 text-[11px] text-zinc-400">
          <div className="flex flex-wrap items-center gap-1.5">
            {heroCounts.map(([h, cnt]) => (
              <button
                key={h}
                type="button"
                onClick={() => setHeroFilter((cur) => (cur === h ? '' : h))}
                className={cn(
                  'rounded border px-1.5 py-0.5 text-[11px] transition-colors cursor-pointer tabular-nums',
                  heroFilter === h
                    ? 'border-amber-500/50 bg-amber-500/15 text-amber-300'
                    : 'border-zinc-800 bg-zinc-950/60 text-zinc-400 hover:text-zinc-200',
                )}
              >
                {h} <span className="opacity-60">{cnt}</span>
              </button>
            ))}
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            <Button
              size="xs"
              variant="outline"
              onClick={() => setDensity((d) => (d === 'standard' ? 'compact' : 'standard'))}
              title="切换网格密度"
            >
              {density === 'compact' ? <LayoutGrid className="h-3 w-3" /> : <Grid3x3 className="h-3 w-3" />}
              {density === 'compact' ? '标准视图' : '紧凑视图'}
            </Button>
            <Button size="xs" variant="outline" onClick={() => setOrganizeOpen(true)}>
              <Wand2 className="h-3 w-3 text-amber-400" />
              文件整理
            </Button>
            <Button size="xs" variant="outline" onClick={() => setStatsOpen(true)}>
              <BarChart3 className="h-3 w-3" />
              库统计 & 去重
            </Button>
            <Button
              size="xs"
              variant={batchMode ? 'amber' : 'outline'}
              onClick={() => {
                setBatchMode((m) => !m);
                setSelectedIds(new Set());
              }}
            >
              <CheckSquare className="h-3 w-3" />
              批量管理
            </Button>
          </div>
        </div>
      </Card>

      {/* Complete Clickable Tag Filter Bar */}
      {allTags.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5">
          <Tag className="h-3.5 w-3.5 text-zinc-500 mr-0.5" />
          <button
            type="button"
            onClick={() => setTagFilter('')}
            className={cn(
              'rounded-md border px-2 py-0.5 text-[11px] transition-colors cursor-pointer',
              !tagFilter
                ? 'border-amber-500/40 bg-amber-500/15 text-amber-300'
                : 'border-zinc-800 bg-zinc-900/60 text-zinc-400 hover:text-zinc-200',
            )}
          >
            全部
          </button>
          {allTags.map(([t, count]) => (
            <button
              key={t}
              type="button"
              onClick={() => setTagFilter((cur) => (cur === t ? '' : t))}
              className={cn(
                'rounded-md border px-2 py-0.5 text-[11px] transition-colors cursor-pointer',
                tagFilter === t
                  ? 'border-amber-500/40 bg-amber-500/15 text-amber-300'
                  : 'border-zinc-800 bg-zinc-900/60 text-zinc-400 hover:text-zinc-200',
              )}
            >
              {t} <span className="opacity-60 tabular-nums">{count}</span>
            </button>
          ))}
        </div>
      )}

      {/* Batch Management Bar */}
      {batchMode && (
        <Card className="p-2.5 border-amber-500/35 bg-amber-500/5 space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <div className="flex flex-wrap items-center gap-2">
              <Badge variant="amber">已选 {visibleSelectedVideos.length} 条</Badge>
              {hiddenSelectedCount > 0 && (
                <span className="text-[11px] text-amber-300/90">
                  (另有 {hiddenSelectedCount} 项被当前筛选隐藏)
                </span>
              )}
              <Button size="xs" variant="outline" onClick={() => setSelectedIds(new Set(filteredVideos.map((v) => v.id)))}>
                全选当前
              </Button>
              <Button size="xs" variant="ghost" onClick={() => setSelectedIds(new Set())}>
                取消选择
              </Button>
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              <Button size="xs" variant="outline" disabled={visibleSelectedVideos.length === 0} onClick={() => handleBatchFavorite(true)}>
                ★ 批量收藏
              </Button>
              <Button size="xs" variant="outline" disabled={visibleSelectedVideos.length === 0} onClick={() => handleBatchFavorite(false)}>
                ☆ 取消收藏
              </Button>
              <Button
                size="xs"
                variant="outline"
                disabled={visibleSelectedVideos.length === 0}
                onClick={() => setOrganizeOpen(true)}
              >
                <Wand2 className="h-3 w-3 text-amber-400" />
                批量重命名
              </Button>
              <Button
                size="xs"
                variant="outline"
                disabled={visibleSelectedVideos.length === 0}
                onClick={() => setExportState({ open: true, videos: visibleSelectedVideos })}
              >
                <Sparkles className="h-3 w-3 text-amber-400" />
                批量压制
              </Button>
              <Button
                size="xs"
                variant="amber"
                disabled={visibleSelectedVideos.length < 2 || visibleSelectedVideos.length > 15}
                onClick={() => setConcatOpen(true)}
              >
                <Film className="h-3 w-3" />
                合并集锦
              </Button>
              <Button size="xs" variant="danger" disabled={visibleSelectedVideos.length === 0} onClick={() => handleBatchDelete()}>
                <Trash2 className="h-3 w-3" />
                移入回收站
              </Button>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-amber-500/20">
            <Input
              value={batchTag}
              onChange={(e) => setBatchTag(e.target.value)}
              placeholder="输入标签..."
              className="h-7 w-32 text-[11px]"
            />
            <Button size="xs" variant="outline" disabled={visibleSelectedVideos.length === 0 || !batchTag.trim()} onClick={() => handleBatchTag(true)}>
              打标签
            </Button>
            <Button size="xs" variant="ghost" disabled={visibleSelectedVideos.length === 0 || !batchTag.trim()} onClick={() => handleBatchTag(false)}>
              移标签
            </Button>
            <span className="text-zinc-700">|</span>
            <Select className="h-7 text-[11px]" value={batchHero} onChange={(e) => setBatchHero(e.target.value)}>
              <option value="">指定英雄...</option>
              {heroes.map((h) => (
                <option key={h} value={h}>{h}</option>
              ))}
            </Select>
            <Select className="h-7 text-[11px]" value={batchMap} onChange={(e) => setBatchMap(e.target.value)}>
              <option value="">指定地图...</option>
              {maps.map((m) => (
                <option key={m} value={m}>{m}</option>
              ))}
            </Select>
            <Button
              size="xs"
              variant="outline"
              disabled={visibleSelectedVideos.length === 0 || (!batchHero && !batchMap)}
              onClick={handleBatchMeta}
            >
              应用
            </Button>
          </div>
        </Card>
      )}

      {/* Video Grid or Empty State */}
      {!loading && filteredVideos.length === 0 ? (
        <Card className="py-16 flex flex-col items-center justify-center gap-3 text-center px-4">
          <Film className="h-10 w-10 text-zinc-600" />
          <div className="space-y-1 max-w-lg">
            <div className="text-sm font-medium text-zinc-200">
              {videos.length === 0 ? '未在当前录像目录中找到视频' : '没有符合筛选条件的高光视频'}
            </div>
            <div className="text-xs text-zinc-500">
              {videos.length === 0
                ? '你可以打开目录迁移设置切换到其他盘符，或在游戏内保存全场最佳。'
                : '尝试清空搜索关键词或放宽筛选条件。'}
            </div>
            {videos.length === 0 && activeVideoPath && (
              <div className="text-[11px] font-mono text-zinc-400 break-all pt-1">
                当前目录：{activeVideoPath}
              </div>
            )}
          </div>
          <div className="flex flex-wrap justify-center gap-2">
            {videos.length === 0 ? (
              <>
                <Button variant="amber" onClick={onOpenMigrateModal}>
                  <FolderSync className="h-3.5 w-3.5" />
                  目录迁移与切换
                </Button>
                {activeVideoPath && (
                  <Button variant="outline" onClick={() => handleRevealPath(activeVideoPath)}>
                    <FolderOpen className="h-3.5 w-3.5" />
                    打开当前目录
                  </Button>
                )}
              </>
            ) : (
              <Button variant="outline" onClick={resetFilters}>
                <RotateCcw className="h-3.5 w-3.5" />
                重置筛选
              </Button>
            )}
          </div>
        </Card>
      ) : (
        <div
          className={cn(
            'grid gap-3',
            density === 'compact'
              ? 'grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5'
              : 'grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4',
          )}
        >
          {filteredVideos.map((v) => {
            const hero = getVideoHero(v);
            const map = getVideoMap(v);
            const isSelected = selectedIds.has(v.id);
            const isFav = !!v.metadata?.favorite;
            const hasAlias = !!v.metadata?.alias?.trim();
            const cardTags = v.metadata?.tags || [];
            const shownTags = density === 'compact' ? cardTags.slice(0, 2) : cardTags;
            const hiddenTagCount = density === 'compact' ? Math.max(0, cardTags.length - 2) : 0;

            return (
              <Card
                key={v.id}
                onContextMenu={(e) => {
                  e.preventDefault();
                  setCtxMenu({ x: e.clientX, y: e.clientY, video: v });
                }}
                onClick={() => {
                  if (batchMode) toggleSelect(v.id);
                  else setPlayerVideo(v);
                }}
                className={cn(
                  'group overflow-hidden cursor-pointer transition-all hover:border-zinc-700',
                  isSelected && 'border-amber-500/70 ring-1 ring-amber-500/40',
                )}
              >
                <div className="relative aspect-video bg-zinc-950 overflow-hidden">
                  <VideoCardThumb
                    video={v}
                    ffmpegAvailable={ffmpegAvailable}
                    batchMode={batchMode}
                    activeVideoPath={activeVideoPath}
                  />

                  <div className="absolute top-2 left-2 flex items-center gap-1.5 max-w-[80%]">
                    {batchMode && (
                      <div
                        className={cn(
                          'h-5 w-5 rounded border flex items-center justify-center transition-colors shrink-0',
                          isSelected
                            ? 'border-amber-400 bg-amber-500 text-zinc-950'
                            : 'border-zinc-500/80 bg-black/55 text-transparent',
                        )}
                      >
                        <Check className="h-3 w-3 stroke-[3]" />
                      </div>
                    )}
                    {v.detectedHighlightType && (
                      <Badge
                        variant={v.detectedHighlightType === '全场最佳' ? 'amber' : 'default'}
                        className="bg-black/70 backdrop-blur-sm border-white/10 shrink-0"
                      >
                        {v.detectedHighlightType}
                      </Badge>
                    )}
                    {v.seasonLabel && (
                      <span
                        title={v.seasonLabel}
                        className="rounded bg-black/70 backdrop-blur-sm border border-white/10 px-1.5 py-0.5 text-[10px] font-medium text-zinc-200 truncate"
                      >
                        {shortenSeasonLabel(v.seasonLabel)}
                      </span>
                    )}
                  </div>

                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      toggleFavorite(v);
                    }}
                    title={isFav ? '取消收藏' : '收藏'}
                    className="absolute top-2 right-2 h-6 w-6 rounded-md bg-black/60 backdrop-blur-sm flex items-center justify-center text-zinc-300 hover:text-amber-300 transition-colors cursor-pointer"
                  >
                    <Star className={cn('h-3.5 w-3.5', isFav && 'text-amber-400 fill-amber-400')} />
                  </button>

                  {v.durationSec > 0 && (
                    <span className="absolute bottom-1.5 right-1.5 rounded bg-black/75 px-1.5 py-0.5 text-[10px] font-mono text-zinc-100 tabular-nums">
                      {formatDuration(v.durationSec)}
                    </span>
                  )}
                </div>

                <div className={cn('p-2.5 space-y-1.5', density === 'compact' && 'p-2 space-y-1')}>
                  <div className="text-xs font-medium text-zinc-100 truncate" title={getVideoDisplayTitle(v)}>
                    {getVideoDisplayTitle(v)}
                  </div>
                  {hasAlias && (
                    <div className="text-[10px] font-mono text-zinc-500 truncate" title={v.fileName}>
                      {v.fileName}
                    </div>
                  )}
                  <div className="text-[11px] text-zinc-400 truncate tabular-nums">
                    {[hero, map, formatBytes(v.sizeBytes), v.detectedDate || (v.capturedAt || v.lastModified || '').slice(0, 10)]
                      .filter(Boolean)
                      .join(' · ')}
                  </div>
                  {cardTags.length > 0 && (
                    <div className="flex flex-wrap gap-1">
                      {shownTags.map((t) => (
                        <Badge key={t} variant="outline" className="text-[10px] py-0 px-1">
                          {t}
                        </Badge>
                      ))}
                      {hiddenTagCount > 0 && (
                        <Badge variant="outline" className="text-[10px] py-0 px-1 text-zinc-500">
                          +{hiddenTagCount}
                        </Badge>
                      )}
                    </div>
                  )}
                  <div className="flex items-center gap-1 pt-1 border-t border-zinc-800/70">
                    <Button
                      size="xs"
                      variant="ghost"
                      className="flex-1"
                      onClick={(e) => {
                        e.stopPropagation();
                        setPlayerVideo(v);
                      }}
                    >
                      <Play className="h-3 w-3" />
                      播放
                    </Button>
                    <Button
                      size="xs"
                      variant="ghost"
                      className="flex-1"
                      onClick={(e) => {
                        e.stopPropagation();
                        setExportState({ open: true, videos: [v] });
                      }}
                    >
                      <Download className="h-3 w-3" />
                      压制
                    </Button>
                    <Button
                      size="xs"
                      variant="ghost"
                      onClick={(e) => {
                        e.stopPropagation();
                        handleRevealPath(v.fullPath);
                      }}
                      title="在资源管理器中显示"
                    >
                      <FolderOpen className="h-3 w-3" />
                    </Button>
                  </div>
                </div>
              </Card>
            );
          })}
        </div>
      )}

      {/* Full Right-Click Context Menu */}
      {ctxMenu && (
        <div
          ref={ctxMenuRef}
          className="fixed z-50 min-w-52 rounded-lg border border-zinc-800 bg-zinc-950/98 p-1 shadow-2xl text-xs"
          style={{ left: ctxPos.left, top: ctxPos.top }}
          onClick={(e) => e.stopPropagation()}
        >
          {batchMode && visibleSelectedVideos.length > 0 && (
            <>
              <div className="px-2.5 py-1 text-[10px] font-medium text-amber-300">
                已选 {visibleSelectedVideos.length} 项
              </div>
              <button
                type="button"
                className="w-full flex items-center gap-2 rounded-md px-2.5 py-1.5 text-zinc-200 hover:bg-zinc-800 cursor-pointer"
                onClick={() => {
                  setTagTargetIds(visibleSelectedVideos.map((v) => v.id));
                  setTagInputValue('');
                  setCtxMenu(null);
                }}
              >
                <Tag className="h-3.5 w-3.5 text-amber-400" /> 批量打标签
              </button>
              <button
                type="button"
                className="w-full flex items-center gap-2 rounded-md px-2.5 py-1.5 text-rose-300 hover:bg-rose-500/15 cursor-pointer"
                onClick={() => {
                  handleBatchDelete(visibleSelectedVideos);
                  setCtxMenu(null);
                }}
              >
                <Trash2 className="h-3.5 w-3.5" /> 批量移入回收站
              </button>
              <div className="my-1 border-t border-zinc-800" />
            </>
          )}

          <button
            type="button"
            className="w-full flex items-center gap-2 rounded-md px-2.5 py-1.5 text-zinc-200 hover:bg-zinc-800 cursor-pointer"
            onClick={() => {
              handleQuickExport(ctxMenu.video, '快速压缩 (24MB)', { mode: 'target_size', targetSizeMb: 24, customResolution: '1080', customFps: '60' });
              setCtxMenu(null);
            }}
          >
            <Zap className="h-3.5 w-3.5 text-amber-400" /> 快速压缩并复制 (24MB)
          </button>
          <button
            type="button"
            className="w-full flex items-center gap-2 rounded-md px-2.5 py-1.5 text-zinc-200 hover:bg-zinc-800 cursor-pointer"
            onClick={() => {
              handleQuickExport(ctxMenu.video, '10MB 内压制 (9.5MB)', { mode: 'target_size', targetSizeMb: 9.5, customResolution: '720', customFps: '30' });
              setCtxMenu(null);
            }}
          >
            <MessageSquare className="h-3.5 w-3.5 text-emerald-400" /> 10MB 内并复制 (9.5MB)
          </button>
          <button
            type="button"
            className="w-full flex items-center gap-2 rounded-md px-2.5 py-1.5 text-zinc-200 hover:bg-zinc-800 cursor-pointer"
            onClick={() => {
              handleQuickExport(ctxMenu.video, '轻量 GIF', { mode: 'gif', gifQuality: 'balanced' });
              setCtxMenu(null);
            }}
          >
            <Film className="h-3.5 w-3.5 text-sky-400" /> 轻量 GIF 并复制
          </button>
          <button
            type="button"
            className="w-full flex items-center gap-2 rounded-md px-2.5 py-1.5 text-zinc-200 hover:bg-zinc-800 cursor-pointer"
            onClick={() => {
              handleQuickExport(ctxMenu.video, '9:16 竖屏', { mode: 'target_size', targetSizeMb: 24, vertical9x16: true, verticalStyle: 'blur_bg' });
              setCtxMenu(null);
            }}
          >
            <Smartphone className="h-3.5 w-3.5 text-violet-400" /> 9:16 竖屏并复制
          </button>
          <div className="my-1 border-t border-zinc-800" />
          <button
            type="button"
            className="w-full flex items-center gap-2 rounded-md px-2.5 py-1.5 text-zinc-200 hover:bg-zinc-800 cursor-pointer"
            onClick={() => {
              handleCopyVideoFile(ctxMenu.video);
              setCtxMenu(null);
            }}
          >
            <ClipboardCopy className="h-3.5 w-3.5 text-zinc-400" /> 复制原视频文件
          </button>
          <button
            type="button"
            className="w-full flex items-center gap-2 rounded-md px-2.5 py-1.5 text-zinc-200 hover:bg-zinc-800 cursor-pointer"
            onClick={() => {
              handleCopyPath(ctxMenu.video);
              setCtxMenu(null);
            }}
          >
            <Link2 className="h-3.5 w-3.5 text-zinc-400" /> 复制完整文件路径
          </button>
          <button
            type="button"
            className="w-full flex items-center gap-2 rounded-md px-2.5 py-1.5 text-zinc-200 hover:bg-zinc-800 cursor-pointer"
            onClick={() => {
              setRenameTarget(ctxMenu.video);
              setRenameValue(ctxMenu.video.metadata?.alias || '');
              setCtxMenu(null);
            }}
          >
            <Pencil className="h-3.5 w-3.5 text-zinc-400" /> 快速改标题
          </button>
          <button
            type="button"
            className="w-full flex items-center gap-2 rounded-md px-2.5 py-1.5 text-zinc-200 hover:bg-zinc-800 cursor-pointer"
            onClick={() => {
              setTagTargetIds([ctxMenu.video.id]);
              setTagInputValue('');
              setCtxMenu(null);
            }}
          >
            <Tag className="h-3.5 w-3.5 text-zinc-400" /> 快速打标签
          </button>
          <button
            type="button"
            className="w-full flex items-center gap-2 rounded-md px-2.5 py-1.5 text-zinc-200 hover:bg-zinc-800 cursor-pointer"
            onClick={() => {
              toggleFavorite(ctxMenu.video);
              setCtxMenu(null);
            }}
          >
            <Star className="h-3.5 w-3.5 text-amber-400" />
            {ctxMenu.video.metadata?.favorite ? '取消收藏' : '收藏'}
          </button>
          <button
            type="button"
            className="w-full flex items-center gap-2 rounded-md px-2.5 py-1.5 text-zinc-200 hover:bg-zinc-800 cursor-pointer"
            onClick={() => {
              handleRevealPath(ctxMenu.video.fullPath);
              setCtxMenu(null);
            }}
          >
            <FolderOpen className="h-3.5 w-3.5 text-zinc-400" /> 在资源管理器中显示
          </button>
          <button
            type="button"
            className="w-full flex items-center gap-2 rounded-md px-2.5 py-1.5 text-rose-300 hover:bg-rose-500/15 cursor-pointer"
            onClick={() => {
              handleDeleteOne(ctxMenu.video);
              setCtxMenu(null);
            }}
          >
            <Trash2 className="h-3.5 w-3.5" /> 移入回收站
          </button>
        </div>
      )}

      {/* Quick Rename Dialog */}
      <Dialog
        open={!!renameTarget}
        onClose={() => setRenameTarget(null)}
        maxWidth="max-w-sm"
        title="快速修改标题"
        footer={
          <>
            <Button variant="outline" onClick={() => setRenameTarget(null)}>取消</Button>
            <Button variant="amber" onClick={handleSaveQuickRename}>保存</Button>
          </>
        }
      >
        <div className="space-y-2 text-xs">
          <div className="text-zinc-400 font-mono truncate" title={renameTarget?.fileName}>
            {renameTarget?.fileName}
          </div>
          <Input
            autoFocus
            value={renameValue}
            onChange={(e) => setRenameValue(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') handleSaveQuickRename();
            }}
            placeholder="留空则恢复显示原文件名"
          />
        </div>
      </Dialog>

      {/* Quick Tag Dialog */}
      <Dialog
        open={!!tagTargetIds}
        onClose={() => setTagTargetIds(null)}
        maxWidth="max-w-sm"
        title={tagTargetIds && tagTargetIds.length > 1 ? `批量添加标签 (${tagTargetIds.length} 项)` : '快速添加标签'}
        footer={
          <>
            <Button variant="outline" onClick={() => setTagTargetIds(null)}>取消</Button>
            <Button variant="amber" disabled={!tagInputValue.trim()} onClick={handleSaveQuickTag}>添加</Button>
          </>
        }
      >
        <div className="space-y-2.5 text-xs">
          <Input
            autoFocus
            value={tagInputValue}
            onChange={(e) => setTagInputValue(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') handleSaveQuickTag();
            }}
            placeholder="输入标签名..."
          />
          {presetTags.length > 0 && (
            <div className="flex flex-wrap gap-1">
              {presetTags.map((t) => (
                <button
                  key={t}
                  type="button"
                  onClick={() => setTagInputValue(t)}
                  className="rounded border border-zinc-800 bg-zinc-900 px-1.5 py-0.5 text-[11px] text-zinc-300 hover:border-amber-500/50 hover:text-amber-300 cursor-pointer"
                >
                  {t}
                </button>
              ))}
            </div>
          )}
        </div>
      </Dialog>

      {/* Bottom-Right QuickExportToast */}
      {quickJob && (
        <div className="fixed bottom-4 right-4 z-50 w-80 rounded-lg border border-zinc-800 bg-zinc-950/95 p-3 shadow-2xl space-y-2 text-xs backdrop-blur-sm">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 min-w-0 font-medium text-zinc-100">
              {quickJob.running && <Loader2 className="h-3.5 w-3.5 animate-spin text-amber-400 shrink-0" />}
              {quickJob.job.state === 'completed' && <CheckCircle2 className="h-3.5 w-3.5 text-emerald-400 shrink-0" />}
              {quickJob.job.state === 'failed' && <AlertTriangle className="h-3.5 w-3.5 text-rose-400 shrink-0" />}
              <span className="truncate">{quickJob.label}</span>
            </div>
            <button
              type="button"
              onClick={() => setQuickJob(null)}
              className="text-zinc-500 hover:text-zinc-200 cursor-pointer"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
          <Progress value={quickJob.job.progressPercent} />
          <div className="flex items-center justify-between gap-2 text-[11px] text-zinc-400">
            <span className="truncate">{quickJob.job.message || '处理中...'}</span>
            <span className="tabular-nums text-amber-300 shrink-0">
              {Math.round(quickJob.job.progressPercent)}%
            </span>
          </div>
          <div className="flex justify-end gap-1.5">
            {quickJob.running ? (
              <Button size="xs" variant="danger" onClick={handleCancelQuickExport}>
                取消
              </Button>
            ) : (
              <>
                {quickJob.job.state === 'completed' && (
                  <Button
                    size="xs"
                    variant="outline"
                    onClick={() =>
                      apiPost('/api/export/copy-clipboard', { jobIds: [quickJob.job.jobId] })
                        .then(() => toast('已重新复制到剪贴板', 'success'))
                        .catch((e: any) => toast(e?.message || '复制失败', 'error'))
                    }
                  >
                    <ClipboardCopy className="h-3 w-3" />
                    重新复制
                  </Button>
                )}
                <Button size="xs" variant="ghost" onClick={() => setQuickJob(null)}>
                  关闭
                </Button>
              </>
            )}
          </div>
        </div>
      )}

      {/* Modals */}
      <VideoPlayerModal
        open={!!playerVideo}
        onClose={() => setPlayerVideo(null)}
        video={playerVideo}
        allVideos={filteredVideos}
        heroes={heroes}
        maps={maps}
        presetTags={presetTags}
        settings={settings}
        ffmpegAvailable={ffmpegAvailable}
        onSelectVideo={setPlayerVideo}
        onOpenExport={(v, mode, trimStart, trimEnd) => {
          setExportState({ open: true, videos: [v], mode, trimStart, trimEnd });
        }}
        onRefresh={onRefresh}
      />

      <ExportModal
        open={exportState.open}
        onClose={() => setExportState((prev) => ({ ...prev, open: false }))}
        videos={exportState.videos}
        settings={settings}
        ffmpegAvailable={ffmpegAvailable}
        initialMode={exportState.mode}
        initialTrimStart={exportState.trimStart}
        initialTrimEnd={exportState.trimEnd}
        onOpenFfmpegDialog={onOpenFfmpegDialog}
        onSettingsSaved={onRefresh}
      />

      <ConcatModal
        open={concatOpen}
        onClose={() => setConcatOpen(false)}
        videos={visibleSelectedVideos}
        settings={settings}
        ffmpegAvailable={ffmpegAvailable}
        onOpenFfmpegDialog={onOpenFfmpegDialog}
      />

      <LibraryStatsModal
        open={statsOpen}
        onClose={() => setStatsOpen(false)}
        videos={videos}
        activeVideoPath={activeVideoPath}
        onRefresh={onRefresh}
        onFilterByHero={(h) => setHeroFilter(h)}
        onFilterByMap={(m) => setMapFilter(m)}
        onQuickExportVideo={(v) => setExportState({ open: true, videos: [v] })}
      />

      <LibraryOrganizeModal
        open={organizeOpen}
        onClose={() => setOrganizeOpen(false)}
        videos={videos}
        selectedIds={visibleSelectedVideos.map((v) => v.id)}
        onCompleted={onRefresh}
        onOpenDuplicates={() => {
          setOrganizeOpen(false);
          setStatsOpen(true);
        }}
      />
    </div>
  );
}
