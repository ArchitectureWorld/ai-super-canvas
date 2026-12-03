export function blocksAttachmentNavigation(hasUploads:boolean,target:string|null,sessionIds:string[]){return hasUploads&&(target===null||!sessionIds.includes(target));}
export function blocksAttachmentLink(hasUploads:boolean,href:string){return hasUploads&&!href.startsWith('/api/workbench/attachments?')&&!href.startsWith('#');}
