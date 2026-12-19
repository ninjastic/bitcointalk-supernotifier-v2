CREATE TABLE "telegram_outbox" (
	"job_id" varchar PRIMARY KEY NOT NULL,
	"recipe" varchar NOT NULL,
	"payload" jsonb NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "topics" ADD COLUMN "notification_pending" boolean DEFAULT false NOT NULL;--> statement-breakpoint
-- Do not replay historical topics after an upgrade. Carry over in-flight work.
ALTER TABLE "topics" ALTER COLUMN "notification_pending" SET DEFAULT true;--> statement-breakpoint
UPDATE topics t SET notification_pending = true FROM posts p
WHERE t.post_id = p.post_id AND NOT p.checked AND NOT p.archive
AND p.date >= now() - interval '30 minutes';--> statement-breakpoint
CREATE INDEX "telegram_outbox_created_idx" ON "telegram_outbox" USING btree ("created_at");--> statement-breakpoint
CREATE INDEX "topics_pending_idx" ON "topics" USING btree ("topic_id") WHERE "topics"."notification_pending" = true;