import React, { useEffect, useMemo, useState } from 'react';
import { BarChart3, Copy, Trash2, Loader2, CheckCircle2, Star, Download } from 'lucide-react';
import { Dialog } from '@/components/ui/dialog';
import { Button, Badge } from '@/components/ui/primitives';
import { useToast } from '@/components/ui/toast';
import { apiGet, apiPost } from '@/lib/api';
import { cn, formatBytes, formatDuration, getVideoDisplayTitle, getVideoHero, getVideoMap } from '@/lib/utils';
import type { DuplicateScanResponse, VideoItem } from '@/types/api';

export interface LibraryStatsModalProps {
  open: boolean;
  onClose: () => void;
  videos: VideoItem[];
  activeVideoPath?: string;
  onRefresh: () => Promise<void>;
  onFilterByHero?: (hero: string) => void;
  onFilterByMap?: (map: string) => void;
  onQuickExportVideo?: (video: VideoItem) => void;
}

function BreakdownBars({
  title,
  entries,
  onSelect,
}: {
  title: string;
  entries: Array<{ label: string; count: number; sizeBytes: number }>;
  onSelect?: (label: string) => void;
}) {
  const maxCount = Math.max(1, ...entries.map((e) => e.count));
  return (
    <div className="rounded-lg border border-zinc-800/80 bg-zinc-900/50 p-3.5 space-y-2.5">
      <div className="text-xs font-semibold text-zinc-200">{title}</div>
      {entries.length === 0 ? (
        <div className="text-xs text-zinc-500">暂无数据</div>
      ) : (
        <div className="space-y-1.5 max-h-52 overflow-y-auto pr-1">
          {entries.map((item) => {
            const clickable = !!onSelect && !item.label.startsWith('未识别');
            return (
              <div
                key={item.label}
                onClick={clickable ? () => onSelect(item.label) : undefined}
                title={clickable ? `点击筛选「${item.label}」` : undefined}
                className={cn(
                  'space-y-1 rounded px-1 -mx-1 py-0.5 transition-colors',
                  clickable && 'cursor-pointer hover:bg-zinc-800/70',
                )}
              >
                <div className="flex items-center justify-between text-[11px]">
                  <span className={cn('truncate pr-2', clickable ? 'text-zinc-200' : 'text-zinc-300')}>
                    {item.label}
                  </span>
                  <span className="text-zinc-400 tabular-nums shrink-0">
                    {item.count} 条 · {formatBytes(item.sizeBytes)}
                  </span>
                </div>
                <div className="h-1.5 w-full rounded-full bg-zinc-800 overflow-hidden">
                  <div
                    className="h-full rounded-full bg-amber-500/85"
                    style={{ width: `${Math.max(4, (item.count / maxCount) * 100)}%` }}
                  />
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

export function LibraryStatsModal({
  open,
  onClose,
  videos,
  activeVideoPath,
  onRefresh,
  onFilterByHero,
  onFilterByMap,
  onQuickExportVideo,
}: LibraryStatsModalProps) {
  const { toast } = useToast();
  const [scanning, setScanning] = useState(false);
  const [cleaning, setCleaning] = useState(false);
  const [dupResult, setDupResult] = useState<DuplicateScanResponse | null>(null);

  useEffect(() => {
    setDupResult(null);
  }, [activeVideoPath]);

  useEffect(() => {
    if (!open) setDupResult(null);
  }, [open]);

  const stats = useMemo(() => {
    let totalSize = 0;
    let totalDuration = 0;
    let favCount = 0;
    let taggedCount = 0;
    let minDate = '';
    let maxDate = '';
    const heroes = new Map<string, { count: number; sizeBytes: number }>();
    const maps = new Map<string, { count: number; sizeBytes: number }>();
    const seasons = new Map<string, { count: number; sizeBytes: number }>();
    const types = new Map<string, { count: number; sizeBytes: number }>();
    const months = new Map<string, { count: number; sizeBytes: number }>();

    const inc = (m: Map<string, { count: number; sizeBytes: number }>, key: string, bytes: number) => {
      const cur = m.get(key) || { count: 0, sizeBytes: 0 };
      m.set(key, { count: cur.count + 1, sizeBytes: cur.sizeBytes + bytes });
    };

    for (const v of videos) {
      const bytes = v.sizeBytes || 0;
      totalSize += bytes;
      totalDuration += v.durationSec || 0;
      if (v.metadata?.favorite) favCount++;
      if ((v.metadata?.tags?.length || 0) > 0) taggedCount++;

      const dateStr = (v.detectedDate || (v.capturedAt || v.lastModified || '').slice(0, 10)).slice(0, 10);
      if (/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) {
        if (!minDate || dateStr < minDate) minDate = dateStr;
        if (!maxDate || dateStr > maxDate) maxDate = dateStr;
        inc(months, dateStr.slice(0, 7), bytes);
      }

      inc(heroes, getVideoHero(v) || '未识别英雄', bytes);
      inc(maps, getVideoMap(v) || '未识别地图', bytes);
      inc(seasons, v.seasonLabel || '未知赛季', bytes);
      inc(types, v.detectedHighlightType || '未识别类型', bytes);
    }

    const sortMap = (m: Map<string, { count: number; sizeBytes: number }>) =>
      Array.from(m.entries())
        .map(([label, v]) => ({ label, count: v.count, sizeBytes: v.sizeBytes }))
        .sort((a, b) => b.count - a.count || b.sizeBytes - a.sizeBytes);

    const recentMonths = Array.from(months.entries())
      .map(([label, v]) => ({ label, count: v.count, sizeBytes: v.sizeBytes }))
      .sort((a, b) => a.label.localeCompare(b.label))
      .slice(-10);

    const largestVideos = [...videos]
      .sort((a, b) => (b.sizeBytes || 0) - (a.sizeBytes || 0))
      .slice(0, 8);

    return {
      totalCount: videos.length,
      totalSize,
      totalDuration,
      favCount,
      taggedCount,
      dateSpan: minDate && maxDate ? (minDate === maxDate ? minDate : `${minDate} ~ ${maxDate}`) : '-',
      heroes: sortMap(heroes).slice(0, 12),
      maps: sortMap(maps).slice(0, 12),
      seasons: sortMap(seasons),
      types: sortMap(types),
      recentMonths,
      largestVideos,
    };
  }, [videos]);

  const handleScanDuplicates = async () => {
    setScanning(true);
    try {
      const res = await apiGet<DuplicateScanResponse>('/api/videos/duplicates');
      setDupResult(res);
      if (res.duplicateGroupCount === 0) {
        toast('未检测到内容完全相同的重复视频', 'success');
      } else {
        toast(`检测到 ${res.duplicateGroupCount} 组重复视频（可释放 ${formatBytes(res.totalWastedBytes)}）`, 'info');
      }
    } catch (err: any) {
      toast(err?.message || '重复检测失败', 'error');
    } finally {
      setScanning(false);
    }
  };

  const handleCleanExtras = async () => {
    if (!dupResult || dupResult.groups.length === 0) return;
    // Preserve backend's exact order: group.videos[0] is kept (favorite -> named -> oldest)
    const idsToDelete: string[] = [];
    for (const g of dupResult.groups) {
      for (const item of g.videos.slice(1)) {
        idsToDelete.push(item.id);
      }
    }
    if (idsToDelete.length === 0) return;
    const confirmed = window.confirm(
      `确定将 ${idsToDelete.length} 个多余副本移入系统回收站？\n（每组保留第 1 个：收藏优先 → 已命名优先 → 最早录制）`,
    );
    if (!confirmed) return;

    setCleaning(true);
    try {
      const res = await apiPost<{ ok: boolean; deleted: number; failed: number }>(
        '/api/videos/batch-delete',
        { ids: idsToDelete },
      );
      if (res.failed > 0) {
        toast(`已移入回收站 ${res.deleted} 个，失败 ${res.failed} 个（可能被占用）`, 'info');
      } else {
        toast(`已将 ${res.deleted} 个多余副本移入回收站`, 'success');
      }
      await onRefresh();
      await handleScanDuplicates();
    } catch (err: any) {
      toast(err?.message || '清理重复副本失败', 'error');
    } finally {
      setCleaning(false);
    }
  };

  const maxMonthCount = Math.max(1, ...stats.recentMonths.map((m) => m.count));

  return (
    <Dialog
      open={open}
      onClose={onClose}
      maxWidth="max-w-4xl"
      title={
        <div className="flex items-center gap-2">
          <BarChart3 className="h-4 w-4 text-amber-400" />
          <span>录像库统计 & 精确去重</span>
        </div>
      }
      description="按英雄、地图、赛季、类型与月份汇总本地高光，并通过 SHA-256 精确检测重复文件"
      footer={
        <Button variant="primary" onClick={onClose}>
          关闭
        </Button>
      }
    >
      <div className="space-y-4">
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2.5">
          <div className="rounded-lg border border-zinc-800 bg-zinc-900/60 p-3">
            <div className="text-[11px] text-zinc-500">录像总数</div>
            <div className="mt-1 text-lg font-semibold text-zinc-50 tabular-nums">{stats.totalCount}</div>
          </div>
          <div className="rounded-lg border border-zinc-800 bg-zinc-900/60 p-3">
            <div className="text-[11px] text-zinc-500">占用空间</div>
            <div className="mt-1 text-lg font-semibold text-amber-300 tabular-nums">{formatBytes(stats.totalSize)}</div>
          </div>
          <div className="rounded-lg border border-zinc-800 bg-zinc-900/60 p-3">
            <div className="text-[11px] text-zinc-500">总时长</div>
            <div className="mt-1 text-lg font-semibold text-zinc-50 tabular-nums">{formatDuration(stats.totalDuration)}</div>
          </div>
          <div className="rounded-lg border border-zinc-800 bg-zinc-900/60 p-3">
            <div className="text-[11px] text-zinc-500">收藏精选</div>
            <div className="mt-1 text-lg font-semibold text-zinc-50 tabular-nums flex items-center gap-1.5">
              <Star className="h-4 w-4 text-amber-400 fill-amber-400" />
              {stats.favCount}
            </div>
          </div>
          <div className="rounded-lg border border-zinc-800 bg-zinc-900/60 p-3">
            <div className="text-[11px] text-zinc-500">已打标签</div>
            <div className="mt-1 text-lg font-semibold text-zinc-50 tabular-nums">{stats.taggedCount}</div>
          </div>
          <div className="rounded-lg border border-zinc-800 bg-zinc-900/60 p-3">
            <div className="text-[11px] text-zinc-500">时间跨度</div>
            <div className="mt-1.5 text-[11px] font-medium text-zinc-200 tabular-nums leading-snug">
              {stats.dateSpan}
            </div>
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
          <BreakdownBars
            title="英雄分布 Top 12（点击筛选）"
            entries={stats.heroes}
            onSelect={
              onFilterByHero
                ? (h) => {
                    onFilterByHero(h);
                    onClose();
                  }
                : undefined
            }
          />
          <BreakdownBars
            title="地图分布 Top 12（点击筛选）"
            entries={stats.maps}
            onSelect={
              onFilterByMap
                ? (m) => {
                    onFilterByMap(m);
                    onClose();
                  }
                : undefined
            }
          />
          <BreakdownBars title="赛季分布" entries={stats.seasons} />
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          <BreakdownBars title="高光类型分布" entries={stats.types} />
          <div className="rounded-lg border border-zinc-800/80 bg-zinc-900/50 p-3.5 space-y-2.5">
            <div className="text-xs font-semibold text-zinc-200">近 10 个活跃月份趋势</div>
            {stats.recentMonths.length === 0 ? (
              <div className="text-xs text-zinc-500">暂无日期数据</div>
            ) : (
              <div className="grid grid-cols-10 gap-1.5 items-end h-28 pt-2">
                {stats.recentMonths.map((m) => (
                  <div
                    key={m.label}
                    className="flex flex-col items-center gap-1 h-full justify-end"
                    title={`${m.label}: ${m.count} 条 · ${formatBytes(m.sizeBytes)}`}
                  >
                    <span className="text-[9px] text-zinc-400 tabular-nums">{m.count}</span>
                    <div
                      className="w-full rounded-t bg-amber-500/80 min-h-[4px]"
                      style={{ height: `${Math.max(6, (m.count / maxMonthCount) * 72)}%` }}
                    />
                    <span className="text-[9px] text-zinc-500 tabular-nums">{m.label.slice(2)}</span>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>

        {stats.largestVideos.length > 0 && (
          <div className="rounded-lg border border-zinc-800/80 bg-zinc-900/50 p-3.5 space-y-2">
            <div className="text-xs font-semibold text-zinc-200">体积最大 Top 8（一键压制瘦身）</div>
            <div className="space-y-1.5 max-h-48 overflow-y-auto pr-1">
              {stats.largestVideos.map((v, idx) => (
                <div
                  key={v.id}
                  className="flex items-center justify-between gap-2 rounded-md border border-zinc-800/80 bg-zinc-950/60 px-2.5 py-1.5 text-xs"
                >
                  <div className="flex items-center gap-2 min-w-0">
                    <Badge variant="outline" className="tabular-nums shrink-0">{idx + 1}</Badge>
                    <span className="truncate text-zinc-200" title={v.fileName}>
                      {getVideoDisplayTitle(v)}
                    </span>
                    {getVideoHero(v) && <Badge variant="amber" className="shrink-0">{getVideoHero(v)}</Badge>}
                    {getVideoMap(v) && <span className="text-[11px] text-zinc-500 truncate hidden sm:inline">{getVideoMap(v)}</span>}
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <span className="text-[11px] text-amber-300 tabular-nums font-medium">
                      {formatBytes(v.sizeBytes)}
                    </span>
                    {onQuickExportVideo && (
                      <Button
                        size="xs"
                        variant="outline"
                        onClick={() => {
                          onClose();
                          onQuickExportVideo(v);
                        }}
                      >
                        <Download className="h-3 w-3" />
                        压制
                      </Button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}

        <div className="rounded-lg border border-zinc-800 bg-zinc-900/40 p-3.5 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <div className="text-xs font-semibold text-zinc-100 flex items-center gap-1.5">
                <Copy className="h-3.5 w-3.5 text-amber-400" />
                SHA-256 精确重复检测
              </div>
              <div className="text-[11px] text-zinc-400 mt-0.5">
                仅在文件大小一致时计算哈希，保留每组第 1 个（收藏 → 已命名 → 最早），多余副本仅移入系统回收站。
              </div>
            </div>
            <div className="flex items-center gap-2">
              {dupResult && dupResult.extraFileCount > 0 && (
                <Button variant="danger" onClick={handleCleanExtras} disabled={cleaning}>
                  {cleaning ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Trash2 className="h-3.5 w-3.5" />}
                  清理多余副本 ({dupResult.extraFileCount})
                </Button>
              )}
              <Button variant="amber" onClick={handleScanDuplicates} disabled={scanning}>
                {scanning ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Copy className="h-3.5 w-3.5" />}
                检测精确重复视频
              </Button>
            </div>
          </div>

          {dupResult && dupResult.duplicateGroupCount === 0 && (
            <div className="flex items-center gap-2 rounded-md border border-emerald-500/25 bg-emerald-500/5 px-3 py-2 text-xs text-emerald-300">
              <CheckCircle2 className="h-4 w-4 shrink-0" />
              已扫描 {dupResult.totalScanned} 个视频，未发现完全重复的文件。
            </div>
          )}

          {dupResult && dupResult.duplicateGroupCount > 0 && (
            <div className="space-y-2 max-h-56 overflow-y-auto pr-1">
              <div className="text-[11px] text-amber-300">
                发现 {dupResult.duplicateGroupCount} 组重复文件，共 {dupResult.extraFileCount} 个多余副本，可释放{' '}
                <span className="font-semibold">{formatBytes(dupResult.totalWastedBytes)}</span>
              </div>
              {dupResult.groups.map((g, gIdx) => (
                <div key={g.sha256} className="rounded-md border border-zinc-800 bg-zinc-950/70 p-2.5 space-y-1.5">
                  <div className="flex items-center justify-between text-[11px] text-zinc-400">
                    <span className="font-mono truncate max-w-[65%]">
                      第 {gIdx + 1} 组 · SHA256: {g.sha256.slice(0, 16)}…
                    </span>
                    <span className="tabular-nums text-amber-300">可省 {formatBytes(g.wastedBytes)}</span>
                  </div>
                  {g.videos.map((v, vIdx) => {
                    const isKeep = vIdx === 0;
                    return (
                      <div key={v.id} className="flex items-center justify-between gap-2 text-xs">
                        <div className="min-w-0 flex items-center gap-1.5">
                          <Badge variant={isKeep ? 'win' : 'loss'}>
                            {isKeep ? '保留' : '多余'}
                          </Badge>
                          <span className="truncate text-zinc-200" title={v.fileName}>
                            {v.alias || v.fileName}
                          </span>
                          {(v.hero || v.map) && (
                            <span className="text-[10px] text-zinc-500 shrink-0">
                              {[v.hero, v.map].filter(Boolean).join(' · ')}
                            </span>
                          )}
                          {v.favorite && <Star className="h-3 w-3 text-amber-400 fill-amber-400 shrink-0" />}
                        </div>
                        <span className="text-[11px] text-zinc-500 tabular-nums shrink-0">
                          {formatBytes(v.sizeBytes)}
                        </span>
                      </div>
                    );
                  })}
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </Dialog>
  );
}
