CREATE TABLE "family_workflow_integrations" (
	"id" uuid PRIMARY KEY NOT NULL,
	"account_id" uuid NOT NULL,
	"workspace_id" uuid NOT NULL,
	"agent_binding_id" uuid NOT NULL,
	"principal_uri" text NOT NULL,
	"source_work_uri" text NOT NULL,
	"source_sequence" integer NOT NULL,
	"idempotency_key" text NOT NULL,
	"payload_hash" text NOT NULL,
	"payload_canonical" text NOT NULL,
	"source_projection" jsonb NOT NULL,
	"workflow_id" uuid NOT NULL,
	"root_session_command_id" uuid NOT NULL,
	"root_session_id" uuid,
	"status" text DEFAULT 'prepared' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "family_workflow_integrations_sequence_nonnegative" CHECK ("family_workflow_integrations"."source_sequence" >= 0),
	CONSTRAINT "family_workflow_integrations_status" CHECK ("family_workflow_integrations"."status" IN ('prepared', 'ready')),
	CONSTRAINT "family_workflow_integrations_ready_session" CHECK (("family_workflow_integrations"."status" = 'prepared' AND "family_workflow_integrations"."root_session_id" IS NULL) OR ("family_workflow_integrations"."status" = 'ready' AND "family_workflow_integrations"."root_session_id" IS NOT NULL)),
	CONSTRAINT "family_workflow_integrations_actor_idempotency" UNIQUE("principal_uri","idempotency_key"),
	CONSTRAINT "family_workflow_integrations_source_version" UNIQUE("principal_uri","source_work_uri","source_sequence")
);
--> statement-breakpoint
ALTER TABLE "family_workflow_integrations" ADD CONSTRAINT "family_workflow_integrations_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."accounts"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "family_workflow_integrations" ADD CONSTRAINT "family_workflow_integrations_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "family_workflow_integrations" ADD CONSTRAINT "family_workflow_agent_binding_fk" FOREIGN KEY ("agent_binding_id") REFERENCES "public"."agent_bindings"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "family_workflow_integrations" ADD CONSTRAINT "family_workflow_integrations_workflow_id_workflows_id_fk" FOREIGN KEY ("workflow_id") REFERENCES "public"."workflows"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "family_workflow_integrations" ADD CONSTRAINT "family_workflow_integrations_root_session_id_sessions_id_fk" FOREIGN KEY ("root_session_id") REFERENCES "public"."sessions"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
CREATE INDEX "family_workflow_integrations_workflow_idx" ON "family_workflow_integrations" USING btree ("workflow_id");
