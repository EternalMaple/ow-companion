import type { DashenRoleRankDto, DashenSeasonSummaryDto, VideoItem } from '@/types/api';
import { getVideoHero, getVideoMap } from '@/lib/utils';

export type QueueKey = 'preset' | 'open';

export const QUEUE_OPTIONS: { value: QueueKey; label: string }[] = [
  { value: 'preset', label: '预设职责' },
  { value: 'open', label: '6v6 开放职责' },
];

export const HERO_QUEUE_OPTIONS: { value: 'all' | QueueKey; label: string }[] = [
  { value: 'all', label: '全部' },
  { value: 'preset', label: '预设职责' },
  { value: 'open', label: '6v6 开放职责' },
];

export const QUICK_NOTE_TAGS = ['精彩高光', '配合默契', '翻盘局', '失误复盘', '阵容被克', '值得剪辑'] as const;

export const STATS_HISTORY_KEY = 'ow_stats_history';

export interface StatsHistoryEntry {
  battleTag: string;
  customerToken?: string;
  bnetId?: string;
  queriedAt: number;
}

export function loadStatsHistory(): StatsHistoryEntry[] {
  try {
    const raw = localStorage.getItem(STATS_HISTORY_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const seen = new Set<string>();
    const out: StatsHistoryEntry[] = [];
    for (const item of parsed) {
      let entry: StatsHistoryEntry | null = null;
      if (typeof item === 'string' && item.trim()) {
        entry = { battleTag: item.trim(), queriedAt: 0 };
      } else if (item && typeof item === 'object' && typeof item.battleTag === 'string' && item.battleTag.trim()) {
        entry = {
          battleTag: item.battleTag.trim(),
          customerToken: typeof item.customerToken === 'string' && item.customerToken.trim() ? item.customerToken.trim() : undefined,
          bnetId: typeof item.bnetId === 'string' && item.bnetId.trim() ? item.bnetId.trim() : undefined,
          queriedAt: Number(item.queriedAt) || 0,
        };
      }
      if (!entry) continue;
      const key = entry.battleTag.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(entry);
      if (out.length >= 12) break;
    }
    return out;
  } catch {
    return [];
  }
}

export function saveStatsHistory(entry: { battleTag: string; customerToken?: string; bnetId?: string }): StatsHistoryEntry[] {
  const tag = entry.battleTag.trim();
  if (!tag) return loadStatsHistory();
  const prev = loadStatsHistory().filter((x) => x.battleTag.toLowerCase() !== tag.toLowerCase());
  const next: StatsHistoryEntry[] = [
    {
      battleTag: tag,
      customerToken: entry.customerToken || undefined,
      bnetId: entry.bnetId || undefined,
      queriedAt: Date.now(),
    },
    ...prev,
  ].slice(0, 12);
  try {
    localStorage.setItem(STATS_HISTORY_KEY, JSON.stringify(next));
  } catch {
    // ignore quota errors
  }
  return next;
}

export function removeStatsHistory(battleTag: string): StatsHistoryEntry[] {
  const target = battleTag.trim().toLowerCase();
  const next = loadStatsHistory().filter((x) => x.battleTag.toLowerCase() !== target);
  try {
    localStorage.setItem(STATS_HISTORY_KEY, JSON.stringify(next));
  } catch {
    // ignore quota errors
  }
  return next;
}

export function clearStatsHistory(): StatsHistoryEntry[] {
  try {
    localStorage.removeItem(STATS_HISTORY_KEY);
  } catch {
    // ignore quota errors
  }
  return [];
}

export function normalizeQueueKey(raw?: string | null): QueueKey {
  const s = (raw || '').toLowerCase();
  if (s === 'open' || s === 'v6' || s === '6v6' || s.includes('open') || s.includes('开放')) {
    return 'open';
  }
  return 'preset';
}

export function normalizeRoleFilter(raw?: string | null): 'all' | 'tank' | 'damage' | 'support' {
  const s = (raw || '').toLowerCase();
  if (s.includes('tank') || s.includes('重装') || s.includes('坦克')) return 'tank';
  if (s.includes('damage') || s.includes('输出') || s.includes('突击') || s.includes('dps')) return 'damage';
  if (s.includes('support') || s.includes('支援') || s.includes('治疗')) return 'support';
  return 'all';
}

export function getRoleShortLabel(roleName?: string): string {
  const k = normalizeRoleFilter(roleName);
  if (k === 'tank') return '重装';
  if (k === 'damage') return '输出';
  if (k === 'support') return '支援';
  return roleName || '未知';
}

export function getRoleBadgeClass(roleName?: string): string {
  const k = normalizeRoleFilter(roleName);
  if (k === 'tank') return 'bg-sky-500/12 text-sky-300 border-sky-500/30';
  if (k === 'damage') return 'bg-rose-500/12 text-rose-300 border-rose-500/30';
  if (k === 'support') return 'bg-emerald-500/12 text-emerald-300 border-emerald-500/30';
  return 'bg-zinc-800/80 text-zinc-300 border-zinc-700/80';
}

export function getDisplayRoleRankTitle(r: DashenRoleRankDto): string {
  const key = (r.roleKey || '').toLowerCase();
  if (key === 'tank') return '重装';
  if (key === 'damage') return '输出';
  if (key === 'support') return '支援';
  if (key === 'open' || key === 'v6') return '6v6 开放职责';
  return r.roleName || key;
}

export function findRoleRank(ranks: DashenRoleRankDto[] | undefined, target: 'tank' | 'damage' | 'support' | 'open'): DashenRoleRankDto | undefined {
  if (!ranks || ranks.length === 0) return undefined;
  return ranks.find((r) => {
    const k = (r.roleKey || '').trim().toLowerCase();
    const n = (r.roleName || '').trim().toLowerCase();
    if (target === 'tank') {
      return k === 'tank' || n.includes('重装') || n.includes('坦克') || n.includes('tank');
    }
    if (target === 'damage') {
      return k === 'damage' || k === 'dps' || k === 'offense' || n.includes('输出') || n.includes('突击') || n.includes('damage') || n.includes('dps') || n.includes('offense');
    }
    if (target === 'support') {
      return k === 'support' || k === 'healer' || n.includes('支援') || n.includes('辅助') || n.includes('治疗') || n.includes('support') || n.includes('healer');
    }
    return k === 'open' || k === 'v6' || k === '6v6' || n.includes('6v6') || n.includes('开放') || n.includes('自由') || n.includes('open');
  });
}

export function resolveQueueSummary(
  queueSummaries: Record<string, DashenSeasonSummaryDto> | undefined,
  fallback: DashenSeasonSummaryDto | null | undefined,
  queue: QueueKey,
): DashenSeasonSummaryDto | null {
  if (queueSummaries && Object.keys(queueSummaries).length > 0) {
    if (queue === 'preset') {
      const s = queueSummaries.preset || queueSummaries['preset_role'] || null;
      return s && s.matchSum > 0 ? s : null;
    }
    const s = queueSummaries.open || queueSummaries.v6 || queueSummaries['6v6'] || queueSummaries['open_role'] || null;
    return s && s.matchSum > 0 ? s : null;
  }
  if (queue === 'preset' && fallback && fallback.matchSum > 0) {
    const src = (fallback.queueSource || '').toLowerCase();
    if (src.includes('open') || src.includes('6v6') || src.includes('开放')) return null;
    return fallback;
  }
  return null;
}

export function getAvailableQueues(
  queueSummaries: Record<string, DashenSeasonSummaryDto> | undefined,
  fallback: DashenSeasonSummaryDto | null | undefined,
): QueueKey[] {
  const out: QueueKey[] = [];
  if (resolveQueueSummary(queueSummaries, fallback, 'preset')) out.push('preset');
  if (resolveQueueSummary(queueSummaries, fallback, 'open')) out.push('open');
  return out;
}

/**
 * Formats a backend percentage value ALREADY normalized to [0, 100].
 * NEVER multiplies 0 < n <= 1 by 100 (e.g. 0.8 -> "0.8%", 1 -> "1.0%").
 */
export function formatPct(val?: number | null, digits = 1): string {
  if (val === null || val === undefined || val === ('' as unknown)) return '-';
  const n = Number(val);
  if (!Number.isFinite(n)) return '-';
  return `${n.toFixed(digits)}%`;
}

/**
 * Formats a raw [0, 1] ratio computed on the client (e.g. wins / total).
 */
export function formatRatioPct(ratio?: number | null, digits = 1): string {
  if (ratio === null || ratio === undefined) return '-';
  const n = Number(ratio);
  if (!Number.isFinite(n)) return '-';
  return `${(n * 100).toFixed(digits)}%`;
}

export function formatDelta(actual?: number | null, serverAvg?: number | null, inverse = false): { text: string; tone: 'good' | 'bad' | 'neutral' } | null {
  const a = Number(actual);
  const s = Number(serverAvg);
  if (!Number.isFinite(a) || !Number.isFinite(s) || s <= 0) return null;
  const pct = ((a - s) / s) * 100;
  if (Math.abs(pct) < 0.5) return { text: '持平', tone: 'neutral' };
  const sign = pct > 0 ? '+' : '';
  const good = inverse ? pct < 0 : pct > 0;
  return { text: `${sign}${pct.toFixed(0)}%`, tone: good ? 'good' : 'bad' };
}

export function normalizeUnixMs(ts?: number | null): number {
  const raw = Number(ts) || 0;
  if (raw <= 0) return 0;
  return raw > 1e12 ? raw : raw * 1000;
}

/**
 * Matches ALL local POTG videos corresponding to a match summary, sorted by confidence & proximity.
 * - Native Overwatch MP4 (`metadataSource === 'mp4'`) embeds the exact highlight Unix timestamp
 *   in WM/EncodingSettings (0x18), independent of when the player exported/saved the file.
 * - When both match & video provide a map name, requires the map to match to prevent cross-map false links.
 */
export function findLinkedPotgVideos(
  match: { beginTs: number; durationSec?: number; heroName?: string; mapName?: string },
  videos: VideoItem[],
): VideoItem[] {
  if (!videos || videos.length === 0) return [];
  const startMs = normalizeUnixMs(match.beginTs);
  if (startMs <= 0) return [];
  const endMs = startMs + Math.max(Number(match.durationSec) || 600, 180) * 1000;

  const mp4Start = startMs - 2 * 60 * 1000;
  const mp4End = endMs + 4 * 60 * 1000;
  const metaStart = startMs - 5 * 60 * 1000;
  const metaEnd = endMs + 15 * 60 * 1000;
  const tightStart = startMs;
  const tightEnd = endMs + 5 * 60 * 1000;

  const matchHero = (match.heroName || '').trim().toLowerCase();
  const matchMap = (match.mapName || '').trim().toLowerCase();

  const matches: { video: VideoItem; dist: number; rank: number }[] = [];

  for (const v of videos) {
    const rawTime = v.capturedAt || v.lastModified;
    if (!rawTime) continue;
    const vMs = Date.parse(rawTime);
    if (!Number.isFinite(vMs)) continue;

    const isNativeMp4 = v.metadataSource === 'mp4';
    const vHero = getVideoHero(v).toLowerCase();
    const vMap = getVideoMap(v).toLowerCase();
    const hasMeta = !!(vHero || vMap);

    const winStart = isNativeMp4 ? mp4Start : hasMeta ? metaStart : tightStart;
    const winEnd = isNativeMp4 ? mp4End : hasMeta ? metaEnd : tightEnd;
    if (vMs < winStart || vMs > winEnd) continue;

    const heroHit = !!matchHero && !!vHero && (vHero === matchHero || vHero.includes(matchHero) || matchHero.includes(vHero));
    const mapHit = !!matchMap && !!vMap && (vMap === matchMap || vMap.includes(matchMap) || matchMap.includes(vMap));

    // 若对局与视频都有明确地图，地图必须吻合（防止连打同英雄不同地图时误关联）
    if (matchMap && vMap && !mapHit) continue;

    if (hasMeta) {
      if (!heroHit && !mapHit) continue;
      const inMatchInterval = vMs >= startMs - 30_000 && vMs <= endMs + 90_000;
      const dist = inMatchInterval ? 0 : Math.min(Math.abs(vMs - startMs), Math.abs(vMs - endMs));
      const rank =
        (heroHit && mapHit ? 4 : mapHit ? 3 : 2) +
        (isNativeMp4 && inMatchInterval ? 1 : 0);
      matches.push({ video: v, dist, rank });
    } else {
      const dist = Math.min(Math.abs(vMs - startMs), Math.abs(vMs - endMs));
      matches.push({ video: v, dist, rank: 1 });
    }
  }

  matches.sort((a, b) => (b.rank !== a.rank ? b.rank - a.rank : a.dist - b.dist));
  return matches.map((m) => m.video);
}

export function findLinkedPotgVideo(
  match: { beginTs: number; durationSec?: number; heroName?: string; mapName?: string },
  videos: VideoItem[],
): VideoItem | null {
  return findLinkedPotgVideos(match, videos)[0] || null;
}

export function getPartyBadgeLabel(group?: number): string {
  if (!group || group <= 0) return '';
  return `组${group}`;
}

export function getPartyBadgeColor(group?: number): string {
  const palette = [
    'bg-amber-500/15 text-amber-300 border-amber-500/35',
    'bg-sky-500/15 text-sky-300 border-sky-500/35',
    'bg-violet-500/15 text-violet-300 border-violet-500/35',
    'bg-emerald-500/15 text-emerald-300 border-emerald-500/35',
  ];
  const idx = Math.max(0, ((group || 1) - 1) % palette.length);
  return palette[idx];
}

export function getMatchResultMeta(result?: string, resultText?: string): {
  key: 'win' | 'loss' | 'draw' | 'unknown';
  label: string;
  badgeVariant: 'win' | 'loss' | 'draw' | 'default';
  accentClass: string;
} {
  const r = (result || '').toLowerCase();
  const t = (resultText || '').toLowerCase();
  if (r === 'win' || t.includes('胜')) {
    return { key: 'win', label: resultText || '胜利', badgeVariant: 'win', accentClass: 'bg-emerald-500' };
  }
  if (r === 'loss' || t.includes('负') || t.includes('败')) {
    return { key: 'loss', label: resultText || '失败', badgeVariant: 'loss', accentClass: 'bg-rose-500' };
  }
  if (r === 'draw' || t.includes('平')) {
    return { key: 'draw', label: resultText || '平局', badgeVariant: 'draw', accentClass: 'bg-zinc-500' };
  }
  return { key: 'unknown', label: resultText || '未知', badgeVariant: 'default', accentClass: 'bg-zinc-700' };
}
