CREATE FUNCTION runtime_checkpoint_metadata(value jsonb) RETURNS boolean LANGUAGE plpgsql IMMUTABLE STRICT AS $$ DECLARE key text; row jsonb; BEGIN
 FOR key IN SELECT unnest(ARRAY['workflowId','sessionId','sourceRuntimeRefId','agentBindingId','configRevisionId','configHash','historyDigest','payloadHash','runtimeKind','runtimeVersion','adapterVersion']) LOOP
  IF (jsonb_typeof(value->key)='string' AND length(value->>key)>0) IS NOT TRUE THEN RETURN false; END IF;
 END LOOP;
 IF (jsonb_typeof(value->'version')='number' AND value->>'version'='1' AND jsonb_typeof(value->'configVersion')='number' AND (value->>'configVersion')::numeric>=1 AND trunc((value->>'configVersion')::numeric)=(value->>'configVersion')::numeric AND jsonb_typeof(value->'transcriptVersion')='number' AND (value->>'transcriptVersion')::numeric>=0 AND trunc((value->>'transcriptVersion')::numeric)=(value->>'transcriptVersion')::numeric AND value->>'configHash' ~ '^sha256:[a-f0-9]{64}$' AND value->>'historyDigest' ~ '^sha256:[a-f0-9]{64}$' AND value->>'payloadHash' ~ '^sha256:[a-f0-9]{64}$' AND (value->'forkReceiptHash'='null'::jsonb OR (jsonb_typeof(value->'forkReceiptHash')='string' AND value->>'forkReceiptHash' ~ '^sha256:[a-f0-9]{64}$'))) IS NOT TRUE THEN RETURN false; END IF;
 FOR row IN SELECT jsonb_array_elements(value #> '{snapshot,payload}') LOOP IF (jsonb_typeof(row->'role')='string' AND row->>'role' IN ('user','assistant','system','tool')) IS NOT TRUE THEN RETURN false; END IF; END LOOP;
 RETURN true; EXCEPTION WHEN OTHERS THEN RETURN false; END; $$;
--> statement-breakpoint
ALTER TABLE runtime_checkpoints ADD CONSTRAINT runtime_checkpoint_metadata_types CHECK(runtime_checkpoint_metadata(envelope) IS TRUE);
