export interface ProjectListItem {title:string;localPathReference:string}
export interface ProjectImportScope {familyRef:string;personRef:string}
const invalid=():never=>{throw Error('清单格式无效：需要 1–50 项名称与绝对本地路径，路径不得重复。');};
export function parseProjectList(text:string):ProjectListItem[]{
 if(new TextEncoder().encode(text).length>65536)return invalid();let value:unknown;try{value=JSON.parse(text);}catch{return invalid();}
 if(!value||typeof value!=='object'||Array.isArray(value))return invalid();const object=value as Record<string,unknown>;
 if(object.metadataOnly===false||['uploadCode','readRepositoryContent','callModel','shareMembers'].some(k=>object[k]===true))return invalid();
 if(!Array.isArray(object.items)||!object.items.length||object.items.length>50)return invalid();const seen=new Set<string>();
 return object.items.map((raw:unknown)=>{if(!raw||typeof raw!=='object'||Array.isArray(raw))return invalid();const item=raw as Record<string,unknown>;if(typeof item.title!=='string'||typeof item.localPathReference!=='string')return invalid();const title=item.title.trim(),path=item.localPathReference;if(!title||title.length>120||/[\x00-\x1f\x7f]/.test(title)||path.length<2||path.length>1000||!path.startsWith('/')||/[\x00-\x1f\x7f\\]/.test(path)||path.split('/').slice(1).some(part=>!part||part==='.'||part==='..')||seen.has(path))return invalid();seen.add(path);return{title,localPathReference:path};});
}
/** Stable UUIDv5 per actual authenticated Family/person/path; a filename never grants identity. */
export async function projectImportKey(scope:ProjectImportScope,path:string):Promise<string>{
 const namespace='a34c395e58285c7ca9fc88b093a41c62',name=new TextEncoder().encode(JSON.stringify(['project-path-import/1',scope.familyRef,scope.personRef,path])),bytes=new Uint8Array(16+name.length);for(let i=0;i<16;i++)bytes[i]=parseInt(namespace.slice(i*2,i*2+2),16);bytes.set(name,16);const digest=new Uint8Array(await crypto.subtle.digest('SHA-1',bytes));digest[6]=(digest[6]&15)|80;digest[8]=(digest[8]&63)|128;const hex=Array.from(digest.slice(0,16),n=>n.toString(16).padStart(2,'0')).join('');return`${hex.slice(0,8)}-${hex.slice(8,12)}-${hex.slice(12,16)}-${hex.slice(16,20)}-${hex.slice(20)}`;
}
export function projectImportGoal(item:ProjectListItem):string{return`本地项目路径引用：${item.localPathReference}。仅名称与路径元数据；未读取或上传源码。`;}
