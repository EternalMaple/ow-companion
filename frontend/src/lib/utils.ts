import { clsx, type ClassValue } from 'clsx';
import { twMerge } from 'tailwind-merge';

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

export function safeImageUrl(url?: string | null): string {
  if (!url || typeof url !== 'string') return '';
  const trimmed = url.trim();
  if (!trimmed) return '';
  if (trimmed.startsWith('//')) return '';
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  if (trimmed.startsWith('/media/')) return trimmed;
  return '';
}

export function formatBytes(bytes?: number | null): string {
  const n = Number(bytes) || 0;
  if (n <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let idx = 0;
  let val = n;
  while (val >= 1024 && idx < units.length - 1) {
    val /= 1024;
    idx++;
  }
  return `${val >= 100 || idx === 0 ? val.toFixed(0) : val >= 10 ? val.toFixed(1) : val.toFixed(2)} ${units[idx]}`;
}

export function formatDuration(sec?: number | null): string {
  const total = Math.max(0, Math.round(Number(sec) || 0));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (h > 0) {
    return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  }
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

export function formatTimeShort(sec?: number | null): string {
  const v = Number(sec);
  if (!Number.isFinite(v) || v < 0) return '0.0s';
  return `${v.toFixed(1)}s`;
}

export function formatNumber(val?: number | null, digits = 0): string {
  const n = Number(val);
  if (!Number.isFinite(n)) return '0';
  return n.toLocaleString('zh-CN', {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  });
}

export function formatUnixTime(ts?: number | null): string {
  const raw = Number(ts) || 0;
  if (raw <= 0) return '-';
  const ms = raw > 1e12 ? raw : raw * 1000;
  const d = new Date(ms);
  if (Number.isNaN(d.getTime())) return '-';
  const pad = (x: number) => String(x).padStart(2, '0');
  return `${d.getMonth() + 1}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function formatDateTime(iso?: string | null): string {
  if (!iso) return '-';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const pad = (x: number) => String(x).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function normalizeWinRate(raw?: number | null, wins = 0, losses = 0): number | null {
  const n = Number(raw);
  if (Number.isFinite(n) && n > 0) {
    return n <= 1 ? n * 100 : n;
  }
  const total = (Number(wins) || 0) + (Number(losses) || 0);
  if (total > 0) return ((Number(wins) || 0) / total) * 100;
  return Number.isFinite(n) ? (n <= 1 && n > 0 ? n * 100 : n) : null;
}

export function csvEscapeCell(val: unknown): string {
  let s = val == null ? '' : String(val);
  if (/^[=+\-@\t\r]/.test(s)) {
    s = `'${s}`;
  }
  if (/[",\r\n]/.test(s)) {
    s = `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

export function downloadCsv(filename: string, headers: string[], rows: unknown[][]) {
  const lines = [
    headers.map(csvEscapeCell).join(','),
    ...rows.map((r) => r.map(csvEscapeCell).join(',')),
  ];
  const blob = new Blob(['\uFEFF' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

export function getVideoDisplayTitle(v: { fileName: string; metadata?: { alias?: string } }): string {
  const alias = v.metadata?.alias?.trim();
  return alias || v.fileName.replace(/\.(mp4|webm|mov|mkv)$/i, '');
}

export function getVideoHero(v: { detectedHero?: string; metadata?: { hero?: string } }): string {
  return v.metadata?.hero?.trim() || v.detectedHero?.trim() || '';
}

export function getVideoMap(v: { detectedMap?: string; metadata?: { map?: string } }): string {
  return v.metadata?.map?.trim() || v.detectedMap?.trim() || '';
}

export async function copyTextSafe(text: string): Promise<boolean> {
  if (!text) return false;
  try {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fallback below for WebView2 contexts without clipboard permission
  }
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.left = '-9999px';
    ta.style.top = '0';
    document.body.appendChild(ta);
    ta.focus();
    ta.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(ta);
    return ok;
  } catch {
    return false;
  }
}

export function formatRelativeTime(ts?: number | null): string {
  const raw = Number(ts) || 0;
  if (raw <= 0) return '-';
  const ms = raw > 1e12 ? raw : raw * 1000;
  const diffSec = Math.floor((Date.now() - ms) / 1000);
  if (diffSec < 60) return '刚刚';
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)} 分钟前`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)} 小时前`;
  if (diffSec < 86400 * 30) return `${Math.floor(diffSec / 86400)} 天前`;
  return formatUnixTime(ts);
}
