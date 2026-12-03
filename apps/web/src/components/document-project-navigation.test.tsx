import React from 'react';
import {readFileSync} from 'node:fs';
import {beforeEach,afterEach,expect,it,vi} from 'vitest';
import type {ReactElement,ReactNode} from 'react';
import {documentBlockText,type DocumentSourceSnapshot} from '@ai-super-canvas/core';
type Slot={value?:unknown;deps?:readonly unknown[];cleanup?:()=>void};
const harness=vi.hoisted(()=>({instances:new Map<string,Slot[]>(),slots:[] as Slot[],cursor:0,effects:[] as Array<()=>void>,search:''}));
vi.mock('react',async()=>{const actual=await vi.importActual<typeof import('react')>('react');return {...actual,useSyncExternalStore:(_subscribe:unknown,_getSnapshot:unknown,getServerSnapshot:()=>unknown)=>getServerSnapshot(),useState:(initial:unknown)=>{const index=harness.cursor++;const slot=harness.slots[index]??={value:typeof initial==='function'?initial():initial};return [slot.value,(value:unknown)=>{slot.value=typeof value==='function'?value(slot.value):value;}];},useRef:(initial:unknown)=>{const index=harness.cursor++;const slot=harness.slots[index]??={value:{current:initial}};return slot.value;},useMemo:(create:()=>unknown)=>create(),useEffect:(effect:()=>void|(()=>void),deps:readonly unknown[])=>{const index=harness.cursor++;const slot=harness.slots[index]??={};if(!slot.deps||deps.some((value,index)=>value!==slot.deps![index])){slot.deps=deps;harness.effects.push(()=>{slot.cleanup?.();slot.cleanup=effect()||undefined;});}},useEffectEvent:(callback:(...args:unknown[])=>unknown)=>{const index=harness.cursor++;const slot=harness.slots[index]??={};slot.value=callback;return (...args:unknown[])=>(slot.value as typeof callback)(...args);}};});
const navigation=vi.hoisted(()=>({push:vi.fn()}));
vi.mock('next/navigation',()=>({useSearchParams:()=>new URLSearchParams(harness.search),useRouter:()=>navigation}));
vi.mock('next/link',()=>({default:({children,...props}:{children:ReactNode})=>React.createElement('a',props,children)}));
vi.mock('./workspace-prototype',()=>({WorkspacePrototype:({persistent}:{persistent:{selectedSessionId:string;onSourceDocument?:(selector:unknown)=>void;onProjectAttachmentsChanged?:(blocked:boolean)=>void}})=>React.createElement('section',{'data-testid':'existing-project-workspace','data-active-session':persistent.selectedSessionId,'data-attachment-guard':persistent.onProjectAttachmentsChanged},React.createElement('button',{onClick:()=>persistent.onSourceDocument?.(richSelector)},'Stored rich source'))}));
vi.mock('./chat-attachments',()=>({ChatAttachments:()=>null,attachmentDownloadHref:()=>'/attachment'}));
vi.mock('./review-history-panel',()=>({ReviewHistoryPanel:()=>null,prepareWithdrawal:vi.fn(),retainWithdrawal:vi.fn()}));
vi.mock('./runtime-lifecycle-controls',()=>({RuntimeLifecycleControls:()=>null}));
vi.mock('./graph-explorer',()=>({GraphExplorer:({graph,onOpenDocumentVersion}:{graph:{workflowId:string};onOpenDocumentVersion?:(target:unknown)=>void})=>React.createElement('button',{onClick:()=>onOpenDocumentVersion?.({workflowId:snap.workflowId,proposalId:snap.proposalId,artifactId:snap.artifactId,artifactHash:snap.artifactHash,blockId:block.id})},'Graph version navigation')}));
import {ProductWorkbench} from './product-workbench';
const {snapshot:snap}=JSON.parse(readFileSync(new URL('./document-federation.fixture.json',import.meta.url),'utf8')) as {snapshot:DocumentSourceSnapshot};
const project={id:snap.workflowId,title:'Research',rootSessionId:snap.source.sessionId,trunkRevisionId:snap.acceptedTrunkRevisionId,trunkVersion:1,trunkText:snap.renderedText,blocks:[{id:snap.source.sessionId,title:'Source',runtime:'configured',bindingId:'binding',transcriptVersion:1,messages:[]}],anchors:[]};
const proposal={id:snap.proposalId,status:'accepted',version:1,title:'Native V1',text:snap.renderedText,notes:'',baseRevisionId:snap.acceptedTrunkRevisionId,acceptedTrunkRevisionId:snap.acceptedTrunkRevisionId,artifactId:snap.artifactId,artifactHash:snap.artifactHash,artifactRevision:snap.artifactRevision,structuredDocument:snap.document,sourceMessageId:snap.source.messageId,documentImport:null};
const block=snap.document.blocks[0];
const evidence={workflowId:snap.workflowId,proposalId:snap.proposalId,artifactId:snap.artifactId,artifactHash:snap.artifactHash,blockId:block.id,artifactRevision:snap.artifactRevision,document:snap.document,renderedText:snap.renderedText,selectedBlock:block,selectedBlockText:documentBlockText(snap.document,block.id),source:snap.source,previousArtifactHash:snap.previousArtifactHash,acceptedTrunkRevisionId:snap.acceptedTrunkRevisionId,verification:'unverified'};
let network:(action:string,body:Record<string,unknown>)=>Promise<Response>,rendered:ReactNode,sources:EventTarget[],reads:Record<string,unknown>[];
const reply=(value:unknown,status=200)=>Response.json(value,{status,headers:{'X-Workbench-Person-Ref':'person:fixture'}});
const deferred=<T,>()=>{let resolve!:(value:T)=>void;return {promise:new Promise<T>(r=>{resolve=r;}),resolve:(value:T)=>resolve(value)};};
function render(){const seen=new Set<string>();function walk(node:ReactNode,path:string):ReactNode {if(!React.isValidElement<Record<string,unknown>>(node))return node;const key=path+':'+String(node.key??'');if(typeof node.type==='function'){seen.add(key);harness.slots=harness.instances.get(key)??[];harness.instances.set(key,harness.slots);harness.cursor=0;return walk((node.type as (props:Record<string,unknown>)=>ReactNode)(node.props),key+'/component');}return React.cloneElement(node,{},...React.Children.toArray(node.props.children as ReactNode).map((child,index)=>walk(child,key+'/'+index)));}rendered=walk(<ProductWorkbench modelCatalog={{models:['deterministic-v1'],defaultModel:'deterministic-v1'}}/>,'root');for(const [key,slots] of harness.instances)if(!seen.has(key)){for(const slot of slots)slot.cleanup?.();harness.instances.delete(key);}}
async function settle(){for(let i=0;i<12;i++){render();for(const effect of harness.effects.splice(0))effect();await new Promise<void>(r=>setImmediate(r));}}
function all(predicate:(node:ReactElement<Record<string,unknown>>)=>boolean){const found:ReactElement<Record<string,unknown>>[]=[];function walk(node:ReactNode){if(!React.isValidElement<Record<string,unknown>>(node))return;if(predicate(node))found.push(node);React.Children.forEach(node.props.children as ReactNode,walk);}walk(rendered);return found;}
function button(name:string){return all(n=>n.type==='button'&&n.props.children===name)[0];}
function click(name:string){const node=button(name);expect(node,'button '+name).toBeDefined();expect(node.props.disabled).not.toBe(true);(node.props.onClick as ()=>void)();}
function viewer(){return all(n=>n.props['data-testid']==='structured-document-evidence');}
function startEvidence(){const article=all(n=>n.props['data-document-block-id']===block.id)[0];const native=React.Children.toArray(article.props.children as ReactNode).find(n=>React.isValidElement<Record<string,unknown>>(n)&&n.type==='button'&&n.props.children==='查看版本来源') as ReactElement<{onClick:()=>void}>;native.props.onClick();}
beforeEach(()=>{harness.instances.clear();harness.effects=[];harness.search='view=projects&project='+snap.workflowId;sources=[];reads=[];vi.stubGlobal('HTMLElement',class {});vi.stubGlobal('window',Object.assign(new EventTarget(),{location:{href:'http://localhost/?'+harness.search},stop:vi.fn()}));vi.stubGlobal('document',Object.assign(new EventTarget(),{querySelector:()=>null}));vi.stubGlobal('sessionStorage',{length:0,key:()=>null,getItem:()=>null,setItem:()=>{},removeItem:()=>{}});vi.stubGlobal('setInterval',()=>1);vi.stubGlobal('clearInterval',()=>{});vi.stubGlobal('EventSource',class extends EventTarget{constructor(){super();sources.push(this);}close(){}});network=async action=>reply(action==='session'?{personRef:'person:fixture',displayName:'Fixture',testIdentity:true}:action==='project-transfer-targets'?{projects:[{id:snap.workflowId,title:'Research',kind:'shared',role:'owner'}]}:action==='projects'?{projects:[]}:action==='personal-chat-list'?{agentRef:'agent',chats:[],nextBeforeChatRef:null}:action==='open'?project:action==='proposal-list'?{proposals:[proposal]}:action==='code-sources'?{protocolVersion:1,workflowId:snap.workflowId,sources:[]}:action==='shared-content'?{workflowId:snap.workflowId,role:'owner',aclVersion:1,transfers:[]}:action==='project-members'?{members:[]}:action==='project-member-directory'?{people:[]}:action==='proposal-evidence'?evidence:{});vi.stubGlobal('fetch',async(_url:string,options:{body:string})=>{const body=JSON.parse(options.body) as Record<string,unknown>;reads.push(body);return network(String(body.action),body);});});
afterEach(()=>{for(const slots of harness.instances.values())for(const slot of slots)slot.cleanup?.();vi.unstubAllGlobals();});

