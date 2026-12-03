import {afterEach,expect,it,vi} from 'vitest';
import {assertWorkbenchWriteOrigin} from './workbench-family';
import {makeWorkbenchHandler} from './workbench-handlers';
import {makeWorkbenchAttachmentsHandler} from './workbench-attachments';
import {makeWorkbenchEventsHandler} from './workbench-events';

const publicOrigin='https://yr-ai.iepose.cn';
const rewritten='https://127.0.0.1:18001';
const id='11111111-1111-4111-8111-111111111111';
const identity={familyRef:'family:fixture',personRef:'person:fixture',contextRef:'actor-context:fixture',displayName:'Fixture',expiresAt:new Date(Date.now()+60000).toISOString()};
afterEach(()=>vi.unstubAllEnvs());
function configure(){vi.stubEnv('CANVAS_PUBLIC_PROXY_REWRITTEN_ORIGIN',rewritten);vi.stubEnv('CANVAS_INTERNAL_REQUEST_ORIGIN','https://localhost:3001');vi.stubEnv('CANVAS_LAN_PUBLIC_ORIGIN','https://10.80.110.84:18444');}
function request(path='/api/workbench',method='POST',extra:Record<string,string>={},body?:string){return new Request('https://localhost:3001'+path,{method,headers:{host:'yr-ai.iepose.cn',origin:rewritten,'sec-fetch-site':'same-origin','sec-fetch-mode':'cors','sec-fetch-dest':'empty','content-type':'application/json',...extra},...(body===undefined?{}:{body})});}

