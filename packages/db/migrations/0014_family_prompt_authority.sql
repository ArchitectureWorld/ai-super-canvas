ALTER TABLE "runs"
  ADD CONSTRAINT "runs_id_trigger_message_unique" UNIQUE("id", "trigger_message_id");
ALTER TABLE "command_receipts"
  ADD CONSTRAINT "command_receipts_id_result_unique" UNIQUE("id", "result_id");

ALTER TABLE "family_runtime_invocations" ADD COLUMN "command_receipt_id" uuid;
ALTER TABLE "family_runtime_invocations" ADD COLUMN "prompt_message_id" uuid;
ALTER TABLE "family_runtime_invocations" ADD COLUMN "prompt_sha256" text;

DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM public.family_runtime_invocations AS invocation
    JOIN public.runs AS run ON run.id = invocation.run_id
    JOIN public.sessions AS session ON session.id = run.session_id
    WHERE (
      SELECT pg_catalog.count(*)
      FROM public.command_receipts AS candidate
      WHERE candidate.command_type = 'start-run'
        AND candidate.result_type = 'run'
        AND candidate.result_id = run.id
    ) <> 1
    OR NOT EXISTS (
      SELECT 1
      FROM public.command_receipts AS receipt
      JOIN public.messages AS message
        ON message.id = run.trigger_message_id
       AND message.session_id = run.session_id
       AND message.workflow_id = session.workflow_id
      WHERE receipt.command_type = 'start-run'
        AND receipt.result_type = 'run'
        AND receipt.result_id = run.id
        AND receipt.result_payload IS NOT NULL
        AND receipt.account_id = message.actor_account_id
        AND receipt.workflow_id = session.workflow_id
        AND message.role::text = 'user'
        AND message.status = 'completed'
        AND pg_catalog.jsonb_typeof(message.content) = 'string'
        AND receipt.payload_hash = 'sha256:' || pg_catalog.encode(
          pg_catalog.sha256(pg_catalog.convert_to(receipt.payload_canonical, 'UTF8')),
          'hex'
        )
        AND receipt.payload_canonical =
          '{"content":' || message.content::text ||
          ',"idempotencyKey":' || pg_catalog.to_json(run.idempotency_key)::text ||
          ',"sessionId":' || pg_catalog.to_json(run.session_id::text)::text || '}'
        AND receipt.result_payload = pg_catalog.jsonb_build_object(
          'commandReceiptId', receipt.id,
          'phase', 'canvas_prepared',
          'workflowId', session.workflow_id,
          'sessionId', run.session_id,
          'runId', run.id,
          'status', 'queued',
          'prompt', pg_catalog.jsonb_build_object(
            'canvasMessageId', message.id,
            'role', 'user',
            'content', message.content
          ),
          'runtime', pg_catalog.jsonb_build_object(
            'binding', run.runtime_binding_snapshot,
            'externalSessionRef', NULL,
            'expectedHistoryDigest', run.expected_history_digest,
            'model', run.model_snapshot,
            'toolPolicy', run.tool_policy_snapshot,
            'context', run.context_policy_snapshot
          ),
          'family', pg_catalog.jsonb_build_object(
            'serviceRef', invocation.service_ref,
            'product', invocation.product,
            'familyRef', invocation.family_ref,
            'personRef', invocation.family_person_ref,
            'agentRef', invocation.family_agent_ref,
            'localSessionRef', invocation.local_session_ref
          )
        )
    )
  ) THEN
    RAISE EXCEPTION USING ERRCODE = '23514',
      CONSTRAINT = 'family_prompt_authority_backfill_invalid',
      MESSAGE = 'legacy Family prompt authority is inconsistent';
  END IF;
END;
$$;

WITH authority AS (
  SELECT invocation.run_id, receipt.id AS receipt_id, message.id AS message_id,
    pg_catalog.encode(
      pg_catalog.sha256(pg_catalog.convert_to(message.content::text, 'UTF8')),
      'hex'
    ) AS prompt_sha256
  FROM public.family_runtime_invocations AS invocation
  JOIN public.runs AS run ON run.id = invocation.run_id
  JOIN public.messages AS message ON message.id = run.trigger_message_id
  JOIN public.command_receipts AS receipt
    ON receipt.command_type = 'start-run'
   AND receipt.result_type = 'run'
   AND receipt.result_id = run.id
)
UPDATE public.family_runtime_invocations AS invocation
SET command_receipt_id = authority.receipt_id,
    prompt_message_id = authority.message_id,
    prompt_sha256 = authority.prompt_sha256