it('opens the newly created native document branch for direct discussion after its current project refresh',async()=>{
 await settle();const original=network;const branchId='66666666-6666-4666-8666-666666666666';let created=false;
 network=async(action,body)=>{if(action==='branch'){created=true;return reply({sessionId:branchId});}if(action==='open'&&created)return reply({...project,blocks:[...project.blocks,{id:branchId,title:'研究讨论 · '+block.id,runtime:'configured',transcriptVersion:0,messages:[]}]});return original(action,body);};
 click('从此版本片段建分支');await settle();
 expect(reads.filter(r=>r.action==='branch')).toHaveLength(1);
 expect(all(n=>n.props['data-testid']==='existing-project-workspace')[0].props['data-active-session']).toBe(branchId);
});
it('does not select a branch when its successful receipt arrives after real authority invalidation',async()=>{
 await settle();const original=network;const held=deferred<Response>();network=(action,body)=>action==='branch'?held.promise:original(action,body);
 click('从此版本片段建分支');await settle();sources.at(-1)!.dispatchEvent(new Event('authority-invalidated'));await settle();held.resolve(reply({sessionId:'66666666-6666-4666-8666-666666666666'}));await settle();
 expect(all(n=>n.props['data-testid']==='existing-project-workspace')).toHaveLength(0);expect(button('重新验证并加载')).toBeDefined();
});

