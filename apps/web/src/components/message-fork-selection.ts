import {canvasCodePointSelection} from './workbench-projection';
export interface ForkMessageSource {id:string;text:string;sourceSessionId:string;inherited:boolean;sourceHash:string}
export function selectMessageFork(message:ForkMessageSource,parentSessionId:string,sourceRevisionId:string,expectedTranscriptVersion:number,start:number,end:number){
 if(message.inherited||message.sourceSessionId!==parentSessionId)throw new Error('INHERITED_SOURCE');
 return {parentSessionId,sourceMessageId:message.id,sourceRevisionId,expectedTranscriptVersion,expectedSourceHash:message.sourceHash,...canvasCodePointSelection(message.text,start,end)};
}
export type MessageForkSelection=ReturnType<typeof selectMessageFork>;
