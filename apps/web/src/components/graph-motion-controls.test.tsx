import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {it,expect} from 'vitest';
import {GraphExplorer} from './graph-explorer';
import type {ScopedGraphSlice} from '@ai-super-canvas/core';
const graph={workflowId:'work',graphRevision:8,sourceWatermarks:[],graphSlice:{nodes:[{id:'n',type:'Task',label:'真实任务',source_refs:[],authority:'human_confirmed',confirmation_status:'human_confirmed'}],edges:[]}} as unknown as ScopedGraphSlice;
it('exposes pause/reduced/speed and adjustable tilt/glow while explicitly labeling geometry/container as display only',()=>{const html=renderToStaticMarkup(React.createElement(GraphExplorer,{graph,resolve:async()=>undefined,onCurrentMessage:()=>{}}));for(const label of ['暂停动态','减少动态','动态速度','展示倾角','光晕强度','展示疏密','几何与容器仅用于展示','初值可调'])expect(html).toContain(label);expect(html).toContain('真实任务');expect(html).not.toContain('marker-end');expect(html).not.toContain('项目父子事实');});
