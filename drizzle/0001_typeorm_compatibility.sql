-- TypeORM installations skip the baseline, which already includes both columns.
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "enable_legacy_notifications" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "advanced_match_boards" ADD COLUMN IF NOT EXISTS "name" varchar;
