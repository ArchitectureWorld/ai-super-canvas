import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {it,expect,vi} from 'vitest';
import {ReviewHistoryPanel,prepareWithdrawal,retainWithdrawal,type ReviewHistoryItem} from './review-history-panel';
import type {ReviewCommand} from '@ai-super-canvas/core';
const workflowId='11111111-1111-4111-8111-111111111111';
const item:ReviewHistoryItem={changeId:'change:old-A',status:'approved',sourceId:'canvas:session:22222222-2222-4222-8222-222222222222',sourceRevision:1,sourceHash:'a'.repeat(64),graphRevision:2,approvedObjectId:'brain:decision',expectedPayloadHash:'b'.repeat(64)};
function render(history:ReviewHistoryItem[]=[item],reason='复核旧版本',busy=false){return renderToStaticMarkup(React.createElement(ReviewHistoryPanel,{history,reason,busy,onWithdraw:()=>undefined}));}
const command:ReviewCommand={protocolVersion:1,workflowId,sourceId:item.sourceId,sourceRevision:item.sourceRevision,sourceHash:item.sourceHash,changeId:item.changeId,expectedPayloadHash:item.expectedPayloadHash!,commandKey:'support:receipt',decision:'withdraw_support',reason:'复核旧版本'};
const receipt={protocolVersion:1,changeId:item.changeId,status:'withdrawn',approvedObjectId:item.approvedObjectId,payloadHash:item.expectedPayloadHash,graphRevision:9,withdrawalEffect:'support'};
it('offers distinct version-support withdrawal and explicit object denial on approved history',()=>{const html=render();expect(html).toContain('撤回此版本支持');expect(html).toContain('明确否定此对象');expect(html).toContain('data-change-id="change:old-A"');for(const value of [item.sourceId,'V1',item.sourceHash,'brain:decision'])expect(html).toContain(value);});
it.each(['','   '])('requires an explicit nonempty reason for both history actions: %s',reason=>{const html=render([item],reason);expect(html).toMatch(/<button[^>]*disabled[^>]*>撤回此版本支持/);expect(html).toMatch(/<button[^>]*disabled[^>]*>明确否定此对象/);});
it.each([{expectedPayloadHash:undefined},{approvedObjectId:undefined}])('keeps legacy history readable and disables actions without exact action metadata: %s',missing=>{const html=render([{...item,...missing}]);expect(html).toContain(item.changeId);expect(html).toContain('无法绑定此版本');expect(html).toMatch(/<button[^>]*disabled[^>]*>撤回此版本支持/);});
it('distinguishes durable support withdrawal from legacy object denial without treating both as object denied',()=>{const html=render([{...item,status:'withdrawn',withdrawalEffect:'support'},{...item,changeId:'legacy:denied',status:'withdrawn'}]);expect(html).toContain('此版本支持已撤回');expect(html).toContain('对象已明确否定');expect(html).not.toContain('<button');});
it('creates an exact immutable selected-version command and retains its key for the same trimmed retry',()=>{const intents=new Map<string,ReviewCommand>();let selected:ReviewCommand|undefined;expect(()=>{selected=prepareWithdrawal(intents,workflowId,item,'withdraw_support','  复核旧版本  ');}).not.toThrow();expect(selected).toEqual({...command,commandKey:expect.any(String)});expect(prepareWithdrawal(intents,workflowId,item,'withdraw_support','复核旧版本')).toEqual(selected);expect(prepareWithdrawal(intents,workflowId,{...item,sourceRevision:2,sourceHash:'c'.repeat(64)},'withdraw_support','复核旧版本').commandKey).not.toBe(selected?.commandKey);expect(prepareWithdrawal(intents,workflowId,item,'withdraw','复核旧版本').commandKey).not.toBe(selected?.commandKey);});
it('refuses to prepare legacy, withdrawn or reasonless commands',()=>{for(const selected of [{...item,expectedPayloadHash:undefined},{...item,approvedObjectId:undefined},{...item,status:'withdrawn' as const}])expect(()=>prepareWithdrawal(new Map(),workflowId,selected,'withdraw_support','复核')).toThrow();expect(()=>prepareWithdrawal(new Map(),workflowId,item,'withdraw_support','   ')).toThrow();});
it('returns durable version-bound receipt feedback only after current authoritative graph refresh',async()=>{let refreshed=false;const text=await retainWithdrawal(command,item.approvedObjectId!,receipt,async()=>{refreshed=true;},()=>true);expect(refreshed).toBe(true);for(const value of ['此版本支持已撤回','V1',item.sourceId,item.changeId,'9'])expect(text).toContain(value);expect(text).not.toContain('对象已明确否定');});
it.each([{}, {withdrawalEffect:undefined},{withdrawalEffect:'object'},{changeId:'other'},{payloadHash:'c'.repeat(64)},{approvedObjectId:'brain:other'},{status:'approved'}])('never accepts a mismatched or ambiguous support receipt: %s',change=>{const selected=Object.keys(change).length?{...receipt,...change}:{};return expect(retainWithdrawal(command,item.approvedObjectId!,selected,async()=>undefined,()=>true)).rejects.toThrow('UNAVAILABLE');});
it.each([undefined,'object'] as const)('preserves legacy object receipts and shows explicit denial: %s',withdrawalEffect=>expect(retainWithdrawal({...command,decision:'withdraw'},item.approvedObjectId!,{...receipt,withdrawalEffect},async()=>undefined,()=>true)).resolves.toContain('对象已明确否定'));
it('rejects support effect for the explicit denial command',()=>expect(retainWithdrawal({...command,decision:'withdraw'},item.approvedObjectId!,receipt,async()=>undefined,()=>true)).rejects.toThrow('UNAVAILABLE'));
it('discards a held receipt after owner, project or epoch changes before graph refresh',async()=>{const refresh=vi.fn();expect(await retainWithdrawal(command,item.approvedObjectId!,receipt,refresh,()=>false)).toBeUndefined();expect(refresh).not.toHaveBeenCalled();});
it('discards feedback if identity or authorization scope changes during graph refresh',async()=>{let current=true;let release!:()=>void;const pending=retainWithdrawal(command,item.approvedObjectId!,receipt,()=>new Promise<void>(resolve=>{release=resolve;}),()=>current);await Promise.resolve();expect(release).toBeTypeOf('function');current=false;release();expect(await pending).toBeUndefined();});
it.each(['FORBIDDEN','UNAVAILABLE','CONFLICT'])('does not show success when authoritative refresh fails: %s',error=>expect(retainWithdrawal(command,item.approvedObjectId!,receipt,async()=>{throw new Error(error);},()=>true)).rejects.toThrow(error));
it('disables both actions while a protected command is busy and omits rejected-row actions',()=>{expect(render([item],'复核',true)).toMatch(/<button[^>]*disabled[^>]*>明确否定此对象/);const html=render([{changeId:item.changeId,status:'rejected',sourceId:item.sourceId,sourceRevision:item.sourceRevision,sourceHash:item.sourceHash,graphRevision:item.graphRevision}]);expect(html).not.toContain('<button');expect(html).toContain('rejected');});
it('assigns different retry identities for any changed immutable binding or reason',()=>{const intents=new Map<string,ReviewCommand>();const original=prepareWithdrawal(intents,workflowId,item,'withdraw_support','复核');for(const selected of [{...item,sourceId:'canvas:session:33333333-3333-4333-8333-333333333333' as const},{...item,sourceHash:'d'.repeat(64)},{...item,expectedPayloadHash:'e'.repeat(64)},{...item,changeId:'change:other'}])expect(prepareWithdrawal(intents,workflowId,selected,'withdraw_support','复核').commandKey).not.toBe(original.commandKey);expect(prepareWithdrawal(intents,workflowId,item,'withdraw_support','不同理由').commandKey).not.toBe(original.commandKey);});
it('escapes retained history content and does not hide a real zero graph revision',()=>{const html=render([{...item,changeId:'<script>bad()</script>',graphRevision:0}]);expect(html).toContain('&lt;script&gt;bad()&lt;/script&gt;');expect(html).not.toContain('<script>');expect(html).toContain('图谱版本0');});
it('only offers support withdrawal for code identity history and refuses object-denial command preparation',()=>{const identity={...item,sourceId:'codebase:22222222-2222-4222-8222-222222222222' as const,changeId:'candidate:code-identity:'+'a'.repeat(64)};const html=render([identity]);expect(html).toContain('撤回身份确认支持');expect(html).not.toContain('明确否定此对象');expect(()=>prepareWithdrawal(new Map(),workflowId,identity,'withdraw','错误退休原对象')).toThrow();});

