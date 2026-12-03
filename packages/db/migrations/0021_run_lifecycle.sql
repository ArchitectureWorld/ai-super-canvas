ALTER TABLE runs ADD COLUMN previous_run_id uuid;
--> statement-breakpoint
ALTER TABLE runs ADD CONSTRAINT runs_previous_same_session_fk FOREIGN KEY(session_id,previous_run_id) REFERENCES runs(session_id,id);
--> statement-breakpoint
ALTER TABLE runs ADD CONSTRAINT runs_previous_not_self CHECK(previous_run_id IS NULL OR previous_run_id<>id);
--> statement-breakpoint
CREATE TABLE run_cancel_commands (
 account_id uuid NOT NULL REFERENCES accounts(id),workflow_id uuid NOT NULL REFERENCES workflows(id),operation text NOT NULL DEFAULT 'cancel-run' CHECK(operation='cancel-run'),
 session_id uuid NOT NULL,command_key text NOT NULL,run_id uuid NOT NULL REFERENCES runs(id),payload_canonical text NOT NULL,payload_hash text NOT NULL,
 phase text NOT NULL DEFAULT 'requested' CHECK(phase IN ('requested','dispatched','acknowledged','not_applied','unknown')),
 outcome text CHECK(outcome IN ('accepted','already-terminal')),created_at timestamptz NOT NULL DEFAULT now(),updated_at timestamptz NOT NULL DEFAULT now(),
 FOREIGN KEY(workflow_id,session_id) REFERENCES sessions(workflow_id,id),FOREIGN KEY(session_id,run_id) REFERENCES runs(session_id,id),PRIMARY KEY(account_id,workflow_id,operation,command_key),CHECK((phase='acknowledged')=(outcome IS NOT NULL))
);
