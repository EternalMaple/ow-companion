import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  BarChart3,
  Download,
  Film,
  FolderSync,
  Gamepad2,
  KeyRound,
  PanelLeftClose,
  PanelLeftOpen,
  RefreshCw,
  Settings,
  Sparkles,
  TrendingUp,
  UserCheck,
  UserX,
  Users,
  AlertTriangle,
} from 'lucide-react';
import type {
  DashenAuthStatusResponse,
  StatusResponse,
  UpdateStateResponse,
  VideoItem,
} from '@/types/api';
import { apiGet, apiPost } from '@/lib/api';
import { cn } from '@/lib/utils';
import { Badge, Button } from '@/components/ui/primitives';
import { useToast } from '@/components/ui/toast';
import { StatsWorkspace } from '@/features/stats/StatsWorkspace';
import { AnalyticsView } from '@/features/stats/AnalyticsView';
import { EncountersView } from '@/features/stats/EncountersView';
import { DashenAuthDialog } from '@/features/stats/DashenAuthDialog';
import { PotgWorkspace } from '@/features/potg/PotgWorkspace';
import { UpdateDialog } from '@/features/system/UpdateDialog';
import { FfmpegSetupDialog } from '@/features/system/FfmpegSetupDialog';
import {
  MemoAndLinksModal,
  MigrateAndIniModal,
  SettingsModal,
} from '@/features/system/SystemModals';

type ActiveModule = 'stats' | 'potg' | 'analytics' | 'encounters';

function readInitialModule(): ActiveModule {
  try {
    const saved = localStorage.getItem('ow_active_module');
    if (saved === 'stats' || saved === 'potg' || saved === 'analytics' || saved === 'encounters') {
      return saved;
    }
  } catch {
    // ignore storage errors
  }
  return 'stats';
}

