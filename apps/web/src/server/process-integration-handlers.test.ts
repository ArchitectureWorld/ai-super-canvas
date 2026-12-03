import {beforeEach,expect,it,vi,type Mock} from 'vitest';
import {makeProcessIntegrationHandlers,type ProcessIntegrationOptions} from './process-integration-handlers';
const fixture=vi.hoisted(()=>({pendingCodes:[] as string[],codeHistoricalReceipts:[] as Record<string,unknown>[],codeReceipts:[] as Record<string,unknown>[],scope:undefined as Record<string,unknown>|undefined,claim:undefined as Record<string,unknown>|undefined,delivered:undefined as Record<string,unknown>|undefined,ack:vi.fn(),fail:vi.fn(),access:vi.fn()}));
vi.mock('@ai-super-canvas/db',()=>({
 ProcessAccessRepository:class {
  constructor(_sql:unknown,private live:()=>Promise<unknown>){}
  async authorize(input:{action:string;sourceIds?:string[];reviewCommandHash?:string;requireCompletedCodeImports?:boolean}) {await this.live();fixture.access(input);if(input.sourceIds?.some(source=>!(fixture.scope?.allowedSourceIds as string[]).includes(source)))throw new Error('FORBIDDEN');if(input.requireCompletedCodeImports&&input.sourceIds?.some(source=>fixture.pendingCodes.includes(source)))throw new Error('FORBIDDEN');return {...fixture.scope,action:input.action,actorKind:input.action==='review'?'person':'agent',reviewCommandHash:input.reviewCommandHash??null,allowedSourceIds:input.sourceIds??fixture.scope?.allowedSourceIds};}
 },
 CodeSourceRepository:class {
  constructor(_sql:unknown,private live:()=>Promise<unknown>){}
  async completedWatermarks(){await this.live();return fixture.codeReceipts;}
  async pendingSources(){await this.live();return [...fixture.pendingCodes];}
  async assertProvenances(inputs:Array<{sourceId:string;sourceRevision:number;sourceHash:string;manifestHash?:string}>){await this.live();return inputs.map(input=>{const receipt=[...fixture.codeHistoricalReceipts,...fixture.codeReceipts].find(value=>value.sourceId===input.sourceId&&value.sourceRevision===input.sourceRevision&&value.contentHash===input.sourceHash&&(input.manifestHash===undefined||input.manifestHash===value.manifestHash));if(!receipt)throw new Error('CODE_PROVENANCE_CONFLICT');return receipt;});}
 },
 CanvasProposalRepository:class {},
 ProcessSourceRepository:class {
  constructor(_sql:unknown,private live:()=>Promise<unknown>){}
  async snapshot() {await this.live();return {eventId:'event:fixture',snapshot:fixture.claim?.snapshot};}
  async claim(_event:string,expected:unknown) {await this.live();fixture.access(expected);return fixture.claim;}
  async deliveredSnapshot() {await this.live();return fixture.delivered;}
  async ack(...args:unknown[]) {await this.live();fixture.ack(...args);}
  async fail(...args:unknown[]) {await this.live();fixture.fail(...args);}
 }
}));
const workflow='00000000-0000-4000-8000-000000000001';
const session='00000000-0000-4000-8000-000000000002';
const source='canvas:session:'+session;
const command={protocolVersion:1 as const,workflowId:workflow,sourceId:source,sourceRevision:1,sourceHash:'a'.repeat(64),changeId:'change:fixture',expectedPayloadHash:'b'.repeat(64),commandKey:'review:fixture',decision:'approve' as const,reason:'Accepted'};
type FamilyClient=ProcessIntegrationOptions['familyClient'];
let family:{[K in keyof FamilyClient]:Mock<NonNullable<FamilyClient[K]>>};
function request(body:unknown,headers:Record<string,string>={}) {return new Request('http://127.0.0.1:3000/api',{method:'POST',headers:{'Content-Type':'application/json',...headers},body:JSON.stringify(body)});}
function handlers(){return makeProcessIntegrationHandlers({sql:{} as never,familyClient:family,meOrigin:'http://127.0.0.1:3001',meCredential:async()=>'fixture-me-service-token',authorizeCredential:async()=>'fixture-authorize-token',publicOrigin:'http://127.0.0.1:3000'});}
beforeEach(()=>{
 vi.restoreAllMocks();vi.unstubAllGlobals();fixture.pendingCodes=[];fixture.codeHistoricalReceipts=[];fixture.codeReceipts=[];fixture.delivered=undefined;fixture.ack.mockReset();fixture.fail.mockReset();fixture.access.mockReset();
 fixture.scope={protocolVersion:1,familyRef:'family:fixture',personRef:'person:fixture',actorContextRef:'actor-context:fixture',workflowId:workflow,aclVersion:1,allowedSourceIds:[source]};
 fixture.claim={eventId:'event:fixture',leaseToken:'lease:fixture',snapshot:{protocolVersion:1,workflowId:workflow,sessionId:session,sourceId:source,sourceRevision:1,baseSourceRevision:null,transcriptVersion:1,title:'Fixture',coverage:'complete',messages:[{messageId:session,ordinal:0,role:'user',text:'决定采用人工审核。',occurredAt:'2026-10-02T00:00:00Z'}],contentHash:'a'.repeat(64)}};
 family={identity:vi.fn<FamilyClient['identity']>(async()=>({familyRef:'family:fixture',personRef:'person:fixture',actorContextRef:'actor-context:fixture'})),review:vi.fn<FamilyClient['review']>(async()=>({familyRef:'family:fixture',personRef:'person:fixture',actorContextRef:'actor-context:fixture',sourceWorkUri:'ai://family-ai/work/fixture'})),intent:vi.fn<FamilyClient['intent']>(async()=>({authorizationRef:'work-authorization:'+'c'.repeat(64),expiresAt:'2026-10-03T00:00:00Z'}))};
});
it('authenticates the ME caller before any Family or database authorization',async()=>{
 const response=await handlers().authorize(request({protocolVersion:1,workflowId:workflow,action:'read'}));
 expect(response.status).toBe(403);expect(family.identity).not.toHaveBeenCalled();expect(fixture.access).not.toHaveBeenCalled();
});
it('binds complete review command proof to the Canvas source/workflow and rejects self-supplied scope',async()=>{
 const h=handlers();
 expect((await h.authorize(request({protocolVersion:1,workflowId:workflow,action:'read',ownerRef:'forged'},{Authorization:'Bearer fixture-authorize-token','X-Family-AI-Context-Ref':'actor-context:fixture'}))).status).toBe(400);
 expect((await h.authorize(request({protocolVersion:1,workflowId:workflow,action:'review',command},{Authorization:'Bearer fixture-authorize-token','X-Family-AI-Context-Ref':'actor-context:fixture'}))).status).toBe(403);
 const result=await h.authorize(request({protocolVersion:1,workflowId:workflow,action:'review',sourceIds:[source],command},{Authorization:'Bearer fixture-authorize-token','X-Family-Authorization-Ref':'work-authorization:'+'d'.repeat(64)}));
 expect(result.status).toBe(200);expect(family.review).toHaveBeenCalledWith(command,'work-authorization:'+'d'.repeat(64));
 expect(await result.json()).toMatchObject({actorKind:'person',action:'review',allowedSourceIds:[source],reviewCommandHash:expect.stringMatching(/^[a-f0-9]{64}$/)});
});
it('requires the configured browser Origin and real personal-entry cookies for an intent',async()=>{
 const response=await handlers().intent(request({protocolVersion:1,workRef:'fixture',sourceSequence:0,command},{Origin:'http://evil.example',Cookie:'family_ai_web_entry_session_ref=fixture; family_ai_web_entry_token=fixture'}));
 expect(response.status).toBe(403);expect(family.intent).not.toHaveBeenCalled();
});
it('does not ACK a mismatched ME receipt and releases the lease for a stable retry',async()=>{
 vi.stubGlobal('fetch',vi.fn(async()=>Response.json({protocolVersion:1,eventId:'event:fixture',sourceId:source,sourceRevision:1,contentHash:'e'.repeat(64),runId:'run:fixture',candidateCount:1})));
 const response=await handlers().dispatch(request({protocolVersion:1,workflowId:workflow,sessionId:session,eventId:'event:fixture'},{'X-Family-AI-Context-Ref':'actor-context:fixture'}));
 expect(response.status).toBe(503);expect(fixture.ack).not.toHaveBeenCalled();expect(fixture.fail).toHaveBeenCalledWith('event:fixture','lease:fixture');
});
it('ACKs only the exact event/source/version/hash receipt after a fresh ACL check',async()=>{
 const receipt={protocolVersion:1,eventId:'event:fixture',sourceId:source,sourceRevision:1,contentHash:'a'.repeat(64),runId:'run:fixture',candidateCount:1};
 const call=vi.fn<(input:unknown,init?:RequestInit)=>Promise<Response>>(async()=>Response.json(receipt));vi.stubGlobal('fetch',call);
 const response=await handlers().dispatch(request({protocolVersion:1,workflowId:workflow,sessionId:session,eventId:'event:fixture'},{'X-Family-AI-Context-Ref':'actor-context:fixture'}));
 expect(response.status).toBe(200);expect(await response.json()).toEqual(receipt);expect(fixture.ack).toHaveBeenCalledWith('event:fixture','lease:fixture');
 expect(call.mock.calls[0]?.[1]).toMatchObject({redirect:'error',cache:'no-store'});
 expect(family.identity.mock.calls.length).toBeGreaterThan(2);
});
it('replays a delivered immutable event through ME without inventing another ACK or lease',async()=>{
 fixture.delivered={eventId:'event:fixture',snapshot:fixture.claim!.snapshot};fixture.claim=undefined;
 const receipt={protocolVersion:1,eventId:'event:fixture',sourceId:source,sourceRevision:1,contentHash:'a'.repeat(64),runId:'run:fixture',candidateCount:1};
 vi.stubGlobal('fetch',vi.fn(async()=>Response.json(receipt)));
 const response=await handlers().dispatch(request({protocolVersion:1,workflowId:workflow,sessionId:session,eventId:'event:fixture'},{'X-Family-AI-Context-Ref':'actor-context:fixture'}));
 expect(response.status).toBe(200);expect(await response.json()).toEqual(receipt);expect(fixture.ack).not.toHaveBeenCalled();expect(fixture.fail).not.toHaveBeenCalled();
});
it('keeps active or sequence-blocked leases as conflicts',async()=>{
 fixture.claim=undefined;
 const fetch=vi.fn();vi.stubGlobal('fetch',fetch);
 const response=await handlers().dispatch(request({protocolVersion:1,workflowId:workflow,sessionId:session,eventId:'event:fixture'},{'X-Family-AI-Context-Ref':'actor-context:fixture'}));
 expect(response.status).toBe(409);expect(fetch).not.toHaveBeenCalled();expect(fixture.ack).not.toHaveBeenCalled();
});
it('rechecks the live ACL before an exact receipt can be ACKed',async()=>{
 vi.stubGlobal('fetch',vi.fn(async()=>{fixture.scope!.aclVersion=2;return Response.json({protocolVersion:1,eventId:'event:fixture',sourceId:source,sourceRevision:1,contentHash:'a'.repeat(64),runId:'run:fixture',candidateCount:1});}));
 const response=await handlers().dispatch(request({protocolVersion:1,workflowId:workflow,sessionId:session,eventId:'event:fixture'},{'X-Family-AI-Context-Ref':'actor-context:fixture'}));
 expect(response.status).toBe(403);expect(fixture.ack).not.toHaveBeenCalled();
});
it('cannot return a minted intent until its real proof also matches live Canvas authorization',async()=>{
 family.review.mockRejectedValue(new Error('FAMILY_AUTHORIZATION_DENIED'));
 const response=await handlers().intent(request({protocolVersion:1,workRef:'fixture',sourceSequence:0,command},{Origin:'http://127.0.0.1:3000',Cookie:'family_ai_web_entry_session_ref=fixture; family_ai_web_entry_token=fixture; unrelated=private'}));
 expect(response.status).toBe(403);expect(family.intent).toHaveBeenCalledWith(expect.anything(),'family_ai_web_entry_session_ref=fixture; family_ai_web_entry_token=fixture');expect(family.review).toHaveBeenCalled();
});
it('rejects duplicate JSON keys and NaN before any authorization lookup',async()=>{
 for(const body of ['{"protocolVersion":1,"protocolVersion":1}','{"protocolVersion":NaN}']){
  const response=await handlers().graph(new Request('http://127.0.0.1:3000/api',{method:'POST',headers:{'Content-Type':'application/json','X-Family-AI-Context-Ref':'actor-context:fixture'},body}));
  expect(response.status).toBe(400);
 }
 expect(family.identity).not.toHaveBeenCalled();
});
function graphFixture(refs:unknown[]=[]){return {protocolVersion:1,workflowId:workflow,graphRevision:1,sourceWatermarks:[{sourceId:source,sourceRevision:1,contentHash:'a'.repeat(64)}],graphSlice:{schema_version:'graph-slice/0.1',slice_id:'slice:fixture',graph:'me_brain',as_of_time:new Date().toISOString(),root_ids:[],summary:'',nodes:[{schema_version:'graph-node/0.1',id:'brain:fixture',graph:'me_brain',type:'Constraint',label:'Fixture fact',properties:{},authority:'human_confirmed',confirmation_status:'human_confirmed',status:'current',valid_from:null,valid_to:null,sensitivity:'project_private',source_refs:refs}],edges:[],evidence_handles:refs,excluded:{superseded:[],unauthorized:[]},truncated:false},candidates:[],reviewHistory:[]};}
it.each(['missing_anchor','empty_refs'])('rejects graph facts without a mandatory visible source provenance: %s',async(kind)=>{
 const refs=kind==='empty_refs'?[]:[{source_id:'source:conversation:fixture',document_id:null,version_id:null,content_fragment_id:'fragment:fixture',source_anchor:{type:'conversation_message',value:{}}}];
 vi.stubGlobal('fetch',vi.fn(async()=>Response.json(graphFixture(refs))));
 const response=await handlers().graph(request({protocolVersion:1,workflowId:workflow},{'X-Family-AI-Context-Ref':'actor-context:fixture'}));
 expect(response.status).toBe(503);
});

