import { createServer } from 'node:http';
import { afterEach, expect, it, vi } from 'vitest';
import { createWorkbenchFamilyClient, assertWorkbenchWriteOrigin } from './workbench-family';
const closes: Array<() => Promise<void>>=[];
afterEach(async()=>{vi.unstubAllEnvs();await Promise.all(closes.splice(0).map(close=>close()));});
async function fixture(){
 const requests:Array<{url:string;authorization?:string;cookie?:string;webRequest?:string}>=[];
 const server=createServer((request,response)=>{
  requests.push({url:request.url!,authorization:request.headers.authorization,cookie:request.headers.cookie,webRequest:request.headers['x-family-ai-web-request'] as string});
  if(request.headers.cookie!=='family_ai_web_entry_session_ref=entry-session:fixture; family_ai_web_entry_token=fixture-token-long-enough'){response.writeHead(403);response.end('{}');return;}
  if(request.url==='/api/v1/federation/session'){
   response.writeHead(204,{'X-Family-AI-Context-Ref':'actor-context:fixture','X-Family-AI-Family-Ref':'family:fixture','X-Family-AI-Person-Ref':'person:fixture','X-Family-AI-Person-Display-Name-B64':Buffer.from('测试本人 🚀').toString('base64url'),'X-Family-AI-Context-Expires-At':new Date(Date.now()+60000).toISOString(),'X-Family-AI-Service-Ref':'service:canvas'});response.end();return;
  }
  response.setHeader('Content-Type','application/json');response.end(JSON.stringify({protocolVersion:1,context:{person:{personRef:'person:fixture',displayName:'测试本人 🚀'},family:{familyRef:'family:fixture'},mountedAgents:[],defaultAgentRef:null}}));
 });
 await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));closes.push(()=>new Promise(resolve=>server.close(()=>resolve())));
 const origin=`http://127.0.0.1:${(server.address() as {port:number}).port}`;
 return {requests,client:createWorkbenchFamilyClient({gatewayOrigin:origin,credential:async()=> 'fixture-only-service-token-long'})};
}
const cookie='family_ai_web_entry_session_ref=entry-session:fixture; family_ai_web_entry_token=fixture-token-long-enough';
it('allows the separately configured LAN HTTPS origin without allowing cross-origin Host swaps',()=>{
 vi.stubEnv('CANVAS_LAN_PUBLIC_ORIGIN','https://10.80.110.84:18444');
 const publicOrigin='https://yr-ai.iepose.cn';const lan='https://10.80.110.84:18444';
 expect(()=>assertWorkbenchWriteOrigin(new Request('https://localhost:3001/api/workbench',{headers:{origin:lan,host:'10.80.110.84:18444'}}),publicOrigin,'https://localhost:3001')).not.toThrow();
 for(const headers of [{origin:lan,host:'yr-ai.iepose.cn'},{origin:publicOrigin,host:'10.80.110.84:18444'},{origin:'https://10.80.110.85:18444',host:'10.80.110.85:18444'}])expect(()=>assertWorkbenchWriteOrigin(new Request('https://localhost:3001/api/workbench',{headers}),publicOrigin,'https://localhost:3001')).toThrow('FORBIDDEN');
});
it('accepts the configured private Next adapter origin behind an HTTPS product on its default port',()=>{
 const origin='https://yr-ai.iepose.cn';
 const request=new Request('https://localhost:3001/api/workbench',{headers:{origin,host:'yr-ai.iepose.cn'}});
 expect(()=>assertWorkbenchWriteOrigin(request,origin,'https://localhost:3001')).not.toThrow();
});
it('does not let caller forwarded headers or an arbitrary adapter address grant origin authority',()=>{
 const origin='https://yr-ai.iepose.cn';
 for(const url of ['https://localhost:3002/api/workbench','http://localhost:3001/api/workbench','https://attacker.example/api/workbench']){
  const request=new Request(url,{headers:{origin,host:'yr-ai.iepose.cn','x-forwarded-host':'yr-ai.iepose.cn','x-forwarded-proto':'https'}});
  expect(()=>assertWorkbenchWriteOrigin(request,origin,'https://localhost:3001')).toThrow('FORBIDDEN');
 }
 for(const adapter of ['https://attacker.example','https://localhost:3001/path','https://test-user:test-password@localhost:3001','https://localhost:3001?x=1'])expect(()=>assertWorkbenchWriteOrigin(new Request(origin,{headers:{origin,host:'yr-ai.iepose.cn'}}),origin,adapter)).toThrow('FORBIDDEN');
 expect(()=>assertWorkbenchWriteOrigin(new Request('https://localhost:3001',{headers:{origin:'https://attacker.example',host:'yr-ai.iepose.cn'}}),origin,'https://localhost:3001')).toThrow('FORBIDDEN');
});
it('resolves live Family cookie identity on every call, without forwarding caller identity or unrelated cookies',async()=>{
 const {client,requests}=await fixture();
 expect(await client.session(cookie+'; unrelated=secret')).toMatchObject({personRef:'person:fixture',familyRef:'family:fixture',contextRef:'actor-context:fixture',displayName:'测试本人 🚀'});
 await client.session(cookie);
 expect(requests).toHaveLength(2);expect(requests.every(r=>r.authorization==='Bearer fixture-only-service-token-long' && !r.cookie!.includes('unrelated'))).toBe(true);
});
it('rejects missing/duplicate cookies before any Family network request',async()=>{
 const {client,requests}=await fixture();
 await expect(client.session('')).rejects.toThrow('FORBIDDEN');
 await expect(client.session(cookie+'; family_ai_web_entry_token=other')).rejects.toThrow('FORBIDDEN');
 expect(requests).toHaveLength(0);
});
it('ordinary Entry API forwarding never forwards Canvas service credentials',async()=>{
 const {client,requests}=await fixture();await client.entry(cookie,'GET','/api/v1/web-entry/context');
 expect(requests[0]!.authorization).toBeUndefined();expect(requests[0]!.cookie).toBe(cookie);
});
it('rejects attacker chosen forwarding paths, redirect and non-loopback cleartext origins',async()=>{
 const {client,requests}=await fixture();await expect(client.entry(cookie,'GET','/api/v1/admin/members')).rejects.toThrow('INVALID_REQUEST');expect(requests).toHaveLength(0);
 expect(()=>createWorkbenchFamilyClient({gatewayOrigin:'http://example.com',credential:async()=> 'unused'})).toThrow();
});
it('requires the exact configured origin for browser writes including absent/null and malicious Host',()=>{
 const origin='http://127.0.0.1:34000';
 expect(()=>assertWorkbenchWriteOrigin(new Request(origin,{method:'POST',headers:{origin}}),origin)).not.toThrow();
 for(const headers of [{},{origin:'null'},{origin:'http://127.0.0.1:34001'},{origin,host:'attacker.example'}] as Record<string,string>[])expect(()=>assertWorkbenchWriteOrigin(new Request(origin,{method:'POST',headers}),origin)).toThrow('FORBIDDEN');
});

