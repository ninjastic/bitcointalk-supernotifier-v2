import type { AdminCacheStatus } from '##/domain/admin/cache';
import type { ExplainMeritNotificationResponse } from '##/domain/admin/explain-merit';
import type { ExplainPostNotificationResponse } from '##/domain/admin/explain-post';
import type { AdminLogEntry, LogFileStatus } from '##/domain/admin/logs';
import type {
  AdminNotificationItem,
  getAdminPostInspection,
  getNotificationPreview,
  listRecentPosts,
} from '##/domain/admin/notifications';
import type { AdminOverview } from '##/domain/admin/overview';
import type {
  getOutboxRows,
  getQueueJobsSnapshot,
  SerializedQueueJob,
} from '##/domain/admin/queues';
import type { PostSimulationResult } from '##/domain/admin/simulate';
import type { getAdminUserDetail, searchAdminUsers } from '##/domain/admin/users';

export type {
  AdminCacheStatus,
  AdminLogEntry,
  AdminNotificationItem,
  AdminOverview,
  ExplainMeritNotificationResponse,
  ExplainPostNotificationResponse,
  LogFileStatus,
  PostSimulationResult,
  SerializedQueueJob,
};

export type NotificationPreview = Awaited<ReturnType<typeof getNotificationPreview>>;
export type PostInspectionData = Awaited<ReturnType<typeof getAdminPostInspection>>;
export type RecentPostItem = Awaited<ReturnType<typeof listRecentPosts>>[number];
export type QueueJobsSnapshot = Awaited<ReturnType<typeof getQueueJobsSnapshot>>;
export type OutboxRow = Awaited<ReturnType<typeof getOutboxRows>>[number];
export type AdminUserSearchResult = Awaited<ReturnType<typeof searchAdminUsers>>;
export type AdminUserDetail = NonNullable<Awaited<ReturnType<typeof getAdminUserDetail>>>;

export const NOTIFICATION_TYPES = [
  'post_mention',
  'merit',
  'tracked_topic',
  'tracked_board',
  'tracked_user',
  'tracked_phrase',
  'auto_track_topic_request',
  'remove_topic',
  'advanced_match',
  'sig_ban',
  'sig_ban_removed',
] as const;

export const LOG_SERVICES = [
  'all',
  'scraper',
  'checker',
  'telegram',
  'server',
  'sync',
  'simplex',
  'admin',
] as const;

export const QUEUE_STATES = ['failed', 'waiting', 'active', 'delayed', 'completed'] as const;
export type QueueState = (typeof QUEUE_STATES)[number];
export type QueueKey = 'telegram' | 'scraper';

export const TAB_ORDER = [
  'overview',
  'notifications',
  'post',
  'explain',
  'queues',
  'logs',
  'users',
] as const;
export type AdminTab = (typeof TAB_ORDER)[number];

export interface RouteState {
  tab: AdminTab;
  postId?: string;
  explainMode?: 'post' | 'merit';
  explainUser?: string;
  queue?: QueueKey;
  jobState?: QueueState;
  logService?: string;
  userId?: string;
}

export interface FeedItem {
  id: string;
  kind: 'notification' | 'queue_event';
  timestamp: string;
  notification?: AdminNotificationItem;
  queueEvent?: {
    queue: QueueKey;
    event: string;
    jobId: string | null;
    name: string | null;
    failedReason: string | null;
    timestamp: string;
  };
}

export interface ToastItem {
  id: number;
  message: string;
  tone?: 'ok' | 'warn' | 'bad';
}

export interface ConfirmModalState {
  title: string;
  message: string;
  confirmLabel?: string;
  danger?: boolean;
  onConfirm: () => Promise<void> | void;
}

export interface ApiError extends Error {
  status?: number;
  payload?: Record<string, unknown>;
}

export type ToastFn = (message: string, tone?: 'ok' | 'warn' | 'bad') => void;

export function isUnauthorizedError(err: unknown): boolean {
  return (err as ApiError)?.status === 401;
}

export function isIgnoredFetchError(err: unknown): boolean {
  return isUnauthorizedError(err) || (err instanceof DOMException && err.name === 'AbortError');
}

export function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

