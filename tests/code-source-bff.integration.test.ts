import {randomUUID,createHash} from 'node:crypto';
import {createRequire} from 'node:module';
const postgres=createRequire(new URL('../packages/db/package.json',import.meta.url))('postgres');
import {afterAll,beforeEach,expect,it,vi} from 'vitest';
import {CodeSourceRepository,createPostgresControlPlaneRepository} from '../packages/db/src/index';
import {canonicalIntegrationJson} from '../packages/core/src/index';
import {makeProcessIntegrationHandlers} from '../apps/web/src/server/process-integration-handlers';
const sql=postgres(process.env.DATABASE_URL!);const control=createPostgresControlPlaneRepository(process.env.DATABASE_URL!);
const owner={familyRef:'family:code-http',personRef:'person:code-http',actorContextRef:'actor-context:code-http'};
let actor={...owner},workflowId:string,sourceId:string,prepared:Record<string,unknown>,receipt:Record<string,unknown>;
const hash=(value:unknown)=>createHash('sha256').update(canonicalIntegrationJson(value)).digest('hex');
const identity=async()=>({...actor});
const repo=()=>new CodeSourceRepository(sql,identity);
const request=(body:unknown,context=true)=>new Request('http://127.0.0.1:3000/api',{method:'POST',headers:{'Content-Type':'application/json',...(context?{'X-Family-AI-Context-Ref':owner.actorContextRef}:{})},body:JSON.stringify(body)});
const handlers=()=>makeProcessIntegrationHandlers({sql,familyClient:{identity,review:async()=>({...actor,sourceWorkUri:'ai://family-ai/work/http'}),intent:async()=>{throw new Error('FORBIDDEN');}},meOrigin:'http://127.0.0.1:3001',meCredential:()=> 'fixture-me-service-token',authorizeCredential:()=> 'fixture-authorize-token',publicOrigin:'http://127.0.0.1:3000'});
const command=()=>({protocolVersion:1 as const,workflowId,sourceId,commandKey:'code:http:1'});
function transport(){const calls:Array<{path:string;body:Record<string,unknown>}>=[];vi.stubGlobal('fetch',vi.fn(async(url:URL,init:RequestInit)=>{const body=JSON.parse(String(init.body));calls.push({path:url.pathname,body});if(url.pathname.endsWith('/prepare'))return Response.json(prepared);if(url.pathname.endsWith('/publish'))return Response.json({...receipt,sourceRevision:body.sourceRevision});throw new Error('Unexpected ME call');}));return calls;}
async function imported(){transport();expect((await handlers().codeImport(request(command()))).status).toBe(200);}
function evidence(){
 const text='def f():\n    return 1\n',fileHash=createHash('sha256').update(text).digest('hex');
 const structure={id:'function:fixture',type:'CodeSymbol',native_kind:'Function',label:'f',path:'sample.py',qualified_name:'sample.f',signature:'def f()'};
 const fragmentHash=hash(structure),body={protocolVersion:1 as const,workflowId,sourceId,sourceRevision:1,sourceHash:String(receipt.contentHash),manifestHash:String(receipt.manifestHash),fragmentId:'fragment:'+hash(['node',structure.id]),fragmentHash};
 const response={...body,sourceAnchor:{type:'code_structure',value:{workflow_id:workflowId,source_id:sourceId,source_revision:1,snapshot_hash:body.sourceHash,manifest_hash:body.manifestHash,fragment_hash:fragmentHash,relative_path:'sample.py',file_hash:fileHash,stable_object_id:structure.id,native_kind:'Function',qualified_name:'sample.f'}},structure,stableObjectId:structure.id,nativeKind:'Function',runtimeObserved:false,file:{relativePath:'sample.py',fileHash,text}};
 return {body,response};
}
beforeEach(async()=>{vi.unstubAllGlobals();actor={...owner};await control.resetTestData();const created=await control.createFamilyWorkflow({actor:{...actor,personDisplayName:'Code HTTP'},deepLinkOrigin:'http://127.0.0.1:3000',work:{schemaVersion:'family-work-to-canvas/1.1',agentRef:'agent:fixture',sourceWork:{schemaVersion:'resource-ref/1.0',system:'family-ai',kind:'work',id:'http',uri:'ai://family-ai/work/http'},sourceSequence:0,title:'Code HTTP',goal:'Protected import',summary:'',messageRefs:[],assets:[],idempotencyKey:'code-http-fixture'}});workflowId=created.workflow.id;sourceId='codebase:'+randomUUID();await repo().registerConfigured({workflowId,sourceId,familyRef:owner.familyRef,personRef:owner.personRef,repositoryIdentity:'repo:http',label:'Python HTTP'});prepared={protocolVersion:1,workflowId,sourceId,artifactId:randomUUID(),manifestHash:'a'.repeat(64),contentHash:'b'.repeat(64),collectorVersion:'0.9.0',coverage:'complete',runtimeObserved:false,nodeCount:1,edgeCount:0};receipt={protocolVersion:1,workflowId,sourceId,artifactId:prepared.artifactId,sourceRevision:1,manifestHash:prepared.manifestHash,contentHash:prepared.contentHash,runId:'run:http',candidateCount:1};});
afterAll(async()=>{vi.unstubAllGlobals();await sql.end();await control.close();});
it('lists only configured ID+label and rejects paths, scans and forged namespace before any ME effect',async()=>{
 const fetch=vi.fn();vi.stubGlobal('fetch',fetch);const h=handlers();expect(await (await h.codeSources(request({protocolVersion:1,workflowId}))).json()).toEqual({protocolVersion:1,workflowId,sources:[{sourceId,label:'Python HTTP'}]});
 for(const body of [{...command(),root:'/private'},{...command(),snapshot:{}},{...command(),sourceId:'codebase:loose'},{...command(),sourceRevision:9}])expect((await h.codeImport(request(body))).status).toBe(400);
 expect((await h.codeImport(request(command(),false))).status).toBe(403);expect(fetch).not.toHaveBeenCalled();expect((await sql`SELECT count(*)::int AS n FROM code_imports`)[0]!.n).toBe(0);
});
it('publishes the prepared artifact at the reserved numeric version then replays cached receipt without rescanning',async()=>{
 const calls=transport(),h=handlers();const first=await h.codeImport(request(command()));expect(first.status).toBe(200);expect(await first.json()).toEqual(receipt);expect(calls.map(call=>call.path)).toEqual(['/api/v1/code-sources/prepare','/api/v1/code-sources/publish']);
 expect(calls[0]!.body).toMatchObject({workflowId,sourceId});expect(calls[1]!.body).toMatchObject({sourceRevision:1,baseSourceRevision:null,artifactId:prepared.artifactId,contentHash:prepared.contentHash,manifestHash:prepared.manifestHash});expect(calls[0]!.body.commandKey).not.toBe(calls[1]!.body.commandKey);
 expect((await h.codeImport(request(command()))).status).toBe(200);expect(calls).toHaveLength(2);
 actor={...owner,personRef:'person:foreign'};expect((await h.codeImport(request(command()))).status).toBe(403);expect(calls).toHaveLength(2);
});
it.each(['prepare','publish'])('retains exact commands/version after uncertain %s response and completes on retry',async failure=>{
 let lost=true;const calls:Array<{path:string;body:Record<string,unknown>}>=[];vi.stubGlobal('fetch',vi.fn(async(url:URL,init:RequestInit)=>{const body=JSON.parse(String(init.body));calls.push({path:url.pathname,body});if(lost&&url.pathname.endsWith('/'+failure)){lost=false;throw new Error('response lost after effect');}return Response.json(url.pathname.endsWith('/prepare')?prepared:receipt);}));
 expect((await handlers().codeImport(request(command()))).status).toBe(503);expect((await handlers().codeImport(request(command()))).status).toBe(200);
 const repeated=calls.filter(call=>call.path.endsWith('/'+failure));expect(repeated).toHaveLength(2);expect(repeated[0]).toEqual(repeated[1]);expect((await sql`SELECT count(*)::int AS n FROM code_imports`)[0]!.n).toBe(1);
});
it.each(['artifact','receipt','late-read','late-write'])('rejects %s without exposing or completing poisoned publication',async kind=>{
 vi.stubGlobal('fetch',vi.fn(async(url:URL)=>{if(url.pathname.endsWith('/prepare'))return Response.json(kind==='artifact'?{...prepared,sourceId:'codebase:'+randomUUID()}:prepared);if(kind==='late-read')await sql`UPDATE code_sources SET read_allowed=false WHERE workflow_id=${workflowId}`;if(kind==='late-write')await sql`UPDATE code_sources SET write_allowed=false WHERE workflow_id=${workflowId}`;return Response.json(kind==='receipt'?{...receipt,manifestHash:'d'.repeat(64)}:receipt);}));
 const response=await handlers().codeImport(request(command()));expect(response.status).toBe(kind.startsWith('late')?403:503);expect(await response.json()).not.toHaveProperty('artifactId');expect((await sql`SELECT count(*)::int AS n FROM code_imports WHERE phase='completed'`)[0]!.n).toBe(0);
});
it('returns exact historical captured structure+file only for a completed local version',async()=>{
 await imported();const fixture=evidence();vi.stubGlobal('fetch',vi.fn(async()=>Response.json(fixture.response)));const response=await handlers().codeEvidence(request(fixture.body));expect(response.status).toBe(200);expect(await response.json()).toEqual(fixture.response);
 const fetch=vi.fn();vi.stubGlobal('fetch',fetch);expect((await handlers().codeEvidence(request({...fixture.body,sourceRevision:2}))).status).toBe(403);expect(fetch).not.toHaveBeenCalled();
});
it.each(['echo','structure','file','anchor','runtime','late-read'])('rejects tampered or revoked evidence: %s',async kind=>{
 await imported();const {body,response}=evidence();vi.stubGlobal('fetch',vi.fn(async()=>{if(kind==='late-read')await sql`UPDATE code_sources SET read_allowed=false WHERE workflow_id=${workflowId}`;return Response.json({...response,...(kind==='echo'?{fragmentId:'fragment:changed'}:{}),...(kind==='structure'?{structure:{...response.structure,label:'changed'}}:{}),...(kind==='file'?{file:{...response.file,text:'changed'}}:{}),...(kind==='anchor'?{sourceAnchor:{...response.sourceAnchor,value:{...response.sourceAnchor.value,source_revision:2}}}:{}),...(kind==='runtime'?{runtimeObserved:true}:{})});}));const result=await handlers().codeEvidence(request(body));expect(result.status).toBe(kind==='late-read'?403:503);expect(await result.json()).not.toHaveProperty('file');
});