it.each(['exact','wrong-hash'] as const)('only navigates to the exact currently rendered historical artifact: %s',async mode=>{
 await settle();const original=network;network=(action,body)=>action==='graph'?Promise.resolve(reply(JSON.parse(readFileSync(new URL('./document-federation.fixture.json',import.meta.url),'utf8')).graph)):original(action,body);
 let focused=false;const target={dataset:{documentBlockId:block.id},scrollIntoView:()=>{},focus:()=>{focused=true;}};const card={dataset:{proposalId:snap.proposalId,artifactId:snap.artifactId,artifactHash:mode==='exact'?snap.artifactHash:'f'.repeat(64)},querySelectorAll:()=>[target]};
 Object.assign(document,{querySelectorAll:()=>[card]});click('回看GraphSlice');await settle();click('Graph version navigation');render();
 expect(focused).toBe(mode==='exact');if(mode==='wrong-hash')expect(all(n=>n.props.role==='alert'&&String(n.props.children).includes('此版本成果当前不可打开'))).toHaveLength(1);
});
it('does not act on an old graph navigation control after source authority is cleared',async()=>{
 await settle();const original=network;network=(action,body)=>action==='graph'?Promise.resolve(reply(JSON.parse(readFileSync(new URL('./document-federation.fixture.json',import.meta.url),'utf8')).graph)):original(action,body);
 let focused=false;const target={dataset:{documentBlockId:block.id},scrollIntoView:()=>{},focus:()=>{focused=true;}};Object.assign(document,{querySelectorAll:()=>[{dataset:{proposalId:snap.proposalId,artifactId:snap.artifactId,artifactHash:snap.artifactHash},querySelectorAll:()=>[target]}]});
 click('回看GraphSlice');await settle();const old=button('Graph version navigation');sources.at(-1)!.dispatchEvent(new Event('authority-invalidated'));await settle();(old.props.onClick as ()=>void)();await settle();expect(focused).toBe(false);expect(all(n=>n.props['data-testid']==='existing-project-workspace')).toHaveLength(0);
});
it('does not enter the receipt Session before a newer authorization refresh has completed',async()=>{
 await settle();const original=network;const first=deferred<Response>(),latest=deferred<Response>();let opens=0;
 const branchId='66666666-6666-4666-8666-666666666666';const fresh={...project,blocks:[...project.blocks,{id:branchId,title:'New discussion',runtime:'configured',transcriptVersion:0,messages:[]}]};
 network=(action,body)=>action==='branch'?Promise.resolve(reply({sessionId:branchId})):action==='open'?(++opens===1?first.promise:latest.promise):original(action,body);
 click('从此版本片段建分支');await settle();sources.at(-1)!.dispatchEvent(new Event('refresh'));await settle();expect(opens).toBe(2);first.resolve(reply(fresh));await settle();
 expect(all(n=>n.props['data-testid']==='existing-project-workspace')[0].props['data-active-session']).not.toBe(branchId);
 latest.resolve(reply(fresh));await settle();expect(all(n=>n.props['data-testid']==='existing-project-workspace')[0].props['data-active-session']).toBe(branchId);
});
it('does not enter a receipt Session missing from the latest authorized project',async()=>{
 await settle();const original=network;const branchId='66666666-6666-4666-8666-666666666666';network=(action,body)=>action==='branch'?Promise.resolve(reply({sessionId:branchId})):original(action,body);
 click('从此版本片段建分支');await settle();expect(all(n=>n.props['data-testid']==='existing-project-workspace')[0].props['data-active-session']).not.toBe(branchId);
});
it('handles a failed branch operation without an unhandled Promise or selecting another Session',async()=>{
 await settle();const original=network;network=(action,body)=>action==='branch'?Promise.resolve(reply({error:'UNAVAILABLE'},503)):original(action,body);
 click('从此版本片段建分支');await settle();expect(all(n=>n.props['data-testid']==='existing-project-workspace')[0].props['data-active-session']).toBe(snap.source.sessionId);
});

