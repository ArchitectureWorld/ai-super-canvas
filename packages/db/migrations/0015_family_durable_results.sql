ALTER TABLE family_runtime_invocations
  ADD COLUMN result_protocol_version integer NOT NULL DEFAULT 0 CHECK(result_protocol_version IN (0,1)),
  ADD COLUMN result_sha256 text CHECK(result_sha256 IS NULL OR result_sha256 ~ '^[a-f0-9]{64}$');
ALTER TABLE family_runtime_invocations ADD CONSTRAINT family_durable_result_required
  CHECK(result_protocol_version = 0 OR state <> 'succeeded' OR result_sha256 IS NOT NULL);
CREATE FUNCTION guard_family_durable_result_intent() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF NEW.result_protocol_version IS DISTINCT FROM OLD.result_protocol_version OR
   (OLD.result_sha256 IS NOT NULL AND NEW.result_sha256 IS DISTINCT FROM OLD.result_sha256) THEN
   RAISE EXCEPTION 'Family durable result intent is immutable';
 END IF;
 RETURN NEW;
END;
$$;
CREATE TRIGGER family_durable_result_intent_immutable BEFORE UPDATE ON family_runtime_invocations
 FOR EACH ROW EXECUTE FUNCTION guard_family_durable_result_intent();
