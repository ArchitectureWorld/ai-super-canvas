ALTER TYPE "runtime_kind" RENAME TO "runtime_kind_v0012";
CREATE TYPE "runtime_kind" AS ENUM(
  'fake',
  'hermes-acp',
  'letta',
  'langgraph',
  'canvas-native',
  'family-federation'
);
ALTER TABLE "agent_bindings"
  ALTER COLUMN "runtime_kind" TYPE "runtime_kind"
  USING "runtime_kind"::text::"runtime_kind";
ALTER TABLE "model_catalog_entries"
  ALTER COLUMN "runtime_kind" TYPE "runtime_kind"
  USING "runtime_kind"::text::"runtime_kind";
DROP TYPE "runtime_kind_v0012";

ALTER TYPE "run_status" ADD VALUE 'result_unavailable';
CREATE TYPE "agent_authority" AS ENUM('local', 'family');
CREATE TYPE "agent_grant_source" AS ENUM('local', 'family');
CREATE TYPE "family_runtime_session_state" AS ENUM('unbound', 'bound');
CREATE TYPE "family_invocation_state" AS ENUM(
  'prepared',
  'dispatching',
  'succeeded',
  'failed',
  'result_unavailable'
);
CREATE TYPE "transcript_gap_kind" AS ENUM('family_result_unavailable');

ALTER TABLE "agents" ALTER COLUMN "owner_account_id" DROP NOT NULL;
ALTER TABLE "agents"
  ADD COLUMN "authority" "agent_authority" DEFAULT 'local' NOT NULL;
ALTER TABLE "agents"
  ADD CONSTRAINT "agents_authority_owner_check" CHECK (
    ("authority" = 'local' AND "owner_account_id" IS NOT NULL)
    OR ("authority" = 'family' AND "owner_account_id" IS NULL)
  );

ALTER TABLE "agent_access_grants"
  ALTER COLUMN "granted_by_account_id" DROP NOT NULL;
ALTER TABLE "agent_access_grants"
  ADD COLUMN "source" "agent_grant_source" DEFAULT 'local' NOT NULL,
  ADD COLUMN "family_service_ref" text,
  ADD COLUMN "family_assignment_version" bigint,
  ADD COLUMN "family_context_version" bigint,
  ADD COLUMN "validated_at" timestamp with time zone;
ALTER TABLE "agent_access_grants"
  ADD CONSTRAINT "agent_access_grants_source_check" CHECK (
    (
      "source" = 'local'
      AND "granted_by_account_id" IS NOT NULL
      AND "family_service_ref" IS NULL
      AND "family_assignment_version" IS NULL
      AND "family_context_version" IS NULL
      AND "validated_at" IS NULL
    )
    OR
    (
      "source" = 'family'
      AND "granted_by_account_id" IS NULL
      AND "family_service_ref" IS NOT NULL
      AND "family_service_ref" ~ '^service:[a-z0-9][a-z0-9._:-]{1,126}$'
      AND "family_assignment_version" IS NOT NULL
      AND "family_assignment_version" BETWEEN 1 AND 9007199254740991
      AND "family_context_version" IS NOT NULL
      AND "family_context_version" BETWEEN 1 AND 9007199254740991
      AND "validated_at" IS NOT NULL
    )
  );

ALTER TABLE "agent_bindings"
  ADD CONSTRAINT "agent_bindings_family_runtime_check" CHECK (
    "runtime_kind" <> 'family-federation'
    OR (
      "external_agent_ref" IS NOT NULL
      AND "external_agent_ref" ~ '^agent:[a-z0-9][a-z0-9._:-]{1,126}$'
      AND "endpoint_ref" IS NULL
      AND "secret_ref" IS NULL
      AND "isolation_key" = ('family-agent:' || "external_agent_ref")
    )
  );

ALTER TABLE "runs"
  ALTER COLUMN "runtime_session_ref_id" DROP NOT NULL,
  ALTER COLUMN "runtime_session_external_ref" DROP NOT NULL,
  ALTER COLUMN "expected_history_digest" DROP NOT NULL;
ALTER TABLE "runs"
  ADD CONSTRAINT "runs_runtime_session_ref_pair" CHECK (
    (
      "runtime_session_ref_id" IS NULL
      AND "runtime_session_external_ref" IS NULL
    )
    OR
    (
      "runtime_session_ref_id" IS NOT NULL
      AND "runtime_session_external_ref" IS NOT NULL
    )
  );