function graphFixture(watermarks:unknown[]=[]){return {protocolVersion:1,workflowId,graphRevision:1,sourceWatermarks:watermarks,graphSlice:{schema_version:'graph-slice/0.1',slice_id:'slice:http',graph:'me_brain',as_of_time:new Date().toISOString(),root_ids:[],summary:'',nodes:[],edges:[],evidence_handles:[],excluded:{superseded:[],unauthorized:[]},truncated:false},candidates:[],reviewHistory:[]};}
it('excludes configured and pending code sources from the Graph request until the local ledger completes',async()=>{
 const selected:string[][]=[];vi.stubGlobal('fetch',vi.fn(async(_url:URL,init:RequestInit)=>{selected.push(JSON.parse(String(init.body)).sourceIds);return Response.json(graphFixture());}));
 expect((await handlers().graph(request({protocolVersion:1,workflowId}))).status).toBe(200);expect(selected[0]).not.toContain(sourceId);
 await repo().reserve(command());expect((await handlers().graph(request({protocolVersion:1,workflowId}))).status).toBe(200);expect(selected[1]).not.toContain(sourceId);
});
it('binds code Graph watermarks to the latest completed local version and rejects an externally advanced or changed hash',async()=>{
 await imported();const expected={sourceId,sourceRevision:1,contentHash:receipt.contentHash};vi.stubGlobal('fetch',vi.fn(async()=>Response.json(graphFixture([expected]))));expect((await handlers().graph(request({protocolVersion:1,workflowId}))).status).toBe(200);
 for(const altered of [{...expected,sourceRevision:2},{...expected,contentHash:'c'.repeat(64)}]){vi.stubGlobal('fetch',vi.fn(async()=>Response.json(graphFixture([altered]))));const response=await handlers().graph(request({protocolVersion:1,workflowId}));expect(response.status).toBe(503);expect(await response.json()).not.toHaveProperty('sourceWatermarks');}
});
function codeCandidate(fixture=evidence()){
 const {body,response}=fixture;
 const payload={schema_version:'graph-node/0.1',id:response.stableObjectId,graph:'me_brain',type:'CodeSymbol',label:'静态函数 f',properties:{native_kind:'Function',path:'sample.py',qualified_name:'sample.f',signature:'def f()'},authority:'candidate',confirmation_status:'pending',status:'current',valid_from:null,valid_to:null,sensitivity:'project_private',source_refs:[{source_id:'source:codebase:http',document_id:null,version_id:body.manifestHash,content_fragment_id:body.fragmentId,source_anchor:response.sourceAnchor}]};
 return {changeId:'candidate:http',sourceId,sourceRevision:body.sourceRevision,sourceHash:body.sourceHash,expectedPayloadHash:hash(payload),reviewStatus:'pending',payload};
}
it.each(['candidate','history'] as const)('rejects %s provenance outside the exact completed code ledger even with a legal watermark',async group=>{
 await imported();const candidate=codeCandidate();const history={changeId:candidate.changeId,sourceId,sourceRevision:1,sourceHash:receipt.contentHash,status:'rejected',graphRevision:1};
 for(const mismatch of [{sourceRevision:999},{sourceHash:'f'.repeat(64)}]){
  const slice={...graphFixture([{sourceId,sourceRevision:1,contentHash:receipt.contentHash}]),...(group==='candidate'?{candidates:[{...candidate,...mismatch}]}:{reviewHistory:[{...history,...mismatch}]})};vi.stubGlobal('fetch',vi.fn(async()=>Response.json(slice)));const response=await handlers().graph(request({protocolVersion:1,workflowId}));expect(response.status).toBe(503);expect(await response.json()).not.toHaveProperty(group==='candidate'?'candidates':'reviewHistory');
 }
});
it.each(['revision','hash','manifest','workflow','source','malformed'] as const)('rejects pending code payload anchor tampering: %s',async kind=>{
 await imported();const candidate=codeCandidate();const original=candidate.payload.source_refs[0]!;const anchor=original.source_anchor;
 const altered={...anchor,value:{...anchor.value,...(kind==='revision'?{source_revision:999}:{}),...(kind==='hash'?{snapshot_hash:'f'.repeat(64)}:{}),...(kind==='manifest'?{manifest_hash:'f'.repeat(64)}:{}),...(kind==='workflow'?{workflow_id:randomUUID()}:{}),...(kind==='source'?{source_id:'codebase:'+randomUUID()}:{}),...(kind==='malformed'?{relative_path:'/private/file'}:{})}};
 const payload={...candidate.payload,source_refs:[{...original,source_anchor:altered}]};vi.stubGlobal('fetch',vi.fn(async()=>Response.json({...graphFixture([{sourceId,sourceRevision:1,contentHash:receipt.contentHash}]),candidates:[{...candidate,payload,expectedPayloadHash:hash(payload)}]})));const response=await handlers().graph(request({protocolVersion:1,workflowId}));expect(response.status).toBe(503);expect(await response.json()).not.toHaveProperty('candidates');
});
it('retains legitimate historical candidate and review provenance after a later completed import',async()=>{
 await imported();const old=evidence(),candidate=codeCandidate(old),oldReceipt={...receipt};
 prepared={...prepared,artifactId:randomUUID(),contentHash:'c'.repeat(64),manifestHash:'d'.repeat(64)};receipt={...receipt,artifactId:prepared.artifactId,contentHash:prepared.contentHash,manifestHash:prepared.manifestHash,sourceRevision:2,runId:'run:http:2'};transport();expect((await handlers().codeImport(request({...command(),commandKey:'code:http:2'}))).status).toBe(200);
 const slice={...graphFixture([{sourceId,sourceRevision:2,contentHash:receipt.contentHash}]),candidates:[candidate],reviewHistory:[{changeId:'history:http:1',sourceId,sourceRevision:1,sourceHash:oldReceipt.contentHash,status:'rejected',graphRevision:1}]};vi.stubGlobal('fetch',vi.fn(async()=>Response.json(slice)));const result=await handlers().graph(request({protocolVersion:1,workflowId}));expect(result.status).toBe(200);expect(await result.json()).toMatchObject({candidates:[{sourceRevision:1}],reviewHistory:[{sourceRevision:1}]});
});
it('rejects a pending code support whose version_id differs from its bound manifest',async()=>{
 await imported();const candidate=codeCandidate(),ref=candidate.payload.source_refs[0]!,payload={...candidate.payload,source_refs:[{...ref,version_id:'f'.repeat(64)}]};
 vi.stubGlobal('fetch',vi.fn(async()=>Response.json({...graphFixture([{sourceId,sourceRevision:1,contentHash:receipt.contentHash}]),candidates:[{...candidate,payload,expectedPayloadHash:hash(payload)}]})));
 const result=await handlers().graph(request({protocolVersion:1,workflowId}));expect(result.status).toBe(503);expect(await result.json()).not.toHaveProperty('candidates');
});

