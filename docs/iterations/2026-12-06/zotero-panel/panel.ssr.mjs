import assert from 'node:assert/strict';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {build} from 'esbuild';
import {join} from 'node:path';
import {unlinkSync} from 'node:fs';
const compiled=join(process.cwd(),'.panel-test-'+process.pid+'.mjs');
await build({entryPoints:['ResearchZoteroPanel.tsx'],outfile:compiled,format:'esm',platform:'node',logLevel:'silent',jsx:'automatic'});
try{
 const {ResearchZoteroPanel}=await import(compiled);
 const show=(enabled,fixture)=>renderToStaticMarkup(React.createElement(ResearchZoteroPanel,{scopeKey:'synthetic-scope',enabled,fixture,read:async()=>{throw Error('No requests on render');},isCurrent:()=>true}));
 const blocked=show(false,false);
 assert.match(blocked,/Zotero 尚未接入/);
 assert.doesNotMatch(blocked,/<form|仅模拟文献|data:|https?:/);
 const preview=show(true,true);
 assert.match(preview,/验收预览 · 仅模拟文献/);
 assert.match(preview,/不会导入或分享给项目成员/);
 assert.match(preview,/<input[^>]+type="search"/);
 assert.match(preview,/<button disabled="">搜索/);
 console.log('2 SSR states verified: disconnected and tagged simulated preview. No network or actual data.');
}finally{unlinkSync(compiled);}