CREATE UNIQUE INDEX "session_runtime_external_ref_unique"
  ON "session_runtime_refs" USING btree ("external_session_ref");

CREATE TABLE "family_canvas_spaces" (
  "account_id" uuid PRIMARY KEY NOT NULL REFERENCES "accounts"("id"),
  "workspace_id" uuid NOT NULL UNIQUE REFERENCES "workspaces"("id"),
  "workflow_id" uuid NOT NULL UNIQUE REFERENCES "workflows"("id"),
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);

CREATE TABLE "family_runtime_sessions" (
  "session_id" uuid PRIMARY KEY NOT NULL
    REFERENCES "sessions"("id") ON DELETE CASCADE,
  "account_id" uuid NOT NULL REFERENCES "accounts"("id"),
  "agent_binding_id" uuid NOT NULL REFERENCES "agent_bindings"("id"),
  "family_ref" text NOT NULL,
  "family_person_ref" text NOT NULL,
  "family_agent_ref" text NOT NULL,
  "local_session_ref" text NOT NULL UNIQUE,
  "state" "family_runtime_session_state" DEFAULT 'unbound' NOT NULL,
  "external_session_ref" text UNIQUE,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "family_runtime_sessions_session_binding_unique"
    UNIQUE("session_id", "agent_binding_id"),
  CONSTRAINT "family_runtime_sessions_session_binding_fk"
    FOREIGN KEY("session_id", "agent_binding_id")
    REFERENCES "sessions"("id", "agent_binding_id"),
  CONSTRAINT "family_runtime_sessions_scope_check" CHECK (
    "family_ref" ~ '^family:[a-z0-9][a-z0-9._:-]{1,126}$'
    AND "family_person_ref" ~ '^person:[a-z0-9][a-z0-9._:-]{1,126}$'
    AND "family_agent_ref" ~ '^agent:[a-z0-9][a-z0-9._:-]{1,126}$'
    AND "local_session_ref" ~ '^local-session:[a-z0-9][a-z0-9._:-]{1,126}$'
    AND (
      "external_session_ref" IS NULL
      OR "external_session_ref" ~ '^external-session:[a-z0-9][a-z0-9._:-]{1,126}$'
    )
  ),
  CONSTRAINT "family_runtime_sessions_state_check" CHECK (
    ("state" = 'unbound' AND "external_session_ref" IS NULL)
    OR ("state" = 'bound' AND "external_session_ref" IS NOT NULL)
  )
);

