import {it,expect} from 'vitest';
import {makeWorkbenchAttachmentsHandler} from './workbench-attachments';
const identity={familyRef:'family:test',personRef:'person:test',contextRef:'actor-context:test',displayName:'Test',expiresAt:'2099-01-01T00:00:00Z'};
const publicOrigin='http://127.0.0.1:34000';
function request(query='',method='POST',body=JSON.stringify({protocolVersion:1,fileName:'a.txt',mediaType:'text/plain',sizeBytes:3,commandKey:'test',expectedSha256:'a'.repeat(64)})){return new Request(publicOrigin+'/api/workbench/attachments'+query,{method,headers:{origin:publicOrigin,'Content-Type':'application/json'},body:method==='GET'?undefined:body});}
it('rejects a remote asset URL before proxying any bytes',async()=>{let effects=0;const family={session:async()=>identity,entry:async()=>Response.json({}),attachment:async()=>{effects++;return Response.json({});}};const handler=makeWorkbenchAttachmentsHandler({publicOrigin,family:family as never,open:async()=>({}) as never});expect((await handler(request('?attachmentRef=https%3A%2F%2Fevil.test','GET'))).status).toBe(400);expect(effects).toBe(0);});
it('rechecks current Chat after actual upload reply and hides its result on revoked authority',async()=>{let calls=0,effects=0;const family={session:async()=>identity,entry:async()=>{if(++calls>2)throw new Error('FORBIDDEN');return Response.json({chat:{threadRef:'thread:test'}});},attachment:async()=>{effects++;return Response.json({protocolVersion:1,attachmentRef:'attachment:test',chunkBytes:8388608,chunkCount:1,receivedChunkIndexes:[],expiresAt:'2099-01-01T00:00:00Z'});}};const handler=makeWorkbenchAttachmentsHandler({publicOrigin,family:family as never,open:async()=>({}) as never});const response=await handler(request());expect(response.status).toBe(403);expect(await response.json()).toEqual({error:'FORBIDDEN'});expect(effects).toBe(1);});
it('requires downloaded attachment to belong to the current Home thread',async()=>{let effects=0;const family={session:async()=>identity,entry:async(_c:string,_m:string,path:string)=>Response.json(path.startsWith('/api/v1/chat?')?{chat:{threadRef:'thread:test'}}:{messages:[{attachments:[{attachmentRef:'attachment:other'}]}]}),attachment:async()=>{effects++;return new Response('secret');}};const handler=makeWorkbenchAttachmentsHandler({publicOrigin,family:family as never,open:async()=>({}) as never});expect((await handler(request('?attachmentRef=attachment:test','GET'))).status).toBe(403);expect(effects).toBe(0);});

it('rejects duplicate scope keys and unknown upload operations before Family authority or effects',async()=>{let sessions=0;const family={session:async()=>{sessions++;return identity;}};const handler=makeWorkbenchAttachmentsHandler({publicOrigin,family:family as never,open:async()=>({}) as never});for(const q of ['?chatRef=chat:one&chatRef=chat:two','?operation=remote','?url=https://evil.test'])expect((await handler(request(q))).status).toBe(400);expect(sessions).toBe(0);});

