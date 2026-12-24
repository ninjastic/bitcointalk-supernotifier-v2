import { useMemo, useState } from 'preact/hooks';
import { TimeBadge } from './Controls';
import type { ComponentChild } from 'preact';

import { type AdminUserDetail, explainLink, notificationTone, fmtTime } from '../api';

export function UserFlags({ user }: { user: AdminUserDetail['user'] }) {
  const flags = [
    ['Mentions', user.enable_mentions],
    ['Direct mentions only', user.enable_only_direct_mentions],
    ['Ignore nested quotes', user.enable_ignore_nested_quotes],
    ['Merits', user.enable_merits],
    ['Moderation logs', user.enable_modlogs],
    ['Auto-track topics', user.enable_auto_track_topics],
    ['Rich notifications', user.enable_new_notifications],
    ['Telegram topics', user.enable_topics],
  ] as const;

  return (
    <>
      <div class="card-title">Flags</div>
      <div class="user-flags">
        {flags.map(([label, enabled]) => (
          <div key={label}>
            {label}
            <span class={`badge ${enabled ? 'ok' : 'bad'}`}>{String(enabled)}</span>
          </div>
        ))}
      </div>
    </>
  );
}

function RuleGroup({ label, children }: { label: string; children: ComponentChild[] }) {
  if (!children.length) return null;
  return (
    <details class="rule-group" open={children.length <= 5}>
      <summary>
        {label} <span class="badge">{children.length}</span>
      </summary>
      <ul>{children}</ul>
    </details>
  );
}

function topicLink(id: number, title: string | null, postId?: number | null) {
  return (
    <a href={postId ? `#post/${postId}` : `https://bitcointalk.org/index.php?topic=${id}.0`}>
      {title || 'Topic'} <span class="muted">#{id}</span>
    </a>
  );
}

function boardLink(id: number, name: string | null) {
  return (
    <a href={`https://bitcointalk.org/index.php?board=${id}.0`}>
      {name || 'Board'} <span class="muted">#{id}</span>
    </a>
  );
}

