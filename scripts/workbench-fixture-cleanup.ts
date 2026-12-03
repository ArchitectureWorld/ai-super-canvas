/** Best effort every owned resource; return labels only, never raw errors or credentials. */
export async function cleanupTemporaryFixture(steps:Array<{name:string;run:()=>unknown|Promise<unknown>}>):Promise<string[]> {
 const failed:string[]=[];
 for(const step of steps){try{await step.run();}catch{failed.push(step.name);}}
 return failed;
}
