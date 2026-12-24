ALTER TABLE "users" ADD COLUMN "post_length" integer DEFAULT 150 NOT NULL;
--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "min_tracked_board_posts" integer DEFAULT 1 NOT NULL;
--> statement-breakpoint
DO $$
DECLARE fk record;
BEGIN
  FOR fk IN SELECT conname FROM pg_constraint
    WHERE conrelid = 'tracked_topics_users'::regclass AND contype = 'f'
      AND confrelid = 'tracked_topics'::regclass
  LOOP
    EXECUTE format('ALTER TABLE tracked_topics_users DROP CONSTRAINT %I', fk.conname);
  END LOOP;
END $$;
--> statement-breakpoint
ALTER TABLE tracked_topics RENAME TO tracked_topics_legacy;
ALTER INDEX IF EXISTS tracked_topics_pkey RENAME TO tracked_topics_legacy_pkey;
CREATE TABLE tracked_topics (
  id uuid PRIMARY KEY DEFAULT uuid_generate_v4(),
  telegram_id bigint NOT NULL CONSTRAINT tracked_topics_telegram_id_users_telegram_id_fk REFERENCES users(telegram_id),
  topic_id integer NOT NULL,
  post_id integer NOT NULL CONSTRAINT tracked_topics_post_id_posts_post_id_fk REFERENCES posts(post_id) ON UPDATE CASCADE ON DELETE CASCADE,
  created_at timestamp NOT NULL DEFAULT now(),
  updated_at timestamp NOT NULL DEFAULT now()
);
INSERT INTO tracked_topics (telegram_id, topic_id, post_id, created_at, updated_at)
SELECT DISTINCT ON (u.telegram_id, old.topic_id)
  u.telegram_id, old.topic_id, old.post_id, old.created_at, old.updated_at
FROM tracked_topics_legacy old
CROSS JOIN LATERAL unnest(old.tracking) AS member(chat_id)
JOIN users u ON u.telegram_id = member.chat_id
ORDER BY u.telegram_id, old.topic_id, old.updated_at DESC, old.id;
DROP TABLE tracked_topics_legacy;
--> statement-breakpoint
ALTER TABLE ignored_topics RENAME TO ignored_topics_legacy;
ALTER INDEX IF EXISTS ignored_topics_pkey RENAME TO ignored_topics_legacy_pkey;
CREATE TABLE ignored_topics (
  id uuid PRIMARY KEY DEFAULT uuid_generate_v4(),
  telegram_id bigint NOT NULL CONSTRAINT ignored_topics_telegram_id_users_telegram_id_fk REFERENCES users(telegram_id),
  topic_id integer NOT NULL,
  post_id integer NOT NULL CONSTRAINT ignored_topics_post_id_posts_post_id_fk REFERENCES posts(post_id) ON UPDATE CASCADE ON DELETE CASCADE,
  created_at timestamp NOT NULL DEFAULT now(),
  updated_at timestamp NOT NULL DEFAULT now()
);
INSERT INTO ignored_topics (telegram_id, topic_id, post_id, created_at, updated_at)
SELECT DISTINCT ON (u.telegram_id, old.topic_id)
  u.telegram_id, old.topic_id, old.post_id, old.created_at, old.updated_at
FROM ignored_topics_legacy old
CROSS JOIN LATERAL unnest(old.ignoring) AS member(chat_id)
JOIN users u ON u.telegram_id = member.chat_id
ORDER BY u.telegram_id, old.topic_id, old.updated_at DESC, old.id;
DROP TABLE ignored_topics_legacy;
--> statement-breakpoint
ALTER TABLE ignored_users RENAME TO ignored_users_legacy;
ALTER INDEX IF EXISTS ignored_users_pkey RENAME TO ignored_users_legacy_pkey;
CREATE TABLE ignored_users (
  id uuid PRIMARY KEY DEFAULT uuid_generate_v4(),
  telegram_id bigint NOT NULL CONSTRAINT ignored_users_telegram_id_users_telegram_id_fk REFERENCES users(telegram_id),
  username varchar NOT NULL,
  created_at timestamp NOT NULL DEFAULT now(),
  updated_at timestamp NOT NULL DEFAULT now()
);
INSERT INTO ignored_users (telegram_id, username, created_at, updated_at)
SELECT DISTINCT ON (u.telegram_id, lower(btrim(old.username)))
  u.telegram_id, btrim(old.username), old.created_at, old.updated_at
FROM ignored_users_legacy old
CROSS JOIN LATERAL unnest(old.ignoring) AS member(chat_id)
JOIN users u ON u.telegram_id = member.chat_id
ORDER BY u.telegram_id, lower(btrim(old.username)), old.updated_at DESC, old.id;
DROP TABLE ignored_users_legacy;
--> statement-breakpoint
CREATE UNIQUE INDEX "ignored_topics_telegram_id_topic_id_idx" ON "ignored_topics" USING btree ("telegram_id","topic_id");
--> statement-breakpoint
CREATE INDEX "ignored_topics_topic_id_idx" ON "ignored_topics" USING btree ("topic_id");
--> statement-breakpoint
CREATE UNIQUE INDEX "tracked_topics_telegram_id_topic_id_idx" ON "tracked_topics" USING btree ("telegram_id","topic_id");
--> statement-breakpoint
CREATE INDEX "tracked_topics_topic_id_idx" ON "tracked_topics" USING btree ("topic_id");
--> statement-breakpoint
CREATE UNIQUE INDEX "ignored_users_telegram_id_username_idx" ON "ignored_users" USING btree ("telegram_id",lower(btrim("username")));
--> statement-breakpoint
DELETE FROM tracked_topics_users a WHERE NOT EXISTS (
  SELECT 1 FROM tracked_topics t
  WHERE t.telegram_id = a.telegram_id AND t.topic_id = a.tracked_topic_id
);
--> statement-breakpoint
ALTER TABLE "tracked_topics_users" ADD CONSTRAINT "tracked_topics_users_tracked_topic_fk" FOREIGN KEY ("telegram_id","tracked_topic_id") REFERENCES "public"."tracked_topics"("telegram_id","topic_id") ON DELETE cascade ON UPDATE no action;
