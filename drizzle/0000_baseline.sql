CREATE EXTENSION IF NOT EXISTS "uuid-ossp";--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.array_lowercase(character varying[])
RETURNS character varying[]
LANGUAGE sql
IMMUTABLE
AS $function$
  SELECT array_agg(q.author) FROM (
    SELECT lower(unnest($1))::varchar AS author
  ) AS q;
$function$;--> statement-breakpoint
DO $$ BEGIN
  CREATE TYPE public.merit_key AS (
    "date" timestamp without time zone,
    amount integer,
    post_id integer,
    sender_uid integer
  );
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
CREATE TYPE "public"."notification_type" AS ENUM('post_mention', 'merit', 'tracked_topic', 'tracked_board', 'tracked_user', 'tracked_phrase', 'auto_track_topic_request', 'remove_topic', 'advanced_match', 'sig_ban', 'sig_ban_removed');--> statement-breakpoint
CREATE TABLE "advanced_match_authors" (
	"id" uuid PRIMARY KEY DEFAULT uuid_generate_v4() NOT NULL,
	"advanced_match_id" uuid NOT NULL,
	"author" varchar NOT NULL
);
--> statement-breakpoint
CREATE TABLE "advanced_match_boards" (
	"id" uuid PRIMARY KEY DEFAULT uuid_generate_v4() NOT NULL,
	"advanced_match_id" uuid NOT NULL,
	"board_id" integer NOT NULL,
	"name" varchar
);
--> statement-breakpoint
CREATE TABLE "advanced_match_topics" (
	"id" uuid PRIMARY KEY DEFAULT uuid_generate_v4() NOT NULL,
	"advanced_match_id" uuid NOT NULL,
	"topic_id" integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE "advanced_matches" (
	"id" uuid PRIMARY KEY DEFAULT uuid_generate_v4() NOT NULL,
	"telegram_id" bigint NOT NULL,
	"name" varchar,
	"title_regex" varchar,
	"content_regex" varchar,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	"only_topics" boolean DEFAULT false NOT NULL
);
--> statement-breakpoint
CREATE TABLE "merits" (
	"id" uuid PRIMARY KEY DEFAULT uuid_generate_v4() NOT NULL,
	"amount" integer NOT NULL,
	"sender" varchar NOT NULL,
	"sender_uid" integer NOT NULL,
	"receiver" varchar NOT NULL,
	"receiver_uid" integer NOT NULL,
	"date" timestamp with time zone NOT NULL,
	"post_id" integer NOT NULL,
	"topic_id" integer NOT NULL,
	"notified" boolean DEFAULT false NOT NULL,
	"notified_to" bigint[] NOT NULL,
	"checked" boolean DEFAULT false NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "modlog" (
	"id" uuid PRIMARY KEY DEFAULT uuid_generate_v4() NOT NULL,
	"type" varchar NOT NULL,
	"topic_id" integer,
	"user_id" integer NOT NULL,
	"title" varchar,
	"notified" boolean DEFAULT false NOT NULL,
	"notified_to" bigint[] NOT NULL,
	"checked" boolean DEFAULT false NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	"post_id" integer
);
--> statement-breakpoint
CREATE TABLE "modlog_scrape_state" (
	"id" integer PRIMARY KEY NOT NULL,
	"fingerprints" jsonb NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "notifications" (
	"id" uuid PRIMARY KEY DEFAULT uuid_generate_v4() NOT NULL,
	"telegram_id" bigint NOT NULL,
	"type" "notification_type" NOT NULL,
	"metadata" jsonb NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "addresses" (
	"id" uuid PRIMARY KEY DEFAULT uuid_generate_v4() NOT NULL,
	"coin" varchar NOT NULL,
	"address" varchar NOT NULL,
	"posts_id" integer[] NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	"authors" varchar[],
	"authors_uid" integer[]
);
--> statement-breakpoint
CREATE TABLE "boards" (
	"id" uuid PRIMARY KEY DEFAULT uuid_generate_v4() NOT NULL,
	"board_id" integer NOT NULL,
	"name" varchar NOT NULL,
	"parent_id" integer,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "posts" (
	"id" uuid PRIMARY KEY DEFAULT uuid_generate_v4() NOT NULL,
	"post_id" integer NOT NULL,
	"topic_id" integer NOT NULL,
	"title" varchar NOT NULL,
	"author" varchar NOT NULL,
	"author_uid" integer NOT NULL,
	"content" varchar NOT NULL,
	"date" timestamp with time zone NOT NULL,
	"boards" varchar[] NOT NULL,
	"notified" boolean DEFAULT false NOT NULL,
	"notified_to" bigint[] NOT NULL,
	"checked" boolean DEFAULT false NOT NULL,
	"archive" boolean DEFAULT false,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	"board_id" integer
);
--> statement-breakpoint
CREATE TABLE "posts_addresses" (
	"id" uuid PRIMARY KEY DEFAULT uuid_generate_v4() NOT NULL,
	"address" varchar NOT NULL,
	"coin" varchar NOT NULL,
	"post_id" integer NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "posts_history" (
	"id" uuid PRIMARY KEY DEFAULT uuid_generate_v4() NOT NULL,
	"post_id" integer NOT NULL,
	"title" varchar NOT NULL,
	"content" varchar NOT NULL,
	"boards" varchar[] NOT NULL,
	"date" timestamp with time zone NOT NULL,
	"version" integer NOT NULL,
	"notified" boolean DEFAULT false NOT NULL,
	"notified_to" bigint[] NOT NULL,
	"checked" boolean DEFAULT false NOT NULL,
	"deleted" boolean DEFAULT false NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	"board_id" integer
);
--> statement-breakpoint
CREATE TABLE "posts_missing" (
	"id" integer PRIMARY KEY NOT NULL,
	"verified_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "posts_versions" (
	"id" uuid PRIMARY KEY DEFAULT uuid_generate_v4() NOT NULL,
	"post_id" integer NOT NULL,
	"new_title" varchar,
	"new_content" varchar,
	"edit_date" timestamp with time zone,
	"deleted" boolean DEFAULT false NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "topics" (
	"id" uuid PRIMARY KEY DEFAULT uuid_generate_v4() NOT NULL,
	"topic_id" integer NOT NULL,
	"post_id" integer NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "topics_missing" (
	"id" integer PRIMARY KEY NOT NULL,
	"verified_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "ignored_boards" (
	"id" uuid PRIMARY KEY DEFAULT uuid_generate_v4() NOT NULL,
	"telegram_id" bigint NOT NULL,
	"board_id" integer NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "ignored_topics" (
	"id" uuid PRIMARY KEY DEFAULT uuid_generate_v4() NOT NULL,
	"topic_id" integer NOT NULL,
	"post_id" integer NOT NULL,
	"ignoring" bigint[] NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "tracked_boards" (
	"id" uuid PRIMARY KEY DEFAULT uuid_generate_v4() NOT NULL,
	"board_id" integer NOT NULL,
	"telegram_id" bigint NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "tracked_phrases" (
	"id" uuid PRIMARY KEY DEFAULT uuid_generate_v4() NOT NULL,
	"phrase" varchar NOT NULL,
	"telegram_id" bigint NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "tracked_topics" (
	"id" uuid PRIMARY KEY DEFAULT uuid_generate_v4() NOT NULL,
	"topic_id" integer NOT NULL,
	"post_id" integer NOT NULL,
	"tracking" bigint[] NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "tracked_topics_users" (
	"id" uuid PRIMARY KEY DEFAULT uuid_generate_v4() NOT NULL,
	"tracked_topic_id" integer NOT NULL,
	"telegram_id" bigint NOT NULL,
	"username" varchar NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "tracked_users" (
	"id" uuid PRIMARY KEY DEFAULT uuid_generate_v4() NOT NULL,
	"telegram_id" bigint NOT NULL,
	"username" varchar NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	"only_topics" boolean DEFAULT false NOT NULL
);
--> statement-breakpoint
CREATE TABLE "ignored_users" (
	"id" uuid PRIMARY KEY DEFAULT uuid_generate_v4() NOT NULL,
	"username" varchar NOT NULL,
	"ignoring" bigint[] NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "notification_apikeys" (
	"id" uuid PRIMARY KEY DEFAULT uuid_generate_v4() NOT NULL,
	"api_key" varchar NOT NULL,
	"telegram_id" bigint NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "users" (
	"id" uuid PRIMARY KEY DEFAULT uuid_generate_v4() NOT NULL,
	"user_id" integer,
	"username" varchar,
	"alternative_usernames" varchar[] NOT NULL,
	"language" varchar DEFAULT 'en' NOT NULL,
	"telegram_id" bigint NOT NULL,
	"enable_mentions" boolean NOT NULL,
	"enable_merits" boolean NOT NULL,
	"blocked" boolean DEFAULT false NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	"enable_modlogs" boolean DEFAULT false NOT NULL,
	"is_group" boolean DEFAULT false NOT NULL,
	"enable_auto_track_topics" boolean DEFAULT false NOT NULL,
	"enable_only_direct_mentions" boolean DEFAULT false NOT NULL,
	"enable_ignore_nested_quotes" boolean DEFAULT false NOT NULL,
	"enable_legacy_notifications" boolean DEFAULT false NOT NULL,
	"enable_new_notifications" boolean DEFAULT false NOT NULL
);
--> statement-breakpoint
CREATE INDEX "am_authors_match_id_idx" ON "advanced_match_authors" USING btree ("advanced_match_id");--> statement-breakpoint
CREATE INDEX "am_boards_match_id_idx" ON "advanced_match_boards" USING btree ("advanced_match_id");--> statement-breakpoint
CREATE INDEX "am_topics_match_id_idx" ON "advanced_match_topics" USING btree ("advanced_match_id");--> statement-breakpoint
CREATE INDEX "advanced_matches_telegram_id_idx" ON "advanced_matches" USING btree ("telegram_id");--> statement-breakpoint
CREATE UNIQUE INDEX "merits_idx_date_amount_post_id_sender_uid" ON "merits" USING btree ("date","amount","post_id","sender_uid");--> statement-breakpoint
CREATE INDEX "modlog_type_checked_created_at_idx" ON "modlog" USING btree ("type","checked","created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "modlog_type_user_id_idx" ON "modlog" USING btree ("type","user_id");--> statement-breakpoint
CREATE INDEX "notifications_type_telegram_id_idx" ON "notifications" USING btree ("type","telegram_id");--> statement-breakpoint
CREATE INDEX "notifications_type_telegram_author_idx" ON "notifications" USING btree ("type","telegram_id",(("metadata" ->> 'author'::text)));--> statement-breakpoint
CREATE INDEX "notifications_type_telegram_board_id_idx" ON "notifications" USING btree ("type","telegram_id",(("metadata" ->> 'board_id'::text)));--> statement-breakpoint
CREATE INDEX "notifications_type_telegram_phrase_idx" ON "notifications" USING btree ("type","telegram_id",(("metadata" ->> 'phrase'::text)));--> statement-breakpoint
CREATE INDEX "notifications_type_telegram_post_id_idx" ON "notifications" USING btree ("type","telegram_id",(("metadata" ->> 'post_id'::text)));--> statement-breakpoint
CREATE INDEX "notifications_type_telegram_topic_id_idx" ON "notifications" USING btree ("type","telegram_id",(("metadata" ->> 'topic_id'::text)));--> statement-breakpoint
CREATE UNIQUE INDEX "UQ_69b31ba33682e27f43b4754126a" ON "addresses" USING btree ("address");--> statement-breakpoint
CREATE INDEX "addresses_authors_idx" ON "addresses" USING gin (array_lowercase("authors"));--> statement-breakpoint
CREATE INDEX "addresses_authors_uid_idx" ON "addresses" USING gin ("authors_uid");--> statement-breakpoint
CREATE INDEX "addresses_posts_id_idx" ON "addresses" USING gin ("posts_id");--> statement-breakpoint
CREATE INDEX "addresses_updated_at_idx" ON "addresses" USING btree ("updated_at");--> statement-breakpoint
CREATE UNIQUE INDEX "UQ_82bb5f65adefd484a93936c130e" ON "boards" USING btree ("board_id");--> statement-breakpoint
CREATE UNIQUE INDEX "UQ_e55cc433639d0e21c3dbf637bce" ON "posts" USING btree ("post_id");--> statement-breakpoint
CREATE INDEX "IDX_34720d240a6956e2d3b91f93a8" ON "posts" USING btree ("topic_id");--> statement-breakpoint
CREATE INDEX "IDX_ee681dfe74e0047414b0f1c20c" ON "posts" USING btree ("author_uid");--> statement-breakpoint
CREATE INDEX "posts_author_idx" ON "posts" USING btree (lower(("author")::text));--> statement-breakpoint
CREATE INDEX "posts_checked_archive_idx" ON "posts" USING btree ("checked","archive") WHERE "posts"."checked" = false AND "posts"."archive" = false;--> statement-breakpoint
CREATE INDEX "posts_date_idx" ON "posts" USING btree ("date");--> statement-breakpoint
CREATE INDEX "posts_updated_at_idx" ON "posts" USING btree ("updated_at");--> statement-breakpoint
CREATE UNIQUE INDEX "posts_addresses_address_post_id_idx" ON "posts_addresses" USING btree ("address","post_id");--> statement-breakpoint
CREATE INDEX "posts_addresses_post_id_idx" ON "posts_addresses" USING btree ("post_id");--> statement-breakpoint
CREATE INDEX "posts_addresses_updated_at_idx" ON "posts_addresses" USING btree ("updated_at");--> statement-breakpoint
CREATE INDEX "IDX_5f122e101c90fcb384de9f0bc3" ON "posts_history" USING btree ("checked");--> statement-breakpoint
CREATE INDEX "IDX_6d804a17f82643b617ded6df5f" ON "posts_history" USING btree ("post_id");--> statement-breakpoint
CREATE INDEX "IDX_6eac004702f2176fcddd7d4959" ON "posts_history" USING btree ("notified_to");--> statement-breakpoint
CREATE INDEX "IDX_af72cd1092e4b420889d2ea48e" ON "posts_history" USING btree ("date");--> statement-breakpoint
CREATE INDEX "IDX_0d990460476440ed5e71cd5d7c" ON "posts_versions" USING btree ("post_id","edit_date","created_at");--> statement-breakpoint
CREATE INDEX "posts_versions_active_content_idx" ON "posts_versions" USING btree ("post_id") WHERE "posts_versions"."deleted" = false AND "posts_versions"."new_content" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "posts_versions_new_title_idx" ON "posts_versions" USING btree ("new_title");--> statement-breakpoint
CREATE INDEX "posts_versions_post_id_deleted_idx" ON "posts_versions" USING btree ("post_id","deleted");--> statement-breakpoint
CREATE UNIQUE INDEX "UQ_9162cacd23580d0fce1f7c6bbe0" ON "topics" USING btree ("topic_id");--> statement-breakpoint
CREATE UNIQUE INDEX "IDX_bb84a5972a200ff7cd10dad750" ON "ignored_boards" USING btree ("telegram_id","board_id");--> statement-breakpoint
CREATE UNIQUE INDEX "UQ_6860d28700870a89f3a8736ecad" ON "ignored_topics" USING btree ("topic_id");--> statement-breakpoint
CREATE UNIQUE INDEX "UQ_a21062042bdab5862783d4a66d2" ON "ignored_topics" USING btree ("post_id");--> statement-breakpoint
CREATE UNIQUE INDEX "IDX_7da7625fd78ae286b228743fdd" ON "tracked_boards" USING btree ("board_id","telegram_id");--> statement-breakpoint
CREATE INDEX "tracked_phrases_telegram_id_idx" ON "tracked_phrases" USING btree ("telegram_id");--> statement-breakpoint
CREATE UNIQUE INDEX "UQ_4d28d2ee301ed01ebc2da4098ff" ON "tracked_topics" USING btree ("post_id");--> statement-breakpoint
CREATE UNIQUE INDEX "UQ_672a00b07b4ee28ea800ba848a1" ON "tracked_topics" USING btree ("topic_id");--> statement-breakpoint
CREATE INDEX "tracked_topics_users_telegram_id_idx" ON "tracked_topics_users" USING btree ("telegram_id");--> statement-breakpoint
CREATE INDEX "tracked_topics_users_tracked_topic_id_idx" ON "tracked_topics_users" USING btree ("tracked_topic_id");--> statement-breakpoint
CREATE UNIQUE INDEX "IDX_fca84097a5baa3684ef923f918" ON "tracked_users" USING btree ("telegram_id","username");--> statement-breakpoint
CREATE UNIQUE INDEX "UQ_70edff289c63c3549dec7350afa" ON "ignored_users" USING btree ("username");--> statement-breakpoint
CREATE UNIQUE INDEX "UQ_5f5285dad94e5c4bfd84c138eb0" ON "notification_apikeys" USING btree ("api_key");--> statement-breakpoint
CREATE UNIQUE INDEX "uq_telegram_id" ON "users" USING btree ("telegram_id");--> statement-breakpoint
ALTER TABLE "advanced_match_authors" ADD CONSTRAINT "advanced_match_authors_advanced_match_id_advanced_matches_id_fk" FOREIGN KEY ("advanced_match_id") REFERENCES "public"."advanced_matches"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "advanced_match_boards" ADD CONSTRAINT "advanced_match_boards_advanced_match_id_advanced_matches_id_fk" FOREIGN KEY ("advanced_match_id") REFERENCES "public"."advanced_matches"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "advanced_match_boards" ADD CONSTRAINT "advanced_match_boards_board_id_boards_board_id_fk" FOREIGN KEY ("board_id") REFERENCES "public"."boards"("board_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "advanced_match_topics" ADD CONSTRAINT "advanced_match_topics_advanced_match_id_advanced_matches_id_fk" FOREIGN KEY ("advanced_match_id") REFERENCES "public"."advanced_matches"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "advanced_match_topics" ADD CONSTRAINT "advanced_match_topics_topic_id_topics_topic_id_fk" FOREIGN KEY ("topic_id") REFERENCES "public"."topics"("topic_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "advanced_matches" ADD CONSTRAINT "advanced_matches_telegram_id_users_telegram_id_fk" FOREIGN KEY ("telegram_id") REFERENCES "public"."users"("telegram_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "merits" ADD CONSTRAINT "merits_post_id_posts_post_id_fk" FOREIGN KEY ("post_id") REFERENCES "public"."posts"("post_id") ON DELETE cascade ON UPDATE cascade;--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_telegram_id_users_telegram_id_fk" FOREIGN KEY ("telegram_id") REFERENCES "public"."users"("telegram_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "posts_addresses" ADD CONSTRAINT "posts_addresses_post_id_posts_post_id_fk" FOREIGN KEY ("post_id") REFERENCES "public"."posts"("post_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "posts_history" ADD CONSTRAINT "posts_history_post_id_posts_post_id_fk" FOREIGN KEY ("post_id") REFERENCES "public"."posts"("post_id") ON DELETE cascade ON UPDATE cascade;--> statement-breakpoint
ALTER TABLE "posts_versions" ADD CONSTRAINT "posts_versions_post_id_posts_post_id_fk" FOREIGN KEY ("post_id") REFERENCES "public"."posts"("post_id") ON DELETE cascade ON UPDATE cascade;--> statement-breakpoint
ALTER TABLE "topics" ADD CONSTRAINT "topics_post_id_posts_post_id_fk" FOREIGN KEY ("post_id") REFERENCES "public"."posts"("post_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ignored_boards" ADD CONSTRAINT "ignored_boards_telegram_id_users_telegram_id_fk" FOREIGN KEY ("telegram_id") REFERENCES "public"."users"("telegram_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ignored_boards" ADD CONSTRAINT "ignored_boards_board_id_boards_board_id_fk" FOREIGN KEY ("board_id") REFERENCES "public"."boards"("board_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ignored_topics" ADD CONSTRAINT "ignored_topics_post_id_posts_post_id_fk" FOREIGN KEY ("post_id") REFERENCES "public"."posts"("post_id") ON DELETE cascade ON UPDATE cascade;--> statement-breakpoint
ALTER TABLE "tracked_boards" ADD CONSTRAINT "tracked_boards_board_id_boards_board_id_fk" FOREIGN KEY ("board_id") REFERENCES "public"."boards"("board_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tracked_boards" ADD CONSTRAINT "tracked_boards_telegram_id_users_telegram_id_fk" FOREIGN KEY ("telegram_id") REFERENCES "public"."users"("telegram_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tracked_phrases" ADD CONSTRAINT "tracked_phrases_telegram_id_users_telegram_id_fk" FOREIGN KEY ("telegram_id") REFERENCES "public"."users"("telegram_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tracked_topics" ADD CONSTRAINT "tracked_topics_post_id_posts_post_id_fk" FOREIGN KEY ("post_id") REFERENCES "public"."posts"("post_id") ON DELETE cascade ON UPDATE cascade;--> statement-breakpoint
ALTER TABLE "tracked_topics_users" ADD CONSTRAINT "tracked_topics_users_tracked_topic_id_tracked_topics_topic_id_fk" FOREIGN KEY ("tracked_topic_id") REFERENCES "public"."tracked_topics"("topic_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tracked_topics_users" ADD CONSTRAINT "tracked_topics_users_telegram_id_users_telegram_id_fk" FOREIGN KEY ("telegram_id") REFERENCES "public"."users"("telegram_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tracked_users" ADD CONSTRAINT "tracked_users_telegram_id_users_telegram_id_fk" FOREIGN KEY ("telegram_id") REFERENCES "public"."users"("telegram_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notification_apikeys" ADD CONSTRAINT "notification_apikeys_telegram_id_users_telegram_id_fk" FOREIGN KEY ("telegram_id") REFERENCES "public"."users"("telegram_id") ON DELETE no action ON UPDATE no action;
