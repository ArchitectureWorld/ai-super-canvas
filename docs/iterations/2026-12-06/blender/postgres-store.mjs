import {randomUUID} from 'node:crypto';
import {createPostgresBlenderAuthenticator} from './postgres-worker-auth.mjs';
export function createPostgresBinaryRepository({sql,authorizeCanvasSession,resolveTrustedCanvasRequest,completeViaCanvasRunLifecycle}) {
 if (![authorizeCanvasSession,resolveTrustedCanvasRequest,completeViaCanvasRunLifecycle].every(x=>typeof x==='function')) throw Error('Trusted Canvas bindings required');
 const authenticatePrivateWorker=createPostgresBlenderAuthenticator({sql});
 return {authenticatePrivateWorker,resolveTrustedCanvasRequest,transaction:fn=>sql.begin(async tx=>{
  const epoch=(value)=>value instanceof Date?value.getTime():Date.parse(value);
  const selectRun=async(runId,lock)=>{
   const tail=lock?tx`FOR UPDATE OF r,a`:tx``;
   const [r]=await tx`
    SELECT a.run_id id, a.session_id "sessionId", a.workspace_id "workspaceId",a.workflow_id "workflowId",
      a.account_id "accountId",a.auth_subject "authSubject",a.enrollment_id "runtimeRef",
      a.attempt_id "attemptId",r.status::text state,a.issued_at "issuedAt",a.expires_at "expiresAt"
    FROM canvas_blender_attempts a JOIN runs r ON (r.id,r.session_id) = (a.run_id,a.session_id)
    WHERE a.run_id=${runId} ${tail}`;
   return r&&{...r,issuedAt:epoch(r.issuedAt),expiresAt:epoch(r.expiresAt)};
  };
  const authorize=async(actor,sessionId,opts)=>{
    const scope=await authorizeCanvasSession(tx,actor,sessionId,opts);
    return {...actor,sessionId,workspaceId:scope.workspace_id,workflowId:scope.workflow_id};
  };
  return fn({
    readBinaryRunBinding:(runId)=>selectRun(runId,false),
    lockBinaryRun:(runId)=>selectRun(runId,true),
    authorizeSession:authorize,
    authorizeBoundRunAuthor:(hint,opts)=>authorize({accountId:hint.accountId,authSubject:hint.authSubject},hint.sessionId,opts),
    async isWorkerEnrollmentActive(id){
      const [v]=await tx`SELECT id FROM canvas_blender_enrollments WHERE id=${id} AND revoked_at IS NULL AND worker_subject='CSADI-Linux' FOR SHARE`;
      return Boolean(v);
    },
    async getBinary(runId){
      const [r]=await tx`SELECT attempt_id "attemptId",sha256,size_bytes "sizeBytes",original_bytes bytes FROM canvas_blender_artifacts WHERE run_id=${runId}`;
      return r;
    },
    async storeBinaryAndFinish({run,attemptId,sha256,sizeBytes,bytes}){
      const artifactId=randomUUID();
      await tx`INSERT INTO canvas_blender_artifacts(id,run_id,attempt_id,sha256,size_bytes,original_bytes)
        VALUES (${artifactId},${run.id},${attemptId},${sha256},${sizeBytes},${bytes})`;
      // Must update exactly this leased run through the existing Canvas lifecycle and
      // append the event in the SAME transaction/session lock; error rolls back bytes.
      const artifactEvent={
        aggregateType:'session', aggregateId:run.sessionId, runId:null,
        eventType:'canvas.artifact.ready', eventVersion:1,
        payload:{runId:run.id,artifactId,sha256,sizeBytes},
      };
      const completed=await completeViaCanvasRunLifecycle(tx,{run,attemptId,artifactId,sha256,sizeBytes,artifactEvent});
      if(completed?.status!=='succeeded'||completed.runId!==run.id)throw Error('Canvas binary completion lifecycle mismatch');
    }
  });
 })};
}
