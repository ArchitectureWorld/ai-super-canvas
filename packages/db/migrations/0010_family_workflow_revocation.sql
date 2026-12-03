ALTER TABLE "family_workflow_integrations" ADD COLUMN "revoked_at" timestamp with time zone;

ALTER TABLE "family_workflow_integrations"
  DROP CONSTRAINT "family_workflow_integrations_status";
ALTER TABLE "family_workflow_integrations"
  ADD CONSTRAINT "family_workflow_integrations_status"
  CHECK ("status" IN ('prepared', 'ready', 'revoked'));

ALTER TABLE "family_workflow_integrations"
  DROP CONSTRAINT "family_workflow_integrations_ready_session";
ALTER TABLE "family_workflow_integrations"
  ADD CONSTRAINT "family_workflow_integrations_ready_session"
  CHECK (
    ("status" = 'prepared' AND "root_session_id" IS NULL AND "revoked_at" IS NULL)
    OR ("status" = 'ready' AND "root_session_id" IS NOT NULL AND "revoked_at" IS NULL)
    OR ("status" = 'revoked' AND "root_session_id" IS NOT NULL AND "revoked_at" IS NOT NULL)
  );
