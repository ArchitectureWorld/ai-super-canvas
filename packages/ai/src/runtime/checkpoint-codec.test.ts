import {expect,it} from 'vitest';
import {validateCheckpointSnapshot,digestRuntimeTranscript} from './checkpoint-codec';
const transcript=[{canvasMessageId:'message-1',role:'user' as const,content:'safe text'}];const digest=digestRuntimeTranscript(transcript);
it.each([{format:'provider-opaque',version:'1',payload:{apiKey:'secret'}},{format:'fake-json',version:'2',payload:transcript},{format:'fake-json',version:'1',payload:[{...transcript[0],secretRef:'credential'}]},{format:'fake-json',version:'1',payload:[{...transcript[0],content:{apiKey:'secret'}}]}])('rejects unsupported or credential-bearing snapshot before persistence',snapshot=>{expect(()=>validateCheckpointSnapshot(snapshot,transcript,digest)).toThrow();});
it('rejects drifted transcript digest',()=>{expect(()=>validateCheckpointSnapshot({format:'fake-json',version:'1',payload:[{...transcript[0],content:'different'}]},transcript,digest)).toThrow();});
it('accepts exact safe text snapshot and deep clones it',()=>{const snapshot={format:'fake-json',version:'1',payload:transcript};const result=validateCheckpointSnapshot(snapshot,transcript,digest);expect(result).toEqual(snapshot);expect(result).not.toBe(snapshot);});
