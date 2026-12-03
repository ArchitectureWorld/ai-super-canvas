CREATE TABLE document_imports (
 workflow_id uuid NOT NULL REFERENCES workflows(id),
 proposal_id uuid NOT NULL,
 artifact_id uuid NOT NULL,
 artifact_hash text NOT NULL CHECK(artifact_hash ~ '^[a-f0-9]{64}$'),
 family_ref text NOT NULL,
 person_ref text NOT NULL,
 command_key text NOT NULL CHECK(length(command_key) BETWEEN 1 AND 200),
 request_json jsonb NOT NULL,
 state text NOT NULL CHECK(state IN ('reserved','completed')),
 receipt_json jsonb,
 PRIMARY KEY(workflow_id,artifact_id),
 UNIQUE(family_ref,person_ref,workflow_id,command_key),
 FOREIGN KEY(family_ref,workflow_id) REFERENCES family_workflow_links(family_ref,workflow_id),
 FOREIGN KEY(workflow_id,artifact_id) REFERENCES canvas_outcome_artifacts(workflow_id,id),
 FOREIGN KEY(workflow_id,proposal_id) REFERENCES canvas_proposals(workflow_id,id),
 CHECK((state='reserved' AND receipt_json IS NULL) OR (state='completed' AND receipt_json IS NOT NULL AND jsonb_typeof(receipt_json)='object')),
 CHECK(coalesce(request_json->>'protocolVersion'='1' AND request_json->>'workflowId'=workflow_id::text AND request_json->>'proposalId'=proposal_id::text AND request_json->>'artifactId'=artifact_id::text AND request_json->>'artifactHash'=artifact_hash AND request_json->>'commandKey'=command_key,false)),
 CHECK(receipt_json IS NULL OR coalesce(receipt_json->>'protocolVersion'='1' AND receipt_json->>'workflowId'=workflow_id::text AND receipt_json->>'proposalId'=proposal_id::text AND receipt_json->>'artifactId'=artifact_id::text AND receipt_json->>'artifactHash'=artifact_hash AND receipt_json->>'commandKey'=command_key AND receipt_json->>'sourceId'='canvas:artifact:'||artifact_id::text AND receipt_json->>'snapshotHash'=artifact_hash AND receipt_json->>'status'='completed' AND receipt_json->>'verification'='unverified',false))
);
--> statement-breakpoint
CREATE FUNCTION document_import_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF TG_OP='DELETE' THEN RAISE EXCEPTION USING ERRCODE='23514',MESSAGE='Document import evidence cannot be deleted'; END IF;
 IF ROW(NEW.workflow_id,NEW.proposal_id,NEW.artifact_id,NEW.artifact_hash,NEW.family_ref,NEW.person_ref,NEW.command_key,NEW.request_json) IS DISTINCT FROM ROW(OLD.workflow_id,OLD.proposal_id,OLD.artifact_id,OLD.artifact_hash,OLD.family_ref,OLD.person_ref,OLD.command_key,OLD.request_json)
 OR (OLD.state='completed' AND ROW(NEW.state,NEW.receipt_json) IS DISTINCT FROM ROW(OLD.state,OLD.receipt_json)) THEN
 RAISE EXCEPTION USING ERRCODE='23514',MESSAGE='Document import identity and completed evidence are immutable'; END IF;
 RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER document_import_immutable BEFORE UPDATE OR DELETE ON document_imports FOR EACH ROW EXECUTE FUNCTION document_import_immutable();