it.each([undefined,'object'] as const)('rejects ambiguous or object receipts for selected support withdrawal: %s',async effect=>{
 const body={...command,decision:'withdraw_support' as const};
 const receipt={protocolVersion:1,changeId:body.changeId,status:'withdrawn',approvedObjectId:'brain:fixture',payloadHash:body.expectedPayloadHash,graphRevision:9,...(effect?{withdrawalEffect:effect}:{})};
 vi.stubGlobal('fetch',vi.fn(async()=>Response.json(receipt)));
 const response=await handlers().review(request(body,{'X-Family-Authorization-Ref':'work-authorization:'+'d'.repeat(64)}));
 expect(response.status).toBe(503);expect(await response.json()).not.toHaveProperty('withdrawalEffect','support');
});
it('rejects a support-effect receipt for explicit object denial',async()=>{
 const body={...command,decision:'withdraw' as const};
 vi.stubGlobal('fetch',vi.fn(async()=>Response.json({protocolVersion:1,changeId:body.changeId,status:'withdrawn',approvedObjectId:'brain:fixture',payloadHash:body.expectedPayloadHash,graphRevision:9,withdrawalEffect:'support'})));
 expect((await handlers().review(request(body,{'X-Family-Authorization-Ref':'work-authorization:'+'d'.repeat(64)}))).status).toBe(503);
});
it.each([['withdraw_support','support'],['withdraw','object'],['withdraw',undefined]] as const)('returns the durable exact receipt for %s with %s effect',async(decision,effect)=>{
 const body={...command,decision};
 const receipt={protocolVersion:1,changeId:body.changeId,status:'withdrawn',approvedObjectId:'brain:fixture',payloadHash:body.expectedPayloadHash,graphRevision:9,...(effect?{withdrawalEffect:effect}:{})};
 vi.stubGlobal('fetch',vi.fn(async()=>Response.json(receipt)));
 const response=await handlers().review(request(body,{'X-Family-Authorization-Ref':'work-authorization:'+'d'.repeat(64)}));
 expect(response.status).toBe(200);expect(await response.json()).toEqual(receipt);
});
it('discards an exact support receipt when current authorization changes during ME review',async()=>{
 const body={...command,decision:'withdraw_support' as const};
 vi.stubGlobal('fetch',vi.fn(async()=>{fixture.scope!.aclVersion=2;return Response.json({protocolVersion:1,changeId:body.changeId,status:'withdrawn',approvedObjectId:'brain:fixture',payloadHash:body.expectedPayloadHash,graphRevision:9,withdrawalEffect:'support'});}));
 const response=await handlers().review(request(body,{'X-Family-Authorization-Ref':'work-authorization:'+'d'.repeat(64)}));
 expect(response.status).toBe(403);expect(await response.json()).not.toHaveProperty('graphRevision');
});
it.each([{changeId:'change:wrong'},{payloadHash:'e'.repeat(64)},{status:'approved'},{approvedObjectId:null}])('rejects a support receipt with mismatched command identity or missing canonical binding: %s',async mismatch=>{
 const body={...command,decision:'withdraw_support' as const};
 vi.stubGlobal('fetch',vi.fn(async()=>Response.json({protocolVersion:1,changeId:body.changeId,status:'withdrawn',approvedObjectId:'brain:fixture',payloadHash:body.expectedPayloadHash,graphRevision:9,withdrawalEffect:'support',...mismatch})));
 expect((await handlers().review(request(body,{'X-Family-Authorization-Ref':'work-authorization:'+'d'.repeat(64)}))).status).toBe(503);
});

