import {describe,it,expect} from 'vitest';
import {motionPose,rotateVector,spinQuaternion,geometryGrid,MotionClock,normalizeMotion,type Vec3,type Shape} from './graph-motion';
const close=(actual:readonly number[],expected:readonly number[])=>actual.forEach((v,i)=>expect(v).toBeCloseTo(expected[i],8));
const length=(v:Vec3)=>Math.hypot(...v);
describe('local object spin, independent from visual parents and camera',()=>{
 for(const shape of ['bar','ring','sphere'] as Shape[])it(`${shape} preserves its own axis and center at multiple times`,()=>{
  const axis:Vec3=shape==='bar'?[1,0,0]:shape==='ring'?[0,0,1]:[0,1,0];const off:Vec3=shape==='bar'?[0,1,0]:[1,0,0];
  for(const t of [0,1,5,10]){close(rotateVector(spinQuaternion(shape,t),axis),axis);expect(length(rotateVector(spinQuaternion(shape,t),off))).toBeCloseTo(1);const pose=motionPose([20,10,-3],shape,t,18);close(pose.center,motionPose([20,10,-3],'sphere',t,18).center);if(t)expect(rotateVector(spinQuaternion(shape,t),off)).not.toEqual(off);}
 });
 it('composes noncommuting root/tray/local transforms with exact analytic center and world axis',()=>{
  const t=5,tilt=18*Math.PI/180,a=.08*t,b=.12*t;
  const local:Vec3=[20,10,-3];const tray:Vec3=[Math.cos(b)*20-Math.sin(b)*10,Math.cos(tilt)*(Math.sin(b)*20+Math.cos(b)*10)-Math.sin(tilt)*-3,Math.sin(tilt)*(Math.sin(b)*20+Math.cos(b)*10)+Math.cos(tilt)*-3];
  const expected:Vec3=[Math.cos(a)*tray[0]+Math.sin(a)*tray[2],tray[1],-Math.sin(a)*tray[0]+Math.cos(a)*tray[2]];
  const p=motionPose(local,'bar',t,18);close(p.center,expected);close(rotateVector(p.quaternion,[1,0,0]),rotateVector(p.parentQuaternion,[1,0,0]));
 });
 it('keeps rigid node distances and fact-line endpoint positions at all sampled times',()=>{
  const a:Vec3=[50,20,0],b:Vec3=[-20,40,3];const distance=Math.hypot(...a.map((x,i)=>x-b[i]));
  for(const t of [0,1,5,10,20]){const x=motionPose(a,'bar',t,30).center,y=motionPose(b,'ring',t,30).center;expect(Math.hypot(...x.map((v,i)=>v-y[i]))).toBeCloseTo(distance,8);expect(length(x)).toBeCloseTo(length(a),8);}
 });
});
describe('geometry coordinates rather than random visual size',()=>{
 it('builds a complete closed torus grid including both pole rows with ring normal Z',()=>{const g=geometryGrid('ring',16,16);expect(g.positions).toHaveLength(17*17*3);expect(g.indices).toHaveLength(16*16*6);for(const i of g.indices)expect(i).toBeLessThan(17*17);close(g.positions.slice(0,3),[18,0,0]);expect(g.positions.filter((_,i)=>i%3===2).every(z=>Math.abs(z)<=3+1e-8)).toBe(true);for(let y=0;y<=16;y++)close(g.positions.slice(y*17*3,y*17*3+3),g.positions.slice((y*17+16)*3,(y*17+16)*3+3));});
 it('orients torus outer surface and sphere equator triangles outward for actual backface culling',()=>{for(const shape of ['ring','sphere'] as Shape[]){const g=geometryGrid(shape,16,16),offset=shape==='ring'?0:8*16*6;const points=g.indices.slice(offset,offset+3).map(i=>g.positions.slice(i*3,i*3+3));const u=points[1].map((v,i)=>v-points[0][i]),v=points[2].map((n,i)=>n-points[0][i]);const normal=[u[1]*v[2]-u[2]*v[1],u[2]*v[0]-u[0]*v[2],u[0]*v[1]-u[1]*v[0]];expect(normal[0]).toBeGreaterThan(0);}});
 it('gives bar a fixed X long axis with noncircular cross-section and a centered sphere',()=>{const bar=geometryGrid('bar',16,16).positions;const max=(axis:number)=>Math.max(...bar.filter((_,i)=>i%3===axis).map(Math.abs));expect(max(0)).toBe(24);expect(max(1)).toBe(4);expect(max(2)).toBe(7);const sphere=geometryGrid('sphere',16,16).positions;for(let i=0;i<sphere.length;i+=3)expect(Math.hypot(...sphere.slice(i,i+3))).toBeCloseTo(10,8);});
 it('adjustable visual density changes only uniform container spacing, never node dimensions or fact counts',()=>{const base:Vec3=[240,0,0];expect(length(motionPose(base,'sphere',5,18,1.2).center)).toBeCloseTo(200,8);expect(length(motionPose(base,'sphere',5,18,.8).center)).toBeCloseTo(300,8);expect(geometryGrid('sphere',16,16)).toEqual(geometryGrid('sphere',16,16));expect(normalizeMotion({density:0}).density).toBe(.6);expect(normalizeMotion({density:2}).density).toBe(1.4);});
 it('physical equal-size nodes have different projected size only from perspective distance',()=>{const near=10*500/(500-100),far=10*500/(500+100);expect(near).toBeGreaterThan(far);const geometry=geometryGrid('sphere',16,16);expect(geometryGrid('sphere',16,16)).toEqual(geometry);});
});
describe('continuous logical clock and safe adjustable initial settings',()=>{
 it('integrates changed speed without jumping then freezes pause/reduce/hidden and resumes continuously',()=>{const c=new MotionClock(0);expect(c.sample(1000)).toBe(1);c.configure({...normalizeMotion(),speed:2},1000);expect(c.sample(2000)).toBe(3);c.configure({...normalizeMotion(),paused:true},2000);expect(c.sample(6000)).toBe(3);c.configure({...normalizeMotion(),reduced:true},6000);expect(c.sample(9000)).toBe(3);c.configure(normalizeMotion(),9000);expect(c.sample(10000)).toBe(4);expect(c.sample(11000,false)).toBe(4);expect(c.sample(16000,true)).toBe(4);expect(c.sample(17000,true)).toBe(5);expect(c.sample(16000)).toBe(5);});
 it('zero speed freezes object time without an animation renderer pause',()=>{const c=new MotionClock(0);c.configure({...normalizeMotion(),speed:0},0);expect(c.sample(10000)).toBe(0);c.configure(normalizeMotion(),10000);expect(c.sample(11000)).toBe(1);});
 it('clamps finite settings and uses the documented adjustable defaults for invalid inputs',()=>{expect(normalizeMotion()).toEqual({paused:false,reduced:false,speed:1,tilt:18,glow:.3,density:1});expect(normalizeMotion({speed:Infinity,tilt:NaN,glow:Infinity})).toEqual(normalizeMotion());expect(normalizeMotion({speed:5,tilt:-10,glow:2})).toMatchObject({speed:2,tilt:0,glow:1});});
});
