import { expect, it } from 'vitest';
import { createProcessFamilyClient } from './process-family-client';
it('fails closed for a wrong product or context returned by the trusted Family endpoint', async () => {
  const client=createProcessFamilyClient({ gatewayOrigin:'http://127.0.0.1:39001',credential:async()=>'fixture-service-token-long',fetch:async()=>new Response(JSON.stringify({protocolVersion:1,scope:{product:'me',actorContextRef:'actor-context:other'},agents:[]})) });
  await expect(client.identity('actor-context:fixture')).rejects.toThrow('FAMILY_AUTHORIZATION_DENIED');
});
it('keeps credentials on a fixed loopback origin and disables redirects', async () => {
  let seen: RequestInit | undefined;
  const client=createProcessFamilyClient({ gatewayOrigin:'http://127.0.0.1:39001',credential:async()=>'fixture-service-token-long',fetch:async(_url,init)=>{seen=init;return new Response('',{status:403});} });
  await expect(client.identity('actor-context:fixture')).rejects.toThrow('FAMILY_AUTHORIZATION_DENIED');
  expect(seen).toMatchObject({redirect:'error',cache:'no-store'});
  expect(()=>createProcessFamilyClient({gatewayOrigin:'http://example.com',credential:async()=>''})).toThrow('FAMILY_AUTHORIZATION_UNAVAILABLE');
});
it('never forwards ordinary service context as human intent or unrelated cookies', async () => {
  let calls=0;
  const client=createProcessFamilyClient({gatewayOrigin:'http://127.0.0.1:39001',credential:async()=>'fixture-service-token-long',fetch:async()=>{calls++;return new Response('{}');} });
  await expect(client.intent({},'other_cookie=private')).rejects.toThrow();
  expect(calls).toBe(0);
});
it('private Who read intent requires Entry cookies and binds a distinct operation to the full command',async()=>{
 const workflowId='00000000-0000-4000-8000-000000000001';const command={protocolVersion:1 as const,workflowId,graphNamespace:'me_who' as const};
 let calls=0;let body:unknown;let forwarded='';
 const client=createProcessFamilyClient({gatewayOrigin:'http://127.0.0.1:39001',credential:async()=>'fixture-service-token-long',fetch:async(url,init)=>{
  calls++;body=JSON.parse(init?.body as string);forwarded=(init?.headers as Record<string,string>).cookie??'';
  expect(String(url)).toBe('http://127.0.0.1:39001/api/v1/federation/who-read-intents');
  expect(init).toMatchObject({redirect:'error',cache:'no-store'});
  return Response.json({authorizationRef:'work-authorization:'+'a'.repeat(64),expiresAt:new Date(Date.now()+60000).toISOString()});
 }});
 const intent={protocolVersion:1 as const,workRef:'work:synthetic',sourceSequence:0,command};
 await expect(client.whoIntent(intent,'other_cookie=private')).rejects.toThrow();expect(calls).toBe(0);
 const cookie='family_ai_web_entry_session_ref=entry-session:synthetic; family_ai_web_entry_token=synthetic-only-token; private_cookie=do-not-forward';
 expect((await client.whoIntent(intent,cookie)).authorizationRef).toBe('work-authorization:'+'a'.repeat(64));
 expect(body).toEqual(intent);expect(forwarded).not.toContain('private_cookie');
});
it.each([401,403])('preserves real %s revocation as denied',async status=>{const client=createProcessFamilyClient({gatewayOrigin:'http://127.0.0.1:39001',credential:async()=>'fixture-service-token-long',fetch:async()=>Response.json({error:'FORBIDDEN'},{status})});await expect(client.identity('actor-context:fixture')).rejects.toThrow('FAMILY_AUTHORIZATION_DENIED');});
it.each(['timeout','unavailable'])('rejects %s without inventing a revocation',async kind=>{const client=createProcessFamilyClient({gatewayOrigin:'http://127.0.0.1:39001',credential:async()=>'fixture-service-token-long',fetch:async()=>{if(kind==='timeout')throw new DOMException('timed out','TimeoutError');return Response.json({error:'UNAVAILABLE'},{status:503});}});await expect(client.identity('actor-context:fixture')).rejects.toThrow('FAMILY_AUTHORIZATION_UNAVAILABLE');});
it.each(['TimeoutError','AbortError','TypeError'])('body %s remains unavailable after successful response headers',async name=>{const response=Response.json({});response.json=async()=>{if(name==='TypeError')throw new TypeError('connection lost');throw new DOMException('body interrupted',name);};const client=createProcessFamilyClient({gatewayOrigin:'http://127.0.0.1:39001',credential:async()=>'fixture-service-token-long',fetch:async()=>response});await expect(client.identity('actor-context:fixture')).rejects.toThrow('FAMILY_AUTHORIZATION_UNAVAILABLE');});
it('malformed successful JSON remains denied',async()=>{const client=createProcessFamilyClient({gatewayOrigin:'http://127.0.0.1:39001',credential:async()=>'fixture-service-token-long',fetch:async()=>new Response('{')});await expect(client.identity('actor-context:fixture')).rejects.toThrow('FAMILY_AUTHORIZATION_DENIED');});
