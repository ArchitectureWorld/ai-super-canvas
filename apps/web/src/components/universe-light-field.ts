import {geometryGrid,rotateVector,type Vec3} from './graph-motion';
import type {MotionMesh,MotionScene} from './graph-motion-mesh';
import {GraphRenderBatch} from './graph-render-batch';

// Bounded presentation-only star field inspired by the verified 2026-09-30 v12.
// No domain identities, edges, facts or source evidence are generated here.
export function lightFieldPoints(kind:'space'|'project'='space'){
 let seed=93012;const random=()=>{seed=(seed*1664525+1013904223)>>>0;return seed/4294967296;};
 const points:Array<{position:Vec3;size:number;layer:number}>=[];
 const core=kind==='space'?220:24;
 for(let i=0;i<core;i++){const angle=random()*Math.PI*2,radius=random()*(kind==='space'?34:9);points.push({position:[Math.cos(angle)*radius,(random()-.5)*radius,Math.sin(angle)*radius],size:.65+random()*.85,layer:0});}
 const ribbons=kind==='space'?12:4,steps=kind==='space'?150:24;
 for(let layer=1;layer<=ribbons;layer++){
  const tilt=layer*.43,q:[number,number,number,number]=[Math.sin(tilt/2),0,0,Math.cos(tilt/2)],radius=kind==='space'?190+layer*5:28+layer*2;
  for(let i=0;i<steps;i++){const angle=i/steps*Math.PI*2,warp=Math.sin(angle*5+layer)*9;const position=rotateVector(q,[Math.cos(angle)*(radius+warp),Math.sin(angle*3+layer)*(kind==='space'?18:3),Math.sin(angle)*(radius+warp)]);points.push({position,size:kind==='space'?.5+random()*.65:.55+random()*.7,layer});}
 }
 return points;
}
export class UniverseLightField {
 private meshes:MotionMesh[]=[];private batch:GraphRenderBatch;private resources:Array<{dispose:()=>void}>=[];
 constructor(private root:MotionMesh,scene:MotionScene,kind:'space'|'project'='space'){
  this.batch=new GraphRenderBatch(scene);
  try{
  const geometry=root.geometry.clone();this.resources.push(geometry);const grid=geometryGrid('sphere',geometry.parameters.widthSegments,geometry.parameters.heightSegments,1);
  const positions=geometry.getAttribute('position');for(let i=0;i<positions.count;i++)positions.setXYZ(i,grid.positions[i*3],grid.positions[i*3+1],grid.positions[i*3+2]);
  positions.needsUpdate=true;geometry.setIndex(grid.indices);geometry.computeVertexNormals();geometry.computeBoundingSphere();
  const materials=['#e9a74e','#fff1ce'].map(color=>{const m=root.material.clone();this.resources.push(m);(m.color as unknown as {set:(color:string)=>void}).set(color);m.emissive.copy(m.color);m.emissiveIntensity=1.1;m.wireframe=false;m.transparent=true;m.opacity=.8;m.depthWrite=false;return m;});
  for(const [i,p] of lightFieldPoints(kind).entries()){
   const star=root.clone(false);star.geometry=geometry;star.material=materials[i%7===0?1:0];star.name='presentation-only:light-field';star.position.set(...p.position);star.scale.set(p.size,p.size,p.size);star.quaternion.set(0,0,0,1);this.meshes.push(star);root.add(star);
   this.batch.register(star,{role:'visual-container',sourceId:'presentation_only:light-field',ownedMaterial:true});
  }
  }catch(error){this.dispose();throw error;}
 }
 dispose(){this.batch.dispose();for(const star of this.meshes)this.root.remove(star);this.meshes=[];for(const r of this.resources)r.dispose();this.resources=[];}
}