CREATE TABLE "family_runtime_invocations" (
  "run_id" uuid PRIMARY KEY NOT NULL REFERENCES "runs"("id") ON DELETE CASCADE,
  "session_id" uuid NOT NULL REFERENCES "sessions"("id") ON DELETE CASCADE,
  "invocation_ref" text NOT NULL UNIQUE,
  "correlation_ref" text NOT NULL UNIQUE,
  "request_sha256" text NOT NULL,
  "service_ref" text NOT NULL,
  "product" text NOT NULL,
  "family_ref" text NOT NULL,
  "family_person_ref" text NOT NULL,
  "family_agent_ref" text NOT NULL,
  "local_session_ref" text NOT NULL,
  "timeout_ms" integer NOT NULL,
  "requested_at" timestamp with time zone,
  "uncertain_until" timestamp with time zone,
  "state" "family_invocation_state" NOT NULL,
  "requested_external_session_ref" text,
  "result_external_session_ref" text,
  "safe_error_code" text,
  "completed_at" timestamp with time zone,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "family_runtime_invocations_session_run_fk"
    FOREIGN KEY("session_id", "run_id") REFERENCES "runs"("session_id", "id"),
  CONSTRAINT "family_runtime_invocations_scope_check" CHECK (
    "request_sha256" ~ '^[a-f0-9]{64}$'
    AND "service_ref" ~ '^service:[a-z0-9][a-z0-9._:-]{1,126}$'
    AND "product" = 'canvas'
    AND "family_ref" ~ '^family:[a-z0-9][a-z0-9._:-]{1,126}$'
    AND "family_person_ref" ~ '^person:[a-z0-9][a-z0-9._:-]{1,126}$'
    AND "family_agent_ref" ~ '^agent:[a-z0-9][a-z0-9._:-]{1,126}$'
    AND "local_session_ref" ~ '^local-session:[a-z0-9][a-z0-9._:-]{1,126}$'
    AND (
      "requested_external_session_ref" IS NULL
      OR "requested_external_session_ref" ~ '^external-session:[a-z0-9][a-z0-9._:-]{1,126}$'
    )
    AND (
      "result_external_session_ref" IS NULL
      OR "result_external_session_ref" ~ '^external-session:[a-z0-9][a-z0-9._:-]{1,126}$'
    )
    AND (
      "safe_error_code" IS NULL
      OR "safe_error_code" ~ '^[A-Z][A-Z0-9_]{2,63}$'
    )
  ),
  CONSTRAINT "family_runtime_invocations_timeout_check" CHECK (
    "timeout_ms" BETWEEN 1000 AND 300000
    AND ("requested_at" IS NULL OR "uncertain_until" >= "requested_at")
  ),
  CONSTRAINT "family_runtime_invocations_state_check" CHECK (
    (
      "state" = 'prepared'
      AND "requested_at" IS NULL
      AND "uncertain_until" IS NULL
      AND "result_external_session_ref" IS NULL
      AND "safe_error_code" IS NULL
      AND "completed_at" IS NULL
    )
    OR
    (
      "state" = 'dispatching'
      AND "requested_at" IS NOT NULL
      AND "uncertain_until" IS NOT NULL
      AND "result_external_session_ref" IS NULL
      AND "safe_error_code" IS NULL
      AND "completed_at" IS NULL
    )
    OR
    (
      "state" IN ('succeeded', 'result_unavailable')
      AND "requested_at" IS NOT NULL
      AND "uncertain_until" IS NOT NULL
      AND "result_external_session_ref" IS NOT NULL
      AND "safe_error_code" IS NULL
      AND "completed_at" IS NOT NULL
    )
    OR
    (
      "state" = 'failed'
      AND "requested_at" IS NOT NULL
      AND "uncertain_until" IS NOT NULL
      AND "result_external_session_ref" IS NULL
      AND "safe_error_code" IS NOT NULL
      AND "completed_at" IS NOT NULL
    )
  ),
  CONSTRAINT "family_runtime_invocations_external_ref_check" CHECK (
    "result_external_session_ref" IS NULL
    OR "requested_external_session_ref" IS NULL
    OR "result_external_session_ref" = "requested_external_session_ref"
  )
);

CREATE INDEX "family_runtime_invocations_state_uncertain_idx"
  ON "family_runtime_invocations" USING btree ("state", "uncertain_until");
CREATE INDEX "family_runtime_invocations_session_created_idx"
  ON "family_runtime_invocations" USING btree ("session_id", "created_at" DESC);

CREATE TABLE "session_transcript_gaps" (
  "id" uuid PRIMARY KEY NOT NULL,
  "session_id" uuid NOT NULL REFERENCES "sessions"("id") ON DELETE CASCADE,
  "run_id" uuid NOT NULL UNIQUE,
  "kind" "transcript_gap_kind" NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "session_transcript_gaps_session_run_unique"
    UNIQUE("session_id", "run_id"),
  CONSTRAINT "session_transcript_gaps_session_run_fk"
    FOREIGN KEY("session_id", "run_id") REFERENCES "runs"("session_id", "id")
    ON DELETE CASCADE
);

CREATE FUNCTION "assert_transcript_gap_result_unavailable"("checked_run_id" uuid)
RETURNS void
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  "run_status_value" text;
  "gap_count" bigint;
  "matching_gap_count" bigint;
BEGIN
  SELECT "status"::text
  INTO "run_status_value"
  FROM public.runs
  WHERE "id" = "checked_run_id";

  IF NOT FOUND THEN
    RETURN;
  END IF;

  SELECT
    count(*),
    count(*) FILTER (WHERE "kind"::text = 'family_result_unavailable')
  INTO "gap_count", "matching_gap_count"
  FROM public.session_transcript_gaps
  WHERE "run_id" = "checked_run_id";

  IF "run_status_value" = 'result_unavailable' THEN
    IF "gap_count" = 1 AND "matching_gap_count" = 1 THEN
      RETURN;
    END IF;
  ELSIF "gap_count" = 0 THEN
    RETURN;
  END IF;

  RAISE EXCEPTION USING
    ERRCODE = '23514',
    CONSTRAINT = 'session_transcript_gaps_result_unavailable',
    MESSAGE = 'Run status and transcript gap must form an exact result-unavailable pair';
