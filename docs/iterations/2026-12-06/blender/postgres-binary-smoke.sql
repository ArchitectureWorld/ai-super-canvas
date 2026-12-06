-- Isolated fake records and marker bytes only; not a generated model or live endpoint.
BEGIN;
INSERT INTO accounts(id,auth_subject,display_name) VALUES
 ('00000000-0000-4000-8000-000000000001','fixture-owner','Fixture owner');
INSERT INTO workspaces(id,owner_account_id,name) VALUES
 ('00000000-0000-4000-8000-000000000002','00000000-0000-4000-8000-000000000001','Fixture workspace');
INSERT INTO workspace_members(workspace_id,account_id,role) VALUES
 ('00000000-0000-4000-8000-000000000002','00000000-0000-4000-8000-000000000001','owner');
INSERT INTO workflows(id,workspace_id,title,created_by_account_id) VALUES
 ('00000000-0000-4000-8000-000000000003','00000000-0000-4000-8000-000000000002','Fixture project','00000000-0000-4000-8000-000000000001');
INSERT INTO agents(id,owner_account_id,name) VALUES
 ('00000000-0000-4000-8000-000000000004','00000000-0000-4000-8000-000000000001','Fixture agent');
INSERT INTO agent_bindings(id,agent_id,runtime_kind,isolation_key) VALUES
 ('00000000-0000-4000-8000-000000000005','00000000-0000-4000-8000-000000000004','fake','fixture-binding');
INSERT INTO sessions(id,workflow_id,agent_binding_id,created_by_account_id,status) VALUES
 ('00000000-0000-4000-8000-000000000006','00000000-0000-4000-8000-000000000003','00000000-0000-4000-8000-000000000005','00000000-0000-4000-8000-000000000001','active');
INSERT INTO session_nodes(id,workflow_id,session_id,title,node_kind,growth_state) VALUES
 ('00000000-0000-4000-8000-000000000017','00000000-0000-4000-8000-000000000003','00000000-0000-4000-8000-000000000006','Fixture mainline','mainline','active');
INSERT INTO messages(id,workflow_id,session_id,ordinal,role,actor_account_id,content,status) VALUES
 ('00000000-0000-4000-8000-000000000007','00000000-0000-4000-8000-000000000003','00000000-0000-4000-8000-000000000006',1,'user','00000000-0000-4000-8000-000000000001','[]','completed');
INSERT INTO session_config_revisions(id,session_id,version,created_by_account_id) VALUES
 ('00000000-0000-4000-8000-000000000008','00000000-0000-4000-8000-000000000006',1,'00000000-0000-4000-8000-000000000001');
INSERT INTO session_runtime_refs(id,session_id,agent_binding_id,external_session_ref,runtime_version) VALUES
 ('00000000-0000-4000-8000-000000000016','00000000-0000-4000-8000-000000000006','00000000-0000-4000-8000-000000000005','fixture-external','fixture-v1');
INSERT INTO runs(id,session_id,agent_binding_id,config_revision_id,trigger_message_id,idempotency_key,model_snapshot,tool_policy_snapshot,context_policy_snapshot,runtime_session_ref_id,runtime_session_external_ref,expected_history_digest,runtime_binding_snapshot) VALUES
 ('00000000-0000-4000-8000-000000000009','00000000-0000-4000-8000-000000000006','00000000-0000-4000-8000-000000000005','00000000-0000-4000-8000-000000000008','00000000-0000-4000-8000-000000000007','fixture-dedup','{}','{}','{}','00000000-0000-4000-8000-000000000016','fixture-external',repeat('0',64),'{"runtimeKind":"fake"}');
INSERT INTO canvas_blender_enrollments(id,worker_subject) VALUES ('00000000-0000-4000-8000-000000000010','CSADI-Linux');
INSERT INTO canvas_blender_attempts(run_id,session_id,workspace_id,workflow_id,account_id,auth_subject,attempt_id,enrollment_id,issued_at,expires_at) VALUES
 ('00000000-0000-4000-8000-000000000009','00000000-0000-4000-8000-000000000006','00000000-0000-4000-8000-000000000002','00000000-0000-4000-8000-000000000003','00000000-0000-4000-8000-000000000001','fixture-owner','00000000-0000-4000-8000-000000000011','00000000-0000-4000-8000-000000000010',now(),now()+interval '2 min');