FROM authority WHERE invocation.run_id = authority.run_id;

ALTER TABLE public.command_receipts DISABLE TRIGGER command_receipts_validate_update;

WITH authority AS (
  SELECT receipt.id AS receipt_id, receipt.workflow_id, run.id AS run_id,
    run.session_id, run.idempotency_key, message.id AS message_id,
    pg_catalog.encode(
      pg_catalog.sha256(pg_catalog.convert_to(message.content::text, 'UTF8')),
      'hex'
    ) AS prompt_sha256
  FROM public.family_runtime_invocations AS invocation
  JOIN public.runs AS run ON run.id = invocation.run_id
  JOIN public.messages AS message ON message.id = run.trigger_message_id
  JOIN public.command_receipts AS receipt ON receipt.id = invocation.command_receipt_id
), canonical AS (
  SELECT authority.*,
    '{"idempotencyKey":' || pg_catalog.to_json(authority.idempotency_key)::text ||
    ',"promptSha256":' || pg_catalog.to_json(authority.prompt_sha256)::text ||
    ',"sessionId":' || pg_catalog.to_json(authority.session_id::text)::text || '}'
      AS payload_canonical
  FROM authority
)
UPDATE public.command_receipts AS receipt
SET payload_canonical = canonical.payload_canonical,
    payload_hash = 'sha256:' || pg_catalog.encode(
      pg_catalog.sha256(pg_catalog.convert_to(canonical.payload_canonical, 'UTF8')),
      'hex'
    ),
    result_payload = pg_catalog.jsonb_build_object(
      'familyRunResultVersion', 1,
      'commandReceiptId', canonical.receipt_id,
      'workflowId', canonical.workflow_id,
      'sessionId', canonical.session_id,
      'runId', canonical.run_id,
      'messageId', canonical.message_id
    )
FROM canonical WHERE receipt.id = canonical.receipt_id;

ALTER TABLE public.command_receipts ENABLE TRIGGER command_receipts_validate_update;

ALTER TABLE public.family_runtime_invocations ALTER COLUMN command_receipt_id SET NOT NULL;
ALTER TABLE public.family_runtime_invocations ALTER COLUMN prompt_message_id SET NOT NULL;
ALTER TABLE public.family_runtime_invocations ALTER COLUMN prompt_sha256 SET NOT NULL;
ALTER TABLE public.family_runtime_invocations
  ADD CONSTRAINT "family_runtime_invocations_command_receipt_unique"
    UNIQUE("command_receipt_id"),
  ADD CONSTRAINT "family_runtime_invocations_prompt_message_unique"
    UNIQUE("prompt_message_id"),
  ADD CONSTRAINT "family_runtime_invocations_prompt_sha_check"
    CHECK("prompt_sha256" ~ '^[a-f0-9]{64}$'),
  ADD CONSTRAINT "family_runtime_invocations_receipt_run_fk"
    FOREIGN KEY("command_receipt_id", "run_id")
    REFERENCES public."command_receipts"("id", "result_id")
    DEFERRABLE INITIALLY DEFERRED,
  ADD CONSTRAINT "family_runtime_invocations_run_prompt_fk"
    FOREIGN KEY("run_id", "prompt_message_id")
    REFERENCES public.runs("id", "trigger_message_id"),
  ADD CONSTRAINT "family_runtime_invocations_session_prompt_fk"
    FOREIGN KEY("session_id", "prompt_message_id")
    REFERENCES public.messages("session_id", "id");

CREATE FUNCTION public.assert_family_prompt_authority(checked_run_id uuid)
RETURNS void LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  authority record;
  receipt_count integer;
  expected_canonical text;
  expected_result jsonb;
