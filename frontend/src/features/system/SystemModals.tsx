import React, { useEffect, useState } from 'react';
import {
  FolderSync,
  FolderOpen,
  AlertTriangle,
  Sliders,
  KeyRound,
  Plus,
  Trash2,
  Download,
  Upload,
  ExternalLink,
  RefreshCw,
  HardDrive,
  Database,
  Film,
  Save,
  Loader2,
  RotateCcw,
} from 'lucide-react';
import { Dialog } from '@/components/ui/dialog';
import { Button, Badge, Input, Select, SegmentedControl } from '@/components/ui/primitives';
import { useToast } from '@/components/ui/toast';
import { apiDelete, apiGet, apiPost } from '@/lib/api';
import { copyTextSafe, formatBytes } from '@/lib/utils';
import type {
  AccountControlMemo,
  AppSettings,
  HeroControlEntry,
  MovieExportConfig,
  OverwatchStatus,
} from '@/types/api';

// ============================================================
// 1. MigrateAndIniModal
// ============================================================

export interface MigrateAndIniModalProps {
  open: boolean;
  onClose: () => void;
  status: OverwatchStatus | null;
  settings: AppSettings | null;
  onRefresh: () => Promise<void>;
}

export function MigrateAndIniModal({
  open,
  onClose,
  status,
  settings,
  onRefresh,
}: MigrateAndIniModalProps) {
  const { toast } = useToast();
  const [tab, setTab] = useState<'migrate' | 'ini'>('migrate');

  // Migrate state
  const [targetDir, setTargetDir] = useState('');
  const [deleteSource, setDeleteSource] = useState(false);
  const [forceWhileRunning, setForceWhileRunning] = useState(false);
  const [migrating, setMigrating] = useState(false);
  const [migrateResult, setMigrateResult] = useState<{
    message: string;
    backupIniPath?: string;
    movedCount?: number;
  } | null>(null);

  // INI MovieExport state
  const [iniConfig, setIniConfig] = useState<MovieExportConfig | null>(null);
  const [loadingIni, setLoadingIni] = useState(false);
  const [iniError, setIniError] = useState('');
  const [iniBackupPath, setIniBackupPath] = useState('');
  const [savingIni, setSavingIni] = useState(false);

  const loadIniConfig = () => {
    setLoadingIni(true);
    setIniError('');
    apiGet<MovieExportConfig>('/api/ini/movie-export')
      .then((cfg) => setIniConfig(cfg))
      .catch((err) => {
        const msg = err?.message || '读取画质配置失败';
        setIniError(msg);
        toast(msg, 'error');
      })
      .finally(() => setLoadingIni(false));
  };

  useEffect(() => {
    if (!open) return;
    if (tab === 'ini') {
      loadIniConfig();
    }
  }, [open, tab]);

  const handlePickTarget = async () => {
    try {
      const res = await apiPost<{ path: string }>('/api/dialog/pick-folder', {
        initialDir: targetDir || status?.activeVideoPath || '',
      });
      if (res?.path) setTargetDir(res.path);
    } catch (err: any) {
      toast(err?.message || '打开目录选择失败', 'error');
    }
  };

  const handleMigrate = async () => {
    if (!targetDir.trim()) {
      toast('请先选择目标目录', 'error');
      return;
    }
    setMigrating(true);
    setMigrateResult(null);
    try {
      const res = await apiPost<{
        success: boolean;
        message?: string;
        movedCount?: number;
        backupIniPath?: string;
      }>('/api/migrate', {
        targetDir: targetDir.trim(),
        deleteSource,
        forceWhileRunning,
      });
      const msg = res?.message || '目录迁移已完成';
      setMigrateResult({ message: msg, backupIniPath: res?.backupIniPath, movedCount: res?.movedCount });
      toast(msg, 'success');
      await onRefresh();
    } catch (err: any) {
      toast(err?.message || '迁移失败', 'error');
    } finally {
      setMigrating(false);
    }
  };

  const handleSwitchBrowseOnly = async () => {
    if (!targetDir.trim() || !settings) {
      toast('请先选择要浏览的目录', 'error');
      return;
    }
    try {
      await apiPost('/api/settings', { ...settings, customVideoDir: targetDir.trim() });
      toast('已切换浏览目录（未修改游戏 INI）', 'success');
      await onRefresh();
    } catch (err: any) {
      toast(err?.message || '切换目录失败', 'error');
    }
  };

  const handleRestoreFollowGame = async () => {
    if (!settings) return;
    try {
      await apiPost('/api/settings', { ...settings, customVideoDir: '' });
      toast('已恢复跟随游戏默认录像目录', 'success');
      await onRefresh();
    } catch (err: any) {
      toast(err?.message || '恢复失败', 'error');
    }
  };

  const handleSaveIni = async () => {
    if (!iniConfig) return;
    setSavingIni(true);
    try {
      const res = await apiPost<{
        success: boolean;
        message?: string;
        backupIniPath?: string;
        config?: MovieExportConfig;
      }>('/api/ini/movie-export', iniConfig);
      if (res?.backupIniPath) setIniBackupPath(res.backupIniPath);
      if (res?.config) setIniConfig(res.config);
      toast(res?.message || '已保存画质预设并自动备份 INI', 'success');
      await onRefresh();
    } catch (err: any) {
      toast(err?.message || '保存画质预设失败', 'error');
    } finally {
      setSavingIni(false);
    }
  };

  const applyIniPreset = (preset: '1080p60_hw' | '1440p60_ss2' | '720p30_lite') => {
    if (!iniConfig) return;
    if (preset === '1080p60_hw') {
      setIniConfig({ ...iniConfig, height: '1080', fps: '60', quality: '2', superSample: '1', type: '0', useHardware: '1' });
    } else if (preset === '1440p60_ss2') {
      setIniConfig({ ...iniConfig, height: '1440', fps: '60', quality: '3', superSample: '2', type: '0', useHardware: '1' });
    } else {
      setIniConfig({ ...iniConfig, height: '720', fps: '30', quality: '1', superSample: '1', type: '0', useHardware: '1' });
    }
  };

  return (
    <Dialog
      open={open}
      onClose={onClose}
      maxWidth="max-w-2xl"
      title={
        <div className="flex items-center gap-2">
          <FolderSync className="h-4 w-4 text-amber-400" />
          <span>录像目录与画质设置</span>
        </div>
      }
      footer={
        <Button variant="primary" onClick={onClose}>
          关闭
        </Button>
      }
    >
      <div className="space-y-4">
        <SegmentedControl
          value={tab}
          onChange={setTab}
          options={[
            { value: 'migrate', label: '视频目录迁移与切换' },
            { value: 'ini', label: '游戏内录像画质 [MovieExport.1]' },
          ]}
        />

        {tab === 'migrate' && (
          <div className="space-y-4">
            {status?.isGameRunning && (
              <div className="flex items-start gap-2.5 rounded-lg border border-amber-500/35 bg-amber-500/10 p-3 text-xs text-amber-200">
                <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5 text-amber-400" />
                <div>
                  检测到《守望先锋》正在运行。修改 <code>Settings_v0.ini</code> 建议先退出游戏，或勾选下方“强制操作”。
                </div>
              </div>
            )}

            <div className="rounded-lg border border-zinc-800 bg-zinc-900/50 p-3 space-y-2 text-xs">
              <div className="flex items-start justify-between gap-3">
                <span className="text-zinc-500 shrink-0">当前活动目录</span>
                <span className="font-mono text-[11px] text-zinc-100 break-all text-right">
                  {status?.activeVideoPath || '-'}
                </span>
              </div>
              <div className="flex items-start justify-between gap-3">
                <span className="text-zinc-500 shrink-0">目录录像统计</span>
                <span className="text-[11px] text-zinc-200 tabular-nums text-right">
                  {status ? `${status.videoCount} 条 · ${formatBytes(status.totalSizeBytes)}` : '-'}
                </span>
              </div>
              <div className="flex items-start justify-between gap-3">
                <span className="text-zinc-500 shrink-0">游戏配置文件</span>
                <span className="font-mono text-[11px] text-zinc-400 break-all text-right">
                  {status?.settingsIniPath || '-'}
                  {status && (
                    <Badge variant={status.settingsIniExists ? 'win' : 'amber'} className="ml-1.5 align-middle">
                      {status.settingsIniExists ? '存在' : '未找到'}
                    </Badge>
                  )}
                </span>
              </div>
              <div className="flex items-start justify-between gap-3">
                <span className="text-zinc-500 shrink-0">游戏 INI 目录</span>
                <span className="font-mono text-[11px] text-zinc-400 break-all text-right">
                  {status?.iniVideoPath || '（未在 INI 中显式配置）'}
                </span>
              </div>
              <div className="flex items-start justify-between gap-3">
                <span className="text-zinc-500 shrink-0">系统默认目录</span>
                <span className="font-mono text-[11px] text-zinc-400 break-all text-right">
                  {status?.defaultVideoPath || '-'}
                </span>
              </div>
            </div>

            {migrateResult && (
              <div className="rounded-lg border border-emerald-500/30 bg-emerald-500/10 p-3 text-xs text-emerald-200 space-y-1">
                <div className="font-medium">{migrateResult.message}</div>
                {migrateResult.backupIniPath && (
                  <div className="text-[11px] text-emerald-100/80 font-mono break-all">
                    原 INI 已备份至：{migrateResult.backupIniPath}
                  </div>
                )}
              </div>
            )}

            <div className="space-y-2">
              <label className="text-xs font-medium text-zinc-200">目标录像目录</label>
              <div className="flex gap-2">
                <Input
                  value={targetDir}
                  onChange={(e) => setTargetDir(e.target.value)}
                  placeholder="例如：D:\Overwatch\Highlights"
                />
                <Button variant="outline" onClick={handlePickTarget}>
                  <FolderOpen className="h-3.5 w-3.5" />
                  浏览
                </Button>
              </div>
            </div>

            <div className="flex flex-wrap gap-4 text-xs text-zinc-300">
              <label className="inline-flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={deleteSource}
                  onChange={(e) => setDeleteSource(e.target.checked)}
                  className="accent-amber-500"
                />
                迁移成功后删除源目录中的已复制视频
              </label>
              <label className="inline-flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={forceWhileRunning}
                  onChange={(e) => setForceWhileRunning(e.target.checked)}
                  className="accent-amber-500"
                />
                游戏运行时也强制执行
              </label>
            </div>

            <div className="flex flex-wrap items-center gap-2 pt-1">
              <Button variant="amber" onClick={handleMigrate} disabled={migrating}>
                {migrating ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <FolderSync className="h-3.5 w-3.5" />}
                无感迁移并更新 INI
              </Button>
              <Button variant="outline" onClick={handleSwitchBrowseOnly}>
                仅切换浏览目录
              </Button>
              {settings?.customVideoDir && (
                <Button variant="ghost" onClick={handleRestoreFollowGame}>
                  <RotateCcw className="h-3.5 w-3.5" />
                  恢复跟随游戏目录
                </Button>
              )}
            </div>
          </div>
        )}

        {tab === 'ini' && (
          <div className="space-y-4">
            {loadingIni ? (
              <div className="flex items-center justify-center gap-2 py-8 text-xs text-zinc-400">
                <Loader2 className="h-4 w-4 animate-spin text-amber-400" />
                正在读取 Settings_v0.ini...
              </div>
            ) : iniError ? (
              <div className="flex flex-col items-center justify-center gap-2 py-8 text-xs text-rose-300">
                <div>{iniError}</div>
                <Button size="xs" variant="outline" onClick={loadIniConfig}>
                  <RefreshCw className="h-3 w-3" />
                  重试读取
                </Button>
              </div>
            ) : !iniConfig ? (
              <div className="text-xs text-zinc-500 py-6 text-center">未读取到配置信息</div>
            ) : (
              <>
                {(iniConfig.isGameRunning || status?.isGameRunning) && (
                  <div className="flex items-start gap-2.5 rounded-lg border border-amber-500/35 bg-amber-500/10 p-3 text-xs text-amber-200">
                    <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5 text-amber-400" />
                    <div>检测到《守望先锋》正在运行，建议退出游戏后再修改 INI 并重启生效。</div>
                  </div>
                )}

                {!iniConfig.iniExists && (
                  <div className="flex items-start gap-2.5 rounded-lg border border-rose-500/30 bg-rose-500/10 p-3 text-xs text-rose-200">
                    <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5 text-rose-400" />
                    <div>未检测到 Settings_v0.ini，请先启动一次游戏以生成配置文件。</div>
                  </div>
                )}

                <div className="rounded-lg border border-zinc-800 bg-zinc-900/50 p-3 text-[11px] text-zinc-400 leading-relaxed space-y-1">
                  <div>保存前会自动备份原配置文件至同目录，不会触碰游戏二进制文件。重启游戏后生效。</div>
                  <div className="font-mono text-zinc-300 break-all">{iniConfig.iniPath}</div>
                  {iniBackupPath && (
                    <div className="font-mono text-emerald-300 break-all">最近备份：{iniBackupPath}</div>
                  )}
                </div>

                <div className="flex flex-wrap items-center gap-1.5 text-xs">
                  <span className="text-[11px] text-zinc-500 mr-1">快捷预设：</span>
                  <Button size="xs" variant="outline" onClick={() => applyIniPreset('1080p60_hw')}>
                    1080p60 硬件加速
                  </Button>
                  <Button size="xs" variant="outline" onClick={() => applyIniPreset('1440p60_ss2')}>
                    1440p60 2x 超采
                  </Button>
                  <Button size="xs" variant="outline" onClick={() => applyIniPreset('720p30_lite')}>
                    720p30 轻量
                  </Button>
                </div>

                <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
                  <div className="space-y-1">
                    <label className="text-[11px] text-zinc-400">分辨率高度 (Height)</label>
                    <Select
                      className="w-full"
                      value={iniConfig.height}
                      onChange={(e) => setIniConfig({ ...iniConfig, height: e.target.value })}
                    >
                      <option value="">保持默认/不修改</option>
                      <option value="720">720p</option>
                      <option value="1080">1080p</option>
                      <option value="1440">1440p (2K)</option>
                      <option value="2160">2160p (4K)</option>
                    </Select>
                  </div>
                  <div className="space-y-1">
                    <label className="text-[11px] text-zinc-400">帧率 (FPS)</label>
                    <Select
                      className="w-full"
                      value={iniConfig.fps}
                      onChange={(e) => setIniConfig({ ...iniConfig, fps: e.target.value })}
                    >
                      <option value="">保持默认/不修改</option>
                      <option value="30">30 FPS</option>
                      <option value="60">60 FPS</option>
                    </Select>
                  </div>
                  <div className="space-y-1">
                    <label className="text-[11px] text-zinc-400">画质 (Quality)</label>
                    <Select
                      className="w-full"
                      value={iniConfig.quality}
                      onChange={(e) => setIniConfig({ ...iniConfig, quality: e.target.value })}
                    >
                      <option value="">保持默认/不修改</option>
                      <option value="0">低 (0)</option>
                      <option value="1">中 (1)</option>
                      <option value="2">高 (2)</option>
                      <option value="3">极高 (3)</option>
                    </Select>
                  </div>
                  <div className="space-y-1">
                    <label className="text-[11px] text-zinc-400">超采样 (SuperSample)</label>
                    <Select
                      className="w-full"
                      value={iniConfig.superSample}
                      onChange={(e) => setIniConfig({ ...iniConfig, superSample: e.target.value })}
                    >
                      <option value="">保持默认/不修改</option>
                      <option value="1">1x</option>
                      <option value="2">2x</option>
                      <option value="3">3x</option>
                    </Select>
                  </div>
                  <div className="space-y-1">
                    <label className="text-[11px] text-zinc-400">导出格式 (Type)</label>
                    <Select
                      className="w-full"
                      value={iniConfig.type}
                      onChange={(e) => setIniConfig({ ...iniConfig, type: e.target.value })}
                    >
                      <option value="">保持默认/不修改</option>
                      <option value="0">MP4 (0)</option>
                      <option value="1">WebM (1)</option>
                    </Select>
                  </div>
                  <div className="space-y-1">
                    <label className="text-[11px] text-zinc-400">硬件加速 (UseHardware)</label>
                    <Select
                      className="w-full"
                      value={iniConfig.useHardware}
                      onChange={(e) => setIniConfig({ ...iniConfig, useHardware: e.target.value })}
                    >
                      <option value="">保持默认/不修改</option>
                      <option value="1">开启 (1)</option>
                      <option value="0">关闭 (0)</option>
                    </Select>
                  </div>
                </div>
                <div className="flex justify-end">
                  <Button variant="amber" onClick={handleSaveIni} disabled={savingIni}>
                    {savingIni ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Save className="h-3.5 w-3.5" />}
                    保存录像画质预设
                  </Button>
                </div>
              </>
            )}
          </div>
        )}
      </div>
    </Dialog>
  );
}