it('accepts a freshly renewed context when all persisted authority fields remain unchanged',async()=>{
 const receipt={protocolVersion:1,eventId:'event:fixture',sourceId:source,sourceRevision:1,contentHash:'a'.repeat(64),runId:'run:fixture',candidateCount:1};
 vi.stubGlobal('fetch',vi.fn(async()=>{fixture.scope!.actorContextRef='actor-context:renewed';return Response.json(receipt);}));
 const response=await handlers().dispatch(request({protocolVersion:1,workflowId:workflow,sessionId:session,eventId:'event:fixture'},{'X-Family-AI-Context-Ref':'actor-context:fixture'}));
 expect(response.status).toBe(200);expect(await response.json()).toEqual(receipt);expect(fixture.ack).toHaveBeenCalled();
});

const codeSource='codebase:00000000-0000-4000-8000-000000000003';
const codeAssessment={scanScope:'code_repository' as const,scanMode:'full_snapshot' as const,parserVersion:'codebase-memory/0.9.0' as const,collectorVersion:'0.9.0' as const,runtimeObserved:false as const,baseArtifactId:workflow,artifactId:session,baseSourceRevision:1,sourceRevision:2,baseContentHash:'a'.repeat(64),contentHash:'c'.repeat(64),baseManifestHash:'1'.repeat(64),manifestHash:'2'.repeat(64),repositoryIdentity:'repo:fixture',bindingFingerprint:'3'.repeat(64),authorizationFingerprint:'d'.repeat(64),baseExpectedCount:3,expectedCount:2,receivedCount:2,coverage:'complete' as const,completionMarker:true as const,missingObjectIds:['brain:code:'+'4'.repeat(64)],targetObjectIds:['brain:code:'+'4'.repeat(64)],proofHash:'e'.repeat(64)};
const codeRemovalCommand={...command,sourceId:codeSource,decision:'withdraw_support' as const,removalConfirmation:{assessment:codeAssessment,contentRemoved:true as const}};
function codeReceipt(){return {protocolVersion:1,changeId:command.changeId,status:'withdrawn',approvedObjectId:codeAssessment.targetObjectIds[0],payloadHash:command.expectedPayloadHash,graphRevision:9,withdrawalEffect:'support',removalProofHash:codeAssessment.proofHash};}
function codeGraph(){const graph=graphFixture();return {...graph,sourceWatermarks:[{sourceId:codeSource,sourceRevision:2,contentHash:codeAssessment.contentHash}],graphSlice:{...graph.graphSlice,nodes:[]},reviewHistory:[{changeId:command.changeId,status:'approved',sourceId:codeSource,sourceRevision:1,sourceHash:codeAssessment.baseContentHash,graphRevision:1,approvedObjectId:codeAssessment.targetObjectIds[0],expectedPayloadHash:command.expectedPayloadHash,removalAssessment:codeAssessment}]};}
function codeLocal(){fixture.scope!.allowedSourceIds=[codeSource];fixture.codeHistoricalReceipts=[{protocolVersion:1,workflowId:workflow,sourceId:codeSource,artifactId:codeAssessment.baseArtifactId,sourceRevision:1,manifestHash:codeAssessment.baseManifestHash,contentHash:codeAssessment.baseContentHash,runId:'run:code:base',candidateCount:3}];fixture.codeReceipts=[{protocolVersion:1,workflowId:workflow,sourceId:codeSource,artifactId:codeAssessment.artifactId,sourceRevision:2,manifestHash:codeAssessment.manifestHash,contentHash:codeAssessment.contentHash,runId:'run:code',candidateCount:2}];}
it('fences the internal ME confirmation callback during a pending Canvas import and rejects client authority flags',async()=>{
 codeLocal();fixture.pendingCodes=[codeSource];const headers={Authorization:'Bearer fixture-authorize-token','X-Family-Authorization-Ref':'work-authorization:'+'d'.repeat(64)};
 expect((await handlers().authorize(request({protocolVersion:1,workflowId:workflow,action:'review',sourceIds:[codeSource],command:codeRemovalCommand},headers))).status).toBe(403);
 expect((await handlers().authorize(request({protocolVersion:1,workflowId:workflow,action:'review',sourceIds:[codeSource],command:codeRemovalCommand,requireCompletedCodeImports:true},headers))).status).toBe(400);
});
it('reuses the pending-import fence on live review authorization before returning an exact late receipt',async()=>{
 codeLocal();vi.stubGlobal('fetch',vi.fn(async()=>{fixture.pendingCodes=[codeSource];return Response.json(codeReceipt());}));
 const response=await handlers().review(request(codeRemovalCommand,{'X-Family-Authorization-Ref':'work-authorization:'+'d'.repeat(64)}));expect(response.status).toBe(403);expect(await response.json()).not.toHaveProperty('graphRevision');
});
it('keeps ordinary code support review available while an import is pending',async()=>{
 codeLocal();fixture.pendingCodes=[codeSource];const {removalConfirmation,...ordinary}=codeRemovalCommand;void removalConfirmation;vi.stubGlobal('fetch',vi.fn(async()=>Response.json(codeReceipt())));
 expect((await handlers().review(request(ordinary,{'X-Family-Authorization-Ref':'work-authorization:'+'d'.repeat(64)}))).status).toBe(200);
});
it.each(['already-pending','pending-after-upstream'] as const)('preserves historical code read but suppresses removal offer when %s',async timing=>{
 codeLocal();if(timing==='already-pending')fixture.pendingCodes=[codeSource];vi.stubGlobal('fetch',vi.fn(async()=>{fixture.pendingCodes=[codeSource];return Response.json(codeGraph());}));
 const response=await handlers().graph(request({protocolVersion:1,workflowId:workflow},{'X-Family-AI-Context-Ref':'actor-context:fixture'}));expect(response.status).toBe(200);const value=await response.json();expect(value.reviewHistory).toHaveLength(1);expect(value.reviewHistory[0]).toMatchObject({sourceId:codeSource,sourceRevision:1,approvedObjectId:codeAssessment.targetObjectIds[0],status:'approved'});expect(value.reviewHistory[0]).not.toHaveProperty('removalAssessment');
});
it('offers the exact current published code assessment once no Canvas import is pending',async()=>{
 codeLocal();vi.stubGlobal('fetch',vi.fn(async()=>Response.json(codeGraph())));const response=await handlers().graph(request({protocolVersion:1,workflowId:workflow},{'X-Family-AI-Context-Ref':'actor-context:fixture'}));expect(response.status).toBe(200);expect((await response.json()).reviewHistory[0].removalAssessment).toEqual(codeAssessment);
});
it('rejects a held code history response after authority changes without exposing the removal proof',async()=>{
 codeLocal();vi.stubGlobal('fetch',vi.fn(async()=>{fixture.scope!.aclVersion=2;return Response.json(codeGraph());}));const response=await handlers().graph(request({protocolVersion:1,workflowId:workflow},{'X-Family-AI-Context-Ref':'actor-context:fixture'}));expect(response.status).toBe(403);expect(await response.json()).not.toHaveProperty('reviewHistory');
});

