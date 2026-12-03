// UI navigation hint only. The caller must already have verified current
// identity and the requested project through the normal authorization path.
export interface SessionOpenTarget {
 readonly personRef:string;
 readonly workflowId:string;
 readonly sessionId:string;
}

interface PendingSessionOpen { readonly phase:'pending'; readonly target:SessionOpenTarget }
export interface ClaimedSessionOpen {
 readonly phase:'claimed';
 readonly target:SessionOpenTarget;
 readonly generation:number;
 readonly read:number;
}
export type SessionOpenIntent=PendingSessionOpen|ClaimedSessionOpen|null;

export interface SessionOpenDestination {
 readonly kind:'native-canvas'|'other'|'shared-only'|'explicit-source';
 readonly personRef:string|null;
 readonly workflowId:string|null;
 readonly generation:number;
 readonly read:number;
}

export interface AuthorizedSessionOpenRead {
 readonly personRef:string|null;
 readonly generation:number;
 readonly read:number;
 readonly opened:{readonly id:string;readonly blocks:readonly {readonly id:string}[]}|null;
}

export type SessionOpenResult=
 | {readonly kind:'none'}
 | {readonly kind:'missing'}
 | {readonly kind:'open';readonly sessionId:string};

export function armSessionOpen(target:SessionOpenTarget):PendingSessionOpen {
 return {phase:'pending',target:{...target}};
}

/** Assign the result to the owning ref. A different destination drops the intent. */
export function claimSessionOpen(state:SessionOpenIntent,destination:SessionOpenDestination):ClaimedSessionOpen|null {
 if(state?.phase!=='pending'||destination.kind!=='native-canvas'||destination.personRef!==state.target.personRef||destination.workflowId!==state.target.workflowId)return null;
 return {phase:'claimed',target:state.target,generation:destination.generation,read:destination.read};
}

/** A late read may not consume another ticket. Assign the returned state before using the result. */
export function settleSessionOpen(state:SessionOpenIntent,claim:ClaimedSessionOpen|null,actual:AuthorizedSessionOpenRead):{state:SessionOpenIntent;result:SessionOpenResult} {
 if(!claim||state!==claim)return {state,result:{kind:'none'}};
 if(actual.personRef!==claim.target.personRef||actual.generation!==claim.generation||actual.read!==claim.read||actual.opened?.id!==claim.target.workflowId)return {state:null,result:{kind:'none'}};
 const exact=actual.opened.blocks.find(block=>block.id===claim.target.sessionId);
 return {state:null,result:exact?{kind:'open',sessionId:exact.id}:{kind:'missing'}};
}