export default function App() {
  const { toast } = useToast();
  const isStandalonePopup = useMemo(() => {
    try {
      return new URLSearchParams(window.location.search).get('view') === 'player';
    } catch {
      return false;
    }
  }, []);

  const [activeModule, setActiveModule] = useState<ActiveModule>(() => readInitialModule());
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);

  const [statusData, setStatusData] = useState<StatusResponse | null>(null);
  const [videos, setVideos] = useState<VideoItem[]>([]);
  const [loadingStatus, setLoadingStatus] = useState(true);
  const [authStatus, setAuthStatus] = useState<DashenAuthStatusResponse | null>(null);
  const [updateState, setUpdateState] = useState<UpdateStateResponse | null>(null);

  // Cross-module bridge triggers
  const [externalOpenVideoId, setExternalOpenVideoId] = useState<string | null>(null);
  const [externalQueryTarget, setExternalQueryTarget] = useState<{
    battleTag: string;
    customerToken?: string;
    nonce: number;
  } | null>(null);
  const [externalCompareTarget, setExternalCompareTarget] = useState<{
    battleTag: string;
    customerToken?: string;
    nonce: number;
  } | null>(null);

  // Global dialogs
  const [authDialogOpen, setAuthDialogOpen] = useState(false);
  const [updateDialogOpen, setUpdateDialogOpen] = useState(false);
  const [ffmpegDialogOpen, setFfmpegDialogOpen] = useState(false);
  const [migrateIniOpen, setMigrateIniOpen] = useState(false);
  const [memoLinksOpen, setMemoLinksOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [statsSyncVersion, setStatsSyncVersion] = useState(0);

  const ffmpegAutoPromptedRef = useRef(false);
  const statusReqSeqRef = useRef(0);

  const switchModule = useCallback((mod: ActiveModule) => {
    setActiveModule(mod);
    try {
      localStorage.setItem('ow_active_module', mod);
    } catch {
      // ignore storage errors
    }
  }, []);

  const loadStatusAndVideos = useCallback(async () => {
    const seq = ++statusReqSeqRef.current;
    setLoadingStatus(true);
    try {
      const resp = await apiGet<StatusResponse>('/api/status?includeVideos=true');
      if (seq !== statusReqSeqRef.current) return;
      setStatusData(resp);
      setVideos(resp.videos || []);

      if (
        !isStandalonePopup &&
        !ffmpegAutoPromptedRef.current &&
        resp.status &&
        !resp.status.ffmpegAvailable &&
        !resp.settings?.dismissFfmpegPrompt
      ) {
        ffmpegAutoPromptedRef.current = true;
        setFfmpegDialogOpen(true);
      }
    } catch (err) {
      if (seq !== statusReqSeqRef.current) return;
      toast(err instanceof Error ? err.message : '加载应用状态失败', 'error');
    } finally {
      if (seq === statusReqSeqRef.current) {
        setLoadingStatus(false);
      }
    }
  }, [isStandalonePopup, toast]);

  const loadAuthStatus = useCallback(async () => {
    try {
      const resp = await apiGet<DashenAuthStatusResponse>('/api/dashen/auth-status');
      setAuthStatus(resp);
    } catch {
      // ignore initial auth fetch error
    }
  }, []);

  const loadUpdateState = useCallback(async () => {
    try {
      const resp = await apiGet<UpdateStateResponse>('/api/update/state');
      setUpdateState(resp);
    } catch {
      // ignore update state error
    }
  }, []);

  useEffect(() => {
    loadStatusAndVideos();
    loadAuthStatus();
    if (!isStandalonePopup) {
      loadUpdateState();
      // Poll update state gently until background startup check completes (max 8 tries)
      let attempts = 0;
      const timer = window.setInterval(async () => {
        attempts++;
        try {
          const st = await apiGet<UpdateStateResponse>('/api/update/state');
          setUpdateState(st);
          if ((st.status && st.status !== 'idle' && st.status !== 'checking') || attempts >= 8) {
            window.clearInterval(timer);
          }
        } catch {
          if (attempts >= 8) window.clearInterval(timer);
        }
      }, 2500);
      return () => window.clearInterval(timer);
    }
  }, [isStandalonePopup, loadAuthStatus, loadStatusAndVideos, loadUpdateState]);

  // Refresh POTG video list gently when window regains focus (no modal open)
  useEffect(() => {
    if (isStandalonePopup) return;
    let lastFocusAt = Date.now();
    const onFocus = () => {
      const now = Date.now();
      if (now - lastFocusAt < 4000) return;
      lastFocusAt = now;
      if (authDialogOpen || updateDialogOpen || ffmpegDialogOpen || migrateIniOpen || memoLinksOpen || settingsOpen) {
        return;
      }
      if (activeModule === 'potg') {
        loadStatusAndVideos();
      }
    };
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, [
    activeModule,
    authDialogOpen,
    ffmpegDialogOpen,
    isStandalonePopup,
    loadStatusAndVideos,
    memoLinksOpen,
    migrateIniOpen,
    settingsOpen,
    updateDialogOpen,
  ]);

  const handleManualCheckUpdate = useCallback(async () => {
    setUpdateDialogOpen(true);
    setUpdateState((prev) => ({
      status: 'checking',
      currentVersion: prev?.currentVersion || statusData?.appVersion || '',
      edition: prev?.edition || statusData?.appEdition || 'Lite',
      latestVersion: prev?.latestVersion || '',
      tagName: prev?.tagName || '',
      releaseNotes: prev?.releaseNotes || '',
      assetName: prev?.assetName || '',
      assetSize: prev?.assetSize || 0,
      progressPercent: 0,
      downloadedBytes: 0,
      totalBytes: 0,
      speedBytesPerSec: 0,
      message: '正在检查 GitHub 最新版本...',
      error: '',
      ignoredVersion: prev?.ignoredVersion || '',
      isIgnored: false,
    }));
    try {
      await apiPost('/api/update/check', {});
      await loadUpdateState();
    } catch (err) {
      toast(err instanceof Error ? err.message : '检查更新失败', 'error');
      await loadUpdateState();
    }
  }, [loadUpdateState, statusData?.appEdition, statusData?.appVersion, toast]);

  const handleOpenVideoFromStats = useCallback(
    (videoId: string) => {
      setExternalOpenVideoId(videoId);
      switchModule('potg');
    },
    [switchModule],
  );

  const handleQueryPlayerFromEncounter = useCallback(
    (battleTag: string, customerToken?: string) => {
      setExternalQueryTarget({ battleTag, customerToken, nonce: Date.now() });
      switchModule('stats');
    },
    [switchModule],
  );

  const handleComparePlayerFromEncounter = useCallback(
    (battleTag: string, customerToken?: string) => {
      setExternalCompareTarget({ battleTag, customerToken, nonce: Date.now() });
      switchModule('stats');
    },
    [switchModule],
  );

  const hasVisibleUpdate =
    updateState &&
    ((updateState.status === 'available' && !updateState.isIgnored) ||
      updateState.status === 'downloading' ||
      updateState.status === 'verifying' ||
      updateState.status === 'ready');

  // Standalone player popup window (?view=player)
  if (isStandalonePopup) {
    return (
      <div className="h-screen w-screen overflow-y-auto bg-zinc-950 p-4 text-zinc-50">
        <StatsWorkspace
          authStatus={authStatus}
          seasons={statusData?.seasons || []}
          videos={videos}
          isStandalonePopup
          onOpenAuthDialog={() => setAuthDialogOpen(true)}
          onOpenVideo={handleOpenVideoFromStats}
          onAuthChanged={loadAuthStatus}
        />
        <DashenAuthDialog
          open={authDialogOpen}
          onClose={() => setAuthDialogOpen(false)}
          authStatus={authStatus}
          onAuthChanged={loadAuthStatus}
        />
      </div>
    );
  }

  const navPrimary: { id: ActiveModule; label: string; icon: typeof BarChart3; badge?: string }[] = [
    { id: 'stats', label: '国服战绩查询', icon: BarChart3 },
    {
      id: 'potg',
      label: '全场最佳管理',
      icon: Film,
      badge: videos.length > 0 ? String(videos.length) : undefined,
    },
  ];

  const navInsights: { id: ActiveModule; label: string; icon: typeof TrendingUp }[] = [
    { id: 'analytics', label: '本地深度分析', icon: TrendingUp },
    { id: 'encounters', label: '历史相遇榜', icon: Users },
  ];

  const ffmpegReady = !!statusData?.status?.ffmpegAvailable;

  return (
    <div className="flex h-screen w-screen overflow-hidden bg-zinc-950 text-zinc-50">
      {/* Left Navigation Sidebar */}
      <aside
        data-app-sidebar="true"
        className={cn(
          'flex flex-col border-r border-zinc-800/90 bg-[#0c0c0f] transition-[width] duration-200 shrink-0 select-none',
          sidebarCollapsed ? 'w-14' : 'w-[208px]',
        )}
      >
        {/* Brand Header */}
        <div className="flex items-center justify-between gap-2 border-b border-zinc-800/80 px-3 h-12 shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="h-7 w-7 rounded-md bg-amber-500 text-zinc-950 font-extrabold text-xs grid place-items-center tracking-tight shrink-0">
              OW
            </div>
            {!sidebarCollapsed && (
              <div className="min-w-0">
                <div className="text-xs font-semibold text-zinc-50 truncate leading-tight">
                  守望先锋小助手
                </div>
                <div className="flex items-center gap-1.5 mt-0.5">
                  <span className="text-[10px] text-zinc-500 font-mono">
                    v{statusData?.appVersion || '--'}
                  </span>
                  {statusData?.appEdition && (
                    <span className="text-[9px] px-1 rounded bg-zinc-800 text-zinc-400">
                      {statusData.appEdition}
                    </span>
                  )}
                </div>
              </div>
            )}
          </div>
          {!sidebarCollapsed && (
            <button
              type="button"
              onClick={() => setSidebarCollapsed(true)}
              title="收起侧边栏"
              className="p-1 rounded text-zinc-500 hover:text-zinc-200 hover:bg-zinc-800/80 cursor-pointer"
            >
              <PanelLeftClose className="h-3.5 w-3.5" />
            </button>
          )}
        </div>

        {/* Navigation Links */}
        <div className="flex-1 overflow-y-auto px-2 py-3 space-y-4">
          {sidebarCollapsed && (
            <div className="flex justify-center">
              <button
                type="button"
                onClick={() => setSidebarCollapsed(false)}
                title="展开侧边栏"
                className="p-1.5 rounded text-zinc-500 hover:text-zinc-200 hover:bg-zinc-800/80 cursor-pointer"
              >
                <PanelLeftOpen className="h-4 w-4" />
              </button>
            </div>
          )}

          <div className="space-y-1">
            {!sidebarCollapsed && (
              <div className="px-2 pb-1 text-[10px] font-medium text-zinc-500 tracking-wide">
                主工作区
              </div>
            )}
            {navPrimary.map((item) => {
              const Icon = item.icon;
              const active = activeModule === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => switchModule(item.id)}
                  title={item.label}
                  className={cn(
                    'w-full flex items-center gap-2.5 rounded-md px-2.5 py-2 text-xs font-medium transition-colors cursor-pointer border',
                    active
                      ? 'bg-zinc-900 text-zinc-50 border-zinc-800 shadow-xs'
                      : 'bg-transparent text-zinc-400 border-transparent hover:bg-zinc-900/60 hover:text-zinc-200',
                    sidebarCollapsed && 'justify-center px-0',
                  )}
                >
                  <Icon
                    className={cn(
                      'h-4 w-4 shrink-0',
                      active ? 'text-amber-400' : 'text-zinc-500',
                    )}
                  />
                  {!sidebarCollapsed && (
                    <>
                      <span className="flex-1 text-left truncate">{item.label}</span>
                      {item.badge && (
                        <span className="text-[10px] px-1.5 py-0.5 rounded bg-zinc-800 text-zinc-400 tabular-nums">
                          {item.badge}
                        </span>
                      )}
                    </>
                  )}
                </button>
              );
            })}
          </div>

          <div className="space-y-1">
            {!sidebarCollapsed && (
              <div className="px-2 pb-1 text-[10px] font-medium text-zinc-500 tracking-wide">
                本地洞察（0 流量）
              </div>
            )}
            {navInsights.map((item) => {
              const Icon = item.icon;
              const active = activeModule === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => switchModule(item.id)}
                  title={item.label}
                  className={cn(
                    'w-full flex items-center gap-2.5 rounded-md px-2.5 py-2 text-xs font-medium transition-colors cursor-pointer border',
                    active
                      ? 'bg-zinc-900 text-zinc-50 border-zinc-800 shadow-xs'
                      : 'bg-transparent text-zinc-400 border-transparent hover:bg-zinc-900/60 hover:text-zinc-200',
                    sidebarCollapsed && 'justify-center px-0',
                  )}
                >
                  <Icon
                    className={cn(
                      'h-4 w-4 shrink-0',
                      active ? 'text-amber-400' : 'text-zinc-500',
                    )}
                  />
                  {!sidebarCollapsed && (
                    <span className="flex-1 text-left truncate">{item.label}</span>
                  )}
                </button>
              );
            })}
          </div>

          <div className="space-y-1">
            {!sidebarCollapsed && (
              <div className="px-2 pb-1 text-[10px] font-medium text-zinc-500 tracking-wide">
                工具与系统
              </div>
            )}
            <button
              type="button"
              onClick={() => setMigrateIniOpen(true)}
              title="目录迁移与游戏录像预设"
              className={cn(
                'w-full flex items-center gap-2.5 rounded-md px-2.5 py-1.5 text-xs text-zinc-400 hover:bg-zinc-900/60 hover:text-zinc-200 transition-colors cursor-pointer',
                sidebarCollapsed && 'justify-center px-0',
              )}
            >
              <FolderSync className="h-3.5 w-3.5 text-zinc-500 shrink-0" />
              {!sidebarCollapsed && <span className="truncate">目录与录像预设</span>}
            </button>
            <button
              type="button"
              onClick={() => setMemoLinksOpen(true)}
              title="账号备忘与国服工具箱"
              className={cn(
                'w-full flex items-center gap-2.5 rounded-md px-2.5 py-1.5 text-xs text-zinc-400 hover:bg-zinc-900/60 hover:text-zinc-200 transition-colors cursor-pointer',
                sidebarCollapsed && 'justify-center px-0',
              )}
            >
              <KeyRound className="h-3.5 w-3.5 text-zinc-500 shrink-0" />
              {!sidebarCollapsed && <span className="truncate">账号备忘 · 工具箱</span>}
            </button>
            <button
              type="button"
              onClick={() => setSettingsOpen(true)}
              title="系统设置与备份"
              className={cn(
                'w-full flex items-center gap-2.5 rounded-md px-2.5 py-1.5 text-xs text-zinc-400 hover:bg-zinc-900/60 hover:text-zinc-200 transition-colors cursor-pointer',
                sidebarCollapsed && 'justify-center px-0',
              )}
            >
              <Settings className="h-3.5 w-3.5 text-zinc-500 shrink-0" />
              {!sidebarCollapsed && <span className="truncate">设置与数据备份</span>}
            </button>
            <button
              type="button"
              onClick={handleManualCheckUpdate}
              title="检查新版本"
              className={cn(
                'w-full flex items-center gap-2.5 rounded-md px-2.5 py-1.5 text-xs text-zinc-400 hover:bg-zinc-900/60 hover:text-zinc-200 transition-colors cursor-pointer',
                sidebarCollapsed && 'justify-center px-0',
              )}
            >
              <Download className="h-3.5 w-3.5 text-zinc-500 shrink-0" />
              {!sidebarCollapsed && <span className="truncate">检查更新</span>}
            </button>
          </div>
        </div>

        {/* Sidebar Footer: Update Notification + FFmpeg Status + Dashen Auth Card */}
        <div className="border-t border-zinc-800/80 p-2 space-y-2 shrink-0">
          {hasVisibleUpdate && updateState && (
            <button
              type="button"
              onClick={() => setUpdateDialogOpen(true)}
              title={`发现新版本 ${updateState.tagName || updateState.latestVersion}`}
              className={cn(
                'w-full flex items-center gap-2 rounded-md border border-amber-500/35 bg-amber-500/12 px-2.5 py-1.5 text-xs text-amber-300 hover:bg-amber-500/20 transition-colors cursor-pointer',
                sidebarCollapsed && 'justify-center px-0',
              )}
            >
              <Sparkles className="h-3.5 w-3.5 shrink-0 text-amber-400" />
              {!sidebarCollapsed && (
                <span className="truncate font-medium">
                  {updateState.status === 'ready'
                    ? '更新就绪 · 点击安装'
                    : updateState.status === 'downloading'
                      ? `下载更新 ${Math.round(updateState.progressPercent)}%`
                      : `新版本 ${updateState.tagName || updateState.latestVersion}`}
                </span>
              )}
            </button>
          )}

          {!ffmpegReady && statusData && (
            <button
              type="button"
              onClick={() => setFfmpegDialogOpen(true)}
              title="未检测到 FFmpeg，点击一键下载配置"
              className={cn(
                'w-full flex items-center gap-2 rounded-md border border-zinc-700/90 bg-zinc-900 px-2.5 py-1.5 text-[11px] text-amber-300 hover:border-amber-500/40 transition-colors cursor-pointer',
                sidebarCollapsed && 'justify-center px-0',
              )}
            >
              <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-amber-400" />
              {!sidebarCollapsed && <span className="truncate">安装 FFmpeg 插件</span>}
            </button>
          )}

          {/* NetEase Dashen Account Card */}
          <button
            type="button"
            onClick={() => setAuthDialogOpen(true)}
            title={
              authStatus?.authorized
                ? `网易大神已授权：${authStatus.savedBattleTag || authStatus.roleId}`
                : '点击登录网易大神以查询国服战绩'
            }
            className={cn(
              'w-full flex items-center gap-2.5 rounded-md border border-zinc-800/90 bg-zinc-900/80 px-2.5 py-2 text-left hover:border-zinc-700 transition-colors cursor-pointer',
              sidebarCollapsed && 'justify-center px-0',
            )}
          >
            {authStatus?.authorized ? (
              <UserCheck className="h-4 w-4 text-emerald-400 shrink-0" />
            ) : (
              <UserX className="h-4 w-4 text-zinc-500 shrink-0" />
            )}
            {!sidebarCollapsed && (
              <div className="min-w-0 flex-1">
                <div className="text-xs font-medium text-zinc-100 truncate">
                  {authStatus?.authorized
                    ? authStatus.savedBattleTag || `Role ${authStatus.roleId}`
                    : '未登录网易大神'}
                </div>
                <div className="flex items-center gap-1.5 mt-0.5 text-[10px]">
                  <span
                    className={cn(
                      'inline-block h-1.5 w-1.5 rounded-full',
                      authStatus?.blocked403
                        ? 'bg-rose-400'
                        : authStatus?.authorized
                          ? 'bg-emerald-400'
                          : 'bg-zinc-500',
                    )}
                  />
                  <span className="text-zinc-400 truncate">
                    {authStatus?.blocked403
                      ? '接口受限'
                      : authStatus?.authorized
                        ? '已授权 · 点击管理'
                        : '点击扫码授权'}
                  </span>
                </div>
              </div>
            )}
          </button>
        </div>
      </aside>

      {/* Main Content Area */}
      <div className="flex-1 flex flex-col min-w-0 overflow-hidden">
        {/* Thin Context Status Strip */}
        <header className="h-10 border-b border-zinc-800/80 bg-zinc-950/90 px-4 flex items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-2 min-w-0">
            <span className="text-xs font-semibold text-zinc-100">
              {activeModule === 'stats' && '国服实时战绩'}
              {activeModule === 'potg' && '全场最佳视频库'}
              {activeModule === 'analytics' && '本地深度分析'}
              {activeModule === 'encounters' && '本地历史相遇榜'}
            </span>
            {statusData?.status && (
              <div className="hidden md:flex items-center gap-1.5">
                <Badge variant={statusData.status.isGameRunning ? 'amber' : 'outline'}>
                  <Gamepad2 className="h-3 w-3" />
                  {statusData.status.isGameRunning ? '守望先锋运行中' : '游戏未运行'}
                </Badge>
                <Badge variant={ffmpegReady ? 'win' : 'outline'}>
                  FFmpeg {ffmpegReady ? `已就绪 (${statusData.status.ffmpegSource})` : '未安装'}
                </Badge>
              </div>
            )}
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            <Button
              variant="ghost"
              size="xs"
              onClick={() => {
                loadStatusAndVideos();
                loadAuthStatus();
              }}
              disabled={loadingStatus}
              title="刷新本地目录与状态"
            >
              <RefreshCw className={cn('h-3.5 w-3.5', loadingStatus && 'animate-spin')} />
              刷新
            </Button>
          </div>
        </header>

        {/* Active Module Scroll Container */}
        <main className="flex-1 overflow-y-auto p-4">
          <div className={cn(activeModule !== 'stats' && 'hidden')}>
            <StatsWorkspace
              authStatus={authStatus}
              seasons={statusData?.seasons || []}
              videos={videos}
              isActive={activeModule === 'stats'}
              syncVersion={statsSyncVersion}
              externalQueryTarget={externalQueryTarget}
              externalCompareTarget={externalCompareTarget}
              onOpenAuthDialog={() => setAuthDialogOpen(true)}
              onOpenVideo={handleOpenVideoFromStats}
              onAuthChanged={loadAuthStatus}
              onNotesChanged={() => setStatsSyncVersion((v) => v + 1)}
            />
          </div>

          <div className={cn(activeModule !== 'potg' && 'hidden')}>
            <PotgWorkspace
              statusData={statusData}
              videos={videos}
              loading={loadingStatus}
              externalOpenVideoId={externalOpenVideoId}
              onClearExternalOpenVideo={() => setExternalOpenVideoId(null)}
              onRefresh={loadStatusAndVideos}
              onOpenMigrateModal={() => setMigrateIniOpen(true)}
              onOpenFfmpegDialog={() => setFfmpegDialogOpen(true)}
            />
          </div>

          {activeModule === 'analytics' && (
            <AnalyticsView onNotesChanged={() => setStatsSyncVersion((v) => v + 1)} />
          )}

          {activeModule === 'encounters' && (
            <EncountersView
              onQueryPlayer={handleQueryPlayerFromEncounter}
              onOpenCompare={handleComparePlayerFromEncounter}
            />
          )}
        </main>
      </div>

      {/* Global Modals */}
      <DashenAuthDialog
        open={authDialogOpen}
        onClose={() => setAuthDialogOpen(false)}
        authStatus={authStatus}
        onAuthChanged={loadAuthStatus}
        onCacheCleared={() => setStatsSyncVersion((v) => v + 1)}
      />

      <UpdateDialog
        open={updateDialogOpen}
        onClose={() => setUpdateDialogOpen(false)}
        updateState={updateState}
        onStateChange={setUpdateState}
      />

      <FfmpegSetupDialog
        open={ffmpegDialogOpen}
        onClose={() => setFfmpegDialogOpen(false)}
        settings={statusData?.settings || null}
        onCompleted={async () => {
          await loadStatusAndVideos();
        }}
      />

      <MigrateAndIniModal
        open={migrateIniOpen}
        onClose={() => setMigrateIniOpen(false)}
        status={statusData?.status || null}
        settings={statusData?.settings || null}
        onRefresh={loadStatusAndVideos}
      />

      <MemoAndLinksModal
        open={memoLinksOpen}
        onClose={() => setMemoLinksOpen(false)}
        heroes={statusData?.heroes || []}
      />

      <SettingsModal
        open={settingsOpen}
        onClose={() => setSettingsOpen(false)}
        settings={statusData?.settings || null}
        status={statusData?.status || null}
        appVersion={statusData?.appVersion}
        appEdition={statusData?.appEdition}
        onRefresh={loadStatusAndVideos}
        onBackupImported={() => setStatsSyncVersion((v) => v + 1)}
        onOpenFfmpegDialog={() => {
          setSettingsOpen(false);
          setFfmpegDialogOpen(true);
        }}
        onCheckUpdate={() => {
          setSettingsOpen(false);
          handleManualCheckUpdate();
        }}
      />
    </div>
  );
}
