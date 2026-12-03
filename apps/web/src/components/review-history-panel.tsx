import React from 'react';
import {reviewCommandSchema,reviewReceiptSchema,type ScopedGraphSlice,type ReviewCommand} from '@ai-super-canvas/core';
export type ReviewHistoryItem=ScopedGraphSlice['reviewHistory'][number];
export type WithdrawalDecision='withdraw_support'|'withdraw';
interface Props {history:ReviewHistoryItem[];busy:boolean;reason:string;onWithdraw:(item:ReviewHistoryItem,decision:WithdrawalDecision,confirmedRemoval?:boolean)=>void}
function canWithdraw(item:ReviewHistoryItem):item is Extract<ReviewHistoryItem,{status:'approved'}>&{expectedPayloadHash:string;approvedObjectId:string}{return item.status==='approved'&&!!item.expectedPayloadHash&&!!item.approvedObjectId;}
function identityHistory(item:ReviewHistoryItem){return item.sourceId.startsWith('codebase:')&&item.changeId.startsWith('candidate:code-identity:');}
function historyStatus(item:ReviewHistoryItem){return item.status==='withdrawn'?(item.withdrawalEffect==='support'?'此版本支持已撤回':'对象已明确否定'):item.status;}
function removalDetails(assessment:NonNullable<Extract<ReviewHistoryItem,{status:'approved'}>['removalAssessment']>):string {
 if(assessment.scanScope==='document_blocks')return `文档 V${assessment.baseDocumentRevision} → V${assessment.documentRevision} · Artifact ${assessment.baseArtifactId} → ${assessment.artifactId} · 目标区块 ${assessment.targetBlockIds.join('、')} · 对象 ${assessment.targetObjectIds.join('、')}`;
 if(assessment.scanScope==='code_repository')return `V${assessment.baseSourceRevision} → V${assessment.sourceRevision} · Artifact ${assessment.baseArtifactId} → ${assessment.artifactId} · manifest SHA256 ${assessment.baseManifestHash} → ${assessment.manifestHash} · 稳定代码目标 ${assessment.targetObjectIds.join('、')} · 受控仓库 ${assessment.repositoryIdentity}`;
 return `V${assessment.baseSourceRevision} → V${assessment.sourceRevision} · 扫描 ${assessment.baseScanId} → ${assessment.scanId} · 目标消息 ${assessment.targetMessageIds.join('、')}`;
}
export function ReviewHistoryPanel({history,busy,reason,onWithdraw}:Props){
 return React.createElement(React.Fragment,null,React.createElement('h3',null,'审核历史'),history.map(item=>React.createElement('article',{key:`${item.changeId}:${item.status}`,'data-change-id':item.changeId,'data-review-status':item.status},
  React.createElement('p',null,`${item.changeId} · ${historyStatus(item)} · 图谱版本${item.graphRevision??'未记录'}`),
  React.createElement('small',null,`来源 ${item.sourceId} · V${item.sourceRevision} · ${item.sourceHash}${item.status!=='rejected'&&item.approvedObjectId?` · 对象 ${item.approvedObjectId}`:''}`),
  item.status==='approved'&&item.removalAssessment?React.createElement('p',{'data-removal-proof':item.removalAssessment.proofHash},`${item.removalAssessment.scanScope==='document_blocks'?'本次完整发布文档版本未找到以下区块':'本次完整扫描未找到以下'}${item.removalAssessment.scanScope==='code_repository'?'静态代码对象':item.removalAssessment.scanScope==='document_blocks'?'':'内容'}，仍待核实；${removalDetails(item.removalAssessment)} · 证明 ${item.removalAssessment.proofHash}。明确确认内容已移除后，仅撤回此来源版本的支持，保留其他来源与历史。`):null,
  item.status==='withdrawn'&&item.removalConfirmation?React.createElement('p',{'data-removal-proof':item.removalConfirmation.assessment.proofHash},`人已确认内容移除 · 仅此来源版本支持已撤回 · ${removalDetails(item.removalConfirmation.assessment)} · 证明 ${item.removalConfirmation.assessment.proofHash}`):null,
  item.status==='approved'?React.createElement(React.Fragment,null,
   !canWithdraw(item)?React.createElement('p',null,'历史记录缺少审核绑定信息，无法绑定此版本；请重新读取来源。'):null,
   item.removalAssessment?React.createElement('button',{type:'button',disabled:busy||!reason.trim()||!canWithdraw(item),onClick:()=>onWithdraw(item,'withdraw_support',true)},'确认内容已移除并撤回此版本支持'):null,
   (identityHistory(item)?['withdraw_support'] as const:['withdraw_support','withdraw'] as const).map(decision=>React.createElement('button',{key:decision,type:'button',disabled:busy||!reason.trim()||!canWithdraw(item),onClick:()=>onWithdraw(item,decision)},decision==='withdraw_support'?(identityHistory(item)?'撤回身份确认支持':'撤回此版本支持'):'明确否定此对象'))):null)));
}
export function prepareWithdrawal(intents:Map<string,ReviewCommand>,workflowId:string,item:ReviewHistoryItem,decision:WithdrawalDecision,reason:string,confirmedRemoval=false,graphNamespace?:'me_brain'|'me_who'):ReviewCommand {
 if(identityHistory(item)&&decision==='withdraw')throw new Error('INVALID_REQUEST');
 if(!canWithdraw(item)||!reason.trim())throw new Error('INVALID_REQUEST');
 if(confirmedRemoval&&(decision!=='withdraw_support'||!item.removalAssessment))throw new Error('INVALID_REQUEST');
 const payload={protocolVersion:1 as const,workflowId,...(graphNamespace?{graphNamespace}:{}),sourceId:item.sourceId,sourceRevision:item.sourceRevision,sourceHash:item.sourceHash,changeId:item.changeId,expectedPayloadHash:item.expectedPayloadHash!,decision,reason:reason.trim(),...(confirmedRemoval?{removalConfirmation:{assessment:item.removalAssessment!,contentRemoved:true as const}}:{})};
 const key=JSON.stringify(payload);let command=intents.get(key);
 if(!command){command=reviewCommandSchema.parse({...payload,commandKey:crypto.randomUUID()});intents.set(key,command);}
 return command;
}
export async function retainWithdrawal(command:ReviewCommand,objectId:string,receipt:unknown,refresh:()=>Promise<unknown>,current:()=>boolean):Promise<string|undefined>{
 if(!current())return undefined;
 const parsed=reviewReceiptSchema.safeParse(receipt);
 if(!parsed.success)throw new Error('UNAVAILABLE');
 const value=parsed.data;
 if(value.status!=='withdrawn'||value.changeId!==command.changeId||value.payloadHash!==command.expectedPayloadHash||value.approvedObjectId!==objectId||
  (command.decision==='withdraw_support'?value.withdrawalEffect!=='support':command.decision!=='withdraw'||value.withdrawalEffect==='support'))throw new Error('UNAVAILABLE');
 if(command.removalConfirmation&&(!('removalProofHash' in value)||value.removalProofHash!==command.removalConfirmation.assessment.proofHash))throw new Error('UNAVAILABLE');
 await refresh();if(!current())return undefined;
 const effect=value.withdrawalEffect==='support'?'此版本支持已撤回':'对象已明确否定';
 return `${command.removalConfirmation?'已确认内容移除；':''}${effect}；持久回执图谱版本 ${value.graphRevision} · 来源 ${command.sourceId} · V${command.sourceRevision} · ${command.changeId}。当前事实以在线刷新图谱为准。`;
}
