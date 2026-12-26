import {
  type AdminOverview,
  type FeedItem,
  fmtAge,
  fmtTime,
  fmtSince,
  jobLink,
  notificationTone,
  routeParams,
  updateFilters,
  type AdminCacheStatus,
} from '../api';
import { useResource } from './Controls';
import { PostChip, TimeBadge, UserChip } from './Shared';

function HourlyChart({ series }: { series: AdminOverview['hourlySeries'] }) {
  if (!series.length) return <div class="empty">No hourly data</div>;
  const maxVal = Math.max(1, ...series.map((b) => b.total));
  const width = 680;
  const height = 140;
  const padBottom = 22;
  const padTop = 18;
  const usableH = height - padBottom - padTop;
  const slotW = width / series.length;
  const barW = Math.max(8, slotW - 5);

  return (
    <div class="chart-wrap">
      <svg class="chart-svg" viewBox={`0 0 ${width} ${height}`} preserveAspectRatio="none">
        <line
          class="chart-axis"
          x1="0"
          y1={height - padBottom}
          x2={width}
          y2={height - padBottom}
        />
        {series.map((b, i) => {
          const barH = b.total > 0 ? Math.max(3, Math.round((b.total / maxVal) * usableH)) : 1;
          const x = Math.round(i * slotW + (slotW - barW) / 2);
          const y = height - padBottom - barH;
          const showLabel = series.length <= 12 || i % 3 === 0 || i === series.length - 1;
          return (
            <g key={b.hour}>
              <rect class="chart-bar" x={x} y={y} width={barW} height={barH} rx="2">
                <title>{`${b.hour.slice(0, 16).replace('T', ' ')}Z: ${b.total}`}</title>
              </rect>
              {b.total > 0 && (
                <text x={x + barW / 2} y={y - 4} class="chart-label" text-anchor="middle">
                  {b.total}
                </text>
              )}
              {showLabel && (
                <text
                  class="chart-label"
                  x={Math.round(x + barW / 2)}
                  y={height - 6}
                  text-anchor="middle"
                >
                  {`${b.hour.slice(11, 13)}h`}
                </text>
              )}
            </g>
          );
        })}
      </svg>
    </div>
  );
}

function TypeBars({ byType, range }: { range: string; byType: Record<string, number> }) {
  const entries = Object.entries(byType).toSorted((a, b) => b[1] - a[1]);
  if (!entries.length) return <span class="muted small">No notifications in {range}</span>;
  const total = entries.reduce((sum, [, n]) => sum + n, 0);
  return (
    <div class="bar-list">
      {entries.map(([type, count]) => {
        const pct = Math.max(2, Math.round((count / total) * 100));
        return (
          <a class="bar-row" key={type} href={`#notifications?types=${type}&range=${range}`}>
            <span class="mono truncate" title={type}>
              {type}
            </span>
            <div class="bar-track">
              <svg width="100%" height="8" preserveAspectRatio="none" viewBox="0 0 100 8">
                <rect class="chart-bar" x="0" y="0" width={pct} height="8" rx="4" />
              </svg>
            </div>
            <span class="mono xs">
              {count} · {((count * 100) / total).toFixed(1)}%
            </span>
          </a>
        );
      })}
    </div>
  );
}

interface SubsystemPill {
  key: string;
  label: string;
  status: 'ok' | 'warn' | 'bad';
  detail: string;
  nav: string;
}

function queueDetail(queue: AdminOverview['queues']['telegram'], workers: number | null) {
  const issues = [
    queue.isPaused ? 'Paused' : '',
    queue.counts.failed ? `${queue.counts.failed} failed` : '',
    workers === 0 ? 'No workers' : '',
  ].filter(Boolean);
  return issues.join(' · ') || `${workers ?? '?'} workers`;
}