it.each(['label','type','refs','expected-hash'] as const)('rejects a code candidate when displayed payload is not its expected review hash: %s',async kind=>{
 await imported();const candidate=codeCandidate(),altered={...candidate,...(kind==='expected-hash'?{expectedPayloadHash:'f'.repeat(64)}:{payload:{...candidate.payload,...(kind==='label'?{label:'changed displayed code'}:kind==='type'?{type:'CodeFile'}:{source_refs:[{...candidate.payload.source_refs[0]!,content_fragment_id:'fragment:changed'}]})}})};
 vi.stubGlobal('fetch',vi.fn(async()=>Response.json({...graphFixture([{sourceId,sourceRevision:1,contentHash:receipt.contentHash}]),candidates:[altered]})));const result=await handlers().graph(request({protocolVersion:1,workflowId}));expect(result.status).toBe(503);expect(await result.json()).not.toHaveProperty('candidates');
});
it('returns a code candidate in the actual ME GraphNode payload format with its canonical UTF-8 review hash',async()=>{
 await imported();const candidate=codeCandidate(),payload=Object.fromEntries(Object.entries({...candidate.payload,properties:Object.fromEntries(Object.entries(candidate.payload.properties).reverse())}).reverse());vi.stubGlobal('fetch',vi.fn(async()=>Response.json({...graphFixture([{sourceId,sourceRevision:1,contentHash:receipt.contentHash}]),candidates:[{...candidate,payload}]})));const result=await handlers().graph(request({protocolVersion:1,workflowId}));expect(result.status).toBe(200);expect(await result.json()).toMatchObject({candidates:[{expectedPayloadHash:hash(candidate.payload),payload:{authority:'candidate',confirmation_status:'pending',label:'静态函数 f'}}]});
});

