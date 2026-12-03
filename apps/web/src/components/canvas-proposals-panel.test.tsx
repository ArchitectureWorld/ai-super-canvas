import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {expect,it} from 'vitest';
import type {WorkbenchProject} from '@ai-super-canvas/db';
import {CanvasProposalsPanel} from './canvas-proposals-panel';
it('preserves the ordinary native form and freezes inputs while exposing optional structured mode',()=>{const project={id:'project',trunkRevisionId:'trunk',trunkText:'',blocks:[{title:'Session',messages:[{id:'message',role:'assistant',text:'completed response'}]}]} as WorkbenchProject;const props={project,busy:true,api:async<T,>()=>({proposals:[]} as T),execute:()=>{},command:async()=>({commandKey:'key',confirmed:()=>{}}),refresh:async()=>{}};const html=renderToStaticMarkup(<CanvasProposalsPanel {...props}/>);for(const label of ['成果来源消息','成果标题','成果正文','结构化文稿','保存待审成果'])expect(html).toContain(label);expect(html).not.toContain('aria-label="结构化文稿 JSON"');expect(html).toContain('disabled=""');expect(html).toContain('外化与版本确认不证明论文结论');});
