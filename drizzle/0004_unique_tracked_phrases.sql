-- Preserve the first subscription and its display spelling for each chat.
LOCK TABLE tracked_phrases IN SHARE ROW EXCLUSIVE MODE;
--> statement-breakpoint
WITH ranked AS (
  SELECT id, row_number() OVER (
    PARTITION BY telegram_id, lower(btrim(phrase))
    ORDER BY created_at, id
  ) AS position
  FROM tracked_phrases
)
DELETE FROM tracked_phrases WHERE id IN (SELECT id FROM ranked WHERE position > 1);
--> statement-breakpoint
CREATE UNIQUE INDEX "tracked_phrases_chat_phrase_unique" ON "tracked_phrases" USING btree ("telegram_id",md5(lower(btrim("phrase"))));
