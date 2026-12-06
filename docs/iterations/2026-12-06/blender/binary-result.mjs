import {createHash} from 'node:crypto';
const sha = x=>createHash('sha256').update(x).digest('hex');
const max=10_000_000;
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
function safeReply(status) { return {status}; }
function sourceMatches(run,scope) {
 return run && scope && run.accountId===scope.accountId && run.authSubject===scope.authSubject && run.sessionId===scope.sessionId
  && run.workflowId===scope.workflowId && run.workspaceId===scope.workspaceId;
}
function verifyBytes(body,expected) {
 if (!Buffer.isBuffer(body) || body.length<16 || body.length>max || !/^[a-f0-9]{64}$/.test(expected??'')) return null;
 const bytes=Buffer.from(body);
 // Blender on-disk formats v0 (12-byte header) and v1 (17-byte header).
 const legacy = /^BLENDER[_-][vV][0-9]{3}$/.test(bytes.subarray(0,12).toString('latin1'));
 const modern = /^BLENDER17-01v[0-9]{4}$/.test(bytes.subarray(0,17).toString('latin1'));
 if ((!legacy && !modern) || !bytes.subarray(-64).includes(Buffer.from('ENDB'))) return null;
 return sha(bytes)===expected ? bytes:null;
}
// Each repository operation runs inside the service's existing Postgres transaction. No independent public actor minting.
export async function completeWorkerBinaryResult(repo, {proof,runId,attemptId,body,expectedSha,now}) {
 if (!UUID.test(runId??'') || !UUID.test(attemptId??'') || !Number.isSafeInteger(now)) return safeReply(400);
 const runtime=await repo.authenticatePrivateWorker(proof);
 if (!runtime) return safeReply(403);
 const bytes=verifyBytes(body,expectedSha);
 if (!bytes) return safeReply(422);
 return repo.transaction(async tx=>{
   // run/lease are pinned by worker enrollment and written by the trusted Canvas start-run path.
   const hint=await tx.readBinaryRunBinding(runId);
   if (!hint || hint.runtimeRef!==runtime.id || runtime.active!==true || hint.attemptId!==attemptId) return safeReply(404);
   // Keep Canvas's lock order: authorize/lock session first, then lock run and revalidate the immutable scope.
   const allowed=await tx.authorizeBoundRunAuthor(hint,{lock:true,write:true});
   const run=await tx.lockBinaryRun(runId);
   if (!sourceMatches(run,allowed) || !sourceMatches(run,hint) || run.runtimeRef!==runtime.id || run.attemptId!==attemptId) return safeReply(404);
   if (!await tx.isWorkerEnrollmentActive(runtime.id)) return safeReply(403);
   const existing=await tx.getBinary(runId);
   if (existing) return existing.attemptId===attemptId&&existing.sha256===expectedSha&&existing.bytes.equals(bytes)
     ? {status:200,sha256:expectedSha,sizeBytes:bytes.length} : safeReply(409);
   if (run.state!=='running'||!Number.isSafeInteger(run.issuedAt)||!Number.isSafeInteger(run.expiresAt)||now<run.issuedAt||now>=run.expiresAt) return safeReply(409);
   await tx.storeBinaryAndFinish({run,attemptId,sha256:expectedSha,sizeBytes:bytes.length,bytes});
   return {status:201,sha256:expectedSha,sizeBytes:bytes.length};
 });
}
export async function downloadWorkerBinaryResult(repo,{request,sessionId,runId}) {
 if (!UUID.test(sessionId??'') || !UUID.test(runId??'')) return safeReply(404);
 const actor=await repo.resolveTrustedCanvasRequest(request);
 if (!actor) return safeReply(404);
 return repo.transaction(async tx=>{
   // Append the same-author constraint in addition to, not in place of, deployed family/source/workspace ACL checks.
   const scope=await tx.authorizeSession(actor,sessionId,{lock:true,write:false});
   const run=await tx.lockBinaryRun(runId);
   if (!scope||!sourceMatches(run,{...scope,accountId:actor.accountId,authSubject:actor.authSubject,sessionId})||run.state!=='succeeded') return safeReply(404);
   const artifact=await tx.getBinary(runId);
   const bytes=verifyBytes(artifact?.bytes,artifact?.sha256);
   if (!bytes || artifact.attemptId!==run.attemptId || artifact.sizeBytes!==bytes.length) return safeReply(404);
   return {status:200,header:{"Cache-Control":"no-store","Content-Type":"application/octet-stream","Content-Disposition":'attachment; filename="canvas-result.blend"',"X-Content-Type-Options":"nosniff","X-Artifact-SHA256":artifact.sha256},bytes};
 });
}