it.each([undefined,'f'.repeat(64)])('refuses a human-removal receipt with an absent or mismatched exact proof hash: %s',async proof=>{
 codeLocal();vi.stubGlobal('fetch',vi.fn(async()=>Response.json({...codeReceipt(),removalProofHash:proof})));const response=await handlers().review(request(codeRemovalCommand,{'X-Family-Authorization-Ref':'work-authorization:'+'d'.repeat(64)}));expect(response.status).toBe(503);expect(await response.json()).not.toHaveProperty('graphRevision');
});

it.each(['baseArtifactId','artifactId','baseManifestHash','manifestHash','baseContentHash','contentHash'] as const)('rejects a code absence offer whose %s differs from exact local completed receipts',async field=>{
 codeLocal();const graph=codeGraph();graph.reviewHistory[0]!.removalAssessment={...codeAssessment,[field]:field.endsWith('ArtifactId')||field==='artifactId'?'00000000-0000-4000-8000-000000000004':'9'.repeat(64)};
 vi.stubGlobal('fetch',vi.fn(async()=>Response.json(graph)));const response=await handlers().graph(request({protocolVersion:1,workflowId:workflow},{'X-Family-AI-Context-Ref':'actor-context:fixture'}));expect(response.status).toBe(503);expect(await response.json()).not.toHaveProperty('reviewHistory');
});