function buildSubsystemPills(overview: AdminOverview): SubsystemPill[] {
  const nowMs = Date.now();
  const latestPostAt = overview.freshness.latestPost?.created_at;
  const scraperAgeMs = latestPostAt ? Math.max(0, nowMs - new Date(latestPostAt).getTime()) : null;
  const uncheckedOldestAt = overview.unchecked.recentPosts.oldestDate;
  const uncheckedOldestMs = uncheckedOldestAt
    ? Math.max(0, nowMs - new Date(uncheckedOldestAt).getTime())
    : 0;
  const outboxAgeMs = overview.outbox.oldestAgeMs ?? 0;
  const outboxStatus: SubsystemPill['status'] =
    outboxAgeMs > 30_000 || overview.outbox.pendingCount > 50
      ? 'bad'
      : overview.outbox.pendingCount > 0
        ? 'warn'
        : 'ok';
  const tg = overview.queues.telegram;
  const sc = overview.queues.scraper;

  return [
    {
      key: 'scraper',
      label: 'Scraper',
      status:
        scraperAgeMs === null
          ? 'warn'
          : scraperAgeMs > 30 * 60_000
            ? 'bad'
            : scraperAgeMs > 10 * 60_000
              ? 'warn'
              : 'ok',
      detail:
        scraperAgeMs === null ? 'No posts ingested yet' : `Last post ${fmtSince(latestPostAt)}`,
      nav: '#post',
    },
    {
      key: 'checker',
      label: 'Checker',
      status:
        overview.unchecked.expiredUncheckedPosts24h > 0 || uncheckedOldestMs > 10 * 60_000
          ? 'bad'
          : overview.unchecked.recentPosts.count > 50 || uncheckedOldestMs > 2 * 60_000
            ? 'warn'
            : 'ok',
      detail:
        overview.unchecked.expiredUncheckedPosts24h > 0
          ? `${overview.unchecked.expiredUncheckedPosts24h} expired unchecked`
          : `${overview.unchecked.recentPosts.count} pending`,
      nav: '#logs/checker',
    },
    {
      key: 'outbox',
      label: 'Outbox',
      status: outboxStatus,
      detail:
        overview.outbox.pendingCount === 0
          ? 'Clear'
          : `${overview.outbox.pendingCount} queued (${fmtAge(outboxAgeMs)})`,
      nav: '#queues?view=outbox',
    },
    {
      key: 'telegramQueue',
      label: 'Telegram',
      status:
        tg.counts.failed >= 10
          ? 'bad'
          : tg.counts.failed > 0 || tg.isPaused || overview.workers.telegramWorkers === 0
            ? 'warn'
            : 'ok',
      detail: queueDetail(tg, overview.workers.telegramWorkers),
      nav: tg.counts.failed > 0 ? '#queues/telegram/failed' : '#queues/telegram/waiting',
    },
    {
      key: 'scraperQueue',
      label: 'Scraper queue',
      status:
        sc.counts.failed > 0 || sc.isPaused || overview.workers.scraperWorkers === 0
          ? 'warn'
          : 'ok',
      detail: queueDetail(sc, overview.workers.scraperWorkers),
      nav: sc.counts.failed > 0 ? '#queues/scraper/failed' : '#queues/scraper/waiting',
    },
  ];
}