const assessment={baseScanId:'11111111-1111-4111-8111-111111111110',scanId:'11111111-1111-4111-8111-111111111112',baseSourceRevision:1,sourceRevision:2,baseContentHash:'a'.repeat(64),contentHash:'c'.repeat(64),scanScope:'session_transcript' as const,scanMode:'full_snapshot' as const,parserVersion:'canvas-process/1' as const,authorizationFingerprint:'d'.repeat(64),baseExpectedCount:2,expectedCount:1,receivedCount:1,coverage:'complete' as const,completionMarker:true as const,missingMessageIds:['11111111-1111-4111-8111-111111111113'],targetMessageIds:['11111111-1111-4111-8111-111111111113'],proofHash:'e'.repeat(64)};
const missing={...item,removalAssessment:assessment};
it('offers a separate explicit content-removed assertion only for a complete bound assessment',()=>{
 const html=render([missing]);expect(html).toContain('确认内容已移除并撤回此版本支持');expect(html).toContain('本次完整扫描未找到');expect(html).toContain('仍待核实');expect(html).toContain(assessment.targetMessageIds[0]);expect(html).toContain(assessment.proofHash);
 expect(render()).not.toContain('确认内容已移除并撤回此版本支持');
 expect(render([missing],'')).toMatch(/<button[^>]*disabled[^>]*>确认内容已移除并撤回此版本支持/);
});
it('binds explicit removal proof into a distinct retry command without changing ordinary support withdrawal',()=>{
 const intents=new Map<string,ReviewCommand>();const ordinary=prepareWithdrawal(intents,workflowId,missing,'withdraw_support','复核');
 const confirmed=prepareWithdrawal(intents,workflowId,missing,'withdraw_support','复核',true);
 expect(confirmed.removalConfirmation).toEqual({assessment,contentRemoved:true});expect(confirmed.commandKey).not.toBe(ordinary.commandKey);
 expect(prepareWithdrawal(intents,workflowId,missing,'withdraw_support','复核',true)).toEqual(confirmed);
 expect(prepareWithdrawal(intents,workflowId,{...missing,removalAssessment:{...assessment,proofHash:'f'.repeat(64)}},'withdraw_support','复核',true).commandKey).not.toBe(confirmed.commandKey);
 expect(()=>prepareWithdrawal(intents,workflowId,item,'withdraw_support','复核',true)).toThrow();
 expect(()=>prepareWithdrawal(intents,workflowId,missing,'withdraw','复核',true)).toThrow();
});
it('requires the precise removal proof hash on a confirmed receipt and clears late feedback',async()=>{
 const selected=prepareWithdrawal(new Map(),workflowId,missing,'withdraw_support','复核',true);
 for(const removalProofHash of [undefined,'f'.repeat(64)])await expect(retainWithdrawal(selected,item.approvedObjectId!,{...receipt,removalProofHash},async()=>undefined,()=>true)).rejects.toThrow('UNAVAILABLE');
 const bound={...receipt,removalProofHash:assessment.proofHash};expect(await retainWithdrawal(selected,item.approvedObjectId!,bound,async()=>undefined,()=>true)).toContain('已确认内容移除');
 const refresh=vi.fn();expect(await retainWithdrawal(selected,item.approvedObjectId!,bound,refresh,()=>false)).toBeUndefined();expect(refresh).not.toHaveBeenCalled();
});
it('retains the human assertion and exact scan proof in withdrawn history without offering new removal action',()=>{
 const html=render([{...item,status:'withdrawn',withdrawalEffect:'support',removalConfirmation:{assessment,contentRemoved:true}}]);expect(html).toContain('人已确认内容移除');expect(html).toContain(assessment.proofHash);expect(html).not.toContain('<button');
});

