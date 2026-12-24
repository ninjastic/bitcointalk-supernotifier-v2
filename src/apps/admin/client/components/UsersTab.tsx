import { useEffect, useState } from 'preact/hooks';

import {
  type AdminUserDetail,
  type AdminUserSearchResult,
  apiFetch,
  errorMessage,
  isIgnoredFetchError,
  navigateHash,
  type ToastFn,
} from '../api';
import { CopyButton, TimeBadge } from './Shared';

export function UsersTab({
  selectedUserId,
  initialQuery,
  refreshKey,
  onToast,
}: {
  selectedUserId?: string;
  initialQuery: string;
  refreshKey: number;
  onToast: ToastFn;
}) {
  const [query, setQuery] = useState(initialQuery);
  const [blocked, setBlocked] = useState('');
  const [isGroup, setIsGroup] = useState('');
  const [items, setItems] = useState<AdminUserSearchResult['items']>([]);
  const [detail, setDetail] = useState<AdminUserDetail | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setQuery(initialQuery);
  }, [initialQuery]);

  useEffect(() => {
    const controller = new AbortController();
    const params = new URLSearchParams({ limit: '50' });
    if (query) params.set('query', query);
    if (blocked) params.set('blocked', blocked);
    if (isGroup) params.set('isGroup', isGroup);

    void apiFetch<AdminUserSearchResult>(`/api/users?${params.toString()}`, {
      signal: controller.signal,
    })
      .then((data) => setItems(data.items))
      .catch((err) => {
        if (!isIgnoredFetchError(err)) {
          onToast(`Failed to load users: ${errorMessage(err)}`, 'bad');
        }
      });
    return () => controller.abort();
  }, [query, blocked, isGroup, refreshKey, onToast]);

  useEffect(() => {
    if (!selectedUserId) {
      setDetail(null);
      setError(null);
      return;
    }
    const controller = new AbortController();
    setLoading(true);
    setError(null);
    void apiFetch<AdminUserDetail>(`/api/users/${encodeURIComponent(selectedUserId)}`, {
      signal: controller.signal,
    })
      .then((data) => setDetail(data))
      .catch((err) => {
        if (!isIgnoredFetchError(err)) {
          setError(errorMessage(err));
          setDetail(null);
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [selectedUserId, refreshKey]);

  const usr = detail?.user ?? null;

  return (
    <>
      <form
        class="toolbar"
        onSubmit={(e) => {
          e.preventDefault();
          setQuery(String(new FormData(e.currentTarget).get('query') ?? '').trim());
        }}
      >
        <input
          key={initialQuery}
          name="query"
          defaultValue={initialQuery}
          placeholder="Search username, alias, telegram_id, uid"
          class="input-lg"
        />
        <select value={blocked} onChange={(e) => setBlocked(e.currentTarget.value)}>
          <option value="">All statuses</option>
          <option value="true">Blocked</option>
          <option value="false">Active</option>
        </select>
        <select value={isGroup} onChange={(e) => setIsGroup(e.currentTarget.value)}>
          <option value="">Users &amp; groups</option>
          <option value="false">Users only</option>
          <option value="true">Groups only</option>
        </select>
        <button class="btn primary" type="submit">
          Search
        </button>
      </form>

      <div class="split">
        <div class="card">
          <div class="card-title">
            <span>Users</span>
          </div>
          <div class="feed list-scroll">
            {items.length === 0 ? (
              <div class="empty">No users found.</div>
            ) : (
              items.map((row) => (
                <div
                  key={row.telegram_id}
                  class="feed-item clickable"
                  onClick={() => navigateHash(`#users/${row.telegram_id}`)}
                >
                  <div class="flex-1">
                    <div>
                      <strong>{row.username || '(no username)'}</strong>{' '}
                      {row.blocked && <span class="badge bad">blocked</span>}{' '}
                      {row.is_group && <span class="badge">group</span>}
                    </div>
                    <div class="muted mono xs">
                      tg {row.telegram_id}
                      {row.user_id ? ` · uid ${row.user_id}` : ''}
                    </div>
                  </div>
                </div>
              ))
            )}
          </div>
        </div>

        <div>
          {loading ? (
            <div class="card empty">Loading user details...</div>
          ) : error ? (
            <div class="error-box">{error}</div>
          ) : !detail || !usr ? (
            <div class="card empty">Select a user from the list.</div>
          ) : (
            <>
              <div class="card">
                <div class="card-title">
                  <span>{usr.username || usr.telegram_id}</span>
                  <span class="mono xs">
                    tg {usr.telegram_id} <CopyButton value={usr.telegram_id} onToast={onToast} />
                  </span>
                </div>
                <dl class="kv">
                  <dt>Forum UID</dt>
                  <dd>{usr.user_id ?? '—'}</dd>
                  <dt>Aliases</dt>
                  <dd>{usr.alternative_usernames.join(', ') || 'none'}</dd>
                  <dt>Status</dt>
                  <dd>
                    <span class={`badge ${usr.blocked ? 'bad' : 'ok'}`}>
                      blocked={String(usr.blocked)}
                    </span>{' '}
                    group={String(usr.is_group)}
                  </dd>
                  <dt>Preview length</dt>
                  <dd>{usr.post_length}</dd>
                  <dt>Min author posts</dt>
                  <dd>{usr.min_tracked_board_posts}</dd>
                  <dt>Flags</dt>
                  <dd>
                    mentions={String(usr.enable_mentions)}, directOnly=
                    {String(usr.enable_only_direct_mentions)}, ignoreNested=
                    {String(usr.enable_ignore_nested_quotes)}, merits={String(usr.enable_merits)},
                    modlogs={String(usr.enable_modlogs)}, autoTrack=
                    {String(usr.enable_auto_track_topics)}, rich=
                    {String(usr.enable_new_notifications)}, topics={String(usr.enable_topics)}
                  </dd>
                </dl>
              </div>

              <div class="grid grid-2 section-gap">
                <div class="card">
                  <div class="card-title">
                    <span>Tracked Rules</span>
                  </div>
                  <pre class="json">
                    {JSON.stringify(
                      {
                        trackedPhrases: detail.trackedPhrases,
                        trackedUsers: detail.trackedUsers,
                        trackedBoards: detail.trackedBoards,
                        trackedTopics: detail.trackedTopics,
                        advancedMatches: detail.advancedMatches,
                      },
                      null,
                      2,
                    )}
                  </pre>
                </div>
                <div class="card">
                  <div class="card-title">
                    <span>Ignores &amp; Telegram Topics</span>
                  </div>
                  <pre class="json">
                    {JSON.stringify(
                      {
                        ignoredUsers: detail.ignoredUsers,
                        ignoredTopics: detail.ignoredTopics,
                        ignoredBoards: detail.ignoredBoards,
                        telegramTopics: detail.telegramTopics,
                      },
                      null,
                      2,
                    )}
                  </pre>
                </div>
              </div>

              <div class="card section-gap">
                <div class="card-title">
                  <span>Recent Notifications ({detail.recentNotifications.length})</span>
                </div>
                <div class="table-wrap">
                  <table>
                    <thead>
                      <tr>
                        <th>Time</th>
                        <th>Type</th>
                        <th>Metadata</th>
                      </tr>
                    </thead>
                    <tbody>
                      {detail.recentNotifications.length === 0 ? (
                        <tr>
                          <td colSpan={3} class="empty">
                            No notifications yet.
                          </td>
                        </tr>
                      ) : (
                        detail.recentNotifications.map((rn) => (
                          <tr key={rn.id}>
                            <td>
                              <TimeBadge value={rn.created_at} />
                            </td>
                            <td>
                              <span class="badge accent">{rn.type}</span>
                            </td>
                            <td class="mono xs">{JSON.stringify(rn.metadata)}</td>
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table>
                </div>
              </div>
            </>
          )}
        </div>
      </div>
    </>
  );
}
