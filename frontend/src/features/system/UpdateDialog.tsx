import React, { useEffect, useState } from 'react';
import {
  CheckCircle2,
  Download,
  RefreshCw,
  AlertTriangle,
  Sparkles,
  XCircle,
  Loader2,
  EyeOff,
} from 'lucide-react';
import { Dialog } from '@/components/ui/dialog';
import { Button, Badge, Progress } from '@/components/ui/primitives';
import { useToast } from '@/components/ui/toast';
import { apiGet, apiPost } from '@/lib/api';
import { formatBytes } from '@/lib/utils';
import type { UpdateStateResponse } from '@/types/api';

export interface UpdateDialogProps {
  open: boolean;
  onClose: () => void;
  updateState: UpdateStateResponse | null;
  onStateChange: (next: UpdateStateResponse) => void;
}

function renderInlineMarkdown(text: string, keyPrefix: string): React.ReactNode[] {
  const tokens: React.ReactNode[] = [];
  const regex = /(\*\*[^*]+\*\*|`[^`]+`)/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let idx = 0;
  while ((match = regex.exec(text)) !== null) {
    if (match.index > lastIndex) {
      tokens.push(text.slice(lastIndex, match.index));
    }
    const raw = match[0];
    if (raw.startsWith('**') && raw.endsWith('**')) {
      tokens.push(
        <strong key={`${keyPrefix}-b-${idx++}`} className="font-semibold text-zinc-100">
          {raw.slice(2, -2)}
        </strong>,
      );
    } else if (raw.startsWith('`') && raw.endsWith('`')) {
      tokens.push(
        <code
          key={`${keyPrefix}-c-${idx++}`}
          className="rounded bg-zinc-800/90 border border-zinc-700/70 px-1 py-0.2 text-[11px] font-mono text-amber-300"
        >
          {raw.slice(1, -1)}
        </code>,
      );
    }
    lastIndex = match.index + raw.length;
  }
  if (lastIndex < text.length) {
    tokens.push(text.slice(lastIndex));
  }
  return tokens;
}

interface ChangelogSection {
  title: string;
  items: string[];
}

function parseReleaseNotes(markdown: string): ChangelogSection[] {
  const lines = markdown.replace(/\r\n/g, '\n').split('\n');
  const sections: ChangelogSection[] = [];
  let current: ChangelogSection | null = null;

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;
    const headingMatch = /^#{1,4}\s+(.+)$/.exec(line);
    if (headingMatch) {
      current = { title: headingMatch[1].trim(), items: [] };
      sections.push(current);
      continue;
    }
    const bulletMatch = /^[-*•]\s+(.+)$/.exec(line);
    if (bulletMatch) {
      if (!current) {
        current = { title: '更新内容', items: [] };
        sections.push(current);
      }
      current.items.push(bulletMatch[1].trim());
      continue;
    }
    if (!current) {
      current = { title: '更新说明', items: [] };
      sections.push(current);
    }
    current.items.push(line);
  }
  return sections;
}

export function UpdateDialog({ open, onClose, updateState, onStateChange }: UpdateDialogProps) {
  const { toast } = useToast();
  const [busy, setBusy] = useState(false);

  const status = updateState?.status || 'idle';
  const isActive = status === 'downloading' || status === 'verifying';

  useEffect(() => {
    if (!open || !isActive) return;
    const timer = window.setInterval(async () => {
      try {
        const next = await apiGet<UpdateStateResponse>('/api/update/state');
        onStateChange(next);
      } catch {
        // ignore transient poll error
      }
    }, 350);
    return () => window.clearInterval(timer);
  }, [open, isActive, onStateChange]);

  const handleCheck = async () => {
    setBusy(true);
    try {
      await apiPost('/api/update/check', {});
      const next = await apiGet<UpdateStateResponse>('/api/update/state');
      onStateChange(next);
    } catch (err: any) {
      toast(err?.message || '检查更新失败', 'error');
    } finally {
      setBusy(false);
    }
  };

  const handleDownload = async () => {
    setBusy(true);
    try {
      const next = await apiPost<UpdateStateResponse>('/api/update/download', {});
      onStateChange(next);
    } catch (err: any) {
      toast(err?.message || '启动下载失败', 'error');
    } finally {
      setBusy(false);
    }
  };

  const handleCancel = async () => {
    try {
      const next = await apiPost<UpdateStateResponse>('/api/update/cancel', {});
      onStateChange(next);
      toast('已取消下载', 'info');
    } catch (err: any) {
      toast(err?.message || '取消下载失败', 'error');
    }
  };

  const handleInstall = async () => {
    setBusy(true);
    try {
      await apiPost('/api/update/install', {});
      toast('正在重启并安装更新...', 'success');
    } catch (err: any) {
      toast(err?.message || '安装更新失败', 'error');
      setBusy(false);
    }
  };

  const handleIgnore = async () => {
    if (!updateState?.latestVersion) return;
    try {
      const next = await apiPost<UpdateStateResponse>('/api/update/ignore', {
        version: updateState.latestVersion,
      });
      onStateChange(next);
      toast(`已忽略版本 v${updateState.latestVersion}`, 'info');
      onClose();
    } catch (err: any) {
      toast(err?.message || '忽略版本失败', 'error');
    }
  };

  const sections = parseReleaseNotes(updateState?.releaseNotes || '');

  return (
    <Dialog
      open={open}
      onClose={onClose}
      maxWidth="max-w-lg"
      title={
        <div className="flex items-center gap-2">
          <Sparkles className="h-4 w-4 text-amber-400" />
          <span>应用内更新</span>
          {updateState?.edition && <Badge variant="outline">{updateState.edition}</Badge>}
        </div>
      }
      description={
        updateState?.latestVersion && status !== 'up_to_date' && status !== 'idle'
          ? `v${updateState.currentVersion} → v${updateState.latestVersion}`
          : `当前版本 v${updateState?.currentVersion || '-'}`
      }
      footer={
        <>
          {status === 'available' && (
            <>
              <Button variant="ghost" onClick={handleIgnore} disabled={busy}>
                <EyeOff className="h-3.5 w-3.5" />
                忽略此版本
              </Button>
              <Button variant="outline" onClick={onClose}>
                稍后提醒
              </Button>
              <Button variant="amber" onClick={handleDownload} disabled={busy}>
                <Download className="h-3.5 w-3.5" />
                立即下载并更新
              </Button>
            </>
          )}
          {isActive && (
            <Button variant="danger" onClick={handleCancel}>
              <XCircle className="h-3.5 w-3.5" />
              取消下载
            </Button>
          )}
          {status === 'ready' && (
            <>
              <Button variant="outline" onClick={onClose}>
                稍后重启
              </Button>
              <Button variant="amber" onClick={handleInstall} disabled={busy}>
                <RefreshCw className="h-3.5 w-3.5" />
                立即重启并安装
              </Button>
            </>
          )}
          {status === 'error' && (
            <>
              <Button variant="outline" onClick={onClose}>
                关闭
              </Button>
              <Button variant="amber" onClick={handleCheck} disabled={busy}>
                <RefreshCw className="h-3.5 w-3.5" />
                重新检查
              </Button>
            </>
          )}
          {(status === 'up_to_date' || status === 'idle' || status === 'checking') && (
            <>
              <Button variant="outline" onClick={handleCheck} disabled={busy || status === 'checking'}>
                <RefreshCw className={`h-3.5 w-3.5 ${status === 'checking' ? 'animate-spin' : ''}`} />
                重新检查
              </Button>
              <Button variant="primary" onClick={onClose}>
                完成
              </Button>
            </>
          )}
        </>
      }
    >
      <div className="space-y-4">
        {updateState?.latestVersion && status !== 'up_to_date' && (
          <div className="flex flex-wrap items-center gap-2 rounded-lg border border-zinc-800 bg-zinc-900/60 px-3 py-2.5 text-xs">
            <Badge variant="amber">
              v{updateState.currentVersion} → v{updateState.latestVersion}
            </Badge>
            {updateState.edition && <Badge variant="info">{updateState.edition} 版</Badge>}
            {updateState.assetSize > 0 && (
              <span className="text-zinc-400 tabular-nums ml-auto">
                安装包：{formatBytes(updateState.assetSize)}
              </span>
            )}
          </div>
        )}

        {status === 'checking' && (
          <div className="flex flex-col items-center justify-center gap-2.5 py-8 text-xs text-zinc-400">
            <Loader2 className="h-6 w-6 animate-spin text-amber-400" />
            <span>正在检查最新版本（直连与国内加速节点自动回退）...</span>
          </div>
        )}

        {status === 'up_to_date' && (
          <div className="flex flex-col items-center justify-center gap-2 rounded-lg border border-emerald-500/20 bg-emerald-500/5 py-7 text-center">
            <CheckCircle2 className="h-8 w-8 text-emerald-400" />
            <div className="text-sm font-medium text-zinc-100">当前已是最新版本</div>
            <div className="text-xs text-zinc-400">
              {updateState?.message || `当前版本 v${updateState?.currentVersion} 已与最新正式版一致`}
            </div>
          </div>
        )}

        {status === 'idle' && (
          <div className="flex flex-col items-center justify-center gap-2 py-7 text-xs text-zinc-400">
            <span>点击下方“重新检查”获取最新版本信息</span>
          </div>
        )}

        {(status === 'downloading' || status === 'verifying') && (
          <div className="space-y-3 rounded-lg border border-zinc-800 bg-zinc-900/50 p-4">
            <div className="flex items-center justify-between text-xs">
              <span className="flex items-center gap-1.5 text-zinc-200 font-medium">
                <Loader2 className="h-3.5 w-3.5 animate-spin text-amber-400" />
                {status === 'verifying'
                  ? '正在执行 SHA-256 完整性校验...'
                  : updateState?.sourceLabel
                    ? `正在从 ${updateState.sourceLabel} 下载更新包...`
                    : '正在下载更新包...'}
              </span>
              <span className="tabular-nums text-amber-300 font-medium">
                {Math.round(updateState?.progressPercent || 0)}%
              </span>
            </div>
            <Progress value={updateState?.progressPercent || 0} />
            <div className="flex items-center justify-between text-[11px] text-zinc-400 tabular-nums">
              <span>
                {formatBytes(updateState?.downloadedBytes)} / {formatBytes(updateState?.totalBytes || updateState?.assetSize)}
              </span>
              <span>
                {updateState && updateState.speedBytesPerSec > 0
                  ? `${formatBytes(updateState.speedBytesPerSec)}/s`
                  : updateState?.message || ''}
              </span>
            </div>
          </div>
        )}

        {status === 'ready' && (
          <div className="flex items-start gap-3 rounded-lg border border-emerald-500/30 bg-emerald-500/10 p-3.5">
            <CheckCircle2 className="h-5 w-5 text-emerald-400 shrink-0 mt-0.5" />
            <div className="space-y-1 text-xs">
              <div className="font-medium text-emerald-200">下载与 SHA-256 校验完成</div>
              <div className="text-zinc-300 leading-relaxed">
                新版本已准备就绪，点击“立即重启并安装”后程序将自动完成替换并重新启动，本地视频与战绩凭证不受影响。
              </div>
            </div>
          </div>
        )}

        {status === 'error' && (
          <div className="flex items-start gap-3 rounded-lg border border-rose-500/30 bg-rose-500/10 p-3.5">
            <AlertTriangle className="h-5 w-5 text-rose-400 shrink-0 mt-0.5" />
            <div className="space-y-1 text-xs">
              <div className="font-medium text-rose-200">更新失败</div>
              <div className="text-zinc-300 leading-relaxed break-words">
                {updateState?.error || updateState?.message || '请检查网络连接后重试'}
              </div>
            </div>
          </div>
        )}

        {sections.length > 0 && status !== 'up_to_date' && (
          <div className="space-y-2.5">
            <div className="text-[11px] font-medium uppercase tracking-wider text-zinc-500">
              更新日志
            </div>
            <div className="space-y-2 max-h-60 overflow-y-auto pr-1">
              {sections.map((section, sIdx) => (
                <div
                  key={`${section.title}-${sIdx}`}
                  className="rounded-lg border border-zinc-800/80 bg-zinc-900/50 p-3 space-y-1.5"
                >
                  <div className="text-xs font-semibold text-zinc-200">{section.title}</div>
                  <ul className="space-y-1 pl-3.5 list-disc text-xs text-zinc-400 leading-relaxed marker:text-amber-500/70">
                    {section.items.map((item, iIdx) => (
                      <li key={iIdx}>{renderInlineMarkdown(item, `s${sIdx}-i${iIdx}`)}</li>
                    ))}
                  </ul>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
    </Dialog>
  );
}
