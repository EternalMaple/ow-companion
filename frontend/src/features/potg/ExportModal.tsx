import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Download,
  FolderOpen,
  ClipboardCopy,
  AlertTriangle,
  Loader2,
  XCircle,
  CheckCircle2,
  Film,
  Sparkles,
  Save,
} from 'lucide-react';
import { Dialog } from '@/components/ui/dialog';
import { Button, Input, Select, Progress } from '@/components/ui/primitives';
import { useToast } from '@/components/ui/toast';
import { apiGet, apiPost, mediaExportPreviewUrl } from '@/lib/api';
import { formatBytes, getVideoDisplayTitle, getVideoHero, getVideoMap } from '@/lib/utils';
import type { AppSettings, AutoCutResult, ExportJobStatus, ExportRequest, VideoItem } from '@/types/api';

export interface ExportModalProps {
  open: boolean;
  onClose: () => void;
  videos: VideoItem[];
  settings: AppSettings | null;
  ffmpegAvailable: boolean;
  initialMode?: ExportRequest['mode'];
  initialTrimStart?: number | null;
  initialTrimEnd?: number | null;
  onOpenFfmpegDialog: () => void;
  onSettingsSaved?: () => Promise<void>;
}

const EXPORT_MODES: Array<{ value: ExportRequest['mode']; label: string; desc: string }> = [
  { value: 'target_size', label: '目标体积 MB', desc: '按目标文件大小自动计算码率' },
  { value: 'wechat', label: '微信 / QQ (≤10MB)', desc: '快速压制适配即时通讯发送' },
  { value: 'bilibili', label: 'B站高清', desc: '高码率保留细节，适合投稿' },
  { value: 'gif', label: 'GIF 动图', desc: '适合表情包与短片段预览' },
  { value: 'custom', label: '自定义参数', desc: '自由调整分辨率、帧率与 CRF' },
  { value: 'copy', label: '无损快速复制', desc: '不重编码，仅重命名或复制' },
];

const QUICK_TEMPLATES: Array<{ label: string; tpl: string }> = [
  { label: '英雄_地图_日期', tpl: '{hero}_{map}_{date}' },
  { label: '日期_英雄_标题', tpl: '{date}_{hero}_{alias}' },
  { label: '英雄_标签_日期', tpl: '{hero}_{tags}_{date}' },
  { label: '保留原文件名', tpl: '{orig}' },
];

