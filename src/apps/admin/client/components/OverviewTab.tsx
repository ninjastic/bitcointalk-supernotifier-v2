import { type AdminOverview, type FeedItem, fmtAge, fmtSince, fmtTime, navigateHash } from '../api';
import { PostChip, TimeBadge, UserChip } from './Shared';

function HourlyChart({ series }: { series: AdminOverview['hourlySeries'] }) {
  if (!series.length) return <div class="empty">No hourly data</div>;
  const maxVal = Math.max(1, ...series.map((b) => b.total));
  const width = 680;
  const height = 140;
  const padBottom = 22;
  const padTop = 10;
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
          const showLabel = i % 3 === 0 || i === series.length - 1;
          return (
            <g key={b.hour}>
              <rect class="chart-bar" x={x} y={y} width={barW} height={barH} rx="2">
                <title>{`${b.hour.slice(0, 16).replace('T', ' ')}Z: ${b.total}`}</title>
              </rect>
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

function TypeBars({ byType }: { byType: Record<string, number> }) {
  const entries = Object.entries(byType).toSorted((a, b) => b[1] - a[1]);
  if (!entries.length) return <span class="muted small">No notifications in 24h</span>;
  const maxVal = Math.max(1, entries[0][1]);
  return (
    <div class="bar-list">
      {entries.map(([type, count]) => {
        const pct = Math.max(2, Math.round((count / maxVal) * 100));
        return (
          <div class="bar-row" key={type}>
            <span class="mono truncate" title={type}>
              {type}
            </span>
            <div class="bar-track">
              <svg width="100%" height="8" preserveAspectRatio="none" viewBox="0 0 100 8">
                <rect class="chart-bar" x="0" y="0" width={pct} height="8" rx="4" />
              </svg>
            </div>
            <span class="mono xs">{count}</span>
          </div>
        );
      })}
    </div>
  );
}

function QueueCard({
  title,
  queueKey,
  queue,
  workers,
  showCompleted,
}: {
  title: string;
  queueKey: 'telegram' | 'scraper';
  queue: AdminOverview['queues']['telegram'];
  workers: number | null;
  showCompleted?: boolean;
}) {
  const failed = queue.counts.failed;
  return (
    <div class="card">
      <div class="card-title">
        <span>{title}</span>
        <span class={`badge ${failed > 0 ? 'bad' : 'ok'}`}>
          {queue.isPaused ? 'paused · ' : ''}
          {failed} failed
        </span>
      </div>
      <div class="kpi-row">
        <span class="badge accent">wait {queue.counts.waiting}</span>
        <span class="badge ok">active {queue.counts.active}</span>
        <span class="badge warn">delayed {queue.counts.delayed}</span>
        {showCompleted && <span class="badge">done {queue.counts.completed}</span>}
      </div>
      <div class="section-gap flex items-center gap-sm">
        <button
          type="button"
          class="btn sm"
          onClick={() => navigateHash(`#queues/${queueKey}/${failed > 0 ? 'failed' : 'waiting'}`)}
        >
          Inspect queue
        </button>
        <span class="muted xs">workers: {workers ?? '?'}</span>
      </div>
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
        scraperAgeMs === null ? 'No posts ingested yet' : `Last post ${fmtAge(scraperAgeMs)} ago`,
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
      nav: '#overview',
    },
    {
      key: 'outbox',
      label: 'Outbox',
      status: outboxStatus,
      detail:
        overview.outbox.pendingCount === 0
          ? 'Clear'
          : `${overview.outbox.pendingCount} queued (${fmtAge(outboxAgeMs)})`,
      nav: '#queues/telegram/waiting',
    },
    {
      key: 'telegramQueue',
      label: 'TelegramQueue',
      status:
        tg.counts.failed >= 10
          ? 'bad'
          : tg.counts.failed > 0 || tg.isPaused || overview.workers.telegramWorkers === 0
            ? 'warn'
            : 'ok',
      detail: tg.isPaused
        ? 'Paused'
        : tg.counts.failed > 0
          ? `${tg.counts.failed} failed`
          : `${overview.workers.telegramWorkers ?? '?'} worker(s)`,
      nav: tg.counts.failed > 0 ? '#queues/telegram/failed' : '#queues/telegram/waiting',
    },
    {
      key: 'scraperQueue',
      label: 'ScraperQueue',
      status:
        sc.counts.failed > 0 || sc.isPaused || overview.workers.scraperWorkers === 0
          ? 'warn'
          : 'ok',
      detail: sc.isPaused
        ? 'Paused'
        : sc.counts.failed > 0
          ? `${sc.counts.failed} failed`
          : `${overview.workers.scraperWorkers ?? '?'} worker(s)`,
      nav: sc.counts.failed > 0 ? '#queues/scraper/failed' : '#queues/scraper/waiting',
    },
  ];
}

export function OverviewTab({
  overview,
  feed,
  feedPaused,
  onTogglePause,
  onClearFeed,
}: {
  overview: AdminOverview | null;
  feed: FeedItem[];
  feedPaused: boolean;
  onTogglePause: () => void;
  onClearFeed: () => void;
}) {
  if (!overview) {
    return <div class="card empty">Loading pipeline overview...</div>;
  }

  const subsystems = buildSubsystemPills(overview);
  const outboxTone = subsystems.find((s) => s.key === 'outbox')?.status ?? 'ok';
  const lat = overview.deliveryLatency1h;

  return (
    <>
      <div class="health-strip">
        {subsystems.map((s) => (
          <div key={s.key} class={`health-pill ${s.status}`} onClick={() => navigateHash(s.nav)}>
            <span class="h-dot" />
            <div class="flex-1">
              <div class="small">
                <strong>{s.label}</strong>
              </div>
              <div class="muted xs truncate">{s.detail}</div>
            </div>
          </div>
        ))}
      </div>

      <div class="grid grid-4">
        <div class="card">
          <div class="card-title">
            <span>Telegram Outbox</span>
            <span class={`badge ${outboxTone}`}>
              {overview.outbox.pendingCount === 0 ? 'clear' : 'pending'}
            </span>
          </div>
          <div class="kpi">{overview.outbox.pendingCount}</div>
          <div class="muted small section-gap">
            Oldest age: <span class="mono">{fmtAge(overview.outbox.oldestAgeMs)}</span>
          </div>
        </div>

        <QueueCard
          title="TelegramQueue"
          queueKey="telegram"
          queue={overview.queues.telegram}
          workers={overview.workers.telegramWorkers}
          showCompleted
        />

        <div class="card">
          <div class="card-title">
            <span>Delivery Latency (1h)</span>
            <span class="badge">{lat.sampleCount} samples</span>
          </div>
          <dl class="kv">
            <dt>End-to-End p50 / p95</dt>
            <dd>
              {fmtAge(lat.p50EndToEndMs)} / {fmtAge(lat.p95EndToEndMs)}
            </dd>
            <dt>Process p50 / p95</dt>
            <dd>
              {fmtAge(lat.p50ProcessingMs)} / {fmtAge(lat.p95ProcessingMs)}
            </dd>
          </dl>
        </div>

        <div class="card">
          <div class="card-title">
            <span>Users</span>
            <span class="badge">{overview.users.groups} groups</span>
          </div>
          <div class="kpi">
            {overview.users.active} <span class="muted small">active</span>
          </div>
          <div class="muted small section-gap">
            {overview.users.blocked} blocked / {overview.users.total} total
          </div>
        </div>
      </div>

      <div class="grid grid-2 section-gap">
        <div class="card">
          <div class="card-title">
            <span>24h Notification Throughput</span>
            <span class="badge accent">
              1h: {overview.activity.notificationsLast1h.total} · 24h:{' '}
              {overview.activity.notificationsLast24h.total}
            </span>
          </div>
          <HourlyChart series={overview.hourlySeries} />
        </div>
        <div class="card">
          <div class="card-title">
            <span>24h Breakdown by Type</span>
          </div>
          <TypeBars byType={overview.activity.notificationsLast24h.byType} />
        </div>
      </div>

      <div class="grid grid-3 section-gap">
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
              {overview.unchecked.recentPosts.oldestDate
                ? ` (oldest ${fmtSince(overview.unchecked.recentPosts.oldestDate)})`
                : ''}
            </dd>
            <dt>Pending Topics</dt>
            <dd>{overview.unchecked.pendingTopics}</dd>
            <dt>Post Versions</dt>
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

        <QueueCard
          title="ForumScraperQueue"
          queueKey="scraper"
          queue={overview.queues.scraper}
          workers={overview.workers.scraperWorkers}
        />
      </div>

      <div class="card section-gap">
        <div class="card-title">
          <span>Real-Time Activity Feed</span>
          <div class="flex gap-sm">
            <button type="button" class="btn sm" onClick={onTogglePause}>
              {feedPaused ? 'Resume' : 'Pause'}
            </button>
            <button type="button" class="btn sm" onClick={onClearFeed}>
              Clear
            </button>
          </div>
        </div>
        <div class="feed">
          {feed.length === 0 ? (
            <div class="empty">Waiting for live notifications and queue events...</div>
          ) : (
            feed.map((entry) => {
              if (entry.kind === 'notification' && entry.notification) {
                const it = entry.notification;
                return (
                  <div key={entry.id} class="feed-item flash">
                    <TimeBadge value={it.created_at} />
                    <span class="badge ok">notif</span>
                    <span class="badge accent">{it.type}</span>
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
                <div key={entry.id} class="feed-item flash">
                  <TimeBadge value={q.timestamp} />
                  <span class={`badge ${tone}`}>
                    {q.queue}:{q.event}
                  </span>
                  {q.jobId && <span class="mono xs">{q.jobId}</span>}
                  {q.name && <span class="muted xs">{q.name}</span>}
                  {q.failedReason && <span class="badge bad">{q.failedReason.slice(0, 100)}</span>}
                </div>
              );
            })
          )}
        </div>
      </div>
    </>
  );
}
