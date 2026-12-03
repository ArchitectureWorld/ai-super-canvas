/** A single overview generation's bounded native reads. Cancellation also prevents late publication. */
export class ProjectSummaryLoader {
 private generation=0;
 private controller:AbortController|null=null;
 invalidate(){this.generation++;this.controller?.abort();this.controller=null;}
 async read<T>(options:{ids:string[];current:()=>boolean;load:(id:string,signal:AbortSignal)=>Promise<T>;pending:(id:string)=>void;publish:(id:string,value:T)=>void;failed:(id:string)=>void;forbidden:()=>void}):Promise<void>{
  this.invalidate();const generation=this.generation;const controller=new AbortController();this.controller=controller;
  const current=()=>generation===this.generation&&!controller.signal.aborted&&options.current();
  const ids=options.ids.slice(0,12);let next=0;
  const worker=async()=>{while(current()&&next<ids.length){const id=ids[next++];options.pending(id);try{const value=await options.load(id,AbortSignal.any([controller.signal,AbortSignal.timeout(5000)]));if(current())options.publish(id,value);}catch(error){if(!current())return;if(error instanceof Error&&error.message==='FORBIDDEN'){this.invalidate();options.forbidden();return;}options.failed(id);}}};
  await Promise.all([worker(),worker()]);
 }
}

/** Selected detail and background reads share the same native request limit. */
export class SummaryRequestBudget {
 private active=0;
 private waiting:Array<()=>void>=[];
 async read<T>(signal:AbortSignal,load:()=>Promise<T>):Promise<T>{
  if(signal.aborted)throw new DOMException('Aborted','AbortError');
  if(this.active<2)this.active++;
  else await new Promise<void>((resolve,reject)=>{
   const cancel=()=>{this.waiting=this.waiting.filter(item=>item!==resume);reject(new DOMException('Aborted','AbortError'));};
   const resume=()=>{signal.removeEventListener('abort',cancel);this.active++;resolve();};
   this.waiting.push(resume);signal.addEventListener('abort',cancel,{once:true});
  });
  let cancel:()=>void=()=>{};
  try{
   if(signal.aborted)throw new DOMException('Aborted','AbortError');
   const aborted=new Promise<never>((_resolve,reject)=>{cancel=()=>reject(new DOMException('Aborted','AbortError'));signal.addEventListener('abort',cancel,{once:true});});
   return await Promise.race([load(),aborted]);
  }finally{signal.removeEventListener('abort',cancel);this.active--;this.waiting.shift()?.();}
 }
}
