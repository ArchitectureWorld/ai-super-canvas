import 'server-only';
import {createProcessSql} from '@ai-super-canvas/db';
import {readProtectedFamilyCredential} from './family-authorization';
import {createProcessFamilyClient} from './process-family-client';
import {makeProcessIntegrationHandlers} from './process-integration-handlers';
let sql:ReturnType<typeof createProcessSql>|undefined;
/** Separate production composition; configuration is never inferred from caller input. */
export function getProcessIntegrationHandlers(){
 const databaseUrl=process.env.DATABASE_URL;
 const gatewayOrigin=process.env.FAMILY_GATEWAY_ORIGIN;
 const familyCredentialFile=process.env.FAMILY_CANVAS_SERVICE_CREDENTIAL_FILE;
 const meOrigin=process.env.ME_INTEGRATION_ORIGIN;
 const meCredentialFile=process.env.CANVAS_ME_SERVICE_CREDENTIAL_FILE;
 const authorizeCredentialFile=process.env.ME_CANVAS_SERVICE_CREDENTIAL_FILE;
 const publicOrigin=process.env.CANVAS_PUBLIC_ORIGIN;
 if(!databaseUrl||!gatewayOrigin||!familyCredentialFile||!meOrigin||!meCredentialFile||!authorizeCredentialFile||!publicOrigin)throw new Error('PROCESS_INTEGRATION_UNAVAILABLE');
 const familyClient=createProcessFamilyClient({gatewayOrigin,privateFederationOrigin:process.env.FAMILY_AI_FEDERATION_ORIGIN,credential:()=>readProtectedFamilyCredential(familyCredentialFile)});
 sql??=createProcessSql(databaseUrl);
 return makeProcessIntegrationHandlers({sql,familyClient,meOrigin,meCredential:()=>readProtectedFamilyCredential(meCredentialFile),authorizeCredential:()=>readProtectedFamilyCredential(authorizeCredentialFile),publicOrigin});
}
