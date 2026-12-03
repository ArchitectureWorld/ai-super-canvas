-- Extend the sealed codec only for exact, scoped direct-text snapshots. Full Hermes state is unsupported.
CREATE FUNCTION runtime_checkpoint_fake_safe(value jsonb) RETURNS boolean LANGUAGE plpgsql IMMUTABLE STRICT AS $$ DECLARE row jsonb; keys text[]; ids text[]:='{}'; size_bytes bigint:=0; BEGIN
 keys:=ARRAY['version','workflowId','sessionId','sourceRuntimeRefId','agentBindingId','configRevisionId','configVersion','configHash','transcriptVersion','historyDigest','forkReceiptHash','runtimeKind','runtimeVersion','adapterVersion','snapshot','payloadHash'];
 IF jsonb_typeof(value)<>'object' OR NOT(value ?& keys) OR EXISTS(SELECT 1 FROM jsonb_object_keys(value) k WHERE NOT(k=ANY(keys))) OR value->>'version'<>'1' OR value->>'runtimeKind'<>'fake' OR jsonb_typeof(value->'snapshot')<>'object' OR NOT((value->'snapshot') ?& ARRAY['format','version','payload']) OR EXISTS(SELECT 1 FROM jsonb_object_keys(value->'snapshot') k WHERE k NOT IN ('format','version','payload')) OR value #>> '{snapshot,format}'<>'fake-json' OR value #>> '{snapshot,version}'<>'1' OR jsonb_typeof(value #> '{snapshot,payload}')<>'array' OR jsonb_array_length(value #> '{snapshot,payload}')>10000 THEN RETURN false; END IF;
 FOR row IN SELECT jsonb_array_elements(value #> '{snapshot,payload}') LOOP
  IF jsonb_typeof(row)<>'object' OR NOT(row ?& ARRAY['canvasMessageId','role','content']) OR EXISTS(SELECT 1 FROM jsonb_object_keys(row) k WHERE k NOT IN ('canvasMessageId','role','content')) OR jsonb_typeof(row->'canvasMessageId')<>'string' OR length(row->>'canvasMessageId') NOT BETWEEN 1 AND 128 OR (row->>'canvasMessageId')=ANY(ids) OR row->>'role' NOT IN ('user','assistant','system','tool') OR jsonb_typeof(row->'content')<>'string' THEN RETURN false; END IF;
  ids:=array_append(ids,row->>'canvasMessageId');size_bytes:=size_bytes+octet_length(row->>'content');IF size_bytes>16777216 THEN RETURN false; END IF;
 END LOOP;
 RETURN value->>'payloadHash'='sha256:'||encode(sha256(convert_to(runtime_checkpoint_canonical(value #> '{snapshot,payload}'),'UTF8')),'hex') AND value->>'historyDigest'=value->>'payloadHash';
 EXCEPTION WHEN OTHERS THEN RETURN false; END; $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION runtime_checkpoint_safe(value jsonb) RETURNS boolean LANGUAGE plpgsql IMMUTABLE STRICT AS $$ DECLARE row jsonb; keys text[]; expected_role text:='user'; n integer:=0; text_history text:='['; BEGIN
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
DO $$ DECLARE constraint_name text; BEGIN
 FOR constraint_name IN SELECT conname FROM pg_constraint WHERE conrelid='runtime_checkpoints'::regclass AND contype='c' AND pg_get_constraintdef(oid) LIKE '%runtimeKind%' AND pg_get_constraintdef(oid) LIKE '%fake-json%' LOOP EXECUTE format('ALTER TABLE runtime_checkpoints DROP CONSTRAINT %I',constraint_name); END LOOP;
END $$;
--> statement-breakpoint
ALTER TABLE runtime_checkpoints ADD CONSTRAINT runtime_checkpoint_format CHECK ((envelope->>'version'='1' AND ((envelope->>'runtimeKind'='fake' AND envelope #>> '{snapshot,format}'='fake-json') OR (envelope->>'runtimeKind'='family-federation' AND envelope #>> '{snapshot,format}'='direct-text-v1')) AND envelope #>> '{snapshot,version}'='1' AND jsonb_typeof(envelope #> '{snapshot,payload}')='array') IS TRUE);
--> statement-breakpoint
CREATE FUNCTION runtime_checkpoint_direct_source() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
 IF NEW.envelope->>'runtimeKind'='family-federation' AND NEW.envelope #>> '{snapshot,externalSessionRef}' IS DISTINCT FROM NEW.source_external_ref THEN RAISE EXCEPTION USING ERRCODE='23514',MESSAGE='Direct text checkpoint source reference must match'; END IF; RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER runtime_checkpoint_direct_source BEFORE INSERT ON runtime_checkpoints FOR EACH ROW EXECUTE FUNCTION runtime_checkpoint_direct_source();