it('continues entering an already committed discussion using only a fresh read, never another branch command',async()=>{
 await settle();const original=network;const branchId='66666666-6666-4666-8666-666666666666';let created=false,unavailable=true;
 network=(action,body)=>action==='branch'?(created=true,Promise.resolve(reply({sessionId:branchId}))):action==='open'&&created?Promise.resolve(unavailable?reply({error:'UNAVAILABLE'},503):reply({...project,trunkRevisionId:'77777777-7777-4777-8777-777777777777',trunkVersion:2,blocks:[...project.blocks,{id:branchId,title:'Created discussion',runtime:'configured',transcriptVersion:0,messages:[]}]})):original(action,body);
 click('从此版本片段建分支');await settle();expect(button('从此版本片段建分支').props.disabled).toBe(true);expect(button('继续进入已创建讨论')).toBeDefined();unavailable=false;
 click('继续进入已创建讨论');await settle();expect(reads.filter(r=>r.action==='branch')).toHaveLength(1);expect(all(n=>n.props['data-testid']==='existing-project-workspace')[0].props['data-active-session']).toBe(branchId);
});
it('forgets a committed navigation locator on revoke and ignores an old continue control',async()=>{
 await settle();const original=network;let created=false;network=(action,body)=>action==='branch'?(created=true,Promise.resolve(reply({sessionId:'66666666-6666-4666-8666-666666666666'}))):action==='open'&&created?Promise.resolve(reply({error:'UNAVAILABLE'},503)):original(action,body);
 click('从此版本片段建分支');await settle();const old=button('继续进入已创建讨论');expect(old).toBeDefined();sources.at(-1)!.dispatchEvent(new Event('authority-invalidated'));await settle();const before=reads.length;(old.props.onClick as ()=>void)();await settle();expect(reads).toHaveLength(before);expect(button('继续进入已创建讨论')).toBeUndefined();
});

