-- Native Hermes completed-turn snapshots retain complete Broker-owned tool state evidence.
-- Canvas-visible messages and their digest are independent local frontier evidence.
CREATE FUNCTION runtime_checkpoint_pre_native_safe(value jsonb) RETURNS boolean LANGUAGE plpgsql IMMUTABLE STRICT AS $$ DECLARE row jsonb; keys text[]; expected_role text:='user'; n integer:=0; text_history text:='['; BEGIN
 IF value->>'runtimeKind'='fake' THEN RETURN runtime_checkpoint_fake_safe(value); END IF;
 keys:=ARRAY['version','workflowId','sessionId','sourceRuntimeRefId','agentBindingId','configRevisionId','configVersion','configHash','transcriptVersion','historyDigest','forkReceiptHash','runtimeKind','runtimeVersion','adapterVersion','snapshot','payloadHash'];
 IF jsonb_typeof(value)<>'object' OR NOT(value ?& keys) OR EXISTS(SELECT 1 FROM jsonb_object_keys(value) k WHERE NOT(k=ANY(keys))) OR value->>'version'<>'1' OR value->>'runtimeKind'<>'family-federation' OR value->>'runtimeVersion'<>'family-federation-v1' OR value->>'adapterVersion'<>'direct-text-v1' OR jsonb_typeof(value->'snapshot')<>'object' OR NOT((value->'snapshot') ?& ARRAY['format','version','payload','checkpointRef','historySha256','messageCount','externalSessionRef']) OR EXISTS(SELECT 1 FROM jsonb_object_keys(value->'snapshot') k WHERE k NOT IN ('format','version','payload','checkpointRef','historySha256','messageCount','externalSessionRef')) OR value #>> '{snapshot,format}'<>'direct-text-v1' OR value #>> '{snapshot,version}'<>'1' OR jsonb_typeof(value #> '{snapshot,payload}')<>'array' THEN RETURN false; END IF;
 IF (jsonb_typeof(value #> '{snapshot,checkpointRef}')='string' AND value #>> '{snapshot,checkpointRef}' ~ '^checkpoint:[a-z0-9][a-z0-9._:-]{1,126}$' AND jsonb_typeof(value #> '{snapshot,externalSessionRef}')='string' AND value #>> '{snapshot,externalSessionRef}' ~ '^external-session:[a-z0-9][a-z0-9._:-]{1,126}$' AND jsonb_typeof(value #> '{snapshot,historySha256}')='string' AND value #>> '{snapshot,historySha256}' ~ '^[a-f0-9]{64}$' AND jsonb_typeof(value #> '{snapshot,messageCount}')='number' AND (value #>> '{snapshot,messageCount}')::integer BETWEEN 2 AND 200) IS NOT TRUE THEN RETURN false; END IF;
 IF jsonb_array_length(value #> '{snapshot,payload}') <> (value #>> '{snapshot,messageCount}')::integer THEN RETURN false; END IF;
 FOR row IN SELECT jsonb_array_elements(value #> '{snapshot,payload}') LOOP
  IF jsonb_typeof(row)<>'object' OR NOT(row ?& ARRAY['canvasMessageId','role','content']) OR EXISTS(SELECT 1 FROM jsonb_object_keys(row) k WHERE k NOT IN ('canvasMessageId','role','content')) OR (jsonb_typeof(row->'canvasMessageId')='string' AND length(row->>'canvasMessageId') BETWEEN 1 AND 128 AND jsonb_typeof(row->'role')='string' AND row->>'role'=expected_role AND jsonb_typeof(row->'content')='string' AND length(row->>'content') BETWEEN 1 AND 12000) IS NOT TRUE THEN RETURN false; END IF;
  text_history:=text_history||CASE WHEN n=0 THEN '' ELSE ',' END||'{"role":'||to_jsonb(row->>'role')::text||',"content":'||to_jsonb(row->>'content')::text||'}';n:=n+1;expected_role:=CASE WHEN expected_role='user' THEN 'assistant' ELSE 'user' END;
 END LOOP;
 text_history:=text_history||']';
 IF n%2<>0 OR octet_length(text_history)>=126976 OR EXISTS(SELECT 1 FROM jsonb_array_elements(value #> '{snapshot,payload}') x GROUP BY x->>'canvasMessageId' HAVING count(*)>1) THEN RETURN false; END IF;
 RETURN value->>'payloadHash'='sha256:'||encode(sha256(convert_to(runtime_checkpoint_canonical(value #> '{snapshot,payload}'),'UTF8')),'hex') AND value->>'historyDigest'=value->>'payloadHash' AND value #>> '{snapshot,historySha256}'=encode(sha256(convert_to(text_history,'UTF8')),'hex');
 EXCEPTION WHEN OTHERS THEN RETURN false; END; $$;
--> statement-breakpoint
CREATE FUNCTION runtime_family_control_evidence_safe(value jsonb) RETURNS boolean LANGUAGE plpgsql IMMUTABLE STRICT AS $$ DECLARE keys text[]; BEGIN
 keys:=ARRAY['protocolVersion','supported','format','externalSessionRef','historySha256','messageCount'];
 IF value->>'format'='hermes-state-v1' THEN keys:=keys||ARRAY['lastInvocationRef','lastTurnPromptSha256','lastTurnResponseSha256']; END IF;
 IF jsonb_typeof(value)<>'object' OR NOT(value ?& keys) OR EXISTS(SELECT 1 FROM jsonb_object_keys(value) k WHERE NOT(k=ANY(keys))) OR (jsonb_typeof(value->'protocolVersion')='number' AND value->>'protocolVersion'='1' AND value->'supported'='true'::jsonb AND jsonb_typeof(value->'externalSessionRef')='string' AND value->>'externalSessionRef' ~ '^external-session:[a-z0-9][a-z0-9._:-]{1,126}$' AND jsonb_typeof(value->'historySha256')='string' AND value->>'historySha256' ~ '^[a-f0-9]{64}$' AND jsonb_typeof(value->'messageCount')='number' AND (value->>'messageCount')::numeric=trunc((value->>'messageCount')::numeric)) IS NOT TRUE THEN RETURN false; END IF;
 IF value->>'format'='direct-text-v1' THEN RETURN (value->>'messageCount')::integer BETWEEN 2 AND 200; END IF;
 IF value->>'format'='hermes-state-v1' THEN RETURN ((value->>'messageCount')::integer BETWEEN 2 AND 1000 AND value->>'externalSessionRef' ~ '^external-session:hermes-[a-z0-9._-]+-hermes-native-[a-f0-9]{32}$' AND jsonb_typeof(value->'lastInvocationRef')='string' AND value->>'lastInvocationRef' ~ '^invocation:[a-z0-9][a-z0-9._:-]{1,126}$' AND jsonb_typeof(value->'lastTurnPromptSha256')='string' AND value->>'lastTurnPromptSha256' ~ '^[a-f0-9]{64}$' AND jsonb_typeof(value->'lastTurnResponseSha256')='string' AND value->>'lastTurnResponseSha256' ~ '^[a-f0-9]{64}$') IS TRUE; END IF;
 RETURN false; EXCEPTION WHEN OTHERS THEN RETURN false; END; $$;
--> statement-breakpoint
ALTER TABLE runtime_lifecycle_steps ADD COLUMN control_evidence jsonb;
--> statement-breakpoint
ALTER TABLE runtime_lifecycle_steps ADD CONSTRAINT runtime_family_control_evidence_codec CHECK(control_evidence IS NULL OR (runtime_family_control_evidence_safe(control_evidence) AND control_evidence->>'externalSessionRef'=frozen->>'externalSessionRef') IS TRUE);
--> statement-breakpoint
CREATE OR REPLACE FUNCTION protect_lifecycle_identity() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF TG_TABLE_NAME='runtime_lifecycle_operations' THEN IF (to_jsonb(OLD)-'phase'-'updated_at') IS DISTINCT FROM (to_jsonb(NEW)-'phase'-'updated_at') THEN RAISE EXCEPTION USING ERRCODE='23514',MESSAGE='Lifecycle operation identity is immutable'; END IF; ELSE IF (to_jsonb(OLD)-'phase'-'checkpoint_id'-'known_result'-'control_evidence'-'updated_at') IS DISTINCT FROM (to_jsonb(NEW)-'phase'-'checkpoint_id'-'known_result'-'control_evidence'-'updated_at') THEN RAISE EXCEPTION USING ERRCODE='23514',MESSAGE='Lifecycle step identity is immutable'; END IF; END IF; RETURN NEW; END; $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION protect_lifecycle_evidence() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF (OLD.checkpoint_id IS NOT NULL AND OLD.checkpoint_id IS DISTINCT FROM NEW.checkpoint_id) OR (OLD.known_result IS NOT NULL AND OLD.known_result IS DISTINCT FROM NEW.known_result) OR (OLD.control_evidence IS NOT NULL AND OLD.control_evidence IS DISTINCT FROM NEW.control_evidence) THEN RAISE EXCEPTION USING ERRCODE='23514',MESSAGE='Lifecycle sealed/known/control evidence is immutable'; END IF; RETURN NEW; END; $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION runtime_checkpoint_safe(value jsonb) RETURNS boolean LANGUAGE plpgsql IMMUTABLE STRICT AS $$ DECLARE row jsonb; keys text[]; expected_role text:='user'; ids text[]:='{}'; size_bytes bigint:=0; n integer:=0; evidence jsonb; BEGIN
 IF value #>> '{snapshot,format}' IS DISTINCT FROM 'hermes-state-v1' THEN RETURN runtime_checkpoint_pre_native_safe(value); END IF;
 keys:=ARRAY['version','workflowId','sessionId','sourceRuntimeRefId','agentBindingId','configRevisionId','configVersion','configHash','transcriptVersion','historyDigest','forkReceiptHash','runtimeKind','runtimeVersion','adapterVersion','snapshot','payloadHash'];
 IF jsonb_typeof(value)<>'object' OR NOT(value ?& keys) OR EXISTS(SELECT 1 FROM jsonb_object_keys(value) k WHERE NOT(k=ANY(keys))) OR value->>'version'<>'1' OR value->>'runtimeKind'<>'family-federation' OR value->>'runtimeVersion'<>'family-federation-v1' OR value->>'adapterVersion'<>'hermes-state-v1' OR jsonb_typeof(value->'snapshot')<>'object' THEN RETURN false; END IF;
 keys:=ARRAY['format','version','canvasTranscript','checkpointRef','externalSessionRef','historySha256','messageCount','lastInvocationRef','lastTurnPromptSha256','lastTurnResponseSha256'];
 IF NOT((value->'snapshot') ?& keys) OR EXISTS(SELECT 1 FROM jsonb_object_keys(value->'snapshot') k WHERE NOT(k=ANY(keys))) OR value #>> '{snapshot,version}'<>'1' OR (jsonb_typeof(value #> '{snapshot,checkpointRef}')='string' AND value #>> '{snapshot,checkpointRef}' ~ '^checkpoint:[a-z0-9][a-z0-9._:-]{1,126}$' AND jsonb_typeof(value #> '{snapshot,canvasTranscript}')='array' AND jsonb_array_length(value #> '{snapshot,canvasTranscript}') BETWEEN 2 AND 1000) IS NOT TRUE THEN RETURN false; END IF;
 evidence:=(value->'snapshot')-'version'-'canvasTranscript'-'checkpointRef'||'{"protocolVersion":1,"supported":true}'::jsonb;
 IF NOT runtime_family_control_evidence_safe(evidence) THEN RETURN false; END IF;
 FOR row IN SELECT jsonb_array_elements(value #> '{snapshot,canvasTranscript}') LOOP
  IF jsonb_typeof(row)<>'object' OR NOT(row ?& ARRAY['canvasMessageId','role','content']) OR EXISTS(SELECT 1 FROM jsonb_object_keys(row) k WHERE k NOT IN ('canvasMessageId','role','content')) OR (jsonb_typeof(row->'canvasMessageId')='string' AND length(row->>'canvasMessageId') BETWEEN 1 AND 128 AND NOT (row->>'canvasMessageId')=ANY(ids) AND jsonb_typeof(row->'role')='string' AND row->>'role'=expected_role AND jsonb_typeof(row->'content')='string' AND length(row->>'content') BETWEEN 1 AND 12000) IS NOT TRUE THEN RETURN false; END IF;
  ids:=array_append(ids,row->>'canvasMessageId');size_bytes:=size_bytes+octet_length(row->>'content');n:=n+1;expected_role:=CASE WHEN expected_role='user' THEN 'assistant' ELSE 'user' END;
 END LOOP;
 IF n%2<>0 OR size_bytes>16777216 THEN RETURN false; END IF;
 RETURN value->>'payloadHash'='sha256:'||encode(sha256(convert_to(runtime_checkpoint_canonical(value #> '{snapshot,canvasTranscript}'),'UTF8')),'hex') AND value->>'historyDigest'=value->>'payloadHash';
 EXCEPTION WHEN OTHERS THEN RETURN false; END; $$;
--> statement-breakpoint
ALTER TABLE runtime_checkpoints DROP CONSTRAINT runtime_checkpoint_format;
--> statement-breakpoint
ALTER TABLE runtime_checkpoints ADD CONSTRAINT runtime_checkpoint_format CHECK ((envelope->>'version'='1' AND ((envelope->>'runtimeKind'='fake' AND envelope #>> '{snapshot,format}'='fake-json') OR (envelope->>'runtimeKind'='family-federation' AND envelope #>> '{snapshot,format}' IN ('direct-text-v1','hermes-state-v1'))) AND envelope #>> '{snapshot,version}'='1' AND ((envelope #>> '{snapshot,format}'='hermes-state-v1' AND jsonb_typeof(envelope #> '{snapshot,canvasTranscript}')='array') OR (envelope #>> '{snapshot,format}'<>'hermes-state-v1' AND jsonb_typeof(envelope #> '{snapshot,payload}')='array'))) IS TRUE);
--> statement-breakpoint
-- Historical invocation authority may traverse only finalized, sealed direct-text restore evidence.
CREATE OR REPLACE FUNCTION public.family_runtime_checkpoint_lineage(checked_session uuid,checked_binding uuid,old_external text,current_external text) RETURNS boolean LANGUAGE sql STABLE STRICT SET search_path=pg_catalog,public,pg_temp AS $$
 WITH RECURSIVE lineage(ref,path) AS (
   SELECT old_external,ARRAY[old_external]::text[]
   UNION ALL
   SELECT step.known_result->>'externalSessionRef',lineage.path||(step.known_result->>'externalSessionRef')
   FROM lineage
   JOIN public.runtime_checkpoints checkpoint ON checkpoint.session_id=checked_session AND checkpoint.agent_binding_id=checked_binding AND checkpoint.source_external_ref=lineage.ref AND checkpoint.envelope->>'runtimeKind'='family-federation' AND checkpoint.envelope #>> '{snapshot,format}' IN ('direct-text-v1','hermes-state-v1') AND checkpoint.envelope #>> '{snapshot,externalSessionRef}'=lineage.ref
   JOIN public.runtime_lifecycle_steps step ON step.checkpoint_id=checkpoint.id AND step.session_id=checked_session AND step.phase='attached' AND step.known_result->>'historyDigest'=checkpoint.envelope->>'historyDigest'
   JOIN public.runtime_lifecycle_operations operation ON operation.id=step.operation_id AND operation.operation='wake' AND operation.phase='active'
   JOIN public.family_runtime_sessions family_session ON family_session.session_id=checked_session AND family_session.agent_binding_id=checked_binding AND family_session.account_id=operation.account_id
   JOIN public.session_runtime_refs source_ref ON source_ref.id=checkpoint.source_runtime_ref_id AND source_ref.status='historical' AND NOT source_ref.is_primary
   JOIN public.session_runtime_refs target_ref ON target_ref.session_id=checked_session AND target_ref.agent_binding_id=checked_binding AND target_ref.external_session_ref=step.known_result->>'externalSessionRef' AND target_ref.runtime_version='family-federation-v1'
   WHERE cardinality(lineage.path)<100 AND NOT (step.known_result->>'externalSessionRef')=ANY(lineage.path)
 ) SELECT EXISTS(SELECT 1 FROM lineage WHERE ref=current_external);
$$;
--> statement-breakpoint
CREATE FUNCTION runtime_checkpoint_native_approval() RETURNS trigger LANGUAGE plpgsql AS $$ DECLARE approved jsonb; BEGIN
 IF NEW.envelope #>> '{snapshot,format}' IS DISTINCT FROM 'hermes-state-v1' THEN RETURN NEW; END IF;
 approved:=(NEW.envelope->'snapshot')-'version'-'canvasTranscript'-'checkpointRef'||'{"protocolVersion":1,"supported":true}'::jsonb;
 IF NOT EXISTS(
  SELECT 1 FROM runtime_lifecycle_steps step JOIN runtime_lifecycle_operations operation ON operation.id=step.operation_id
  WHERE step.session_id=NEW.session_id AND step.workflow_id=NEW.workflow_id AND operation.account_id=NEW.created_by_account_id
  AND operation.operation='sleep' AND operation.phase IN ('pending','reconciling') AND step.phase='exporting' AND step.checkpoint_id IS NULL
  AND step.frozen->>'runtimeRefId'=NEW.source_runtime_ref_id::text AND step.frozen->>'externalSessionRef'=NEW.source_external_ref
  AND step.frozen->>'historyDigest'=NEW.envelope->>'historyDigest' AND step.frozen->>'configHash'=NEW.envelope->>'configHash'
  AND step.control_evidence=approved
 ) THEN RAISE EXCEPTION USING ERRCODE='23514',MESSAGE='Native checkpoint must match immutable approved control evidence'; END IF;
 RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER runtime_checkpoint_native_approval BEFORE INSERT ON runtime_checkpoints FOR EACH ROW EXECUTE FUNCTION runtime_checkpoint_native_approval();
