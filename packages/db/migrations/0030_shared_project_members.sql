-- Explicit Workflow members do not grant access to old private Sessions or a workspace.
ALTER TABLE family_workflow_links ADD CONSTRAINT family_workflow_links_family_workflow_unique UNIQUE(family_ref,workflow_id);
--> statement-breakpoint
CREATE TABLE workflow_project_members (
 workflow_id uuid NOT NULL,
 family_ref text NOT NULL,
 person_ref text NOT NULL,
 account_id uuid NOT NULL REFERENCES accounts(id),
 role text NOT NULL CHECK(role IN ('viewer','editor')),
 status text NOT NULL DEFAULT 'active' CHECK(status IN ('active','revoked')),
 granted_by_account_id uuid NOT NULL REFERENCES accounts(id),
 created_at timestamptz NOT NULL DEFAULT now(),
 updated_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(workflow_id,person_ref),
 UNIQUE(workflow_id,account_id),
 FOREIGN KEY(family_ref,workflow_id) REFERENCES family_workflow_links(family_ref,workflow_id) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE TRIGGER shared_project_member_epoch AFTER INSERT OR UPDATE OR DELETE ON workflow_project_members FOR EACH ROW EXECUTE FUNCTION process_child_epoch_bump();
--> statement-breakpoint
CREATE TABLE workflow_project_transfers (
 id uuid PRIMARY KEY,
 workflow_id uuid NOT NULL,
 family_ref text NOT NULL,
 person_ref text NOT NULL,
 account_id uuid NOT NULL REFERENCES accounts(id),
 command_key uuid NOT NULL,
 payload_hash text NOT NULL CHECK(payload_hash ~ '^[a-f0-9]{64}$'),
 request_json jsonb NOT NULL CHECK(jsonb_typeof(request_json)='object'),
 phase text NOT NULL DEFAULT 'reserved' CHECK(phase IN ('reserved','prepared','ready')),
 transfer_ref text,
 snapshot_json jsonb,
 created_at timestamptz NOT NULL DEFAULT now(),
 updated_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(family_ref,person_ref,command_key),
 UNIQUE(transfer_ref),
 FOREIGN KEY(family_ref,workflow_id) REFERENCES family_workflow_links(family_ref,workflow_id) ON DELETE CASCADE,
 CHECK((phase='reserved' AND transfer_ref IS NULL AND snapshot_json IS NULL) OR (phase IN ('prepared','ready') AND transfer_ref IS NOT NULL AND transfer_ref LIKE 'project-transfer:%' AND snapshot_json IS NOT NULL AND jsonb_typeof(snapshot_json)='object'))
);
--> statement-breakpoint
CREATE INDEX workflow_project_transfers_ready_idx ON workflow_project_transfers(workflow_id,created_at,id) WHERE phase='ready';
