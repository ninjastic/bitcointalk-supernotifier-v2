import { Fragment } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';

import {
  type AdminNotificationItem,
  apiFetch,
  errorMessage,
  fmtAge,
  isIgnoredFetchError,
  navigateHash,
  NOTIFICATION_TYPES,
  type ToastFn,
} from '../api';
import { CopyButton, PostChip, TimeBadge, UserChip } from './Shared';

const RANGE_MS: Record<string, number> = {
  '15m': 900_000,
  '1h': 3_600_000,
  '6h': 21_600_000,
  '24h': 86_400_000,
  '7d': 604_800_000,
};

function formatDetail(item: AdminNotificationItem): string {
  const m = item.metadata;
  if (m.phrase) return `phrase: ${String(m.phrase)}`;
  if (m.author) return `author: ${String(m.author)}`;
  if (m.merit_id) return `merit: ${String(m.merit_id).slice(0, 8)}`;
  if (m.board_id !== undefined) return `board: ${String(m.board_id)}`;
  if (m.advanced_match_id) return `match: ${String(m.advanced_match_id).slice(0, 8)}`;
  return '—';
}

export function NotificationsTab({
  refreshKey,
  latestLiveNotification,
  onToast,
}: {
  refreshKey: number;
  latestLiveNotification: AdminNotificationItem | null;
  onToast: ToastFn;
}) {
  const [items, setItems] = useState<AdminNotificationItem[]>([]);
  const [hasMore, setHasMore] = useState(false);
  const [offset, setOffset] = useState(0);
  const [filters, setFilters] = useState({ type: '', postId: '', user: '' });
  const [range, setRange] = useState('all');
  const [live, setLive] = useState(true);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const formRef = useRef<HTMLFormElement | null>(null);
  const limit = 50;

  useEffect(() => {
    const controller = new AbortController();
    const params = new URLSearchParams({ limit: String(limit), offset: String(offset) });
    if (filters.type) params.set('type', filters.type);
    if (filters.postId) params.set('postId', filters.postId);
    if (filters.user) params.set('user', filters.user);
    if (RANGE_MS[range]) params.set('since', new Date(Date.now() - RANGE_MS[range]).toISOString());

    void apiFetch<{ items: AdminNotificationItem[]; hasMore: boolean }>(
      `/api/notifications?${params.toString()}`,
      { signal: controller.signal },
    )
      .then((data) => {
        setItems(data.items);
        setHasMore(data.hasMore);
      })
      .catch((err) => {
        if (!isIgnoredFetchError(err)) {
          onToast(`Failed to load notifications: ${errorMessage(err)}`, 'bad');
        }
      });
    return () => controller.abort();
  }, [offset, filters, range, refreshKey, onToast]);

  useEffect(() => {
    if (
      !latestLiveNotification ||
      !live ||
      offset !== 0 ||
      filters.type ||
      filters.postId ||
      filters.user
    ) {
      return;
    }
    setItems((prev) => {
      if (prev.some((x) => x.id === latestLiveNotification.id)) return prev;
      return [latestLiveNotification, ...prev].slice(0, limit);
    });
  }, [latestLiveNotification, live, offset, filters]);

  return (
    <>
      <form
        ref={formRef}
        class="toolbar"
        onSubmit={(e) => {
          e.preventDefault();
          const data = new FormData(e.currentTarget);
          setFilters({
            type: String(data.get('type') ?? ''),
            postId: String(data.get('postId') ?? '').trim(),
            user: String(data.get('user') ?? '').trim(),
          });
          setOffset(0);
        }}
      >
        <select name="type" defaultValue="">
          <option value="">All types</option>
          {NOTIFICATION_TYPES.map((t) => (
            <option key={t} value={t}>
              {t}
            </option>
          ))}
        </select>
        <input name="postId" placeholder="Post ID" class="input-sm" />
        <input name="user" placeholder="Username or Telegram ID" class="input-md" />
        <button class="btn primary" type="submit">
          Apply
        </button>
        <button
          class="btn"
          type="button"
          onClick={() => {
            formRef.current?.reset();
            setFilters({ type: '', postId: '', user: '' });
            setRange('all');
            setOffset(0);
          }}
        >
          Reset
        </button>
        <div class="flex gap-sm">
          {['15m', '1h', '6h', '24h', '7d', 'all'].map((key) => (
            <button
              key={key}
              type="button"
              class={`btn sm ${range === key ? 'active' : ''}`}
              onClick={() => {
                setRange(key);
                setOffset(0);
              }}
            >
              {key === 'all' ? 'All' : key}
            </button>
          ))}
        </div>
        <label class="small muted ml-auto flex items-center gap-sm">
          <input
            type="checkbox"
            checked={live}
            onChange={(e) => setLive(e.currentTarget.checked)}
          />
          Live prepend
        </label>
      </form>

      <div class="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Time</th>
              <th>Type</th>
              <th>Recipient</th>
              <th>Post</th>
              <th>Lag</th>
              <th>Detail</th>
              <th>Action</th>
            </tr>
          </thead>
          <tbody>
            {items.length === 0 ? (
              <tr>
                <td colSpan={7} class="empty">
                  No notifications matched the current filter.
                </td>
              </tr>
            ) : (
              items.map((item) => {
                const isExpanded = expandedId === item.id;
                return (
                  <Fragment key={item.id}>
                    <tr
                      class="clickable"
                      onClick={() => setExpandedId(isExpanded ? null : item.id)}
                    >
                      <td>
                        <TimeBadge value={item.created_at} />
                      </td>
                      <td>
                        <span class="badge accent">{item.type}</span>
                      </td>
                      <td>
                        <UserChip
                          telegramId={item.telegram_id}
                          label={item.username}
                          stopPropagation
                        />{' '}
                        <CopyButton value={item.telegram_id} onToast={onToast} />
                        <div class="muted mono xs">{item.telegram_id}</div>
                      </td>
                      <td>
                        {item.post_id && (
                          <>
                            <PostChip postId={item.post_id} stopPropagation />{' '}
                            <CopyButton value={item.post_id} onToast={onToast} />{' '}
                          </>
                        )}
                        {item.post ? (
                          <span class="small">{item.post.title.slice(0, 70)}</span>
                        ) : (
                          <span class="muted xs">—</span>
                        )}
                      </td>
                      <td class="mono xs">
                        {item.deliveryLatencyMs !== null ? fmtAge(item.deliveryLatencyMs) : '—'}
                      </td>
                      <td class="mono xs">
                        {formatDetail(item)}{' '}
                        <CopyButton value={item.dedupe_key} onToast={onToast} />
                      </td>
                      <td>
                        {item.post_id && (
                          <button
                            type="button"
                            class="btn sm"
                            onClick={(e) => {
                              e.stopPropagation();
                              navigateHash(
                                `#${item.type === 'merit' ? 'explain-merit' : 'explain'}/${item.post_id}/${item.telegram_id}`,
                              );
                            }}
                          >
                            Explain
                          </button>
                        )}
                      </td>
                    </tr>
                    {isExpanded && (
                      <tr>
                        <td colSpan={7}>
                          <pre class="json">{JSON.stringify(item, null, 2)}</pre>
                        </td>
                      </tr>
                    )}
                  </Fragment>
                );
              })
            )}
          </tbody>
        </table>
      </div>

      <div class="toolbar section-gap">
        <button
          type="button"
          class="btn sm"
          disabled={offset === 0}
          onClick={() => setOffset(Math.max(0, offset - limit))}
        >
          Prev
        </button>
        <span class="muted xs">
          Offset {offset} · Showing {items.length}
        </span>
        <button
          type="button"
          class="btn sm"
          disabled={!hasMore}
          onClick={() => setOffset(offset + limit)}
        >
          Next
        </button>
      </div>
    </>
  );
}
