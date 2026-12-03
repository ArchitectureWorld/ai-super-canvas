import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {expect,it} from 'vitest';
import {projectOverviewRequestSchema,projectOverviewResponseSchema} from '../packages/core/src/index';
import {projectOverviewRequestSchema as runtimeRequest,projectOverviewResponseSchema as runtimeResponse} from '../packages/core/src/integrations/family-vendor/projectOverview.js';

it('binds the additive producer snapshot and generated ESM bytes to the vendor manifest',()=>{
 const manifest=JSON.parse(readFileSync(new URL('../packages/core/src/integrations/family-vendor/manifest.json',import.meta.url),'utf8'));
 expect(manifest.producer).toBe('ArchitectureWorld/family-ai-platform');expect(manifest.uncommittedProducer).toBe(false);expect(manifest.baseCommit).toMatch(/^[a-f0-9]{40}$/);
 for(const [name,digest] of Object.entries({...manifest.files,...manifest.generatedFiles})){
  const bytes=readFileSync(new URL(`../packages/core/src/integrations/family-vendor/${name}`,import.meta.url));
  expect(createHash('sha256').update(bytes).digest('hex')).toBe(digest);
 }
 expect(manifest.files['projectOverview.ts']).toBe('b55e3a46ad387b25a62780527a5b1d8459c069da4a5ee33aa96afc03774b5719');
});
it('core exports and generated runtime agree on unknown metadata and reject client identity',()=>{
 const request={action:'project-overview'};expect(projectOverviewRequestSchema.parse(request)).toEqual(runtimeRequest.parse(request));
 expect(projectOverviewRequestSchema.safeParse({...request,personRef:'person:foreign'}).success).toBe(false);
 const response={protocolVersion:1,scope:{familyRef:'family:fixture',personRef:'person:fixture'},container:{kind:'display_workspace',label:'当前可见工作区',semantics:'presentation_only'},projectSizing:'equal',visibleProjectCount:0,projects:[],edges:[]};
 expect(projectOverviewResponseSchema.parse(response)).toEqual(runtimeResponse.parse(response));
 expect(projectOverviewResponseSchema.safeParse({...response,visibleProjectCount:1}).success).toBe(false);
});
