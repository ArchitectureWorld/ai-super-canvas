CREATE TABLE "canvas_artifacts" (
  "id" uuid PRIMARY KEY NOT NULL,
  "account_id" uuid NOT NULL,
  "workspace_id" uuid NOT NULL,
  "workflow_id" uuid NOT NULL,
  "session_id" uuid NOT NULL,
  "run_id" uuid NOT NULL,
  "idempotency_key" text NOT NULL,
  "payload_hash" text NOT NULL,
  "payload_canonical" text NOT NULL,
  "file_name" text NOT NULL,
  "media_type" text NOT NULL,
  "size_bytes" integer NOT NULL,
  "sha256" text NOT NULL,
  "sensitivity" text NOT NULL,
  "content" text NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "canvas_artifacts_account_session_idempotency" UNIQUE("account_id", "session_id", "idempotency_key"),
  CONSTRAINT "canvas_artifacts_size_nonnegative" CHECK ("size_bytes" >= 0),
  CONSTRAINT "canvas_artifacts_sha256" CHECK ("sha256" ~ '^[a-f0-9]{64}$'),
  CONSTRAINT "canvas_artifacts_filename" CHECK ("file_name" <> '' AND "file_name" !~ '[/\\]')
);

ALTER TABLE "canvas_artifacts" ADD CONSTRAINT "canvas_artifacts_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."accounts"("id");
ALTER TABLE "canvas_artifacts" ADD CONSTRAINT "canvas_artifacts_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id");
ALTER TABLE "canvas_artifacts" ADD CONSTRAINT "canvas_artifacts_workflow_id_workflows_id_fk" FOREIGN KEY ("workflow_id") REFERENCES "public"."workflows"("id");
ALTER TABLE "canvas_artifacts" ADD CONSTRAINT "canvas_artifacts_session_id_sessions_id_fk" FOREIGN KEY ("session_id") REFERENCES "public"."sessions"("id");
ALTER TABLE "canvas_artifacts" ADD CONSTRAINT "canvas_artifacts_run_id_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."runs"("id");
ALTER TABLE "canvas_artifacts" ADD CONSTRAINT "canvas_artifacts_workflow_workspace_fk" FOREIGN KEY ("workspace_id", "workflow_id") REFERENCES "public"."workflows"("workspace_id", "id");
ALTER TABLE "canvas_artifacts" ADD CONSTRAINT "canvas_artifacts_session_workflow_fk" FOREIGN KEY ("workflow_id", "session_id") REFERENCES "public"."sessions"("workflow_id", "id");
ALTER TABLE "canvas_artifacts" ADD CONSTRAINT "canvas_artifacts_run_session_fk" FOREIGN KEY ("session_id", "run_id") REFERENCES "public"."runs"("session_id", "id");
CREATE INDEX "canvas_artifacts_session_idx" ON "canvas_artifacts" ("session_id", "created_at");
