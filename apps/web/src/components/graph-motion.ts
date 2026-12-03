// Visual transforms only. These never create domain nodes, edges, size or hierarchy.
export type Vec3=readonly [number,number,number];
export type Quaternion=readonly [number,number,number,number];
export type Shape='bar'|'ring'|'sphere';
export interface MotionSettings {paused:boolean;reduced:boolean;speed:number;tilt:number;glow:number;density:number}
const finite=(value:number|undefined,fallback:number,min:number,max:number)=>Number.isFinite(value)?Math.min(max,Math.max(min,value!)):fallback;
export function normalizeMotion(value:Partial<MotionSettings>={}):MotionSettings{return {paused:value.paused===true,reduced:value.reduced===true,speed:finite(value.speed,1,0,2),tilt:finite(value.tilt,18,0,45),glow:finite(value.glow,.3,0,1),density:finite(value.density,1,.6,1.4)};}
export function shapeForType(type:string):Shape{return type==='Task'?'bar':type==='Decision'?'ring':'sphere';}
const axis=(x:number,y:number,z:number,angle:number):Quaternion=>{const h=(angle%(2*Math.PI))/2,s=Math.sin(h);return [x*s,y*s,z*s,Math.cos(h)];};
export function multiplyQuaternion(a:Quaternion,b:Quaternion):Quaternion{return [a[3]*b[0]+a[0]*b[3]+a[1]*b[2]-a[2]*b[1],a[3]*b[1]-a[0]*b[2]+a[1]*b[3]+a[2]*b[0],a[3]*b[2]+a[0]*b[1]-a[1]*b[0]+a[2]*b[3],a[3]*b[3]-a[0]*b[0]-a[1]*b[1]-a[2]*b[2]];}
export function rotateVector(q:Quaternion,v:Vec3):Vec3{const p=multiplyQuaternion(multiplyQuaternion(q,[...v,0]),[-q[0],-q[1],-q[2],q[3]]);return [p[0],p[1],p[2]];}
export function spinQuaternion(shape:Shape,time:number):Quaternion{return shape==='bar'?axis(1,0,0,time*.9):shape==='ring'?axis(0,0,1,time*.65):axis(0,1,0,time*.45);}
export function motionPose(base:Vec3,shape:Shape,time:number,tilt:number,density=1){const rootQuaternion=axis(0,1,0,time*.08),trayQuaternion=multiplyQuaternion(axis(1,0,0,tilt*Math.PI/180),axis(0,0,1,time*.12)),parentQuaternion=multiplyQuaternion(rootQuaternion,trayQuaternion);return {center:rotateVector(parentQuaternion,[base[0]/density,base[1]/density,base[2]/density]),quaternion:multiplyQuaternion(parentQuaternion,spinQuaternion(shape,time)),parentQuaternion,rootQuaternion};}
// Match the existing sphere's public grid dimensions; rebuild all quad indices,
// including the two rows which SphereGeometry normally treats as poles.
export function geometryGrid(shape:Shape,width:number,height:number,radius?:number){
 if(!Number.isInteger(width)||!Number.isInteger(height)||width<3||height<2||width>128||height>128)throw new Error('GEOMETRY_GRID_UNAVAILABLE');
 const positions:number[]=[],indices:number[]=[];
 for(let y=0;y<=height;y++)for(let x=0;x<=width;x++){const u=x/width*2*Math.PI,v=y/height*Math.PI;
  if(shape==='ring'){const r=radius??15,cross=radius===undefined?3:.6,minor=y/height*2*Math.PI;positions.push((r+cross*Math.cos(minor))*Math.cos(u),(r+cross*Math.cos(minor))*Math.sin(u),cross*Math.sin(minor));}
  else{const s=Math.sin(v);positions.push((shape==='bar'?24:radius??10)*s*Math.cos(u),(shape==='bar'?4:radius??10)*Math.cos(v),(shape==='bar'?7:radius??10)*s*Math.sin(u));}
 }
 for(let y=0;y<height;y++)for(let x=0;x<width;x++){const a=y*(width+1)+x,b=a+width+1;indices.push(a,a+1,b,b,a+1,b+1);}
 return {positions,indices};
}
export class MotionClock {
 private time=0;private last:number;private visible=true;private settings=normalizeMotion();
 constructor(now:number){this.last=now;}
 sample(now:number,visible=true){const next=Math.max(this.last,now),delta=(next-this.last)/1000;if(this.visible&&visible&&!this.settings.paused&&!this.settings.reduced)this.time+=delta*this.settings.speed;this.last=next;this.visible=visible;return this.time;}
 configure(value:MotionSettings,now:number,visible=true){this.sample(now,visible);this.settings=normalizeMotion(value);}
}
