import { Fragment } from 'preact';
import { useState } from 'preact/hooks';

import {
  type AdminCacheStatus,
  apiFetch,
  type ApiError,
  confirmFlushCache,
  type ConfirmModalState,
  errorMessage,
  fmtAge,
  type AdminOverview,
  currentPage,
  routeParams,
  routeWith,
  updateFilters,
  fmtTime,
  navigateHash,
  type OutboxRow,
  postJson,
  QUEUE_STATES,
  type QueueJobsSnapshot,
  type QueueKey,
  type QueueState,
  type SerializedQueueJob,
  type ToastFn,
  verdictTone,
} from '../api';
import { CopyButton, PostChip, TimeBadge, UserChip } from './Shared';

import { Fields, Pager, RawData, useResource } from './Controls';

function jobProgressText({ progress, failedReason }: SerializedQueueJob) {
  if (failedReason) return failedReason;
  if (!progress || typeof progress !== 'object') return String(progress ?? '—');
  if (
    'state' in progress &&
    progress.state === 'skipped' &&
    'reason' in progress &&
    progress.reason === 'user_blocked'
  ) {
    return 'Skipped · Recipient blocked';
  }
  return 'View progress';
}

function JobDetails({ job, onToast }: { job: SerializedQueueJob; onToast: ToastFn }) {
  return (
    <div class="detail-panel">
      <div class="card-title">
        Job {job.id} <CopyButton value={job.id} onToast={onToast} />{' '}
        <span class={`badge ${verdictTone(job.state)}`}>{job.state}</span>
        <a href={routeWith('#logs', { query: job.id })}>View logs</a>
      </div>
      {job.isSending && (
        <div class="verdict-banner warn">
          Sending progress recorded. Verify delivery before retrying.
        </div>
      )}
      {job.failedReason && <div class="error-box">{job.failedReason}</div>}
      <dl class="kv">
        <dt>Recipe</dt>
        <dd>{job.name}</dd>
        <dt>Attempts</dt>
        <dd>
          {job.attemptsMade} / {job.maxAttempts}
        </dd>
        <dt>Created</dt>
        <dd>{fmtTime(job.timestamp)}</dd>
        <dt>Started</dt>
        <dd>{fmtTime(job.processedOn)}</dd>
        <dt>Finished</dt>
        <dd>{fmtTime(job.finishedOn)}</dd>
        <dt>Progress</dt>
        <dd>
          <Fields value={job.progress} />
        </dd>
      </dl>
      {job.stacktrace.length > 0 && (
        <details>
          <summary>Stack trace</summary>
          <pre class="json">{job.stacktrace.join('\n')}</pre>
        </details>
      )}
      <details>
        <summary>Job data</summary>
        <Fields value={job.data} />
      </details>
      <RawData value={job} />
    </div>
  );
}

