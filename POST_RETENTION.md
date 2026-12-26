# Post retention rollout

This is a coordinated release for SuperNotifier and BitList. Keep the flags at their defaults until a separately authorized rollout. The changes here do not deploy services, migrate live data, remove old fields or retire either legacy table.

## Rehearse first

From SuperNotifier, with both repositories installed and Docker available, run

```sh
bun run test:migration
bun run test:integration
BITLIST_REPO=/absolute/path/to/newninjastic bun tests/integration/post-retention.ts
```

The last command starts isolated PostgreSQL 16, Redis and Elasticsearch 8.16.4 containers on loopback. It uses fixture forum responses. It exercises capture dispatch, the BitList action and private status, the real mappings, old link reconciliation, search before and after an index rebuild, blocked bulk writes, stale replay and a restore from a local PostgreSQL dump and Elasticsearch snapshot. Without `BITLIST_REPO` it runs SuperNotifier only. Never point the rehearsal at a shared database.

Restore the deployment's PostgreSQL backup and Elasticsearch snapshots into another isolated environment. Verify restoration of the legacy history index, `posts_v3`, templates and the `posts` alias. Retain Redis job state, the Drizzle journal and sync cursors. Run the sequence below on the restored copy before scheduling production. Confirm a common UTC database, scraper and application clock, including the interpretation of legacy timestamps without time zones.

## Configuration

| Setting                     | Use                                                                                                                                                                                                                   |
| --------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `POST_RETENTION=legacy`     | Default. The old checker, edit writer and search reader stay active.                                                                                                                                                  |
| `POST_RETENTION=shadow`     | SuperNotifier sync installs and fills the new projection alongside old versions. The old writer and checker remain active. BitList keeps the legacy reader.                                                           |
| `POST_RETENTION=live`       | Use on all SuperNotifier processes and BitList after closing the import. Live observation transactions require the closed checkpoint.                                                                                 |
| `POST_ARCHIVE_URL`          | BitList server only. Set to the trusted SuperNotifier API origin, using HTTPS outside a private local network.                                                                                                        |
| `POST_ARCHIVE_TOKEN`        | Same high-entropy random secret on both servers. Keep it out of client builds, proxy logs and URLs. The account key is a server-derived HMAC. Rotation changes account keys and invalidates outstanding status reads. |
| `POST_CAPTURE_ENABLED=true` | Enable on SuperNotifier API and scraper, then BitList, after reader validation. Keep disabled during migration.                                                                                                       |

Keep post and topic censorship lists aligned on both servers. Rebuild BitList when changing its bundled list. The timeline and capture endpoints under `/posts/:postId` require the bearer token. Only a signed-in BitList account can submit the form. Authenticated timeline and capture requests share a service quota of 120 calls per minute. Capture admission allows 10 requests per account per hour, one pending request per post, a 30-second post cooldown and 100 pending requests globally. The scraper checks dispatch every three seconds. A permanent error or three failed transient attempts ends a capture. Pending requests expire after ten minutes, including during queue outages. Refresh pending status with the link on the timeline. Completed receipts expire after seven days. Permanent archives contain no account key.

## Inventory and backfill

1. Save pre-change counts, original provenance samples and representative old links from both history sources and the old index. Review anomalous moderation bursts, timestamp precision and gaps, changed originals, and any records present only in Elasticsearch. Resolve conflicts against the preserved sources. Never guess an original or silently substitute a publication date for an observation time.
2. Apply the additive migrations in the README through `0011_notification_windows` before starting this build. Schedule the schema locks and index builds. The earlier unreleased neighbour flag draft is unnecessary. If a rehearsal database already applied it, retain that journal entry and apply the newer notification migration. The extra column can remain unused.
3. Keep shadow sync stopped until reconciliation finishes. Run the first block against the preserved indices. Inventory and plain `reconcile` are read-only. Resolve conflicting Originals, unverifiable times and copies unique to either index before continuing. Reconciliation with `--apply` checkpoints the index identities and resets prior verification. Repeat it after index replacement or lost sync state.

```sh
export POST_RETENTION=shadow
bun scripts/post-retention.ts inventory
bun scripts/post-retention.ts reconcile --apply
```

4. Start shadow sync. Verify the `posts` alias resolves only to `posts_v3`. Inspect both the template and index for nested `latest.quotes`, `has_latest_override`, `deleted_at` and `search_revision`. Keep legacy sync running through the final drain. Run the next block in the same shell.

```sh
bun scripts/post-retention.ts backfill --apply
# Wait for post_search_pending to drain and Elasticsearch to refresh.
bun scripts/post-retention.ts verify --apply
```

The backfill scans affected IDs by keyset, then imports dirty IDs in bounded transactions. Repeat after a crash. The ledger records each source UUID's archive ID or status event, plus the original fingerprint. Duplicate UUID destinations are expected. Conflicting observations at the same time are held for review. Examine problems with

