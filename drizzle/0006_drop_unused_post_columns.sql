DROP INDEX IF EXISTS "IDX_6eac004702f2176fcddd7d4959";--> statement-breakpoint
DROP INDEX IF EXISTS "posts_updated_at_idx";--> statement-breakpoint
DROP INDEX IF EXISTS "posts_updated_at_idx2";--> statement-breakpoint
ALTER TABLE "merits" DROP COLUMN IF EXISTS "notified";--> statement-breakpoint
ALTER TABLE "merits" DROP COLUMN IF EXISTS "notified_to";--> statement-breakpoint
ALTER TABLE "modlog" DROP COLUMN IF EXISTS "notified";--> statement-breakpoint
ALTER TABLE "modlog" DROP COLUMN IF EXISTS "notified_to";--> statement-breakpoint
ALTER TABLE "posts" DROP COLUMN IF EXISTS "boards";--> statement-breakpoint
ALTER TABLE "posts" DROP COLUMN IF EXISTS "notified";--> statement-breakpoint
ALTER TABLE "posts" DROP COLUMN IF EXISTS "notified_to";--> statement-breakpoint
ALTER TABLE "posts_history" DROP COLUMN IF EXISTS "boards";--> statement-breakpoint
ALTER TABLE "posts_history" DROP COLUMN IF EXISTS "notified";--> statement-breakpoint
ALTER TABLE "posts_history" DROP COLUMN IF EXISTS "notified_to";--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "posts_updated_at_asc_post_id_asc" ON "posts" USING btree ("updated_at","post_id");