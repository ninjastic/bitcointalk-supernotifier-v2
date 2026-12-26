-- Triggers also cover old workers during a rolling upgrade.
INSERT INTO post_import_state (id) VALUES (1);
--> statement-breakpoint
CREATE FUNCTION protect_post_original() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (OLD.post_id, OLD.topic_id, OLD.title, OLD.content, OLD.author, OLD.author_uid, OLD.date, OLD.created_at, OLD.board_id, OLD.archive)
    IS DISTINCT FROM
     (NEW.post_id, NEW.topic_id, NEW.title, NEW.content, NEW.author, NEW.author_uid, NEW.date, NEW.created_at, NEW.board_id, NEW.archive) THEN
    RAISE EXCEPTION 'Post originals are immutable';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER immutable_original BEFORE UPDATE OF post_id, topic_id, title, content, author, author_uid, date, created_at, board_id, archive ON posts
FOR EACH ROW EXECUTE FUNCTION protect_post_original();
--> statement-breakpoint
CREATE FUNCTION track_legacy_post() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (SELECT closed_at FROM post_import_state WHERE id=1 FOR SHARE) IS NOT NULL THEN
    RAISE EXCEPTION 'Legacy post history is closed';
  END IF;
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'Preserve legacy source records'; END IF;
  IF TG_OP = 'UPDATE' THEN
    IF (to_jsonb(NEW) - 'checked' - 'updated_at') <> (to_jsonb(OLD) - 'checked' - 'updated_at') THEN
      RAISE EXCEPTION 'Legacy observations are append-only';
    END IF;
  ELSE
    INSERT INTO post_import_ledger(post_id) VALUES (NEW.post_id)
      ON CONFLICT (post_id) DO UPDATE SET dirty=true;
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER track_post_version AFTER INSERT OR UPDATE OR DELETE ON posts_versions
FOR EACH ROW EXECUTE FUNCTION track_legacy_post();
--> statement-breakpoint
CREATE TRIGGER track_post_history AFTER INSERT OR UPDATE OR DELETE ON posts_history
FOR EACH ROW EXECUTE FUNCTION track_legacy_post();
