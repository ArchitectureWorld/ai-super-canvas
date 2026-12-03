CREATE FUNCTION runtime_checkpoint_config_version() RETURNS trigger LANGUAGE plpgsql AS $$ DECLARE actual_version integer; BEGIN
 SELECT version INTO actual_version FROM session_config_revisions WHERE id=NEW.config_revision_id AND session_id=NEW.session_id FOR SHARE;
 IF actual_version IS NULL OR (NEW.envelope->>'configVersion')::integer IS DISTINCT FROM actual_version THEN RAISE EXCEPTION USING ERRCODE='23514',MESSAGE='Checkpoint config version must match its historical revision'; END IF;
 RETURN NEW; END; $$;
--> statement-breakpoint
CREATE TRIGGER runtime_checkpoint_config_version BEFORE INSERT ON runtime_checkpoints FOR EACH ROW EXECUTE FUNCTION runtime_checkpoint_config_version();
