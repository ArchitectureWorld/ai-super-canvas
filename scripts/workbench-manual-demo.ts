import {randomUUID} from 'node:crypto';
import {mkdir,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {structuredDocumentSchema,renderStructuredDocument} from '../packages/core/src/index';
export type DemoReply={workflowId?:string;rootSessionId?:string;trunkRevisionId?:string;trunkText?:string;runId?:string;status?:string;sessionId?:string;id?:string;blocks?:Array<{id:string;runtime?:string;messages:Array<{id:string;role:string;text:string}>}>};
export type DemoPost=(input:Record<string,unknown>)=>Promise<DemoReply>;
export async function prepareManualDemo(post:DemoPost){
 const {workflowId}=await post({action:'create',commandKey:randomUUID(),title:'完整演示 · 合成文稿与Python代码（全部待审）',goal:'合成演示目标：讨论订单接口，检查静态代码关联，整理结构文稿。所有候选待用户审核；非真实模型、非运行事实。'});
 if(!workflowId)throw new Error('Demo project missing');
 const prepared=await post({action:'prepare-test-session',workflowId,commandKey:randomUUID()});
 const initial=await post({action:'open',workflowId});const mainSessionId=prepared.sessionId;if(!mainSessionId||!initial.blocks?.some(block=>block.id===mainSessionId&&block.runtime==='configured'))throw new Error('Demo configured root missing');
 const {runId}=await post({action:'run',workflowId,sessionId:mainSessionId,commandKey:randomUUID(),text:'决定采用订单接口复核。任务：核对订单返回。所有内容是合成、未经实证，所有候选仍待用户审核。'});if(!runId)throw new Error('Demo run missing');
 const deadline=Date.now()+25000;
 for(;;){const run=await post({action:'run-status',workflowId,sessionId:mainSessionId,runId});if(run.status==='succeeded')break;if(['failed','cancelled'].includes(run.status??''))throw new Error('Demo run failed');if(Date.now()>deadline)throw new Error('Demo run timeout');await new Promise(resolve=>setTimeout(resolve,100));}
 const project=await post({action:'open',workflowId});const source=project.blocks?.find(block=>block.id===mainSessionId)?.messages.find(message=>message.role==='assistant');if(!source||!project.trunkText||!project.trunkRevisionId)throw new Error('Demo source missing');
 const quote=Array.from(project.trunkText).slice(0,12).join('');
 const branch=await post({action:'branch',workflowId,commandKey:randomUUID(),sourceRevisionId:project.trunkRevisionId,start:0,end:Array.from(quote).length,exact:quote,title:'分支 · 文稿核查（合成、待审）'});
 const document=structuredDocumentSchema.parse({namespace:'canvas.structured-document',schema_version:1,documentId:randomUUID(),documentRevision:1,previousArtifactId:null,blocks:[
 {id:'intro',type:'text',page:1,raw:'合成订单接口研究：尚未执行实验。',text:'合成订单接口研究：尚未执行实验。',references:[]},
 {id:'figure',type:'figure',page:1,raw:'<svg xmlns="http://www.w3.org/2000/svg" width="120" height="60"><path d="M10 50L100 10" stroke="blue"/></svg>',svg:'<svg xmlns="http://www.w3.org/2000/svg" width="120" height="60"><path d="M10 50L100 10" stroke="blue"/></svg>',caption:'合成草图，非测量数据',references:[]},
 {id:'table',type:'table',page:1,raw:'样例 | 数量\n订单 | 0',headers:['样例','数量'],rows:[['订单','0']],units:[null,null],references:[]},
 {id:'formula',type:'formula',page:2,raw:'n = 0',expression:'n = 0',symbols:[{symbol:'n',meaning:'合成订单数量',unit:null}],references:['table']},
 {id:'claim',type:'claim',page:2,raw:'合成权利要求：一种订单处理方法（未经验证）。',claimNumber:'1',text:'合成权利要求：一种订单处理方法（未经验证）。',verification:'unverified',references:[]},
 {id:'unknown',type:'unknown',page:null,raw:'[附件未提供]',reason:'合成演示未提供实验附件',references:[]}]});
 const proposal=await post({action:'proposal-create',workflowId,sourceMessageId:source.id,baseRevisionId:project.trunkRevisionId,title:'合成结构文稿 · 待用户审核',text:renderStructuredDocument(document),structuredDocument:document,commandKey:randomUUID()});
 if(proposal.status!=='pending'||!proposal.id)throw new Error('Demo proposal must remain pending');
 return {workflowId,mainSessionId,branchSessionId:branch.sessionId,pendingProposalId:proposal.id,proposalId:proposal.id,humanReview:'pending' as const,realAgentVerified:false,structuredDocument:document};
}
export async function finishManualDemo(post:DemoPost,demo:{workflowId:string},codeSourceId:string){return post({action:'code-import',workflowId:demo.workflowId,sourceId:codeSourceId,commandKey:randomUUID()});}
export async function writeDemoRepository(root:string){
 await mkdir(join(root,'client'),{recursive:true,mode:0o700});await mkdir(join(root,'server'),{recursive:true,mode:0o700});
 await writeFile(join(root,'client/client.py'),"import requests\ndef normalize_orders(response):\n    return {'orders': []}\ndef load_orders():\n    response = requests.get('/api/orders')\n    return normalize_orders(response)\n",{mode:0o600});
 await writeFile(join(root,'server/app.py'),"from flask import Flask\napp = Flask(__name__)\ndef make_orders():\n    return {'orders': []}\n@app.route('/api/orders', methods=['GET'])\ndef get_orders():\n    return make_orders()\n",{mode:0o600});
}
