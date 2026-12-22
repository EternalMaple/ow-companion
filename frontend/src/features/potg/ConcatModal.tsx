import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowUp,
  ArrowDown,
  ArrowUpDown,
  Film,
  FolderOpen,
  ClipboardCopy,
  Loader2,
  XCircle,
  CheckCircle2,
  AlertTriangle,
  X,
  Eye,
  EyeOff,
} from 'lucide-react';
import { Dialog } from '@/components/ui/dialog';
import { Button, Badge, Input, Select, Progress } from '@/components/ui/primitives';
import { useToast } from '@/components/ui/toast';
import { apiGet, apiPost, mediaExportPreviewUrl } from '@/lib/api';
import { formatBytes, formatDuration, getVideoDisplayTitle, getVideoHero } from '@/lib/utils';
import type { AppSettings, ConcatExportRequest, ExportJobStatus, VideoItem } from '@/types/api';

export interface ConcatModalProps {
  open: boolean;
  onClose: () => void;
  videos: VideoItem[];
  settings: AppSettings | null;
  ffmpegAvailable: boolean;
  onOpenFfmpegDialog: () => void;
}

export function ConcatModal({
  open,
  onClose,
  videos,
  settings,
  ffmpegAvailable,
  onOpenFfmpegDialog,
}: ConcatModalProps) {
  const { toast } = useToast();
  const [ordered, setOrdered] = useState<VideoItem[]>([]);
  const [outputName, setOutputName] = useState('');
  const [outputToClipboard, setOutputToClipboard] = useState(true);
  const [outputDir, setOutputDir] = useState('');
  const [customResolution, setCustomResolution] = useState('1080');
  const [customFps, setCustomFps] = useState('60');
  const [customCrf, setCustomCrf] = useState(21);
  const [targetSizeMb, setTargetSizeMb] = useState<string>('');
  const [trimIntro, setTrimIntro] = useState(false);
  const [introSec, setIntroSec] = useState(4);
  const [trimOutro, setTrimOutro] = useState(true);
  const [outroSec, setOutroSec] = useState(2.2);
  const [audioMode, setAudioMode] = useState<'keep' | 'mute' | 'normalize'>('keep');
  const [showPreview, setShowPreview] = useState(true);

  const [running, setRunning] = useState(false);
  const [job, setJob] = useState<ExportJobStatus | null>(null);
  const pollRef = useRef<number | null>(null);
  const activeJobIdRef = useRef<string>('');

  useEffect(() => {
    if (!open) {
      if (pollRef.current) window.clearTimeout(pollRef.current);
      activeJobIdRef.current = '';
      return;
    }
    setOrdered([...videos]);
    setOutputName(`OW集锦_${new Date().toISOString().slice(0, 10)}`);
    setOutputToClipboard(true);
    setOutputDir(settings?.defaultExportDir || '');
    setCustomResolution('1080');
    setCustomFps('60');
    setAudioMode('keep');
    setTrimIntro(false);
    setIntroSec(settings?.defaultIntroSec ?? 4);
    setTrimOutro(true);
    setOutroSec(settings?.defaultOutroKeepLogoSec ?? 2.2);
    setShowPreview(true);
    setJob(null);
    setRunning(false);
    activeJobIdRef.current = '';
  }, [open, videos, settings]);

  useEffect(() => {
    return () => {
      if (pollRef.current) window.clearTimeout(pollRef.current);
      activeJobIdRef.current = '';
    };
  }, []);

  const durations = useMemo(() => {
    let raw = 0;
    let trimmed = 0;
    let unknownCount = 0;
    for (const v of ordered) {
      const d = v.durationSec || 0;
      if (d <= 0) {
        unknownCount++;
        continue;
      }
      raw += d;
      const cut = (trimIntro ? introSec : 0) + (trimOutro ? outroSec : 0);
      trimmed += Math.max(0.5, d - cut);
    }
    return { raw, trimmed, unknownCount };
  }, [ordered, trimIntro, introSec, trimOutro, outroSec]);

  const move = (idx: number, dir: -1 | 1) => {
    const nextIdx = idx + dir;
    if (nextIdx < 0 || nextIdx >= ordered.length) return;
    const copy = [...ordered];
    [copy[idx], copy[nextIdx]] = [copy[nextIdx], copy[idx]];
    setOrdered(copy);
  };

  const removeClip = (id: string) => {
    setOrdered((prev) => prev.filter((v) => v.id !== id));
  };

  const sortByTime = (asc: boolean) => {
    const getTs = (v: VideoItem) => {
      const t = Date.parse(v.capturedAt || v.lastModified || '');
      return Number.isFinite(t) ? t : 0;
    };
    setOrdered((prev) => [...prev].sort((a, b) => (asc ? getTs(a) - getTs(b) : getTs(b) - getTs(a))));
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

  const pollConcatJob = (jobId: string) => {
    activeJobIdRef.current = jobId;
    let retries = 0;
    const tick = async () => {
      if (activeJobIdRef.current !== jobId) return;
      try {
        const st = await apiGet<ExportJobStatus>(`/api/export/status?jobId=${encodeURIComponent(jobId)}`);
        if (activeJobIdRef.current !== jobId) return;
        retries = 0;
        setJob(st);
        if (st.state === 'running') {
          pollRef.current = window.setTimeout(tick, 400);
        } else {
          setRunning(false);
          if (st.state === 'completed') toast('集锦合并完成', 'success');
          else if (st.state === 'failed') toast(st.message || '集锦合并失败', 'error');
        }
      } catch {
        if (activeJobIdRef.current !== jobId) return;
        retries++;
        if (retries <= 3) {
          pollRef.current = window.setTimeout(tick, 700);
        } else {
          setRunning(false);
          toast('查询拼接任务状态失败', 'error');
        }
      }
    };
    tick();
  };

  const handleStart = async () => {
    if (ordered.length < 2 || ordered.length > 15) {
      toast('合集拼接需选择 2 至 15 个视频', 'error');
      return;
    }
    if (!ffmpegAvailable) {
      onOpenFfmpegDialog();
      return;
    }
    setRunning(true);
    setJob(null);
    const req: ConcatExportRequest = {
      videoIds: ordered.map((v) => v.id),
      outputName: outputName.trim() || `OW集锦_${Date.now()}`,
      outputToClipboard,
      outputDir: outputToClipboard ? '' : outputDir,
      customResolution,
      customFps,
      customCrf,
      targetSizeMb: targetSizeMb.trim() ? Number(targetSizeMb) : null,
      trimIntro,
      introSec,
      trimOutro,
      outroSec,
      audioMode,
    };
    try {
      const started = await apiPost<ExportJobStatus>('/api/export/concat', req);
      setJob(started);
      pollConcatJob(started.jobId);
    } catch (err: any) {
      setRunning(false);
      toast(err?.message || '启动合集拼接失败', 'error');
    }
  };

  const handleCancel = async () => {
    if (!job) return;
    try {
      await apiPost(`/api/export/cancel?jobId=${encodeURIComponent(job.jobId)}`, {});
      setRunning(false);
      toast('已取消拼接', 'info');
    } catch (err: any) {
      toast(err?.message || '取消失败', 'error');
    }
  };

  return (
    <Dialog
      open={open}
      onClose={onClose}
      maxWidth="max-w-2xl"
      title={
        <div className="flex items-center gap-2">
          <Film className="h-4 w-4 text-amber-400" />
          <span>合并高光集锦 ({ordered.length} 段)</span>
        </div>
      }
      description={`原始总时长 ${formatDuration(durations.raw)} → 预计成片 ${formatDuration(durations.trimmed)}${durations.unknownCount > 0 ? `（另有 ${durations.unknownCount} 段时长未知）` : ''}`}
      footer={
        <>
          {running ? (
            <Button variant="danger" onClick={handleCancel}>
              <XCircle className="h-3.5 w-3.5" />
              取消拼接
            </Button>
          ) : (
            <>
              <Button variant="outline" onClick={onClose}>
                关闭
              </Button>
              <Button variant="amber" onClick={handleStart} disabled={!ffmpegAvailable || ordered.length < 2}>
                <Film className="h-3.5 w-3.5" />
                开始合并集锦
              </Button>
            </>
          )}
        </>
      }
    >
      <div className="space-y-4">
        {!ffmpegAvailable && (
          <div className="flex items-center justify-between gap-2 rounded-lg border border-amber-500/35 bg-amber-500/10 p-3 text-xs text-amber-200">
            <span className="flex items-center gap-2">
              <AlertTriangle className="h-4 w-4 text-amber-400" />
              合并集锦需要 FFmpeg 视频引擎支持。
            </span>
            <Button size="xs" variant="amber" onClick={onOpenFfmpegDialog}>
              立即配置
            </Button>
          </div>
        )}

        <div className="rounded-lg border border-zinc-800 bg-zinc-900/40 p-3 space-y-2">
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium text-zinc-200">拼接顺序（2–15 段）</span>
            <div className="flex gap-1.5">
              <Button size="xs" variant="ghost" onClick={() => sortByTime(true)}>
                <ArrowUpDown className="h-3 w-3" />
                时间正序
              </Button>
              <Button size="xs" variant="ghost" onClick={() => sortByTime(false)}>
                <ArrowUpDown className="h-3 w-3" />
                时间倒序
              </Button>
            </div>
          </div>
          <div className="space-y-1.5 max-h-48 overflow-y-auto pr-1">
            {ordered.map((v, i) => (
              <div
                key={v.id}
                className="flex items-center justify-between gap-2 rounded-md border border-zinc-800 bg-zinc-950/70 px-2.5 py-1.5 text-xs"
              >
                <div className="flex items-center gap-2 min-w-0">
                  <Badge variant="outline" className="tabular-nums shrink-0">{i + 1}</Badge>
                  <span className="truncate text-zinc-200" title={v.fileName}>{getVideoDisplayTitle(v)}</span>
                  {getVideoHero(v) && <Badge variant="amber" className="shrink-0">{getVideoHero(v)}</Badge>}
                  {v.detectedDate && (
                    <span className="text-[10px] text-zinc-500 tabular-nums shrink-0 hidden sm:inline">
                      {v.detectedDate}
                    </span>
                  )}
                </div>
                <div className="flex items-center gap-1 shrink-0">
                  <span className="text-[11px] text-zinc-500 tabular-nums mr-1">
                    {v.durationSec > 0 ? formatDuration(v.durationSec) : '时长未知'}
                  </span>
                  <Button size="xs" variant="ghost" disabled={i === 0} onClick={() => move(i, -1)}>
                    <ArrowUp className="h-3 w-3" />
                  </Button>
                  <Button size="xs" variant="ghost" disabled={i === ordered.length - 1} onClick={() => move(i, 1)}>
                    <ArrowDown className="h-3 w-3" />
                  </Button>
                  <Button
                    size="xs"
                    variant="ghost"
                    title="移除该片段"
                    className="text-zinc-500 hover:text-rose-400"
                    onClick={() => removeClip(v.id)}
                  >
                    <X className="h-3 w-3" />
                  </Button>
                </div>
              </div>
            ))}
          </div>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 text-xs">
          <div className="space-y-1">
            <label className="text-[11px] text-zinc-400">分辨率</label>
            <Select className="w-full" value={customResolution} onChange={(e) => setCustomResolution(e.target.value)}>
              <option value="1080">1080p</option>
              <option value="720">720p</option>
            </Select>
          </div>
          <div className="space-y-1">
            <label className="text-[11px] text-zinc-400">帧率</label>
            <Select className="w-full" value={customFps} onChange={(e) => setCustomFps(e.target.value)}>
              <option value="60">60 FPS</option>
              <option value="30">30 FPS</option>
            </Select>
          </div>
          <div className="space-y-1">
            <label className="text-[11px] text-zinc-400">音频处理</label>
            <Select className="w-full" value={audioMode} onChange={(e) => setAudioMode(e.target.value as any)}>
              <option value="normalize">响度标准化</option>
              <option value="keep">保留原音</option>
              <option value="mute">静音</option>
            </Select>
          </div>
          <div className="space-y-1">
            <label className="text-[11px] text-zinc-400">目标体积 (MB 可选)</label>
            <Input type="number" placeholder="留空按 CRF" value={targetSizeMb} onChange={(e) => setTargetSizeMb(e.target.value)} />
          </div>
        </div>

        <div className="grid grid-cols-2 gap-3 text-xs text-zinc-300">
          <label className="flex items-center justify-between gap-2 rounded-md border border-zinc-800 bg-zinc-900/40 px-2.5 py-2">
            <span className="inline-flex items-center gap-2 cursor-pointer">
              <input type="checkbox" checked={trimIntro} onChange={(e) => setTrimIntro(e.target.checked)} className="accent-amber-500" />
              去每段片头 (秒)
            </span>
            <Input type="number" step="0.1" className="h-6 w-16 text-center text-[11px]" value={introSec} onChange={(e) => setIntroSec(Number(e.target.value) || 0)} />
          </label>
          <label className="flex items-center justify-between gap-2 rounded-md border border-zinc-800 bg-zinc-900/40 px-2.5 py-2">
            <span className="inline-flex items-center gap-2 cursor-pointer">
              <input type="checkbox" checked={trimOutro} onChange={(e) => setTrimOutro(e.target.checked)} className="accent-amber-500" />
              去每段片尾 (秒)
            </span>
            <Input type="number" step="0.1" className="h-6 w-16 text-center text-[11px]" value={outroSec} onChange={(e) => setOutroSec(Number(e.target.value) || 0)} />
          </label>
        </div>

        <div className="rounded-lg border border-zinc-800 bg-zinc-900/40 p-3 space-y-2 text-xs">
          <div className="space-y-1">
            <label className="text-[11px] text-zinc-400">成片文件名</label>
            <Input value={outputName} onChange={(e) => setOutputName(e.target.value)} />
          </div>
          <div className="flex flex-wrap gap-4 pt-1">
            <label className="inline-flex items-center gap-1.5 cursor-pointer">
              <input type="radio" checked={outputToClipboard} onChange={() => setOutputToClipboard(true)} className="accent-amber-500" />
              输出到剪贴板
            </label>
            <label className="inline-flex items-center gap-1.5 cursor-pointer">
              <input type="radio" checked={!outputToClipboard} onChange={() => setOutputToClipboard(false)} className="accent-amber-500" />
              保存到文件夹
            </label>
          </div>
          {!outputToClipboard && (
            <div className="flex gap-2">
              <Input value={outputDir} onChange={(e) => setOutputDir(e.target.value)} placeholder="选择输出目录" />
              <Button variant="outline" onClick={handlePickFolder}>
                <FolderOpen className="h-3.5 w-3.5" />
                浏览
              </Button>
            </div>
          )}
        </div>

        {job && (
          <div className="rounded-lg border border-zinc-800 bg-zinc-900/60 p-3.5 space-y-2.5">
            <div className="flex items-center justify-between text-xs">
              <span className="flex items-center gap-1.5 font-medium text-zinc-100">
                {job.state === 'running' && <Loader2 className="h-3.5 w-3.5 animate-spin text-amber-400" />}
                {job.state === 'completed' && <CheckCircle2 className="h-3.5 w-3.5 text-emerald-400" />}
                {job.message || '处理中...'}
              </span>
              <span className="tabular-nums text-amber-300">{Math.round(job.progressPercent)}%</span>
            </div>
            <Progress value={job.progressPercent} />
            {job.state === 'completed' && (
              <div className="space-y-2">
                <div className="flex items-center justify-between text-[11px] text-zinc-400">
                  <span>输出大小：{formatBytes(job.outputSizeBytes)}</span>
                  <div className="flex gap-1.5">
                    <Button
                      size="xs"
                      variant="ghost"
                      onClick={() => setShowPreview((p) => !p)}
                    >
                      {showPreview ? <EyeOff className="h-3 w-3" /> : <Eye className="h-3 w-3" />}
                      {showPreview ? '隐藏预览' : '显示预览'}
                    </Button>
                    {job.isTempClipboardFile ? (
                      <Button
                        size="xs"
                        variant="outline"
                        onClick={() =>
                          apiPost('/api/export/copy-clipboard', { jobIds: [job.jobId] })
                            .then(() => toast('已复制到剪贴板', 'success'))
                            .catch((e: any) => toast(e?.message || '复制失败', 'error'))
                        }
                      >
                        <ClipboardCopy className="h-3 w-3" />
                        复制文件
                      </Button>
                    ) : job.outputPath ? (
                      <Button
                        size="xs"
                        variant="outline"
                        onClick={() =>
                          apiPost('/api/files/copy-clipboard', { path: job.outputPath })
                            .then(() => toast('已复制输出文件到剪贴板', 'success'))
                            .catch((e: any) => toast(e?.message || '复制失败', 'error'))
                        }
                      >
                        <ClipboardCopy className="h-3 w-3" />
                        复制文件
                      </Button>
                    ) : null}
                    {job.outputPath && (
                      <Button size="xs" variant="outline" onClick={() => apiPost('/api/files/reveal', { path: job.outputPath })}>
                        <FolderOpen className="h-3 w-3" />
                        打开目录
                      </Button>
                    )}
                  </div>
                </div>
                {showPreview && (
                  <video
                    src={mediaExportPreviewUrl(job.jobId)}
                    controls
                    loop
                    className="w-full max-h-56 rounded-md border border-zinc-800 bg-black"
                  />
                )}
              </div>
            )}
          </div>
        )}
      </div>
    </Dialog>
  );
}
