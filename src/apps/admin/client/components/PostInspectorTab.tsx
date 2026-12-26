import { useEffect, useRef, useState } from 'preact/hooks';
import {
  apiFetch,
  errorMessage,
  fmtAge,
  fmtTime,
  isIgnoredFetchError,
  navigateHash,
  parsePostId,
  type PostInspectionData,
  type PostSimulationResult,
  type RecentPostItem,
  type ToastFn,
  routeParams,
  routeWith,
  updateFilters,
  type AdminLogEntry,
} from '../api';
import {
  PostDeliveryJobsCard,
  PostMeritsCard,
  PostNotifiedUsersCard,
  SimulationCard,
} from './PostInspectorCards';
import { CopyButton, LogList, TimeBadge } from './Shared';
import { useResource, moveResultFocus } from './Controls';

function Timeline({ detail }: { detail: PostInspectionData }) {
  const { post, notifiedUsers, bullmqJobs, outbox } = detail;
  if (!post) return null;
  const queued = [
    ...outbox.map((o) => Date.parse(o.created_at)),
    ...bullmqJobs.map((j) => j.timestamp),
  ].filter((t) => Number.isFinite(t) && t > 0);
  const receipt = notifiedUsers[0]?.created_at;
  const failed = bullmqJobs.filter((j) => j.state === 'failed').length;
  const steps = [
    { label: 'Published', time: post.date },
    { label: 'Scraped', time: post.created_at, note: fmtAge(post.scrapeLagMs) + ' lag' },
    {
      label: 'Checked',
      note: post.checked ? 'Yes' : 'Unchecked',
      tone: post.checked ? 'ok' : 'warn',
    },
    {
      label: 'Queue evidence',
      time: queued.length ? Math.min(...queued) : null,
      note: failed
        ? `${failed} failed`
        : queued.length
          ? `${queued.length} jobs`
          : 'No visible jobs',
      tone: failed ? 'bad' : '',
    },
    {
      label: 'First receipt',
      time: receipt,
      note: receipt
        ? `${fmtAge(Date.parse(receipt) - Date.parse(post.date))} after post`
        : 'No receipt',
    },
  ];
  return (
    <div class="timeline">
      {steps.map((s) => (
        <div key={s.label} class={s.tone}>
          <strong>{s.label}</strong>
          {s.time && <div class="mono xs">{fmtTime(s.time)}</div>}
          {s.note && <div class="small">{s.note}</div>}
        </div>
      ))}
    </div>
  );
}

function PostLogs({
  id,
  refreshKey,
  onToast,
}: {
  id: number;
  refreshKey: number;
  onToast: ToastFn;
}) {
  const { data, error, loading } = useResource<{ entries: AdminLogEntry[] }>(
    `/api/logs?query=${id}&limit=250`,
    refreshKey,
  );
  return (
    <div class="section-gap">
      <div class="card-title">
        Recent log matches <a href={`#logs?query=${id}`}>Follow live</a>
      </div>
      {error && <div class="error-box">{error}</div>}
      <LogList
        entries={data?.entries ?? []}
        query={String(id)}
        onToast={onToast}
        emptyText={loading ? 'Loading logs…' : 'No recent log matches.'}
      />
    </div>
  );
}

