import {randomUUID} from 'node:crypto';
const uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
function id(v){return typeof v==='string'&&uuid.test(v)}
function deny(){throw Object.assign(new Error('Blender run binding not available'),{status:404});}
function existingMatches(x,{actor,runId,sessionId,workflowId,workspaceId,runtimeId}) {
 return x.run_id===runId&&x.session_id===sessionId&&x.workflow_id===workflowId&&x.workspace_id===workspaceId
  && x.account_id===actor.accountId&&x.auth_subject===actor.authSubject&&x.enrollment_id===runtimeId;
}
function receipt(row){
 return {runId:row.run_id,attemptId:row.attempt_id,expiresAt:new Date(row.expires_at).toISOString()};
}
// Trusted internal composition only. No request data supplies an actor, enrollment id, recipe, or lease.
// The same transaction already creates the user's run and trigger message using Canvas's existing logic.
export async function bindCanvasBlenderAdmission({
 tx,actor,runId,sessionId,authorizeCanvasSession,resolveAssignedBlenderRuntime,clock=Date.now,ttlMs=120_000
}) {
 if(!id(actor?.accountId)||typeof actor.authSubject!=='string'||!actor.authSubject.trim()||actor.authSubject.length>320||!id(runId)||!id(sessionId)
   ||!Number.isSafeInteger(ttlMs)||ttlMs<=0||ttlMs>300_000)deny();
 const scope=await authorizeCanvasSession(tx,actor,sessionId,{lock:true,write:true});
 if(!id(scope?.workflow_id)||!id(scope?.workspace_id))deny();
 // Takes an already authenticated actor and locked session scope; resolver denies non-Blender and unregistered runtimes.
 const configured=await resolveAssignedBlenderRuntime(tx,{actor,sessionId,scope});
 if(!id(configured?.enrollmentId)||configured.enabled!==true||configured.capability!=='blender.binary-result.v1')deny();
 const [run]=await tx`
   SELECT r.status::text AS state, m.actor_account_id, m.workflow_id
   FROM runs r
   JOIN messages m ON (m.session_id,m.id)=(r.session_id,r.trigger_message_id)
   WHERE r.session_id=${sessionId} AND r.id=${runId} AND m.role='user' AND m.status='completed'
   FOR UPDATE OF r
 `;
 if(!run||run.actor_account_id!==actor.accountId||run.workflow_id!==scope.workflow_id)deny();
 const [enrolled]=await tx`SELECT id FROM canvas_blender_enrollments WHERE id=${configured.enrollmentId} AND revoked_at IS NULL FOR SHARE`;
 if(!enrolled)deny();
 const desired={actor,runId,sessionId,workflowId:scope.workflow_id,workspaceId:scope.workspace_id,runtimeId:enrolled.id};
 const [old]=await tx`SELECT * FROM canvas_blender_attempts WHERE run_id=${runId} FOR UPDATE`;
 if(old){if(!existingMatches(old,desired))deny();return receipt(old);}
 if(!['queued','running'].includes(run.state))deny();
 const now=clock();if(!Number.isSafeInteger(now)||now<0||now+ttlMs>8_640_000_000_000_000)deny();
 const attemptId=randomUUID();
 const [stored]=await tx`INSERT INTO canvas_blender_attempts(run_id,session_id,workspace_id,workflow_id,account_id,auth_subject,attempt_id,enrollment_id,issued_at,expires_at)
  VALUES (${runId},${sessionId},${scope.workspace_id},${scope.workflow_id},${actor.accountId},${actor.authSubject},${attemptId},${enrolled.id},
  ${new Date(now)},${new Date(now+ttlMs)}) RETURNING run_id,attempt_id,expires_at`;
 if(!stored||stored.run_id!==runId||stored.attempt_id!==attemptId)throw Error('Blender attempt was not persisted');
 return receipt(stored);
}