let unauthorizedHandler: (() => void) | null = null;

export function setUnauthorizedHandler(fn: () => void): void {
  unauthorizedHandler = fn;
}

export async function apiFetch<T>(path: string, opts?: RequestInit): Promise<T> {
  const res = await fetch(path, { credentials: 'same-origin', ...opts });
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (res.status === 401 && path !== '/api/auth/login') {
    unauthorizedHandler?.();
  }
  if (!res.ok) {
    const err = new Error(String(data.message || data.error || `HTTP ${res.status}`)) as ApiError;
    err.status = res.status;
    err.payload = data;
    throw err;
  }
  return data as T;
}

export function postJson<T>(path: string, body?: unknown): Promise<T> {
  return apiFetch<T>(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body ?? {}),
  });
}

export function confirmFlushCache(options: {
  key: 'apiMeta';
  onConfirm: (modal: ConfirmModalState) => void;
  onToast: ToastFn;
  onFlushed: () => void;
}): void {
  options.onConfirm({
    title: 'Flush Redis Cache',
    message: `Delete Redis key for "${options.key}"?`,
    confirmLabel: 'Flush Cache',
    onConfirm: async () => {
      try {
        const res = await apiFetch<{ redisKey: string }>(
          `/api/system/cache/${encodeURIComponent(options.key)}/invalidate`,
          { method: 'POST' },
        );
        options.onToast(`Flushed ${res.redisKey}`, 'ok');
        options.onFlushed();
      } catch (err) {
        options.onToast(`Flush failed: ${errorMessage(err)}`, 'bad');
      }
    },
  });
}

