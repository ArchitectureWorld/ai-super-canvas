CREATE TABLE runtime_lifecycle_operations (
 id uuid PRIMARY KEY,workflow_id uuid NOT NULL REFERENCES workflows(id),account_id uuid NOT NULL REFERENCES accounts(id),command_key text NOT NULL,operation text NOT NULL CHECK(operation IN ('sleep','wake')),scope text NOT NULL CHECK(scope IN ('project','session')),target_session_id uuid,payload_canonical text NOT NULL,payload_hash text NOT NULL,phase text NOT NULL CHECK(phase IN ('pending','dormant','restoring','active','reconciling')),created_at timestamptz NOT NULL DEFAULT now(),updated_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(account_id,workflow_id,command_key),UNIQUE(workflow_id,id),FOREIGN KEY(workflow_id,target_session_id) REFERENCES sessions(workflow_id,id),CHECK((scope='session')=(target_session_id IS NOT NULL))
);
--> statement-breakpoint
CREATE TABLE runtime_checkpoints (
 id uuid PRIMARY KEY,workflow_id uuid NOT NULL,session_id uuid NOT NULL,agent_binding_id uuid NOT NULL,source_runtime_ref_id uuid NOT NULL,source_external_ref text NOT NULL,config_revision_id uuid NOT NULL,created_by_account_id uuid NOT NULL REFERENCES accounts(id),envelope jsonb NOT NULL,envelope_hash text NOT NULL CHECK(envelope_hash ~ '^sha256:[a-f0-9]{64}$'),created_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(session_id,id),FOREIGN KEY(workflow_id,session_id) REFERENCES sessions(workflow_id,id),FOREIGN KEY(session_id,config_revision_id) REFERENCES session_config_revisions(session_id,id),FOREIGN KEY(session_id,agent_binding_id,source_runtime_ref_id,source_external_ref) REFERENCES session_runtime_refs(session_id,agent_binding_id,id,external_session_ref),CHECK((envelope->>'version'='1' AND envelope->>'runtimeKind'='fake' AND envelope #>> '{snapshot,format}'='fake-json' AND envelope #>> '{snapshot,version}'='1' AND jsonb_typeof(envelope #> '{snapshot,payload}')='array') IS TRUE),CHECK((envelope->>'sessionId'=session_id::text AND envelope->>'workflowId'=workflow_id::text AND envelope->>'agentBindingId'=agent_binding_id::text AND envelope->>'sourceRuntimeRefId'=source_runtime_ref_id::text AND envelope->>'configRevisionId'=config_revision_id::text) IS TRUE)
);
--> statement-breakpoint
CREATE TABLE runtime_lifecycle_steps (
 operation_id uuid NOT NULL,workflow_id uuid NOT NULL,session_id uuid NOT NULL,phase text NOT NULL CHECK(phase IN ('prepared','exporting','sealed','releasing','released','restoring','known','attached','reconciling')),frozen jsonb NOT NULL,checkpoint_id uuid,release_command_id uuid NOT NULL,restore_command_id uuid NOT NULL,known_result jsonb,updated_at timestamptz NOT NULL DEFAULT now(),PRIMARY KEY(operation_id,session_id),FOREIGN KEY(workflow_id,operation_id) REFERENCES runtime_lifecycle_operations(workflow_id,id),FOREIGN KEY(workflow_id,session_id) REFERENCES sessions(workflow_id,id),FOREIGN KEY(session_id,checkpoint_id) REFERENCES runtime_checkpoints(session_id,id)
);
--> statement-breakpoint
CREATE FUNCTION protect_runtime_checkpoint() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION USING ERRCODE='23514',MESSAGE='Sealed runtime checkpoint is immutable'; END; $$;
--> statement-breakpoint
CREATE TRIGGER runtime_checkpoints_immutable BEFORE UPDATE OR DELETE ON runtime_checkpoints FOR EACH ROW EXECUTE FUNCTION protect_runtime_checkpoint();
--> statement-breakpoint
CREATE FUNCTION protect_lifecycle_identity() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF TG_TABLE_NAME='runtime_lifecycle_operations' THEN IF (to_jsonb(OLD)-'phase'-'updated_at') IS DISTINCT FROM (to_jsonb(NEW)-'phase'-'updated_at') THEN RAISE EXCEPTION USING ERRCODE='23514',MESSAGE='Lifecycle operation identity is immutable'; END IF; ELSE IF (to_jsonb(OLD)-'phase'-'checkpoint_id'-'known_result'-'updated_at') IS DISTINCT FROM (to_jsonb(NEW)-'phase'-'checkpoint_id'-'known_result'-'updated_at') THEN RAISE EXCEPTION USING ERRCODE='23514',MESSAGE='Lifecycle step identity is immutable'; END IF; END IF; RETURN NEW; END; $$;
--> statement-breakpoint
CREATE TRIGGER runtime_lifecycle_operation_identity BEFORE UPDATE ON runtime_lifecycle_operations FOR EACH ROW EXECUTE FUNCTION protect_lifecycle_identity();
--> statement-breakpoint
CREATE TRIGGER runtime_lifecycle_step_identity BEFORE UPDATE ON runtime_lifecycle_steps FOR EACH ROW EXECUTE FUNCTION protect_lifecycle_identity();