it('buffers shared file bytes and denies a source or member epoch revoked before completion',async()=>{
 for(const mode of ['source','epoch']){
  let release!:()=>void,started!:()=>void;const reached=new Promise<void>(r=>started=r),held=new Promise<void>(r=>release=r);let revoked=false;
  const snapshot={transferRef:'project-transfer:fixture',assets:[{attachmentRef:'attachment:test'}]};
  const family={session:async()=>identity,downloadTransfer:async()=>new Response(new ReadableStream({async start(controller){started();await held;controller.enqueue(new TextEncoder().encode('FILE_SECRET'));controller.close();}}))};
  const handler=makeWorkbenchAttachmentsHandler({publicOrigin,family:family as never,open:async()=>{throw new Error('FORBIDDEN');},shared:async()=>{if(revoked&&mode==='source')throw new Error('FORBIDDEN');return {snapshot:snapshot as never,aclVersion:revoked?3:1};}});
  const pending=handler(request('?workflowId=11111111-1111-4111-8111-111111111111&transferRef=project-transfer:fixture&attachmentRef=attachment:test','GET'));await reached;revoked=true;release();
  const response=await pending;expect(response.status).toBe(403);expect(await response.text()).not.toContain('FILE_SECRET');
 }
});
it('keeps old Home attachment reads on its actual Agent and rejects cross-scope selectors',async()=>{
 const paths:string[]=[];let effects=0;const family={session:async()=>identity,entry:async(_cookie:string,_method:string,path:string)=>{paths.push(path);if(path==='/api/v1/chat?timezone=Etc%2FUTC&agentRef=agent%3Aold')return Response.json({chat:{threadRef:'thread:old',agentRef:'agent:old'}});if(path==='/api/v1/threads/thread:old/messages')return Response.json({messages:[{attachments:[{attachmentRef:'attachment:test'}]}]});throw new Error('FORBIDDEN');},attachment:async()=>{effects++;return new Response('Synthetic owned bytes');}};
 const handler=makeWorkbenchAttachmentsHandler({publicOrigin,family:family as never,open:async()=>({}) as never});
 const response=await handler(request('?homeAgentRef=agent:old&attachmentRef=attachment:test','GET'));expect(response.status).toBe(200);expect(await response.text()).toBe('Synthetic owned bytes');expect(paths.filter(p=>p.startsWith('/api/v1/chat')).every(p=>p.includes('agentRef=agent%3Aold'))).toBe(true);expect(effects).toBe(1);
 expect((await handler(request('?homeAgentRef=agent:old&chatRef=chat:other&attachmentRef=attachment:test','GET'))).status).toBe(400);expect(effects).toBe(1);
});
it('authorizes every project upload stage against its current session and withholds revoked replies',async()=>{
 const workflowId='11111111-1111-4111-8111-111111111111',sessionId='22222222-2222-4222-8222-222222222222';let revoked=false,effects=0;
 const family={session:async()=>identity,attachment:async()=>{effects++;revoked=true;return Response.json({protocolVersion:1,attachmentRef:'attachment:test',chunkBytes:8388608,chunkCount:1,receivedChunkIndexes:[],expiresAt:'2099-01-01T00:00:00Z'});}};
 const handler=makeWorkbenchAttachmentsHandler({publicOrigin,family:family as never,authorizeWrite:async()=>{},open:async()=>{if(revoked)throw new Error('FORBIDDEN');return {blocks:[{id:sessionId}]} as never;}});
 const response=await handler(request(`?workflowId=${workflowId}&sessionId=${sessionId}`));expect(response.status).toBe(403);expect(effects).toBe(1);
});
it('rejects project uploads to foreign sessions before contacting the attachment authority',async()=>{
 let effects=0;const family={session:async()=>identity,attachment:async()=>{effects++;return Response.json({});}};
 const handler=makeWorkbenchAttachmentsHandler({publicOrigin,family:family as never,open:async()=>({blocks:[]}) as never});
 expect((await handler(request('?workflowId=11111111-1111-4111-8111-111111111111&sessionId=22222222-2222-4222-8222-222222222222'))).status).toBe(403);expect(effects).toBe(0);
});
it('rechecks ownership for chunks, completion, deletion and idempotent upload retries',async()=>{
 const base='?workflowId=11111111-1111-4111-8111-111111111111&sessionId=22222222-2222-4222-8222-222222222222';
 for(const [method,query] of [['POST',base],['PUT',base+'&attachmentRef=attachment:test&chunkIndex=0'],['POST',base+'&attachmentRef=attachment:test&operation=complete'],['DELETE',base+'&attachmentRef=attachment:test']]){
 let effects=0;const family={session:async()=>identity,attachment:async()=>{effects++;return Response.json({});}};
 const handler=makeWorkbenchAttachmentsHandler({publicOrigin,family:family as never,open:async()=>{throw new Error('FORBIDDEN');}});
 for(let attempt=0;attempt<2;attempt++)expect((await handler(request(query,method))).status).toBe(403);expect(effects).toBe(0);
 }
});
it('rejects a member switch between project authorization and attachment mutation',async()=>{
 let calls=0,effects=0;const family={session:async()=>++calls>1?{...identity,personRef:'person:other'}:identity,attachment:async()=>{effects++;return Response.json({});}};
 const handler=makeWorkbenchAttachmentsHandler({publicOrigin,family:family as never,open:async()=>({blocks:[{id:'22222222-2222-4222-8222-222222222222'}]}) as never});
 expect((await handler(request('?workflowId=11111111-1111-4111-8111-111111111111&sessionId=22222222-2222-4222-8222-222222222222'))).status).toBe(403);expect(effects).toBe(0);
});
it('requires current write authority even when a project and session remain readable',async()=>{let writes=0,effects=0;const family={session:async()=>identity,attachment:async()=>{effects++;return Response.json({});}};const handler=makeWorkbenchAttachmentsHandler({publicOrigin,family:family as never,open:async()=>({blocks:[{id:'22222222-2222-4222-8222-222222222222'}]}) as never,authorizeWrite:async()=>{writes++;throw new Error('FORBIDDEN');}});expect((await handler(request('?workflowId=11111111-1111-4111-8111-111111111111&sessionId=22222222-2222-4222-8222-222222222222'))).status).toBe(403);expect(writes).toBe(1);expect(effects).toBe(0);});