export function parseHash(hash: string): RouteState {
  const raw = (hash || '#overview').replace(/^#/, '');
  const parts = raw
    .split('?')[0]
    .split('/')
    .filter(Boolean)
    .map((part) => {
      try {
        return decodeURIComponent(part);
      } catch {
        return part;
      }
    });
  const head = parts[0] || 'overview';

  if (head === 'notifications') return { tab: 'notifications' };
  if (head === 'post') return { tab: 'post', postId: parts[1] };
  if (head === 'explain-merit') {
    return { tab: 'explain', explainMode: 'merit', postId: parts[1], explainUser: parts[2] };
  }
  if (head === 'explain') {
    return { tab: 'explain', explainMode: 'post', postId: parts[1], explainUser: parts[2] };
  }
  if (head === 'queues') {
    const queue: QueueKey = parts[1] === 'scraper' ? 'scraper' : 'telegram';
    const jobState = (QUEUE_STATES as readonly string[]).includes(parts[2] ?? '')
      ? (parts[2] as QueueState)
      : 'failed';
    return { tab: 'queues', queue, jobState };
  }
  if (head === 'logs') {
    const logService =
      parts[1] && (LOG_SERVICES as readonly string[]).includes(parts[1]) ? parts[1] : 'all';
    return { tab: 'logs', logService };
  }
  if (head === 'users') return { tab: 'users', userId: parts[1] };
  return { tab: 'overview' };
}

export function navigateHash(hash: string): void {
  if (location.hash !== hash) {
    location.hash = hash;
  } else {
    window.dispatchEvent(new HashChangeEvent('hashchange'));
  }
}

export function fmtTime(isoOrMs: string | number | null | undefined): string {
  if (isoOrMs === null || isoOrMs === undefined || isoOrMs === '') return '—';
  const d = new Date(isoOrMs);
  if (Number.isNaN(d.getTime())) return '—';
  return `${d.toISOString().replace('T', ' ').slice(0, 19)}Z`;
}

export function fmtAge(ms: number | null | undefined): string {
  if (ms === null || ms === undefined || !Number.isFinite(ms)) return '—';
  const s = Math.max(0, Math.floor(ms / 1000));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ${s % 60}s`;
  const h = Math.floor(m / 60);
  if (h < 48) return `${h}h ${m % 60}m`;
  return `${Math.floor(h / 24)}d ${h % 24}h`;
}

export function fmtBytes(bytes: number): string {
  if (!bytes) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function fmtSince(iso: string | number | null | undefined): string {
  if (iso === null || iso === undefined || iso === '') return '—';
  const age = Date.now() - new Date(iso).getTime();
  if (!Number.isFinite(age)) return '—';
  return age < 60000 ? 'just now' : `${fmtAge(age).split(' ')[0]} ago`;
}

export function verdictTone(status: string): string {
  if (status === 'delivered' || status === 'completed') return 'ok';
  if (status === 'delayed') return 'warn';
  if (status === 'active' || status === 'queued' || status === 'in_flight') return 'accent';
  if (
    status === 'failed' ||
    status === 'unconfirmed_delivery' ||
    status === 'post_missing' ||
    status === 'merit_missing' ||
    status === 'missed'
  ) {
    return 'bad';
  }
  if (
    status === 'would_notify_not_sent' ||
    status === 'suppressed' ||
    status === 'ambiguous_user' ||
    status === 'extra_delivered'
  ) {
    return 'warn';
  }
  return '';
}

export function levelBadge(levelName: string): string {
  if (levelName === 'error' || levelName === 'fatal') return 'bad';
  if (levelName === 'warn') return 'warn';
  if (levelName === 'debug' || levelName === 'trace') return 'accent';
  return 'ok';
}

export function exportLogsJsonl(entries: AdminLogEntry[]): void {
  const text = entries.map((e) => JSON.stringify(e)).join('\n');
  const blob = new Blob([text], { type: 'application/x-ndjson' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `supernotifier-logs-${new Date().toISOString().replace(/[:.]/g, '-')}.jsonl`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

export function routeParams(hash = location.hash) {
  return new URLSearchParams(hash.split('?')[1] ?? '');
}

export function routeWith(
  path: string,
  values: Record<string, string | number | null>,
  base = new URLSearchParams(),
) {
  const query = new URLSearchParams(base);
  for (const [key, value] of Object.entries(values)) {
    if (value == null || value === '') query.delete(key);
    else query.set(key, String(value));
  }
  return query.size ? `${path}?${query}` : path;
}

export function updateFilters(
  values: Record<string, string | number | null>,
  path = location.hash.split('?')[0],
) {
  navigateHash(routeWith(path || '#overview', { page: null, ...values }, routeParams()));
}

export function currentPage(params: URLSearchParams) {
  const page = Number(params.get('page'));
  return Number.isInteger(page) && page > 0 && page <= 1000000 ? page : 1;
}

export function parsePostId(value: string) {
  const raw = value.trim();
  const match = raw.match(/(?:\.msg|#msg|[?&]msg=)(\d+)/i);
  const id = match?.[1] ?? raw.replace(/^(?:post:|#)/i, '');
  return /^\d+$/.test(id) && Number(id) > 0 && Number(id) <= 2147483647 ? id : '';
}

export function jobLink(id: string, queue: QueueKey = 'telegram') {
  return routeWith(`#queues/${queue}/failed`, { job: id });
}

export function jumpTarget(value: string) {
  const q = value.trim();
  const job = q.match(/^(?:(telegram|scraper):)?job:(.+)$/i);
  if (job)
    return jobLink(job[2].trim(), job[1]?.toLowerCase() === 'scraper' ? 'scraper' : 'telegram');
  if (/^tg:-?\d+$/i.test(q)) return '#users/' + q.slice(3);
  const id = parsePostId(q);
  if (id && !/^\d{10,}$/.test(q)) return '#post/' + id;
  return routeWith('#users', { query: q.replace(/^(?:uid:|user:|@)/i, '') });
}

export function notificationTone(type: string) {
  if (type === 'merit') return 'ok';
  if (type === 'post_mention') return 'accent';
  if (type === 'advanced_match' || type === 'tracked_phrase') return 'violet';
  if (type === 'remove_topic' || type.startsWith('sig_')) return 'warn';
  return 'teal';
}

export function explainLink(
  item: Pick<AdminNotificationItem, 'type' | 'telegram_id' | 'metadata'>,
  postId: number,
) {
  const merit = item.type === 'merit';
  const meritId =
    merit && typeof item.metadata.merit_id === 'string' ? item.metadata.merit_id : null;
  return routeWith(`#${merit ? 'explain-merit' : 'explain'}/${postId}/${item.telegram_id}`, {
    meritId,
  });
}
