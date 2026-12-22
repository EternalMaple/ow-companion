export class ApiError extends Error {
  status: number;
  cooldownRemainingSec?: number;
  blocked403?: boolean;

  constructor(message: string, status = 500, extra?: { cooldownRemainingSec?: number; blocked403?: boolean }) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.cooldownRemainingSec = extra?.cooldownRemainingSec;
    this.blocked403 = extra?.blocked403;
  }
}

export async function apiRequest<T = any>(url: string, options: RequestInit = {}): Promise<T> {
  const headers: Record<string, string> = {
    ...(options.body && !(options.body instanceof FormData) ? { 'Content-Type': 'application/json' } : {}),
    ...(options.headers as Record<string, string> | undefined),
  };

  const resp = await fetch(url, { ...options, headers });
  const text = await resp.text();
  let data: any = null;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = { error: text };
    }
  }

  if (!resp.ok) {
    const msg = data?.error || data?.message || `请求失败 (${resp.status})`;
    throw new ApiError(msg, resp.status, {
      cooldownRemainingSec: data?.cooldownRemainingSec,
      blocked403: data?.blocked403,
    });
  }
  return data as T;
}

export const apiGet = <T = any>(url: string, signal?: AbortSignal) =>
  apiRequest<T>(url, { method: 'GET', signal });

export const apiPost = <T = any>(url: string, body?: unknown, signal?: AbortSignal) =>
  apiRequest<T>(url, {
    method: 'POST',
    body: body === undefined ? '{}' : JSON.stringify(body),
    signal,
  });

export const apiDelete = <T = any>(url: string, signal?: AbortSignal) =>
  apiRequest<T>(url, { method: 'DELETE', signal });

export function mediaVideoUrl(videoId: string, version?: string): string {
  const q = new URLSearchParams({ name: videoId });
  if (version) q.set('v', version);
  return `/media/video?${q.toString()}`;
}

export function mediaThumbUrl(videoId: string, version?: string): string {
  const q = new URLSearchParams({ name: videoId });
  if (version) q.set('v', version);
  return `/media/thumb?${q.toString()}`;
}

export function mediaExportPreviewUrl(jobId: string): string {
  return `/media/export-preview?jobId=${encodeURIComponent(jobId)}`;
}
