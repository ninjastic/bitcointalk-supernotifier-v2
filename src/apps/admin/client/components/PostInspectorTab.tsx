import { useEffect, useState } from 'preact/hooks';

import {
  apiFetch,
  errorMessage,
  fmtAge,
  fmtSince,
  fmtTime,
  isIgnoredFetchError,
  isUnauthorizedError,
  navigateHash,
  type PostInspectionData,
  type PostSimulationResult,
  type RecentPostItem,
  type ToastFn,
} from '../api';
import {
  PostDeliveryJobsCard,
  PostMeritsCard,
  PostNotifiedUsersCard,
  SimulationCard,
} from './PostInspectorCards';
import { CopyButton } from './Shared';

export function PostInspectorTab({
  postIdParam,
  refreshKey,
  onToast,
}: {
  postIdParam?: string;
  refreshKey: number;
  onToast: ToastFn;
}) {
  const [lookupInput, setLookupInput] = useState(postIdParam ?? '');
  const [recentQuery, setRecentQuery] = useState('');
  const [recent, setRecent] = useState<RecentPostItem[]>([]);
  const [detail, setDetail] = useState<PostInspectionData | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [contentMode, setContentMode] = useState<'plain' | 'quotes' | 'raw'>('plain');
  const [simResult, setSimResult] = useState<PostSimulationResult | null>(null);
  const [simLoading, setSimLoading] = useState(false);
  const [simError, setSimError] = useState<string | null>(null);

  useEffect(() => {
    setLookupInput(postIdParam ?? '');
    setSimResult(null);
    setSimError(null);
  }, [postIdParam]);

  useEffect(() => {
    const controller = new AbortController();
    const params = new URLSearchParams({ limit: '30' });
    if (recentQuery) params.set('query', recentQuery);
    void apiFetch<{ items: RecentPostItem[] }>(`/api/posts/recent?${params.toString()}`, {
      signal: controller.signal,
    })
      .then((data) => setRecent(data.items))
      .catch((err) => {
        if (!isIgnoredFetchError(err)) {
          onToast(`Failed to load recent posts: ${errorMessage(err)}`, 'bad');
        }
      });
    return () => controller.abort();
  }, [recentQuery, refreshKey, onToast]);

  useEffect(() => {
    if (!postIdParam) {
      setDetail(null);
      setError(null);
      return;
    }
    const controller = new AbortController();
    setLoading(true);
    setError(null);
    void apiFetch<PostInspectionData>(`/api/posts/${encodeURIComponent(postIdParam)}`, {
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
  }, [postIdParam, refreshKey]);

  const runSimulation = async (postId: number) => {
    setSimLoading(true);
    setSimError(null);
    setSimResult(null);
    try {
      const result = await apiFetch<PostSimulationResult>(`/api/posts/${postId}/simulate`);
      setSimResult(result);
      onToast(`Simulation completed in ${result.durationMs}ms`, 'ok');
    } catch (err) {
      if (!isUnauthorizedError(err)) {
        const msg = errorMessage(err);
        setSimError(msg);
        onToast(`Simulation failed: ${msg}`, 'bad');
      }
    } finally {
      setSimLoading(false);
    }
  };

  const post = detail?.post ?? null;
  const contentDisplay = post
    ? contentMode === 'quotes'
      ? `=== ALL QUOTE HEADERS ===\n${post.quoteHeaders.all || '[none]'}\n\n=== DIRECT QUOTE HEADERS ===\n${post.quoteHeaders.direct || '[none]'}`
      : contentMode === 'raw'
        ? post.rawHtmlPreview || '[empty]'
        : post.postContentText || '[empty content]'
    : '';

  return (
    <>
      <form
        class="toolbar"
        onSubmit={(e) => {
          e.preventDefault();
          const trimmed = lookupInput.trim();
          if (trimmed) navigateHash(`#post/${encodeURIComponent(trimmed)}`);
        }}
      >
        <input
          placeholder="Post ID"
          value={lookupInput}
          onInput={(e) => setLookupInput(e.currentTarget.value)}
          class="input-sm"
        />
        <button class="btn primary" type="submit">
          Inspect Post
        </button>
      </form>

      <div class="split">
        <div class="card">
          <div class="card-title">
            <span>Recent Posts</span>
          </div>
          <form
            class="toolbar"
            onSubmit={(e) => {
              e.preventDefault();
              setRecentQuery(String(new FormData(e.currentTarget).get('recentQuery') ?? '').trim());
            }}
          >
            <input name="recentQuery" placeholder="Filter ID, author, title" class="flex-1" />
            <button class="btn sm" type="submit">
              Go
            </button>
          </form>
          <div class="feed list-scroll">
            {recent.length === 0 ? (
              <div class="empty">No posts found</div>
            ) : (
              recent.map((row) => (
                <div
                  key={row.post_id}
                  class="feed-item clickable"
                  onClick={() => navigateHash(`#post/${row.post_id}`)}
                >
                  <div class="flex-1">
                    <div>
                      <span class="mono">#{row.post_id}</span>{' '}
                      <span class={`badge ${row.notificationsCount > 0 ? 'ok' : ''}`}>
                        {row.notificationsCount} notif
                      </span>{' '}
                      {!row.checked && <span class="badge warn">unchecked</span>}
                    </div>
                    <div class="small truncate">{row.title}</div>
                    <div class="muted xs">
                      {row.author} · {fmtSince(row.created_at)}
                    </div>
                  </div>
                </div>
              ))
            )}
          </div>
        </div>

        <div>
          {loading ? (
            <div class="card empty">Inspecting post...</div>
          ) : error ? (
            <div class="error-box">{error}</div>
          ) : !detail ? (
            <div class="card empty">Select a recent post or enter a Post ID above.</div>
          ) : !post ? (
            <div class="verdict-banner bad">
              <strong>Post not found in PostgreSQL.</strong> Checked outbox ({detail.outbox.length})
              and BullMQ jobs ({detail.bullmqJobs.length}).
            </div>
          ) : (
            <>
              <div class="card">
                <div class="card-title">
                  <span>
                    Post #{post.post_id} <CopyButton value={post.post_id} onToast={onToast} />
                  </span>
                  <div class="flex gap-sm items-center">
                    <button
                      type="button"
                      class="btn sm primary"
                      onClick={() => void runSimulation(post.post_id)}
                    >
                      Simulate All Matchers (Dry-Run)
                    </button>
                    <a
                      href={`https://bitcointalk.org/index.php?topic=${post.topic_id}.msg${post.post_id}#msg${post.post_id}`}
                      target="_blank"
                      rel="noopener noreferrer"
                    >
                      BitcoinTalk ↗
                    </a>
                  </div>
                </div>
                <h3 class="post-heading">{post.title}</h3>
                <dl class="kv">
                  <dt>Author</dt>
                  <dd>
                    {post.author} (uid {post.author_uid})
                  </dd>
                  <dt>Topic / Board</dt>
                  <dd>
                    topic #{post.topic_id}
                    {post.isTopicOp && (
                      <>
                        {' '}
                        <span class="badge accent">OP</span>
                      </>
                    )}{' '}
                    · board #{post.board_id ?? 'null'}
                    {post.board_name ? ` (${post.board_name})` : ''}
                  </dd>
                  <dt>Posted / Scraped</dt>
                  <dd>
                    {fmtTime(post.date)} → {fmtTime(post.created_at)} (lag{' '}
                    {fmtAge(post.scrapeLagMs)})
                  </dd>
                  <dt>Flags</dt>
                  <dd>
                    <span class={`badge ${post.checked ? 'ok' : 'warn'}`}>
                      checked={String(post.checked)}
                    </span>{' '}
                    <span class={`badge ${post.archive ? 'bad' : 'ok'}`}>
                      archive={String(post.archive)}
                    </span>{' '}
                    <span class="badge">versions={post.versionsCount}</span>
                  </dd>
                </dl>
                <div class="subtabs mt-sm mb-sm">
                  {(['plain', 'quotes', 'raw'] as const).map((mode) => (
                    <button
                      key={mode}
                      type="button"
                      class={`btn sm ${contentMode === mode ? 'active' : ''}`}
                      onClick={() => setContentMode(mode)}
                    >
                      {mode === 'plain'
                        ? 'Plain Text'
                        : mode === 'quotes'
                          ? 'Quote Headers'
                          : `Raw HTML (${post.contentHtmlLength})`}
                    </button>
                  ))}
                </div>
                <pre class="json">{contentDisplay}</pre>
              </div>

              {simLoading && (
                <div class="card section-gap empty">
                  Running dry-run simulation across all production matchers...
                </div>
              )}
              {simError && <div class="error-box section-gap">{simError}</div>}
              {simResult && <SimulationCard simResult={simResult} />}

              <div class="card section-gap">
                <div class="card-title">
                  <span>Why didn&apos;t a user get notified?</span>
                </div>
                <form
                  class="toolbar m-0"
                  onSubmit={(e) => {
                    e.preventDefault();
                    const trimmed = String(new FormData(e.currentTarget).get('user') ?? '').trim();
                    if (trimmed) {
                      navigateHash(`#explain/${post.post_id}/${encodeURIComponent(trimmed)}`);
                    }
                  }}
                >
                  <input
                    name="user"
                    placeholder="Username, telegram_id, or uid:123"
                    class="input-lg"
                  />
                  <button class="btn primary" type="submit">
                    Explain Post
                  </button>
                </form>
              </div>

              {detail.merits.length > 0 && (
                <PostMeritsCard postId={post.post_id} merits={detail.merits} />
              )}

              <PostNotifiedUsersCard
                postId={post.post_id}
                notifiedUsers={detail.notifiedUsers}
                onToast={onToast}
              />

              {(detail.outbox.length > 0 || detail.bullmqJobs.length > 0) && (
                <PostDeliveryJobsCard
                  outbox={detail.outbox}
                  bullmqJobs={detail.bullmqJobs}
                  onToast={onToast}
                />
              )}
            </>
          )}
        </div>
      </div>
    </>
  );
}