COMMIT;
DO $test$
DECLARE marker bytea:=convert_to('BLENDER17-01v0503fixtureENDB','UTF8'); dig text:=encode(sha256(marker),'hex');
BEGIN
 BEGIN
 INSERT INTO canvas_blender_artifacts(id,run_id,attempt_id,sha256,size_bytes,original_bytes)
 VALUES ('00000000-0000-4000-8000-000000000012','00000000-0000-4000-8000-000000000009','00000000-0000-4000-8000-000000000099',dig,octet_length(marker),marker);
 RAISE EXCEPTION 'wrong attempt was accepted';
 EXCEPTION WHEN foreign_key_violation THEN NULL; END;
 BEGIN
 INSERT INTO canvas_blender_artifacts(id,run_id,attempt_id,sha256,size_bytes,original_bytes)
 VALUES ('00000000-0000-4000-8000-000000000012','00000000-0000-4000-8000-000000000009','00000000-0000-4000-8000-000000000011',dig,octet_length(marker)+1,marker);
 RAISE EXCEPTION 'wrong length was accepted';
 EXCEPTION WHEN check_violation THEN NULL; END;
 BEGIN
 INSERT INTO canvas_blender_artifacts(id,run_id,attempt_id,sha256,size_bytes,original_bytes)
 VALUES ('00000000-0000-4000-8000-000000000012','00000000-0000-4000-8000-000000000009','00000000-0000-4000-8000-000000000011',dig,octet_length(marker),marker);
 UPDATE runs SET status='succeeded', completed_at=now() WHERE id='00000000-0000-4000-8000-000000000009';
 RAISE SQLSTATE 'P7001' USING MESSAGE='forced failure after store and status';
 EXCEPTION WHEN SQLSTATE 'P7001' THEN NULL; END;
 IF EXISTS (SELECT 1 FROM canvas_blender_artifacts) OR NOT EXISTS (SELECT 1 FROM runs WHERE status='queued') THEN RAISE EXCEPTION 'partial transaction escaped'; END IF;
 INSERT INTO canvas_blender_artifacts(id,run_id,attempt_id,sha256,size_bytes,original_bytes)
 VALUES ('00000000-0000-4000-8000-000000000012','00000000-0000-4000-8000-000000000009','00000000-0000-4000-8000-000000000011',dig,octet_length(marker),marker);
 UPDATE runs SET status='succeeded', completed_at=now() WHERE id='00000000-0000-4000-8000-000000000009';
 INSERT INTO domain_events(id,account_id,workspace_id,workflow_id,session_id,run_id,aggregate_type,aggregate_id,aggregate_sequence,event_type,event_version,payload,occurred_at)
 VALUES ('00000000-0000-4000-8000-000000000014','00000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-000000000002','00000000-0000-4000-8000-000000000003','00000000-0000-4000-8000-000000000006',NULL,'session','00000000-0000-4000-8000-000000000006',1,'canvas.artifact.ready',1,jsonb_build_object('runId','00000000-0000-4000-8000-000000000009','artifactId','00000000-0000-4000-8000-000000000012','sha256',dig),now());
 BEGIN
 INSERT INTO canvas_blender_artifacts(id,run_id,attempt_id,sha256,size_bytes,original_bytes)
 VALUES ('00000000-0000-4000-8000-000000000013','00000000-0000-4000-8000-000000000009','00000000-0000-4000-8000-000000000011',dig,octet_length(marker),marker);
 RAISE EXCEPTION 'duplicate was accepted';
 EXCEPTION WHEN unique_violation THEN NULL; END;
 IF NOT EXISTS (SELECT 1 FROM canvas_blender_artifacts WHERE original_bytes=marker AND sha256=dig) OR NOT EXISTS (SELECT 1 FROM runs WHERE status='succeeded') OR NOT EXISTS (SELECT 1 FROM domain_events WHERE event_type='canvas.artifact.ready') THEN RAISE EXCEPTION 'end state mismatch'; END IF;
END $test$;
SELECT 'PASS PostgreSQL binary FK, length, uniqueness, atomic rollback, raw byte equality and storage+success+event';
