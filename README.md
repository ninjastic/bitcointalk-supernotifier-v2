- Install the dependencies (requires [Bun 1.5+](https://bun.com))

`bun install --frozen-lockfile`

- Copy the `.env.example` file to `.env`

- Configure PostgreSQL and Redis in `.env`. Set `ELASTIC_SEARCH_URL` for Elastic Sync and any features that query Elasticsearch.

- Deploy Postgres and Redis through Docker (using Docker Compose)

`docker compose up -d`

## Post retention

Read [the coordinated SuperNotifier and BitList rollout](POST_RETENTION.md) before changing post writers, search or capture flags. Apply migrations through `0011_notification_windows`. Reconcile preserved search data before starting shadow sync. Delivery workers enforce [event expiry](POST_RETENTION.md#verify-discovery-and-alert-expiry) even when retrying queued work.

## Database migration

- For an empty database, run `bun run db:migrate`.
- For a database with all TypeORM migrations applied, run `bun run db:baseline` once, then `bun run db:migrate`.
- If the Drizzle baseline is already recorded, run only `bun run db:migrate`. Migrations preserve existing preferences, add the advanced match board name and install the notification outbox. The baseline command checks the legacy tables, columns and enum labels before writing the journal.

## Notification rollout

Stop the old checker and scraper, let queued Telegram jobs drain, and stop the old Telegram worker. Apply the database migrations before starting the new workers. Start the new Telegram worker before the checker so it can handle the new retry policy. Start the scraper and the other services with the same build.

The checker commits intended notifications to PostgreSQL together with the source status. It dispatches pending rows from `telegram_outbox` to BullMQ every second. Monitor the oldest pending row and failed jobs in `TelegramQueue`. Keep Redis persistent because it owns the jobs after dispatch. The upgrade carries forward recent unchecked topics and leaves historical topics alone.

Transient Telegram failures retry up to five total attempts with exponential delays and respect Telegram's rate limit. The queue keeps up to 10,000 failed jobs for seven days and up to 50,000 successful jobs for one day. BullMQ cleans these up as other jobs finish. A job with progress `sent` can retry bookkeeping using the stored message ID. A job with progress `sending` and an unconfirmed delivery error needs verification before any manual resend.

Before rollout, inspect historical `nuke_user` entries with invalid user IDs and correlate them with bursts of deletion versions. The migration leaves existing deletion records and notification history intact. For any previously skipped Elasticsearch records, run the bootstrap described below. It covers posts, versions and merits. Other pipelines resume their own saved cursors.

## Adding Telegram subscriptions

Run `bun run db:migrate` before starting the updated workers. Migration `0004_unique_tracked_phrases` keeps the earliest spelling of each phrase per chat and removes duplicates that differ only by case or surrounding spaces. Back up the database before rollout if you need to retain those duplicate rows.

Reply to a new Telegram post notification with `/actions` to see why it arrived and manage its author, topic or board. The matching rule appears first. Phrase alerts also let you stop tracking the matched phrase. Removed rules can be restored with Undo for 30 seconds. Author tracking covers all posts. Board tracking covers new topics on that board only. Explicit tracking can override ignores. Manage existing rules in `/menu`. Alerts sent before this feature was enabled lack the Telegram message ID needed for lookup.

From **/menu → Notify me about...**, choose a list and tap **Add new**. Send a phrase, a forum username, or a BitcoinTalk board or topic URL or numeric ID. In groups, the admin who started the request must reply directly to the prompt in the same thread. Boards can include descendants. Users can be tracked for all posts or new topics only.

**Cancel** or `/cancel` returns to the list. `/menu` exits to the main menu. Each prompt expires after five minutes. The bot removes its prompts and schedules status messages for deletion after 30 seconds. User messages stay in the chat.

## Telegram notification topics

Apply `bun run db:migrate` before deploying the new code, even when topic routing is off. Use a separate test bot and database for a live rehearsal. Enable private chat topic mode in BotFather and disable user-created topics so users can keep typing in General. The Telegram interface setting affects the whole bot, including users outside the pilot.

**Topic organization is opt-in.** New and existing users start in General. Users choose **/menu → Notification settings → Notification toggles → 🚫 Topic Organization Disabled** to opt in. Selecting **✅ Topic Organization Enabled** routes alerts back to General while preserving existing topic IDs for reuse.

Set `TELEGRAM_NOTIFICATION_TOPICS` on the Telegram worker to control who can use the option. Restart the worker after changing the value or BotFather settings.

- `off` or unset keeps the existing single conversation and disables topic creation.
- A comma-separated list of private chat IDs such as `123456,234567` offers the option to those accounts only.
- `all` offers the option to every configured, unblocked private chat. Topics are created only for users who opt in.

Topics are created lazily when the first alert for each category arrives — 💬 Mentions, ⭐ Merits, 📄 Tracked Topics, 👤 Tracked Users, 🔍 Tracked Phrases, 🗂️ Tracked Boards — so unused categories do not clutter the chat. Advanced matches, auto-track prompts, moderation and API alerts stay in General. The existing post priority rules still select one alert.

If Telegram rejects a deleted or closed thread, the bot recreates the topic and retries the same alert there once. If Telegram also rejects the replacement thread as unavailable, the alert goes to General. Temporary creation errors fall back to General and pause retries for that chat and category during a short cooldown. A hard reset clears local mappings and leaves Telegram history intact.

## Sponsored messages

On the host running the bots, run `cp -n sponsors.example.json sponsors.json` in the project root once.
Edit the Git-ignored `sponsors.json` and save it. Each process reads this file from its working directory
when building notifications, at most once every five seconds. Already formatted messages stay unchanged.

Keep both arrays. Use Telegram HTML in `telegram` and plain text with full URLs in `simplex`.
Messages rotate per recipient. Set either array to `[]` to hide that footer.
Invalid JSON or an invalid list logs a warning and keeps the last valid configuration in memory.
A missing file disables sponsor footers.

## Admin panel

The lightweight real-time admin panel (`src/apps/admin`) provides live pipeline health, notification history, post inspection, a read-only **Explain Debugger** (`post_id` + user), BullMQ queue/outbox inspection and safe retries, live PM2 log tailing, and user rule inspection.

- Run in development: `bun run dev:admin`
- Build & run with PM2: `bun run build admin && pm2 start pm2.config.js --only admin`
- Environment variables:
  - `ADMIN_HOST` (default `127.0.0.1`), `ADMIN_PORT` (default `3334`)
  - `ADMIN_USER` (default `admin`), `ADMIN_PASSWORD` (required when binding to a non-loopback host unless `ADMIN_ALLOW_UNAUTHENTICATED=true`)
  - `ADMIN_LOGS_DIR` (default `./logs`)
  - `LOG_LEVEL` (optional per-process Pino override: `trace`, `debug`, `info`, `warn`, `error`, `fatal`, `silent`)
- Access a remote server privately over SSH port forwarding:
  `ssh -L 3334:127.0.0.1:3334 user@your-server` and open `http://127.0.0.1:3334`.

## Build and run

- Build all apps with Bun 1.5 AOT (shared runtime `.aot` artifacts in `dist/`)

`bun run build`

- Build standalone executables with the Bun runtime

`bun run build:standalone`

Both builds can coexist. PM2 and `bun run start:*` use the `.aot` files from `bun run build`. Run standalone executables directly, for example `./dist/apps/api/main`. Standalone SimpleX unpacks its native libraries into a temporary directory at startup.

To populate historical notification counts for `/meta`, run `bun run start:sync --bootstrap --exitAfter` with the continuous sync worker stopped. This reprocesses posts, versions and merits. Restart the worker for ongoing synchronization, including topics. Sync creates the `posts` alias for `posts_v3` if the name is free and preserves existing aliases. Documents without a count or a legacy recipient list contribute zero until synchronized.

- Type check, test (AOT & JIT), lint, and format check

`bun run typecheck && bun test && bun test --aot && bun run lint && bun run format:check`

- Check Telegram topics, scraper and notification recovery, concurrent subscriptions and SimpleX against disposable PostgreSQL and Redis containers (requires Docker)

`bun run test:integration`

- Check fresh migrations, a TypeORM-compatible upgrade fixture, sync and API responses against disposable PostgreSQL 16, Redis and Elasticsearch 8.16.4 containers (requires Docker)

`bun run test:migration`

- Inspect AOT checks and optimization hints

`bun run check:aot`
`bun run explain:aot`

- Start compiled apps (via PM2 or individually)

`pm2 start pm2.config.js`
`bun run start:server`