BEGIN
  SELECT pg_catalog.count(*)::integer INTO receipt_count
  FROM public.command_receipts AS receipt
  WHERE receipt.command_type = 'start-run'
    AND receipt.result_type = 'run'
    AND receipt.result_id = checked_run_id;

  SELECT invocation.*, run.agent_binding_id, run.idempotency_key,
    run.trigger_message_id, run.status::text AS run_status,
    run.runtime_binding_snapshot, run.runtime_session_external_ref,
    run.expected_history_digest, run.model_snapshot,
    run.tool_policy_snapshot, run.context_policy_snapshot,
    session.workflow_id, session.created_by_account_id,
    receipt.account_id AS receipt_account_id,
    receipt.workflow_id AS receipt_workflow_id,
    receipt.command_type AS receipt_command_type,
    receipt.result_type AS receipt_result_type,
    receipt.result_id AS receipt_result_id,
    receipt.orchestration_phase, receipt.payload_hash,
    receipt.payload_canonical, receipt.result_payload,
    message.actor_account_id, message.workflow_id AS message_workflow_id,
    message.session_id AS message_session_id,
    message.role::text AS message_role, message.status AS message_status,
    message.content,
    family_session.account_id AS family_account_id,
    family_session.agent_binding_id AS family_binding_id,
    family_session.family_ref AS session_family_ref,
    family_session.family_person_ref AS session_person_ref,
    family_session.family_agent_ref AS session_agent_ref,
    family_session.local_session_ref AS session_local_ref,
    family_session.external_session_ref AS family_external_ref,
    binding.agent_id AS binding_agent_id,
    binding.runtime_kind::text AS binding_runtime_kind,
    binding.external_agent_ref AS binding_external_agent_ref,
    binding.isolation_key AS binding_isolation_key,
    binding.endpoint_ref AS binding_endpoint_ref,
    binding.secret_ref AS binding_secret_ref
  INTO authority
  FROM public.family_runtime_invocations AS invocation
  JOIN public.runs AS run ON run.id = invocation.run_id
  JOIN public.sessions AS session ON session.id = run.session_id
  JOIN public.command_receipts AS receipt ON receipt.id = invocation.command_receipt_id
  JOIN public.messages AS message ON message.id = invocation.prompt_message_id
  JOIN public.family_runtime_sessions AS family_session
    ON family_session.session_id = invocation.session_id
  JOIN public.agent_bindings AS binding ON binding.id = run.agent_binding_id
  WHERE invocation.run_id = checked_run_id;

  IF NOT FOUND THEN
    IF EXISTS (
      SELECT 1
      FROM public.runs AS orphaned_run
      WHERE orphaned_run.id = checked_run_id
        AND (
          orphaned_run.runtime_binding_snapshot ->> 'runtimeKind'
            = 'family-federation'
          OR EXISTS (
            SELECT 1
            FROM public.agent_bindings AS orphaned_binding
            WHERE orphaned_binding.id = orphaned_run.agent_binding_id
              AND orphaned_binding.runtime_kind::text = 'family-federation'
          )
        )
    ) THEN
      RAISE EXCEPTION USING ERRCODE = '23514',
        CONSTRAINT = 'family_prompt_authority_orphaned',
        MESSAGE = 'Family prompt authority is orphaned';
    END IF;
    RETURN;
  END IF;

  expected_canonical :=
    '{"idempotencyKey":' || pg_catalog.to_json(authority.idempotency_key)::text ||
    ',"promptSha256":' || pg_catalog.to_json(authority.prompt_sha256)::text ||
    ',"sessionId":' || pg_catalog.to_json(authority.session_id::text)::text || '}';
  expected_result := pg_catalog.jsonb_build_object(
    'familyRunResultVersion', 1,
    'commandReceiptId', authority.command_receipt_id,
    'workflowId', authority.workflow_id,
    'sessionId', authority.session_id,
    'runId', authority.run_id,
    'messageId', authority.prompt_message_id
  );

  IF receipt_count <> 1
    OR authority.receipt_command_type <> 'start-run'
    OR authority.receipt_result_type <> 'run'
    OR authority.receipt_result_id <> authority.run_id
    OR authority.result_payload IS NULL
    OR authority.trigger_message_id <> authority.prompt_message_id
    OR authority.session_id <> authority.message_session_id
    OR authority.workflow_id <> authority.receipt_workflow_id
    OR authority.workflow_id <> authority.message_workflow_id
    OR authority.receipt_account_id <> authority.actor_account_id
    OR authority.receipt_account_id <> authority.created_by_account_id
    OR authority.receipt_account_id <> authority.family_account_id
    OR authority.message_role <> 'user'
    OR authority.message_status <> 'completed'
    OR pg_catalog.jsonb_typeof(authority.content) <> 'string'
    OR authority.prompt_sha256 <> pg_catalog.encode(
      pg_catalog.sha256(pg_catalog.convert_to(authority.content::text, 'UTF8')), 'hex'
    )
    OR authority.payload_canonical <> expected_canonical
    OR authority.payload_hash <> 'sha256:' || pg_catalog.encode(
      pg_catalog.sha256(pg_catalog.convert_to(expected_canonical, 'UTF8')), 'hex'
    )
    OR authority.result_payload <> expected_result
    OR authority.agent_binding_id <> authority.family_binding_id
    OR authority.binding_runtime_kind <> 'family-federation'
    OR authority.binding_endpoint_ref IS NOT NULL
    OR authority.binding_secret_ref IS NOT NULL
    OR authority.binding_external_agent_ref <> authority.family_agent_ref
    OR authority.binding_external_agent_ref <> authority.session_agent_ref
    OR authority.binding_isolation_key <> 'family-agent:' || authority.binding_external_agent_ref
    OR authority.runtime_binding_snapshot <> pg_catalog.jsonb_build_object(
      'canvasAgentBindingId', authority.agent_binding_id,
      'agentId', authority.binding_agent_id,
      'runtimeKind', authority.binding_runtime_kind,
      'isolationKey', authority.binding_isolation_key
    )
    OR authority.family_ref <> authority.session_family_ref
    OR authority.family_person_ref <> authority.session_person_ref
    OR authority.family_agent_ref <> authority.session_agent_ref
    OR authority.local_session_ref <> authority.session_local_ref
    OR (
      authority.requested_external_session_ref IS NOT NULL
      AND authority.requested_external_session_ref
        IS DISTINCT FROM authority.family_external_ref
    )
    OR (
      authority.result_external_session_ref IS NOT NULL
      AND authority.result_external_session_ref
        IS DISTINCT FROM authority.family_external_ref
    )
  THEN
    RAISE EXCEPTION USING ERRCODE = '23514',
      CONSTRAINT = 'family_prompt_authority_invalid',
      MESSAGE = 'Family prompt authority is inconsistent';
  END IF;