function sanitizeFileName(name: string): string {
  return name
    .replace(/[\\/:*?"<>|]+/g, '_')
    .replace(/\s+/g, '_')
    .replace(/_+/g, '_')
    .replace(/^_+|_+$/g, '');
}

function applyTemplate(tpl: string, v: VideoItem): string {
  const hero = getVideoHero(v) || 'Highlight';
  const map = getVideoMap(v) || '';
  const date = (v.detectedDate || (v.capturedAt || v.lastModified || '').slice(0, 10)).replace(/-/g, '');
  const alias = v.metadata?.alias?.trim() || '';
  const tags = (v.metadata?.tags || []).slice(0, 2).join('_');
  const orig = v.fileName.replace(/\.(mp4|webm|mov|mkv)$/i, '');
  const raw = (tpl || '{hero}_{map}_{date}')
    .replace(/\{hero\}/gi, hero)
    .replace(/\{map\}/gi, map)
    .replace(/\{date\}/gi, date)
    .replace(/\{alias\}/gi, alias || hero)
    .replace(/\{tags\}/gi, tags)
    .replace(/\{orig\}/gi, orig);
  return sanitizeFileName(raw) || sanitizeFileName(orig) || 'OW_Highlight';
}

function readStored<T extends string>(key: string, fallback: T): T {
  try {
    const val = localStorage.getItem(key);
    return (val as T) || fallback;
  } catch {
    return fallback;
  }
}

export function ExportModal({
  open,
  onClose,
  videos,
  settings,
  ffmpegAvailable,
  initialMode = 'target_size',
  initialTrimStart = null,
  initialTrimEnd = null,
  onOpenFfmpegDialog,
  onSettingsSaved,
}: ExportModalProps) {
  const { toast } = useToast();
  const isBatch = videos.length > 1;
  const firstVideo = videos[0];
  const hasManualTrim = (initialTrimStart != null && initialTrimStart > 0) || (initialTrimEnd != null && initialTrimEnd > 0);

  const [mode, setMode] = useState<ExportRequest['mode']>(initialMode);
  const [targetSizeMb, setTargetSizeMb] = useState<number>(24);
  const [gifQuality, setGifQuality] = useState<'fast' | 'balanced' | 'hd'>('balanced');
  const [customResolution, setCustomResolution] = useState('1080');
  const [customFps, setCustomFps] = useState('60');
  const [customCrf, setCustomCrf] = useState(23);
  const [speed, setSpeed] = useState(1);
  const [audioMode, setAudioMode] = useState<'keep' | 'mute' | 'normalize'>(() =>
    readStored('ow_exp_audio_mode', 'keep'),
  );
  const [vertical9x16, setVertical9x16] = useState(false);
  const [verticalStyle, setVerticalStyle] = useState<'blur_bg' | 'center_crop'>('blur_bg');
  const [blurTopAuthor, setBlurTopAuthor] = useState(false);
  const [blurBottomBattleTag, setBlurBottomBattleTag] = useState(false);

  const [trimIntro, setTrimIntro] = useState(false);
  const [introSec, setIntroSec] = useState(4);
  const [trimOutro, setTrimOutro] = useState(false);
  const [outroMode, setOutroMode] = useState<'keep_logo' | 'full'>('keep_logo');
  const [outroKeepLogoSec, setOutroKeepLogoSec] = useState(2.2);
  const [outroFullSec, setOutroFullSec] = useState(4.2);
  const [trimStart, setTrimStart] = useState<string>('');
  const [trimEnd, setTrimEnd] = useState<string>('');
  const [autoCutting, setAutoCutting] = useState(false);

  const [outputToClipboard, setOutputToClipboard] = useState<boolean>(
    () => readStored<string>('ow_exp_dest', 'clipboard') !== 'folder',
  );
  const [outputDir, setOutputDir] = useState('');
  const [namingTemplate, setNamingTemplate] = useState('{hero}_{map}_{date}');
  const [outputName, setOutputName] = useState('');
  const [overwrite, setOverwrite] = useState(false);

  const [running, setRunning] = useState(false);
  const [jobs, setJobs] = useState<ExportJobStatus[]>([]);
  const [activeIdx, setActiveIdx] = useState(0);
  const [clipboardFailedIds, setClipboardFailedIds] = useState<string[]>([]);
  const pollRef = useRef<number | null>(null);
  const activeJobIdRef = useRef<string>('');
  const cancelQueueRef = useRef<boolean>(false);
  const completedJobIdsRef = useRef<string[]>([]);

  useEffect(() => {
    if (!open) {
      if (pollRef.current) window.clearTimeout(pollRef.current);
      activeJobIdRef.current = '';
      cancelQueueRef.current = true;
      return;
    }
    const nextMode = !ffmpegAvailable ? 'copy' : initialMode || 'target_size';
    setMode(nextMode);
    setTargetSizeMb(24);
    setCustomResolution('1080');
    setCustomFps('60');
    setSpeed(1);
    setOutputDir(settings?.defaultExportDir || '');
    const tpl = settings?.namingTemplate || '{hero}_{map}_{date}';
    setNamingTemplate(tpl);
    setOverwrite(false);
    setClipboardFailedIds([]);
    cancelQueueRef.current = false;
    completedJobIdsRef.current = [];
    activeJobIdRef.current = '';

    if (hasManualTrim) {
      setTrimStart(initialTrimStart != null && initialTrimStart > 0 ? initialTrimStart.toFixed(1) : '');
      setTrimEnd(initialTrimEnd != null && initialTrimEnd > 0 ? initialTrimEnd.toFixed(1) : '');
      setTrimIntro(false);
      setTrimOutro(false);
    } else {
      setTrimStart('');
      setTrimEnd('');
      setTrimIntro(settings?.defaultTrimIntro ?? false);
      setTrimOutro(settings?.defaultTrimOutro ?? false);
    }
    setIntroSec(settings?.defaultIntroSec ?? 4);
    setOutroMode(settings?.defaultOutroMode === 'full' ? 'full' : 'keep_logo');
    setOutroKeepLogoSec(settings?.defaultOutroKeepLogoSec ?? 2.2);
    setOutroFullSec(settings?.defaultOutroFullSec ?? 4.2);

    if (firstVideo && !isBatch) {
      setOutputName(applyTemplate(tpl, firstVideo));
    } else {
      setOutputName('');
    }
    setJobs([]);
    setActiveIdx(0);
    setRunning(false);
  }, [open, initialMode, initialTrimStart, initialTrimEnd, hasManualTrim, settings, firstVideo, isBatch, ffmpegAvailable]);

  useEffect(() => {
    try {
      localStorage.setItem('ow_exp_audio_mode', audioMode);
    } catch {
      // ignore
    }
  }, [audioMode]);

  useEffect(() => {
    try {
      localStorage.setItem('ow_exp_dest', outputToClipboard ? 'clipboard' : 'folder');
    } catch {
      // ignore
    }
  }, [outputToClipboard]);

  useEffect(() => {
    return () => {
      if (pollRef.current) window.clearTimeout(pollRef.current);
      activeJobIdRef.current = '';
      cancelQueueRef.current = true;
    };
  }, []);

  const needsFfmpeg = mode !== 'copy' && !ffmpegAvailable;
  const activeJob = jobs[activeIdx] || null;
  const completedJobs = jobs.filter((j) => j.state === 'completed');
  const allCompleted = jobs.length === videos.length && jobs.length > 0 && jobs.every((j) => j.state === 'completed');

  const estimatedBitrate = useMemo(() => {
    if (mode !== 'target_size' || !firstVideo) return null;
    const rawDur = firstVideo.durationSec > 0 ? firstVideo.durationSec : 18;
    const ts = trimStart.trim() ? Number(trimStart) : null;
    const te = trimEnd.trim() ? Number(trimEnd) : null;
    let effDur = rawDur;
    if (ts != null && te != null && te > ts) effDur = te - ts;
    else {
      const cutIn = trimIntro ? introSec : 0;
      const cutOut = trimOutro ? (outroMode === 'full' ? outroFullSec : outroKeepLogoSec) : 0;
      effDur = Math.max(1, rawDur - cutIn - cutOut);
    }
    effDur = Math.max(0.5, effDur / Math.max(0.25, speed));
    const totalKbps = (targetSizeMb * 8192) / effDur;
    const audioKbps = audioMode === 'mute' ? 0 : 128;
    const videoKbps = Math.max(100, Math.round(totalKbps - audioKbps));
    return { videoKbps, effDur, isLow: videoKbps < 1200 };
  }, [mode, firstVideo, targetSizeMb, trimStart, trimEnd, trimIntro, introSec, trimOutro, outroMode, outroKeepLogoSec, outroFullSec, speed, audioMode]);

  const ext = mode === 'gif' ? '.gif' : '.mp4';
  const previewFileName = useMemo(() => {
    if (isBatch) {
      return firstVideo ? `${applyTemplate(namingTemplate, firstVideo)}${ext} 等 ${videos.length} 个文件` : '';
    }
    const base = sanitizeFileName(outputName.trim()) || (firstVideo ? applyTemplate(namingTemplate, firstVideo) : 'OW_Highlight');
    return `${base}${ext}`;
  }, [isBatch, firstVideo, namingTemplate, outputName, videos.length, ext]);

  const applyQuickSize = (mb: number) => {
    setTargetSizeMb(mb);
    if (mb <= 10) {
      setCustomResolution('720');
      setCustomFps('30');
    } else {
      setCustomResolution('1080');
      setCustomFps('60');
    }
  };

  const handlePickFolder = async () => {
    try {
      const res = await apiPost<{ path: string }>('/api/dialog/pick-folder', { initialDir: outputDir });
      if (res?.path) {
        setOutputDir(res.path);
        setOutputToClipboard(false);
      }
    } catch (err: any) {
      toast(err?.message || '选择目录失败', 'error');
    }
  };

  const handleAutoCut = async () => {
    if (!firstVideo || isBatch) return;
    setAutoCutting(true);
    try {
      const res = await apiPost<AutoCutResult>('/api/auto-cut', { videoId: firstVideo.id });
      setTrimIntro(true);
      setIntroSec(Number(res.introEndSec.toFixed(1)));
      setTrimOutro(true);
      setOutroKeepLogoSec(Number(res.outroKeepLogoTrimSec.toFixed(1)));
      setOutroFullSec(Number(res.outroFullTrimSec.toFixed(1)));
      setTrimStart('');
      setTrimEnd('');
      toast(res.message || '已自动识别片头片尾切点', 'success');
    } catch (err: any) {
      toast(err?.message || '自动切点识别失败', 'error');
    } finally {
      setAutoCutting(false);
    }
  };

  const handleSaveDefaultTrim = async () => {
    if (!settings) return;
    try {
      await apiPost('/api/settings', {
        ...settings,
        defaultTrimIntro: trimIntro,
        defaultIntroSec: introSec,
        defaultTrimOutro: trimOutro,
        defaultOutroMode: outroMode,
        defaultOutroKeepLogoSec: outroKeepLogoSec,
        defaultOutroFullSec: outroFullSec,
      });
      toast('已保存为默认片头片尾裁剪设置', 'success');
      await onSettingsSaved?.();
    } catch (err: any) {
      toast(err?.message || '保存默认裁剪失败', 'error');
    }
  };

  const flushBatchClipboard = async (jobIds: string[]) => {
    if (!outputToClipboard || jobIds.length === 0) return;
    try {
      await apiPost('/api/export/copy-clipboard', { jobIds });
      setClipboardFailedIds([]);
      toast(`已将 ${jobIds.length} 个导出文件复制到剪贴板`, 'success');
    } catch (err: any) {
      setClipboardFailedIds(jobIds);
      toast(err?.message || '批量复制到剪贴板失败，可点击重试按钮', 'error');
    }
  };

  const pollJob = (jobId: string, index: number, onDone: (finalJob: ExportJobStatus) => void) => {
    activeJobIdRef.current = jobId;
    let retries = 0;
    const tick = async () => {
      if (activeJobIdRef.current !== jobId) return;
      try {
        const st = await apiGet<ExportJobStatus>(`/api/export/status?jobId=${encodeURIComponent(jobId)}`);
        if (activeJobIdRef.current !== jobId) return;
        retries = 0;
        setJobs((prev) => {
          const next = [...prev];
          next[index] = st;
          return next;
        });
        if (st.state === 'running') {
          pollRef.current = window.setTimeout(tick, 350);
        } else {
          onDone(st);
        }
      } catch {
        if (activeJobIdRef.current !== jobId) return;
        retries++;
        if (retries <= 3) {
          pollRef.current = window.setTimeout(tick, 700);
        } else {
          onDone({
            jobId,
            state: 'failed',
            progressPercent: 0,
            message: '查询任务状态失败',
            outputPath: '',
            sourceSizeBytes: 0,
            outputSizeBytes: 0,
            copiedToClipboard: false,
            isTempClipboardFile: false,
          });
        }
      }
    };
    tick();
  };

  const startNext = async (index: number, currentJobs: ExportJobStatus[]) => {
    if (cancelQueueRef.current || index >= videos.length) {
      setRunning(false);
      const doneIds = completedJobIdsRef.current;
      if (isBatch && outputToClipboard && doneIds.length > 0) {
        await flushBatchClipboard(doneIds);
      } else if (!cancelQueueRef.current && doneIds.length > 0) {
        toast(isBatch ? `批量导出完成（共 ${doneIds.length} 个）` : '导出完成', 'success');
      }
      return;
    }

    setActiveIdx(index);
    const v = videos[index];
    const isCopy = mode === 'copy';
    const isGif = mode === 'gif';
    const ts = !isCopy && trimStart.trim() ? Number(trimStart) : null;
    const te = !isCopy && trimEnd.trim() ? Number(trimEnd) : null;
    const effectiveTrimStart =
      ts != null && Number.isFinite(ts) && ts >= 0
        ? ts
        : !isCopy && !isBatch && trimIntro && introSec > 0
          ? introSec
          : !isCopy && isBatch && trimIntro && introSec > 0
            ? introSec
            : null;
    const outroVal = outroMode === 'full' ? outroFullSec : outroKeepLogoSec;
    const effectiveTrimOutro =
      !isCopy && te == null && trimOutro && outroVal > 0 ? outroVal : null;

    const req: ExportRequest = {
      videoId: v.id,
      mode,
      outputToClipboard,
      deferClipboard: isBatch && outputToClipboard,
      outputDir: outputToClipboard ? '' : outputDir,
      outputName: isBatch
        ? applyTemplate(namingTemplate, v)
        : sanitizeFileName(outputName.trim()) || applyTemplate(namingTemplate, v),
      overwrite,
      customResolution,
      customFps,
      customCrf,
      targetSizeMb: mode === 'target_size' ? targetSizeMb : null,
      vertical9x16: isGif || isCopy ? false : vertical9x16,
      verticalStyle,
      blurTopAuthor: isGif || isCopy ? false : blurTopAuthor,
      blurBottomBattleTag: isGif || isCopy ? false : blurBottomBattleTag,
      gifQuality,
      trimStartSec: effectiveTrimStart,
      trimEndSec: !isCopy && te != null && Number.isFinite(te) && te > 0 ? te : null,
      trimOutroSec: effectiveTrimOutro,
      audioMode: isGif || isCopy ? 'keep' : audioMode,
      speed: isCopy ? 1 : speed,
    };

    try {
      const started = await apiPost<ExportJobStatus>('/api/export', req);
      const updated = [...currentJobs];
      updated[index] = started;
      setJobs(updated);
      pollJob(started.jobId, index, (finalJob) => {
        const nextJobs = updated.map((j, i) => (i === index ? finalJob : j));
        setJobs(nextJobs);
        if (finalJob.state === 'completed') {
          completedJobIdsRef.current = [...completedJobIdsRef.current, finalJob.jobId];
          startNext(index + 1, nextJobs);
        } else {
          if (finalJob.state === 'failed') {
            toast(finalJob.message || '导出失败', 'error');
          }
          if (isBatch && outputToClipboard && completedJobIdsRef.current.length > 0) {
            flushBatchClipboard(completedJobIdsRef.current);
          }
          setRunning(false);
        }
      });
    } catch (err: any) {
      toast(err?.message || '启动导出任务失败', 'error');
      if (isBatch && outputToClipboard && completedJobIdsRef.current.length > 0) {
        await flushBatchClipboard(completedJobIdsRef.current);
      }
      setRunning(false);
    }
  };

  const handleStart = () => {
    if (videos.length === 0 || needsFfmpeg) return;
    cancelQueueRef.current = false;
    completedJobIdsRef.current = [];
    setClipboardFailedIds([]);
    setRunning(true);
    setJobs([]);
    startNext(0, []);
  };

  const handleCancel = async () => {
    cancelQueueRef.current = true;
    if (!activeJob) {
      setRunning(false);
      return;
    }
    try {
      await apiPost(`/api/export/cancel?jobId=${encodeURIComponent(activeJob.jobId)}`, {});
      toast('已取消当前任务与后续队列', 'info');
    } catch (err: any) {
      toast(err?.message || '取消失败', 'error');
    }
  };

  const handleCopySingleOrBatch = async () => {
    if (clipboardFailedIds.length > 0) {
      await flushBatchClipboard(clipboardFailedIds);
      return;
    }
    if (activeJob?.isTempClipboardFile || (isBatch && outputToClipboard)) {
      const ids = completedJobs.map((j) => j.jobId);
      if (ids.length === 0) return;
      await flushBatchClipboard(ids);
      return;
    }
    if (activeJob?.outputPath) {
      try {
        await apiPost('/api/files/copy-clipboard', { path: activeJob.outputPath });
        toast('已复制输出文件到剪贴板', 'success');
      } catch (err: any) {
        toast(err?.message || '复制失败', 'error');
      }
    }
  };

  const handleReveal = async () => {
    const target = activeJob?.outputPath;
    if (!target) return;
    try {
      await apiPost('/api/files/reveal', { path: target });
    } catch (err: any) {
      toast(err?.message || '打开文件夹失败', 'error');
    }
  };

  const sizeRatioText = (src: number, out: number) => {
    if (src <= 0 || out <= 0) return '';
    const pct = Math.round((1 - out / src) * 100);
    if (pct >= 0) return `（省 ${pct}%）`;
    return `（体积增加 +${Math.abs(pct)}%）`;
  };

  return (
    <Dialog
      open={open}
      onClose={onClose}
      maxWidth="max-w-2xl"
      title={
        <div className="flex items-center gap-2">
          <Sparkles className="h-4 w-4 text-amber-400" />
          <span>{isBatch ? `批量压制导出 (${videos.length} 条)` : '压制与导出视频'}</span>
        </div>
      }
      description={!isBatch && firstVideo ? getVideoDisplayTitle(firstVideo) : `已选中 ${videos.length} 个高光片段`}
      footer={
        <>
          {running ? (
            <Button variant="danger" onClick={handleCancel}>
              <XCircle className="h-3.5 w-3.5" />
              取消导出与队列
            </Button>
          ) : (
            <>
              <Button variant="outline" onClick={onClose}>
                关闭
              </Button>
              <Button variant="amber" onClick={handleStart} disabled={needsFfmpeg || videos.length === 0}>
                <Download className="h-3.5 w-3.5" />
                {isBatch ? '开始批量导出' : '开始导出'}
              </Button>
            </>
          )}
        </>
      }
    >
      <div className="space-y-4">
        {needsFfmpeg && (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-500/35 bg-amber-500/10 p-3 text-xs text-amber-200">
            <div className="flex items-center gap-2">
              <AlertTriangle className="h-4 w-4 text-amber-400 shrink-0" />
              <span>当前未检测到 FFmpeg，仅支持“无损快速复制”。配置后解锁全部压制功能。</span>
            </div>
            <Button size="xs" variant="amber" onClick={onOpenFfmpegDialog}>
              <Film className="h-3 w-3" />
              立即配置
            </Button>
          </div>
        )}

        <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
          {EXPORT_MODES.map((m) => {
            const active = mode === m.value;
            return (
              <button
                key={m.value}
                type="button"
                onClick={() => setMode(m.value)}
                className={`rounded-lg border p-2.5 text-left transition-colors cursor-pointer ${
                  active
                    ? 'border-amber-500/50 bg-amber-500/10 text-zinc-100'
                    : 'border-zinc-800 bg-zinc-900/50 text-zinc-300 hover:border-zinc-700'
                }`}
              >
                <div className="text-xs font-medium">{m.label}</div>
                <div className="text-[10px] text-zinc-400 mt-0.5 leading-snug">{m.desc}</div>
              </button>
            );
          })}
        </div>

        {mode === 'target_size' && (
          <div className="rounded-lg border border-zinc-800 bg-zinc-900/40 px-3 py-2.5 space-y-2 text-xs">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-zinc-300 shrink-0">目标体积 (MB)</span>
              <Input
                type="number"
                min={1}
                max={500}
                step="0.1"
                className="w-24"
                value={targetSizeMb}
                onChange={(e) => setTargetSizeMb(Math.max(1, Number(e.target.value) || 24))}
              />
              {[24, 9.5, 4.8].map((mb) => (
                <Button
                  key={mb}
                  size="xs"
                  variant={Math.abs(targetSizeMb - mb) < 0.05 ? 'amber' : 'outline'}
                  onClick={() => applyQuickSize(mb)}
                >
                  {mb} MB
                </Button>
              ))}
            </div>
            {estimatedBitrate && (
              <div className={`text-[11px] tabular-nums ${estimatedBitrate.isLow ? 'text-amber-300' : 'text-zinc-400'}`}>
                预计视频码率：<strong>{estimatedBitrate.videoKbps} kbps</strong>（成片约 {estimatedBitrate.effDur.toFixed(1)}s）
                {estimatedBitrate.isLow && ' · 码率偏低，建议切换 720p30 或缩短时长'}
              </div>
            )}
          </div>
        )}

        {mode === 'gif' && (
          <div className="flex items-center gap-3 rounded-lg border border-zinc-800 bg-zinc-900/40 px-3 py-2.5 text-xs">
            <span className="text-zinc-300 shrink-0">GIF 画质</span>
            <Select value={gifQuality} onChange={(e) => setGifQuality(e.target.value as any)}>
              <option value="fast">快速预览</option>
              <option value="balanced">均衡推荐</option>
              <option value="hd">高清调色板</option>
            </Select>
          </div>
        )}

        {(mode === 'target_size' || mode === 'custom') && (
          <div className={`grid gap-2.5 rounded-lg border border-zinc-800 bg-zinc-900/40 p-3 text-xs ${mode === 'custom' ? 'grid-cols-3' : 'grid-cols-2'}`}>
            <div className="space-y-1">
              <label className="text-[11px] text-zinc-400">分辨率</label>
              <Select className="w-full" value={customResolution} onChange={(e) => setCustomResolution(e.target.value)}>
                <option value="orig">原始</option>
                <option value="1080">1080p</option>
                <option value="720">720p</option>
                <option value="540">540p</option>
              </Select>
            </div>
            <div className="space-y-1">
              <label className="text-[11px] text-zinc-400">帧率</label>
              <Select className="w-full" value={customFps} onChange={(e) => setCustomFps(e.target.value)}>
                <option value="orig">原始</option>
                <option value="60">60fps</option>
                <option value="30">30fps</option>
              </Select>
            </div>
            {mode === 'custom' && (
              <div className="space-y-1">
                <label className="text-[11px] text-zinc-400">CRF (14–36)</label>
                <Input
                  type="number"
                  min={14}
                  max={36}
                  value={customCrf}
                  onChange={(e) => setCustomCrf(Math.min(36, Math.max(14, Number(e.target.value) || 23)))}
                />
              </div>
            )}
          </div>
        )}

        {mode !== 'copy' && (
          <div className={`grid gap-2.5 text-xs ${mode === 'gif' ? 'grid-cols-1 sm:grid-cols-2' : 'grid-cols-2 sm:grid-cols-3'}`}>
            <div className="space-y-1">
              <label className="text-[11px] text-zinc-400">倍速</label>
              <Select className="w-full" value={String(speed)} onChange={(e) => setSpeed(Number(e.target.value))}>
                <option value="0.5">0.5x 慢放</option>
                <option value="0.75">0.75x</option>
                <option value="1">1.0x 原速</option>
                <option value="1.25">1.25x</option>
                <option value="1.5">1.5x 加速</option>
                <option value="2">2.0x 快进</option>
              </Select>
            </div>
            {mode !== 'gif' && (
              <>
                <div className="space-y-1">
                  <label className="text-[11px] text-zinc-400">音频处理</label>
                  <Select className="w-full" value={audioMode} onChange={(e) => setAudioMode(e.target.value as any)}>
                    <option value="keep">保留原音</option>
                    <option value="normalize">响度标准化</option>
                    <option value="mute">静音</option>
                  </Select>
                </div>
                <div className="space-y-1">
                  <label className="text-[11px] text-zinc-400">9:16 竖屏风格</label>
                  <Select
                    className="w-full"
                    disabled={!vertical9x16}
                    value={verticalStyle}
                    onChange={(e) => setVerticalStyle(e.target.value as any)}
                  >
                    <option value="blur_bg">模糊背景填充</option>
                    <option value="center_crop">居中裁切</option>
                  </Select>
                </div>
              </>
            )}
          </div>
        )}

        {mode !== 'copy' && mode !== 'gif' && (
          <div className="flex flex-wrap gap-4 text-xs text-zinc-300">
            <label className="inline-flex items-center gap-1.5 cursor-pointer">
              <input type="checkbox" checked={vertical9x16} onChange={(e) => setVertical9x16(e.target.checked)} className="accent-amber-500" />
              导出 9:16 竖屏
            </label>
            <label className="inline-flex items-center gap-1.5 cursor-pointer">
              <input type="checkbox" checked={blurTopAuthor} onChange={(e) => setBlurTopAuthor(e.target.checked)} className="accent-amber-500" />
              隐私打码：顶部作者名
            </label>
            <label className="inline-flex items-center gap-1.5 cursor-pointer">
              <input type="checkbox" checked={blurBottomBattleTag} onChange={(e) => setBlurBottomBattleTag(e.target.checked)} className="accent-amber-500" />
              隐私打码：底部战网 ID
            </label>
          </div>
        )}

        {mode !== 'copy' && (
          <div className="rounded-lg border border-zinc-800 bg-zinc-900/40 p-3 space-y-2.5 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-medium text-zinc-200">
                片头片尾与选区裁剪
                {hasManualTrim && <span className="ml-1.5 text-[10px] text-amber-300">（已从播放器带入 A/B 选区）</span>}
              </span>
              <div className="flex items-center gap-1.5">
                {!isBatch && (
                  <Button size="xs" variant="outline" onClick={handleAutoCut} disabled={autoCutting || !ffmpegAvailable}>
                    {autoCutting ? <Loader2 className="h-3 w-3 animate-spin" /> : <Sparkles className="h-3 w-3 text-amber-400" />}
                    自动切点
                  </Button>
                )}
                <Button size="xs" variant="ghost" onClick={handleSaveDefaultTrim}>
                  <Save className="h-3 w-3" />
                  保存为默认裁剪
                </Button>
              </div>
            </div>

            {!isBatch && (
              <div className="grid grid-cols-2 gap-2.5">
                <div className="space-y-1">
                  <label className="text-[11px] text-zinc-400">手动入点 (秒，覆盖默认片头)</label>
                  <Input type="number" step="0.1" placeholder="留空按下方默认设置" value={trimStart} onChange={(e) => setTrimStart(e.target.value)} />
                </div>
                <div className="space-y-1">
                  <label className="text-[11px] text-zinc-400">手动出点 (秒，覆盖默认片尾)</label>
                  <Input type="number" step="0.1" placeholder="留空按下方默认设置" value={trimEnd} onChange={(e) => setTrimEnd(e.target.value)} />
                </div>
              </div>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 text-zinc-300">
              <label className="flex items-center justify-between gap-2 rounded-md border border-zinc-800 bg-zinc-950/60 px-2.5 py-1.5">
                <span className="inline-flex items-center gap-2 cursor-pointer">
                  <input type="checkbox" checked={trimIntro} onChange={(e) => setTrimIntro(e.target.checked)} className="accent-amber-500" />
                  去片头 (秒)
                </span>
                <Input type="number" step="0.1" className="h-6 w-16 text-center text-[11px]" value={introSec} onChange={(e) => setIntroSec(Number(e.target.value) || 0)} />
              </label>
              <div className="flex items-center justify-between gap-2 rounded-md border border-zinc-800 bg-zinc-950/60 px-2.5 py-1.5">
                <label className="inline-flex items-center gap-1.5 cursor-pointer shrink-0">
                  <input type="checkbox" checked={trimOutro} onChange={(e) => setTrimOutro(e.target.checked)} className="accent-amber-500" />
                  去片尾
                </label>
                <Select className="h-6 text-[10px]" value={outroMode} onChange={(e) => setOutroMode(e.target.value as any)}>
                  <option value="keep_logo">留Logo</option>
                  <option value="full">全切</option>
                </Select>
                <Input
                  type="number"
                  step="0.1"
                  className="h-6 w-14 text-center text-[11px]"
                  value={outroMode === 'full' ? outroFullSec : outroKeepLogoSec}
                  onChange={(e) => {
                    const val = Number(e.target.value) || 0;
                    if (outroMode === 'full') setOutroFullSec(val);
                    else setOutroKeepLogoSec(val);
                  }}
                />
              </div>
            </div>
          </div>
        )}

        <div className="rounded-lg border border-zinc-800 bg-zinc-900/40 p-3 space-y-2.5 text-xs">
          <div className="flex flex-wrap gap-4">
            <label className="inline-flex items-center gap-1.5 cursor-pointer">
              <input type="radio" checked={outputToClipboard} onChange={() => setOutputToClipboard(true)} className="accent-amber-500" />
              输出到系统剪贴板（直接粘贴发送）
            </label>
            <label className="inline-flex items-center gap-1.5 cursor-pointer">
              <input type="radio" checked={!outputToClipboard} onChange={() => setOutputToClipboard(false)} className="accent-amber-500" />
              保存到指定文件夹
            </label>
          </div>
          {!outputToClipboard && (
            <>
              <div className="flex gap-2">
                <Input value={outputDir} onChange={(e) => setOutputDir(e.target.value)} placeholder="选择输出目录" />
                <Button variant="outline" onClick={handlePickFolder}>
                  <FolderOpen className="h-3.5 w-3.5" />
                  浏览
                </Button>
              </div>
              <label className="inline-flex items-center gap-2 text-[11px] text-zinc-400 cursor-pointer">
                <input type="checkbox" checked={overwrite} onChange={(e) => setOverwrite(e.target.checked)} className="accent-amber-500" />
                允许覆盖同名文件（默认自动加序号避免覆盖）
              </label>
            </>
          )}
          <div className="space-y-1.5">
            <div className="flex flex-wrap items-center justify-between gap-1">
              <label className="text-[11px] text-zinc-400">命名模板（支持 {'{hero}/{map}/{date}/{alias}/{tags}/{orig}'}）</label>
              <div className="flex flex-wrap gap-1">
                {QUICK_TEMPLATES.map((q) => (
                  <button
                    key={q.tpl}
                    type="button"
                    onClick={() => {
                      setNamingTemplate(q.tpl);
                      if (!isBatch && firstVideo) setOutputName(applyTemplate(q.tpl, firstVideo));
                    }}
                    className="rounded border border-zinc-800 bg-zinc-950 px-1.5 py-0.5 text-[10px] text-zinc-400 hover:text-amber-300 hover:border-amber-500/40 cursor-pointer"
                  >
                    {q.label}
                  </button>
                ))}
              </div>
            </div>
            {isBatch ? (
              <Input value={namingTemplate} onChange={(e) => setNamingTemplate(e.target.value)} />
            ) : (
              <Input value={outputName} onChange={(e) => setOutputName(e.target.value)} />
            )}
            <div className="text-[11px] text-zinc-500 truncate">
              预览文件名：<span className="font-mono text-zinc-300">{previewFileName}</span>
            </div>
          </div>
        </div>

        {activeJob && (
          <div className="rounded-lg border border-zinc-800 bg-zinc-900/60 p-3.5 space-y-2.5">
            <div className="flex items-center justify-between text-xs">
              <span className="flex items-center gap-1.5 font-medium text-zinc-100">
                {activeJob.state === 'running' && <Loader2 className="h-3.5 w-3.5 animate-spin text-amber-400" />}
                {activeJob.state === 'completed' && <CheckCircle2 className="h-3.5 w-3.5 text-emerald-400" />}
                {activeJob.state === 'failed' && <AlertTriangle className="h-3.5 w-3.5 text-rose-400" />}
                {isBatch ? `[${activeIdx + 1}/${videos.length}] ` : ''}
                {activeJob.message || (activeJob.state === 'completed' ? '导出完成' : '处理中...')}
              </span>
              <span className="tabular-nums text-amber-300">{Math.round(activeJob.progressPercent)}%</span>
            </div>
            <Progress value={activeJob.progressPercent} />
            {activeJob.state === 'completed' && (
              <div className="space-y-2.5 pt-1">
                <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-zinc-400 tabular-nums">
                  <span>
                    原始 {formatBytes(activeJob.sourceSizeBytes)} → 输出{' '}
                    <span className="text-emerald-300 font-medium">{formatBytes(activeJob.outputSizeBytes)}</span>
                    {sizeRatioText(activeJob.sourceSizeBytes, activeJob.outputSizeBytes)}
                  </span>
                  <div className="flex gap-1.5">
                    {(activeJob.isTempClipboardFile || activeJob.outputPath || clipboardFailedIds.length > 0) && (
                      <Button size="xs" variant={clipboardFailedIds.length > 0 ? 'amber' : 'outline'} onClick={handleCopySingleOrBatch}>
                        <ClipboardCopy className="h-3 w-3" />
                        {clipboardFailedIds.length > 0 ? '重试复制到剪贴板' : '复制文件到剪贴板'}
                      </Button>
                    )}
                    {activeJob.outputPath && (
                      <Button size="xs" variant="outline" onClick={handleReveal}>
                        <FolderOpen className="h-3 w-3" />
                        打开所在文件夹
                      </Button>
                    )}
                  </div>
                </div>
                {!isBatch &&
                  (mode === 'gif' ? (
                    <img
                      src={mediaExportPreviewUrl(activeJob.jobId)}
                      alt="GIF 预览"
                      className="max-h-56 mx-auto rounded-md border border-zinc-800 bg-black"
                    />
                  ) : (
                    <video
                      src={mediaExportPreviewUrl(activeJob.jobId)}
                      controls
                      loop
                      className="w-full max-h-56 rounded-md border border-zinc-800 bg-black"
                    />
                  ))}
              </div>
            )}
            {allCompleted && isBatch && (
              <div className="text-[11px] text-emerald-300">全部 {completedJobs.length} 个视频已导出完成。</div>
            )}
          </div>
        )}
      </div>
    </Dialog>
  );
}
