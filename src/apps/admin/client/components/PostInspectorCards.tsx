import { useState } from 'preact/hooks';
import { Fields } from './Controls';
import {
  fmtAge,
  explainLink,
  jobLink,
  notificationTone,
  navigateHash,
  type PostInspectionData,
  type PostSimulationResult,
  type ToastFn,
  verdictTone,
} from '../api';
import { CopyButton, TimeBadge, UserChip } from './Shared';

export function SimulationCard({ simResult }: { simResult: PostSimulationResult }) {
  const [filter, setFilter] = useState('all');
  const rows = simResult.recipients
    .filter((r) => filter === 'all' || r.status === filter)
    .toSorted((a, b) => Number(a.status === 'delivered') - Number(b.status === 'delivered'));
  return (
    <div class="card section-gap">
      <div class="card-title">
        <span>Dry-Run Match Simulation ({simResult.durationMs}ms)</span>
        <div class="flex gap-sm">
          <span class="badge">expected {simResult.summary.expected}</span>
          <span class="badge ok">delivered {simResult.summary.delivered}</span>
          {simResult.summary.inFlight > 0 && (
            <span class="badge accent">in-flight {simResult.summary.inFlight}</span>
          )}
          {simResult.summary.failed > 0 && (
            <span class="badge bad">failed {simResult.summary.failed}</span>
          )}
          {simResult.summary.missed > 0 && (
            <span class="badge bad">missed {simResult.summary.missed}</span>
          )}
          {simResult.summary.extraDelivered > 0 && (
            <span class="badge warn">extra {simResult.summary.extraDelivered}</span>
          )}
        </div>
      </div>
      <div class="subtabs">
        {['all', 'missed', 'failed', 'extra_delivered', 'in_flight', 'delivered'].map((s) => (
          <button
            key={s}
            class={`btn sm ${filter === s ? 'active' : ''}`}
            onClick={() => setFilter(s)}
          >
            {s.replaceAll('_', ' ')}
          </button>
        ))}
      </div>
      <div class="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Status</th>
              <th>User</th>
              <th>Expected Rule</th>
              <th>Actual / Queue</th>
              <th>Detail</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {rows.length === 0 ? (
              <tr>
                <td colSpan={6} class="empty">
                  No recipients in this view.
                </td>
              </tr>
            ) : (
              rows.map((r) => (
                <tr key={`${r.telegram_id}-${r.status}`}>
                  <td>
                    <span class={`badge ${verdictTone(r.status)}`}>{r.status}</span>
                  </td>
                  <td>
                    <UserChip telegramId={r.telegram_id} label={r.username} />
                  </td>
                  <td class="mono xs">
                    {r.expectedType ?? '—'}
                    {r.alsoMatchedTypes.length > 0 && (
                      <span class="muted"> (+{r.alsoMatchedTypes.join(', ')})</span>
                    )}
                  </td>
                  <td class="mono xs">{r.deliveredType ?? r.queueState ?? '—'}</td>
                  <td class="mono xs">
                    {r.failedReason ?? (r.deliveredAt ? <TimeBadge value={r.deliveredAt} /> : '—')}
                  </td>
                  <td>
                    <button
                      type="button"
                      class="btn sm"
                      onClick={() => navigateHash(`#explain/${simResult.postId}/${r.telegram_id}`)}
                    >
                      Explain
                    </button>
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

export function PostMeritsCard({
  postId,
  merits,
}: {
  postId: number;
  merits: PostInspectionData['merits'];
}) {
  return (
    <div class="card section-gap">
      <div class="card-title">
        <span>Merits on this Post ({merits.length})</span>
      </div>
      <div class="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Date</th>
              <th>Amount</th>
              <th>Transfer</th>
              <th>Status</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {merits.map((m) => (
              <tr key={m.id}>
                <td>
                  <TimeBadge value={m.date} />
                </td>
                <td class="mono">+{m.amount}</td>
                <td class="xs">
                  {m.sender} → {m.receiver} (uid {m.receiver_uid})
                </td>
                <td>
                  <span class={`badge ${m.notified ? 'ok' : m.checked ? 'warn' : ''}`}>
                    {m.notified ? 'notified' : m.checked ? 'checked' : 'pending'}
                  </span>
                </td>
                <td>
                  <button
                    type="button"
                    class="btn sm"
                    onClick={() =>
                      navigateHash(
                        `#explain-merit/${postId}/uid:${m.receiver_uid}?meritId=${encodeURIComponent(m.id)}`,
                      )
                    }
                  >
                    Explain Merit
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

export function PostNotifiedUsersCard({
  postId,
  notifiedUsers,
  onToast,
}: {
  postId: number;
  notifiedUsers: PostInspectionData['notifiedUsers'];
  onToast: ToastFn;
}) {
  return (
    <div class="card section-gap">
      <div class="card-title">
        <span>Notified Users ({notifiedUsers.length})</span>
      </div>
      <div class="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Time</th>
              <th>Type</th>
              <th>User</th>
              <th>Dedupe Key</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {notifiedUsers.length === 0 ? (
              <tr>
                <td colSpan={5} class="empty">
                  No notification receipts recorded for this post.
                </td>
              </tr>
            ) : (
              notifiedUsers.map((u) => (
                <tr key={u.id}>
                  <td>
                    <TimeBadge value={u.created_at} />
                  </td>
                  <td>
                    <span class={`badge ${notificationTone(u.type)}`}>
                      {u.type.replaceAll('_', ' ')}
                    </span>
                  </td>
                  <td>
                    <UserChip telegramId={u.telegram_id} label={u.username} />
                  </td>
                  <td class="mono xs">
                    {u.dedupe_key ?? '—'} <CopyButton value={u.dedupe_key} onToast={onToast} />
                  </td>
                  <td>
                    <button
                      type="button"
                      class="btn sm"
                      onClick={() => navigateHash(explainLink(u, postId))}
                    >
                      Explain
                    </button>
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

export function PostDeliveryJobsCard({
  outbox,
  bullmqJobs,
  onToast,
}: {
  outbox: PostInspectionData['outbox'];
  bullmqJobs: PostInspectionData['bullmqJobs'];
  onToast: ToastFn;
}) {
  return (
    <div class="card section-gap">
      <div class="card-title">
        <span>Outbox &amp; Active/Failed BullMQ Jobs</span>
      </div>
      <div class="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Source</th>
              <th>Job ID</th>
              <th>Recipe</th>
              <th>State</th>
              <th>Info</th>
            </tr>
          </thead>
          <tbody>
            {outbox.map((o) => (
              <tr key={`outbox-${o.job_id}`}>
                <td>
                  <span class="badge">outbox</span>
                </td>
                <td class="mono xs">
                  {o.job_id} <CopyButton value={o.job_id} onToast={onToast} />
                </td>
                <td class="mono xs">{o.recipe}</td>
                <td>
                  <span class="badge warn">outbox</span>
                </td>
                <td class="mono xs">age {fmtAge(o.ageMs)}</td>
              </tr>
            ))}
            {bullmqJobs.map((j) => (
              <tr key={`bullmq-${j.id}`}>
                <td>
                  <span class="badge">bullmq</span>
                </td>
                <td class="mono xs">
                  <a href={jobLink(j.id)}>{j.id}</a> <CopyButton value={j.id} onToast={onToast} />
                </td>
                <td class="mono xs">{j.name}</td>
                <td>
                  <span class={`badge ${j.state === 'failed' ? 'bad' : 'warn'}`}>{j.state}</span>
                </td>
                <td class="mono xs">{j.failedReason ?? <Fields value={j.progress} />}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
