ALTER TABLE "topics" ALTER COLUMN "notification_pending" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "merits" ADD COLUMN "imported" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "modlog" ADD COLUMN "alert_since" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "post_mention_inputs" ADD COLUMN "body_hash" varchar;--> statement-breakpoint
ALTER TABLE "post_mention_inputs" ADD COLUMN "initial" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "post_mention_inputs" ADD COLUMN "telegram_pending" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "post_mention_inputs" ADD COLUMN "simplex_pending" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "post_mention_inputs" ADD COLUMN "expires_at" timestamp with time zone;--> statement-breakpoint
CREATE INDEX "merits_post_id_idx" ON "merits" USING btree ("post_id");--> statement-breakpoint
CREATE INDEX "modlog_created_at_idx" ON "modlog" USING btree ("created_at");--> statement-breakpoint
CREATE INDEX "mention_input_expiry" ON "post_mention_inputs" USING btree ("expires_at");