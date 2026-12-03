CREATE FUNCTION guard_runtime_lifecycle_run() RETURNS trigger LANGUAGE plpgsql AS $$ DECLARE workflow_uuid uuid; session_state text; workflow_state text; BEGIN
 IF NEW.status NOT IN ('queued','running','waiting_approval','reconciling') OR (TG_OP='UPDATE' AND OLD.status IN ('queued','running','waiting_approval','reconciling')) THEN RETURN NEW; END IF;
 SELECT workflow_id INTO workflow_uuid FROM sessions WHERE id=NEW.session_id;
 SELECT status::text INTO workflow_state FROM workflows WHERE id=workflow_uuid FOR UPDATE;
 SELECT status::text INTO session_state FROM sessions WHERE id=NEW.session_id FOR UPDATE;
 IF workflow_state<>'active' OR session_state<>'active' OR EXISTS(SELECT 1 FROM runtime_lifecycle_operations WHERE workflow_id=workflow_uuid AND phase IN ('pending','restoring','reconciling') AND (scope='project' OR target_session_id=NEW.session_id)) THEN RAISE EXCEPTION USING ERRCODE='23514',MESSAGE='Active Run conflicts with runtime lifecycle'; END IF; RETURN NEW; END; $$;
--> statement-breakpoint
CREATE TRIGGER runs_lifecycle_guard BEFORE INSERT OR UPDATE OF status ON runs FOR EACH ROW EXECUTE FUNCTION guard_runtime_lifecycle_run();
--> statement-breakpoint
CREATE FUNCTION guard_runtime_lifecycle_dormancy() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
 IF NEW.status='dormant' AND OLD.status IS DISTINCT FROM NEW.status THEN
 IF TG_TABLE_NAME='sessions' THEN
  IF EXISTS(SELECT 1 FROM runs WHERE session_id=NEW.id AND status IN ('queued','running','waiting_approval','reconciling')) OR EXISTS(SELECT 1 FROM run_cancel_commands WHERE session_id=NEW.id AND phase IN ('requested','dispatched','unknown')) OR NOT EXISTS(SELECT 1 FROM runtime_lifecycle_steps WHERE session_id=NEW.id AND phase='released' AND checkpoint_id IS NOT NULL) THEN RAISE EXCEPTION USING ERRCODE='23514',MESSAGE='Session dormancy needs acknowledged checkpoint release'; END IF;
 ELSE
  IF EXISTS(SELECT 1 FROM sessions WHERE workflow_id=NEW.id AND status='active') OR NOT EXISTS(SELECT 1 FROM runtime_lifecycle_operations o WHERE o.workflow_id=NEW.id AND o.operation='sleep' AND o.scope='project' AND o.phase='pending' AND NOT EXISTS(SELECT 1 FROM runtime_lifecycle_steps s WHERE s.operation_id=o.id AND (s.phase<>'released' OR s.checkpoint_id IS NULL))) THEN RAISE EXCEPTION USING ERRCODE='23514',MESSAGE='Workflow dormancy needs all checkpoint releases'; END IF;
 END IF; END IF; RETURN NEW; END; $$;
--> statement-breakpoint
CREATE TRIGGER sessions_checkpoint_dormancy BEFORE UPDATE OF status ON sessions FOR EACH ROW EXECUTE FUNCTION guard_runtime_lifecycle_dormancy();
--> statement-breakpoint
CREATE TRIGGER workflows_checkpoint_dormancy BEFORE UPDATE OF status ON workflows FOR EACH ROW EXECUTE FUNCTION guard_runtime_lifecycle_dormancy();
