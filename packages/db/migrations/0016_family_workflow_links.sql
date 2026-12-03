CREATE TABLE "family_workflow_links" (
	"family_ref" text NOT NULL,
	"person_ref" text NOT NULL,
	"source_work_uri" text PRIMARY KEY NOT NULL,
	"account_id" uuid NOT NULL,
	"workflow_id" uuid NOT NULL,
	"root_session_id" uuid NOT NULL,
	"source_sequence" integer NOT NULL,
	"payload_canonical" text NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	CONSTRAINT "family_workflow_links_workflow_unique" UNIQUE("workflow_id"),
	CONSTRAINT "family_workflow_links_status_check" CHECK ("family_workflow_links"."status" IN ('active','revoked')),
	CONSTRAINT "family_workflow_links_sequence_check" CHECK ("family_workflow_links"."source_sequence" >= 0)
);
--> statement-breakpoint
ALTER TABLE "family_workflow_links" ADD CONSTRAINT "family_workflow_links_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "family_workflow_links" ADD CONSTRAINT "family_workflow_links_workflow_id_workflows_id_fk" FOREIGN KEY ("workflow_id") REFERENCES "public"."workflows"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "family_workflow_links" ADD CONSTRAINT "family_workflow_root_session_fk" FOREIGN KEY ("workflow_id","root_session_id") REFERENCES "public"."sessions"("workflow_id","id") ON DELETE no action ON UPDATE no action;