import { Fragment } from 'preact';
import { useEffect, useMemo, useState } from 'preact/hooks';
import {
  type AdminNotificationItem as Item,
  currentPage,
  fmtAge,
  fmtTime,
  navigateHash,
  notificationTone,
  NOTIFICATION_TYPES,
  type NotificationPreview,
  routeWith,
  explainLink,
  routeParams,
  type ToastFn,
  updateFilters,
} from '../api';
import { Fields, Pager, RawData, useResource } from './Controls';
import { CopyButton, TimeBadge, UserChip } from './Shared';

const ranges: Record<string, number> = { '15m': 15, '1h': 60, '6h': 360, '24h': 1440, '7d': 10080 };

function reason(item: Item) {
  const m = item.metadata;
  if (m.phrase) return `“${m.phrase}”`;
  if (m.author) return `By ${m.author}`;
  if (m.board_id != null) return `Board #${m.board_id}`;
  if (m.merit_id) return `Merit ${String(m.merit_id).slice(0, 8)}`;
  if (m.advanced_match_id) return `Rule ${String(m.advanced_match_id).slice(0, 8)}`;
  if (m.topic_id != null) return `Topic #${m.topic_id}`;
  if (m.user_id != null) return `UID ${m.user_id}`;
  if (m.history) return 'Mention in edit';
  return item.post?.author ?? '—';
}

function Receipt({ item, onToast }: { item: Item; onToast: ToastFn }) {
  const meritId = typeof item.metadata.merit_id === 'string' ? item.metadata.merit_id : null;
  const preview = useResource<NotificationPreview>(
    item.post_id ? routeWith(`/api/posts/${item.post_id}/preview`, { meritId }) : null,
    0,
  );
  const post = item.post;
  const merit = preview.data?.merit;
  return (
    <div class="detail-panel grid grid-2">
      <div>
        <div class="card-title">
          Notification receipt{' '}
          <CopyButton value={item.id} label="Copy receipt ID" onToast={onToast} />
        </div>
        <div>
          {fmtTime(item.created_at)} · {item.username} ({item.telegram_id})
        </div>
        {item.dedupe_key && (
          <div class="mono xs">
            Dedupe · {item.dedupe_key} <CopyButton value={item.dedupe_key} onToast={onToast} />
          </div>
        )}
        <Fields value={item.metadata} />
        <RawData value={item} />
      </div>
      {item.post_id != null && (
        <div>
          <div class="card-title">
            Post #{item.post_id}{' '}
            {item.post && (
              <a
                target="_blank"
                rel="noreferrer"
                href={`https://bitcointalk.org/index.php?topic=${item.post.topic_id}.msg${item.post_id}#msg${item.post_id}`}
              >
                Open forum ↗
              </a>
            )}
          </div>
          {merit && (
            <p>
              +{merit.amount} merits · {merit.sender} → {merit.receiver}
            </p>
          )}
          {post ? (
            <>
              <strong>{post.title}</strong> by {post.author}{' '}
              {post.board_id != null && `· Board #${post.board_id}`}
              <p class="excerpt">
                {preview.error ||
                  (preview.loading
                    ? 'Loading preview…'
                    : preview.data?.text || 'No text available')}
              </p>
            </>
          ) : (
            preview.error || (preview.loading ? 'Loading preview…' : 'Post unavailable')
          )}
        </div>
      )}
    </div>
  );
}