// ============================================================
// 2. MemoAndLinksModal
// ============================================================

const OW_WEB_TOOL_GROUPS: Array<{
  title: string;
  items: Array<{ name: string; tag: string; variant: 'amber' | 'info' | 'default'; url: string; desc: string }>;
}> = [
  {
    title: '国服官方与战绩查询',
    items: [
      { name: '守望先锋国服官网', tag: '国服官方', variant: 'amber', url: 'https://ow.blizzard.cn/', desc: '国服官方主页、版本更新补丁与最新活动公告。' },
      { name: '国服官方英雄榜（胜率/选取率）', tag: '国服官方', variant: 'amber', url: 'https://ow.blizzard.cn/herolist/', desc: '官方国服各分段英雄胜率、登场率、KDA 数据榜（每日更新）。' },
      { name: '网易大神 · 守望先锋战绩工具', tag: '国服战绩', variant: 'amber', url: 'https://ds.163.com/', desc: '绑定国服战网后可查个人生涯、逐局详细复盘、含金量评估与排行榜。' },
      { name: '国服官方新闻站', tag: '国服官方', variant: 'amber', url: 'https://ow.blizzard.cn/news/', desc: '查看国服停服补偿说明、赛事公告、平衡性蓝贴汇总。' },
      { name: '暴雪官方英雄数据统计（繁中）', tag: '官方全球', variant: 'info', url: 'https://overwatch.blizzard.com/zh-tw/rates/', desc: '暴雪国际服官方分大区/分地图英雄胜率与选取率面板。' },
    ],
  },
  {
    title: '第三方数据、角斗领域与工坊工具',
    items: [
      { name: 'OWTICS.GG Meta 数据站', tag: '国际服参考', variant: 'info', url: 'https://owtics.gg/', desc: '按段位、模式与补丁统计全球英雄 Meta 强度梯度与趋势。' },
      { name: 'OW Hero Stats', tag: '国际服参考', variant: 'info', url: 'https://owherostats.com/', desc: '全球英雄胜率、选取率与竞技 Ban 率榜单对比查询。' },
      { name: 'StadiumBuilds.io', tag: '角斗领域', variant: 'default', url: 'https://stadiumbuilds.io/', desc: '角斗领域（Stadium）模式各英雄热门出装与威能流派分享。' },
      { name: 'Workshop.codes 工坊代码库', tag: '工坊代码', variant: 'default', url: 'https://workshop.codes/', desc: '全球最全的练枪房（如 VAXTA）、身法跑酷与自定义模式代码站。' },
      { name: 'OverFast API（开源数据接口）', tag: '开源接口', variant: 'info', url: 'https://overfast-api.tekrop.fr/', desc: '面向开发者的开源守望先锋英雄/地图/战绩 JSON API 文档。' },
    ],
  },
  {
    title: '中文核心社区与百科资料',
    items: [
      { name: 'NGA 守望先锋专区', tag: '中文社区', variant: 'default', url: 'https://bbs.nga.cn/thread.php?fid=459', desc: '国服玩家攻略讨论、组队招募、赛事热议与工坊/外设经验贴。' },
      { name: '灰机 Wiki · 守望先锋中文资料库', tag: '中文百科', variant: 'default', url: 'https://ow.huijiwiki.com/', desc: '全英雄详细数值、技能机制、国服回归版本历史与皮肤图鉴。' },
      { name: 'Liquipedia Overwatch', tag: '赛事百科', variant: 'info', url: 'https://liquipedia.net/overwatch/Main_Page', desc: 'OWCS 全球与国服赛区赛程、战队阵容、选手与历届成绩查询。' },
    ],
  },
];

