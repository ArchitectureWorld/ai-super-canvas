import {test,expect} from '@playwright/test';
import type {ScopedGraphSlice,DocumentSourceEvidenceResponse} from '@ai-super-canvas/core';
import {existsSync,readFileSync,writeFileSync} from 'node:fs';
test('DOCX file → pending → explicit publication → ME review → branch → exact history',async({page})=>{
 test.setTimeout(300000);
 const origin=process.env.DOCX_FIXTURE_ORIGIN,workflow=process.env.DOCX_FIXTURE_WORKFLOW,code=process.env.DOCX_FIXTURE_CODE;
 test.skip(!origin||!workflow||!code,'Requires the existing isolated three-service manual fixture');
 const stateFile=`/tmp/canvas-docx-session-${new URL(origin!).port}.json`;
 if(existsSync(stateFile))await page.context().addCookies(JSON.parse(readFileSync(stateFile,'utf8')).cookies);
 await page.goto(origin!);
 if(!existsSync(stateFile)){const pair=await page.request.post(origin!+'/api/workbench',{headers:{origin:origin!},data:{action:'pair',code,deviceName:'DOCX 合成浏览器验收'}});expect(pair.ok()).toBe(true);writeFileSync(stateFile,JSON.stringify(await page.context().storageState()),{mode:0o600});}
 await page.goto(origin!+'/?view=projects&project='+workflow);
 // Allow the fixture's initial SSE catch-up to finish replacing the protected project view.
 await page.getByRole('button',{name:'查看并审阅差异',exact:true}).first().waitFor();
 await page.waitForTimeout(2000);
 await expect(page.getByLabel('选择 DOCX 文件')).toBeEnabled();
 await page.getByLabel('选择 DOCX 文件').setInputFiles('scripts/fixtures/docx-basic.docx');
 await expect(page.getByLabel('成果标题')).toHaveValue('DOCX 体验标题');
 const title='DOCX 体验标题 '+crypto.randomUUID().slice(0,8);await page.getByLabel('成果标题').fill(title);
 const document=JSON.parse(await page.getByLabel('结构化文稿 JSON').inputValue());expect(document.blocks[2].rows).toEqual([['项目','值'],['测试','42']]);
 await page.getByRole('button',{name:'保存待审成果',exact:true}).click();
 const card=page.locator('article[data-proposal-id]').filter({has:page.getByRole('heading',{name:title,exact:true})});
 await expect(card).toHaveAttribute('data-proposal-status','pending');
 await card.getByRole('button',{name:'查看并审阅差异',exact:true}).click();
 await page.getByRole('button',{name:'明确确认并写入新主干版本',exact:true}).click();
 await expect(card).toHaveAttribute('data-proposal-status','accepted');console.log('DOCX: explicit publication accepted');
 const artifact=await card.getAttribute('data-artifact-id'),hash=await card.getAttribute('data-artifact-hash');
 await card.getByRole('button',{name:'导入文稿结构',exact:true}).click();
 await expect(card.getByTestId('document-import-completed')).toBeVisible();console.log('DOCX: ME import durably completed');
 await card.locator('[data-document-block-id="docx-body-2"]').getByRole('button',{name:'查看版本来源',exact:true}).click();
 await expect(card.getByTestId('structured-document-evidence')).toContainText('DOCX 精确历史正文 🚀');
 await expect(card.getByTestId('structured-document-evidence')).toContainText(hash!);
 await card.locator('[data-document-block-id="docx-body-2"]').getByRole('button',{name:'从此版本片段建分支',exact:true}).click();
 // A source read uses exact native artifact coordinates; never substitutes a current version.
 const call=async<T>(body:unknown)=>{let result:unknown;await expect.poll(async()=>{const response=await page.request.post(origin!+'/api/workbench',{headers:{origin:origin!},data:body});if(response.ok()){result=await response.json();return 200;}return response.status();},{timeout:30000,intervals:[500,1000]}).toBe(200);return result as T;};
 const graph=await call<ScopedGraphSlice>({action:'graph',workflowId:workflow});
 const sourceId='canvas:artifact:'+artifact,candidates=graph.candidates.filter(candidate=>candidate.sourceId===sourceId).sort((a,b)=>{const priority=(type:unknown)=>type==='DocumentVersion'?0:type==='DocumentBlock'?1:2;return priority(a.payload.type)-priority(b.payload.type);});
 expect(candidates.length).toBe(1+2*document.blocks.length);console.log('DOCX: branch and exact source read; 7 candidates');
 await page.getByRole('button',{name:'回看GraphSlice',exact:true}).click();
 await page.getByLabel('审核理由').fill('合成 DOCX 结构审核路径验收，不验证主张');
 for(const candidate of candidates){await page.locator(`article.review-candidate[data-change-id="${candidate.changeId}"]`).getByRole('button',{name:'批准知识候选',exact:true}).click();await expect(page.locator(`article.review-candidate[data-change-id="${candidate.changeId}"]`)).toHaveCount(0);await expect(page.locator(`[data-change-id="${candidate.changeId}"][data-review-status="approved"]`)).toBeVisible();console.log('DOCX: UI approved '+String(candidate.payload.type));}

 const reviewed=await call<ScopedGraphSlice>({action:'graph',workflowId:workflow});expect(reviewed.documentStructure!.nodes.length).toBeGreaterThan(0);
 expect(reviewed.reviewHistory.filter((item:{sourceId:string;status:string})=>item.sourceId===sourceId&&item.status==='approved')).toHaveLength(candidates.length);
 const object=reviewed.documentStructure!.nodes.find((node:{source_refs:Array<{source_anchor:{type:string;value:{artifact_id:string;block_id:string}}}>})=>node.source_refs.some(ref=>ref.source_anchor.type==='document_structure'&&ref.source_anchor.value.artifact_id===artifact&&ref.source_anchor.value.block_id==='docx-body-2'));
 expect(object).toBeDefined();const anchor=object.source_refs.find((ref:{source_anchor:{type:string;value:{artifact_id:string}}})=>ref.source_anchor.type==='document_structure'&&ref.source_anchor.value.artifact_id===artifact).source_anchor;
 const evidence=await call<DocumentSourceEvidenceResponse>({action:'document-evidence',protocolVersion:1,anchor});expect(evidence.snapshot.artifactHash).toBe(hash);expect(evidence.selectedBlock!.text).toBe('DOCX 精确历史正文 🚀');expect(evidence.selectedBlock!.raw).toContain('DOCX 精确历史正文');
 await page.reload();await expect(page.getByRole('heading',{name:title,exact:true})).toBeVisible();
 await card.locator('[data-document-block-id="docx-body-2"]').getByRole('button',{name:'查看版本来源',exact:true}).click();await expect(card.getByTestId('structured-document-evidence')).toContainText(hash!);
 writeFileSync('/tmp/docx-flow-evidence.json',JSON.stringify({workflow,artifact,hash,documentId:document.documentId,candidateCount:candidates.length,reviewedCount:reviewed.reviewHistory.filter((item:{sourceId:string;status:string})=>item.sourceId===sourceId&&item.status==='approved').length,exactText:evidence.selectedBlock!.text,sourceBlockXml:evidence.selectedBlock!.raw,complete:true},null,2));
 await page.screenshot({path:'/tmp/docx-complete-flow.png',fullPage:true});
});
