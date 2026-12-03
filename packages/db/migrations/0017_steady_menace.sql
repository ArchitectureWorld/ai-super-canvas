CREATE TABLE "process_snapshot_commands" (
	"workflow_id" uuid NOT NULL,
	"command_key" text NOT NULL,
	"request_hash" text NOT NULL,
	"snapshot_id" uuid NOT NULL,
	CONSTRAINT "process_snapshot_command_unique" UNIQUE("workflow_id","command_key")
);
--> statement-breakpoint
CREATE TABLE "process_snapshots" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workflow_id" uuid NOT NULL,
	"session_id" uuid NOT NULL,
	"source_revision" integer NOT NULL,
	"content_hash" text NOT NULL,
	"snapshot" jsonb NOT NULL,
	CONSTRAINT "process_snapshot_revision_unique" UNIQUE("session_id","source_revision"),
	CONSTRAINT "process_snapshot_revision_positive" CHECK ("process_snapshots"."source_revision">0)
);
--> statement-breakpoint
CREATE TABLE "process_source_outbox" (
	"event_id" uuid PRIMARY KEY NOT NULL,
	"snapshot_id" uuid NOT NULL,
	"state" text DEFAULT 'pending' NOT NULL,
	"lease_token" uuid,
	"lease_expires_at" timestamp with time zone,
	"attempts" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "process_outbox_snapshot_unique" UNIQUE("snapshot_id"),
	CONSTRAINT "process_outbox_state_check" CHECK ("process_source_outbox"."state" IN ('pending','running','delivered')),
	CONSTRAINT "process_outbox_attempts_check" CHECK ("process_source_outbox"."attempts">=0),
	CONSTRAINT "process_outbox_lease_check" CHECK (("process_source_outbox"."state"='running' AND "process_source_outbox"."lease_token" IS NOT NULL AND "process_source_outbox"."lease_expires_at" IS NOT NULL) OR ("process_source_outbox"."state"<>'running' AND "process_source_outbox"."lease_token" IS NULL AND "process_source_outbox"."lease_expires_at" IS NULL))
);
--> statement-breakpoint
ALTER TABLE "process_snapshot_commands" ADD CONSTRAINT "process_snapshot_commands_workflow_id_workflows_id_fk" FOREIGN KEY ("workflow_id") REFERENCES "public"."workflows"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "process_snapshot_commands" ADD CONSTRAINT "process_snapshot_commands_snapshot_id_process_snapshots_id_fk" FOREIGN KEY ("snapshot_id") REFERENCES "public"."process_snapshots"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "process_snapshots" ADD CONSTRAINT "process_snapshots_workflow_id_workflows_id_fk" FOREIGN KEY ("workflow_id") REFERENCES "public"."workflows"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "process_snapshots" ADD CONSTRAINT "process_snapshot_session_fk" FOREIGN KEY ("workflow_id","session_id") REFERENCES "public"."sessions"("workflow_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "process_source_outbox" ADD CONSTRAINT "process_source_outbox_snapshot_id_process_snapshots_id_fk" FOREIGN KEY ("snapshot_id") REFERENCES "public"."process_snapshots"("id") ON DELETE no action ON UPDATE no action;