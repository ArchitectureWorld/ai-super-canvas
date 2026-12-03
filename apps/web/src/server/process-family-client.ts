import { createHash } from 'node:crypto';
import { canonicalIntegrationJson, whoReadCommandSchema, whoReadIntentRequestSchema, type WhoReadCommand, federationAgentListV1Schema, reviewIntentRequestSchema, reviewCommandSchema, workAuthorizationVerificationSchema, type ReviewCommand } from '@ai-super-canvas/core';
import { createFamilyAuthorizationVerifier, familyServiceOrigin } from './family-authorization';
export function processServiceOrigin(value: string): URL {
  return familyServiceOrigin(value);
}
function entryCookies(raw: string) {
  const names=['family_ai_web_entry_session_ref','family_ai_web_entry_token'];
  const pairs=raw.split(';').map(value=>value.trim()).filter(value=>names.includes(value.split('=')[0]!));
  if (pairs.length!==2 || new Set(pairs.map(value=>value.split('=')[0])).size!==2 || pairs.some(value=>value.length>12000 || !/^[\x21-\x3a\x3c-\x7e]+$/.test(value))) throw new Error('FAMILY_AUTHORIZATION_DENIED');
  return pairs.join('; ');
}
export type ProcessIdentity = { familyRef:string; personRef:string; actorContextRef:string; sourceWorkUri?:string };
export function createProcessFamilyClient(options:{gatewayOrigin:string;privateFederationOrigin?:string;credential:()=>Promise<string>;fetch?:typeof fetch}) {
  const origin=familyServiceOrigin(options.gatewayOrigin,options.privateFederationOrigin);
  const verify=createFamilyAuthorizationVerifier(options);
  async function request(path:string, init:RequestInit) {
    const credential=await options.credential();
    if (!/^[\x21-\x7e]{16,4096}$/.test(credential)) throw new Error('FAMILY_AUTHORIZATION_UNAVAILABLE');
    let response:Response;
    try{response=await (options.fetch??fetch)(new URL(path,origin),{...init,headers:{...init.headers,authorization:`Bearer ${credential}`},redirect:'error',cache:'no-store',signal:AbortSignal.timeout(5000)});}catch{throw new Error('FAMILY_AUTHORIZATION_UNAVAILABLE');}
    if (!response.ok) throw new Error(response.status>=500?'FAMILY_AUTHORIZATION_UNAVAILABLE':'FAMILY_AUTHORIZATION_DENIED');
    try{return await response.json();}catch(error){if(error instanceof TypeError||error instanceof Error&&['TimeoutError','AbortError'].includes(error.name))throw new Error('FAMILY_AUTHORIZATION_UNAVAILABLE');throw error;}
  }
  return {
    async identity(contextRef:string):Promise<ProcessIdentity> {
      if (!/^actor-context:[a-zA-Z0-9:_-]{1,220}$/.test(contextRef)) throw new Error('FAMILY_AUTHORIZATION_DENIED');
      try {
        const result=federationAgentListV1Schema.parse(await request('/api/v1/federation/agents',{headers:{'X-Family-AI-Context-Ref':contextRef}}));
        if (result.scope.product!=='canvas' || result.scope.actorContextRef!==contextRef) throw new Error();
        return {familyRef:result.scope.familyRef,personRef:result.scope.personRef,actorContextRef:contextRef};
      } catch(error) {if(error instanceof Error&&error.message==='FAMILY_AUTHORIZATION_UNAVAILABLE')throw error;throw new Error('FAMILY_AUTHORIZATION_DENIED');}
    },
    async whoRead(command:WhoReadCommand, authorizationRef:string):Promise<ProcessIdentity> {
      const normalized=whoReadCommandSchema.parse(command);
      const proof=workAuthorizationVerificationSchema.parse(await verify({protocolVersion:1,operation:'read_who',authorizationRef,payloadHash:createHash('sha256').update(canonicalIntegrationJson(normalized)).digest('hex')}));
      if(proof.actor.product!=='canvas')throw new Error('FAMILY_AUTHORIZATION_DENIED');
      return {familyRef:proof.actor.familyRef,personRef:proof.actor.personRef,actorContextRef:proof.actor.contextRef,sourceWorkUri:proof.sourceWork.uri};
    },
    async whoIntent(body:unknown,cookie:string) {
      const input=whoReadIntentRequestSchema.parse(body);
      const result=await request('/api/v1/federation/who-read-intents',{method:'POST',headers:{'Content-Type':'application/json',cookie:entryCookies(cookie)},body:JSON.stringify(input)});
      const expiresAt=Date.parse(result?.expiresAt);
      if(!result||typeof result!=='object'||!/^work-authorization:[a-f0-9]{64}$/.test(result.authorizationRef)||!Number.isFinite(expiresAt)||expiresAt<=Date.now()||expiresAt>Date.now()+60_000)throw new Error('FAMILY_AUTHORIZATION_DENIED');
      return {authorizationRef:result.authorizationRef as string,expiresAt:result.expiresAt as string};
    },
    async review(command:ReviewCommand, authorizationRef:string):Promise<ProcessIdentity> {
      const normalized=reviewCommandSchema.parse(command);
      const proof=workAuthorizationVerificationSchema.parse(await verify({protocolVersion:1,operation:'review',authorizationRef,payloadHash:createHash('sha256').update(canonicalIntegrationJson(normalized)).digest('hex')}));
      if (proof.actor.product!=='canvas') throw new Error('FAMILY_AUTHORIZATION_DENIED');
      return {familyRef:proof.actor.familyRef,personRef:proof.actor.personRef,actorContextRef:proof.actor.contextRef,sourceWorkUri:proof.sourceWork.uri};
    },
    async intent(body:unknown,cookie:string) {
      const input=reviewIntentRequestSchema.parse(body);
      const result=await request('/api/v1/federation/review-intents',{method:'POST',headers:{'Content-Type':'application/json',cookie:entryCookies(cookie)},body:JSON.stringify(input)});
      if (!result || typeof result!=='object' || !/^work-authorization:[a-f0-9]{64}$/.test(result.authorizationRef) || !Number.isFinite(Date.parse(result.expiresAt))) throw new Error('FAMILY_AUTHORIZATION_DENIED');
      return {authorizationRef:result.authorizationRef as string,expiresAt:result.expiresAt as string};
    },
  };
}
