import { Fragment } from 'preact';
import { useEffect, useState } from 'preact/hooks';

import {
  type AdminCacheStatus,
  apiFetch,
  type ApiError,
  confirmFlushCache,
  type ConfirmModalState,
  errorMessage,
  fmtAge,
  isIgnoredFetchError,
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
          {cacheStatus.rescrapeSchedulesCount !== null && (
            <span class="badge accent">rescrapes {cacheStatus.rescrapeSchedulesCount}</span>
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
              <th>Cached / DB</th>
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
                <td class="mono xs">
                  {entry.cachedCount !== null ? `${entry.cachedCount} / ${entry.dbCount}` : '—'}{' '}
                  {entry.exists && !entry.inSync && <span class="badge bad">drift!</span>}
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

function OutboxCard({ outbox, onToast }: { outbox: OutboxRow[]; onToast: ToastFn }) {
  return (
    <div class="card section-gap">
      <div class="card-title">
        <span>Telegram Outbox ({outbox.length} pending)</span>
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
                  telegram_outbox is empty.
                </td>
              </tr>
            ) : (
              outbox.map((row) => (
                <tr key={row.job_id}>
                  <td class="mono xs">
                    {row.job_id} <CopyButton value={row.job_id} onToast={onToast} />
                  </td>
                  <td class="mono xs">{row.recipe}</td>
                  <td class="mono xs">{fmtAge(row.ageMs)}</td>
                  <td>
                    <TimeBadge value={row.created_at} />
                  </td>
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
  queue,
  jobState,
  refreshKey,
  onToast,
  onConfirm,
}: {
  queue: QueueKey;
  jobState: QueueState;
  refreshKey: number;
  onToast: ToastFn;
  onConfirm: (modal: ConfirmModalState) => void;
}) {
  const [snapshot, setSnapshot] = useState<QueueJobsSnapshot | null>(null);
  const [outbox, setOutbox] = useState<OutboxRow[]>([]);
  const [cacheStatus, setCacheStatus] = useState<AdminCacheStatus | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [lookupResult, setLookupResult] = useState<SerializedQueueJob | null>(null);
  const [expandedJobId, setExpandedJobId] = useState<string | null>(null);
  const [localRefresh, setLocalRefresh] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setError(null);
    const params = new URLSearchParams({ state: jobState, limit: '50' });
    if (search) params.set('search', search);
    void Promise.all([
      apiFetch<QueueJobsSnapshot>(`/api/queues/${queue}/jobs?${params.toString()}`, {
        signal: controller.signal,
      }),
      apiFetch<{ items: OutboxRow[] }>('/api/queues/outbox?limit=100', {
        signal: controller.signal,
      }),
      apiFetch<AdminCacheStatus>('/api/system/cache', { signal: controller.signal }).catch(
        () => null,
      ),
    ])
      .then(([snap, ob, cs]) => {
        setSnapshot(snap);
        setOutbox(ob.items);
        setCacheStatus(cs);
      })
      .catch((err) => {
        if (!isIgnoredFetchError(err)) {
          setError(errorMessage(err));
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [queue, jobState, search, refreshKey, localRefresh]);

  const reload = () => setLocalRefresh((n) => n + 1);

  const runAction = async <T,>(
    action: () => Promise<T>,
    onSuccess: (result: T) => { message: string; tone?: 'ok' | 'warn' },
    failLabel: string,
  ) => {
    try {
      const result = await action();
      const toast = onSuccess(result);
      onToast(toast.message, toast.tone ?? 'ok');
      reload();
    } catch (err) {
      onToast(`${failLabel}: ${errorMessage(err)}`, 'bad');
    }
  };

  const handleRetry = async (jobId: string) => {
    try {
      await postJson(`/api/queues/${queue}/jobs/${encodeURIComponent(jobId)}/retry`);
      onToast(`Retried job ${jobId}`, 'ok');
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
                postJson(`/api/queues/${queue}/jobs/${encodeURIComponent(jobId)}/retry`, {
                  forceResetSending: true,
                }),
              () => ({ message: `Force-retried job ${jobId}`, tone: 'warn' }),
              'Force retry failed',
            ),
        });
      } else {
        onToast(`Retry failed: ${apiErr.message}`, 'bad');
      }
    }
  };

  return (
    <>
      <div class="toolbar">
        <button
          type="button"
          class={`btn ${queue === 'telegram' ? 'active' : ''}`}
          onClick={() => navigateHash(`#queues/telegram/${jobState}`)}
        >
          TelegramQueue
        </button>
        <button
          type="button"
          class={`btn ${queue === 'scraper' ? 'active' : ''}`}
          onClick={() => navigateHash(`#queues/scraper/${jobState}`)}
        >
          ForumScraperQueue
        </button>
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
                (res) => ({ message: `${queue} queue ${res.isPaused ? 'paused' : 'resumed'}` }),
                'Action failed',
              )
            }
          >
            {snapshot.isPaused ? 'Resume Queue' : 'Pause Queue'}
          </button>
        )}
        <form
          class="flex gap-sm"
          onSubmit={async (e) => {
            e.preventDefault();
            const id = String(new FormData(e.currentTarget).get('jobId') ?? '').trim();
            if (!id) {
              setLookupResult(null);
              return;
            }
            try {
              const job = await apiFetch<SerializedQueueJob>(
                `/api/queues/${queue}/jobs/${encodeURIComponent(id)}`,
              );
              setLookupResult(job);
            } catch (err) {
              setLookupResult(null);
              onToast(`Lookup failed: ${errorMessage(err)}`, 'warn');
            }
          }}
        >
          <input name="jobId" placeholder="Exact job ID" class="input-md" />
          <button class="btn sm" type="submit">
            Lookup
          </button>
        </form>
        <form
          class="flex gap-sm ml-auto"
          onSubmit={(e) => {
            e.preventDefault();
            setSearch(String(new FormData(e.currentTarget).get('search') ?? '').trim());
          }}
        >
          <input name="search" placeholder="Filter job ID, post, user, error" class="input-lg" />
          <button class="btn sm" type="submit">
            Filter
          </button>
        </form>
        {jobState === 'failed' && snapshot && snapshot.counts.failed > 0 && (
          <button
            type="button"
            class="btn danger sm"
            onClick={() =>
              onConfirm({
                title: 'Retry Failed Jobs',
                message: `Retry up to 100 failed jobs in ${queue} queue (automatically skipping unconfirmed "sending" jobs)?`,
                confirmLabel: 'Retry All Failed',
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
            Retry All Failed
          </button>
        )}
        {(jobState === 'completed' || jobState === 'failed') && (
          <button
            type="button"
            class="btn warn sm"
            onClick={() =>
              onConfirm({
                title: 'Clean Old Jobs',
                message: `Remove up to 1000 "${jobState}" jobs older than 1 hour from ${queue} queue?`,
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

      {error && <div class="error-box">{error}</div>}

      {lookupResult && (
        <div class="card mb-md">
          <div class="card-title">
            <span>Job Lookup: {lookupResult.id}</span>
            <span class={`badge ${verdictTone(lookupResult.state)}`}>{lookupResult.state}</span>
          </div>
          <pre class="json">{JSON.stringify(lookupResult, null, 2)}</pre>
        </div>
      )}

      <div class="subtabs">
        {QUEUE_STATES.map((s) => (
          <button
            key={s}
            type="button"
            class={`btn sm ${jobState === s ? 'active' : ''}`}
            onClick={() => navigateHash(`#queues/${queue}/${s}`)}
          >
            {s} ({snapshot?.counts[s] ?? 0})
          </button>
        ))}
      </div>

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
                        {job.id} <CopyButton value={job.id} onToast={onToast} />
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
                        {job.failedReason ?? JSON.stringify(job.progress)}
                      </td>
                      <td>
                        <TimeBadge value={job.finishedOn ?? job.processedOn ?? job.timestamp} />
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
                          <pre class="json">{JSON.stringify(job, null, 2)}</pre>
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

      {cacheStatus && (
        <CacheStatusCard
          cacheStatus={cacheStatus}
          onConfirm={onConfirm}
          onToast={onToast}
          onFlushed={reload}
        />
      )}

      <OutboxCard outbox={outbox} onToast={onToast} />
    </>
  );
}
