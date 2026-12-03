import {it,expect} from 'vitest';
import {readBoundedAttachmentBody,attachmentFamilyPath} from './workbench-attachment-policy';
it('rejects oversized streaming bodies even without Content-Length',async()=>{const request=new Request('http://localhost',{method:'PUT',body:new Uint8Array(9)});await expect(readBoundedAttachmentBody(request,8)).rejects.toThrow('INVALID_REQUEST');});
it('never accepts a remote URL or traversal as an attachment reference',()=>{expect(()=>attachmentFamilyPath('https://evil.test/a')).toThrow('INVALID_REQUEST');expect(()=>attachmentFamilyPath('attachment:../x')).toThrow('INVALID_REQUEST');expect(attachmentFamilyPath('attachment:test')).toBe('/api/v1/attachments/attachment:test');});
