-- Workflow lifetime epoch survives deletion/recreation of a Family link.
ALTER TABLE workflows ADD COLUMN acl_version integer NOT NULL DEFAULT 1 CHECK (acl_version > 0);
--> statement-breakpoint
UPDATE workflows w SET acl_version=l.acl_version FROM family_workflow_links l WHERE l.workflow_id=w.id;
--> statement-breakpoint
CREATE FUNCTION process_workflow_epoch_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF NEW.acl_version < OLD.acl_version THEN RAISE EXCEPTION 'process authority epoch cannot decrease'; END IF;
 IF ROW(NEW.created_by_account_id,NEW.status,NEW.workspace_id) IS DISTINCT FROM ROW(OLD.created_by_account_id,OLD.status,OLD.workspace_id) THEN
  NEW.acl_version := greatest(NEW.acl_version,OLD.acl_version+1);
 END IF;
 RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER process_workflow_epoch_guard BEFORE UPDATE ON workflows FOR EACH ROW EXECUTE FUNCTION process_workflow_epoch_guard();
--> statement-breakpoint
CREATE FUNCTION process_child_epoch_bump() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE old_id uuid; new_id uuid; target uuid;
BEGIN
 IF TG_OP='UPDATE' THEN
  IF TG_TABLE_NAME='process_source_permissions' THEN IF ROW(OLD.workflow_id,OLD.session_id,OLD.read_allowed,OLD.write_allowed) IS NOT DISTINCT FROM ROW(NEW.workflow_id,NEW.session_id,NEW.read_allowed,NEW.write_allowed) THEN RETURN NEW; END IF; END IF;
  IF TG_TABLE_NAME='family_workflow_links' THEN IF ROW(OLD.workflow_id,OLD.account_id,OLD.family_ref,OLD.person_ref,OLD.source_work_uri,OLD.status,OLD.root_session_id) IS NOT DISTINCT FROM ROW(NEW.workflow_id,NEW.account_id,NEW.family_ref,NEW.person_ref,NEW.source_work_uri,NEW.status,NEW.root_session_id) THEN RETURN NEW; END IF; END IF;
 END IF;
 IF TG_OP <> 'INSERT' THEN old_id:=OLD.workflow_id; END IF;
 IF TG_OP <> 'DELETE' THEN new_id:=NEW.workflow_id; END IF;
 FOR target IN SELECT DISTINCT id FROM unnest(ARRAY[old_id,new_id]) ids(id) WHERE id IS NOT NULL ORDER BY id LOOP
  UPDATE workflows SET acl_version=acl_version+1 WHERE id=target;
 END LOOP;
 RETURN NULL;
END $$;
--> statement-breakpoint
CREATE TRIGGER process_permission_epoch AFTER INSERT OR UPDATE OR DELETE ON process_source_permissions FOR EACH ROW EXECUTE FUNCTION process_child_epoch_bump();
--> statement-breakpoint
CREATE TRIGGER process_family_link_epoch AFTER INSERT OR UPDATE OR DELETE ON family_workflow_links FOR EACH ROW EXECUTE FUNCTION process_child_epoch_bump();
--> statement-breakpoint
CREATE FUNCTION process_snapshot_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION USING ERRCODE='23514',MESSAGE='Persisted process snapshot evidence is immutable'; END $$;
--> statement-breakpoint
CREATE TRIGGER process_snapshot_immutable BEFORE UPDATE OR DELETE ON process_snapshots FOR EACH ROW EXECUTE FUNCTION process_snapshot_immutable();
--> statement-breakpoint
CREATE FUNCTION process_outbox_identity_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF ROW(NEW.event_id,NEW.snapshot_id) IS DISTINCT FROM ROW(OLD.event_id,OLD.snapshot_id) THEN RAISE EXCEPTION USING ERRCODE='23514',MESSAGE='Process delivery identity is immutable'; END IF;
 RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER process_outbox_identity_guard BEFORE UPDATE ON process_source_outbox FOR EACH ROW EXECUTE FUNCTION process_outbox_identity_guard();
--> statement-breakpoint
CREATE FUNCTION process_outbox_delete_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION USING ERRCODE='23514',MESSAGE='Process delivery identity cannot be deleted'; END $$;
--> statement-breakpoint
CREATE TRIGGER process_outbox_delete_guard BEFORE DELETE ON process_source_outbox FOR EACH ROW EXECUTE FUNCTION process_outbox_delete_guard();