export function OverviewTab({
  overview,
  feed,
  feedPaused,
  waiting,
  onTogglePause,
  onClearFeed,
}: {
  overview: AdminOverview | null;
  feed: FeedItem[];
  feedPaused: boolean;
  waiting: number;
  onTogglePause: () => void;
  onClearFeed: () => void;
}) {
  const cache = useResource<AdminCacheStatus>(
    '/api/system/cache',
    overview?.generatedAt.slice(0, 16) ?? '',
  );
  if (!overview) {
    return <div class="card empty">Loading pipeline overview...</div>;
  }

  const subsystems = buildSubsystemPills(overview);

  if (cache.data || cache.error)
    subsystems.push({
      key: 'redis',
      label: 'Redis',
      status: cache.data?.redis.usedMemoryHuman ? 'ok' : 'warn',
      detail: cache.data?.redis.usedMemoryHuman || 'Status unavailable',
      nav: '#queues?view=cache',
    });
  const issues = subsystems.filter((s) => s.status !== 'ok');
  const lat = overview.deliveryLatency1h;
  const params = routeParams();
  const hours = Number(params.get('hours')) === 6 ? 6 : 24;
  const range = params.get('range') === '1h' ? '1h' : '24h';
  const filter = params.get('feed') || 'all';
  const rows = feed.filter(
    (f) =>
      filter === 'all' ||
      filter === f.kind ||
      (filter === 'failures' && ['stalled', 'failed'].includes(f.queueEvent?.event ?? '')),
  );
  const activity = overview.activity;
  return (
    <>
      {issues.length > 0 && (
        <div class="verdict-banner warn">
          <div class="card-title">Needs attention</div>
          <div class="kpi-row">
            {issues.map((issue) => (
              <a key={issue.key} class={`badge ${issue.status}`} href={issue.nav}>
                {issue.label} · {issue.detail}
              </a>
            ))}
          </div>
        </div>
      )}
      <div class="health-strip">
        {subsystems.map((s) => (
          <a key={s.key} class={`health-pill ${s.status}`} href={s.nav}>
            <span class="h-dot" />
            <div class="flex-1">
              <strong class="small">{s.label}</strong>
              <div class="muted xs">{s.detail}</div>
            </div>
          </a>
        ))}
      </div>
      <div class="grid grid-4">
        <a class="card metric" href="#notifications?range=24h">
          <div class="card-title">Notifications · 24h</div>
          <div class="kpi">{activity.notificationsLast24h.total}</div>
          <div class="muted small">{activity.notificationsLast1h.total} in the last hour</div>
        </a>
        <a class="card metric" href="#notifications?range=1h">
          <div class="card-title">
            Delivery · 1h <span>{lat.sampleCount} samples</span>
          </div>
          <div class="kpi">
            {fmtAge(lat.p95EndToEndMs)} <small class="muted small">p95</small>
          </div>
          <div class="muted small">
            Median {fmtAge(lat.p50EndToEndMs)} · Process p50 / p95 {fmtAge(lat.p50ProcessingMs)} /{' '}
            {fmtAge(lat.p95ProcessingMs)}
          </div>
        </a>
        <a class="card metric" href="#queues?view=outbox">
          <div class="card-title">Pending outbox</div>
          <div class="kpi">{overview.outbox.pendingCount}</div>
          <div class="muted small">Oldest {fmtAge(overview.outbox.oldestAgeMs)}</div>
        </a>
        <a class="card metric" href="#users?blocked=false">
          <div class="card-title">
            Active accounts <span>{overview.users.groups} groups</span>
          </div>
          <div class="kpi">{overview.users.active}</div>
          <div class="muted small">
            {overview.users.blocked} blocked · {overview.users.total} total
          </div>
        </a>
      </div>
      <div class="grid grid-2 section-gap">
        <div class="card">
          <div class="card-title">
            Hourly notifications · UTC
            <select
              value={hours}
              aria-label="Chart hours"
              onChange={(e) => updateFilters({ hours: e.currentTarget.value })}
            >
              <option value="6">6h</option>
              <option value="24">24h</option>
            </select>
          </div>
          <HourlyChart series={overview.hourlySeries.slice(-hours)} />
        </div>
        <div class="card">
          <div class="card-title">
            Share by type
            <select
              aria-label="Breakdown range"
              value={range}
              onChange={(e) => updateFilters({ range: e.currentTarget.value })}
            >
              <option>1h</option>
              <option>24h</option>
            </select>
          </div>
          <TypeBars
            range={range}
            byType={
              range === '1h'
                ? activity.notificationsLast1h.byType
                : activity.notificationsLast24h.byType
            }
          />
        </div>
      </div>
      <div class="grid grid-3 section-gap">
        <div class="card">
          <div class="card-title">Queue activity</div>
          {(['telegram', 'scraper'] as const).map((key) => {
            const q = overview.queues[key];
            return (
              <div class="queue-summary" key={key}>
                <strong>{key}</strong> · {overview.workers[`${key}Workers`] ?? '?'} workers{' '}
                {q.isPaused && <span class="badge warn">Paused</span>}
                <div class="kpi-row">
                  {Object.entries(q.counts).map(([state, count]) => (
                    <a
                      key={state}
                      class={`badge ${count && state === 'failed' ? 'bad' : state === 'active' ? 'accent' : ''}`}
                      href={`#queues/${key}/${state}`}
                    >
                      {state} {count}
                    </a>
                  ))}
                </div>
              </div>
            );
          })}
        </div>
        <div class="card">
          <div class="card-title">
            <span>Unchecked Backlog</span>
            <span
              class={`badge ${overview.unchecked.expiredUncheckedPosts24h > 0 ? 'warn' : 'ok'}`}
            >
              expired 24h: {overview.unchecked.expiredUncheckedPosts24h}
            </span>
          </div>
          <dl class="kv">
            <dt>Recent Posts (3h)</dt>
            <dd>
              {overview.unchecked.recentPosts.count}
              {overview.unchecked.recentPosts.oldestDate ? (
                <>
                  {' '}
                  (oldest <TimeBadge value={overview.unchecked.recentPosts.oldestDate} />)
                </>
              ) : (
                ''
              )}
            </dd>
            <dt>Pending Topics</dt>
            <dd>{overview.unchecked.pendingTopics}</dd>
            <dt>Pending edit mentions</dt>
            <dd>{overview.unchecked.postVersions}</dd>
            <dt>Merits (24h)</dt>
            <dd>{overview.unchecked.merits}</dd>
            <dt>Remove Topic Modlogs</dt>
            <dd>{overview.unchecked.removeTopicModlogs}</dd>
          </dl>
        </div>

        <div class="card">
          <div class="card-title">
            <span>Pipeline Freshness</span>
          </div>
          <dl class="kv">
            <dt>Last Scraped Post</dt>
            <dd>
              {overview.freshness.latestPost ? (
                <>
                  <PostChip postId={overview.freshness.latestPost.post_id} />{' '}
                  <TimeBadge value={overview.freshness.latestPost.created_at} /> by{' '}
                  {overview.freshness.latestPost.author}
                </>
              ) : (
                '—'
              )}
            </dd>
            <dt>Post Checked?</dt>
            <dd>
              {overview.freshness.latestPost ? (
                <span class={`badge ${overview.freshness.latestPost.checked ? 'ok' : 'warn'}`}>
                  {String(overview.freshness.latestPost.checked)}
                </span>
              ) : (
                '—'
              )}
            </dd>
            <dt>Last Notification</dt>
            <dd>
              {overview.freshness.latestNotification ? (
                <>
                  {overview.freshness.latestNotification.type} ·{' '}
                  <TimeBadge value={overview.freshness.latestNotification.created_at} />
                </>
              ) : (
                '—'
              )}
            </dd>
            <dt>Snapshot Time</dt>
            <dd>{fmtTime(overview.generatedAt)}</dd>
          </dl>
        </div>
      </div>

      <div class="card section-gap">
        <div class="card-title">
          <span>Live activity</span>
          <div class="flex gap-sm">
            <select
              aria-label="Activity filter"
              value={filter}
              onChange={(e) => updateFilters({ feed: e.currentTarget.value })}
            >
              <option value="all">All events</option>
              <option value="notification">Notifications</option>
              <option value="queue_event">Queue events</option>
              <option value="failures">Failures</option>
            </select>
            <button type="button" class="btn sm" onClick={onTogglePause}>
              {feedPaused ? `Resume (${waiting} new)` : 'Pause'}
            </button>
            <button type="button" class="btn sm" onClick={onClearFeed}>
              Clear
            </button>
          </div>
        </div>
        <div class="feed">
          {rows.length === 0 ? (
            <div class="empty">Waiting for live notifications and queue events...</div>
          ) : (
            rows.map((entry) => {
              if (entry.kind === 'notification' && entry.notification) {
                const it = entry.notification;
                return (
                  <div key={entry.id} class="feed-item console-row">
                    <TimeBadge value={it.created_at} />

                    <span class={`badge ${notificationTone(it.type)}`}>
                      {it.type.replaceAll('_', ' ')}
                    </span>
                    <span>
                      to <UserChip telegramId={it.telegram_id} label={it.username} />
                    </span>
                    {it.post_id && <PostChip postId={it.post_id} prefix="post #" />}
                    {it.post?.title && (
                      <span class="muted small truncate flex-1">{it.post.title.slice(0, 80)}</span>
                    )}
                  </div>
                );
              }
              const q = entry.queueEvent;
              if (!q) return null;
              const tone =
                q.event === 'failed' || q.event === 'stalled'
                  ? 'bad'
                  : q.event === 'completed'
                    ? 'ok'
                    : 'accent';
              return (
                <div key={entry.id} class="feed-item console-row">
                  <TimeBadge value={q.timestamp} />
                  <span class={`badge ${tone}`}>
                    {q.queue}:{q.event}
                  </span>
                  {q.jobId && (
                    <a class="mono xs" href={jobLink(q.jobId, q.queue)}>
                      {q.jobId}
                    </a>
                  )}
                  {q.name && <span class="muted xs">{q.name}</span>}
                  {q.failedReason && (
                    <span class="truncate failure" title={q.failedReason}>
                      {q.failedReason}
                    </span>
                  )}
                </div>
              );
            })
          )}
        </div>
      </div>
    </>
  );
}
