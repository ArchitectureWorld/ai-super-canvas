-- Additive candidate, NOT a registered production migration. Assign version at merge.
CREATE TABLE canvas_blender_enrollments (
  id uuid PRIMARY KEY,
  worker_subject text NOT NULL,
  revoked_at timestamptz,
  CONSTRAINT canvas_blender_fixed_worker CHECK (worker_subject = 'CSADI-Linux')
);
CREATE TABLE canvas_blender_attempts (
  run_id uuid PRIMARY KEY,
  session_id uuid NOT NULL,
  workspace_id uuid NOT NULL,
  workflow_id uuid NOT NULL,
  account_id uuid NOT NULL REFERENCES accounts(id),
  auth_subject text NOT NULL,
  attempt_id uuid NOT NULL UNIQUE,
  enrollment_id uuid NOT NULL REFERENCES canvas_blender_enrollments(id),
  issued_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL,
  UNIQUE (run_id, attempt_id),
  FOREIGN KEY (session_id, run_id) REFERENCES runs(session_id, id),
  FOREIGN KEY (workflow_id, session_id) REFERENCES sessions(workflow_id, id),
  FOREIGN KEY (workspace_id, workflow_id) REFERENCES workflows(workspace_id, id),
  CHECK (expires_at > issued_at AND expires_at <= issued_at + interval '5 minutes')
);
CREATE TABLE canvas_blender_artifacts (
  id uuid PRIMARY KEY,
  run_id uuid NOT NULL UNIQUE,
  attempt_id uuid NOT NULL,
  sha256 text NOT NULL CHECK (sha256 ~ '^[a-f0-9]{64}$'),
  size_bytes integer NOT NULL CHECK (size_bytes BETWEEN 16 AND 10000000),
  original_bytes bytea NOT NULL CHECK (octet_length(original_bytes) = size_bytes),
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (run_id, attempt_id) REFERENCES canvas_blender_attempts(run_id, attempt_id)
);