function withdrawnCodeGraph(){const graph=codeGraph();const {removalAssessment,...history}=graph.reviewHistory[0]!;void removalAssessment;fixture.codeHistoricalReceipts.push(...fixture.codeReceipts);fixture.codeReceipts=[{...fixture.codeReceipts[0],sourceRevision:3,artifactId:'00000000-0000-4000-8000-000000000004',contentHash:'5'.repeat(64),manifestHash:'6'.repeat(64),runId:'run:code:3'}];return {...graph,sourceWatermarks:[{sourceId:codeSource,sourceRevision:3,contentHash:'5'.repeat(64)}],reviewHistory:[{...history,status:'withdrawn',withdrawalEffect:'support',removalConfirmation:{assessment:codeAssessment,contentRemoved:true}}]};}
it.each(['baseArtifactId','artifactId'] as const)('refuses a retained code-removal confirmation with a forged historical %s after later publication',async field=>{
 codeLocal();const graph=withdrawnCodeGraph();graph.reviewHistory[0]!.removalConfirmation.assessment={...codeAssessment,[field]:'00000000-0000-4000-8000-000000000005'};vi.stubGlobal('fetch',vi.fn(async()=>Response.json(graph)));const response=await handlers().graph(request({protocolVersion:1,workflowId:workflow},{'X-Family-AI-Context-Ref':'actor-context:fixture'}));expect(response.status).toBe(503);expect(await response.json()).not.toHaveProperty('reviewHistory');
});
it.each([false,true])('keeps exact historical confirmed-removal pair visible after V3 publication with pending=%s',async pending=>{
 codeLocal();const graph=withdrawnCodeGraph();if(pending)fixture.pendingCodes=[codeSource];vi.stubGlobal('fetch',vi.fn(async()=>Response.json(graph)));const response=await handlers().graph(request({protocolVersion:1,workflowId:workflow},{'X-Family-AI-Context-Ref':'actor-context:fixture'}));expect(response.status).toBe(200);const value=await response.json();expect(value.sourceWatermarks[0].sourceRevision).toBe(3);expect(value.reviewHistory[0].removalConfirmation).toEqual({assessment:codeAssessment,contentRemoved:true});expect(value.reviewHistory[0]).not.toHaveProperty('removalAssessment');
});