END;
$$;

CREATE FUNCTION public.protect_family_run_authority()
RETURNS trigger LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  new_binding_runtime_kind text;
  old_binding_runtime_kind text;
BEGIN
  SELECT binding.runtime_kind::text
  INTO new_binding_runtime_kind
  FROM public.agent_bindings AS binding
  WHERE binding.id = NEW.agent_binding_id;

  IF (
    new_binding_runtime_kind = 'family-federation'
    OR NEW.runtime_binding_snapshot ->> 'runtimeKind' = 'family-federation'
  ) AND new_binding_runtime_kind IS DISTINCT FROM
    NEW.runtime_binding_snapshot ->> 'runtimeKind'
  THEN
    RAISE EXCEPTION USING ERRCODE = '23514',
      CONSTRAINT = 'family_run_identity_mismatch',
      MESSAGE = 'Family Run identity is inconsistent';
  END IF;

  IF TG_OP = 'INSERT' THEN
    RETURN NEW;
  END IF;

  SELECT binding.runtime_kind::text
  INTO old_binding_runtime_kind
  FROM public.agent_bindings AS binding
  WHERE binding.id = OLD.agent_binding_id;

  IF (
    OLD.runtime_binding_snapshot ->> 'runtimeKind' = 'family-federation'
    OR old_binding_runtime_kind = 'family-federation'
    OR EXISTS (
      SELECT 1 FROM public.family_runtime_invocations AS invocation
      WHERE invocation.run_id = OLD.id
    )
  ) AND (
    OLD.id IS DISTINCT FROM NEW.id
    OR OLD.session_id IS DISTINCT FROM NEW.session_id
    OR OLD.agent_binding_id IS DISTINCT FROM NEW.agent_binding_id
    OR OLD.config_revision_id IS DISTINCT FROM NEW.config_revision_id
    OR OLD.trigger_message_id IS DISTINCT FROM NEW.trigger_message_id
    OR OLD.idempotency_key IS DISTINCT FROM NEW.idempotency_key
    OR OLD.runtime_binding_snapshot IS DISTINCT FROM NEW.runtime_binding_snapshot
    OR OLD.model_snapshot IS DISTINCT FROM NEW.model_snapshot
    OR OLD.tool_policy_snapshot IS DISTINCT FROM NEW.tool_policy_snapshot
    OR OLD.context_policy_snapshot IS DISTINCT FROM NEW.context_policy_snapshot
    OR OLD.created_at IS DISTINCT FROM NEW.created_at
  ) THEN
    RAISE EXCEPTION USING ERRCODE = '23514',
      CONSTRAINT = 'family_run_authority_immutable',
      MESSAGE = 'Family Run authority is immutable';
  END IF;
  RETURN NEW;