it('waits for the latest code-source authorization before entering a committed Session, and recovers a503 by read only',async()=>{
 await settle();const original=network;const branchId='66666666-6666-4666-8666-666666666666';let created=false,failed=true;
 network=(action,body)=>action==='branch'?(created=true,Promise.resolve(reply({sessionId:branchId}))):action==='open'&&created?Promise.resolve(reply({...project,blocks:[...project.blocks,{id:branchId,title:'Discussion',runtime:'configured',transcriptVersion:0,messages:[]}]})):action==='code-sources'&&created&&failed?Promise.resolve(reply({error:'UNAVAILABLE'},503)):original(action,body);
 click('从此版本片段建分支');await settle();expect(all(n=>n.props['data-testid']==='existing-project-workspace')[0].props['data-active-session']).not.toBe(branchId);expect(button('继续进入已创建讨论')).toBeDefined();failed=false;click('继续进入已创建讨论');await settle();expect(reads.filter(r=>r.action==='branch')).toHaveLength(1);expect(all(n=>n.props['data-testid']==='existing-project-workspace')[0].props['data-active-session']).toBe(branchId);
});

it('dispatches only one document branch when an old enabled control is clicked twice before rerender',async()=>{
 await settle();const original=network;const held=deferred<Response>();network=(action,body)=>action==='branch'?held.promise:original(action,body);
 const control=button('从此版本片段建分支');(control.props.onClick as ()=>void)();(control.props.onClick as ()=>void)();await settle();
 expect(reads.filter(r=>r.action==='branch')).toHaveLength(1);held.resolve(reply({sessionId:'66666666-6666-4666-8666-666666666666'}));await settle();
});