function codeIntentHeaders(context=true){return {Origin:'http://127.0.0.1:3000',Cookie:'family_ai_web_entry_session_ref=fixture; family_ai_web_entry_token=fixture',...(context?{'X-Family-AI-Context-Ref':'actor-context:fixture'}:{})};}
function codeIntentRequest(){return {protocolVersion:1,workRef:'fixture',sourceSequence:0,command:codeRemovalCommand};}
it('denies a pending code confirmation intent before Family issues an unused signed proof',async()=>{
 codeLocal();fixture.pendingCodes=[codeSource];const response=await handlers().intent(request(codeIntentRequest(),codeIntentHeaders()));expect(response.status).toBe(403);expect(family.intent).not.toHaveBeenCalled();
});
it('fails closed on a code confirmation intent without current Family context before proof issuance',async()=>{
 codeLocal();const response=await handlers().intent(request(codeIntentRequest(),codeIntentHeaders(false)));expect(response.status).toBe(403);expect(family.intent).not.toHaveBeenCalled();
});
it('does not issue a code confirmation intent after its owned source has been revoked',async()=>{
 codeLocal();fixture.scope!.allowedSourceIds=[];const response=await handlers().intent(request(codeIntentRequest(),codeIntentHeaders()));expect(response.status).toBe(403);expect(family.intent).not.toHaveBeenCalled();
});
it('still denies a code confirmation intent when a new import appears during Family issuance',async()=>{
 codeLocal();family.intent.mockImplementation(async()=>{fixture.pendingCodes=[codeSource];return {authorizationRef:'work-authorization:'+'c'.repeat(64),expiresAt:'2026-10-03T00:00:00Z'};});const response=await handlers().intent(request(codeIntentRequest(),codeIntentHeaders()));expect(response.status).toBe(403);expect(family.intent).toHaveBeenCalledTimes(1);expect(await response.json()).not.toHaveProperty('authorizationRef');
});
it('issues and returns a code confirmation intent after both preflight and signed-proof scope checks pass',async()=>{
 codeLocal();const response=await handlers().intent(request(codeIntentRequest(),codeIntentHeaders()));expect(response.status).toBe(200);expect(family.intent).toHaveBeenCalledTimes(1);expect(await response.json()).toHaveProperty('authorizationRef');
});