END; $$;
CREATE TRIGGER "protect_family_run_authority_trigger"
BEFORE INSERT OR UPDATE ON public.runs FOR EACH ROW
EXECUTE FUNCTION public.protect_family_run_authority();

CREATE FUNCTION public.protect_family_invocation_authority()
RETURNS trigger LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$ BEGIN
  IF OLD.run_id IS DISTINCT FROM NEW.run_id
    OR OLD.session_id IS DISTINCT FROM NEW.session_id
    OR OLD.invocation_ref IS DISTINCT FROM NEW.invocation_ref
    OR OLD.correlation_ref IS DISTINCT FROM NEW.correlation_ref
    OR OLD.request_sha256 IS DISTINCT FROM NEW.request_sha256
    OR OLD.service_ref IS DISTINCT FROM NEW.service_ref
    OR OLD.product IS DISTINCT FROM NEW.product
    OR OLD.family_ref IS DISTINCT FROM NEW.family_ref
    OR OLD.family_person_ref IS DISTINCT FROM NEW.family_person_ref
    OR OLD.family_agent_ref IS DISTINCT FROM NEW.family_agent_ref
    OR OLD.local_session_ref IS DISTINCT FROM NEW.local_session_ref
    OR OLD.timeout_ms IS DISTINCT FROM NEW.timeout_ms
    OR OLD.requested_external_session_ref IS DISTINCT FROM NEW.requested_external_session_ref
    OR OLD.command_receipt_id IS DISTINCT FROM NEW.command_receipt_id
    OR OLD.prompt_message_id IS DISTINCT FROM NEW.prompt_message_id
    OR OLD.prompt_sha256 IS DISTINCT FROM NEW.prompt_sha256
    OR OLD.created_at IS DISTINCT FROM NEW.created_at
    OR (OLD.requested_at IS NOT NULL AND OLD.requested_at IS DISTINCT FROM NEW.requested_at)
    OR (OLD.uncertain_until IS NOT NULL
      AND OLD.uncertain_until IS DISTINCT FROM NEW.uncertain_until)
    OR (OLD.result_external_session_ref IS NOT NULL
      AND OLD.result_external_session_ref IS DISTINCT FROM NEW.result_external_session_ref)
    OR (OLD.safe_error_code IS NOT NULL
      AND OLD.safe_error_code IS DISTINCT FROM NEW.safe_error_code)
    OR (OLD.completed_at IS NOT NULL AND OLD.completed_at IS DISTINCT FROM NEW.completed_at)
    OR NOT (
      OLD.state = NEW.state
      OR (OLD.state::text = 'prepared' AND NEW.state::text = 'dispatching')
      OR (OLD.state::text = 'dispatching'
        AND NEW.state::text IN ('succeeded', 'failed', 'result_unavailable'))
    )
  THEN
    RAISE EXCEPTION USING ERRCODE = '23514',
      CONSTRAINT = 'family_invocation_authority_immutable',
      MESSAGE = 'Family invocation authority is immutable';
  END IF;
  RETURN NEW;
END; $$;
CREATE TRIGGER "protect_family_invocation_authority_trigger"
BEFORE UPDATE ON public.family_runtime_invocations FOR EACH ROW
EXECUTE FUNCTION public.protect_family_invocation_authority();

CREATE FUNCTION public.validate_family_prompt_invocation_trigger()
RETURNS trigger LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$ BEGIN
  IF TG_OP IN ('UPDATE', 'DELETE') THEN
    PERFORM public.assert_family_prompt_authority(OLD.run_id);
  END IF;
  IF TG_OP IN ('INSERT', 'UPDATE') THEN
    PERFORM public.assert_family_prompt_authority(NEW.run_id);
  END IF;
  RETURN COALESCE(NEW, OLD);
END; $$;
CREATE CONSTRAINT TRIGGER "family_prompt_invocation_consistent"
AFTER INSERT OR UPDATE OR DELETE ON public.family_runtime_invocations
DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
EXECUTE FUNCTION public.validate_family_prompt_invocation_trigger();

