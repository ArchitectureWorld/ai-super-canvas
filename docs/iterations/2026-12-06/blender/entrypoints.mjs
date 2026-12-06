import {completeWorkerBinaryResult,downloadWorkerBinaryResult} from './binary-result.mjs';
const MAX=10_000_000;
const JWTISH=/^Bearer [A-Za-z0-9_-]{43,128}$/;
const SHA=/^[a-f0-9]{64}$/;
const noStore={'cache-control':'no-store','x-content-type-options':'nosniff'};
const answer=(code)=>new Response(null,{status:code,headers:noStore});
async function boundedBytes(request) {
 const advertised=request.headers.get('content-length');
 if (advertised!==null && (!/^\d+$/.test(advertised)||Number(advertised)>MAX)) return { status:413 };
 if (!request.body) return {status:400};
 const reader=request.body.getReader(); let n=0; const chunks=[];
 try {
   while(true){ const {done,value}=await reader.read(); if(done)break;
     n+=value.byteLength; if(n>MAX){await reader.cancel();return {status:413};} chunks.push(Buffer.from(value)); }
   if(advertised!==null&&n!==Number(advertised)) return {status:400};
   return {body:Buffer.concat(chunks,n)};
 } catch { return {status:400}; } finally {reader.releaseLock();}
}
// These handlers require transaction-aware bindings from the SAME Canvas
// authoritative repository; startup must keep them disabled until supplied.
export function createBinaryEntrypoints({repo,clock=Date.now}) {
 return {
  async POST(request,{params}) {
    const {runId,attemptId}=await params;
    const authorization=request.headers.get('authorization')??'';
    if(!JWTISH.test(authorization))return answer(403);
    const proof=authorization.slice(7);
    if(!await repo.authenticatePrivateWorker(proof)) return answer(403);
    if(request.headers.get('content-type')!=='application/octet-stream')return answer(415);
    if(!['identity',null].includes(request.headers.get('content-encoding')))return answer(415);
    const expectedSha=request.headers.get('x-artifact-sha256')??'';
    if(!SHA.test(expectedSha))return answer(422);
    const got=await boundedBytes(request);if(!got.body)return answer(got.status);
    const result=await completeWorkerBinaryResult(repo,{proof,runId,attemptId,body:got.body,expectedSha,now:clock()});
    return result.status===200||result.status===201 ? Response.json({sha256:result.sha256,sizeBytes:result.sizeBytes},{status:result.status,headers:noStore}) : answer(result.status);
  },
  async GET(request,{params}) {
    const {sessionId,runId}=await params;
    const result=await downloadWorkerBinaryResult(repo,{request,sessionId,runId});
    return result.status===200?new Response(result.bytes,{status:200,headers:{...result.header,'Content-Length':String(result.bytes.length)}}):answer(result.status);
  }
 };
}
