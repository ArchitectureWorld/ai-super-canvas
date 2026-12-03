CREATE FUNCTION protect_run_retry_lineage() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$ BEGIN IF OLD.previous_run_id IS DISTINCT FROM NEW.previous_run_id THEN RAISE EXCEPTION USING ERRCODE='23514',CONSTRAINT='runs_retry_lineage_immutable',MESSAGE='Run retry lineage is immutable'; END IF; RETURN NEW; END; $$;
--> statement-breakpoint
CREATE TRIGGER protect_run_retry_lineage_trigger BEFORE UPDATE ON runs FOR EACH ROW EXECUTE FUNCTION protect_run_retry_lineage();