CREATE FUNCTION public.validate_family_prompt_receipt_trigger()
RETURNS trigger LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$ BEGIN
  IF TG_OP IN ('UPDATE', 'DELETE') AND OLD.result_type = 'run' THEN
    PERFORM public.assert_family_prompt_authority(OLD.result_id);
  END IF;
  IF TG_OP IN ('INSERT', 'UPDATE') AND NEW.result_type = 'run' THEN
    PERFORM public.assert_family_prompt_authority(NEW.result_id);
  END IF;
  RETURN COALESCE(NEW, OLD);
END; $$;
CREATE CONSTRAINT TRIGGER "family_prompt_receipt_consistent"
AFTER INSERT OR UPDATE OR DELETE ON public.command_receipts
DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
EXECUTE FUNCTION public.validate_family_prompt_receipt_trigger();

CREATE FUNCTION public.validate_family_prompt_run_trigger()
RETURNS trigger LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$ BEGIN
  IF TG_OP IN ('UPDATE', 'DELETE') THEN
    PERFORM public.assert_family_prompt_authority(OLD.id);
  END IF;
  IF TG_OP IN ('INSERT', 'UPDATE') THEN
    PERFORM public.assert_family_prompt_authority(NEW.id);
  END IF;
  RETURN COALESCE(NEW, OLD);
END; $$;
CREATE CONSTRAINT TRIGGER "family_prompt_run_consistent"
AFTER INSERT OR UPDATE OR DELETE ON public.runs
DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
EXECUTE FUNCTION public.validate_family_prompt_run_trigger();

CREATE FUNCTION public.validate_family_prompt_message_trigger()
RETURNS trigger LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$ DECLARE checked_run_id uuid; BEGIN
  FOR checked_run_id IN
    SELECT DISTINCT invocation.run_id
    FROM public.family_runtime_invocations AS invocation
    WHERE invocation.prompt_message_id IN (OLD.id, NEW.id)
  LOOP
    PERFORM public.assert_family_prompt_authority(checked_run_id);
  END LOOP;
  RETURN COALESCE(NEW, OLD);
END; $$;
CREATE CONSTRAINT TRIGGER "family_prompt_message_consistent"
AFTER INSERT OR UPDATE OR DELETE ON public.messages
DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
EXECUTE FUNCTION public.validate_family_prompt_message_trigger();

CREATE FUNCTION public.validate_family_prompt_session_trigger()
RETURNS trigger LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$ DECLARE checked_run_id uuid; BEGIN
  FOR checked_run_id IN
    SELECT DISTINCT invocation.run_id
    FROM public.family_runtime_invocations AS invocation
    WHERE invocation.session_id IN (OLD.session_id, NEW.session_id)
  LOOP
    PERFORM public.assert_family_prompt_authority(checked_run_id);
  END LOOP;
  RETURN COALESCE(NEW, OLD);
END; $$;
CREATE CONSTRAINT TRIGGER "family_prompt_session_consistent"
AFTER INSERT OR UPDATE OR DELETE ON public.family_runtime_sessions
DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
EXECUTE FUNCTION public.validate_family_prompt_session_trigger();

CREATE FUNCTION public.validate_family_prompt_binding_trigger()
RETURNS trigger LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$ DECLARE checked_run_id uuid; BEGIN
  FOR checked_run_id IN
    SELECT DISTINCT run.id
    FROM public.runs AS run
    WHERE run.agent_binding_id IN (OLD.id, NEW.id)
      AND (
        OLD.runtime_kind::text = 'family-federation'
        OR NEW.runtime_kind::text = 'family-federation'
        OR run.runtime_binding_snapshot ->> 'runtimeKind' = 'family-federation'
      )
  LOOP
    PERFORM public.assert_family_prompt_authority(checked_run_id);
  END LOOP;
  RETURN COALESCE(NEW, OLD);
END; $$;
CREATE CONSTRAINT TRIGGER "family_prompt_binding_consistent"
AFTER INSERT OR UPDATE OR DELETE ON public.agent_bindings
DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
EXECUTE FUNCTION public.validate_family_prompt_binding_trigger();

DO $$
DECLARE checked_run_id uuid;
BEGIN
  FOR checked_run_id IN
    SELECT invocation.run_id FROM public.family_runtime_invocations AS invocation
  LOOP
    PERFORM public.assert_family_prompt_authority(checked_run_id);
  END LOOP;
END;
$$;