function emptyMemo(): AccountControlMemo {
  return {
    id: '',
    accountName: '',
    battleTag: '',
    mouseDpi: 800,
    globalSensitivity: 5,
    scopedSensitivity: 37.89,
    crosshairType: '十字准星',
    crosshairColor: '绿色',
    crosshairThickness: '1',
    crosshairLength: '6',
    crosshairGap: '4',
    crosshairOpacity: '100',
    crosshairDotSize: '2',
    generalNotes: '',
    heroOverrides: [],
  };
}

export interface MemoAndLinksModalProps {
  open: boolean;
  onClose: () => void;
  heroes: string[];
}

export function MemoAndLinksModal({ open, onClose, heroes }: MemoAndLinksModalProps) {
  const { toast } = useToast();
  const [tab, setTab] = useState<'memo' | 'links'>('memo');
  const [memos, setMemos] = useState<AccountControlMemo[]>([]);
  const [detectedAccounts, setDetectedAccounts] = useState<string[]>([]);
  const [editing, setEditing] = useState<AccountControlMemo>(emptyMemo());
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);

  const loadMemos = async () => {
    setLoading(true);
    try {
      const res = await apiGet<{ memos: AccountControlMemo[]; detectedAccounts?: string[] }>(
        '/api/memos/controls',
      );
      setMemos(res?.memos || []);
      setDetectedAccounts(res?.detectedAccounts || []);
    } catch (err: any) {
      toast(err?.message || '读取备忘录失败', 'error');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (open && tab === 'memo') loadMemos();
  }, [open, tab]);

  const edpi =
    editing.mouseDpi > 0 && editing.globalSensitivity > 0
      ? editing.mouseDpi * editing.globalSensitivity
      : 0;
  const cmPer360 = edpi > 0 ? 138545.4545 / edpi : 0;

  const handleSave = async () => {
    if (!editing.accountName.trim()) {
      toast('请填写账号名称或代号', 'error');
      return;
    }
    setSaving(true);
    try {
      const res = await apiPost<{ ok: boolean; memo: AccountControlMemo }>(
        '/api/memos/controls',
        editing,
      );
      toast('已保存键位备忘录', 'success');
      if (res?.memo) setEditing(res.memo);
      await loadMemos();
    } catch (err: any) {
      toast(err?.message || '保存失败', 'error');
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async (m: AccountControlMemo) => {
    if (!window.confirm(`确定删除账号「${m.accountName}」的键位备忘录？`)) return;
    try {
      await apiDelete(`/api/memos/controls?id=${encodeURIComponent(m.id)}`);
      toast('已删除备忘录', 'info');
      if (editing.id === m.id) setEditing(emptyMemo());
      await loadMemos();
    } catch (err: any) {
      toast(err?.message || '删除失败', 'error');
    }
  };

  const handleCopySummary = async () => {
    const lines = [
      `账号：${editing.accountName || '-'}${editing.battleTag ? ` (${editing.battleTag})` : ''}`,
      `DPI：${editing.mouseDpi} · 全局灵敏度：${editing.globalSensitivity} · eDPI：${Math.round(edpi)} · cm/360°：${cmPer360 > 0 ? cmPer360.toFixed(1) : '-'} cm`,
      `开镜相对灵敏度：${editing.scopedSensitivity ?? '-'}`,
      `准星：${editing.crosshairType} / ${editing.crosshairColor} / 粗${editing.crosshairThickness} 长${editing.crosshairLength} 隙${editing.crosshairGap} 透明度${editing.crosshairOpacity}% 点${editing.crosshairDotSize}`,
    ];
    if (editing.heroOverrides.length > 0) {
      lines.push('单英雄设置：');
      for (const ov of editing.heroOverrides) {
        lines.push(
          `  - ${ov.hero}: 灵${ov.sensitivity ?? '-'} / 开镜${ov.scopedSensitivity ?? '-'} / 准星:${ov.crosshairNote || '-'} / 键位:${ov.keybindNote || '-'}`,
        );
      }
    }
    if (editing.generalNotes) lines.push(`备注：${editing.generalNotes}`);
    const ok = await copyTextSafe(lines.join('\n'));
    toast(ok ? '已复制键位配置摘要' : '复制失败', ok ? 'success' : 'error');
  };

  const handleExportJson = () => {
    const blob = new Blob([JSON.stringify({ memos }, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `ow-control-memos-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleImportJson = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      const raw = JSON.parse(await file.text());
      const list = Array.isArray(raw) ? raw : raw?.memos;
      if (!Array.isArray(list) || list.length === 0) {
        toast('导入文件中未找到有效备忘录', 'error');
        return;
      }
      const res = await apiPost<{ ok: boolean; count: number }>('/api/memos/controls/import', {
        memos: list,
      });
      toast(`成功导入 ${res.count} 条备忘录`, 'success');
      await loadMemos();
    } catch (err: any) {
      toast(err?.message || '导入失败', 'error');
    }
  };

  const handleAddOverride = () => {
    const next: HeroControlEntry = {
      hero: heroes[0] || '',
      sensitivity: editing.globalSensitivity,
      scopedSensitivity: editing.scopedSensitivity ?? null,
      crosshairNote: '',
      keybindNote: '',
    };
    setEditing({ ...editing, heroOverrides: [...editing.heroOverrides, next] });
  };

  const handleOpenLink = async (url: string) => {
    try {
      await apiPost('/api/open-url', { url });
    } catch (err: any) {
      toast(err?.message || '打开链接失败', 'error');
    }
  };

  return (
    <Dialog
      open={open}
      onClose={onClose}
      maxWidth="max-w-3xl"
      title={
        <div className="flex items-center gap-2">
          <KeyRound className="h-4 w-4 text-amber-400" />
          <span>账号键位备忘录 & 国服工具箱</span>
        </div>
      }
      footer={
        <Button variant="primary" onClick={onClose}>
          关闭
        </Button>
      }
    >
      <div className="space-y-4">
        <SegmentedControl
          value={tab}
          onChange={setTab}
          options={[
            { value: 'memo', label: '账号与键位备忘录' },
            { value: 'links', label: '国服工具箱' },
          ]}
        />

        {tab === 'memo' && (
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            <div className="rounded-lg border border-zinc-800 bg-zinc-900/40 p-2.5 space-y-2">
              <div className="flex items-center justify-between">
                <span className="text-xs font-medium text-zinc-200">已保存账号</span>
                <Button size="xs" variant="outline" onClick={() => setEditing(emptyMemo())}>
                  <Plus className="h-3 w-3" />
                  新建
                </Button>
              </div>
              <div className="space-y-1.5 max-h-64 overflow-y-auto">
                {loading ? (
                  <div className="text-xs text-zinc-500 py-4 text-center">加载中...</div>
                ) : memos.length === 0 ? (
                  <div className="text-xs text-zinc-500 py-4 text-center">暂无备忘录</div>
                ) : (
                  memos.map((m) => (
                    <div
                      key={m.id}
                      onClick={() => setEditing(m)}
                      className={`flex items-center justify-between gap-2 rounded-md border px-2.5 py-2 text-xs cursor-pointer transition-colors ${
                        editing.id === m.id
                          ? 'border-amber-500/40 bg-amber-500/10 text-zinc-100'
                          : 'border-zinc-800 bg-zinc-950/60 text-zinc-300 hover:bg-zinc-800/60'
                      }`}
                    >
                      <div className="min-w-0">
                        <div className="font-medium truncate">{m.accountName}</div>
                        <div className="text-[10px] text-zinc-500 truncate">
                          {m.mouseDpi} DPI · {m.globalSensitivity} sens
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          handleDelete(m);
                        }}
                        className="text-zinc-500 hover:text-rose-400 p-1 cursor-pointer"
                      >
                        <Trash2 className="h-3 w-3" />
                      </button>
                    </div>
                  ))
                )}
              </div>
              <div className="flex gap-1.5 pt-1 border-t border-zinc-800/80">
                <Button size="xs" variant="ghost" className="flex-1" onClick={handleExportJson}>
                  <Download className="h-3 w-3" />
                  导出
                </Button>
                <label className="flex-1">
                  <span className="inline-flex h-6 w-full items-center justify-center gap-1 rounded-md px-2 text-[11px] font-medium text-zinc-400 hover:bg-zinc-800/80 hover:text-zinc-100 cursor-pointer">
                    <Upload className="h-3 w-3" />
                    导入
                  </span>
                  <input type="file" accept=".json" className="hidden" onChange={handleImportJson} />
                </label>
              </div>
            </div>

            <div className="md:col-span-2 space-y-3 rounded-lg border border-zinc-800 bg-zinc-900/40 p-3">
              {detectedAccounts.length > 0 && (
                <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                  <span className="text-zinc-500">本机战网账号：</span>
                  {detectedAccounts.map((acc) => (
                    <button
                      key={acc}
                      type="button"
                      onClick={() =>
                        setEditing((prev) => ({
                          ...prev,
                          accountName: prev.accountName || acc,
                          battleTag: acc,
                        }))
                      }
                      className="rounded border border-zinc-700 bg-zinc-950 px-1.5 py-0.5 text-zinc-300 hover:border-amber-500/50 hover:text-amber-300 cursor-pointer"
                    >
                      {acc}
                    </button>
                  ))}
                </div>
              )}

              <div className="grid grid-cols-2 gap-2.5">
                <div className="space-y-1">
                  <label className="text-[11px] text-zinc-400">账号代号 *</label>
                  <Input
                    value={editing.accountName}
                    onChange={(e) => setEditing({ ...editing, accountName: e.target.value })}
                    placeholder="主号 / 小号"
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-[11px] text-zinc-400">战网 Tag</label>
                  <Input
                    value={editing.battleTag}
                    onChange={(e) => setEditing({ ...editing, battleTag: e.target.value })}
                    placeholder="Player#51234"
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                <div className="space-y-1">
                  <label className="text-[11px] text-zinc-400">鼠标 DPI</label>
                  <Input
                    type="number"
                    value={editing.mouseDpi}
                    onChange={(e) => setEditing({ ...editing, mouseDpi: Number(e.target.value) || 0 })}
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-[11px] text-zinc-400">全局灵敏度</label>
                  <Input
                    type="number"
                    step="0.01"
                    value={editing.globalSensitivity}
                    onChange={(e) => setEditing({ ...editing, globalSensitivity: Number(e.target.value) || 0 })}
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-[11px] text-zinc-400">eDPI</label>
                  <div className="h-8 flex items-center rounded-md border border-zinc-800 bg-zinc-950 px-2.5 text-xs font-mono text-zinc-200 tabular-nums">
                    {edpi > 0 ? Math.round(edpi) : '-'}
                  </div>
                </div>
                <div className="space-y-1">
                  <label className="text-[11px] text-zinc-400">cm/360°</label>
                  <div className="h-8 flex items-center rounded-md border border-zinc-800 bg-zinc-950 px-2.5 text-xs font-mono text-amber-300 tabular-nums">
                    {cmPer360 > 0 ? `${cmPer360.toFixed(1)} cm` : '-'}
                  </div>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2 text-xs">
                <span className="text-[11px] text-zinc-400 shrink-0">全局开镜相对灵敏度：</span>
                <Input
                  type="number"
                  step="0.01"
                  className="h-7 w-24 text-[11px]"
                  value={editing.scopedSensitivity ?? ''}
                  onChange={(e) =>
                    setEditing({
                      ...editing,
                      scopedSensitivity: e.target.value ? Number(e.target.value) : null,
                    })
                  }
                />
                <Button
                  size="xs"
                  variant="outline"
                  onClick={() => setEditing({ ...editing, scopedSensitivity: 37.89 })}
                >
                  37.89 (安娜/黑百合)
                </Button>
                <Button
                  size="xs"
                  variant="outline"
                  onClick={() => setEditing({ ...editing, scopedSensitivity: 51.47 })}
                >
                  51.47 (艾什)
                </Button>
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-5 gap-2">
                <div className="space-y-1">
                  <label className="text-[10px] text-zinc-500">准星样式</label>
                  <Input value={editing.crosshairType} onChange={(e) => setEditing({ ...editing, crosshairType: e.target.value })} />
                </div>
                <div className="space-y-1">
                  <label className="text-[10px] text-zinc-500">颜色</label>
                  <Input value={editing.crosshairColor} onChange={(e) => setEditing({ ...editing, crosshairColor: e.target.value })} />
                </div>
                <div className="space-y-1">
                  <label className="text-[10px] text-zinc-500">粗细 / 长度</label>
                  <div className="flex gap-1">
                    <Input value={editing.crosshairThickness} onChange={(e) => setEditing({ ...editing, crosshairThickness: e.target.value })} placeholder="粗" />
                    <Input value={editing.crosshairLength} onChange={(e) => setEditing({ ...editing, crosshairLength: e.target.value })} placeholder="长" />
                  </div>
                </div>
                <div className="space-y-1">
                  <label className="text-[10px] text-zinc-500">间隙 / 中心点</label>
                  <div className="flex gap-1">
                    <Input value={editing.crosshairGap} onChange={(e) => setEditing({ ...editing, crosshairGap: e.target.value })} placeholder="隙" />
                    <Input value={editing.crosshairDotSize} onChange={(e) => setEditing({ ...editing, crosshairDotSize: e.target.value })} placeholder="点" />
                  </div>
                </div>
                <div className="space-y-1">
                  <label className="text-[10px] text-zinc-500">不透明度 %</label>
                  <Input
                    value={editing.crosshairOpacity}
                    onChange={(e) => setEditing({ ...editing, crosshairOpacity: e.target.value })}
                    placeholder="100"
                  />
                </div>
              </div>

              <div className="space-y-1.5">
                <div className="flex items-center justify-between">
                  <label className="text-[11px] text-zinc-400">单英雄独立灵敏度 / 准星 / 键位覆盖</label>
                  <Button size="xs" variant="ghost" onClick={handleAddOverride}>
                    <Plus className="h-3 w-3" />
                    添加英雄
                  </Button>
                </div>
                {editing.heroOverrides.length > 0 && (
                  <div className="space-y-1.5 max-h-36 overflow-y-auto pr-1">
                    {editing.heroOverrides.map((ov, idx) => (
                      <div key={idx} className="grid grid-cols-12 gap-1 items-center">
                        <Select
                          className="h-7 text-[11px] col-span-3"
                          value={ov.hero}
                          onChange={(e) => {
                            const copy = [...editing.heroOverrides];
                            copy[idx] = { ...ov, hero: e.target.value };
                            setEditing({ ...editing, heroOverrides: copy });
                          }}
                        >
                          {heroes.map((h) => (
                            <option key={h} value={h}>{h}</option>
                          ))}
                        </Select>
                        <Input
                          type="number"
                          step="0.01"
                          className="h-7 text-[11px] col-span-2"
                          placeholder="灵敏度"
                          value={ov.sensitivity ?? ''}
                          onChange={(e) => {
                            const copy = [...editing.heroOverrides];
                            copy[idx] = { ...ov, sensitivity: e.target.value ? Number(e.target.value) : null };
                            setEditing({ ...editing, heroOverrides: copy });
                          }}
                        />
                        <Input
                          type="number"
                          step="0.01"
                          className="h-7 text-[11px] col-span-2"
                          placeholder="开镜"
                          value={ov.scopedSensitivity ?? ''}
                          onChange={(e) => {
                            const copy = [...editing.heroOverrides];
                            copy[idx] = { ...ov, scopedSensitivity: e.target.value ? Number(e.target.value) : null };
                            setEditing({ ...editing, heroOverrides: copy });
                          }}
                        />
                        <Input
                          className="h-7 text-[11px] col-span-2"
                          placeholder="准星备注"
                          value={ov.crosshairNote}
                          onChange={(e) => {
                            const copy = [...editing.heroOverrides];
                            copy[idx] = { ...ov, crosshairNote: e.target.value };
                            setEditing({ ...editing, heroOverrides: copy });
                          }}
                        />
                        <Input
                          className="h-7 text-[11px] col-span-2"
                          placeholder="键位备注"
                          value={ov.keybindNote}
                          onChange={(e) => {
                            const copy = [...editing.heroOverrides];
                            copy[idx] = { ...ov, keybindNote: e.target.value };
                            setEditing({ ...editing, heroOverrides: copy });
                          }}
                        />
                        <button
                          type="button"
                          onClick={() => {
                            const copy = editing.heroOverrides.filter((_, i) => i !== idx);
                            setEditing({ ...editing, heroOverrides: copy });
                          }}
                          className="text-zinc-500 hover:text-rose-400 p-1 cursor-pointer col-span-1 flex justify-center"
                        >
                          <Trash2 className="h-3 w-3" />
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <div className="space-y-1">
                <label className="text-[11px] text-zinc-400">备注</label>
                <textarea
                  rows={2}
                  value={editing.generalNotes}
                  onChange={(e) => setEditing({ ...editing, generalNotes: e.target.value })}
                  placeholder="DPI 档位、鼠标型号、键位习惯等..."
                  className="w-full rounded-md border border-zinc-800 bg-zinc-950 px-2.5 py-1.5 text-xs text-zinc-100 placeholder:text-zinc-500 focus:outline-none focus:border-amber-500/70"
                />
              </div>

              <div className="flex justify-end gap-2">
                <Button variant="outline" onClick={handleCopySummary}>
                  复制摘要
                </Button>
                <Button variant="amber" onClick={handleSave} disabled={saving}>
                  {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Save className="h-3.5 w-3.5" />}
                  保存备忘录
                </Button>
              </div>
            </div>
          </div>
        )}

        {tab === 'links' && (
          <div className="space-y-4 max-h-[60vh] overflow-y-auto pr-1">
            {OW_WEB_TOOL_GROUPS.map((group) => (
              <div key={group.title} className="space-y-2">
                <div className="text-xs font-semibold text-zinc-300 border-l-2 border-amber-500/80 pl-2">
                  {group.title}
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  {group.items.map((link) => (
                    <div
                      key={link.url}
                      className="flex flex-col justify-between gap-2 rounded-lg border border-zinc-800 bg-zinc-900/50 p-3"
                    >
                      <div className="space-y-1">
                        <div className="flex items-start justify-between gap-2">
                          <span className="text-xs font-semibold text-zinc-100 leading-snug">
                            {link.name}
                          </span>
                          <Badge variant={link.variant} className="shrink-0">
                            {link.tag}
                          </Badge>
                        </div>
                        <div className="text-[11px] text-zinc-400 leading-relaxed">{link.desc}</div>
                      </div>
                      <div className="flex items-center justify-between gap-2 pt-1.5 border-t border-zinc-800/70">
                        <span className="text-[10px] font-mono text-zinc-500 truncate" title={link.url}>
                          {link.url}
                        </span>
                        <div className="flex items-center gap-1 shrink-0">
                          <Button
                            size="xs"
                            variant="ghost"
                            onClick={async () => {
                              const ok = await copyTextSafe(link.url);
                              toast(ok ? '已复制网址到剪贴板' : '复制失败', ok ? 'success' : 'error');
                            }}
                          >
                            复制链接
                          </Button>
                          <Button size="xs" variant="outline" onClick={() => handleOpenLink(link.url)}>
                            <ExternalLink className="h-3 w-3" />
                            打开
                          </Button>
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </Dialog>
  );
}

// ============================================================
// 3. SettingsModal
// ============================================================

export interface SettingsModalProps {
  open: boolean;
  onClose: () => void;
  settings: AppSettings | null;
  status: OverwatchStatus | null;
  appVersion?: string;
  appEdition?: string;
  onRefresh: () => Promise<void>;
  onOpenFfmpegDialog: () => void;
  onCheckUpdate: () => void;
  onBackupImported?: () => void;
}

export function SettingsModal({
  open,
  onClose,
  settings,
  status,
  appVersion,
  appEdition,
  onRefresh,
  onOpenFfmpegDialog,
  onCheckUpdate,
  onBackupImported,
}: SettingsModalProps) {
  const { toast } = useToast();
  const [form, setForm] = useState<AppSettings | null>(settings);
  const [saving, setSaving] = useState(false);
  const [thumbCache, setThumbCache] = useState<{ count: number; totalBytes: number } | null>(null);
  const [cleaning, setCleaning] = useState(false);

  const loadThumbCache = () => {
    apiGet<{ count: number; totalBytes: number }>('/api/cache/thumbs')
      .then(setThumbCache)
      .catch(() => setThumbCache(null));
  };

  useEffect(() => {
    if (!open) return;
    setForm(settings ? { ...settings } : null);
    loadThumbCache();
  }, [open, settings]);

  const handlePickExportDir = async () => {
    if (!form) return;
    try {
      const res = await apiPost<{ path: string }>('/api/dialog/pick-folder', {
        initialDir: form.defaultExportDir || '',
      });
      if (res?.path) setForm({ ...form, defaultExportDir: res.path });
    } catch (err: any) {
      toast(err?.message || '选择目录失败', 'error');
    }
  };

  const handleSave = async () => {
    if (!form) return;
    setSaving(true);
    try {
      await apiPost('/api/settings', form);
      toast('设置已保存', 'success');
      await onRefresh();
      onClose();
    } catch (err: any) {
      toast(err?.message || '保存设置失败', 'error');
    } finally {
      setSaving(false);
    }
  };

  const handleCleanCache = async () => {
    setCleaning(true);
    try {
      const res = await apiPost<{ ok: boolean; deletedCount: number; freedBytes: number }>(
        '/api/cache/thumbs/clean',
        {},
      );
      toast(`已清理 ${res.deletedCount} 个缩略图缓存（释放 ${formatBytes(res.freedBytes)}）`, 'success');
      loadThumbCache();
    } catch (err: any) {
      toast(err?.message || '清理缓存失败', 'error');
    } finally {
      setCleaning(false);
    }
  };

  const handleExportBackup = async () => {
    try {
      const data = await apiGet<any>('/api/metadata/export');
      const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `ow-companion-backup-${new Date().toISOString().slice(0, 10)}.json`;
      a.click();
      URL.revokeObjectURL(url);
      toast('已导出完整备份 JSON', 'success');
    } catch (err: any) {
      toast(err?.message || '导出备份失败', 'error');
    }
  };

  const handleImportBackup = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      const raw = JSON.parse(await file.text());
      const res = await apiPost<{
        ok: boolean;
        videosImported?: number;
        bookmarksImported?: number;
        matchNotesImported?: number;
      }>('/api/metadata/import', raw);
      toast(
        `备份导入成功：视频标注 ${res.videosImported ?? 0} 条 · 战绩书签 ${res.bookmarksImported ?? 0} 条 · 对局笔记 ${res.matchNotesImported ?? 0} 条`,
        'success',
      );
      await onRefresh();
      onBackupImported?.();
    } catch (err: any) {
      toast(err?.message || '导入备份失败', 'error');
    }
  };

  return (
    <Dialog
      open={open}
      onClose={onClose}
      maxWidth="max-w-2xl"
      title={
        <div className="flex items-center gap-2">
          <Sliders className="h-4 w-4 text-amber-400" />
          <span>应用设置与数据维护</span>
        </div>
      }
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            取消
          </Button>
          <Button variant="amber" onClick={handleSave} disabled={saving || !form}>
            {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Save className="h-3.5 w-3.5" />}
            保存设置
          </Button>
        </>
      }
    >
      {form && (
        <div className="space-y-4">
          <div className="rounded-lg border border-zinc-800 bg-zinc-900/40 p-3.5 space-y-3">
            <div className="text-xs font-semibold text-zinc-200">导出与默认裁剪</div>
            <div className="space-y-1">
              <label className="text-[11px] text-zinc-400">默认导出目录</label>
              <div className="flex gap-2">
                <Input
                  value={form.defaultExportDir}
                  onChange={(e) => setForm({ ...form, defaultExportDir: e.target.value })}
                  placeholder="留空则默认桌面或视频同目录"
                />
                <Button variant="outline" onClick={handlePickExportDir}>
                  <FolderOpen className="h-3.5 w-3.5" />
                  浏览
                </Button>
              </div>
            </div>
            <div className="space-y-1">
              <label className="text-[11px] text-zinc-400">默认文件命名模板</label>
              <Input
                value={form.namingTemplate}
                onChange={(e) => setForm({ ...form, namingTemplate: e.target.value })}
                placeholder="{hero}_{map}_{date}"
              />
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs text-zinc-300">
              <label className="flex items-center justify-between gap-2 rounded-md border border-zinc-800 bg-zinc-950/60 px-2.5 py-2">
                <span className="inline-flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={form.defaultTrimIntro}
                    onChange={(e) => setForm({ ...form, defaultTrimIntro: e.target.checked })}
                    className="accent-amber-500"
                  />
                  默认去片头 (秒)
                </span>
                <Input
                  type="number"
                  step="0.1"
                  className="h-6 w-16 text-center text-[11px]"
                  value={form.defaultIntroSec}
                  onChange={(e) => setForm({ ...form, defaultIntroSec: Number(e.target.value) || 0 })}
                />
              </label>
              <div className="rounded-md border border-zinc-800 bg-zinc-950/60 px-2.5 py-2 space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <label className="inline-flex items-center gap-2 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={form.defaultTrimOutro}
                      onChange={(e) => setForm({ ...form, defaultTrimOutro: e.target.checked })}
                      className="accent-amber-500"
                    />
                    默认去片尾
                  </label>
                  <Select
                    className="h-6 text-[11px]"
                    value={form.defaultOutroMode || 'keep_logo'}
                    onChange={(e) => setForm({ ...form, defaultOutroMode: e.target.value })}
                  >
                    <option value="keep_logo">保留 Logo</option>
                    <option value="full">完全切除</option>
                  </Select>
                </div>
                <div className="grid grid-cols-2 gap-2 text-[11px]">
                  <label className="flex items-center justify-between gap-1 text-zinc-400">
                    保留Logo(s)
                    <Input
                      type="number"
                      step="0.1"
                      className="h-6 w-14 text-center text-[11px]"
                      value={form.defaultOutroKeepLogoSec}
                      onChange={(e) =>
                        setForm({ ...form, defaultOutroKeepLogoSec: Number(e.target.value) || 0 })
                      }
                    />
                  </label>
                  <label className="flex items-center justify-between gap-1 text-zinc-400">
                    完全切除(s)
                    <Input
                      type="number"
                      step="0.1"
                      className="h-6 w-14 text-center text-[11px]"
                      value={form.defaultOutroFullSec}
                      onChange={(e) =>
                        setForm({ ...form, defaultOutroFullSec: Number(e.target.value) || 0 })
                      }
                    />
                  </label>
                </div>
              </div>
            </div>
          </div>

          <div className="rounded-lg border border-zinc-800 bg-zinc-900/40 p-3.5 space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <div className="text-xs font-semibold text-zinc-200 flex items-center gap-1.5">
                <Film className="h-3.5 w-3.5 text-amber-400" />
                FFmpeg 视频引擎
              </div>
              <Badge variant={status?.ffmpegAvailable ? 'win' : 'amber'}>
                {status?.ffmpegAvailable ? `已就绪 (${status.ffmpegSource})` : '未配置'}
              </Badge>
            </div>
            <div className="flex gap-2">
              <Input
                value={form.customFfmpegPath}
                onChange={(e) => setForm({ ...form, customFfmpegPath: e.target.value })}
                placeholder="自动检测（内置 / 托管 / 系统 PATH）"
              />
              <Button
                variant="outline"
                onClick={async () => {
                  try {
                    const res = await apiPost<{ path: string }>('/api/dialog/pick-file', {
                      initialPath: form.customFfmpegPath || '',
                    });
                    if (res?.path) setForm({ ...form, customFfmpegPath: res.path });
                  } catch (err: any) {
                    toast(err?.message || '选择文件失败', 'error');
                  }
                }}
              >
                <FolderOpen className="h-3.5 w-3.5" />
                浏览
              </Button>
            </div>
            <div className="flex items-center justify-between text-[11px] text-zinc-500">
              <span>支持自定义路径，或使用自动下载向导（不会丢弃当前未保存设置）</span>
              <button
                type="button"
                onClick={onOpenFfmpegDialog}
                className="text-amber-400 hover:text-amber-300 underline underline-offset-2 cursor-pointer"
              >
                打开自动下载向导
              </button>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="rounded-lg border border-zinc-800 bg-zinc-900/40 p-3.5 space-y-2">
              <div className="text-xs font-semibold text-zinc-200 flex items-center gap-1.5">
                <HardDrive className="h-3.5 w-3.5 text-amber-400" />
                缩略图缓存
              </div>
              <div className="text-[11px] text-zinc-400 tabular-nums">
                {thumbCache ? `${thumbCache.count} 张 · ${formatBytes(thumbCache.totalBytes)}` : '读取中...'}
              </div>
              <Button size="xs" variant="outline" onClick={handleCleanCache} disabled={cleaning}>
                {cleaning ? <Loader2 className="h-3 w-3 animate-spin" /> : <Trash2 className="h-3 w-3" />}
                清理缓存
              </Button>
            </div>

            <div className="rounded-lg border border-zinc-800 bg-zinc-900/40 p-3.5 space-y-2">
              <div className="text-xs font-semibold text-zinc-200 flex items-center gap-1.5">
                <Database className="h-3.5 w-3.5 text-amber-400" />
                标注与战绩备份
              </div>
              <div className="text-[11px] text-zinc-400">包含视频标注、战绩书签与复盘笔记</div>
              <div className="flex gap-2">
                <Button size="xs" variant="outline" onClick={handleExportBackup}>
                  <Download className="h-3 w-3" />
                  导出 JSON
                </Button>
                <label>
                  <span className="inline-flex h-6 items-center gap-1 rounded-md border border-zinc-800 px-2 text-[11px] font-medium text-zinc-200 hover:bg-zinc-900 cursor-pointer">
                    <Upload className="h-3 w-3" />
                    导入 JSON
                  </span>
                  <input type="file" accept=".json" className="hidden" onChange={handleImportBackup} />
                </label>
              </div>
            </div>
          </div>

          <div className="rounded-lg border border-zinc-800 bg-zinc-900/40 p-3.5 space-y-2.5">
            <div className="flex items-center justify-between gap-2 text-xs">
              <div className="flex items-center gap-2 text-zinc-200 font-semibold">
                <span>应用更新与 GitHub 下载加速</span>
                {appVersion && <Badge variant="outline">v{appVersion}</Badge>}
                {appEdition && <Badge variant="info">{appEdition}</Badge>}
              </div>
              <Button size="xs" variant="outline" onClick={onCheckUpdate}>
                <RefreshCw className="h-3 w-3" />
                检查更新
              </Button>
            </div>
            <div className="space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <label className="text-[11px] text-zinc-400">
                  GitHub 加速镜像（国内免 VPN）
                </label>
                <div className="flex items-center gap-1 text-[10px]">
                  {[
                    { label: '自动', value: '' },
                    { label: 'EdgeOne 节点', value: 'https://edgeone.gh-proxy.org/' },
                    { label: 'gh-proxy.org', value: 'https://gh-proxy.org/' },
                    { label: 'gh.llkk.cc', value: 'https://gh.llkk.cc/' },
                  ].map((preset) => (
                    <button
                      key={preset.label}
                      type="button"
                      onClick={() => setForm({ ...form, gitHubMirrorUrl: preset.value })}
                      className={`rounded border px-1.5 py-0.5 cursor-pointer transition-colors ${
                        (form.gitHubMirrorUrl || '') === preset.value
                          ? 'border-amber-500/60 bg-amber-500/15 text-amber-300'
                          : 'border-zinc-800 bg-zinc-950/70 text-zinc-400 hover:text-zinc-200'
                      }`}
                    >
                      {preset.label}
                    </button>
                  ))}
                </div>
              </div>
              <Input
                value={form.gitHubMirrorUrl || ''}
                onChange={(e) => setForm({ ...form, gitHubMirrorUrl: e.target.value })}
                placeholder="留空自动（GitHub 直连失败时自动切换国内加速节点），或填入 https://..."
              />
              <div className="text-[11px] text-zinc-500 leading-relaxed">
                同时作用于应用内检查/下载更新与 Lite 版 FFmpeg 下载；所有经镜像下载的安装包均强制执行 SHA-256 完整性校验。
              </div>
            </div>
          </div>
        </div>
      )}
    </Dialog>
  );
}