const table=snap.document.blocks.find(b=>b.type==='table')!;
const richSelector={kind:'table-cell' as const,proposalId:snap.proposalId,artifactId:snap.artifactId,artifactRevision:snap.artifactRevision,artifactHash:snap.artifactHash,documentId:snap.document.documentId,documentRevision:snap.document.documentRevision,blockId:table.id,cellPath:{row:0,column:0},exact:documentBlockText(snap.document,table.id)};
it('reads the exact stored rich anchor block through native historical evidence and drops old controls on revoke',async()=>{
 const anchors=project.anchors;project.anchors=[{id:'anchor',selector:richSelector}] as never;
 try{await settle();const original=network;network=(action,body)=>action==='proposal-evidence'?Promise.resolve(reply({...evidence,blockId:table.id,selectedBlock:table,selectedBlockText:documentBlockText(snap.document,table.id)})):original(action,body);
 const old=button('Stored rich source');click('Stored rich source');await settle();expect(reads.filter(r=>r.action==='proposal-evidence').at(-1)).toMatchObject({artifactId:snap.artifactId,artifactHash:snap.artifactHash,blockId:table.id});
 sources.at(-1)!.dispatchEvent(new Event('authority-invalidated'));await settle();const count=reads.length;(old.props.onClick as ()=>void)();await settle();expect(reads).toHaveLength(count);expect(viewer()).toHaveLength(0);
 }finally{project.anchors=anchors;}
});

it('ignores a stored rich source control retained before the current project refresh',async()=>{
 const anchors=project.anchors;project.anchors=[{id:'anchor',selector:richSelector}] as never;
 try{await settle();const old=button('Stored rich source');click('刷新项目');await settle();const count=reads.length;(old.props.onClick as ()=>void)();await settle();expect(reads).toHaveLength(count);}finally{project.anchors=anchors;}
});

it('recovers a committed document branch by a fresh same-owner command projection after a discarded late receipt',async()=>{
 await settle();const original=network;const held=deferred<Response>();const branchId='66666666-6666-4666-8666-666666666666';let committed=false;
 network=(action,body)=>action==='branch'?held.promise:action==='open'&&committed?Promise.resolve(reply({...project,blocks:[...project.blocks,{id:branchId,title:'Recovered discussion',runtime:'configured',creationCommandId:reads.find(r=>r.action==='branch')!.commandKey,transcriptVersion:0,messages:[]}]})):original(action,body);
 click('从此版本片段建分支');await settle();committed=true;sources.at(-1)!.dispatchEvent(new Event('authority-invalidated'));await settle();held.resolve(reply({sessionId:branchId}));await settle();
 expect(button('继续进入已创建讨论')).toBeUndefined();expect(all(n=>n.props['data-testid']==='existing-project-workspace')).toHaveLength(0);
 click('重新验证并加载');await settle();expect(button('继续进入已创建讨论')).toBeDefined();expect(all(n=>n.props['data-testid']==='existing-project-workspace')[0].props['data-active-session']).toBe(snap.source.sessionId);
 const recover=button('继续进入已创建讨论');(recover.props.onClick as ()=>void)();(recover.props.onClick as ()=>void)();await settle();
 expect(reads.filter(r=>r.action==='branch')).toHaveLength(1);expect(all(n=>n.props['data-testid']==='existing-project-workspace')[0].props['data-active-session']).toBe(branchId);expect(button('继续进入已创建讨论')).toBeUndefined();
});

it.each(['missing','ambiguous','source-revoked'] as const)('never offers an unverified document creation outcome after revalidation: %s',async mode=>{
 await settle();const original=network;const held=deferred<Response>();let committed=false;
 network=(action,body)=>action==='branch'?held.promise:action==='open'&&committed?Promise.resolve(mode==='source-revoked'?reply({error:'FORBIDDEN'},403):reply({...project,blocks:mode==='missing'?project.blocks:[...project.blocks,...[1,2].map(i=>({id:'recovered-'+i,title:'ambiguous',runtime:'configured',creationCommandId:reads.find(r=>r.action==='branch')!.commandKey,transcriptVersion:0,messages:[]}))]})):original(action,body);
 click('从此版本片段建分支');await settle();committed=true;sources.at(-1)!.dispatchEvent(new Event('authority-invalidated'));await settle();held.resolve(reply({sessionId:'66666666-6666-4666-8666-666666666666'}));await settle();click('重新验证并加载');await settle();
 expect(button('继续进入已创建讨论')).toBeUndefined();expect(reads.filter(r=>r.action==='branch')).toHaveLength(1);
});


