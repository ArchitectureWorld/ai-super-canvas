-- Server-configured code identities remain in the existing Workflow authority.
CREATE TABLE code_sources (
 source_id uuid PRIMARY KEY,
 workflow_id uuid NOT NULL REFERENCES workflows(id),
 family_ref text NOT NULL,
 person_ref text NOT NULL,
 repository_identity text NOT NULL CHECK(repository_identity ~ '^[a-z][a-z0-9._:-]{1,180}$'),
 label text NOT NULL CHECK(length(label) BETWEEN 1 AND 120),
 enabled boolean NOT NULL DEFAULT true,
 read_allowed boolean NOT NULL DEFAULT true,
 write_allowed boolean NOT NULL DEFAULT true,
 UNIQUE(workflow_id,source_id),
 UNIQUE(workflow_id,source_id,family_ref,person_ref),
 FOREIGN KEY(family_ref,workflow_id) REFERENCES family_workflow_links(family_ref,workflow_id)
);
--> statement-breakpoint
CREATE FUNCTION code_source_binding_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF ROW(NEW.source_id,NEW.workflow_id,NEW.family_ref,NEW.person_ref,NEW.repository_identity) IS DISTINCT FROM ROW(OLD.source_id,OLD.workflow_id,OLD.family_ref,OLD.person_ref,OLD.repository_identity) THEN
  RAISE EXCEPTION USING ERRCODE='23514',MESSAGE='Configured code source identity is immutable';
 END IF;
 RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER code_source_binding_guard BEFORE UPDATE ON code_sources FOR EACH ROW EXECUTE FUNCTION code_source_binding_guard();
--> statement-breakpoint
CREATE FUNCTION code_source_epoch_bump() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF TG_OP='UPDATE' AND ROW(NEW.label,NEW.enabled,NEW.read_allowed,NEW.write_allowed) IS NOT DISTINCT FROM ROW(OLD.label,OLD.enabled,OLD.read_allowed,OLD.write_allowed) THEN RETURN NULL; END IF;
 IF TG_OP='DELETE' THEN UPDATE workflows SET acl_version=acl_version+1 WHERE id=OLD.workflow_id;
 ELSE UPDATE workflows SET acl_version=acl_version+1 WHERE id=NEW.workflow_id;
 END IF;
 RETURN NULL;
END $$;
--> statement-breakpoint
CREATE TRIGGER code_source_epoch AFTER INSERT OR UPDATE OR DELETE ON code_sources FOR EACH ROW EXECUTE FUNCTION code_source_epoch_bump();
--> statement-breakpoint
CREATE TABLE code_imports (
 import_id uuid PRIMARY KEY,
 workflow_id uuid NOT NULL,
 source_id uuid NOT NULL,
 family_ref text NOT NULL,
 person_ref text NOT NULL,
 command_key text NOT NULL CHECK(length(command_key) BETWEEN 1 AND 200),
 prepare_command_key text NOT NULL CHECK(length(prepare_command_key) BETWEEN 1 AND 200),
 publish_command_key text NOT NULL CHECK(length(publish_command_key) BETWEEN 1 AND 200),
 source_revision bigint NOT NULL CHECK(source_revision BETWEEN 1 AND 9007199254740991),
 base_source_revision bigint CHECK(base_source_revision > 0 AND base_source_revision < source_revision),
 phase text NOT NULL DEFAULT 'reserved' CHECK(phase IN ('reserved','prepared','completed')),
 prepared_json jsonb,
 receipt_json jsonb,
 UNIQUE(workflow_id,command_key),
 UNIQUE(workflow_id,source_id,source_revision),
 FOREIGN KEY(workflow_id,source_id,family_ref,person_ref) REFERENCES code_sources(workflow_id,source_id,family_ref,person_ref),
 CHECK((phase='reserved' AND prepared_json IS NULL AND receipt_json IS NULL) OR (phase='prepared' AND prepared_json IS NOT NULL AND jsonb_typeof(prepared_json)='object' AND receipt_json IS NULL) OR (phase='completed' AND prepared_json IS NOT NULL AND receipt_json IS NOT NULL AND jsonb_typeof(prepared_json)='object' AND jsonb_typeof(receipt_json)='object')),
 CHECK(prepared_json IS NULL OR coalesce((prepared_json->>'protocolVersion'='1' AND prepared_json->>'workflowId'=workflow_id::text AND prepared_json->>'sourceId'='codebase:'||source_id::text AND prepared_json->>'artifactId' ~ '^[0-9a-f-]{36}$' AND prepared_json->>'manifestHash' ~ '^[a-f0-9]{64}$' AND prepared_json->>'contentHash' ~ '^[a-f0-9]{64}$' AND prepared_json->>'collectorVersion'='0.9.0' AND prepared_json->>'coverage'='complete' AND prepared_json->>'runtimeObserved'='false'),false)),
 CHECK(receipt_json IS NULL OR coalesce((receipt_json->>'protocolVersion'='1' AND receipt_json->>'workflowId'=workflow_id::text AND receipt_json->>'sourceId'='codebase:'||source_id::text AND receipt_json->>'sourceRevision'=source_revision::text AND receipt_json->>'artifactId'=prepared_json->>'artifactId' AND receipt_json->>'manifestHash'=prepared_json->>'manifestHash' AND receipt_json->>'contentHash'=prepared_json->>'contentHash'),false))
);
--> statement-breakpoint
CREATE UNIQUE INDEX code_import_single_pending ON code_imports(workflow_id,source_id) WHERE phase<>'completed';
--> statement-breakpoint
CREATE FUNCTION code_import_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF TG_OP='DELETE' THEN RAISE EXCEPTION USING ERRCODE='23514',MESSAGE='Code import evidence cannot be deleted'; END IF;
 IF ROW(NEW.import_id,NEW.workflow_id,NEW.source_id,NEW.family_ref,NEW.person_ref,NEW.command_key,NEW.prepare_command_key,NEW.publish_command_key,NEW.source_revision,NEW.base_source_revision) IS DISTINCT FROM ROW(OLD.import_id,OLD.workflow_id,OLD.source_id,OLD.family_ref,OLD.person_ref,OLD.command_key,OLD.prepare_command_key,OLD.publish_command_key,OLD.source_revision,OLD.base_source_revision)
  OR (OLD.prepared_json IS NOT NULL AND NEW.prepared_json IS DISTINCT FROM OLD.prepared_json)
  OR (OLD.phase='completed' AND ROW(NEW.phase,NEW.receipt_json) IS DISTINCT FROM ROW(OLD.phase,OLD.receipt_json))
  OR (OLD.phase='prepared' AND NEW.phase='reserved') OR (OLD.phase='reserved' AND NEW.phase='completed') THEN
  RAISE EXCEPTION USING ERRCODE='23514',MESSAGE='Code import identity and completed evidence are immutable';
 END IF;
 RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER code_import_immutable BEFORE UPDATE OR DELETE ON code_imports FOR EACH ROW EXECUTE FUNCTION code_import_immutable();
