import{canonicalIntegrationJson}from'@ai-super-canvas/core';
export interface PersistedFamilyAccountIdentity{authSubject:string;familyRef?:string|null;personRef?:string|null}
/** Representation compatibility only: callers still require the live Family actor and persisted project/member authority. */
export function matchesFamilyAccountIdentity(account:PersistedFamilyAccountIdentity,actor:{familyRef:string;personRef:string}):boolean{
 if(account.authSubject===canonicalIntegrationJson({familyRef:actor.familyRef,personRef:actor.personRef}))return(account.familyRef==null||account.familyRef===actor.familyRef)&&(account.personRef==null||account.personRef===actor.personRef);
 return account.authSubject===`family-person:${actor.personRef}`&&account.familyRef===actor.familyRef&&account.personRef===actor.personRef;
}