it('refuses a code removal receipt for an object outside the signed semantic target set even with the exact proof hash',async()=>{
 codeLocal();vi.stubGlobal('fetch',vi.fn(async()=>Response.json({...codeReceipt(),approvedObjectId:'brain:code:'+'9'.repeat(64)})));const response=await handlers().review(request(codeRemovalCommand,{'X-Family-Authorization-Ref':'work-authorization:'+'d'.repeat(64)}));expect(response.status).toBe(503);expect(await response.json()).not.toHaveProperty('approvedObjectId');
});
it('requires a hash-bound personal read proof for explicit Who, never an agent context',async()=>{
 const h=handlers();const whoCommand={protocolVersion:1,workflowId:workflow,graphNamespace:'me_who' as const,sourceIds:[source]};
 const read=vi.fn(async()=>({familyRef:'family:fixture',personRef:'person:fixture',actorContextRef:'actor-context:fixture',sourceWorkUri:'ai://family-ai/work/fixture'}));
 Object.assign(family,{whoRead:read});
 const body={protocolVersion:1,workflowId:workflow,action:'read',graphNamespace:'me_who',sourceIds:[source],command:whoCommand};
 expect((await h.authorize(request(body,{Authorization:'Bearer fixture-authorize-token','X-Family-AI-Context-Ref':'actor-context:fixture'}))).status).toBe(403);
 expect(read).not.toHaveBeenCalled();
 const result=await h.authorize(request(body,{Authorization:'Bearer fixture-authorize-token','X-Family-Authorization-Ref':'work-authorization:'+'d'.repeat(64)}));
 expect(result.status).toBe(200);expect(read).toHaveBeenCalledWith(whoCommand,'work-authorization:'+'d'.repeat(64));
 expect(await result.json()).toMatchObject({graphNamespace:'me_who',actorKind:'person',action:'read',subjectRootId:expect.stringMatching(/^who:user:[a-f0-9]{64}$/),readCommandHash:expect.stringMatching(/^[a-f0-9]{64}$/)});
 expect(fixture.access).toHaveBeenCalledWith(expect.objectContaining({requirePrivateWho:true}));
});
it('validates the protected Who response and rechecks personal proof after ME returns',async()=>{
 const h=handlers();const whoCommand={protocolVersion:1,workflowId:workflow,graphNamespace:'me_who' as const,sourceIds:[source]};
 const identity={familyRef:'family:fixture',personRef:'person:fixture',actorContextRef:'actor-context:fixture',sourceWorkUri:'ai://family-ai/work/fixture'};
 const read=vi.fn(async()=>identity);Object.assign(family,{whoRead:read});
 const headers={'X-Family-Authorization-Ref':'work-authorization:'+'d'.repeat(64)};
 const crypto=await import('node:crypto');
 const subjectRootId='who:user:'+crypto.createHash('sha256').update(JSON.stringify([identity.familyRef,identity.personRef,workflow])).digest('hex');
 const empty={protocolVersion:1,workflowId:workflow,subjectRootId,graphRevision:0,sourceWatermarks:[],graphSlice:{schema_version:'graph-slice/0.1',slice_id:'slice:private:fixture',graph:'me_who',as_of_time:'2026-10-06T00:00:00Z',root_ids:[],summary:'本人当前项目',nodes:[],edges:[],evidence_handles:[],excluded:{superseded:[],unauthorized:[]},truncated:false},candidates:[],reviewHistory:[]};
 const call=vi.fn<(input:unknown,init?:RequestInit)=>Promise<Response>>(async()=>Response.json(empty));vi.stubGlobal('fetch',call);
 expect((await h.whoGraph(request(whoCommand,headers))).status).toBe(200);
 expect(call.mock.calls[0]?.[1]).toMatchObject({headers:expect.objectContaining(headers)});
 vi.stubGlobal('fetch',vi.fn(async()=>Response.json({...empty,graphSlice:{...empty.graphSlice,graph:'me_brain'}})));
 expect((await h.whoGraph(request(whoCommand,headers))).status).toBe(503);
 vi.stubGlobal('fetch',vi.fn(async()=>{read.mockRejectedValue(new Error('FAMILY_AUTHORIZATION_DENIED'));return Response.json(empty);}));
 expect((await h.whoGraph(request(whoCommand,headers))).status).toBe(403);
});
it('mints Who read intent only from personal cookies and revalidates owner after mint',async()=>{
 const h=handlers();const whoCommand={protocolVersion:1,workflowId:workflow,graphNamespace:'me_who' as const,sourceIds:[source]};
 const body={protocolVersion:1,workRef:'work:fixture',sourceSequence:0,command:whoCommand};
 const mint=vi.fn(async()=>({authorizationRef:'work-authorization:'+'d'.repeat(64),expiresAt:new Date(Date.now()+30_000).toISOString()}));
 const read=vi.fn(async()=>({familyRef:'family:fixture',personRef:'person:fixture',actorContextRef:'actor-context:fixture',sourceWorkUri:'ai://family-ai/work/fixture'}));
 Object.assign(family,{whoRead:read,whoIntent:mint});
 expect((await h.whoIntent(request(body,{Origin:'http://127.0.0.1:3000'}))).status).toBe(403);expect(mint).not.toHaveBeenCalled();
 const headers={Origin:'http://127.0.0.1:3000',Cookie:'family_ai_web_entry_session_ref=fixture; family_ai_web_entry_token=fixture'};
 expect((await h.whoIntent(request(body,headers))).status).toBe(200);expect(read).toHaveBeenCalled();
 read.mockRejectedValue(new Error('FAMILY_AUTHORIZATION_DENIED'));
 expect((await h.whoIntent(request(body,headers))).status).toBe(403);
});