export function NotificationsTab({
  refreshKey,
  onToast,
}: {
  refreshKey: number;
  onToast: ToastFn;
}) {
  const params = routeParams();
  const page = currentPage(params);
  const types = (params.get('types') || '').split(',').filter(Boolean);
  const user = params.get('user') || '';
  const telegramId = params.get('telegramId') || '';
  const postId = params.get('postId') || '';
  const range = params.get('range') || 'all';
  const [live, setLive] = useState(true);
  const [incoming, setIncoming] = useState<Item[]>([]);
  const [expanded, setExpanded] = useState('');
  const [reload, setReload] = useState(0);
  const query = new URLSearchParams({ limit: '50', offset: String((page - 1) * 50) });
  if (types.length) query.set('types', types.join(','));
  if (telegramId) query.set('telegramId', telegramId);
  if (user) query.set('user', user);
  if (postId) query.set('postId', postId);
  const filterKey = `${query}|${range}|${refreshKey}|${reload}`;
  const snapshot = useMemo(() => Date.now(), [filterKey]);
  const since = Object.hasOwn(ranges, range) ? snapshot - ranges[range] * 60000 : 0;
  if (since) query.set('since', new Date(since).toISOString());
  const { data, error, loading } = useResource<{ items: Item[]; hasMore: boolean }>(
    `/api/notifications?${query}`,
    filterKey,
  );
  useEffect(() => {
    setIncoming([]);
    setExpanded('');
    const receive = (event: Event) => {
      const item = (event as CustomEvent<Item>).detail;
      if (
        (types.length && !types.includes(item.type)) ||
        (postId && String(item.post_id) !== postId) ||
        (telegramId && item.telegram_id !== telegramId) ||
        (user &&
          item.telegram_id !== user &&
          !item.username?.toLowerCase().includes(user.toLowerCase())) ||
        Date.parse(item.created_at) < since
      )
        return;
      setIncoming((prev) =>
        prev.some((row) => row.id === item.id) ? prev : [item, ...prev].slice(0, 100),
      );
    };
    window.addEventListener('admin-notification', receive);
    return () => window.removeEventListener('admin-notification', receive);
  }, [filterKey]);
  const fresh = incoming.filter((i) => !data?.items.some((row) => row.id === i.id));
  const follow = live && page === 1 && !expanded;
  const [held, setHeld] = useState<Item[]>([]);
  const merged = [...fresh, ...(data?.items ?? [])];
  const rows = follow
    ? merged.slice(0, 50)
    : held.length && page === 1
      ? held
      : (data?.items ?? []);
  const unseen = fresh.filter((item) => !rows.some((row) => row.id === item.id)).length;
  useEffect(() => setHeld([]), [filterKey]);
  return (
    <>
      <form
        class="toolbar"
        key={filterKey}
        onSubmit={(e) => {
          e.preventDefault();
          const f = new FormData(e.currentTarget);
          const value = String(f.get('user')).trim();
          updateFilters({
            types: f.getAll('type').join(','),
            user: value.startsWith('tg:') ? '' : value,
            telegramId: value.startsWith('tg:') ? value.slice(3) : '',
            postId: String(f.get('postId')).trim(),
          });
        }}
      >
        <details class="picker">
          <summary>Types · {types.length || 'All'}</summary>
          <div class="picker-list">
            {NOTIFICATION_TYPES.map((t) => (
              <label key={t}>
                <input type="checkbox" name="type" value={t} defaultChecked={types.includes(t)} />{' '}
                {t.replaceAll('_', ' ')}
              </label>
            ))}
          </div>
        </details>
        <input
          class="input-sm"
          name="postId"
          placeholder="Post ID"
          defaultValue={postId}
          inputMode="numeric"
        />
        <input
          class="input-md"
          name="user"
          placeholder="User or Telegram ID"
          defaultValue={telegramId ? 'tg:' + telegramId : user}
        />
        <button class="btn primary">Apply</button>
        <button
          type="button"
          class="btn"
          onClick={() => {
            navigateHash('#notifications');
            setReload((n) => n + 1);
          }}
        >
          Reset
        </button>
        {Object.keys(ranges)
          .concat('all')
          .map((r) => (
            <button
              type="button"
              key={r}
              class={`btn sm ${range === r ? 'active' : ''}`}
              onClick={() => updateFilters({ range: r })}
            >
              {r}
            </button>
          ))}
        <button
          class="btn sm ml-auto"
          type="button"
          onClick={() => {
            setHeld(rows);
            if (!live) setExpanded('');
            setLive(!live);
          }}
        >
          {live ? 'Pause' : 'Resume'}
        </button>
        {!follow && unseen > 0 && (
          <button
            type="button"
            class="btn primary"
            onClick={() => {
              updateFilters({ page: null });
              setLive(true);
              setReload((n) => n + 1);
            }}
          >
            {unseen}
            {incoming.length === 100 ? '+' : ''} new · Latest
          </button>
        )}
      </form>
      {error && <div class="error-box">{error}</div>}
      <div class="table-wrap">
        <table class="receipts">
          <thead>
            <tr>
              {['Time', 'Type', 'Recipient', 'Post', 'Lag', 'Match', 'Actions'].map((t) => (
                <th key={t}>{t}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {!rows.length && (
              <tr>
                <td colSpan={7} class="empty">
                  {loading ? 'Loading notifications…' : 'No matching notifications.'}
                </td>
              </tr>
            )}
            {rows.map((item) => {
              const open = expanded === item.id;
              const toggle = () => {
                setHeld(rows);
                setExpanded(open ? '' : item.id);
              };
              const lag = item.deliveryLatencyMs;
              return (
                <Fragment key={item.id}>
                  <tr class={`clickable ${open ? 'selected' : ''}`} onClick={toggle}>
                    <td>
                      <TimeBadge value={item.created_at} />
                    </td>
                    <td>
                      <span class={`badge ${notificationTone(item.type)}`}>
                        {item.type.replaceAll('_', ' ')}
                      </span>
                    </td>
                    <td>
                      <UserChip
                        telegramId={item.telegram_id}
                        label={item.username}
                        stopPropagation
                      />{' '}
                      <CopyButton value={item.telegram_id} onToast={onToast} />
                    </td>
                    <td>
                      {item.post_id != null ? (
                        <>
                          <a
                            onClick={(e) => e.stopPropagation()}
                            class="truncate post-link"
                            href={`#post/${item.post_id}`}
                            title={item.post?.title}
                          >
                            #{item.post_id} {item.post?.title}
                          </a>
                          <CopyButton value={item.post_id} onToast={onToast} />
                        </>
                      ) : (
                        '—'
                      )}
                    </td>
                    <td>
                      {lag == null ? (
                        '—'
                      ) : (
                        <span
                          class={`badge ${lag >= 60000 ? 'bad' : lag >= 10000 ? 'warn' : 'ok'}`}
                          title={
                            item.type === 'merit'
                              ? 'From merit award to notification receipt'
                              : 'From forum publication to notification receipt'
                          }
                        >
                          {fmtAge(lag)}
                        </span>
                      )}
                    </td>
                    <td>
                      <span class="truncate match-text" title={reason(item)}>
                        {reason(item)}
                      </span>
                    </td>
                    <td>
                      <button class="btn sm" aria-expanded={open}>
                        {open ? 'Close' : 'Details'}
                      </button>{' '}
                      {item.post_id != null && (
                        <a
                          onClick={(e) => e.stopPropagation()}
                          href={explainLink(item, item.post_id)}
                        >
                          Explain
                        </a>
                      )}
                    </td>
                  </tr>
                  {open && (
                    <tr>
                      <td colSpan={7}>
                        <Receipt item={item} onToast={onToast} />
                      </td>
                    </tr>
                  )}
                </Fragment>
              );
            })}
          </tbody>
        </table>
      </div>
      <Pager
        page={page}
        more={!!data?.hasMore || (page === 1 && merged.length > 50)}
        count={rows.length}
      />
    </>
  );
}
