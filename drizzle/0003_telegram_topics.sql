CREATE TABLE "telegram_topics" (
	"telegram_id" bigint NOT NULL,
	"category" varchar NOT NULL,
	"message_thread_id" integer NOT NULL,
	CONSTRAINT "telegram_topics_telegram_id_category_pk" PRIMARY KEY("telegram_id","category")
);
--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "enable_topics" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "telegram_topics" ADD CONSTRAINT "telegram_topics_telegram_id_users_telegram_id_fk" FOREIGN KEY ("telegram_id") REFERENCES "public"."users"("telegram_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "telegram_topics_thread_idx" ON "telegram_topics" USING btree ("telegram_id","message_thread_id");