import {AuthorizationError} from '@ai-super-canvas/db';
import type {TrustedFamilyActorContext,WorkAuthorizationVerification} from '@ai-super-canvas/core';
/** Only use the actor returned by the authenticated live Work authorization verifier. */
export function verifiedWorkActorContext(actor:WorkAuthorizationVerification['actor']):TrustedFamilyActorContext{
 const base=actor.roles.filter(role=>['owner','adult','child','elder'].includes(role));
 if(actor.product!=='canvas'||base.length!==1||(!Number.isFinite(Date.parse(actor.expiresAt))||Date.parse(actor.expiresAt)<=Date.now()))throw new AuthorizationError();
 return {...actor,familyRole:base[0] as TrustedFamilyActorContext['familyRole']};
}
