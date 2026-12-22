import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  ChevronLeft,
  ChevronRight,
  Scissors,
  Sparkles,
  Repeat,
  Image as ImageIcon,
  Camera,
  Save,
  Trash2,
  ClipboardCopy,
  Download,
  Film,
  Loader2,
  Star,
} from 'lucide-react';
import { Dialog } from '@/components/ui/dialog';
import { Button, Badge, Input, Select } from '@/components/ui/primitives';
import { useToast } from '@/components/ui/toast';
import { apiDelete, apiGet, apiPost, mediaVideoUrl } from '@/lib/api';
import {
  copyTextSafe,
  formatBytes,
  formatTimeShort,
  getVideoDisplayTitle,
  getVideoHero,
  getVideoMap,
} from '@/lib/utils';
import type { AppSettings, AutoCutResult, VideoItem, VideoProbeInfo } from '@/types/api';

export interface VideoPlayerModalProps {
  open: boolean;
  onClose: () => void;
  video: VideoItem | null;
  allVideos: VideoItem[];
  heroes: string[];
  maps: string[];
  presetTags: string[];
  settings?: AppSettings | null;
  ffmpegAvailable: boolean;
  onSelectVideo: (v: VideoItem) => void;
  onOpenExport: (v: VideoItem, mode?: string, trimStart?: number | null, trimEnd?: number | null) => void;
  onRefresh: () => Promise<void>;
}