function crossEvidence(){
 const base=evidence(),targetText="def get_orders():\n    return 'immutable π'\n",targetHash=createHash('sha256').update(targetText,'utf8').digest('hex');
 const structure={id:'edge:cross-fixture',type:'SUGGESTED_CODE_RELATION',native_kind:'CROSS_HTTP_CALLS',from_id:'function:caller',to_id:'route:caller-local',runtime_observed:false,accuracy:'unverified_heuristic',sites:[{line:'',strategy:''}],heuristic_match:{match_basis:'native_http_route_match',request_method:'GET',url_path:'/api/orders',target_repository:'server',target_file:'server/app.py',target_function:'get_orders',target_file_hash:targetHash,target_route_method:'ANY'}};
 const fragmentHash=hash(structure),body={...base.body,fragmentHash};
 const response={...base.response,...body,structure,stableObjectId:structure.id,nativeKind:structure.native_kind,sourceAnchor:{...base.response.sourceAnchor,value:{...base.response.sourceAnchor.value,stable_object_id:structure.id,native_kind:structure.native_kind,fragment_hash:fragmentHash}},relatedFiles:[{role:'heuristic_target',relativePath:'server/app.py',fileHash:targetHash,text:targetText}]};
 return {body,response};
}
it('returns native heuristic target text bound to the completed immutable version',async()=>{
 await imported();const fixture=crossEvidence();vi.stubGlobal('fetch',vi.fn(async()=>Response.json(fixture.response)));const result=await handlers().codeEvidence(request(fixture.body));expect(result.status).toBe(200);expect(await result.json()).toEqual(fixture.response);
});
it.each(['text','hash','path','missing','late-read','readonly'] as const)('guards exact related target bytes and grant: %s',async kind=>{
 await imported();if(kind==='readonly')await sql`UPDATE code_sources SET write_allowed=false WHERE workflow_id=${workflowId}`;
 const fixture=crossEvidence(),related=fixture.response.relatedFiles[0]!;
 vi.stubGlobal('fetch',vi.fn(async()=>{if(kind==='late-read')await sql`UPDATE code_sources SET read_allowed=false WHERE workflow_id=${workflowId}`;return Response.json({...fixture.response,relatedFiles:kind==='missing'?[]:[{...related,...(kind==='text'?{text:'changed π'}:{}),...(kind==='hash'?{fileHash:'f'.repeat(64)}:{}),...(kind==='path'?{relativePath:'server/foreign.py'}:{})}]});}));
 const result=await handlers().codeEvidence(request(fixture.body));expect(result.status).toBe(kind==='readonly'?200:kind==='late-read'?403:503);if(kind!=='readonly')expect(await result.json()).not.toHaveProperty('relatedFiles');
});
function suggestionFixture(){
 const fixture=crossEvidence();const {structure}=fixture.response;
 const edge={schema_version:'graph-edge/0.1',id:structure.id,graph:'me_brain',type:'SUGGESTED_CODE_RELATION',from_id:structure.from_id,to_id:structure.to_id,confidence:0.5,properties:{native_kind:'CROSS_HTTP_CALLS',runtime_observed:false,accuracy:'unverified_heuristic'},authority:'human_confirmed',confirmation_status:'human_confirmed',valid_from:null,valid_to:null,sensitivity:'project_private',source_refs:[{source_id:'source:codebase:http',document_id:null,version_id:fixture.body.manifestHash,content_fragment_id:fixture.body.fragmentId,source_anchor:fixture.response.sourceAnchor}]};
 return {fixture,edge,slice:{...graphFixture([{sourceId,sourceRevision:1,contentHash:receipt.contentHash}]),reviewedCodeSuggestions:[edge]}};
}
it('passes adopted heuristic relations separately from factual Graph edges',async()=>{
 await imported();const {slice}=suggestionFixture();vi.stubGlobal('fetch',vi.fn(async()=>Response.json(slice)));const result=await handlers().graph(request({protocolVersion:1,workflowId}));expect(result.status).toBe(200);expect(await result.json()).toMatchObject({graphSlice:{edges:[]},reviewedCodeSuggestions:slice.reviewedCodeSuggestions});
});
it.each(['manifest','late-read','source','workflow','runtime','kind','accuracy','pending','session'] as const)('validates adopted suggestion exact provenance and late grants: %s',async kind=>{
 await imported();const {slice,edge}=suggestionFixture();const ref=edge.source_refs[0]!,anchor=ref.source_anchor;
 const changed=structuredClone(edge);
 if(kind==='pending')Object.assign(changed,{authority:'candidate',confirmation_status:'pending'});
 if(kind==='runtime')Object.assign(changed.properties,{runtime_observed:true});
 if(kind==='kind')changed.properties.native_kind='CALLS';
 if(kind==='accuracy')changed.properties.accuracy='verified';
 if(kind==='manifest')changed.source_refs[0]!.source_anchor.value.manifest_hash='f'.repeat(64);
 if(kind==='source')changed.source_refs[0]!.source_anchor.value.source_id='codebase:'+randomUUID();
 if(kind==='workflow')changed.source_refs[0]!.source_anchor.value.workflow_id=randomUUID();
 if(kind==='session')Object.assign(changed.source_refs[0]!,{source_anchor:{type:'conversation_message',value:{}}});
 // A manifest mismatch with matching version_id passes schema equality and must fail the completed ledger guard.
 if(kind==='manifest')changed.source_refs[0]!.version_id='f'.repeat(64);
 vi.stubGlobal('fetch',vi.fn(async()=>{if(kind==='late-read')await sql`UPDATE code_sources SET read_allowed=false WHERE workflow_id=${workflowId}`;return Response.json({...slice,reviewedCodeSuggestions:[changed]});}));
 const result=await handlers().graph(request({protocolVersion:1,workflowId}));expect(result.status).toBe(kind==='late-read'?403:503);expect(await result.json()).not.toHaveProperty('reviewedCodeSuggestions');
});

