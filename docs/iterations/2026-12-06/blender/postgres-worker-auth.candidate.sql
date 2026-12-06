-- Apply after postgres-migration.candidate.sql on a verified deployment only.
-- Historical fixture enrollments with NULL credentials cannot authenticate.
ALTER TABLE canvas_blender_enrollments ADD COLUMN callback_token_sha256 text
  UNIQUE CHECK (callback_token_sha256 ~ '^[0-9a-f]{64}$');
CREATE FUNCTION enforce_canvas_blender_credential_immutability() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.id IS DISTINCT FROM OLD.id OR NEW.worker_subject IS DISTINCT FROM OLD.worker_subject
    OR NEW.callback_token_sha256 IS DISTINCT FROM OLD.callback_token_sha256
    OR (OLD.revoked_at IS NOT NULL AND NEW.revoked_at IS DISTINCT FROM OLD.revoked_at) THEN
    RAISE EXCEPTION 'Canvas Blender enrollment credential and revocation are immutable';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER canvas_blender_credential_immutability
BEFORE UPDATE ON canvas_blender_enrollments
FOR EACH ROW EXECUTE FUNCTION enforce_canvas_blender_credential_immutability();
