import {expect,it} from 'vitest';
import {lightFieldPoints} from './universe-light-field';
it('keeps decorative particles deterministic, bounded and separate from project facts',()=>{const points=lightFieldPoints();expect(points.length).toBeLessThanOrEqual(2600);expect(points).toEqual(lightFieldPoints());expect(points.every(p=>p.position.every(Number.isFinite))).toBe(true);expect(new Set(points.map(p=>p.layer)).size).toBeGreaterThan(3);expect(points.every(p=>!('workflowId' in p)&&!('source' in p)&&!('target' in p))).toBe(true);expect(points.some(p=>Math.abs(p.position[2])>100)).toBe(true);});
import {vi} from 'vitest';
import {UniverseLightField} from './universe-light-field';
import type {MotionMesh,MotionScene} from './graph-motion-mesh';
it('rolls back a partial allocation and restores the scene hook when construction fails',()=>{
 const before=()=>{},disposed=vi.fn();const scene={onBeforeRender:before,add:vi.fn(),remove:vi.fn()};
 const owned={dispose:disposed,parameters:{widthSegments:4,heightSegments:3},getAttribute:()=>{throw Error('partial field allocation');}};
 const root={geometry:{clone:()=>owned}} as unknown as MotionMesh;
 expect(()=>new UniverseLightField(root,scene as unknown as MotionScene)).toThrow('partial field allocation');
 expect(disposed).toHaveBeenCalledOnce();expect(scene.onBeforeRender).toBe(before);
});
it('forms a legible bounded three-dimensional light surface rather than sparse isolated specks',()=>{const points=lightFieldPoints();expect(points.length).toBeGreaterThan(1500);expect(points.length).toBeLessThanOrEqual(2600);expect(points.filter(p=>p.layer===0).length).toBeGreaterThan(150);});