it.each(['POST','PUT','DELETE','GET'])('accepts only the configured public proxy browser request for %s',method=>{
 configure();expect(()=>assertWorkbenchWriteOrigin(request('/api/workbench',method),publicOrigin)).not.toThrow();
 expect(()=>assertWorkbenchWriteOrigin(request('/api/workbench',method,{'sec-fetch-mode':'same-origin'}),publicOrigin)).not.toThrow();
});
it('fails closed for missing, same-site, cross-site, invalid metadata, unknown Origin, Host and adapter',()=>{
 configure();
 for(const extra of [{'sec-fetch-site':''},{'sec-fetch-site':'same-site'},{'sec-fetch-site':'cross-site'},{'sec-fetch-site':'none'},{'sec-fetch-site':'same-origin,cross-site'},{'sec-fetch-mode':''},{'sec-fetch-mode':'no-cors'},{'sec-fetch-mode':'navigate'},{'sec-fetch-dest':''},{'sec-fetch-dest':'document'},{origin:'null'},{origin:'https://evil.example'},{origin:'https://127.0.0.1:18002'},{host:'evil.example'},{host:''}] as Record<string,string>[])expect(()=>assertWorkbenchWriteOrigin(request('/api/workbench','POST',extra),publicOrigin)).toThrow('FORBIDDEN');
 const missing=request();missing.headers.delete('host');expect(()=>assertWorkbenchWriteOrigin(missing,publicOrigin)).toThrow('FORBIDDEN');
 expect(()=>assertWorkbenchWriteOrigin(new Request('https://evil.example/api/workbench',request()),publicOrigin)).toThrow('FORBIDDEN');
});
it('is disabled by default, never grants the LAN rewritten Origin and ignores spoofed original-origin headers',()=>{
 configure();vi.stubEnv('CANVAS_PUBLIC_PROXY_REWRITTEN_ORIGIN','');expect(()=>assertWorkbenchWriteOrigin(request(),publicOrigin)).toThrow('FORBIDDEN');
 vi.stubEnv('CANVAS_PUBLIC_PROXY_REWRITTEN_ORIGIN',rewritten);
 expect(()=>assertWorkbenchWriteOrigin(request('/api/workbench','POST',{host:'10.80.110.84:18444'}),publicOrigin)).toThrow('FORBIDDEN');
 expect(()=>assertWorkbenchWriteOrigin(request('/api/workbench','POST',{host:'10.80.110.84:18444',origin:'https://10.80.110.84:18444','sec-fetch-site':''}),publicOrigin)).not.toThrow();
 expect(()=>assertWorkbenchWriteOrigin(request('/api/workbench','POST',{origin:'https://evil.example','x-original-origin':publicOrigin,'x-forwarded-origin':publicOrigin}),publicOrigin)).toThrow('FORBIDDEN');
});
it('retains canonical Origin behavior and rejects unsafe proxy configuration',()=>{
 configure();expect(()=>assertWorkbenchWriteOrigin(request('/api/workbench','POST',{origin:publicOrigin,'sec-fetch-site':''}),publicOrigin)).not.toThrow();
 for(const value of ['https://evil.example','http://127.0.0.1:18001','https://127.0.0.1:18001/path','https://test-user:test-password@127.0.0.1:18001']){vi.stubEnv('CANVAS_PUBLIC_PROXY_REWRITTEN_ORIGIN',value);expect(()=>assertWorkbenchWriteOrigin(request(),publicOrigin)).toThrow('FORBIDDEN');}
});
it('allows pre-session pairing through the browser guard without granting identity, and keeps strict JSON',async()=>{
 configure();let claims=0;let sessions=0;
 const handler=makeWorkbenchHandler({publicOrigin,family:{session:async()=>{sessions++;throw new Error('FORBIDDEN');},entry:async()=>{claims++;const headers=new Headers();for(const name of ['entry_session_ref','entry_token','device_ref','device_credential'])headers.append('set-cookie',`family_ai_web_${name}=synthetic; Path=/; HttpOnly; SameSite=Strict; Priority=High; Secure${name.startsWith('device_')?'; Max-Age=31536000':''}`);return new Response(null,{status:204,headers});}},repository:()=>{throw new Error('FORBIDDEN');}});
 expect((await handler(request(undefined,'POST',{},JSON.stringify({action:'pair',code:'ABCD-EFGH',deviceName:'Fixture'})))).status).toBe(204);expect(claims).toBe(1);expect(sessions).toBe(0);
 expect((await handler(request(undefined,'POST',{},'{"action":"session"}'))).status).toBe(403);expect(sessions).toBe(1);
 expect((await handler(request(undefined,'POST',{'content-type':'text/plain'},'{"action":"pair","code":"ABCD-EFGH","deviceName":"Fixture"}'))).status).toBe(400);expect(claims).toBe(1);
});
it('blocks every main action before downstream identity, database or model access for hostile metadata',async()=>{
 configure();const actions=['pair','session','projects','open','project-overview','document-import','document-evidence','code-sources','code-import','code-evidence','evidence','who-evidence','who-graph','project-summary','project-document-version','project-search','project-search-hit','project-export','create','convert','transfer-selected','shared-content','project-transfer-targets','project-members','project-member-directory','project-member-grant','project-member-revoke','chat','personal-chat-list','personal-chat-create','personal-chat-open','send-chat','branch','revise-trunk','fork-message','prepare-test-session','lifecycle','lifecycle-status','run-status','cancel-run','retry-run','test-lifecycle-control','test-run-control','run','sync','proposal-evidence','proposal-list','proposal-create','proposal-diff','proposal-rebase','proposal-accept','graph','review'];
 let effects=0;const forbidden=async()=>{effects++;throw new Error('FORBIDDEN');};
 const handler=makeWorkbenchHandler({publicOrigin,family:{session:forbidden,entry:forbidden},repository:()=>{effects++;throw new Error('FORBIDDEN');}});
 for(const action of actions)for(const site of ['','same-site','cross-site'])expect((await handler(request(undefined,'POST',{'sec-fetch-site':site},JSON.stringify({action})))).status).toBe(403);
 expect(effects).toBe(0);
});
it.each(['POST','PUT','DELETE'])('retains attachment %s identity authorization and rejects hostile metadata before it',async method=>{
 configure();let sessions=0;const handler=makeWorkbenchAttachmentsHandler({publicOrigin,family:{session:async()=>{sessions++;throw new Error('FORBIDDEN');}} as never,open:async()=>{throw new Error('FORBIDDEN');}});
 expect((await handler(request('/api/workbench/attachments',method))).status).toBe(403);expect(sessions).toBe(1);
 for(const site of ['','same-site','cross-site'])expect((await handler(request('/api/workbench/attachments',method,{'sec-fetch-site':site}))).status).toBe(403);
 expect(sessions).toBe(1);
});
it('forwards compatible attachment upload, chunk and deletion only after live session and Chat checks',async()=>{
 configure();const calls:string[]=[];let revoked=false;
 const family={session:async()=>{if(revoked)throw new Error('FORBIDDEN');return identity;},entry:async()=>Response.json({chat:{threadRef:'thread:fixture'}}),attachment:async(_cookie:string,method:string,path:string)=>{calls.push(method+' '+path);return method==='DELETE'?new Response(null,{status:204}):Response.json(method==='POST'?{protocolVersion:1,attachmentRef:'attachment:fixture',chunkBytes:8388608,chunkCount:1,receivedChunkIndexes:[],expiresAt:'2099-01-01T00:00:00Z'}:{protocolVersion:1,attachmentRef:'attachment:fixture',chunkIndex:0,receivedBytes:3,sha256:'a'.repeat(64),replayed:false});}};
 const handler=makeWorkbenchAttachmentsHandler({publicOrigin,family:family as never,open:async()=>{throw new Error('FORBIDDEN');}});
 const body=JSON.stringify({protocolVersion:1,fileName:'a.txt',mediaType:'text/plain',sizeBytes:3,commandKey:'fixture',expectedSha256:'a'.repeat(64)});
 expect((await handler(request('/api/workbench/attachments','POST',{},body))).status).toBe(200);
 expect((await handler(request('/api/workbench/attachments?attachmentRef=attachment:fixture&chunkIndex=0','PUT',{'content-type':'application/octet-stream','x-family-ai-chunk-sha256':'a'.repeat(64)},'abc'))).status).toBe(200);
 expect((await handler(request('/api/workbench/attachments?attachmentRef=attachment:fixture','DELETE'))).status).toBe(204);
 expect(calls).toEqual(['POST /api/v1/attachments/uploads','PUT /api/v1/attachments/uploads/attachment:fixture/chunks/0','DELETE /api/v1/attachments/uploads/attachment:fixture']);
 revoked=true;expect((await handler(request('/api/workbench/attachments','POST',{},body))).status).toBe(403);expect(calls).toHaveLength(3);
});
it('opens compatible SSE with live identity, still denies revoked identity and cross-site before backend access',async()=>{
 configure();let sessions=0;let revoked=false;
 const handler=makeWorkbenchEventsHandler({publicOrigin,session:async()=>{sessions++;if(revoked)throw new Error('FORBIDDEN');return identity;},backend:()=>({open:async()=>({sources:[],sequence:0,reset:false,events:[]}),poll:async()=>({sources:[],sequence:0,reset:false,events:[]}),proof:async()=>({sources:[],visible:false})})});
 const path='/api/workbench/events?workflowId='+id;const response=await handler(request(path,'GET'));expect(response.status).toBe(200);await response.body!.cancel();expect(sessions).toBe(1);
 for(const site of ['','same-site','cross-site'])expect((await handler(request(path,'GET',{'sec-fetch-site':site}))).status).toBe(403);expect(sessions).toBe(1);
 revoked=true;expect((await handler(request(path,'GET'))).status).toBe(403);expect(sessions).toBe(2);
});
