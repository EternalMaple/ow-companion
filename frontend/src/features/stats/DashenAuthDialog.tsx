import { useEffect, useState } from 'react';
import { ChevronDown, ChevronRight, KeyRound, LogOut, QrCode, ShieldCheck, ShieldAlert, Trash2 } from 'lucide-react';
import type { DashenAuthStatusResponse } from '@/types/api';
import { apiPost, ApiError } from '@/lib/api';
import { Dialog } from '@/components/ui/dialog';
import { Badge, Button, Input } from '@/components/ui/primitives';
import { useToast } from '@/components/ui/toast';

export interface DashenAuthDialogProps {
  open: boolean;
  onClose: () => void;
  authStatus: DashenAuthStatusResponse | null;
  onAuthChanged: () => void;
  onCacheCleared?: () => void;
}

export function DashenAuthDialog({ open, onClose, authStatus, onAuthChanged, onCacheCleared }: DashenAuthDialogProps) {
  const { toast } = useToast();
  const [busy, setBusy] = useState<'webview' | 'manual' | 'clear-cache' | 'logout' | null>(null);
  const [manualOpen, setManualOpen] = useState(false);

  const [roleId, setRoleId] = useState('');
  const [token, setToken] = useState('');
  const [dts, setDts] = useState('2026');
  const [server, setServer] = useState('1');
  const [savedBattleTag, setSavedBattleTag] = useState('');

  useEffect(() => {
    if (!open || !authStatus) return;
    setRoleId(authStatus.roleId || '');
    setDts(authStatus.dts > 0 ? String(authStatus.dts) : '2026');
    setServer(authStatus.server > 0 ? String(authStatus.server) : '1');
    setSavedBattleTag(authStatus.savedBattleTag || '');
  }, [open, authStatus]);

  const handleWebViewLogin = async () => {
    setBusy('webview');
    try {
      const resp = await apiPost<{ ok: boolean; authorized?: boolean; message?: string }>('/api/dashen/auth-webview');
      if (resp.ok || resp.authorized) {
        toast(resp.message || '网易大神授权成功', 'success');
        onAuthChanged();
        onClose();
      } else {
        toast(resp.message || '已取消登录或未捕获到凭证', 'info');
      }
    } catch (err) {
      toast(err instanceof ApiError ? err.message : '打开登录窗口失败', 'error');
    } finally {
      setBusy(null);
    }
  };

  const handleManualSave = async () => {
    if (!roleId.trim() || !token.trim()) {
      toast('请填写完整的 RoleId 和 Token', 'error');
      return;
    }
    const dtsNum = Number(dts.trim());
    const serverNum = Number(server.trim());
    if (!Number.isInteger(dtsNum) || dtsNum <= 0) {
      toast('DTS 必须为正整数', 'error');
      return;
    }
    if (!Number.isInteger(serverNum) || serverNum <= 0) {
      toast('Server 必须为正整数', 'error');
      return;
    }
    setBusy('manual');
    try {
      await apiPost('/api/dashen/auth-manual', {
        roleId: roleId.trim(),
        token: token.trim(),
        dts: dtsNum,
        server: serverNum,
        savedBattleTag: savedBattleTag.trim(),
      });
      toast('已保存手动凭证', 'success');
      setToken('');
      onAuthChanged();
      onClose();
    } catch (err) {
      toast(err instanceof ApiError ? err.message : '保存手动凭证失败', 'error');
    } finally {
      setBusy(null);
    }
  };

  const handleClearCache = async () => {
    setBusy('clear-cache');
    try {
      const resp = await apiPost<{ memoryCleared?: number; diskCleared?: number }>('/api/dashen/cache-clear');
      toast(`已清理战绩缓存（内存 ${resp.memoryCleared ?? 0} 项 / 磁盘 ${resp.diskCleared ?? 0} 项）`, 'success');
      onCacheCleared?.();
    } catch (err) {
      toast(err instanceof ApiError ? err.message : '清理缓存失败', 'error');
    } finally {
      setBusy(null);
    }
  };

  const handleLogout = async () => {
    setBusy('logout');
    try {
      await apiPost('/api/dashen/auth-clear');
      toast('已退出并清除网易大神本地凭证', 'info');
      onAuthChanged();
      onClose();
    } catch (err) {
      toast(err instanceof ApiError ? err.message : '退出登录失败', 'error');
    } finally {
      setBusy(null);
    }
  };

  const authorized = !!authStatus?.authorized;

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="网易大神国服授权管理"
      description="仅用于查询本人授权的《守望先锋》国服快速与竞技战绩，凭证通过 Windows DPAPI 本地加密保存。"
      maxWidth="max-w-lg"
    >
      <div className="space-y-4">
        <div className="flex items-center justify-between gap-3 rounded-lg border border-zinc-800 bg-zinc-900/70 p-3.5">
          <div className="flex items-center gap-3 min-w-0">
            <div
              className={
                authorized
                  ? 'flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-emerald-500/15 text-emerald-400 border border-emerald-500/30'
                  : 'flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-zinc-800 text-zinc-400 border border-zinc-700'
              }
            >
              {authorized ? <ShieldCheck className="h-4.5 w-4.5" /> : <ShieldAlert className="h-4.5 w-4.5" />}
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <span className="text-xs font-semibold text-zinc-100">
                  {authorized ? authStatus?.savedBattleTag || '已授权账号' : '尚未授权'}
                </span>
                <Badge variant={authorized ? 'win' : 'draw'}>{authorized ? '已连接' : '未登录'}</Badge>
              </div>
              <div className="mt-0.5 text-[11px] text-zinc-400 truncate tabular-nums">
                {authorized
                  ? `RoleId: ${authStatus?.roleId || '-'} · Server: ${authStatus?.server ?? 1} · DTS: ${authStatus?.dts ?? 2026}`
                  : '登录后可查询自己、好友与同局玩家的国服战绩。'}
              </div>
            </div>
          </div>
          {authStatus?.blocked403 && (
            <Badge variant="loss" className="shrink-0">
              限流冷却 {authStatus.cooldownRemainingSec || 0}s
            </Badge>
          )}
        </div>

        <div className="flex flex-col sm:flex-row gap-2">
          <Button
            variant="amber"
            size="md"
            className="flex-1"
            onClick={handleWebViewLogin}
            disabled={busy !== null}
          >
            <QrCode className="h-4 w-4" />
            {busy === 'webview' ? '等待扫码登录...' : '网易大神扫码登录'}
          </Button>
          <Button
            variant="default"
            size="md"
            onClick={handleClearCache}
            disabled={busy !== null}
          >
            <Trash2 className="h-3.5 w-3.5" />
            {busy === 'clear-cache' ? '清理中...' : '清空战绩缓存'}
          </Button>
        </div>

        <div className="rounded-lg border border-zinc-800/90 bg-zinc-900/40 overflow-hidden">
          <button
            type="button"
            onClick={() => setManualOpen((v) => !v)}
            className="flex w-full items-center justify-between px-3.5 py-2.5 text-xs font-medium text-zinc-300 hover:bg-zinc-900 cursor-pointer"
          >
            <span className="inline-flex items-center gap-2">
              <KeyRound className="h-3.5 w-3.5 text-amber-400" />
              手动录入凭证（高级备用）
            </span>
            {manualOpen ? <ChevronDown className="h-4 w-4 text-zinc-500" /> : <ChevronRight className="h-4 w-4 text-zinc-500" />}
          </button>

          {manualOpen && (
            <div className="border-t border-zinc-800/80 p-3.5 space-y-3">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                <label className="space-y-1">
                  <span className="text-[11px] text-zinc-400">RoleId *</span>
                  <Input
                    value={roleId}
                    onChange={(e) => setRoleId(e.target.value)}
                    placeholder="例如：123456789"
                  />
                </label>
                <label className="space-y-1">
                  <span className="text-[11px] text-zinc-400">战网 ID（可选）</span>
                  <Input
                    value={savedBattleTag}
                    onChange={(e) => setSavedBattleTag(e.target.value)}
                    placeholder="例如：Player#51234"
                  />
                </label>
              </div>
              <label className="block space-y-1">
                <span className="text-[11px] text-zinc-400">Token *</span>
                <Input
                  type="password"
                  value={token}
                  onChange={(e) => setToken(e.target.value)}
                  placeholder="粘贴网易大神认证 Token"
                />
              </label>
              <div className="grid grid-cols-2 gap-2.5">
                <label className="space-y-1">
                  <span className="text-[11px] text-zinc-400">DTS</span>
                  <Input
                    value={dts}
                    onChange={(e) => setDts(e.target.value)}
                    placeholder="2026"
                  />
                </label>
                <label className="space-y-1">
                  <span className="text-[11px] text-zinc-400">Server</span>
                  <Input
                    value={server}
                    onChange={(e) => setServer(e.target.value)}
                    placeholder="1"
                  />
                </label>
              </div>
              <div className="flex justify-end">
                <Button variant="primary" size="sm" onClick={handleManualSave} disabled={busy !== null}>
                  {busy === 'manual' ? '保存中...' : '保存手动凭证'}
                </Button>
              </div>
            </div>
          )}
        </div>

        {authorized && (
          <div className="flex items-center justify-between pt-2 border-t border-zinc-800/80">
            <span className="text-[11px] text-zinc-500">清除授权后将同步清理本地账号相关内存缓存。</span>
            <Button variant="danger" size="sm" onClick={handleLogout} disabled={busy !== null}>
              <LogOut className="h-3.5 w-3.5" />
              {busy === 'logout' ? '清除中...' : '退出/清除授权'}
            </Button>
          </div>
        )}
      </div>
    </Dialog>
  );
}
