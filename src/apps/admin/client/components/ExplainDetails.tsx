import {
  type ExplainMeritNotificationResponse,
  type ExplainPostNotificationResponse,
  fmtAge,
  type ToastFn,
  verdictTone,
} from '../api';
import { CopyButton, PostChip, UserChip } from './Shared';

export function ExplainMeritView({
  evaluation,
  onToast,
}: {
  evaluation: NonNullable<ExplainMeritNotificationResponse['evaluation']>;
  onToast: ToastFn;
}) {
  return (
    <>
      <div class="card">
        <div class="card-title">
          <span>User Merit State</span>
        </div>
        <dl class="kv">
          <dt>User</dt>
          <dd>
            <UserChip
              telegramId={evaluation.userState.telegram_id}
              label={evaluation.userState.username}
            />{' '}
            (uid {evaluation.userState.user_id ?? 'null'})
          </dd>
          <dt>Flags</dt>
          <dd>
            <span class={`badge ${evaluation.userState.enable_merits ? 'ok' : 'bad'}`}>
              enable_merits={String(evaluation.userState.enable_merits)}
            </span>{' '}
            <span class={`badge ${evaluation.userState.blocked ? 'bad' : 'ok'}`}>
              blocked={String(evaluation.userState.blocked)}
            </span>{' '}
            group={String(evaluation.userState.is_group)}
          </dd>
        </dl>
      </div>
      <div class="card section-gap">
        <div class="card-title">
          <span>Merits Evaluation ({evaluation.items.length})</span>
        </div>
        <div class="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Merit</th>
                <th>Status</th>
                <th>Ingestion</th>
                <th>Reasons</th>
              </tr>
            </thead>
            <tbody>
              {evaluation.items.length === 0 ? (
                <tr>
                  <td colSpan={4} class="empty">
                    No merits found.
                  </td>
                </tr>
              ) : (
                evaluation.items.map((it) => (
                  <tr key={it.merit.id}>
                    <td class="mono xs">
                      +{it.merit.amount} · {it.merit.sender} → {it.merit.receiver}
                      <div class="muted">
                        {it.merit.id.slice(0, 8)}{' '}
                        <CopyButton value={it.merit.id} onToast={onToast} />
                      </div>
                    </td>
                    <td>
                      <span class={`badge ${verdictTone(it.status)}`}>{it.status}</span>
                    </td>
                    <td class="mono xs">
                      lag {fmtAge(it.merit.scrapeLagMs)}{' '}
                      {it.merit.exceeded24hWindowAtScrape && (
                        <span class="badge bad">&gt;24h!</span>
                      )}{' '}
                      · checked={String(it.merit.checked)}
                    </td>
                    <td>
                      {it.reasons.map((rs) => (
                        <div key={rs}>{rs}</div>
                      ))}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>
    </>
  );
}

export function ExplainPostView({
  evaluation,
  onToast,
  onFlushCache,
}: {
  evaluation: NonNullable<ExplainPostNotificationResponse['evaluation']>;
  onToast: ToastFn;
  onFlushCache: (key: 'trackedPhrases' | 'advancedMatches') => void;
}) {
  const driftBanners: Array<{
    key: 'trackedPhrases' | 'advancedMatches';
    count: number;
    message: string;
    buttonLabel: string;
  }> = [
    {
      key: 'trackedPhrases',
      count: evaluation.cacheDrift.missingPhraseIds.length,
      message: `Tracked phrases cache drift: ${evaluation.cacheDrift.missingPhraseIds.length} DB phrase(s) missing in Redis.`,
      buttonLabel: 'Flush Phrase Cache',
    },
    {
      key: 'advancedMatches',
      count: evaluation.cacheDrift.missingAdvancedMatchIds.length,
      message: `Advanced matches cache drift: ${evaluation.cacheDrift.missingAdvancedMatchIds.length} DB rule(s) missing in Redis.`,
      buttonLabel: 'Flush Advanced Cache',
    },
  ];

  return (
    <>
      {driftBanners
        .filter((banner) => banner.count > 0)
        .map((banner) => (
          <div key={banner.key} class="error-box">
            <span>{banner.message}</span>
            <button type="button" class="btn sm warn" onClick={() => onFlushCache(banner.key)}>
              {banner.buttonLabel}
            </button>
          </div>
        ))}

      <div class="grid grid-3">
        <div class="card">
          <div class="card-title">
            <span>1. Ingestion</span>
          </div>
          <dl class="kv">
            <dt>Post</dt>
            <dd>
              <PostChip postId={evaluation.ingestion.post_id} />
              {evaluation.ingestion.isTopicOp ? ' OP' : ' reply'}
            </dd>
            <dt>Checked / Archive</dt>
            <dd>
              {String(evaluation.ingestion.checked)} / {String(evaluation.ingestion.archive)}
            </dd>
            <dt>Scrape Lag</dt>
            <dd>
              {fmtAge(evaluation.ingestion.scrapeLagMs)}{' '}
              {evaluation.ingestion.exceededThreeHourWindowAtScrape && (
                <span class="badge bad">&gt;3h!</span>
              )}
            </dd>
            <dt>Board</dt>
            <dd>
              #{evaluation.ingestion.board_id ?? 'null'} {evaluation.ingestion.board_name ?? ''}
            </dd>
            <dt>Versions</dt>
            <dd>
              {evaluation.ingestion.versionsCount} ({evaluation.ingestion.uncheckedVersionsCount}{' '}
              unchecked)
            </dd>
          </dl>
        </div>

        <div class="card">
          <div class="card-title">
            <span>2. User State</span>
          </div>
          <dl class="kv">
            <dt>User</dt>
            <dd>
              <UserChip
                telegramId={evaluation.userState.telegram_id}
                label={evaluation.userState.username}
              />{' '}
              <CopyButton value={evaluation.userState.telegram_id} onToast={onToast} />
            </dd>
            <dt>Blocked / Group</dt>
            <dd>
              <span class={`badge ${evaluation.userState.blocked ? 'bad' : 'ok'}`}>
                blocked={String(evaluation.userState.blocked)}
              </span>{' '}
              group={String(evaluation.userState.is_group)}
            </dd>
            <dt>Mentions</dt>
            <dd>
              {String(evaluation.userState.enable_mentions)} (directOnly=
              {String(evaluation.userState.enable_only_direct_mentions)}, ignoreNested=
              {String(evaluation.userState.enable_ignore_nested_quotes)})
            </dd>
            <dt>Aliases</dt>
            <dd>{evaluation.userState.alternative_usernames.join(', ') || 'none'}</dd>
          </dl>
        </div>

        <div class="card">
          <div class="card-title">
            <span>3. Ignores &amp; Self</span>
          </div>
          <dl class="kv">
            <dt>Same Username</dt>
            <dd>{String(evaluation.ignores.isSameUsername)}</dd>
            <dt>Same UID</dt>
            <dd>{String(evaluation.ignores.isSameUid)}</dd>
            <dt>Author Ignored</dt>
            <dd>{String(evaluation.ignores.isAuthorIgnored)}</dd>
            <dt>Topic Ignored</dt>
            <dd>{String(evaluation.ignores.isTopicIgnored)}</dd>
            <dt>Board Ignored</dt>
            <dd>{String(evaluation.ignores.isBoardIgnored)}</dd>
          </dl>
        </div>
      </div>

      <div class="card section-gap">
        <div class="card-title">
          <span>4. Matchers Evaluation</span>
        </div>
        <div class="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Matcher</th>
                <th>Result</th>
                <th>Explanation</th>
              </tr>
            </thead>
            <tbody>
              {evaluation.matchers.map((m) => (
                <tr key={m.type}>
                  <td>
                    <strong>{m.label}</strong>
                    {evaluation.priority.winner === m.type && (
                      <>
                        {' '}
                        <span class="badge accent">priority winner</span>
                      </>
                    )}
                  </td>
                  <td>
                    <span
                      class={`badge ${m.status === 'would_notify' ? 'ok' : m.status === 'suppressed' ? 'warn' : ''}`}
                    >
                      {m.status}
                    </span>
                  </td>
                  <td>
                    {m.reasons.map((rs) => (
                      <div key={rs}>{rs}</div>
                    ))}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      <div class="card section-gap">
        <div class="card-title">
          <span>5. Delivery Evidence</span>
          <span class="mono xs">
            {evaluation.delivery.dedupeKey}{' '}
            <CopyButton value={evaluation.delivery.dedupeKey} onToast={onToast} />
          </span>
        </div>
        <pre class="json">{JSON.stringify(evaluation.delivery, null, 2)}</pre>
      </div>
    </>
  );
}