export function PostInspectorTab({
  postIdParam,
  refreshKey,
  onToast,
}: {
  postIdParam?: string;
  refreshKey: number;
  onToast: ToastFn;
}) {
  const params = routeParams();
  const query = params.get('query') ?? '';
  const [invalid, setInvalid] = useState(false);
  const [simResult, setResult] = useState<PostSimulationResult | null>(null);
  const [simLoading, setBusy] = useState(false);
  const [simError, setError] = useState('');
  const run = useRef<AbortController | null>(null);
  const recent = useResource<{ items: RecentPostItem[] }>(
    `/api/posts/recent?limit=30&query=${encodeURIComponent(query)}`,
    refreshKey,
  );
  const {
    data: detail,
    error,
    loading,
  } = useResource<PostInspectionData>(
    postIdParam ? `/api/posts/${encodeURIComponent(postIdParam)}` : null,
    refreshKey,
  );
  const post = detail?.post;
  const id = Number(postIdParam);
  useEffect(() => {
    setResult(null);
    setError('');
    setBusy(false);
    setInvalid(false);
    return () => run.current?.abort();
  }, [postIdParam]);
  const simulate = async () => {
    run.current?.abort();
    const controller = new AbortController();
    run.current = controller;
    setBusy(true);
    setError('');
    setResult(null);
    try {
      const data = await apiFetch<PostSimulationResult>(`/api/posts/${id}/simulate`, {
        signal: controller.signal,
      });
      if (!controller.signal.aborted) setResult(data);
    } catch (err) {
      if (!isIgnoredFetchError(err)) setError(errorMessage(err));
    } finally {
      if (!controller.signal.aborted) setBusy(false);
    }
  };
  const content = params.get('mode') || 'plain';
  const tabs = ['Content', 'Notifications', 'Simulation', 'Merits', 'Jobs', 'Logs'];
  const active = tabs.find((t) => t === params.get('tab')) ?? (post ? 'Content' : 'Notifications');
  const counts: Record<string, number | undefined> = detail
    ? {
        Notifications: detail.notifiedUsers.length,
        Merits: detail.merits.length,
        Jobs: detail.bullmqJobs.length + detail.outbox.length,
      }
    : {};
  return (
    <>
      <form
        class="toolbar"
        onSubmit={(e) => {
          e.preventDefault();
          const value = parsePostId(String(new FormData(e.currentTarget).get('lookup')));
          setInvalid(!value);
          if (value) navigateHash(routeWith('#post/' + value, { query }));
        }}
      >
        <input
          key={postIdParam}
          name="lookup"
          class="input-lg"
          defaultValue={postIdParam ?? ''}
          placeholder="Post ID or BitcoinTalk post URL"
        />
        <button class="btn primary">Inspect post</button>
        {invalid && (
          <span class="failure">Enter a positive post ID or a link containing a message ID.</span>
        )}
      </form>
      <div class="split">
        <div class="card">
          <div class="card-title">Recent posts</div>
          <form
            class="toolbar"
            onSubmit={(e) => {
              e.preventDefault();
              updateFilters({ query: String(new FormData(e.currentTarget).get('query')).trim() });
            }}
          >
            <input
              key={query}
              name="query"
              class="flex-1"
              defaultValue={query}
              placeholder="Filter ID, author, title"
            />
            <button class="btn sm">Filter</button>
          </form>
          <div class="feed list-scroll" onKeyDown={moveResultFocus}>
            {!recent.data?.items.length && (
              <div class="empty">
                {recent.error || (recent.loading ? 'Loading…' : 'No posts found.')}
              </div>
            )}
            {recent.data?.items.map((row) => (
              <a
                key={row.post_id}
                class={`feed-item clickable ${id === row.post_id ? 'selected' : ''}`}
                href={routeWith('#post/' + row.post_id, { query })}
              >
                <div class="flex-1">
                  <span class="mono">#{row.post_id}</span>{' '}
                  <span class={`badge ${row.notificationsCount ? 'ok' : ''}`}>
                    {row.notificationsCount} notifications
                  </span>{' '}
                  {!row.checked && <span class="badge warn">Unchecked</span>}
                  <div class="small truncate" title={row.title}>
                    {row.title}
                  </div>
                  <div class="muted xs">
                    {row.author} · <TimeBadge value={row.created_at} />
                  </div>
                </div>
              </a>
            ))}
          </div>
        </div>
        <div>
          {error && <div class="error-box">{error}</div>}
          {!detail && !error && (
            <div class="card empty">
              {loading ? 'Inspecting post…' : 'Choose a post or enter its URL.'}
            </div>
          )}
          {detail && (
            <>
              {!post ? (
                <div class="verdict-banner warn">
                  Post #{id} is unavailable. Recorded receipts, jobs and logs are still listed
                  below.
                </div>
              ) : (
                <div class="card">
                  <div class="card-title">
                    Post #{post.post_id} <CopyButton value={id} onToast={onToast} />
                    <a
                      class="ml-auto"
                      href={`https://bitcointalk.org/index.php?topic=${post.topic_id}.msg${id}#msg${id}`}
                      target="_blank"
                      rel="noreferrer"
                    >
                      BitcoinTalk ↗
                    </a>
                  </div>
                  <h3 class="post-heading">{post.title}</h3>
                  <div class="small">
                    {post.author} (UID {post.author_uid}) · Topic #{post.topic_id} ·{' '}
                    {post.board_name} {post.board_id != null && `#${post.board_id}`}
                  </div>
                  <div class="kpi-row">
                    <span class={`badge ${post.checked ? 'ok' : 'warn'}`}>
                      {post.checked ? 'Checked' : 'Unchecked'}
                    </span>
                    <span class={`badge ${post.archive ? 'warn' : ''}`}>
                      {post.archive ? 'Archived' : 'Current'}
                    </span>
                    <span class="badge accent">{post.isTopicOp ? 'Topic starter' : 'Reply'}</span>
                    <span class={`badge ${post.versionsCount ? 'violet' : ''}`}>
                      {post.versionsCount
                        ? `${post.versionsCount} pending edit checks`
                        : 'No pending edit checks'}
                    </span>
                  </div>
                  <Timeline detail={detail} />
                  <form
                    class="toolbar m-0"
                    onSubmit={(e) => {
                      e.preventDefault();
                      const user = String(new FormData(e.currentTarget).get('user')).trim();
                      if (user) navigateHash(`#explain/${id}/${encodeURIComponent(user)}`);
                    }}
                  >
                    <input
                      name="user"
                      placeholder="Username, Telegram ID or uid:123"
                      class="input-lg"
                      required
                    />
                    <button class="btn sm">Explain for user</button>
                    <button
                      class="btn sm primary ml-auto"
                      type="button"
                      disabled={simLoading}
                      onClick={() => {
                        updateFilters({ tab: 'Simulation' });
                        void simulate();
                      }}
                    >
                      Simulate all matchers
                    </button>
                  </form>
                </div>
              )}
              <div class="subtabs section-gap">
                {tabs.map((t) => (
                  <button
                    key={t}
                    class={`btn sm ${active === t ? 'active' : ''}`}
                    disabled={!post && (t === 'Content' || t === 'Simulation')}
                    onClick={() => updateFilters({ tab: t })}
                  >
                    {t} {counts[t]}
                  </button>
                ))}
              </div>
              {active === 'Content' && post && (
                <div class="card">
                  <div class="subtabs">
                    {['plain', 'quotes', 'raw'].map((m) => (
                      <button
                        key={m}
                        class={`btn sm ${m === content ? 'active' : ''}`}
                        onClick={() => updateFilters({ mode: m })}
                      >
                        {m === 'plain'
                          ? 'Plain text'
                          : m === 'quotes'
                            ? 'Quote headers'
                            : `Raw HTML (${post.contentHtmlLength})`}
                      </button>
                    ))}
                  </div>
                  {content === 'quotes' ? (
                    <>
                      <h4>Direct quotes</h4>
                      <div class="field-text">{post.quoteHeaders.direct || 'None'}</div>
                      <h4>All quotes</h4>
                      <div class="field-text">{post.quoteHeaders.all || 'None'}</div>
                    </>
                  ) : content === 'raw' ? (
                    <pre class="json">{post.rawHtmlPreview}</pre>
                  ) : (
                    <article class="field-text post-body">
                      {post.postContentText || 'Empty post'}
                    </article>
                  )}
                </div>
              )}
              {active === 'Notifications' && (
                <PostNotifiedUsersCard
                  postId={id}
                  notifiedUsers={detail.notifiedUsers}
                  onToast={onToast}
                />
              )}
              {active === 'Merits' &&
                (detail.merits.length ? (
                  <PostMeritsCard postId={id} merits={detail.merits} />
                ) : (
                  <div class="empty">No recorded merits.</div>
                ))}
              {active === 'Jobs' &&
                (counts.Jobs ? (
                  <PostDeliveryJobsCard
                    outbox={detail.outbox}
                    bullmqJobs={detail.bullmqJobs}
                    onToast={onToast}
                  />
                ) : (
                  <div class="empty">No matching outbox or queue jobs found.</div>
                ))}
              {active === 'Logs' && <PostLogs id={id} refreshKey={refreshKey} onToast={onToast} />}
              {active === 'Simulation' && (
                <>
                  {simError && <div class="error-box">{simError}</div>}
                  {simLoading ? (
                    <div class="empty">Checking current rules…</div>
                  ) : simResult?.postId === id ? (
                    <SimulationCard simResult={simResult} />
                  ) : (
                    <div class="card">
                      Run a dry run above to compare current rules with recorded receipts. No
                      messages will be sent.
                    </div>
                  )}
                </>
              )}
            </>
          )}
        </div>
      </div>
    </>
  );
}