it.each(['other-person','hard-departure','code-source-denied'] as const)('forgets or withholds opaque document recovery across %s',async mode=>{
 await settle();const original=network;const held=deferred<Response>();let committed=false;
 network=(action,body)=>action==='branch'?held.promise:action==='session'&&committed&&mode==='other-person'?Promise.resolve(Response.json({personRef:'person:other',displayName:'Other',testIdentity:true}, {headers:{'X-Workbench-Person-Ref':'person:other'}})):action==='code-sources'&&committed&&mode==='code-source-denied'?Promise.resolve(reply({error:'FORBIDDEN'},403)):action==='open'&&committed?Promise.resolve(reply({...project,blocks:[...project.blocks,{id:'66666666-6666-4666-8666-666666666666',title:'Recovered',runtime:'configured',creationCommandId:reads.find(r=>r.action==='branch')!.commandKey,transcriptVersion:0,messages:[]}]})):original(action,body);
 click('从此版本片段建分支');await settle();committed=true;if(mode==='hard-departure')window.dispatchEvent(new Event('pagehide'));else sources.at(-1)!.dispatchEvent(new Event('authority-invalidated'));await settle();held.resolve(reply({sessionId:'66666666-6666-4666-8666-666666666666'}));await settle();
 if(mode==='hard-departure'){harness.search='view=projects&project=77777777-7777-4777-8777-777777777777';await settle();harness.search='view=projects&project='+snap.workflowId;await settle();}else click('重新验证并加载');await settle();
 expect(button('继续进入已创建讨论')).toBeUndefined();expect(reads.filter(r=>r.action==='branch')).toHaveLength(1);
});

it('requires a successful fresh code-source check on the explicit recovery click and rejects a retained stale control',async()=>{
 await settle();const original=network;const held=deferred<Response>();const branchId='66666666-6666-4666-8666-666666666666';let committed=false,deny=false;
 network=(action,body)=>action==='branch'?held.promise:action==='code-sources'&&deny?Promise.resolve(reply({error:'UNAVAILABLE'},503)):action==='open'&&committed?Promise.resolve(reply({...project,blocks:[...project.blocks,{id:branchId,title:'Recovered',runtime:'configured',creationCommandId:reads.find(r=>r.action==='branch')!.commandKey,transcriptVersion:0,messages:[]}]})):original(action,body);
 click('从此版本片段建分支');await settle();committed=true;sources.at(-1)!.dispatchEvent(new Event('authority-invalidated'));await settle();held.resolve(reply({sessionId:branchId}));await settle();click('重新验证并加载');await settle();const old=button('继续进入已创建讨论');expect(old).toBeDefined();deny=true;click('继续进入已创建讨论');await settle();expect(all(n=>n.props['data-testid']==='existing-project-workspace')[0].props['data-active-session']).toBe(snap.source.sessionId);expect(reads.filter(r=>r.action==='branch')).toHaveLength(1);
 sources.at(-1)!.dispatchEvent(new Event('authority-invalidated'));await settle();const count=reads.length;(old.props.onClick as ()=>void)();await settle();expect(reads).toHaveLength(count);
});