const codeAssessment={scanScope:'code_repository' as const,scanMode:'full_snapshot' as const,parserVersion:'codebase-memory/0.9.0' as const,collectorVersion:'0.9.0' as const,runtimeObserved:false as const,baseArtifactId:'00000000-0000-4000-8000-000000000001',artifactId:'00000000-0000-4000-8000-000000000002',baseSourceRevision:1,sourceRevision:2,baseContentHash:'a'.repeat(64),contentHash:'c'.repeat(64),baseManifestHash:'1'.repeat(64),manifestHash:'2'.repeat(64),repositoryIdentity:'repo:fixture',bindingFingerprint:'3'.repeat(64),authorizationFingerprint:'d'.repeat(64),baseExpectedCount:3,expectedCount:2,receivedCount:2,coverage:'complete' as const,completionMarker:true as const,missingObjectIds:['brain:code:'+'4'.repeat(64)],targetObjectIds:['brain:code:'+'4'.repeat(64)],proofHash:'e'.repeat(64)};
const codeMissing={...item,sourceId:'codebase:00000000-0000-4000-8000-000000000001' as const,approvedObjectId:codeAssessment.targetObjectIds[0],removalAssessment:codeAssessment};
it('renders exact controlled code absence versions, artifact manifests and semantic targets without inventing message IDs',()=>{
 let html='';expect(()=>{html=render([codeMissing]);}).not.toThrow();
 for(const expected of [codeAssessment.baseArtifactId,codeAssessment.artifactId,codeAssessment.baseManifestHash,codeAssessment.manifestHash,codeAssessment.targetObjectIds[0],'V1 → V2','仍待核实','确认内容已移除并撤回此版本支持'])expect(html).toContain(expected);
 expect(html).not.toContain('目标消息');expect(html).not.toContain('undefined');expect(html).toContain('静态代码');
});
it('retains the exact code assessment on explicit human confirmation with a distinct stable retry identity',()=>{
 const intents=new Map<string,ReviewCommand>();let confirmed:ReviewCommand|undefined;
 expect(()=>{confirmed=prepareWithdrawal(intents,workflowId,codeMissing,'withdraw_support','确认目标代码已移除',true);}).not.toThrow();
 expect(confirmed?.removalConfirmation).toEqual({assessment:codeAssessment,contentRemoved:true});expect(prepareWithdrawal(intents,workflowId,codeMissing,'withdraw_support','确认目标代码已移除',true)).toEqual(confirmed);
 expect(prepareWithdrawal(intents,workflowId,codeMissing,'withdraw_support','确认目标代码已移除').commandKey).not.toBe(confirmed?.commandKey);
});
it('binds Who withdrawal domain before computing the retry command key',()=>{
 const intents=new Map<string,ReviewCommand>();
 const brain=prepareWithdrawal(intents,workflowId,item,'withdraw_support','Synthetic review');
 const who=prepareWithdrawal(intents,workflowId,item,'withdraw_support','Synthetic review',false,'me_who');
 expect(brain.graphNamespace).toBeUndefined();expect(who.graphNamespace).toBe('me_who');
 expect(who.commandKey).not.toBe(brain.commandKey);
 expect(prepareWithdrawal(intents,workflowId,item,'withdraw_support','Synthetic review',false,'me_who')).toEqual(who);
});

