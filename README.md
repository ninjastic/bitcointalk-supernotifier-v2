- Install the dependencies (requires [Bun 1.5+](https://bun.com))

`bun install`

- Copy the `.env.example` file to `.env`

- Configure PostgreSQL and Redis in `.env`. Set `ELASTIC_SEARCH_URL` for Elastic Sync and any features that query Elasticsearch.

- Deploy Postgres and Redis through Docker (using Docker Compose)

`docker compose up -d`

## Database migration

- For an empty database, run `bun run db:migrate`.
- For a database with all TypeORM migrations applied, run `bun run db:baseline` once, then `bun run db:migrate`.
- If the Drizzle baseline is already recorded, run only `bun run db:migrate`. Migrations preserve existing preferences, add the advanced match board name and install the notification outbox. The baseline command checks the legacy tables, columns and enum labels before writing the journal.

## Notification rollout

Stop the old checker and scraper, let queued Telegram jobs drain, and stop the old Telegram worker. Apply the database migrations before starting the new workers. Start the new Telegram worker before the checker so it can handle the new retry policy. Start the scraper and the other services with the same build.

The checker commits intended notifications to PostgreSQL together with the source status. It dispatches pending rows from `telegram_outbox` to BullMQ every second. Monitor the oldest pending row and failed jobs in `TelegramQueue`. Keep Redis persistent because it owns the jobs after dispatch. The upgrade carries forward recent unchecked topics and leaves historical topics alone.

Transient Telegram failures retry up to five total attempts with exponential delays and respect Telegram's rate limit. The queue keeps up to 10,000 failed jobs for seven days and up to 50,000 successful jobs for one day. BullMQ cleans these up as other jobs finish. A job with progress `sent` can retry bookkeeping using the stored message ID. A job with progress `sending` and an unconfirmed delivery error needs verification before any manual resend.

Before rollout, inspect historical `nuke_user` entries with invalid user IDs and correlate them with bursts of deletion versions. The migration leaves existing deletion records and notification history intact. For any previously skipped Elasticsearch records, run the bootstrap described below. It covers posts, versions and merits. Other pipelines resume their own saved cursors.

## Build and run

- Build all apps with Bun 1.5 AOT (shared runtime `.aot` artifacts in `dist/`)

`bun run build`

- Build standalone executables with the Bun runtime

`bun run build:standalone`

Both builds can coexist. PM2 and `bun run start:*` use the `.aot` files from `bun run build`. Run standalone executables directly, for example `./dist/apps/api/main`. Standalone SimpleX unpacks its native libraries into a temporary directory at startup.

To populate historical notification counts for `/meta`, run `bun run start:sync --bootstrap --exitAfter` with the continuous sync worker stopped. This reprocesses posts, versions and merits. Restart the worker for ongoing synchronization, including topics. Sync creates the `posts` alias for `posts_v3` if the name is free and preserves existing aliases. Documents without a count or a legacy recipient list contribute zero until synchronized.

- Type check, test (AOT & JIT), lint, and format check

`bun run typecheck && bun test && bun test --aot && bun run lint && bun run format:check`

- Check fresh migrations, a TypeORM-compatible upgrade fixture, scraper and notification recovery, concurrent subscriptions, sync and API responses against disposable PostgreSQL 16, Redis and Elasticsearch 8.16.4 containers (requires Docker)

`bun run test:migration`

- Inspect AOT checks and optimization hints

`bun run check:aot`
`bun run explain:aot`

- Start compiled apps (via PM2 or individually)

`pm2 start pm2.config.js`
`bun run start:server`
