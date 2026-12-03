import {test,expect} from '@playwright/test';
import {existsSync,readFileSync,writeFileSync} from 'node:fs';
import {collapsedGraph,combinedGraph} from '../apps/web/src/components/graph-view-model';
import type {ScopedGraphSlice} from '@ai-super-canvas/core';
test('native directory collection → UI review → folded cross relation → 2D/3D → exact endpoint evidence',async({page})=>{
 test.setTimeout(600000);
 const log=process.env.GRAPH_FIXTURE_LOG;test.skip(!log,'Requires isolated --single-repository manual fixture');
 const ready=readFileSync(log!,'utf8').trim().split('\n').map(line=>JSON.parse(line)).find(value=>value.event==='ready');
 const origin=ready.origin,workflow=ready.demo.workflowId,sourceId=ready.demo.codeSourceId;
 const session=process.env.GRAPH_SESSION??`/tmp/canvas-graph-session-${new URL(origin).port}.json`;
 if(existsSync(session))await page.context().addCookies(JSON.parse(readFileSync(session,'utf8')).cookies);
 else{await page.goto(origin);const paired=await page.request.post(origin+'/api/workbench',{headers:{origin},data:{action:'pair',code:ready.pairingCode,deviceName:'图谱合成端到端浏览器'}});expect(paired.ok()).toBe(true);writeFileSync(session,JSON.stringify(await page.context().storageState()),{mode:0o600});}
 const call=async<T>(body:unknown)=>{const response=await page.request.post(origin+'/api/workbench',{headers:{origin},data:body});expect(response.ok(),await response.text()).toBe(true);return await response.json() as T;};
 // Pair the independent member before long UI reviews: pairing codes are short lived.
 const foreignContext=await page.context().browser()!.newContext();
 const other=await foreignContext.newPage();const manifest=JSON.parse(readFileSync(ready.demoManifest,'utf8'));
 const paired=await other.request.post(origin+'/api/workbench',{headers:{origin},data:{action:'pair',code:manifest.foreignPairingCode,deviceName:'图谱隔离成员权限验收'}});expect(paired.ok()).toBe(true);
 try{
 let graph=await call<ScopedGraphSlice>({action:'graph',workflowId:workflow});
 // Review only actual captured files/folders/symbols plus their explicit relationships.
 // Builtins and unrelated candidates remain pending. Default: every approval uses the UI.
 // Optional repeat setup uses the normal review API; the final approval still uses the UI.
 const nodes=graph.candidates.filter(c=>'label' in c.payload&&c.payload.properties.path!=='<python-builtins>');
 const ids=new Set(nodes.map(c=>c.payload.id));
 const edges=graph.candidates.filter(c=>'from_id' in c.payload&&ids.has(c.payload.from_id)&&ids.has(c.payload.to_id)&&['CODE_CONTAINS','STATIC_REFERENCES'].includes(c.payload.type));
 await page.goto(origin+'/?view=projects&project='+workflow);await page.getByRole('button',{name:'回看GraphSlice',exact:true}).click();await page.getByLabel('审核理由').fill('合成目录/静态引用端到端审核；非运行事实');
 let uiReviews=0;const reviews=[...nodes,...edges];
 for(const [index,c] of reviews.entries()){
  if(process.env.GRAPH_REVIEW_SETUP==='api'&&index<reviews.length-1){await call({action:'review',command:{protocolVersion:1,workflowId:workflow,sourceId:c.sourceId,sourceRevision:c.sourceRevision,sourceHash:c.sourceHash,changeId:c.changeId,expectedPayloadHash:c.expectedPayloadHash,commandKey:crypto.randomUUID(),decision:'approve',reason:'合成图谱前置审核；正常接口，无运行事实'}});continue;}
  if(process.env.GRAPH_REVIEW_SETUP==='api'){await page.getByRole('button',{name:'回看GraphSlice',exact:true}).click();await page.getByLabel('审核理由').fill('合成静态关系最终界面审核');}
  const card=page.locator(`article.review-candidate[data-change-id="${c.changeId}"]`);await card.getByRole('button',{name:'批准知识候选',exact:true}).click();await expect(card).toHaveCount(0);uiReviews++;console.log('UI reviewed '+c.payload.type);}
 graph=await call<ScopedGraphSlice>({action:'graph',workflowId:workflow});
 const data=combinedGraph(graph),folder=(path:string)=>data.nodes.find(n=>n.properties.native_kind==='Folder'&&n.properties.path===path)!;
 const client=folder('client'),server=folder('server'),deep=folder('server/deep');expect(client&&server&&deep).toBeTruthy();
 const relation=data.edges.find(e=>e.type==='STATIC_REFERENCES')!;expect(relation).toBeTruthy();
 const projection=collapsedGraph(data,new Set([client.id,server.id,deep.id]));const projected=projection.data.edges.find(e=>e.id===relation.id)!;
 expect(projected).toMatchObject({from_id:relation.from_id,to_id:relation.to_id,displayFromId:client.id,displayToId:server.id});expect(projected.source_refs).toEqual(relation.source_refs);
 const explorer=page.getByRole('region',{name:'项目图谱与代码建议浏览'});
 await explorer.getByRole('button',{name:'二维 2D',exact:true}).click();
 for(const id of [deep.id,client.id,server.id])await explorer.locator(`[data-collapse-group-id="${id}"]`).click();
 await expect(explorer.locator(`[data-select-node-id="${relation.from_id}"]`)).toHaveCount(0);await expect(explorer.locator(`[data-select-node-id="${relation.to_id}"]`)).toHaveCount(0);
 const line=explorer.locator(`[data-graph-edge-id="${relation.id}"]`);await expect(line).toBeVisible();await line.click();await expect(explorer.locator(`[data-select-edge-id="${relation.id}"]`)).toHaveAttribute('aria-pressed','true');
 const detail=explorer.getByRole('region',{name:'关系内部节点定位'});await expect(detail).toContainText(relation.from_id);await expect(detail).toContainText(relation.to_id);
 const facts=explorer.getByTestId('graph-facts');await facts.getByRole('button',{name:'查看该版本代码证据',exact:true}).first().click();
 const evidence=facts.getByTestId('historical-code-evidence');const ref=relation.source_refs.find(r=>r.source_anchor.type==='code_structure')!;const anchor=ref.source_anchor.value;
 await expect(evidence.getByTestId('code-evidence-snapshot-hash')).toHaveText(anchor.snapshot_hash);await expect(evidence.getByTestId('code-evidence-fragment-hash')).toHaveText(anchor.fragment_hash);await expect(evidence.getByLabel('不可变代码捕获文件文本')).toHaveValue('from server.app import run as right\nvalue = right\n');
 await explorer.getByRole('button',{name:'三维 3D',exact:true}).click();await expect(explorer).toHaveAttribute('data-graph-mode','3d');await expect(explorer.locator('.graph-3d canvas')).toBeVisible();await expect(explorer.locator(`[data-select-edge-id="${relation.id}"]`)).toHaveAttribute('aria-pressed','true');await expect(explorer.locator(`[data-collapse-group-id="${client.id}"]`)).toHaveAttribute('data-collapsed','true');
 await detail.locator(`[data-reveal-endpoint-id="${relation.to_id}"]`).click();await expect(explorer.locator(`[data-select-node-id="${relation.to_id}"]`)).toHaveAttribute('aria-pressed','true');await expect(explorer.locator(`[data-collapse-group-id="${server.id}"]`)).toHaveAttribute('data-collapsed','false');await expect(explorer.locator(`[data-collapse-group-id="${client.id}"]`)).toHaveAttribute('data-collapsed','true');await expect(explorer.locator(`[data-collapse-group-id="${deep.id}"]`)).toHaveAttribute('data-collapsed','true');
 await facts.getByRole('button',{name:'查看该版本代码证据',exact:true}).first().click();await expect(evidence.getByLabel('不可变代码捕获文件文本')).toHaveValue('def run():\n    return 2\n');await expect(evidence.getByTestId('code-evidence-snapshot-hash')).toHaveText(anchor.snapshot_hash);
 await explorer.getByRole('button',{name:'二维 2D',exact:true}).click();await expect(explorer.locator(`[data-graph-node-id="${relation.to_id}"]`)).toHaveAttribute('aria-pressed','true');
 // Type filtering never reintroduces a hidden Folder or creates a source object.
 await explorer.getByLabel('关系类型筛选').selectOption('STATIC_REFERENCES');await expect(explorer.getByRole('region',{name:'已确认包含关系组团'})).toHaveCount(0);await expect(explorer.locator(`[data-select-node-id="${client.id}"]`)).toHaveCount(0);await explorer.getByLabel('关系类型筛选').selectOption('');
 await explorer.getByRole('button',{name:'展开全部组团',exact:true}).click();await expect(explorer.locator('[data-collapsed="true"]')).toHaveCount(0);
 const denied=await other.request.post(origin+'/api/workbench',{headers:{origin},data:{action:'graph',workflowId:workflow}});expect(denied.status()).toBe(403);expect(await denied.text()).not.toContain(relation.id);
 const before=JSON.stringify(data);await page.reload();await page.getByRole('button',{name:'回看GraphSlice',exact:true}).click();const after=await call<ScopedGraphSlice>({action:'graph',workflowId:workflow});expect(JSON.stringify(combinedGraph(after))).toBe(before);

 await explorer.screenshot({path:'/tmp/graph-collapse-complete.png'});writeFileSync('/tmp/graph-collapse-evidence.json',JSON.stringify({workflow,sourceId,reviewCount:after.reviewHistory.filter(item=>item.sourceId===sourceId&&item.status==='approved').length,uiReviewCount:uiReviews,setupMode:process.env.GRAPH_REVIEW_SETUP??'ui',pendingUnrelated:after.candidates.length,relationId:relation.id,fromId:relation.from_id,toId:relation.to_id,displayFromId:client.id,displayToId:server.id,sourceHash:anchor.snapshot_hash,fragmentHash:anchor.fragment_hash,graphRevision:after.graphRevision,twoD:true,webglThreeD:true,selectionShared:true,nestedPreserved:true,exactEvidence:true,filterScoped:true,foreignMemberDenied:true,reloadFactsUnchanged:true},null,2));
 }finally{await foreignContext.close();}
});
