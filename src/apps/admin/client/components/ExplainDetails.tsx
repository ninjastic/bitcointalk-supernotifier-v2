import {
  type ExplainMeritNotificationResponse,
  type ExplainPostNotificationResponse,
  fmtAge,
  fmtTime,
  jobLink,
  type ToastFn,
  verdictTone,
} from '../api';
import { Fields, Flag, RawData } from './Controls';
import { CopyButton, PostChip, UserChip } from './Shared';

type Evaluation = NonNullable<ExplainPostNotificationResponse['evaluation']>;
function Evidence({ delivery, onToast }: { delivery: Evaluation['delivery']; onToast: ToastFn }) {
  const { notification, outbox, bullmqJob: job, dedupeKey } = delivery;
  return (
    <div class="card section-gap">
      <div class="card-title">
        Recorded delivery evidence{' '}
        <CopyButton value={dedupeKey} label="Copy deduplication key" onToast={onToast} />
      </div>
      <dl class="kv">
        <dt>Receipt</dt>
        <dd>
          {notification ? (
            <>
              <span class="badge ok">{notification.type.replaceAll('_', ' ')}</span>{' '}
              {fmtTime(notification.created_at)}{' '}
              <CopyButton value={notification.id} onToast={onToast} />
              <Fields value={notification.metadata} />
            </>
          ) : (
            'No receipt recorded'
          )}
        </dd>
        <dt>Outbox</dt>
        <dd>
          {outbox ? (
            <a href="#queues?view=outbox">
              {outbox.recipe} · {outbox.job_id} · {fmtTime(outbox.created_at)}
            </a>
          ) : (
            'No pending row'
          )}
        </dd>
        <dt>Queue job</dt>
        <dd>
          {job ? (
            <>
              <a href={jobLink(job.id)}>{job.id}</a>{' '}
              <span class={`badge ${verdictTone(job.state)}`}>{job.state}</span> ·{' '}
              {job.attemptsMade}/{job.maxAttempts} attempts
              <div class="failure">{job.failedReason}</div>
              <Fields value={job.progress} />
              {job.stacktrace.length > 0 && (
                <details>
                  <summary>Stack trace</summary>
                  <pre class="json">{job.stacktrace.join('\n')}</pre>
                </details>
              )}
            </>
          ) : (
            'No retained job'
          )}
        </dd>
        <dt>Deduplication key</dt>
        <dd>{dedupeKey}</dd>
      </dl>
      <RawData value={delivery} />
    </div>
  );
}

export function ExplainMeritView({
  evaluation,
  onToast,
}: {
  evaluation: NonNullable<ExplainMeritNotificationResponse['evaluation']>;
  onToast: ToastFn;
}) {
  const user = evaluation.userState;
  return (
    <>
      <div class="card">
        <div class="card-title">Current account settings</div>
        <div class="kpi-row">
          <UserChip telegramId={user.telegram_id} label={user.username} /> UID {user.user_id ?? '—'}{' '}
          <Flag label="Merits" value={user.enable_merits} />{' '}
          <Flag label="Blocked" value={user.blocked} invert />{' '}
          <span class="badge">{user.is_group ? 'Group' : 'User'}</span>
        </div>
      </div>
      {!evaluation.items.length && <div class="empty">No merits found.</div>}
      {evaluation.items.map(({ merit: m, status, reasons, delivery }) => (
        <details
          class="card section-gap"
          key={m.id}
          open={evaluation.items.length === 1 || status !== 'delivered'}
        >
          <summary>
            <span class={`badge ${verdictTone(status)}`}>{status.replaceAll('_', ' ')}</span>{' '}
            <strong>
              +{m.amount} · {m.sender} → {m.receiver}
            </strong>{' '}
            · {fmtTime(m.date)}
          </summary>
          <div class="kpi-row">
            <PostChip postId={m.post_id} />
            <Flag label="Checked" value={m.checked} />
            <span class={`badge ${m.exceeded24hWindowAtScrape ? 'bad' : ''}`}>
              Scrape lag {fmtAge(m.scrapeLagMs)}{' '}
              {m.exceeded24hWindowAtScrape && '· outside 24h window'}
            </span>
            <span class="mono xs">
              {m.id} <CopyButton value={m.id} onToast={onToast} />
            </span>{' '}
            <a href={`#logs?query=${m.id}`}>View logs</a>
          </div>
          <ul>
            {reasons.map((r) => (
              <li key={r}>{r}</li>
            ))}
          </ul>
          <Evidence delivery={delivery} onToast={onToast} />
        </details>
      ))}
    </>
  );
}