END;
$$;

CREATE FUNCTION "validate_transcript_gap_result_unavailable_trigger"()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    PERFORM public.assert_transcript_gap_result_unavailable(OLD.run_id);
    RETURN OLD;
  END IF;

  IF TG_OP = 'UPDATE' AND OLD.run_id IS DISTINCT FROM NEW.run_id THEN
    PERFORM public.assert_transcript_gap_result_unavailable(OLD.run_id);
  END IF;
  PERFORM public.assert_transcript_gap_result_unavailable(NEW.run_id);
  RETURN NEW;
END;
$$;

CREATE CONSTRAINT TRIGGER "session_transcript_gaps_result_unavailable"
AFTER INSERT OR UPDATE OR DELETE ON "session_transcript_gaps"
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW
EXECUTE FUNCTION "validate_transcript_gap_result_unavailable_trigger"();

CREATE FUNCTION "validate_run_transcript_gap_result_unavailable_trigger"()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  PERFORM public.assert_transcript_gap_result_unavailable(NEW.id);
  RETURN NEW;
END;
$$;

CREATE CONSTRAINT TRIGGER "runs_transcript_gap_result_unavailable"
AFTER INSERT OR UPDATE ON "runs"
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW
EXECUTE FUNCTION "validate_run_transcript_gap_result_unavailable_trigger"();

CREATE OR REPLACE FUNCTION "protect_run_runtime_input_snapshot"()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF OLD.runtime_session_ref_id IS NOT DISTINCT FROM NEW.runtime_session_ref_id
    AND OLD.runtime_session_external_ref IS NOT DISTINCT FROM NEW.runtime_session_external_ref
    AND OLD.expected_history_digest IS NOT DISTINCT FROM NEW.expected_history_digest
    AND OLD.runtime_binding_snapshot IS NOT DISTINCT FROM NEW.runtime_binding_snapshot THEN
    RETURN NEW;
  END IF;

  IF OLD.runtime_session_ref_id IS NULL
    AND OLD.runtime_session_external_ref IS NULL
    AND OLD.expected_history_digest IS NULL
    AND OLD.runtime_binding_snapshot IS NOT DISTINCT FROM NEW.runtime_binding_snapshot
    AND NEW.runtime_session_ref_id IS NOT NULL
    AND NEW.runtime_session_external_ref IS NOT NULL
    AND NEW.expected_history_digest IS NULL
    AND EXISTS (
      SELECT 1
      FROM public.agent_bindings AS binding
      JOIN public.family_runtime_invocations AS invocation
        ON invocation.run_id = NEW.id
       AND invocation.state::text IN ('succeeded', 'result_unavailable')
       AND invocation.result_external_session_ref = NEW.runtime_session_external_ref
      JOIN public.family_runtime_sessions AS family_session
        ON family_session.session_id = NEW.session_id
       AND family_session.agent_binding_id = NEW.agent_binding_id
       AND family_session.state::text = 'bound'
       AND family_session.external_session_ref = NEW.runtime_session_external_ref
      JOIN public.session_runtime_refs AS runtime_ref
        ON runtime_ref.id = NEW.runtime_session_ref_id
       AND runtime_ref.session_id = NEW.session_id
       AND runtime_ref.agent_binding_id = NEW.agent_binding_id
       AND runtime_ref.external_session_ref = NEW.runtime_session_external_ref
       AND runtime_ref.metadata =
         '{"historyAuthority":"external","localHistoryDigest":null}'::jsonb
      WHERE binding.id = NEW.agent_binding_id
        AND binding.runtime_kind::text = 'family-federation'
    ) THEN
    RETURN NEW;
  END IF;

  RAISE EXCEPTION USING
    ERRCODE = '23514',
    CONSTRAINT = 'runs_runtime_input_snapshot_immutable',
    MESSAGE = 'Run Runtime input snapshot is immutable';
END;
$$;
