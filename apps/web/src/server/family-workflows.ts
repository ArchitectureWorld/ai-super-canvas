import {createFamilyWorkflowIntegration} from './family-workflow-integration';
import {verifiedWorkActorContext} from './family-workflow-proof-context';
import {getControlPlane,resolveFamilyActorContext} from './control-plane';
import {loadWorkbenchFixtureConfig} from './workbench-fixture';
import {AuthorizationError} from '@ai-super-canvas/db';
import 'server-only';
import { createPostgresControlPlaneRepository } from '@ai-super-canvas/db';
import type { FamilyWorkflowHandlerDependencies } from '@/app/api/control-plane/family-workflow-handlers';
import { HttpError } from '@/app/api/control-plane/http';
import { createFamilyAuthorizationVerifier, readProtectedFamilyCredential } from './family-authorization';

let repository: ReturnType<typeof createPostgresControlPlaneRepository> | undefined;

/** Separate receiver composition: never constructs the local-alpha fake runtime. */
export function getFamilyWorkflowDependencies(): FamilyWorkflowHandlerDependencies {
  const gatewayOrigin = process.env.FAMILY_GATEWAY_ORIGIN;
  const credentialFile = process.env.FAMILY_CANVAS_SERVICE_CREDENTIAL_FILE;
  const deepLinkOrigin = process.env.CANVAS_PUBLIC_ORIGIN;
  const databaseUrl = process.env.DATABASE_URL;
  if (!gatewayOrigin || !credentialFile || !deepLinkOrigin || !databaseUrl) throw new HttpError(503, 'integration_unavailable', 'Family integration is not configured');
  const verify = createFamilyAuthorizationVerifier({ gatewayOrigin, privateFederationOrigin:process.env.FAMILY_AI_FEDERATION_ORIGIN, credential: () => readProtectedFamilyCredential(credentialFile) });
  repository ??= createPostgresControlPlaneRepository(databaseUrl);
  const store = repository;
  return {
    verify,
    create: async ({ actor, work }) => {
      const fixture=await loadWorkbenchFixtureConfig(process.env);
      if(fixture){if(actor.familyRef!==fixture.familyRef||actor.personRef!==fixture.personRef)throw new AuthorizationError();return store.createFamilyWorkflow({actor,work,deepLinkOrigin});}
      const context=verifiedWorkActorContext(actor);const control=await getControlPlane();const projected=await resolveFamilyActorContext(control.repository,context);
      const list=await control.familyTransport.listAgents({product:'canvas',actorContextRef:context.contextRef,familyRef:context.familyRef,personRef:context.personRef,assignmentVersion:context.assignmentVersion,contextVersion:context.contextVersion});
      return createFamilyWorkflowIntegration({actor:projected,familyContext:context,agentList:list,repository:control.repository,publicBaseUrl:deepLinkOrigin},{actor:{schemaVersion:'actor-context/1.0',actorKind:'person',principal:{schemaVersion:'resource-ref/1.0',system:'family-ai',kind:'person',id:actor.personRef,uri:`ai://family-ai/person/${actor.personRef}`},family:{schemaVersion:'resource-ref/1.0',system:'family-ai',kind:'family',id:actor.familyRef,uri:`ai://family-ai/family/${actor.familyRef}`},entryAudience:'personal',authStrength:'session',scopes:['canvas:session:write'],requestId:`request:${crypto.randomUUID()}`,issuedAt:new Date().toISOString(),expiresAt:new Date(Math.min(Date.parse(actor.expiresAt),Date.now()+240000)).toISOString()},work});
    },
    revoke: async(input)=>{
      const fixture=await loadWorkbenchFixtureConfig(process.env);
      if(fixture){if(input.actor.familyRef!==fixture.familyRef||input.actor.personRef!==fixture.personRef)throw new AuthorizationError();return store.revokeFamilyWorkflowLink(input);}
      const context=verifiedWorkActorContext(input.actor);const control=await getControlPlane();const actor=await resolveFamilyActorContext(control.repository,context);
      await store.revokeFormalFamilyWorkflowSource({actor,workflowId:input.workflowId,sourceWorkUri:input.sourceWorkUri,principalUri:`ai://family-ai/person/${input.actor.personRef}`});
    },
  };
}
