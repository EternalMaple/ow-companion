import React, { useEffect, useMemo, useState } from 'react';
import {
  Clock,
  Copy,
  FileEdit,
  Loader2,
  ShieldCheck,
  Sparkles,
  ArrowRight,
  Info,
} from 'lucide-react';
import { Dialog } from '@/components/ui/dialog';
import { Badge, Button, Input, SegmentedControl } from '@/components/ui/primitives';
import { useToast } from '@/components/ui/toast';
import { apiPost } from '@/lib/api';
import { cn, getVideoHero, getVideoMap } from '@/lib/utils';
import type {
  BatchRenameResponse,
  SyncTimestampsResponse,
  VideoItem,
} from '@/types/api';

export interface LibraryOrganizeModalProps {
  open: boolean;
  onClose: () => void;
  videos: VideoItem[];
  selectedIds: string[];
  onCompleted: () => Promise<void>;
  onOpenDuplicates: () => void;
}

type OrganizeTab = 'rename' | 'timestamps' | 'duplicates';
type RenamePreset = 'fix_time' | 'hero_map_time' | 'time_hero_map' | 'alias_date' | 'custom';
type RenameScope = 'mp4' | 'selected' | 'all';

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function parseDateSafe(raw?: string): Date | null {
  if (!raw) return null;
  const ms = Date.parse(raw);
  if (!Number.isFinite(ms)) return null;
  return new Date(ms);
}

function formatDateTimeParts(d: Date) {
  const yyyy = String(d.getFullYear());
  const yy = yyyy.slice(-2);
  const mm = pad2(d.getMonth() + 1);
  const dd = pad2(d.getDate());
  const hh = pad2(d.getHours());
  const mi = pad2(d.getMinutes());
  const ss = pad2(d.getSeconds());
  return {
    yyyy,
    yy,
    date: `${yyyy}-${mm}-${dd}`,
    shortDate: `${yy}-${mm}-${dd}`,
    time: `${hh}-${mi}-${ss}`,
    datetime: `${yy}-${mm}-${dd}_${hh}-${mi}-${ss}`,
    fullDatetime: `${yyyy}-${mm}-${dd}_${hh}-${mi}-${ss}`,
    display: `${yyyy}-${mm}-${dd} ${hh}:${mi}:${ss}`,
  };
}

