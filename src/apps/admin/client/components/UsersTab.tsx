import {
  type AdminUserDetail,
  type AdminUserSearchResult,
  currentPage,
  routeWith,
  routeParams,
  updateFilters,
  type ToastFn,
  fmtTime,
} from '../api';
import { Pager, useResource, TimeBadge, moveResultFocus } from './Controls';
import { CopyButton } from './Shared';
import { UserFlags, UserRules, RecentNotifications } from './UserDetails';

export function UsersTab({
  selectedUserId,
  refreshKey,
  onToast,
}: {
  selectedUserId?: string;
  refreshKey: number;
  onToast: ToastFn;
}) {
  const params = routeParams();
  const query = params.get('query') || '';
  const blocked = params.get('blocked') || '';
  const isGroup = params.get('isGroup') || '';
  const page = currentPage(params);
  const search = routeWith('/api/users', {
    query,
    blocked,
    isGroup,
    limit: 50,
    offset: (page - 1) * 50,
  });
  const list = useResource<AdminUserSearchResult>(search, refreshKey);
  const items = list.data?.items ?? [];
  const {
    data: detail,
    loading,
    error,
  } = useResource<AdminUserDetail>(
    selectedUserId ? '/api/users/' + encodeURIComponent(selectedUserId) : null,
    refreshKey,
  );
  const usr = detail?.user ?? null;

  return (
    <>
      <form
        class="toolbar"
        onSubmit={(e) => {
          e.preventDefault();
          updateFilters(
            { query: String(new FormData(e.currentTarget).get('query') ?? '').trim() },
            '#users',
          );
        }}
      >
        <input
          key={query}
          name="query"
          defaultValue={query}
          placeholder="Search username, alias, telegram_id, uid"
          class="input-lg"
        />
        <select
          value={blocked}
          onChange={(e) => updateFilters({ blocked: e.currentTarget.value }, '#users')}
        >
          <option value="">All statuses</option>
          <option value="true">Blocked</option>
          <option value="false">Active</option>
        </select>
        <select
          value={isGroup}
          onChange={(e) => updateFilters({ isGroup: e.currentTarget.value }, '#users')}
        >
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
          <div class="feed list-scroll" onKeyDown={moveResultFocus}>
            {items.length === 0 ? (
              <div class="empty">
                {list.error || (list.loading ? 'Loading accounts…' : 'No users found.')}
              </div>
            ) : (
              items.map((row) => (
                <a
                  key={row.telegram_id}
                  class={`feed-item clickable ${selectedUserId === row.telegram_id ? 'selected' : ''}`}
                  href={routeWith(`#users/${row.telegram_id}`, {}, params)}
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
                </a>
              ))
            )}
          </div>
          <Pager page={page} count={items.length} more={!!list.data?.hasMore} />
        </div>
        <div class="user-detail">
          {loading && !detail ? (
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
                  <dt>Registered</dt>
                  <dd>{fmtTime(String(usr.created_at))}</dd>
                  <dt>Updated</dt>
                  <dd>{fmtTime(String(usr.updated_at))}</dd>
                  <dt>Notifications</dt>
                  <dd>
                    {detail.activity.day} in 24h · {detail.activity.week} in 7d
                  </dd>
                  <dt>Last notification</dt>
                  <dd>
                    <TimeBadge value={detail.recentNotifications[0]?.created_at} />
                  </dd>
                  <dt>Forum UID</dt>
                  <dd>{usr.user_id ?? '—'}</dd>
                  <dt>Aliases</dt>
                  <dd>{usr.alternative_usernames.join(', ') || 'none'}</dd>
                  <dt>Status</dt>
                  <dd>
                    <span class={`badge ${usr.blocked ? 'bad' : 'ok'}`}>
                      {usr.blocked ? 'Blocked' : 'Active'}
                    </span>{' '}
                    <span class="badge">{usr.is_group ? 'Group' : 'User'}</span>
                  </dd>
                  <dt>Preview length</dt>
                  <dd>{usr.post_length}</dd>
                  <dt>Min author posts</dt>
                  <dd>{usr.min_tracked_board_posts}</dd>
                </dl>
                <UserFlags user={usr} />
                <div class="kpi-row">
                  <a href={`#notifications?telegramId=${usr.telegram_id}`}>
                    View all notifications
                  </a>
                  <a href={`#explain?user=${usr.telegram_id}`}>Explain for this user</a>
                </div>
              </div>
              <UserRules key={usr.telegram_id} detail={detail} />
              <RecentNotifications detail={detail} />
            </>
          )}
        </div>
      </div>
    </>
  );
}
