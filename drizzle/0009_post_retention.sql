CREATE TABLE "post_archives" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"post_id" integer NOT NULL,
	"title" varchar,
	"content" varchar,
	"source" varchar NOT NULL,
	"archived_at" timestamp with time zone NOT NULL,
	"edit_date" timestamp with time zone,
	"content_hash" varchar NOT NULL,
	"legacy_edit_numbers" integer[] DEFAULT '{}' NOT NULL,
	CONSTRAINT "archive_source" CHECK ("post_archives"."source" IN ('system','user'))
);
--> statement-breakpoint
CREATE TABLE "post_capture_requests" (
	"id" uuid PRIMARY KEY NOT NULL,
	"post_id" integer NOT NULL,
	"account" varchar NOT NULL,
	"requested_at" timestamp with time zone DEFAULT now() NOT NULL,
	"status" varchar DEFAULT 'pending' NOT NULL,
	"archive_id" uuid,
	"verified_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "post_import_ledger" (
	"post_id" integer PRIMARY KEY NOT NULL,
	"dirty" boolean DEFAULT true NOT NULL,
	"problem" varchar,
	"receipts" jsonb
);
--> statement-breakpoint
CREATE TABLE "post_import_state" (
	"id" integer PRIMARY KEY NOT NULL,
	"cursor" integer DEFAULT 0 NOT NULL,
	"scanned" boolean DEFAULT false NOT NULL,
	"reconciled_indices" varchar,
	"closed_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "post_mention_inputs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"post_id" integer NOT NULL,
	"new_title" varchar NOT NULL,
	"new_content" varchar NOT NULL,
	"trigger" varchar NOT NULL,
	"created_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "post_search_pending" (
	"post_id" integer PRIMARY KEY NOT NULL,
	"revision" integer NOT NULL,
	"retry_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "posts_latest" (
	"post_id" integer PRIMARY KEY NOT NULL,
	"title" varchar,
	"content" varchar,
	CONSTRAINT "latest_has_override" CHECK ("posts_latest"."title" IS NOT NULL OR "posts_latest"."content" IS NOT NULL)
);
--> statement-breakpoint
ALTER TABLE "posts" ADD COLUMN "last_seen_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "posts" ADD COLUMN "last_seen_key" varchar;--> statement-breakpoint
ALTER TABLE "posts" ADD COLUMN "last_edit_date" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "posts" ADD COLUMN "deleted_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "posts" ADD COLUMN "search_revision" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "post_archives" ADD CONSTRAINT "post_archives_post_id_posts_post_id_fk" FOREIGN KEY ("post_id") REFERENCES "public"."posts"("post_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "post_capture_requests" ADD CONSTRAINT "post_capture_requests_post_id_posts_post_id_fk" FOREIGN KEY ("post_id") REFERENCES "public"."posts"("post_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "post_capture_requests" ADD CONSTRAINT "post_capture_requests_archive_id_post_archives_id_fk" FOREIGN KEY ("archive_id") REFERENCES "public"."post_archives"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "post_mention_inputs" ADD CONSTRAINT "post_mention_inputs_post_id_posts_post_id_fk" FOREIGN KEY ("post_id") REFERENCES "public"."posts"("post_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "post_search_pending" ADD CONSTRAINT "post_search_pending_post_id_posts_post_id_fk" FOREIGN KEY ("post_id") REFERENCES "public"."posts"("post_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "posts_latest" ADD CONSTRAINT "posts_latest_post_id_posts_post_id_fk" FOREIGN KEY ("post_id") REFERENCES "public"."posts"("post_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "archive_post_hash" ON "post_archives" USING btree ("post_id","content_hash");--> statement-breakpoint
CREATE INDEX "capture_by_account" ON "post_capture_requests" USING btree ("account","requested_at");--> statement-breakpoint
CREATE INDEX "capture_expiry" ON "post_capture_requests" USING btree ("requested_at");--> statement-breakpoint
CREATE INDEX "capture_by_post" ON "post_capture_requests" USING btree ("post_id","requested_at");--> statement-breakpoint
CREATE INDEX "capture_pending" ON "post_capture_requests" USING btree ("requested_at") WHERE "post_capture_requests"."status" = 'pending';--> statement-breakpoint
CREATE INDEX "import_dirty" ON "post_import_ledger" USING btree ("post_id") WHERE "post_import_ledger"."dirty";--> statement-breakpoint
CREATE INDEX "mention_input_age" ON "post_mention_inputs" USING btree ("created_at","id");--> statement-breakpoint
CREATE INDEX "mention_input_post" ON "post_mention_inputs" USING btree ("post_id");--> statement-breakpoint
CREATE INDEX "search_pending_age" ON "post_search_pending" USING btree ("retry_at","post_id");