function sanitizePart(text?: string): string {
  return (text || '')
    .trim()
    .replace(/[\\/:*?"<>|]/g, '_')
    .replace(/\s+/g, ' ')
    .replace(/\.+$/g, '');
}

function splitFileName(fileName: string): { stem: string; ext: string } {
  const dot = fileName.lastIndexOf('.');
  if (dot <= 0) return { stem: fileName, ext: '' };
  return { stem: fileName.slice(0, dot), ext: fileName.slice(dot) };
}

function computeTargetFileName(
  v: VideoItem,
  preset: RenamePreset,
  customTemplate: string,
): string | null {
  const { stem, ext } = splitFileName(v.fileName);
  const captured = parseDateSafe(v.capturedAt) || parseDateSafe(v.lastModified);
  if (!captured) return null;
  const p = formatDateTimeParts(captured);
  const hero = sanitizePart(getVideoHero(v));
  const map = sanitizePart(getVideoMap(v));
  const alias = sanitizePart(v.metadata?.alias);
  const type = sanitizePart(v.detectedHighlightType);

  let nextStem = '';
  if (preset === 'fix_time') {
    // 优先匹配 4 位年份，避免 2026-xx-xx 被拆成 20 + 26-xx-xx
    const tsRegex = /(\d{4}|\d{2})([-_.])(\d{2})\2(\d{2})([_ -])(\d{2})([-_.])(\d{2})\7(\d{2})/;
    const m = tsRegex.exec(stem);
    if (m) {
      const yearText = m[1].length === 4 ? p.yyyy : p.yy;
      const dateSep = m[2];
      const midSep = m[5];
      const timeSep = m[7];
      const replacement = `${yearText}${dateSep}${p.shortDate.slice(3, 5)}${dateSep}${p.shortDate.slice(6, 8)}${midSep}${p.time.replace(/-/g, timeSep)}`;
      nextStem = stem.replace(tsRegex, replacement);
    } else {
      nextStem = `${stem}_${p.datetime}`;
    }
  } else if (preset === 'hero_map_time') {
    const parts = [hero, map, p.datetime].filter(Boolean);
    nextStem = parts.length > 0 ? parts.join('_') : `${stem}_${p.datetime}`;
  } else if (preset === 'time_hero_map') {
    const parts = [p.datetime, hero, map].filter(Boolean);
    nextStem = parts.length > 0 ? parts.join('_') : `${p.datetime}_${stem}`;
  } else if (preset === 'alias_date') {
    if (!alias) return null;
    nextStem = `${alias}_${p.date}`;
  } else {
    const tpl = (customTemplate || '').trim();
    if (!tpl) return null;
    nextStem = tpl
      .replace(/\{hero\}/gi, hero)
      .replace(/\{map\}/gi, map)
      .replace(/\{date\}/gi, p.date)
      .replace(/\{time\}/gi, p.time)
      .replace(/\{datetime\}/gi, p.datetime)
      .replace(/\{type\}/gi, type)
      .replace(/\{alias\}/gi, alias)
      .replace(/\{orig\}/gi, stem);
  }

  const cleaned = sanitizePart(nextStem)
    .replace(/_{2,}/g, '_')
    .replace(/^_+|_+$/g, '');
  if (!cleaned) return null;
  return `${cleaned}${ext}`;
}

function formatDiffSummary(diffSec: number): string {
  const abs = Math.abs(diffSec);
  if (abs < 3600) return `相差 ${Math.round(abs / 60)} 分钟`;
  if (abs < 86400) return `相差 ${(abs / 3600).toFixed(1)} 小时`;
  return `相差 ${(abs / 86400).toFixed(1)} 天`;
}

export function LibraryOrganizeModal({
  open,
  onClose,
  videos,
  selectedIds,
  onCompleted,
  onOpenDuplicates,
}: LibraryOrganizeModalProps) {
  const { toast } = useToast();
  const [tab, setTab] = useState<OrganizeTab>('rename');

  // Batch rename state
  const [preset, setPreset] = useState<RenamePreset>('fix_time');
  const [customTemplate, setCustomTemplate] = useState('{hero}_{map}_{datetime}');
  const [scope, setScope] = useState<RenameScope>('mp4');
  const [preserveTimestamps, setPreserveTimestamps] = useState(true);
  const [allowSuffix, setAllowSuffix] = useState(true);
  const [onlyChanged, setOnlyChanged] = useState(true);
  const [excludedRenameIds, setExcludedRenameIds] = useState<Set<string>>(new Set());
  const [runningRename, setRunningRename] = useState(false);

  // Sync timestamps state
  const [excludedSyncIds, setExcludedSyncIds] = useState<Set<string>>(new Set());
  const [runningSync, setRunningSync] = useState(false);

  useEffect(() => {
    if (!open) return;
    setExcludedRenameIds(new Set());
    setExcludedSyncIds(new Set());
    setScope(selectedIds.length > 0 ? 'selected' : 'mp4');
  }, [open, selectedIds.length]);

  const selectedSet = useMemo(() => new Set(selectedIds), [selectedIds]);

  const scopedVideos = useMemo(() => {
    if (scope === 'selected' && selectedSet.size > 0) {
      return videos.filter((v) => selectedSet.has(v.id));
    }
    if (scope === 'mp4') {
      return videos.filter((v) => v.metadataSource === 'mp4');
    }
    return videos;
  }, [videos, scope, selectedSet]);

  const renamePreviews = useMemo(() => {
    return scopedVideos.map((v) => {
      const targetName = computeTargetFileName(v, preset, customTemplate);
      const changed = !!targetName && targetName !== v.fileName;
      const capturedDate = parseDateSafe(v.capturedAt);
      const mtimeDate = parseDateSafe(v.lastModified);
      const diffSec =
        capturedDate && mtimeDate
          ? Math.round((mtimeDate.getTime() - capturedDate.getTime()) / 1000)
          : 0;
      return {
        video: v,
        targetName: targetName || v.fileName,
        changed,
        capturedLabel: capturedDate ? formatDateTimeParts(capturedDate).display : '-',
        diffSec,
      };
    });
  }, [scopedVideos, preset, customTemplate]);

  const changedRows = useMemo(
    () => renamePreviews.filter((r) => r.changed),
    [renamePreviews],
  );
  const visibleRenameRows = useMemo(
    () => (onlyChanged ? changedRows : renamePreviews),
    [onlyChanged, changedRows, renamePreviews],
  );
  const activeRenameRows = useMemo(
    () => changedRows.filter((r) => !excludedRenameIds.has(r.video.id)),
    [changedRows, excludedRenameIds],
  );

  // Videos where MP4 capturedAt differs from file LastModified by > 60s
  const timestampDriftRows = useMemo(() => {
    return videos
      .filter((v) => v.metadataSource === 'mp4')
      .map((v) => {
        const captured = parseDateSafe(v.capturedAt);
        const mtime = parseDateSafe(v.lastModified);
        const diffSec =
          captured && mtime ? Math.round((mtime.getTime() - captured.getTime()) / 1000) : 0;
        return {
          video: v,
          capturedLabel: captured ? formatDateTimeParts(captured).display : '-',
          mtimeLabel: mtime ? formatDateTimeParts(mtime).display : '-',
          diffSec,
        };
      })
      .filter((r) => Math.abs(r.diffSec) > 60);
  }, [videos]);

  const activeSyncRows = useMemo(
    () => timestampDriftRows.filter((r) => !excludedSyncIds.has(r.video.id)),
    [timestampDriftRows, excludedSyncIds],
  );

  const handleApplyRename = async () => {
    if (activeRenameRows.length === 0) return;
    setRunningRename(true);
    try {
      const res = await apiPost<BatchRenameResponse>('/api/videos/batch-rename', {
        items: activeRenameRows.map((r) => ({ id: r.video.id, newName: r.targetName })),
        preserveTimestamps,
        allowSuffixOnConflict: allowSuffix,
      });
      const parts = [`已重命名 ${res.renamed} 个文件`];
      if (res.skipped > 0) parts.push(`跳过 ${res.skipped} 个`);
      if (res.failed > 0) parts.push(`失败 ${res.failed} 个`);
      toast(parts.join('，'), res.failed > 0 ? 'info' : 'success');
      setExcludedRenameIds(new Set());
      await onCompleted();
    } catch (err: any) {
      toast(err?.message || '批量重命名失败', 'error');
    } finally {
      setRunningRename(false);
    }
  };

  const handleApplySyncTimestamps = async () => {
    if (activeSyncRows.length === 0) return;
    setRunningSync(true);
    try {
      const res = await apiPost<SyncTimestampsResponse>('/api/videos/sync-timestamps', {
        ids: activeSyncRows.map((r) => r.video.id),
      });
      const parts = [`已同步 ${res.updated} 个文件的修改时间`];
      if (res.skipped > 0) parts.push(`跳过 ${res.skipped} 个`);
      if (res.failed > 0) parts.push(`失败 ${res.failed} 个`);
      toast(parts.join('，'), res.failed > 0 ? 'info' : 'success');
      setExcludedSyncIds(new Set());
      await onCompleted();
    } catch (err: any) {
      toast(err?.message || '同步文件修改时间失败', 'error');
    } finally {
      setRunningSync(false);
    }
  };

  const toggleRenameRow = (id: string) => {
    setExcludedRenameIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const toggleSyncRow = (id: string) => {
    setExcludedSyncIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const scopeOptions: Array<{ value: RenameScope; label: string }> = [
    ...(selectedIds.length > 0 ? [{ value: 'selected' as const, label: `已勾选 (${selectedIds.length})` }] : []),
    { value: 'mp4', label: `原版守望视频 (${videos.filter((v) => v.metadataSource === 'mp4').length})` },
    { value: 'all', label: `全部视频 (${videos.length})` },
  ];

  const presetOptions: Array<{ value: RenamePreset; label: string; desc: string }> = [
    { value: 'fix_time', label: '校正发生时间', desc: '仅将文件名中的保存时间替换为 MP4 元信息中的真实对局时间' },
    { value: 'hero_map_time', label: '英雄_地图_发生时间', desc: '如 源氏_国王大道_26-12-11_21-05-33.mp4' },
    { value: 'time_hero_map', label: '发生时间_英雄_地图', desc: '按时间开头命名，资源管理器按文件名即可时序排列' },
    { value: 'alias_date', label: '标注别名_日期', desc: '仅处理已写标题别名的视频，跳过未命名视频' },
    { value: 'custom', label: '自定义模板', desc: '支持 {hero} {map} {date} {time} {datetime} {type} {alias} {orig}' },
  ];

  const activePresetMeta = presetOptions.find((p) => p.value === preset);

  return (
    <Dialog
      open={open}
      onClose={onClose}
      maxWidth="max-w-3xl"
      title="录像库文件整理"
      description="批量重命名、校正时间与查重维护（自动迁移已有别名、标签、收藏与缩略图缓存）"
      footer={
        tab === 'rename' ? (
          <>
            <Button variant="outline" onClick={onClose} disabled={runningRename}>
              关闭
            </Button>
            <Button
              variant="amber"
              disabled={runningRename || activeRenameRows.length === 0}
              onClick={handleApplyRename}
            >
              {runningRename ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <FileEdit className="h-3.5 w-3.5" />}
              {runningRename ? '重命名中...' : `执行重命名 (${activeRenameRows.length})`}
            </Button>
          </>
        ) : tab === 'timestamps' ? (
          <>
            <Button variant="outline" onClick={onClose} disabled={runningSync}>
              关闭
            </Button>
            <Button
              variant="amber"
              disabled={runningSync || activeSyncRows.length === 0}
              onClick={handleApplySyncTimestamps}
            >
              {runningSync ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Clock className="h-3.5 w-3.5" />}
              {runningSync ? '同步中...' : `同步文件修改时间 (${activeSyncRows.length})`}
            </Button>
          </>
        ) : (
          <Button variant="outline" onClick={onClose}>
            关闭
          </Button>
        )
      }
    >
      <div className="space-y-3 text-xs">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <SegmentedControl
            value={tab}
            onChange={setTab}
            options={[
              { value: 'rename', label: '批量重命名', badge: changedRows.length },
              { value: 'timestamps', label: '同步文件修改时间', badge: timestampDriftRows.length },
              { value: 'duplicates', label: '精确查重清理' },
            ]}
          />
          {tab === 'rename' && (
            <SegmentedControl value={scope} onChange={setScope} options={scopeOptions} />
          )}
        </div>

        {tab === 'rename' && (
          <div className="space-y-3">
            {/* Presets */}
            <div className="flex flex-wrap gap-1.5">
              {presetOptions.map((opt) => (
                <button
                  key={opt.value}
                  type="button"
                  onClick={() => setPreset(opt.value)}
                  className={cn(
                    'rounded-md border px-2.5 py-1 text-[11px] transition-colors cursor-pointer',
                    preset === opt.value
                      ? 'border-amber-500/50 bg-amber-500/15 text-amber-200 font-medium'
                      : 'border-zinc-800 bg-zinc-900/60 text-zinc-400 hover:text-zinc-200',
                  )}
                >
                  {opt.label}
                </button>
              ))}
            </div>

            {activePresetMeta && (
              <div className="flex items-start gap-2 rounded-md border border-zinc-800/80 bg-zinc-900/50 px-2.5 py-2 text-[11px] text-zinc-400">
                <Info className="h-3.5 w-3.5 text-amber-400 shrink-0 mt-0.5" />
                <span>{activePresetMeta.desc}</span>
              </div>
            )}

            {preset === 'custom' && (
              <div className="space-y-1">
                <Input
                  value={customTemplate}
                  onChange={(e) => setCustomTemplate(e.target.value)}
                  placeholder="例如：{hero}_{map}_{datetime}"
                  className="font-mono text-xs"
                />
                <div className="text-[10.5px] text-zinc-500">
                  可用变量：{'{hero}'} 英雄 · {'{map}'} 地图 · {'{date}'} 日期 · {'{time}'} 时间 · {'{datetime}'} 发生时间 · {'{type}'} 类型 · {'{alias}'} 别名 · {'{orig}'} 原文件名
                </div>
              </div>
            )}

            {/* Options */}
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-zinc-800/80 bg-zinc-950/60 px-3 py-2">
              <div className="flex flex-wrap items-center gap-4">
                <label className="inline-flex items-center gap-1.5 text-zinc-200 cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={preserveTimestamps}
                    onChange={(e) => setPreserveTimestamps(e.target.checked)}
                    className="accent-amber-500 rounded"
                  />
                  <ShieldCheck className="h-3.5 w-3.5 text-emerald-400" />
                  <span>保留原 MP4 修改时间与创建时间</span>
                </label>
                <label className="inline-flex items-center gap-1.5 text-zinc-300 cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={allowSuffix}
                    onChange={(e) => setAllowSuffix(e.target.checked)}
                    className="accent-amber-500 rounded"
                  />
                  重名自动追加 _2 编号
                </label>
              </div>
              <label className="inline-flex items-center gap-1.5 text-[11px] text-zinc-400 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={onlyChanged}
                  onChange={(e) => setOnlyChanged(e.target.checked)}
                  className="accent-amber-500 rounded"
                />
                仅显示有变化 ({changedRows.length}/{renamePreviews.length})
              </label>
            </div>

            {/* Preview Table */}
            <div className="rounded-lg border border-zinc-800 bg-zinc-950/70 overflow-hidden">
              <div className="flex items-center justify-between px-3 py-1.5 border-b border-zinc-800/80 bg-zinc-900/60 text-[11px] text-zinc-400">
                <span>
                  预览列表（已勾选 <strong className="text-amber-300">{activeRenameRows.length}</strong> / {changedRows.length} 项待改名）
                </span>
                {changedRows.length > 0 && (
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => setExcludedRenameIds(new Set())}
                      className="text-zinc-400 hover:text-zinc-100 cursor-pointer"
                    >
                      全选
                    </button>
                    <button
                      type="button"
                      onClick={() => setExcludedRenameIds(new Set(changedRows.map((r) => r.video.id)))}
                      className="text-zinc-400 hover:text-zinc-100 cursor-pointer"
                    >
                      全不选
                    </button>
                  </div>
                )}
              </div>

              {visibleRenameRows.length === 0 ? (
                <div className="py-10 text-center text-zinc-500">
                  {scopedVideos.length === 0
                    ? '当前范围内没有可处理的视频'
                    : '当前预设下所有视频文件名均无需更改'}
                </div>
              ) : (
                <div className="max-h-72 overflow-y-auto divide-y divide-zinc-800/60">
                  {visibleRenameRows.map((row) => {
                    const checked = row.changed && !excludedRenameIds.has(row.video.id);
                    return (
                      <label
                        key={row.video.id}
                        className={cn(
                          'flex items-start gap-2.5 px-3 py-2 text-[11px] transition-colors',
                          row.changed ? 'cursor-pointer hover:bg-zinc-900/70' : 'opacity-60',
                        )}
                      >
                        <input
                          type="checkbox"
                          disabled={!row.changed}
                          checked={checked}
                          onChange={() => toggleRenameRow(row.video.id)}
                          className="mt-0.5 accent-amber-500 rounded shrink-0"
                        />
                        <div className="min-w-0 flex-1 space-y-0.5">
                          <div className="flex flex-wrap items-center gap-1.5 font-mono">
                            <span className="text-zinc-400 break-all">{row.video.fileName}</span>
                            {row.changed && (
                              <>
                                <ArrowRight className="h-3 w-3 text-amber-400 shrink-0" />
                                <span className="text-amber-200 font-medium break-all">{row.targetName}</span>
                              </>
                            )}
                          </div>
                          <div className="flex flex-wrap items-center gap-2 text-[10px] text-zinc-500 tabular-nums">
                            <span>发生时间：{row.capturedLabel}</span>
                            {row.video.metadataSource === 'mp4' && Math.abs(row.diffSec) > 60 && (
                              <span className="text-sky-400/90">与文件修改时间{formatDiffSummary(row.diffSec)}</span>
                            )}
                          </div>
                        </div>
                        <Badge variant={row.changed ? 'amber' : 'outline'} className="shrink-0 text-[10px] py-0">
                          {row.changed ? '待改名' : '无变化'}
                        </Badge>
                      </label>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        )}

        {tab === 'timestamps' && (
          <div className="space-y-3">
            <div className="flex items-start gap-2 rounded-md border border-sky-500/30 bg-sky-500/10 px-3 py-2 text-[11px] text-sky-200">
              <Clock className="h-4 w-4 text-sky-400 shrink-0 mt-0.5" />
              <div>
                此操作会显式修改 MP4 文件的 <strong>系统修改时间（LastWriteTime）</strong> 为 MP4 内嵌的真实对局发生时间（与「批量重命名」完全独立，不会更改文件名），便于在 Windows 资源管理器中按修改日期时序排列。同步后自动保留缩略图缓存。
              </div>
            </div>

            <div className="rounded-lg border border-zinc-800 bg-zinc-950/70 overflow-hidden">
              <div className="flex items-center justify-between px-3 py-1.5 border-b border-zinc-800/80 bg-zinc-900/60 text-[11px] text-zinc-400">
                <span>
                  检测到 <strong className="text-sky-300">{timestampDriftRows.length}</strong> 个原版视频的修改时间与真实对局时间相差超过 1 分钟
                </span>
                {timestampDriftRows.length > 0 && (
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => setExcludedSyncIds(new Set())}
                      className="text-zinc-400 hover:text-zinc-100 cursor-pointer"
                    >
                      全选
                    </button>
                    <button
                      type="button"
                      onClick={() => setExcludedSyncIds(new Set(timestampDriftRows.map((r) => r.video.id)))}
                      className="text-zinc-400 hover:text-zinc-100 cursor-pointer"
                    >
                      全不选
                    </button>
                  </div>
                )}
              </div>

              {timestampDriftRows.length === 0 ? (
                <div className="py-10 text-center text-zinc-500">
                  所有原版守望视频的文件修改时间均已与 MP4 内嵌发生时间一致
                </div>
              ) : (
                <div className="max-h-72 overflow-y-auto divide-y divide-zinc-800/60">
                  {timestampDriftRows.map((row) => {
                    const checked = !excludedSyncIds.has(row.video.id);
                    return (
                      <label
                        key={row.video.id}
                        className="flex items-start gap-2.5 px-3 py-2 text-[11px] cursor-pointer hover:bg-zinc-900/70"
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() => toggleSyncRow(row.video.id)}
                          className="mt-0.5 accent-amber-500 rounded shrink-0"
                        />
                        <div className="min-w-0 flex-1 space-y-0.5">
                          <div className="font-mono text-zinc-200 truncate" title={row.video.fileName}>
                            {row.video.fileName}
                          </div>
                          <div className="flex flex-wrap items-center gap-1.5 text-[10.5px] text-zinc-400 tabular-nums">
                            <span>修改时间 {row.mtimeLabel}</span>
                            <ArrowRight className="h-3 w-3 text-sky-400 shrink-0" />
                            <span className="text-sky-300 font-medium">发生时间 {row.capturedLabel}</span>
                          </div>
                        </div>
                        <Badge variant="info" className="shrink-0 text-[10px] py-0 tabular-nums">
                          {formatDiffSummary(row.diffSec)}
                        </Badge>
                      </label>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        )}

        {tab === 'duplicates' && (
          <div className="rounded-lg border border-zinc-800 bg-zinc-900/50 p-5 text-center space-y-3">
            <Copy className="mx-auto h-8 w-8 text-amber-400" />
            <div className="space-y-1">
              <div className="text-sm font-semibold text-zinc-100">精确 SHA-256 重复视频扫描</div>
              <p className="text-xs text-zinc-400 max-w-md mx-auto">
                通过文件大小与 SHA-256 内容哈希识别多次重复保存的相同全场最佳，自动按「收藏 → 已命名 → 较旧」优先保留原始版本，释放磁盘空间。
              </p>
            </div>
            <Button variant="amber" onClick={onOpenDuplicates}>
              <Sparkles className="h-3.5 w-3.5" />
              前往库统计与重复扫描
            </Button>
          </div>
        )}
      </div>
    </Dialog>
  );
}