function CacheStatusCard({
  cacheStatus,
  onConfirm,
  onToast,
  onFlushed,
}: {
  cacheStatus: AdminCacheStatus;
  onConfirm: (modal: ConfirmModalState) => void;
  onToast: ToastFn;
  onFlushed: () => void;
}) {
  return (
    <div class="card section-gap">
      <div class="card-title">
        <span>Redis Cache &amp; System</span>
        <div class="flex gap-sm">
          {cacheStatus.redis.usedMemoryHuman && (
            <span class="badge">mem {cacheStatus.redis.usedMemoryHuman}</span>
          )}
          {cacheStatus.redis.connectedClients !== null && (
            <span class="badge">clients {cacheStatus.redis.connectedClients}</span>
          )}
        </div>
      </div>
      <div class="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Redis Key</th>
              <th>State</th>
              <th>TTL</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {cacheStatus.entries.map((entry) => (
              <tr key={entry.key}>
                <td class="mono xs">{entry.redisKey}</td>
                <td>
                  <span class={`badge ${entry.exists ? 'ok' : ''}`}>
                    {entry.exists ? 'cached' : 'empty'}
                  </span>
                </td>
                <td class="mono xs">
                  {entry.ttlSeconds === null
                    ? '—'
                    : entry.ttlSeconds === -1
                      ? 'no expiry'
                      : `${entry.ttlSeconds}s`}
                </td>
                <td>
                  <button
                    type="button"
                    class="btn sm warn"
                    onClick={() =>
                      confirmFlushCache({
                        key: entry.key,
                        onConfirm,
                        onToast,
                        onFlushed,
                      })
                    }
                  >
                    Flush
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function OutboxCard({
  outbox,
  onToast,
  total,
}: {
  total: number;
  outbox: OutboxRow[];
  onToast: ToastFn;
}) {
  return (
    <div class="card section-gap">
      <div class="card-title">
        <span>Telegram Outbox ({total} pending)</span>
      </div>
      <div class="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Job ID</th>
              <th>Recipe</th>
              <th>Age</th>
              <th>Created</th>
            </tr>
          </thead>
          <tbody>
            {outbox.length === 0 ? (
              <tr>
                <td colSpan={4} class="empty">
                  No pending jobs on this page.
                </td>
              </tr>
            ) : (
              outbox.map((row) => (
                <tr key={row.job_id}>
                  <td class="mono xs">
                    {row.job_id} <CopyButton value={row.job_id} onToast={onToast} />
                  </td>
                  <td class="mono xs">{row.recipe}</td>
                  <td>
                    <span class={`badge ${row.ageMs > 30000 ? 'warn' : ''}`}>
                      {fmtAge(row.ageMs)}
                    </span>
                  </td>
                  <td>{fmtTime(row.created_at)}</td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}

export function QueuesTab({
  overview,
  queue,
  jobState,
  refreshKey,
  onToast,
  onConfirm,
}: {
  overview: AdminOverview | null;
  queue: QueueKey;
  jobState: QueueState;
  refreshKey: number;
  onToast: ToastFn;
  onConfirm: (modal: ConfirmModalState) => void;
}) {
  const params = routeParams();
  const selectedView = params.get('view');
  const view = selectedView === 'cache' || selectedView === 'outbox' ? selectedView : queue;
  const search = params.get('search') || '';
  const jobId = params.get('job') || '';
  const page = currentPage(params);
  const scan = Math.max(0, Number.parseInt(params.get('scan') || '0', 10) || 0);
  const [expandedJobId, setExpandedJobId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState('');
  const [localRefresh, setLocalRefresh] = useState(0);
  const version = `${refreshKey}.${localRefresh}`;
  const start = (page - 1) * 50;
  const path = `#queues/${queue}/${jobState}`;
  const {
    data: snapshot,
    loading,
    error,
  } = useResource<QueueJobsSnapshot>(
    view === queue
      ? routeWith(`/api/queues/${queue}/jobs`, { start, limit: 50, search, scan, state: jobState })
      : null,
    version,
  );
  const lookup = useResource<SerializedQueueJob>(
    jobId && view === queue ? `/api/queues/${queue}/jobs/${encodeURIComponent(jobId)}` : null,
    version,
  );
  const outbox = useResource<{ total: number; items: OutboxRow[] }>(
    view === 'outbox' ? `/api/queues/outbox?limit=50&offset=${start}` : null,
    version,
  );
  const cache = useResource<AdminCacheStatus>(
    view === 'cache' ? '/api/system/cache' : null,
    version,
  );
  const failures = new Map<string, number>();
  for (const job of snapshot?.jobs ?? [])
    if (job.failedReason) failures.set(job.failedReason, (failures.get(job.failedReason) || 0) + 1);
  const repeated = [...failures].filter(([, count]) => count > 1).toSorted((a, b) => b[1] - a[1]);
  const reload = () => setLocalRefresh((n) => n + 1);

  const runAction = async <T,>(
    action: () => Promise<T>,
    onSuccess: (result: T) => { message: string; tone?: 'ok' | 'warn' },
    failLabel: string,
  ) => {
    try {
      setBusy(true);
      const response = await action();
      const toast = onSuccess(response);
      setResult(`${queue} · ${toast.message}`);
      onToast(toast.message, toast.tone ?? 'ok');
      reload();
    } catch (err) {
      onToast(`${failLabel}: ${errorMessage(err)}`, 'bad');
    } finally {
      setBusy(false);
    }
  };

  const handleRetry = async (retryId: string) => {
    setBusy(true);
    try {
      await postJson(`/api/queues/${queue}/jobs/${encodeURIComponent(retryId)}/retry`);
      onToast(`Retried job ${retryId}`, 'ok');
      reload();
    } catch (err) {
      const apiErr = err as ApiError;
      if (apiErr.payload?.requiresForce) {
        onConfirm({
          title: 'Unconfirmed Delivery Warning',
          message: `${apiErr.message} Force reset progress and retry anyway?`,
          confirmLabel: 'Force Retry',
          danger: true,
          onConfirm: () =>
            runAction(
              () =>
                postJson(`/api/queues/${queue}/jobs/${encodeURIComponent(retryId)}/retry`, {
                  forceResetSending: true,
                }),
              () => ({ message: `Force-retried job ${retryId}`, tone: 'warn' }),
              'Force retry failed',
            ),
        });
      } else {
        onToast(`Retry failed: ${apiErr.message}`, 'bad');
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <div class="subtabs">
        {(['telegram', 'scraper', 'outbox', 'cache'] as const).map((name, index) => (
          <button
            key={name}
            class={`btn ${view === name ? 'active' : ''}`}
            onClick={() =>
              navigateHash(index < 2 ? `#queues/${name}/${jobState}` : `#queues?view=${name}`)
            }
          >
            {['Telegram queue', 'Scraper queue', 'Outbox', 'Redis & cache'][index]}
          </button>
        ))}
      </div>
      {result && (
        <div role="status" class="toolbar">
          <span>{result}</span>
          <button class="btn sm" onClick={() => setResult('')}>
            Dismiss
          </button>
        </div>
      )}
      <fieldset class="queue-controls" disabled={busy}>
        {view === 'cache' ? (
          cache.data ? (
            <CacheStatusCard
              cacheStatus={cache.data}
              onToast={onToast}
              onConfirm={(modal) =>
                onConfirm({
                  ...modal,
                  onConfirm: async () => {
                    setBusy(true);
                    try {
                      await modal.onConfirm();
                    } finally {
                      setBusy(false);
                    }
                  },
                })
              }
              onFlushed={reload}
            />
          ) : (
            <div class="empty">{cache.error || 'Loading cache…'}</div>
          )
        ) : view === 'outbox' ? (
          outbox.data ? (
            <>
              <OutboxCard total={outbox.data.total} outbox={outbox.data.items} onToast={onToast} />
              <Pager
                page={page}
                count={outbox.data.items.length}
                more={start + 50 < outbox.data.total}
              />
            </>
          ) : (
            <div class="empty">{outbox.error || 'Loading outbox…'}</div>
          )
        ) : (
          <>
            <div class="toolbar">
              <span class={`badge ${snapshot?.isPaused ? 'warn' : snapshot ? 'ok' : ''}`}>
                {snapshot ? (snapshot.isPaused ? 'Paused' : 'Running') : 'Checking'}
              </span>
              <span>{overview?.workers[`${queue}Workers`] ?? '?'} workers</span>
              <form
                class="flex gap-sm"
                key={jobId}
                onSubmit={(e) => {
                  e.preventDefault();
                  updateFilters({ job: String(new FormData(e.currentTarget).get('job')).trim() });
                  reload();
                }}
              >
                <input
                  class="input-md"
                  name="job"
                  defaultValue={jobId}
                  placeholder="Exact job ID"
                />
                <button class="btn sm">Lookup</button>
              </form>
              <form
                class="flex gap-sm"
                key={search + '-filter'}
                onSubmit={(e) => {
                  e.preventDefault();
                  updateFilters({
                    search: String(new FormData(e.currentTarget).get('search')).trim(),
                    scan: null,
                  });
                }}
              >
                <input
                  class="input-lg"
                  name="search"
                  defaultValue={search}
                  placeholder="Filter job, post, user or error"
                />
                <button class="btn sm">Filter</button>
              </form>
              {(search || jobId) && <a href={path}>Clear</a>}
              {snapshot && (
                <details class="picker ml-auto">
                  <summary>Queue actions</summary>
                  <div class="picker-list">
                    {snapshot && (
                      <button
                        type="button"
                        class={`btn sm ${snapshot.isPaused ? 'primary' : 'warn'}`}
                        onClick={() =>
                          void runAction(
                            () =>
                              postJson<{ isPaused: boolean }>(
                                `/api/queues/${queue}/${snapshot.isPaused ? 'resume' : 'pause'}`,
                              ),
                            (res) => ({
                              message: `${queue} queue ${res.isPaused ? 'paused' : 'resumed'}`,
                            }),
                            'Action failed',
                          )
                        }
                      >
                        {snapshot.isPaused ? 'Resume Queue' : 'Pause Queue'}
                      </button>
                    )}
                    {jobState === 'failed' && snapshot && snapshot.counts.failed > 0 && (
                      <button
                        type="button"
                        class="btn danger sm"
                        onClick={() =>
                          onConfirm({
                            title: 'Retry Failed Jobs',
                            message: `Filters do not limit this action. Retry up to 100 failed jobs in ${queue} queue (automatically skipping unconfirmed "sending" jobs)?`,
                            confirmLabel: 'Retry up to 100 failed',
                            danger: true,
                            onConfirm: () =>
                              runAction(
                                () =>
                                  postJson<{
                                    retried: number;
                                    skippedSending: number;
                                    errors: unknown[];
                                  }>(`/api/queues/${queue}/retry-failed`),
                                (res) => ({
                                  message: `Retried ${res.retried}, skipped(sending) ${res.skippedSending}, errors ${res.errors.length}`,
                                }),
                                'Batch retry failed',
                              ),
                          })
                        }
                      >
                        Retry up to 100 failed
                      </button>
                    )}
                    {(jobState === 'completed' || jobState === 'failed') && (
                      <button
                        type="button"
                        class="btn warn sm"
                        onClick={() =>
                          onConfirm({
                            title: 'Clean Old Jobs',
                            message: `Filters do not limit this action. Remove up to 1000 "${jobState}" jobs older than 1 hour from ${queue} queue?`,
                            confirmLabel: 'Clean Jobs',
                            danger: true,
                            onConfirm: () =>
                              runAction(
                                () =>
                                  postJson<{ removedCount: number }>(`/api/queues/${queue}/clean`, {
                                    status: jobState,
                                    graceMs: 3600000,
                                    limit: 1000,
                                  }),
                                (res) => ({ message: `Removed ${res.removedCount} job(s)` }),
                                'Clean failed',
                              ),
                          })
                        }
                      >
                        Clean &gt;1h
                      </button>
                    )}
                  </div>
                </details>
              )}
            </div>
            {error && <div class="error-box">{error}</div>}
            {lookup.error && <div class="error-box">{lookup.error}</div>}
            {lookup.data && <JobDetails job={lookup.data} onToast={onToast} />}
            {lookup.loading && !lookup.data && <div class="empty">Looking up job…</div>}
            <div class="queue-states">
              {QUEUE_STATES.map((s) => (
                <button
                  key={s}
                  type="button"
                  class={`btn ${jobState === s ? 'active' : ''}`}
                  aria-pressed={jobState === s}
                  onClick={() => navigateHash(routeWith(`#queues/${queue}/${s}`, { search }))}
                >
                  {s}{' '}
                  <span
                    class={`badge ${s === 'failed' && snapshot?.counts.failed ? 'bad' : s === 'active' ? 'accent' : s === 'delayed' ? 'warn' : ''}`}
                  >
                    {snapshot?.counts[s] ?? '…'}
                  </span>
                </button>
              ))}
            </div>

            {search && snapshot && (
              <div class="toolbar small">
                Searched jobs {Math.min(scan + 1, snapshot.counts[jobState])}–
                {Math.min(scan + 500, snapshot.counts[jobState])} of {snapshot.counts[jobState]} ·{' '}
                {snapshot.matchedCount} matches
                <button
                  class="btn sm"
                  disabled={!scan}
                  onClick={() => updateFilters({ scan: Math.max(0, scan - 500) })}
                >
                  Previous batch
                </button>
                <button
                  class="btn sm"
                  disabled={!snapshot.searchLimited}
                  onClick={() => updateFilters({ scan: scan + 500 })}
                >
                  Search next 500
                </button>
              </div>
            )}
            {repeated.length > 0 && (
              <details class="card mb-md">
                <summary>Repeated failures on this page · {repeated.length} groups</summary>
                {repeated.map(([reason, count]) => (
                  <div class="queue-summary" key={reason}>
                    <button
                      class="btn sm"
                      onClick={() => updateFilters({ search: reason, scan: null })}
                    >
                      {count} jobs
                    </button>{' '}
                    {reason}
                  </div>
                ))}
              </details>
            )}
            <div class="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Job ID</th>
                    <th>Name</th>
                    <th>Tries</th>
                    <th>Target</th>
                    <th>Progress / Error</th>
                    <th>Time</th>
                    <th>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {!snapshot || snapshot.jobs.length === 0 ? (
                    <tr>
                      <td colSpan={7} class="empty">
                        {loading ? 'Loading jobs...' : 'No jobs in this state.'}
                      </td>
                    </tr>
                  ) : (
                    snapshot.jobs.map((job) => {
                      const expanded = expandedJobId === job.id;
                      return (
                        <Fragment key={job.id}>
                          <tr
                            class="clickable"
                            onClick={() => setExpandedJobId(expanded ? null : job.id)}
                          >
                            <td class="mono xs">
                              <button
                                class="line-text job-ref"
                                title={job.id}
                                aria-expanded={expanded}
                              >
                                {job.id}
                              </button>{' '}
                              <CopyButton value={job.id} onToast={onToast} />
                            </td>
                            <td class="mono xs">{job.name}</td>
                            <td class="mono xs">
                              {job.attemptsMade}/{job.maxAttempts}
                            </td>
                            <td>
                              {job.dataSummary.post_id !== null && (
                                <>
                                  <PostChip postId={job.dataSummary.post_id} stopPropagation />{' '}
                                </>
                              )}
                              {job.dataSummary.telegram_id && (
                                <UserChip
                                  telegramId={job.dataSummary.telegram_id}
                                  label={job.dataSummary.username}
                                  stopPropagation
                                />
                              )}
                            </td>
                            <td class="mono xs">
                              {job.isSending && (
                                <>
                                  <span class="badge bad">sending!</span>{' '}
                                </>
                              )}
                              <span class="truncate progress-text" title={job.failedReason ?? ''}>
                                {jobProgressText(job)}
                              </span>
                            </td>
                            <td>
                              <TimeBadge
                                value={job.finishedOn ?? job.processedOn ?? job.timestamp}
                              />
                            </td>
                            <td>
                              {jobState === 'failed' && (
                                <>
                                  <button
                                    type="button"
                                    class="btn sm primary"
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      void handleRetry(job.id);
                                    }}
                                  >
                                    Retry
                                  </button>{' '}
                                </>
                              )}
                              {jobState !== 'active' && (
                                <button
                                  type="button"
                                  class="btn sm danger"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    onConfirm({
                                      title: 'Remove Job',
                                      message: `Remove job "${job.id}" from ${queue} queue?`,
                                      confirmLabel: 'Remove',
                                      danger: true,
                                      onConfirm: () =>
                                        runAction(
                                          () =>
                                            apiFetch(
                                              `/api/queues/${queue}/jobs/${encodeURIComponent(job.id)}`,
                                              { method: 'DELETE' },
                                            ),
                                          () => ({ message: `Removed job ${job.id}` }),
                                          'Remove failed',
                                        ),
                                    });
                                  }}
                                >
                                  Remove
                                </button>
                              )}
                            </td>
                          </tr>
                          {expanded && (
                            <tr>
                              <td colSpan={7}>
                                <JobDetails job={job} onToast={onToast} />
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

            {snapshot && (
              <Pager
                page={page}
                count={snapshot.jobs.length}
                more={start + 50 < snapshot.matchedCount}
              />
            )}
          </>
        )}
      </fieldset>
    </>
  );
}
