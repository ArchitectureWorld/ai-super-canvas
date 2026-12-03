CREATE TABLE "canvas_outcome_artifacts" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workflow_id" uuid NOT NULL,
	"source_session_id" uuid NOT NULL,
	"source_run_id" uuid NOT NULL,
	"source_message_id" uuid NOT NULL,
	"created_by_account_id" uuid NOT NULL,
	"title" text NOT NULL,
	"revision" integer NOT NULL,
	"content" jsonb NOT NULL,
	"content_hash" text NOT NULL,
	"status" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "canvas_outcome_artifacts_workflow_id_unique" UNIQUE("workflow_id","id"),
	CONSTRAINT "canvas_outcome_artifacts_revision_positive" CHECK ("canvas_outcome_artifacts"."revision">0),
	CONSTRAINT "canvas_outcome_artifacts_status_check" CHECK ("canvas_outcome_artifacts"."status" IN ('ready','accepted'))
);
--> statement-breakpoint
CREATE TABLE "canvas_proposal_reviews" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workflow_id" uuid NOT NULL,
	"proposal_id" uuid NOT NULL,
	"version" integer NOT NULL,
	"base_revision_id" uuid NOT NULL,
	"operation_hash" text NOT NULL,
	"account_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "canvas_proposal_versions" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workflow_id" uuid NOT NULL,
	"proposal_id" uuid NOT NULL,
	"version" integer NOT NULL,
	"base_revision_id" uuid NOT NULL,
	"operation" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "canvas_proposal_versions_unique" UNIQUE("proposal_id","version"),
	CONSTRAINT "canvas_proposal_versions_positive" CHECK ("canvas_proposal_versions"."version">0)
);
--> statement-breakpoint
CREATE TABLE "canvas_proposals" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workflow_id" uuid NOT NULL,
	"artifact_id" uuid NOT NULL,
	"base_revision_id" uuid NOT NULL,
	"version" integer NOT NULL,
	"operation" jsonb NOT NULL,
	"status" text NOT NULL,
	"notes" text DEFAULT '' NOT NULL,
	"created_by_account_id" uuid NOT NULL,
	"accepted_trunk_revision_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "canvas_proposals_workflow_id_unique" UNIQUE("workflow_id","id"),
	CONSTRAINT "canvas_proposals_version_positive" CHECK ("canvas_proposals"."version">0),
	CONSTRAINT "canvas_proposals_status_check" CHECK ("canvas_proposals"."status" IN ('pending','accepted','rejected','stale')),
	CONSTRAINT "canvas_proposals_acceptance_check" CHECK (("canvas_proposals"."status"='accepted')=("canvas_proposals"."accepted_trunk_revision_id" IS NOT NULL))
);
--> statement-breakpoint
ALTER TABLE "trunk_revisions" DROP CONSTRAINT "trunk_revisions_s1_proposal_null";--> statement-breakpoint
ALTER TABLE "canvas_outcome_artifacts" ADD CONSTRAINT "canvas_outcome_artifacts_workflow_id_workflows_id_fk" FOREIGN KEY ("workflow_id") REFERENCES "public"."workflows"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "canvas_outcome_artifacts" ADD CONSTRAINT "canvas_outcome_artifacts_created_by_account_id_accounts_id_fk" FOREIGN KEY ("created_by_account_id") REFERENCES "public"."accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "canvas_outcome_artifacts" ADD CONSTRAINT "canvas_outcome_artifacts_source_session_fk" FOREIGN KEY ("workflow_id","source_session_id") REFERENCES "public"."sessions"("workflow_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "canvas_outcome_artifacts" ADD CONSTRAINT "canvas_outcome_artifacts_source_message_fk" FOREIGN KEY ("workflow_id","source_message_id") REFERENCES "public"."messages"("workflow_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "canvas_outcome_artifacts" ADD CONSTRAINT "canvas_outcome_artifacts_message_session_fk" FOREIGN KEY ("source_session_id","source_message_id") REFERENCES "public"."messages"("session_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "canvas_outcome_artifacts" ADD CONSTRAINT "canvas_outcome_artifacts_source_run_fk" FOREIGN KEY ("source_session_id","source_run_id") REFERENCES "public"."runs"("session_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "canvas_proposal_reviews" ADD CONSTRAINT "canvas_proposal_reviews_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "canvas_proposal_reviews" ADD CONSTRAINT "canvas_proposal_reviews_proposal_fk" FOREIGN KEY ("workflow_id","proposal_id") REFERENCES "public"."canvas_proposals"("workflow_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "canvas_proposal_reviews" ADD CONSTRAINT "canvas_proposal_reviews_version_fk" FOREIGN KEY ("proposal_id","version") REFERENCES "public"."canvas_proposal_versions"("proposal_id","version") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "canvas_proposal_reviews" ADD CONSTRAINT "canvas_proposal_reviews_base_fk" FOREIGN KEY ("workflow_id","base_revision_id") REFERENCES "public"."trunk_revisions"("workflow_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "canvas_proposal_versions" ADD CONSTRAINT "canvas_proposal_versions_proposal_fk" FOREIGN KEY ("workflow_id","proposal_id") REFERENCES "public"."canvas_proposals"("workflow_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "canvas_proposal_versions" ADD CONSTRAINT "canvas_proposal_versions_base_fk" FOREIGN KEY ("workflow_id","base_revision_id") REFERENCES "public"."trunk_revisions"("workflow_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "canvas_proposals" ADD CONSTRAINT "canvas_proposals_workflow_id_workflows_id_fk" FOREIGN KEY ("workflow_id") REFERENCES "public"."workflows"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "canvas_proposals" ADD CONSTRAINT "canvas_proposals_created_by_account_id_accounts_id_fk" FOREIGN KEY ("created_by_account_id") REFERENCES "public"."accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "canvas_proposals" ADD CONSTRAINT "canvas_proposals_artifact_fk" FOREIGN KEY ("workflow_id","artifact_id") REFERENCES "public"."canvas_outcome_artifacts"("workflow_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "canvas_proposals" ADD CONSTRAINT "canvas_proposals_base_fk" FOREIGN KEY ("workflow_id","base_revision_id") REFERENCES "public"."trunk_revisions"("workflow_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "canvas_proposals" ADD CONSTRAINT "canvas_proposals_accepted_revision_fk" FOREIGN KEY ("workflow_id","accepted_trunk_revision_id") REFERENCES "public"."trunk_revisions"("workflow_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "trunk_revisions" ADD CONSTRAINT "trunk_revisions_proposal_workflow_fk" FOREIGN KEY ("workflow_id","created_from_proposal_id") REFERENCES "public"."canvas_proposals"("workflow_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "trunk_revisions_proposal_unique" ON "trunk_revisions" USING btree ("created_from_proposal_id") WHERE "trunk_revisions"."created_from_proposal_id" IS NOT NULL;