export function UserRules({ detail }: { detail: AdminUserDetail }) {
  const [search, setSearch] = useState('');
  const {
    trackedPhrases,
    trackedUsers,
    trackedBoards,
    trackedTopics,
    advancedMatches,
    ignoredUsers,
    ignoredTopics,
    ignoredBoards,
    telegramTopics,
  } = useMemo(() => {
    const needle = search.trim().toLowerCase();
    if (!needle) return detail;
    const matches = (rule: unknown) => JSON.stringify(rule).toLowerCase().includes(needle);
    return {
      trackedPhrases: detail.trackedPhrases.filter(matches),
      trackedUsers: detail.trackedUsers.filter(matches),
      trackedBoards: detail.trackedBoards.filter(matches),
      trackedTopics: detail.trackedTopics.filter(matches),
      advancedMatches: detail.advancedMatches.filter(matches),
      ignoredUsers: detail.ignoredUsers.filter(matches),
      ignoredTopics: detail.ignoredTopics.filter(matches),
      ignoredBoards: detail.ignoredBoards.filter(matches),
      telegramTopics: detail.telegramTopics.filter(matches),
    };
  }, [detail, search]);
  const trackedCount =
    trackedPhrases.length +
    trackedUsers.length +
    trackedBoards.length +
    trackedTopics.length +
    advancedMatches.length;
  const ignoredCount = ignoredUsers.length + ignoredTopics.length + ignoredBoards.length;

  return (
    <>
      <div class="toolbar section-gap">
        <input
          type="search"
          aria-label="Filter rules"
          class="input-lg"
          value={search}
          onInput={(e) => setSearch(e.currentTarget.value)}
          placeholder="Filter rules, ignores and threads"
        />
      </div>
      <div class="grid user-rules">
        <div class="card">
          <div class="card-title">
            Tracked Rules <span class="badge">{trackedCount}</span>
          </div>
          {!trackedCount && <div class="muted">No tracking rules.</div>}
          <RuleGroup label="Phrases">
            {trackedPhrases.map((p) => (
              <li key={p.id}>
                <strong>“{p.phrase}”</strong>{' '}
                <span class="muted xs">Added {fmtTime(p.created_at)}</span>
              </li>
            ))}
          </RuleGroup>
          <RuleGroup label="Users">
            {trackedUsers.map((u) => (
              <li key={u.username}>
                {u.username}{' '}
                <span class="badge">{u.only_topics ? 'Topics only' : 'All posts'}</span>{' '}
                <span class="muted xs">Added {fmtTime(u.created_at)}</span>
              </li>
            ))}
          </RuleGroup>
          <RuleGroup label="Boards">
            {trackedBoards.map((b) => (
              <li key={b.board_id}>{boardLink(b.board_id, b.board_name)}</li>
            ))}
          </RuleGroup>
          <RuleGroup label="Topics">
            {trackedTopics.map((t) => (
              <li key={t.topic_id}>
                {topicLink(t.topic_id, t.title, t.post_id)}
                {t.authorWhitelist.length > 0 && (
                  <div>Only authors · {t.authorWhitelist.join(', ')}</div>
                )}
              </li>
            ))}
          </RuleGroup>
          <RuleGroup label="Advanced matches">
            {advancedMatches.map((m) => (
              <li key={m.id}>
                <strong>{m.name}</strong>{' '}
                <span class="badge">{m.only_topics ? 'Topics only' : 'All posts'}</span>
                {m.title_regex && (
                  <div>
                    Title regex · <code>{m.title_regex}</code>
                  </div>
                )}
                {m.content_regex && (
                  <div>
                    Content regex · <code>{m.content_regex}</code>
                  </div>
                )}
                {m.authors.length > 0 && <div>Authors · {m.authors.join(', ')}</div>}
                {m.boards.map((b) => (
                  <div key={b.board_id}>Board · {boardLink(b.board_id, b.name)}</div>
                ))}
                {m.topics.map((t) => (
                  <div key={t.topic_id}>Topic · {topicLink(t.topic_id, t.title)}</div>
                ))}
                <div class="muted mono xs">ID {m.id}</div>
              </li>
            ))}
          </RuleGroup>
        </div>
        <div class="grid">
          <div class="card">
            <div class="card-title">
              Ignores <span class="badge">{ignoredCount}</span>
            </div>
            {!ignoredCount && <div class="muted">No ignores.</div>}
            <RuleGroup label="Users">
              {ignoredUsers.map((name) => (
                <li key={name}>{name}</li>
              ))}
            </RuleGroup>
            <RuleGroup label="Topics">
              {ignoredTopics.map((t) => (
                <li key={t.topic_id}>{topicLink(t.topic_id, t.title, t.post_id)}</li>
              ))}
            </RuleGroup>
            <RuleGroup label="Boards">
              {ignoredBoards.map((b) => (
                <li key={b.board_id}>{boardLink(b.board_id, b.board_name)}</li>
              ))}
            </RuleGroup>
          </div>
          <div class="card">
            <div class="card-title">
              Telegram Topics <span class="badge">{telegramTopics.length}</span>
            </div>
            {!telegramTopics.length && <div class="muted">No threads configured.</div>}
            {telegramTopics.map((t) => (
              <div class="telegram-thread" key={t.category}>
                {t.category} <span class="badge">Thread #{t.message_thread_id}</span>
              </div>
            ))}
          </div>
        </div>
      </div>
    </>
  );
}

export function RecentNotifications({ detail }: { detail: AdminUserDetail }) {
  const { recentNotifications, advancedMatches } = detail;
  return (
    <div class="card section-gap">
      <div class="card-title">
        Recent Notifications <span class="badge">{recentNotifications.length}</span>
      </div>
      {!recentNotifications.length && <div class="empty">No notifications yet.</div>}
      <div class="notification-log">
        {recentNotifications.map((item) => {
          const fields = Object.entries(item.metadata)
            .flatMap(([key, value]) => {
              if (key === 'post_id' && item.post_id != null) return [];
              if (key === 'author' && value === item.post?.author) return [];
              const match =
                key === 'advanced_match_id' && advancedMatches.find((m) => m.id === value);
              return [match ? `match=${match.name}` : `${key}=${String(value)}`];
            })
            .join('  ');
          const { post, post_id: postId } = item;
          const summary = [post?.title, post && `by ${post.author}`, fields]
            .filter(Boolean)
            .join(' · ');
          return (
            <div class="user-notification" key={item.id}>
              <TimeBadge value={item.created_at} />
              <span class={`badge ${notificationTone(item.type)}`}>
                {item.type.replaceAll('_', ' ')}
              </span>
              <span class="notification-message" title={summary}>
                {postId != null && (
                  <a href={`#post/${postId}`}>
                    #{postId} {post?.title}
                  </a>
                )}
                {post && <> by {post.author}</>}
                {fields && (
                  <span class="muted">
                    {postId != null && ' · '}
                    {fields}
                  </span>
                )}
              </span>
              {post && (
                <a
                  target="_blank"
                  rel="noreferrer"
                  href={`https://bitcointalk.org/index.php?topic=${post.topic_id}.msg${postId}#msg${postId}`}
                >
                  Forum ↗
                </a>
              )}
              {postId != null && <a href={explainLink(item, postId)}>Explain</a>}
            </div>
          );
        })}
      </div>
    </div>
  );
}
