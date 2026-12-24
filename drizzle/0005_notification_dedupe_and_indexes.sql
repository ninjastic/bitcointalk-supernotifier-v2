DROP TABLE IF EXISTS "addresses" CASCADE;--> statement-breakpoint
DROP FUNCTION IF EXISTS public.array_lowercase(character varying[]);--> statement-breakpoint
DROP INDEX IF EXISTS "notifications_type_telegram_id_idx";--> statement-breakpoint
DROP INDEX IF EXISTS "notifications_type_telegram_author_idx";--> statement-breakpoint
DROP INDEX IF EXISTS "notifications_type_telegram_board_id_idx";--> statement-breakpoint
DROP INDEX IF EXISTS "notifications_type_telegram_phrase_idx";--> statement-breakpoint
DROP INDEX IF EXISTS "notifications_type_telegram_post_id_idx";--> statement-breakpoint
DROP INDEX IF EXISTS "notifications_type_telegram_topic_id_idx";--> statement-breakpoint
DROP INDEX IF EXISTS "IDX_0d990460476440ed5e71cd5d7c";--> statement-breakpoint
DROP INDEX IF EXISTS "posts_versions_active_content_idx";--> statement-breakpoint
DROP INDEX IF EXISTS "posts_versions_new_title_idx";--> statement-breakpoint
ALTER TABLE "advanced_match_boards" DROP COLUMN IF EXISTS "name";--> statement-breakpoint
ALTER TABLE "users" DROP COLUMN IF EXISTS "language";--> statement-breakpoint
ALTER TABLE "users" DROP COLUMN IF EXISTS "enable_legacy_notifications";--> statement-breakpoint
ALTER TABLE "merits" ALTER COLUMN "notified_to" SET DEFAULT '{}';--> statement-breakpoint
ALTER TABLE "modlog" ALTER COLUMN "notified_to" SET DEFAULT '{}';--> statement-breakpoint
ALTER TABLE "posts" ALTER COLUMN "notified_to" SET DEFAULT '{}';--> statement-breakpoint
ALTER TABLE "posts_history" ALTER COLUMN "notified_to" SET DEFAULT '{}';--> statement-breakpoint
ALTER TABLE "notifications" ADD COLUMN "dedupe_key" varchar;--> statement-breakpoint
WITH recent AS (
  SELECT id,
    CASE
      WHEN type = 'merit' AND metadata ? 'merit_id'
        THEN 'merit-' || telegram_id::text || '-' || (metadata->>'merit_id')
      WHEN type IN (
        'post_mention', 'tracked_topic', 'tracked_board',
        'tracked_user', 'tracked_phrase', 'advanced_match',
        'auto_track_topic_request'
      ) AND metadata ? 'post_id'
        THEN 'post-' || telegram_id::text || '-' || (metadata->>'post_id')
      ELSE NULL
    END AS computed_key,
    created_at
  FROM notifications
  WHERE created_at >= now() - interval '14 days'
),
ranked AS (
  SELECT id, computed_key,
    row_number() OVER (PARTITION BY computed_key ORDER BY created_at, id) AS rn
  FROM recent
  WHERE computed_key IS NOT NULL
)
UPDATE notifications n
SET dedupe_key = r.computed_key
FROM ranked r
WHERE n.id = r.id AND r.rn = 1;--> statement-breakpoint
ALTER TABLE "posts_versions" ADD COLUMN "checked" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "posts_versions" ALTER COLUMN "checked" SET DEFAULT false;--> statement-breakpoint
LOCK TABLE "tracked_topics_users" IN SHARE ROW EXCLUSIVE MODE;--> statement-breakpoint
WITH ranked AS (
  SELECT id, row_number() OVER (
    PARTITION BY telegram_id, tracked_topic_id, lower(btrim(username))
    ORDER BY created_at, id
  ) AS position
  FROM tracked_topics_users
)
DELETE FROM tracked_topics_users WHERE id IN (SELECT id FROM ranked WHERE position > 1);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "merits_unchecked_idx" ON "merits" USING btree ("date") WHERE "merits"."checked" = false;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "merits_updated_at_id_idx" ON "merits" USING btree ("updated_at","id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "modlog_updated_at_id_idx" ON "modlog" USING btree ("updated_at","id");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "notifications_dedupe_key_idx" ON "notifications" USING btree ("dedupe_key") WHERE "notifications"."dedupe_key" IS NOT NULL;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "notifications_telegram_id_idx" ON "notifications" USING btree ("telegram_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "notifications_type_idx" ON "notifications" USING btree ("type");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "posts_versions_post_id_created_at_idx" ON "posts_versions" USING btree ("post_id","created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "posts_versions_unchecked_idx" ON "posts_versions" USING btree ("id") WHERE "posts_versions"."checked" = false AND "posts_versions"."deleted" = false AND "posts_versions"."new_content" IS NOT NULL;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "posts_versions_updated_at_id_idx" ON "posts_versions" USING btree ("updated_at","id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "topics_updated_at_topic_id_idx" ON "topics" USING btree ("updated_at","topic_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "topics_post_id_idx" ON "topics" USING btree ("post_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "tracked_boards_telegram_id_idx" ON "tracked_boards" USING btree ("telegram_id");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "tracked_topics_users_chat_topic_user_unique" ON "tracked_topics_users" USING btree ("telegram_id","tracked_topic_id",lower(btrim("username")));--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "notification_apikeys_telegram_id_idx" ON "notification_apikeys" USING btree ("telegram_id");