const documentAssessment = {scanScope:'document_blocks',scanMode:'full_snapshot',parserVersion:'canvas-document/1.0.0',documentId:workflowId,baseArtifactId:workflowId,artifactId:'22345678-1234-4234-8234-123456789abc',baseSourceId:`canvas:artifact:${workflowId}`,currentSourceId:'canvas:artifact:22345678-1234-4234-8234-123456789abc',baseSourceRevision:1,sourceRevision:1,baseDocumentRevision:1,documentRevision:2,baseContentHash:'a'.repeat(64),contentHash:'c'.repeat(64),authorizationFingerprint:'d'.repeat(64),baseExpectedCount:2,expectedCount:1,receivedCount:1,coverage:'complete',completionMarker:true,missingBlockIds:['block-a'],targetBlockIds:['block-a'],targetObjectIds:[`document:artifact:${workflowId}:block:block-a`],proofHash:'e'.repeat(64)};

it('shows complete published document version absence as pending verification with exact artifact and document revisions',()=>{const row={...item,sourceId:documentAssessment.baseSourceId,approvedObjectId:documentAssessment.targetObjectIds[0],removalAssessment:documentAssessment} as ReviewHistoryItem;const html=render([row]);for(const text of ['完整发布文档版本','文档 V1 → V2',documentAssessment.baseArtifactId,documentAssessment.artifactId,'block-a','仍待核实'])expect(html).toContain(text);expect(html).not.toContain('扫描 undefined');expect(()=>prepareWithdrawal(new Map(),workflowId,row,'withdraw_support','确认',true)).not.toThrow();});
