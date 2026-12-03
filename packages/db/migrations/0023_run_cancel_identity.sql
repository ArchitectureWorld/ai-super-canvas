CREATE FUNCTION protect_run_cancel_identity()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF OLD.account_id IS DISTINCT FROM NEW.account_id
    OR OLD.workflow_id IS DISTINCT FROM NEW.workflow_id
    OR OLD.session_id IS DISTINCT FROM NEW.session_id
    OR OLD.run_id IS DISTINCT FROM NEW.run_id
    OR OLD.operation IS DISTINCT FROM NEW.operation
    OR OLD.command_key IS DISTINCT FROM NEW.command_key
    OR OLD.payload_canonical IS DISTINCT FROM NEW.payload_canonical
    OR OLD.payload_hash IS DISTINCT FROM NEW.payload_hash
    OR OLD.created_at IS DISTINCT FROM NEW.created_at THEN
    RAISE EXCEPTION USING
      ERRCODE = '23514',
      CONSTRAINT = 'run_cancel_commands_identity_immutable',
      MESSAGE = 'Cancellation identity and canonical requestor payload are immutable';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER protect_run_cancel_identity_trigger
BEFORE UPDATE ON run_cancel_commands
FOR EACH ROW EXECUTE FUNCTION protect_run_cancel_identity();
