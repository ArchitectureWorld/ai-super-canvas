-- Project the existing formal records without changing their owners, roots or history.
ALTER TABLE family_workflow_links ADD COLUMN formal_integration_id uuid UNIQUE REFERENCES family_workflow_integrations(id);
--> statement-breakpoint
CREATE FUNCTION canvas_project_formal_workflow_link() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE owner_row accounts%ROWTYPE; workflow_title text; agent_ref text; existing family_workflow_links%ROWTYPE; projection text;
BEGIN
 IF NEW.root_session_id IS NULL THEN RETURN NEW; END IF;
 SELECT * INTO STRICT owner_row FROM accounts WHERE id=NEW.account_id;
 IF owner_row.family_ref IS NULL OR owner_row.family_person_ref IS NULL THEN
  RAISE EXCEPTION 'Formal workflow owner needs its existing Family identity projection';
 END IF;
 SELECT title INTO STRICT workflow_title FROM workflows WHERE id=NEW.workflow_id AND created_by_account_id=NEW.account_id;
 SELECT external_agent_ref INTO STRICT agent_ref FROM agent_bindings WHERE id=NEW.agent_binding_id AND runtime_kind='family-federation';
 projection := (NEW.source_projection || jsonb_build_object('schemaVersion','family-work-to-canvas/1.1','agentRef',agent_ref,'title',workflow_title))::text;
 SELECT * INTO existing FROM family_workflow_links WHERE source_work_uri=NEW.source_work_uri FOR UPDATE;
 IF FOUND AND (existing.workflow_id<>NEW.workflow_id OR existing.account_id<>NEW.account_id OR existing.family_ref<>owner_row.family_ref OR existing.person_ref<>owner_row.family_person_ref OR existing.root_session_id<>NEW.root_session_id OR existing.formal_integration_id IS DISTINCT FROM NEW.id) THEN
  RAISE EXCEPTION 'Ambiguous formal source mapping; existing records were preserved';
 END IF;
 INSERT INTO family_workflow_links(family_ref,person_ref,source_work_uri,account_id,workflow_id,root_session_id,source_sequence,payload_canonical,status,formal_integration_id)
 VALUES(owner_row.family_ref,owner_row.family_person_ref,NEW.source_work_uri,NEW.account_id,NEW.workflow_id,NEW.root_session_id,NEW.source_sequence,projection,CASE WHEN NEW.status='revoked' THEN 'revoked' ELSE 'active' END,NEW.id)
 ON CONFLICT(source_work_uri) DO UPDATE SET source_sequence=EXCLUDED.source_sequence,payload_canonical=EXCLUDED.payload_canonical,status=EXCLUDED.status;
 RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER canvas_formal_workflow_link AFTER INSERT OR UPDATE ON family_workflow_integrations FOR EACH ROW EXECUTE FUNCTION canvas_project_formal_workflow_link();
--> statement-breakpoint
-- A no-op update invokes the checked projection for existing completed roots.
UPDATE family_workflow_integrations SET status=status WHERE root_session_id IS NOT NULL;