async function identityPairFixture(){
 await imported();const old=evidence();
 prepared={...prepared,artifactId:randomUUID(),contentHash:'c'.repeat(64),manifestHash:'d'.repeat(64)};receipt={...receipt,artifactId:prepared.artifactId,contentHash:prepared.contentHash,manifestHash:prepared.manifestHash,sourceRevision:2,runId:'run:http:identity:2'};transport();expect((await handlers().codeImport(request({...command(),commandKey:'code:http:identity:2'}))).status).toBe(200);
 const oldId='brain:code:'+hash('identity-old'),newId='brain:code:'+hash('identity-new');const oldSource='source:codebase:'+hash('physical-old'),newSource='source:codebase:'+hash('physical-new');
 const origin={...old.response.structure,id:oldId,label:'f'};
 const next={...origin,id:newId,path:'renamed.py',qualified_name:'renamed.f'};
 const ref=(obj:typeof origin,physical:string,revision:number,snapshot:string,manifest:string)=>({source_id:physical,document_id:null,version_id:manifest,content_fragment_id:'fragment:codebase:'+hash([physical,obj.id]),source_anchor:{...old.response.sourceAnchor,value:{...old.response.sourceAnchor.value,source_revision:revision,snapshot_hash:snapshot,manifest_hash:manifest,fragment_hash:hash(obj),relative_path:obj.path,qualified_name:obj.qualified_name,stable_object_id:obj.id}}});
 const refs=[ref(origin,oldSource,1,old.body.sourceHash,old.body.manifestHash),ref(next,newSource,2,String(receipt.contentHash),String(receipt.manifestHash))];
 const proof={kind:'code-identity/1',old_id:oldId,new_id:newId,old_source:oldSource,old_fragment:refs[0]!.content_fragment_id,new_fragment:refs[1]!.content_fragment_id,old_origin:origin,comparison:'equal_syntactic_body_ignoring_declared_name'};
 const payload={...codeCandidate(old).payload,id:oldId,label:'f',source_refs:refs};const candidate={...codeCandidate(old),changeId:'candidate:code-identity:'+hash([newSource,proof]),sourceRevision:2,sourceHash:String(receipt.contentHash),payload,expectedPayloadHash:hash(payload)};
 return {candidate,slice:{...graphFixture([{sourceId,sourceRevision:2,contentHash:receipt.contentHash}]),candidates:[candidate]}};
}
it('exposes an exact hash-bound two-version identity proposal through the protected completed ledger',async()=>{
 const {slice}=await identityPairFixture();vi.stubGlobal('fetch',vi.fn(async()=>Response.json(slice)));const result=await handlers().graph(request({protocolVersion:1,workflowId}));expect(result.status).toBe(200);expect(await result.json()).toMatchObject({candidates:slice.candidates,graphSlice:{nodes:[],edges:[]}});
});
it.each(['prefix','ordinary','foreign-source','manifest','old-hash','same-id','same-version','shape','reordered'] as const)('keeps identity-proposal historical admission exact: %s',async kind=>{
 const {slice}=await identityPairFixture();const candidate=structuredClone(slice.candidates[0]!);const old=candidate.payload.source_refs[0]!,newRef=candidate.payload.source_refs[1]!;
 if(kind==='prefix')candidate.changeId='candidate:code-identity:'+'f'.repeat(64);
 if(kind==='ordinary')candidate.changeId='candidate:ordinary';
 if(kind==='foreign-source')old.source_anchor.value.source_id='codebase:'+randomUUID();
 if(kind==='manifest'){old.version_id='f'.repeat(64);old.source_anchor.value.manifest_hash=old.version_id;}
 if(kind==='old-hash')old.source_anchor.value.snapshot_hash='f'.repeat(64);
 if(kind==='same-id')newRef.source_anchor.value.stable_object_id=candidate.payload.id;
 if(kind==='same-version')Object.assign(old.source_anchor.value,{source_revision:2,snapshot_hash:receipt.contentHash,manifest_hash:receipt.manifestHash});
 if(kind==='shape')Object.assign(candidate.payload.properties,{unexpected:'directive'});
 if(kind==='reordered')candidate.payload.source_refs.reverse();
 candidate.expectedPayloadHash=hash(candidate.payload);vi.stubGlobal('fetch',vi.fn(async()=>Response.json({...slice,candidates:[candidate]})));const result=await handlers().graph(request({protocolVersion:1,workflowId}));expect(result.status).toBe(503);expect(await result.json()).not.toHaveProperty('candidates');
});
