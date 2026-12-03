import {expect,it} from 'vitest';
import {processScanAuthorizationFingerprint,processScanAttemptId,processScanPagePayloadHash,PROCESS_SCAN_PAGE_SIZE} from './process-source-repository';
it('matches the Python compact-JSON fingerprint and version-five shaped SHA256 attempt vector',()=>{
 const actor={familyRef:'family:fixture',personRef:'person:fixture',actorContextRef:'actor-context:old'};
 const fingerprint=processScanAuthorizationFingerprint(actor,'00000000-0000-4000-8000-000000000001','canvas:session:00000000-0000-4000-8000-000000000002',7);
 expect(fingerprint).toBe('4d233edc7ad7a6dd58249d0b6fac26e92c261d1d08bdd1274c6e91685cabff12');
 expect(processScanAttemptId('00000000-0000-4000-8000-000000000003',fingerprint)).toBe('2022702f-2e9f-5e3e-8d45-208c0f57e702');
 expect(processScanAuthorizationFingerprint({...actor,actorContextRef:'actor-context:renewed'},'00000000-0000-4000-8000-000000000001','canvas:session:00000000-0000-4000-8000-000000000002',7)).toBe(fingerprint);
 expect(PROCESS_SCAN_PAGE_SIZE).toBe(100);
});

it('matches Python Unicode fingerprint and canonical page payload vectors',()=>{
 expect(processScanAuthorizationFingerprint({familyRef:'family:家庭',personRef:'person:🚀'},'00000000-0000-4000-8000-000000000001','canvas:session:00000000-0000-4000-8000-000000000002',7)).toBe('be3d981fb3f6bc09593dd9a6a99af0f1d187c481bf447742ea073fec47834594');
 const page={protocolVersion:1 as const,workflowId:'00000000-0000-4000-8000-000000000001',sessionId:'00000000-0000-4000-8000-000000000002',sourceId:'canvas:session:00000000-0000-4000-8000-000000000002',sourceRevision:1,baseSourceRevision:null,transcriptVersion:1,title:'计划🚀',contentHash:'a'.repeat(64),scanId:'2022702f-2e9f-5e3e-8d45-208c0f57e702',eventId:'00000000-0000-4000-8000-000000000003',scanMode:'full_snapshot' as const,scanScope:'session_transcript' as const,parserVersion:'canvas-process/1' as const,authorizationFingerprint:'4d233edc7ad7a6dd58249d0b6fac26e92c261d1d08bdd1274c6e91685cabff12',expectedCount:1,pageSize:100,offset:0,cursor:null,nextCursor:null,coverage:'complete' as const,truncated:false,completionMarker:true,messages:[{messageId:'00000000-0000-4000-8000-000000000004',ordinal:5,role:'user' as const,text:'  决策🚀\n第二行  ',occurredAt:'2026-10-04T01:02:03Z'}]};
 expect(processScanPagePayloadHash(page)).toBe('2cd976d5c0bf9935b5c94da7c18f59877a9d49d578baa41cb2f4788dfdaef820');
 expect(()=>processScanPagePayloadHash({...page,completionMarker:false})).toThrow();
});
