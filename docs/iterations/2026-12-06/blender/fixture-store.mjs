import { DatabaseSync } from 'node:sqlite';
// Local acceptance storage only, not a replacement for production Canvas PG/ACL.
export const setupSql=`
PRAGMA foreign_keys=ON;
CREATE TABLE IF NOT EXISTS worker(id TEXT PRIMARY KEY,active INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS acl(sessionId TEXT PRIMARY KEY,accountId TEXT NOT NULL,authSubject TEXT NOT NULL,workflowId TEXT NOT NULL,workspaceId TEXT NOT NULL,active INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS run(id TEXT PRIMARY KEY,sessionId TEXT NOT NULL REFERENCES acl,accountId TEXT NOT NULL,authSubject TEXT NOT NULL,workflowId TEXT NOT NULL,workspaceId TEXT NOT NULL,runtimeRef TEXT NOT NULL REFERENCES worker,attemptId TEXT NOT NULL,state TEXT NOT NULL,issuedAt INTEGER NOT NULL,expiresAt INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS binary(runId TEXT PRIMARY KEY REFERENCES run,attemptId TEXT NOT NULL,sha256 TEXT NOT NULL,sizeBytes INTEGER NOT NULL,bytes BLOB NOT NULL CHECK(length(bytes)=sizeBytes));
CREATE TABLE IF NOT EXISTS event(runId TEXT PRIMARY KEY REFERENCES binary, name TEXT NOT NULL);
`;
export function openFixture({filename,workerToken,readerToken,actor}) {
 const db=new DatabaseSync(filename); db.exec(setupSql);
 const find=(table,key,value)=>db.prepare(`SELECT * FROM ${table} WHERE ${key}=?`).get(value);
 const getRun=(runId)=>find('run','id',runId);
 const acl=(who,sessionId)=>{
   const row=find('acl','sessionId',sessionId);
   return row?.active===1&&who.accountId===row.accountId&&who.authSubject===row.authSubject?row:null;
 };
 const callbacks={
   readBinaryRunBinding:getRun, lockBinaryRun:getRun, authorizeSession:acl,
   authorizeBoundRunAuthor:(hint)=>acl(hint,hint.sessionId),
   isWorkerEnrollmentActive:(id)=>find('worker','id',id)?.active===1,
   getBinary:(runId)=>{const r=find('binary','runId',runId);return r?{...r,bytes:Buffer.from(r.bytes)}:null;},
   storeBinaryAndFinish:({run,attemptId,sha256,sizeBytes,bytes})=>{
     db.prepare('INSERT INTO binary VALUES (?,?,?,?,?)').run(run.id,attemptId,sha256,sizeBytes,bytes);
     const expiry=db.prepare("UPDATE run SET state='succeeded' WHERE id=? AND state='running' AND attemptId=?").run(run.id,attemptId);
     if(expiry.changes!==1)throw Error('state-conflict');
     db.prepare("INSERT INTO event VALUES (?, 'canvas.artifact.ready')").run(run.id);
   }
 };
 let queue=Promise.resolve();
 return {db,repo:{
   async authenticatePrivateWorker(proof){return proof===workerToken&&callbacks.isWorkerEnrollmentActive('csadi-fixture')?{id:'csadi-fixture',active:true}:null;},
   async resolveTrustedCanvasRequest(request){return request.headers.get('authorization')==='Bearer '+readerToken?actor:null;},
   transaction(fn){const operation=queue.then(async()=>{
     db.exec('BEGIN IMMEDIATE');
     try{const value=await fn(callbacks);db.exec('COMMIT');return value;}
     catch(e){db.exec('ROLLBACK');throw e;}
   });queue=operation.catch(()=>{});return operation;}
 }};
}