it('completes explicit recovery from the latest authorized refresh while discarding the older opened result',async()=>{
 await settle();const original=network;const branchReceipt=deferred<Response>();const heldOpen=deferred<Response>();const branchId='66666666-6666-4666-8666-666666666666';let committed=false,holdNext=false;
 const opened=()=>({...project,blocks:[...project.blocks,{id:branchId,title:'Recovered',runtime:'configured',creationCommandId:reads.find(r=>r.action==='branch')!.commandKey,transcriptVersion:0,messages:[]}]});
 network=(action,body)=>action==='branch'?branchReceipt.promise:action==='open'&&holdNext?(holdNext=false,heldOpen.promise):action==='open'&&committed?Promise.resolve(reply(opened())):original(action,body);
 click('从此版本片段建分支');await settle();committed=true;sources.at(-1)!.dispatchEvent(new Event('authority-invalidated'));await settle();branchReceipt.resolve(reply({sessionId:branchId}));await settle();click('重新验证并加载');await settle();holdNext=true;click('继续进入已创建讨论');await settle();
 const refresh=button('刷新项目');(refresh.props.onClick as ()=>void)();await settle();heldOpen.resolve(reply(project));await settle();expect(all(n=>n.props['data-testid']==='existing-project-workspace')[0].props['data-active-session']).toBe(branchId);expect(reads.filter(r=>r.action==='branch')).toHaveLength(1);
});


it.each(['unavailable','revoked','ambiguous'] as const)('never fulfills explicit recovery from a newer %s refresh using an older success',async mode=>{
 await settle();const original=network;const branchReceipt=deferred<Response>();const heldOpen=deferred<Response>();const branchId='66666666-6666-4666-8666-666666666666';let committed=false,holdNext=false,newest=false;
 const opened=()=>({...project,blocks:[...project.blocks,{id:branchId,title:'Recovered',runtime:'configured',creationCommandId:reads.find(r=>r.action==='branch')!.commandKey,transcriptVersion:0,messages:[]},...(mode==='ambiguous'&&newest?[{id:'77777777-7777-4777-8777-777777777777',title:'Other',runtime:'configured',creationCommandId:reads.find(r=>r.action==='branch')!.commandKey,transcriptVersion:0,messages:[]}]:[])]});
 network=(action,body)=>action==='branch'?branchReceipt.promise:action==='code-sources'&&newest&&mode!=='ambiguous'?Promise.resolve(reply({error:mode==='revoked'?'FORBIDDEN':'UNAVAILABLE'},mode==='revoked'?403:503)):action==='open'&&holdNext?(holdNext=false,heldOpen.promise):action==='open'&&committed?Promise.resolve(reply(opened())):original(action,body);
 click('从此版本片段建分支');await settle();committed=true;sources.at(-1)!.dispatchEvent(new Event('authority-invalidated'));await settle();branchReceipt.resolve(reply({sessionId:branchId}));await settle();click('重新验证并加载');await settle();const older=opened();holdNext=true;click('继续进入已创建讨论');await settle();newest=true;sources.at(-1)!.dispatchEvent(new Event('refresh'));await settle();heldOpen.resolve(reply(older));await settle();
 expect(all(n=>n.props['data-testid']==='existing-project-workspace').every(n=>n.props['data-active-session']!==branchId)).toBe(true);expect(reads.filter(r=>r.action==='branch')).toHaveLength(1);
 if(mode==='unavailable'){newest=false;click('继续进入已创建讨论');await settle();expect(all(n=>n.props['data-testid']==='existing-project-workspace')[0].props['data-active-session']).toBe(branchId);expect(reads.filter(r=>r.action==='branch')).toHaveLength(1);}
});

it('blocks a retained project dropdown after an attachment upload starts',async()=>{navigation.push.mockClear();await settle();const picker=all(n=>n.props['aria-label']==='切换项目')[0];const workspace=all(n=>n.props['data-testid']==='existing-project-workspace')[0];(workspace.props['data-attachment-guard'] as (blocked:boolean)=>void)(true);await settle();expect(all(n=>n.props['aria-label']==='切换项目')[0].props.disabled).toBe(true);(picker.props.onChange as (event:unknown)=>void)({target:{value:'another-project'}});await settle();expect(navigation.push).not.toHaveBeenCalled();(workspace.props['data-attachment-guard'] as (blocked:boolean)=>void)(false);await settle();expect(all(n=>n.props['aria-label']==='切换项目')[0].props.disabled).toBe(false);});