export function VideoPlayerModal({
  open,
  onClose,
  video,
  allVideos,
  heroes,
  maps,
  presetTags,
  settings,
  ffmpegAvailable,
  onSelectVideo,
  onOpenExport,
  onRefresh,
}: VideoPlayerModalProps) {
  const { toast } = useToast();
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const probeSeqRef = useRef(0);
  const autoCutSeqRef = useRef(0);

  const [playbackRate, setPlaybackRate] = useState(1);
  const [duration, setDuration] = useState(0);
  const [currentTime, setCurrentTime] = useState(0);
  const [trimIn, setTrimIn] = useState<number | null>(null);
  const [trimOut, setTrimOut] = useState<number | null>(null);
  const [loopSelection, setLoopSelection] = useState(false);
  const [autoCutting, setAutoCutting] = useState(false);
  const [probe, setProbe] = useState<VideoProbeInfo | null>(null);

  // Metadata form
  const [alias, setAlias] = useState('');
  const [hero, setHero] = useState('');
  const [map, setMap] = useState('');
  const [tags, setTags] = useState<string[]>([]);
  const [customTags, setCustomTags] = useState('');
  const [notes, setNotes] = useState('');
  const [favorite, setFavorite] = useState(false);
  const [saving, setSaving] = useState(false);

  const currentIdx = video ? allVideos.findIndex((x) => x.id === video.id) : -1;
  const canNavigate = allVideos.length > 1 && currentIdx >= 0;
  const prevVideo = canNavigate
    ? allVideos[(currentIdx - 1 + allVideos.length) % allVideos.length]
    : null;
  const nextVideo = canNavigate
    ? allVideos[(currentIdx + 1) % allVideos.length]
    : null;

  useEffect(() => {
    if (!open || !video) return;
    setAlias(video.metadata?.alias || '');
    setHero(getVideoHero(video));
    setMap(getVideoMap(video));
    const existing = video.metadata?.tags || [];
    setTags(existing.filter((t) => presetTags.includes(t)));
    setCustomTags(existing.filter((t) => !presetTags.includes(t)).join(', '));
    setNotes(video.metadata?.notes || '');
    setFavorite(!!video.metadata?.favorite);
    setPlaybackRate(1);
    setTrimIn(null);
    setTrimOut(null);
    setLoopSelection(false);
    setCurrentTime(0);
    setDuration(video.durationSec || 0);
    setProbe(null);
    if (videoRef.current) {
      videoRef.current.playbackRate = 1;
    }

    const seq = ++probeSeqRef.current;
    const ac = new AbortController();
    if (ffmpegAvailable) {
      apiGet<VideoProbeInfo>(`/api/videos/probe?id=${encodeURIComponent(video.id)}`, ac.signal)
        .then((info) => {
          if (probeSeqRef.current === seq) setProbe(info);
        })
        .catch(() => {
          if (probeSeqRef.current === seq) setProbe(null);
        });
    }
    return () => {
      ac.abort();
    };
  }, [open, video?.id, ffmpegAvailable, presetTags]);

  const saveMetadata = useCallback(async () => {
    if (!video) return;
    const mergedTags = Array.from(
      new Set([
        ...tags,
        ...customTags
          .split(/[,，]/)
          .map((s) => s.trim())
          .filter(Boolean),
      ]),
    );
    setSaving(true);
    try {
      await apiPost('/api/videos/metadata', {
        id: video.id,
        metadata: {
          alias: alias.trim(),
          hero,
          map,
          tags: mergedTags,
          favorite,
          notes,
        },
      });
      toast('标注已保存', 'success');
      onSelectVideo({
        ...video,
        metadata: {
          alias: alias.trim(),
          hero,
          map,
          tags: mergedTags,
          favorite,
          notes,
        },
      });
      await onRefresh();
    } catch (err: any) {
      toast(err?.message || '保存标注失败', 'error');
    } finally {
      setSaving(false);
    }
  }, [video, alias, hero, map, tags, customTags, favorite, notes, toast, onRefresh]);

  useEffect(() => {
    if (!open || !video) return;
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const isTyping =
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable);

      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
        e.preventDefault();
        saveMetadata();
        return;
      }
      if (isTyping) return;
      const el = videoRef.current;
      if (!el) return;

      const key = e.key.toLowerCase();
      const hasMod = e.ctrlKey || e.metaKey || e.altKey;
      if (key === ' ') {
        e.preventDefault();
        if (el.paused) el.play().catch(() => {});
        else el.pause();
      } else if (key === 'arrowleft') {
        e.preventDefault();
        el.currentTime = Math.max(0, el.currentTime - 3);
      } else if (key === 'arrowright') {
        e.preventDefault();
        el.currentTime = Math.min(el.duration || 0, el.currentTime + 3);
      } else if (key === 'j' && !hasMod) {
        e.preventDefault();
        el.currentTime = Math.max(0, el.currentTime - 5);
      } else if (key === 'l' && !hasMod) {
        e.preventDefault();
        el.currentTime = Math.min(el.duration || 0, el.currentTime + 5);
      } else if (key === '[') {
        el.currentTime = Math.max(0, el.currentTime - 0.1);
      } else if (key === ']') {
        el.currentTime = Math.min(el.duration || 0, el.currentTime + 0.1);
      } else if (key === ',') {
        el.pause();
        el.currentTime = Math.max(0, el.currentTime - 1 / 60);
      } else if (key === '.') {
        el.pause();
        el.currentTime = Math.min(el.duration || 0, el.currentTime + 1 / 60);
      } else if (key >= '0' && key <= '9' && !hasMod) {
        e.preventDefault();
        const ratio = Number(key) / 10;
        if (el.duration > 0) el.currentTime = el.duration * ratio;
      } else if (key === 'i' && !hasMod) {
        setTrimIn(el.currentTime);
        toast(`已设入点 ${formatTimeShort(el.currentTime)}`, 'info');
      } else if (key === 'o' && !hasMod) {
        setTrimOut(el.currentTime);
        toast(`已设出点 ${formatTimeShort(el.currentTime)}`, 'info');
      } else if (key === 'm' && !hasMod) {
        el.muted = !el.muted;
        try {
          localStorage.setItem('ow_player_muted', el.muted ? '1' : '0');
        } catch {
          // ignore
        }
        toast(el.muted ? '已静音' : '已取消静音', 'info');
      } else if (key === 'f' && !hasMod) {
        if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
        else el.requestFullscreen?.().catch(() => {});
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, video, saveMetadata, toast]);

  const handleSpeed = (rate: number) => {
    setPlaybackRate(rate);
    if (videoRef.current) videoRef.current.playbackRate = rate;
  };

  const handleTimeUpdate = () => {
    const el = videoRef.current;
    if (!el) return;
    setCurrentTime(el.currentTime);
    if (loopSelection && trimIn != null && trimOut != null && trimOut > trimIn + 0.1) {
      if (el.currentTime >= trimOut) {
        el.currentTime = trimIn;
      }
    }
  };

  const handleAutoCut = async () => {
    if (!video) return;
    const seq = ++autoCutSeqRef.current;
    setAutoCutting(true);
    try {
      const res = await apiPost<AutoCutResult>('/api/auto-cut', { videoId: video.id });
      if (autoCutSeqRef.current !== seq) return;
      setTrimIn(res.introEndSec);
      const nextOut =
        res.outroStartSec > res.introEndSec + 0.5
          ? res.outroStartSec
          : res.outroLogoEndSec;
      setTrimOut(nextOut > res.introEndSec ? nextOut : null);
      if (videoRef.current && res.introEndSec >= 0) {
        videoRef.current.currentTime = res.introEndSec;
      }
      toast(res.message || '已识别自动切点', 'success');
    } catch (err: any) {
      if (autoCutSeqRef.current !== seq) return;
      toast(err?.message || '自动切点识别失败', 'error');
    } finally {
      if (autoCutSeqRef.current === seq) setAutoCutting(false);
    }
  };

  const handleSetCover = async () => {
    if (!video) return;
    try {
      await apiPost('/api/videos/thumb-frame', {
        videoId: video.id,
        timeSec: videoRef.current?.currentTime || 0,
      });
      toast('已将当前帧设为封面缩略图', 'success');
      await onRefresh();
    } catch (err: any) {
      toast(err?.message || '设置封面失败', 'error');
    }
  };

  const handleSnapshot = async (copyToClipboard: boolean) => {
    if (!video) return;
    try {
      const res = await apiPost<{ ok: boolean; outputPath?: string }>('/api/videos/snapshot', {
        videoId: video.id,
        timeSec: videoRef.current?.currentTime || 0,
        copyToClipboard,
        outputDir: settings?.defaultExportDir || '',
      });
      toast(
        copyToClipboard ? '高清截图已复制到剪贴板' : `截图已保存：${res.outputPath || '桌面'}`,
        'success',
      );
    } catch (err: any) {
      toast(err?.message || '截图失败', 'error');
    }
  };

  const handleDelete = async () => {
    if (!video) return;
    if (!window.confirm(`确定将「${getVideoDisplayTitle(video)}」移入系统回收站？`)) return;
    try {
      await apiDelete(`/api/videos?name=${encodeURIComponent(video.id)}`);
      toast('已移入系统回收站', 'info');
      await onRefresh();
      onClose();
    } catch (err: any) {
      toast(err?.message || '删除失败', 'error');
    }
  };

  const handleCopyCaption = async () => {
    if (!video) return;
    const allTags = Array.from(
      new Set([
        ...tags,
        ...customTags
          .split(/[,，]/)
          .map((s) => s.trim())
          .filter(Boolean),
      ]),
    );
    const text = [
      alias || getVideoDisplayTitle(video),
      hero && `英雄：${hero}`,
      map && `地图：${map}`,
      video.detectedHighlightType && `类型：${video.detectedHighlightType}`,
      allTags.length > 0 && allTags.map((t) => `#${t}`).join(' '),
      notes && `备注：${notes}`,
    ]
      .filter(Boolean)
      .join(' | ');
    const ok = await copyTextSafe(text);
    toast(ok ? '已复制文案到剪贴板' : '复制失败，请手动复制', ok ? 'success' : 'error');
  };

  const openExportAndClose = (mode?: string, start?: number | null, end?: number | null) => {
    if (!video) return;
    const target = video;
    onClose();
    onOpenExport(target, mode, start, end);
  };

  const togglePresetTag = (t: string) => {
    setTags((prev) => (prev.includes(t) ? prev.filter((x) => x !== t) : [...prev, t]));
  };

  const safeDuration = Math.max(0.1, duration || 1);
  const effIn = trimIn ?? 0;
  const effOut = trimOut ?? safeDuration;
  const hasValidSelection = (trimIn != null || trimOut != null) && effOut - effIn >= 0.1;
  const selectionDuration = hasValidSelection ? effOut - effIn : 0;
  const inPct = Math.min(100, Math.max(0, (effIn / safeDuration) * 100));
  const outPct = Math.min(100, Math.max(0, (effOut / safeDuration) * 100));
  const headPct = Math.min(100, Math.max(0, (currentTime / safeDuration) * 100));

  if (!video) return null;

  return (
    <Dialog
      open={open}
      onClose={onClose}
      maxWidth="max-w-5xl"
      title={
        <div className="flex items-center gap-2 min-w-0">
          <span className="truncate">{getVideoDisplayTitle(video)}</span>
          {video.detectedHighlightType && <Badge variant="amber">{video.detectedHighlightType}</Badge>}
          <span className="text-[11px] font-normal text-zinc-500 tabular-nums shrink-0">
            {formatBytes(video.sizeBytes)}
          </span>
        </div>
      }
      description="快捷键：Space 播放/暂停 · ←/→ ±3s · J/L ±5s · ,/. 逐帧 · I/O 设入出点 · Ctrl+S 保存"
    >
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
        {/* Left Player Column */}
        <div className="lg:col-span-7 space-y-3">
          <div className="relative rounded-lg overflow-hidden border border-zinc-800 bg-black">
            <video
              ref={videoRef}
              src={mediaVideoUrl(video.id, video.mediaVersion)}
              controls
              playsInline
              className="w-full aspect-video bg-black"
              onLoadedMetadata={(e) => {
                const el = e.currentTarget;
                setDuration(el.duration || video.durationSec || 0);
                el.playbackRate = playbackRate;
                try {
                  const savedVol = localStorage.getItem('ow_player_volume');
                  if (savedVol != null) {
                    const v = Number(savedVol);
                    if (Number.isFinite(v) && v >= 0 && v <= 1) el.volume = v;
                  }
                  const savedMuted = localStorage.getItem('ow_player_muted');
                  if (savedMuted === '1') el.muted = true;
                  else if (savedMuted === '0') el.muted = false;
                } catch {
                  // ignore
                }
              }}
              onVolumeChange={(e) => {
                const el = e.currentTarget;
                try {
                  localStorage.setItem('ow_player_volume', String(el.volume));
                  localStorage.setItem('ow_player_muted', el.muted ? '1' : '0');
                } catch {
                  // ignore
                }
              }}
              onTimeUpdate={handleTimeUpdate}
            />
          </div>

          {/* Playback Speed + Prev/Next */}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-1">
              {[0.5, 1, 1.5, 2].map((r) => (
                <Button
                  key={r}
                  size="xs"
                  variant={playbackRate === r ? 'amber' : 'outline'}
                  onClick={() => handleSpeed(r)}
                >
                  {r}x
                </Button>
              ))}
            </div>
            <div className="flex items-center gap-1.5">
              <Button size="xs" variant="outline" disabled={!prevVideo} onClick={() => prevVideo && onSelectVideo(prevVideo)}>
                <ChevronLeft className="h-3.5 w-3.5" />
                上一个
              </Button>
              <Button size="xs" variant="outline" disabled={!nextVideo} onClick={() => nextVideo && onSelectVideo(nextVideo)}>
                下一个
                <ChevronRight className="h-3.5 w-3.5" />
              </Button>
            </div>
          </div>

          {/* Interactive A/B Timeline Bar */}
          <div className="rounded-lg border border-zinc-800 bg-zinc-900/50 p-3 space-y-2.5">
            <div className="flex items-center justify-between text-[11px] text-zinc-400 tabular-nums">
              <span>当前：{formatTimeShort(currentTime)} / {formatTimeShort(duration)}</span>
              <span>
                选区：{trimIn != null ? formatTimeShort(trimIn) : '起点'} → {trimOut != null ? formatTimeShort(trimOut) : '结尾'}
                {hasValidSelection ? (
                  <span className="text-amber-300 ml-1">({formatTimeShort(selectionDuration)})</span>
                ) : trimIn != null || trimOut != null ? (
                  <span className="text-rose-400 ml-1">(需 ≥ 0.1s)</span>
                ) : null}
              </span>
            </div>
            <div
              className="relative h-5 rounded bg-zinc-800 cursor-pointer overflow-hidden"
              onClick={(e) => {
                const rect = e.currentTarget.getBoundingClientRect();
                const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
                if (videoRef.current) videoRef.current.currentTime = ratio * safeDuration;
              }}
            >
              {hasValidSelection && (
                <div
                  className="absolute inset-y-0 bg-amber-500/30"
                  style={{ left: `${inPct}%`, width: `${Math.max(0.5, outPct - inPct)}%` }}
                />
              )}
              {trimIn != null && (
                <div
                  title={`入点 A: ${formatTimeShort(trimIn)}`}
                  className="absolute inset-y-0 w-1 bg-emerald-400 z-10"
                  style={{ left: `${Math.min(99.5, (trimIn / safeDuration) * 100)}%` }}
                />
              )}
              {trimOut != null && (
                <div
                  title={`出点 B: ${formatTimeShort(trimOut)}`}
                  className="absolute inset-y-0 w-1 bg-rose-400 z-10"
                  style={{ left: `${Math.min(99.5, (trimOut / safeDuration) * 100)}%` }}
                />
              )}
              <div className="absolute inset-y-0 w-0.5 bg-zinc-50 z-20" style={{ left: `${headPct}%` }} />
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              <Button size="xs" variant="outline" onClick={() => setTrimIn(currentTime)}>
                设为入点 [I]
              </Button>
              <Button size="xs" variant="outline" onClick={() => setTrimOut(currentTime)}>
                设为出点 [O]
              </Button>
              <Button size="xs" variant="outline" onClick={handleAutoCut} disabled={autoCutting || !ffmpegAvailable}>
                {autoCutting ? <Loader2 className="h-3 w-3 animate-spin" /> : <Sparkles className="h-3 w-3 text-amber-400" />}
                自动切点
              </Button>
              <Button
                size="xs"
                variant={loopSelection ? 'amber' : 'outline'}
                disabled={!hasValidSelection}
                onClick={() => setLoopSelection((v) => !v)}
              >
                <Repeat className="h-3 w-3" />
                循环选区
              </Button>
              <Button
                size="xs"
                variant="ghost"
                onClick={() => {
                  setTrimIn(null);
                  setTrimOut(null);
                  setLoopSelection(false);
                }}
              >
                清空
              </Button>
            </div>
            <div className="flex flex-wrap items-center gap-1.5 pt-1 border-t border-zinc-800/80">
              <Button
                size="xs"
                variant="amber"
                disabled={!hasValidSelection}
                onClick={() => openExportAndClose('target_size', trimIn, trimOut)}
              >
                <Scissors className="h-3 w-3" />
                导出选区
              </Button>
              <Button
                size="xs"
                variant="outline"
                disabled={!hasValidSelection}
                onClick={() => openExportAndClose('gif', trimIn, trimOut)}
              >
                <Film className="h-3 w-3" />
                选区转 GIF
              </Button>
              <Button size="xs" variant="outline" onClick={handleSetCover} disabled={!ffmpegAvailable}>
                <ImageIcon className="h-3 w-3" />
                设为封面
              </Button>
              <Button size="xs" variant="outline" onClick={() => handleSnapshot(true)} disabled={!ffmpegAvailable}>
                <Camera className="h-3 w-3" />
                截图复制
              </Button>
              <Button size="xs" variant="outline" onClick={() => handleSnapshot(false)} disabled={!ffmpegAvailable}>
                <Download className="h-3 w-3" />
                存图
              </Button>
            </div>
          </div>

          {/* FFmpeg Probe Bar */}
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 rounded-md border border-zinc-800/80 bg-zinc-900/40 px-3 py-1.5 text-[11px] text-zinc-400 tabular-nums">
            <span className="font-mono text-zinc-300 truncate max-w-[260px]" title={video.fileName}>
              {video.fileName}
            </span>
            {probe?.available && (
              <>
                <span>·</span>
                <span>{probe.width}×{probe.height}</span>
                <span>·</span>
                <span>{probe.fps.toFixed(1)} FPS</span>
                <span>·</span>
                <span>{formatTimeShort(probe.durationSec || duration)}</span>
                <span>·</span>
                <span className="uppercase">{probe.videoCodec}</span>
                {probe.bitrateKbps > 0 && (
                  <>
                    <span>·</span>
                    <span>
                      {probe.bitrateKbps >= 1000
                        ? `${(probe.bitrateKbps / 1000).toFixed(2)} Mbps`
                        : `${probe.bitrateKbps} kbps`}
                    </span>
                  </>
                )}
                <span>·</span>
                <span>{probe.hasAudio ? `音频 ${probe.audioCodec}` : '无音频'}</span>
              </>
            )}
          </div>
        </div>

        {/* Right Metadata Editor Column */}
        <div className="lg:col-span-5 flex flex-col gap-3 rounded-lg border border-zinc-800 bg-zinc-900/40 p-3.5">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-zinc-200">高光标注信息</span>
            <label className="inline-flex items-center gap-1.5 text-xs text-zinc-300 cursor-pointer">
              <input
                type="checkbox"
                checked={favorite}
                onChange={(e) => setFavorite(e.target.checked)}
                className="accent-amber-500"
              />
              <Star className={`h-3.5 w-3.5 ${favorite ? 'text-amber-400 fill-amber-400' : 'text-zinc-500'}`} />
              收藏
            </label>
          </div>

          <div className="space-y-1">
            <label className="text-[11px] text-zinc-400">自定义标题 / 别名</label>
            <Input value={alias} onChange={(e) => setAlias(e.target.value)} placeholder="留空则显示原文件名" />
          </div>

          <div className="grid grid-cols-2 gap-2.5">
            <div className="space-y-1">
              <label className="text-[11px] text-zinc-400">英雄</label>
              <Select className="w-full" value={hero} onChange={(e) => setHero(e.target.value)}>
                <option value="">未指定</option>
                {heroes.map((h) => (
                  <option key={h} value={h}>{h}</option>
                ))}
              </Select>
            </div>
            <div className="space-y-1">
              <label className="text-[11px] text-zinc-400">地图</label>
              <Select className="w-full" value={map} onChange={(e) => setMap(e.target.value)}>
                <option value="">未指定</option>
                {maps.map((m) => (
                  <option key={m} value={m}>{m}</option>
                ))}
              </Select>
            </div>
          </div>

          <div className="space-y-1.5">
            <label className="text-[11px] text-zinc-400">快捷标签</label>
            <div className="flex flex-wrap gap-1.5">
              {presetTags.map((t) => {
                const active = tags.includes(t);
                return (
                  <button
                    key={t}
                    type="button"
                    onClick={() => togglePresetTag(t)}
                    className={`rounded-md border px-2 py-0.5 text-[11px] transition-colors cursor-pointer ${
                      active
                        ? 'border-amber-500/50 bg-amber-500/15 text-amber-300'
                        : 'border-zinc-800 bg-zinc-950 text-zinc-400 hover:text-zinc-200'
                    }`}
                  >
                    {t}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="space-y-1">
            <label className="text-[11px] text-zinc-400">自定义标签（逗号分隔）</label>
            <Input value={customTags} onChange={(e) => setCustomTags(e.target.value)} placeholder="如：五杀, 残局, 逆转" />
          </div>

          <div className="space-y-1 flex-1">
            <label className="text-[11px] text-zinc-400">备注</label>
            <textarea
              rows={4}
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="记录当时战况、对局分差或配音想法..."
              className="w-full rounded-md border border-zinc-800 bg-zinc-950 px-2.5 py-2 text-xs text-zinc-100 placeholder:text-zinc-500 focus:outline-none focus:border-amber-500/70"
            />
          </div>

          <div className="flex flex-wrap items-center gap-1.5 pt-2 border-t border-zinc-800/80">
            <Button size="xs" variant="amber" onClick={saveMetadata} disabled={saving}>
              {saving ? <Loader2 className="h-3 w-3 animate-spin" /> : <Save className="h-3 w-3" />}
              保存标注
            </Button>
            <Button size="xs" variant="outline" onClick={() => openExportAndClose('target_size', null, null)}>
              <Download className="h-3 w-3" />
              压制导出
            </Button>
            <Button size="xs" variant="outline" onClick={() => openExportAndClose('target_size', currentTime, duration)}>
              <Scissors className="h-3 w-3" />
              从此处裁剪
            </Button>
            <Button size="xs" variant="ghost" onClick={handleCopyCaption}>
              <ClipboardCopy className="h-3 w-3" />
              复制文案
            </Button>
            <Button size="xs" variant="danger" className="ml-auto" onClick={handleDelete}>
              <Trash2 className="h-3 w-3" />
              移入回收站
            </Button>
          </div>
        </div>
      </div>
    </Dialog>
  );
}
