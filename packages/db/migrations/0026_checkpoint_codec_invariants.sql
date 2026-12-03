CREATE FUNCTION runtime_checkpoint_canonical(value jsonb) RETURNS text LANGUAGE plpgsql IMMUTABLE STRICT AS $$ DECLARE output text; BEGIN
 CASE jsonb_typeof(value)
 WHEN 'object' THEN SELECT '{'||coalesce(string_agg(to_jsonb(key)::text||':'||runtime_checkpoint_canonical(val),',' ORDER BY key COLLATE "C"),'')||'}' INTO output FROM jsonb_each(value) AS p(key,val);
 WHEN 'array' THEN SELECT '['||coalesce(string_agg(runtime_checkpoint_canonical(val),',' ORDER BY ord),'')||']' INTO output FROM jsonb_array_elements(value) WITH ORDINALITY AS p(val,ord);
 ELSE output:=value::text; END CASE; RETURN output; END; $$;
--> statement-breakpoint
CREATE FUNCTION runtime_checkpoint_safe(value jsonb) RETURNS boolean LANGUAGE plpgsql IMMUTABLE STRICT AS $$ DECLARE row jsonb; keys text[]; ids text[]:='{}'; size_bytes bigint:=0; BEGIN
 keys:=ARRAY['version','workflowId','sessionId','sourceRuntimeRefId','agentBindingId','configRevisionId','configVersion','configHash','transcriptVersion','historyDigest','forkReceiptHash','runtimeKind','runtimeVersion','adapterVersion','snapshot','payloadHash'];
 IF jsonb_typeof(value)<>'object' OR NOT(value ?& keys) OR EXISTS(SELECT 1 FROM jsonb_object_keys(value) k WHERE NOT(k=ANY(keys))) OR value->>'version'<>'1' OR value->>'runtimeKind'<>'fake' OR jsonb_typeof(value->'snapshot')<>'object' OR NOT((value->'snapshot') ?& ARRAY['format','version','payload']) OR EXISTS(SELECT 1 FROM jsonb_object_keys(value->'snapshot') k WHERE k NOT IN ('format','version','payload')) OR value #>> '{snapshot,format}'<>'fake-json' OR value #>> '{snapshot,version}'<>'1' OR jsonb_typeof(value #> '{snapshot,payload}')<>'array' OR jsonb_array_length(value #> '{snapshot,payload}')>10000 THEN RETURN false; END IF;
 FOR row IN SELECT jsonb_array_elements(value #> '{snapshot,payload}') LOOP
  IF jsonb_typeof(row)<>'object' OR NOT(row ?& ARRAY['canvasMessageId','role','content']) OR EXISTS(SELECT 1 FROM jsonb_object_keys(row) k WHERE k NOT IN ('canvasMessageId','role','content')) OR jsonb_typeof(row->'canvasMessageId')<>'string' OR length(row->>'canvasMessageId') NOT BETWEEN 1 AND 128 OR (row->>'canvasMessageId')=ANY(ids) OR row->>'role' NOT IN ('user','assistant','system','tool') OR jsonb_typeof(row->'content')<>'string' THEN RETURN false; END IF;
  ids:=array_append(ids,row->>'canvasMessageId');size_bytes:=size_bytes+octet_length(row->>'content');IF size_bytes>16777216 THEN RETURN false; END IF;
 END LOOP;
 RETURN value->>'payloadHash'='sha256:'||encode(sha256(convert_to(runtime_checkpoint_canonical(value #> '{snapshot,payload}'),'UTF8')),'hex') AND value->>'historyDigest'=value->>'payloadHash';
 EXCEPTION WHEN OTHERS THEN RETURN false; END; $$;
--> statement-breakpoint
ALTER TABLE runtime_checkpoints ADD CONSTRAINT runtime_checkpoint_safe_codec CHECK(runtime_checkpoint_safe(envelope) IS TRUE);
--> statement-breakpoint
ALTER TABLE runtime_checkpoints ADD CONSTRAINT runtime_checkpoint_envelope_hash CHECK(envelope_hash='sha256:'||encode(sha256(convert_to(runtime_checkpoint_canonical(envelope),'UTF8')),'hex'));
--> statement-breakpoint
ALTER TABLE runtime_lifecycle_steps ADD CONSTRAINT runtime_lifecycle_sealed_needs_checkpoint CHECK(phase NOT IN ('sealed','releasing','released','restoring','known','attached') OR checkpoint_id IS NOT NULL);
--> statement-breakpoint
CREATE FUNCTION protect_lifecycle_evidence() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF (OLD.checkpoint_id IS NOT NULL AND OLD.checkpoint_id IS DISTINCT FROM NEW.checkpoint_id) OR (OLD.known_result IS NOT NULL AND OLD.known_result IS DISTINCT FROM NEW.known_result) THEN RAISE EXCEPTION USING ERRCODE='23514',MESSAGE='Lifecycle sealed/known evidence is immutable'; END IF; RETURN NEW; END; $$;
--> statement-breakpoint
CREATE TRIGGER lifecycle_evidence_immutable BEFORE UPDATE ON runtime_lifecycle_steps FOR EACH ROW EXECUTE FUNCTION protect_lifecycle_evidence();