```sql
SELECT post_id, problem FROM post_import_ledger WHERE problem IS NOT NULL;
SELECT dirty, count(*) FROM post_import_ledger GROUP BY dirty;
SELECT count(*), min(retry_at) FROM post_search_pending;
SELECT telegram_pending, simplex_pending, count(*), min(expires_at)
FROM post_mention_inputs GROUP BY 1, 2;
SELECT count(*) FROM posts_versions
WHERE NOT checked AND NOT deleted AND new_content IS NOT NULL;
```

Investigate ambiguous rows from the preserved sources and obtain a reviewed correction before retrying those IDs. Do not clear a problem just to pass the gate. The verifier reconstructs the sparse stream independently of full history, checks timestamps, fingerprints, source destinations, aliases and status, and compares the ES projection. `verify --apply` checkpoints successful IDs. Any subsequent legacy insert marks the post dirty and its next import discards that checkpoint. Plain `verify` rechecks all affected IDs without writing.

## Cutover and recovery

1. Pause legacy scrapers, moderation writers and imports. Drain in-flight jobs and the checker using the original event deadlines. Acknowledge expired inputs and zero-match work silently. Confirm Telegram outbox handoff and deduplication. Stop the checker. Run the backfill once more, drain both sync paths and stop sync. Check rejected bulk items, queue ages and alias parity. Record the final IDs, counts and sync cursors.
2. Run `POST_RETENTION=shadow bun scripts/post-retention.ts close --apply`. This rechecks every affected ID, including previously verified posts. Allow time for a full pass. It checks the reconciled index UUIDs, edit numbers, counts and source coverage and refuses to close with unresolved records, outstanding checks or pending projections. It seals the legacy tables. Keep writers paused on failure. Fix the underlying issue, replay the affected batch, drain and verify again.
3. Start sync, checker, scraper, Telegram, SimpleX and API with `POST_RETENTION=live`. Switch the BitList reader. Check counts, pagination, search latency, status filters, censorship, original and latest matches, title-only edits, reversions and `#editN` destinations. Check restored posts and deleted topics. Archives must remain available through `/post/{id}/versions#archive-{uuid}`. Enable capture only after these checks. Exercise an authenticated capture, retry, duplicate and failed fetch.
4. Before closure, the legacy reader and writer can continue while shadow work is repaired. After closure, disable new captures, pause writers and retain all new state, pending requests, mention inputs and sync work during rollback. A legacy reader sees only pre-switch history. Reconcile or replay changes from PostgreSQL before resuming writes. Never reopen the old writer over newer state. Do not restore an older snapshot over permanent user captures.
5. Keep old PostgreSQL tables and both old search representations through the rollback window. Retiring nested versions or the history index requires separate authorization, reconciliation of unique data, and migration of remaining legacy API consumers.

## Verify discovery and alert expiry

Every validated page saves unknown posts as Originals. Only the requested post receives a user archive. A failed capture leaves no partial writes. Test the recent feed, scheduled checks, topic discovery, merit fetches and CLI recovery. A verified known-topic merit page can still supply neighbours when its target is missing.

Fresh automatic discoveries qualify immediately, including neighbouring replies. Replaying them through the recent feed schedules the usual deadlines and preserves recipient deduplication. Manual captures, previews and imports are silent. A later automatic observation of the same text can still trigger a timely alert. For an imported recent opener, a null `topics.notification_pending` means it awaits that first automatic observation. True means queued and false means finished or ineligible.

| Alert                                  | Time limit from the forum event                                                                                                                                        |
| -------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Telegram post alerts and edit mentions | 3 hours from publication                                                                                                                                               |
| SimpleX post alerts                    | 30 minutes from publication                                                                                                                                            |
| New topic alerts                       | 24 hours from opening post publication                                                                                                                                 |
| Merits                                 | 24 hours from the award, regardless of post age                                                                                                                        |
| Moderation                             | 1 hour from the action. For undated entries use the previous successful overlapping poll as the earliest possible time. Skip alerts on initial or discontinuous polls. |

The limits apply during checking and before delivery, including delayed jobs and reconnects. The expiry instant itself is outside the window. Updates to Latest never restart the clock. Verify a delayed feed snapshot, two quick edits, a fresh merit on an old post, an expired merit and an outage longer than the applicable window. Check that old moderation evidence still updates status silently.

The two consumers acknowledge temporary inputs independently. Once both finish, the writer can discard the text. The checker removes the remaining deduplication receipts at the end of the three-hour window. Monitor pending inputs by channel, duplicate observations, expired work, queue delay and capture failures.

## Measure the schedule

Keep the 5-minute, 30-minute and 7-day deadlines. The early passes check mentions. The seven-day pass refreshes text and deletion status for its target. Evaluate each neighbour by its own age. A worker skips scheduled checks for currently deleted posts. Last seen alone cannot suppress an early check. For at least one full week, group the structured scraper and checker logs by trigger. Sum requests, changed posts, changed neighbours, eligible mentions, confirmed deletions and covered deadlines. Compare queue delay distributions and requests per thousand discovered posts. Retain counters without discarded text. Monitor failed requests, pending sync age, outbox delivery and search latency. Before changing deadlines, separately evaluate topic-level groups using all three, both early checks or only the first check. Sample at matched ages and record staleness before applying samples. Sitemap discovery is out of scope for this release.