it('accepts Next internal localhost URL only with exact public Host and Origin',()=>{const origin='http://127.0.0.1:34000';const headers={origin,host:'127.0.0.1:34000'};expect(()=>assertWorkbenchWriteOrigin(new Request('http://localhost:34000/api/workbench',{headers}),origin)).not.toThrow();for(const url of ['http://attacker.example:34000/api/workbench','http://localhost:34001/api/workbench'])expect(()=>assertWorkbenchWriteOrigin(new Request(url,{headers}),origin)).toThrow('FORBIDDEN');expect(()=>assertWorkbenchWriteOrigin(new Request('http://localhost:34000/api/workbench',{headers:{origin,host:'attacker.example:34000'}}),origin)).toThrow('FORBIDDEN');});

it('forwards the existing Family cookie write protocol marker without service bearer',async()=>{const {client,requests}=await fixture();await client.entry(cookie,'POST','/api/v1/threads/thread:fixture/messages',{protocolVersion:1});expect(requests[0]).toMatchObject({webRequest:'1'});expect(requests[0]!.authorization).toBeUndefined();});
it('allowlists only native personal Chat endpoints with bounded expected query shape',async()=>{const {client,requests}=await fixture();await client.entry(cookie,'POST','/api/v1/personal-chats',{protocolVersion:1});await client.entry(cookie,'GET','/api/v1/personal-chats?agentRef=agent%3Afixture&scope=personal&limit=30');await client.entry(cookie,'GET','/api/v1/personal-chats/chat:fixture?agentRef=agent%3Afixture&scope=personal');await client.entry(cookie,'POST','/api/v1/personal-chats/chat:fixture/work-conversions',{});expect(requests).toHaveLength(4);for(const path of ['/api/v1/personal-chats?agentRef=agent%3Afixture&scope=admin','/api/v1/personal-chats?agentRef=agent%3Afixture&scope=personal&personRef=person%3Aother','/api/v1/personal-chats/chat:fixture/messages'])await expect(client.entry(cookie,'GET',path)).rejects.toThrow('INVALID_REQUEST');expect(requests).toHaveLength(4);});


it('uses only fixed service grant routes and rejects caller identity before network',async()=>{
 const requests:Array<{url:string;init:RequestInit}>=[];
 const client=createWorkbenchFamilyClient({gatewayOrigin:'http://127.0.0.1:34000',credential:async()=> 'fixture-only-service-token-long',fetch:async(url,init)=>{requests.push({url:String(url),init:init!});return Response.json({schemaVersion:'project-transfer/1.0',people:[{personRef:'person:member',displayName:'Verified member'}]});}});
 expect(await client.transferMembers(cookie+'; unrelated=secret')).toMatchObject({people:[{personRef:'person:member'}]});
 expect(requests[0]!.url).toBe('http://127.0.0.1:34000/api/v1/federation/project-transfers/members');
 const headers=new Headers(requests[0]!.init.headers);expect(headers.get('authorization')).toBe('Bearer fixture-only-service-token-long');expect(headers.get('cookie')).toBe(cookie);
 await expect(client.prepareTransfer(cookie,{schemaVersion:'project-transfer/1.0',workflowId:'a544aaed-83e9-405a-970e-15866bb182f4',commandKey:'e742f720-9b7a-4610-9a1c-623f17104bcb',agentRef:'agent:fixture',messageRefs:['message:selected'],personRef:'person:attacker'} as never)).rejects.toThrow('INVALID_REQUEST');
 expect(requests).toHaveLength(1);
});

it('maps a hidden foreign private resource to a safe authorization denial',async()=>{
 const client=createWorkbenchFamilyClient({gatewayOrigin:'http://127.0.0.1:34000',credential:async()=> 'fixture-only-service-token-long',fetch:async()=>Response.json({error:'not_found'},{status:404})});
 await expect(client.entry(cookie,'GET','/api/v1/personal-chats/chat:foreign?agentRef=agent%3Afixture&scope=personal')).rejects.toThrow('FORBIDDEN');
});