export function ExplainPostView({
  evaluation: e,
  onToast,
}: {
  evaluation: Evaluation;
  onToast: ToastFn;
}) {
  const { ingestion: p, userState: u, ignores: i, priority, matchers } = e;
  const winner = matchers.find((m) => m.type === priority.winner);
  const other = matchers.filter((m) => m !== winner);
  return (
    <>
      <div class="card">
        <div class="card-title">
          Current rules <a href={`#logs?query=${p.post_id}`}>View post logs</a>
        </div>
        <strong>{winner ? `Winning rule · ${winner.label}` : 'No winning rule'}</strong>
        {winner?.reasons.map((r) => (
          <div key={r}>{r}</div>
        ))}
        <div class="timeline">
          <div class={p.exceededThreeHourWindowAtScrape ? 'bad' : ''}>
            <strong>1 · Ingestion</strong>
            {fmtAge(p.scrapeLagMs)} lag {p.exceededThreeHourWindowAtScrape && '· outside 3h window'}
          </div>
          <div class={p.checked ? 'ok' : 'warn'}>
            <strong>2 · Check</strong>
            {p.checked ? 'Checked' : 'Unchecked'} · {p.archive ? 'Archived' : 'Current'}
          </div>
          <div class={u.blocked ? 'bad' : 'ok'}>
            <strong>3 · Account</strong>
            {u.blocked ? 'Blocked' : 'Active'}
          </div>
          <div>
            <strong>4 · Rules</strong>
            {matchers.filter((m) => m.status === 'would_notify').length} eligible ·{' '}
            {matchers.filter((m) => m.status === 'suppressed').length} suppressed
          </div>
        </div>
      </div>
      <div class="grid grid-3 section-gap">
        <div class="card">
          <div class="card-title">Post</div>
          <PostChip postId={p.post_id} /> {p.title} · {p.isTopicOp ? 'OP' : 'Reply'}
          <p>
            {p.author} · {p.board_name || 'Board'} #{p.board_id ?? '—'}
          </p>
          <span class="muted small">
            {p.versionsCount} versions · {p.uncheckedVersionsCount} unchecked
          </span>
        </div>
        <div class="card">
          <div class="card-title">User settings</div>
          <UserChip telegramId={u.telegram_id} label={u.username} />{' '}
          <CopyButton value={u.telegram_id} onToast={onToast} /> {u.is_group ? 'Group' : 'User'}
          <div class="kpi-row">
            <Flag label="Mentions" value={u.enable_mentions} />
            <Flag label="Direct only" value={u.enable_only_direct_mentions} />
            <Flag label="Ignore nested" value={u.enable_ignore_nested_quotes} />
          </div>
          <p>Aliases · {u.alternative_usernames.join(', ') || 'None'}</p>
        </div>
        <div class="card">
          <div class="card-title">Self and ignore checks</div>
          <div class="kpi-row">
            <Flag label="Same username" value={i.isSameUsername} invert />
            <Flag label="Same UID" value={i.isSameUid} invert />
            <Flag label="Author ignored" value={i.isAuthorIgnored} invert />
            <Flag label="Topic ignored" value={i.isTopicIgnored} invert />
            <Flag label="Board ignored" value={i.isBoardIgnored} invert />
          </div>
        </div>
      </div>
      <Evidence delivery={e.delivery} onToast={onToast} />
      <div class="card section-gap">
        <div class="card-title">Other rules · {other.length}</div>
        {other.map((m) => (
          <details
            key={m.type}
            class="rule-group"
            open={m.status === 'suppressed' || m.status === 'would_notify'}
          >
            <summary>
              {m.label}{' '}
              <span
                class={`badge ${m.status === 'would_notify' ? 'ok' : m.status === 'suppressed' ? 'warn' : ''}`}
              >
                {m.status.replaceAll('_', ' ')}
              </span>
            </summary>
            <ul>
              {m.reasons.map((r) => (
                <li key={r}>{r}</li>
              ))}
            </ul>
          </details>
        ))}
      </div>
    </>
  );
}
