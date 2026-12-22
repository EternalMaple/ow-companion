import React, { useEffect, useState } from 'react';
import {
  CheckCircle2,
  Download,
  FolderOpen,
  Film,
  Loader2,
  AlertTriangle,
  XCircle,
  BellOff,
} from 'lucide-react';
import { Dialog } from '@/components/ui/dialog';
import { Button, Badge, Progress } from '@/components/ui/primitives';
import { useToast } from '@/components/ui/toast';
import { apiGet, apiPost } from '@/lib/api';
import { formatBytes } from '@/lib/utils';
import type { AppSettings, FfmpegDownloadStatus } from '@/types/api';

export interface FfmpegSetupDialogProps {
  open: boolean;
  onClose: () => void;
  settings: AppSettings | null;
  onCompleted: () => Promise<void> | void;
}

export function FfmpegSetupDialog({ open, onClose, settings, onCompleted }: FfmpegSetupDialogProps) {
  const { toast } = useToast();
  const [status, setStatus] = useState<FfmpegDownloadStatus | null>(null);
  const [busy, setBusy] = useState(false);

  const wasAvailableRef = React.useRef<boolean>(false);

  const loadStatus = async (notifyOnReady = false) => {
    try {
      const next = await apiGet<FfmpegDownloadStatus>('/api/ffmpeg/download-status');
      setStatus(next);
      if (
        notifyOnReady &&
        (next.state === 'completed' || (next.available && !wasAvailableRef.current))
      ) {
        wasAvailableRef.current = !!next.available;
        await onCompleted();
      } else if (next.available) {
        wasAvailableRef.current = true;
      }
      return next;
    } catch {
      return null;
    }
  };

  useEffect(() => {
    if (!open) return;
    loadStatus(true);
  }, [open]);

  const isActive =
    status?.state === 'downloading' ||
    status?.state === 'extracting' ||
    status?.state === 'verifying';

  useEffect(() => {
    if (!open || !isActive) return;
    const timer = window.setInterval(async () => {
      const next = await loadStatus();
      if (next?.state === 'completed') {
        toast('FFmpeg 已安装并完成配置', 'success');
        await onCompleted();
      }
    }, 450);
    return () => window.clearInterval(timer);
  }, [open, isActive, onCompleted, toast]);

  const handleStartDownload = async () => {
    setBusy(true);
    try {
      const next = await apiPost<FfmpegDownloadStatus>('/api/ffmpeg/download', { force: true });
      setStatus(next);
    } catch (err: any) {
      toast(err?.message || '启动 FFmpeg 下载失败', 'error');
    } finally {
      setBusy(false);
    }
  };

  const handleCancel = async () => {
    try {
      const next = await apiPost<FfmpegDownloadStatus>('/api/ffmpeg/download/cancel', {});
      setStatus(next);
      toast('已取消下载', 'info');
    } catch (err: any) {
      toast(err?.message || '取消失败', 'error');
    }
  };

  const handlePickLocal = async () => {
    try {
      const res = await apiPost<{ path: string }>('/api/dialog/pick-file', {
        initialPath: settings?.customFfmpegPath || '',
      });
      if (!res?.path) return;
      if (!settings) return;
      await apiPost('/api/settings', { ...settings, customFfmpegPath: res.path });
      toast('已指定本地 ffmpeg.exe 路径', 'success');
      await loadStatus();
      await onCompleted();
    } catch (err: any) {
      toast(err?.message || '设置本地 FFmpeg 路径失败', 'error');
    }
  };

  const handleDismissPrompt = async () => {
    try {
      await apiPost('/api/ffmpeg/dismiss-prompt', { dismissed: true });
      toast('已设为暂不提醒，可在设置中随时配置', 'info');
      onClose();
    } catch (err: any) {
      toast(err?.message || '操作失败', 'error');
    }
  };

  const st = status?.state || 'idle';
  const isCompleted = st === 'completed' || (!!status?.available && st === 'idle');

  return (
    <Dialog
      open={open}
      onClose={onClose}
      maxWidth="max-w-lg"
      title={
        <div className="flex items-center gap-2">
          <Film className="h-4 w-4 text-amber-400" />
          <span>配置 FFmpeg 视频引擎</span>
          <Badge variant={status?.available ? 'win' : 'amber'}>
            {status?.available ? '已就绪' : 'Lite 按需组件'}
          </Badge>
        </div>
      }
      description="解锁视频缩略图、压制转码、变速、GIF 动图与集锦合并能力"
      footer={
        <>
          {isActive ? (
            <Button variant="danger" onClick={handleCancel}>
              <XCircle className="h-3.5 w-3.5" />
              取消下载
            </Button>
          ) : isCompleted ? (
            <>
              <Button variant="outline" onClick={handlePickLocal}>
                <FolderOpen className="h-3.5 w-3.5" />
                更换路径
              </Button>
              <Button variant="primary" onClick={onClose}>
                完成
              </Button>
            </>
          ) : (
            <>
              <Button variant="ghost" onClick={handleDismissPrompt}>
                <BellOff className="h-3.5 w-3.5" />
                仅看战绩，暂不提醒
              </Button>
              <Button variant="outline" onClick={handlePickLocal}>
                <FolderOpen className="h-3.5 w-3.5" />
                手动指定本地 ffmpeg.exe
              </Button>
              <Button variant="amber" onClick={handleStartDownload} disabled={busy}>
                <Download className="h-3.5 w-3.5" />
                一键下载并自动配置
              </Button>
            </>
          )}
        </>
      }
    >
      <div className="space-y-4">
        <div className="rounded-lg border border-zinc-800/90 bg-zinc-900/50 p-3.5 text-xs text-zinc-300 leading-relaxed">
          Lite 版主程序体积仅约 <span className="text-zinc-100 font-medium">2.5 MB</span>，默认未内置视频引擎。
          安装 FFmpeg 后即可解锁<span className="text-amber-300 font-medium">视频缩略图、目标体积压制、倍速、9:16 竖屏、GIF 动图与集锦合并</span>
          等功能；若你仅使用国服战绩查询功能，可直接跳过。
        </div>

        {isActive && (
          <div className="space-y-3 rounded-lg border border-zinc-800 bg-zinc-900/60 p-4">
            <div className="flex items-center justify-between text-xs">
              <span className="flex items-center gap-1.5 text-zinc-100 font-medium">
                <Loader2 className="h-3.5 w-3.5 animate-spin text-amber-400" />
                {st === 'extracting'
                  ? '正在解压 FFmpeg 组件...'
                  : st === 'verifying'
                    ? '正在校验 FFmpeg 可用性...'
                    : status?.sourceLabel
                      ? `正在从 ${status.sourceLabel} 下载...`
                      : '正在下载 FFmpeg...'}
              </span>
              <span className="tabular-nums text-amber-300 font-medium">
                {Math.round(status?.progressPercent || 0)}%
              </span>
            </div>
            <Progress value={status?.progressPercent || 0} />
            <div className="flex items-center justify-between text-[11px] text-zinc-400 tabular-nums">
              <span>
                {formatBytes(status?.downloadedBytes)}
                {status?.totalBytes ? ` / ${formatBytes(status.totalBytes)}` : ''}
              </span>
              <span>
                {status?.speedBytesPerSec
                  ? `${formatBytes(status.speedBytesPerSec)}/s`
                  : status?.message || ''}
              </span>
            </div>
          </div>
        )}

        {isCompleted && (
          <div className="flex items-start gap-3 rounded-lg border border-emerald-500/30 bg-emerald-500/10 p-3.5">
            <CheckCircle2 className="h-5 w-5 text-emerald-400 shrink-0 mt-0.5" />
            <div className="space-y-1 text-xs min-w-0">
              <div className="font-medium text-emerald-200">FFmpeg 已就绪</div>
              <div className="text-zinc-300 break-all font-mono text-[11px]">
                {status?.installedPath || status?.path || '已检测可用'}
              </div>
              {status?.source && (
                <div className="text-zinc-400 text-[11px]">来源：{status.source}</div>
              )}
            </div>
          </div>
        )}

        {st === 'failed' && (
          <div className="flex items-start gap-3 rounded-lg border border-rose-500/30 bg-rose-500/10 p-3.5">
            <AlertTriangle className="h-5 w-5 text-rose-400 shrink-0 mt-0.5" />
            <div className="space-y-1 text-xs">
              <div className="font-medium text-rose-200">下载或配置失败</div>
              <div className="text-zinc-300 break-words">
                {status?.error || status?.message || '请检查网络或尝试手动指定本地 ffmpeg.exe'}
              </div>
            </div>
          </div>
        )}

        {st === 'cancelled' && (
          <div className="rounded-lg border border-zinc-800 bg-zinc-900/50 p-3 text-xs text-zinc-400">
            下载已取消，你可随时重新点击“一键下载并自动配置”。
          </div>
        )}
      </div>
    </Dialog>
  );
}