const documentAssessment={scanScope:'document_blocks' as const,scanMode:'full_snapshot' as const,parserVersion:'canvas-document/1.0.0' as const,documentId:workflow,baseSourceId:`canvas:artifact:${session}`,currentSourceId:`canvas:artifact:${workflow}`,baseArtifactId:session,artifactId:workflow,baseSourceRevision:1,sourceRevision:1,baseDocumentRevision:1,documentRevision:2,baseContentHash:'a'.repeat(64),contentHash:'c'.repeat(64),authorizationFingerprint:'d'.repeat(64),baseExpectedCount:2,expectedCount:1,receivedCount:1,coverage:'complete' as const,completionMarker:true as const,missingBlockIds:['missing'],targetBlockIds:['missing'],targetObjectIds:[`document:artifact:${session}:block:missing`],proofHash:'e'.repeat(64)};
const documentRemovalCommand={...command,sourceId:documentAssessment.baseSourceId,decision:'withdraw_support' as const,removalConfirmation:{assessment:documentAssessment,contentRemoved:true as const}};
it('document confirmation authorization returns exactly both immutable artifact grants',async()=>{
 fixture.scope!.allowedSourceIds=[documentAssessment.baseSourceId,documentAssessment.currentSourceId];
 const response=await handlers().authorize(request({protocolVersion:1,workflowId:workflow,action:'review',sourceIds:[documentAssessment.currentSourceId,documentAssessment.baseSourceId],command:documentRemovalCommand},{Authorization:'Bearer fixture-authorize-token','X-Family-Authorization-Ref':'work-authorization:'+'f'.repeat(64)}));
 expect(response.status).toBe(200);expect((await response.json()).allowedSourceIds.sort()).toEqual([documentAssessment.baseSourceId,documentAssessment.currentSourceId].sort());expect(family.review).toHaveBeenCalledWith(documentRemovalCommand,'work-authorization:'+'f'.repeat(64));
});
it('document confirmation cannot omit its current artifact from the requested authority',async()=>{
 fixture.scope!.allowedSourceIds=[documentAssessment.baseSourceId,documentAssessment.currentSourceId];
 const response=await handlers().authorize(request({protocolVersion:1,workflowId:workflow,action:'review',sourceIds:[documentAssessment.baseSourceId],command:documentRemovalCommand},{Authorization:'Bearer fixture-authorize-token','X-Family-Authorization-Ref':'work-authorization:'+'f'.repeat(64)}));
 expect(response.status).toBe(400);expect(family.review).not.toHaveBeenCalled();
});
it('public authorization never accepts an internal document assessment authority override',async()=>{
 const response=await handlers().authorize(request({protocolVersion:1,workflowId:workflow,action:'read',documentRemovalAssessment:documentAssessment},{Authorization:'Bearer fixture-authorize-token','X-Family-AI-Context-Ref':'actor-context:fixture'}));
 expect(response.status).toBe(400);expect(family.identity).not.toHaveBeenCalled();
});
