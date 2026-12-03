CREATE TABLE "process_source_permissions" (
	"workflow_id" uuid NOT NULL,
	"session_id" uuid PRIMARY KEY NOT NULL,
	"read_allowed" boolean DEFAULT true NOT NULL,
	"write_allowed" boolean DEFAULT true NOT NULL
);
--> statement-breakpoint
ALTER TABLE "family_workflow_links" ADD COLUMN "acl_version" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "process_source_permissions" ADD CONSTRAINT "process_source_permissions_workflow_id_workflows_id_fk" FOREIGN KEY ("workflow_id") REFERENCES "public"."workflows"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "process_source_permissions" ADD CONSTRAINT "process_source_permission_session_fk" FOREIGN KEY ("workflow_id","session_id") REFERENCES "public"."sessions"("workflow_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "family_workflow_links" ADD CONSTRAINT "family_workflow_links_acl_version_check" CHECK ("family_workflow_links"."acl_version" > 0);