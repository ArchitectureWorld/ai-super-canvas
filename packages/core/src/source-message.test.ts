import {expect,it} from 'vitest';
import {sourceMessageCanonical,sourceMessageText,matchesSourceSelection} from './source-message';
it('matches displayed Unicode codepoint positions and excludes metadata from quoted message text',()=>{const content={type:'text',text:'中文🚀 exact',metadata:'secret'};expect(sourceMessageText(content)).toBe('中文🚀 exact');expect(matchesSourceSelection(content,{exact:'🚀',startCodePoint:2,endCodePoint:3})).toBe(true);expect(matchesSourceSelection(content,{exact:'🚀',startCodePoint:0,endCodePoint:1})).toBe(false);expect(matchesSourceSelection(content,{exact:'secret',startCodePoint:0,endCodePoint:6})).toBe(false);});
it('defines one canonical source content representation with stable keys and semantic array order',()=>{expect(sourceMessageCanonical({b:2,a:[{z:1,x:'🚀'}]})).toBe(sourceMessageCanonical({a:[{x:'🚀',z:1}],b:2}));expect(sourceMessageCanonical([1,2])).not.toBe(sourceMessageCanonical([2,1]));});

it('uses the same formal source goal and summary for display and exact evidence selections',()=>{const value={type:'document',blocks:[{type:'family-work-source',schemaVersion:'family-work-source/1.0',goal:'中文🚀目标',summary:'说明'}]};expect(sourceMessageText(value)).toBe('中文🚀目标\n\n说明');expect(matchesSourceSelection(value,{exact:'🚀',startCodePoint:2,endCodePoint:3})).toBe(true);expect(matchesSourceSelection(value,{exact:'说明',startCodePoint:7,endCodePoint:9})).toBe(true);});

const sourceBlock={type:'family-work-source',schemaVersion:'family-work-source/1.0',goal:'来源目标',summary:'原始说明'};
const publishedParagraph={type:'paragraph',content:[{type:'text',text:'发布成果 🚀'}]};
const publicationMetadata={documentId:'11111111-1111-4111-8111-111111111111',documentRevision:1,artifactId:'22222222-2222-4222-8222-222222222222',artifactRevision:1,artifactHash:'a'.repeat(64),verification:'unverified'};
it('reads publisher paragraphs alongside the formal source without exposing metadata',()=>{
 const document={type:'document',blocks:[sourceBlock,publishedParagraph,{...publishedParagraph,attrs:{structuredDocument:publicationMetadata}}]};
 expect(sourceMessageText(document)).toBe('来源目标\n\n原始说明\n\n发布成果 🚀\n\n发布成果 🚀');
 expect(matchesSourceSelection(document,{exact:'发布成果 🚀',startCodePoint:12,endCodePoint:18})).toBe(true);
 expect(sourceMessageText(document)).not.toContain(publicationMetadata.artifactHash);
});
it('reads adjacent text leaves exactly and preserves legacy doc content',()=>{
 const paragraph={type:'paragraph',content:[{type:'text',text:'中文'},{type:'text',text:'🚀 next'}]};
 expect(sourceMessageText({type:'document',blocks:[paragraph]})).toBe('中文🚀 next');
 expect(sourceMessageText({type:'doc',content:[publishedParagraph]})).toBe('发布成果 🚀');
 expect(sourceMessageText({type:'document',blocks:[]})).toBe('');
});
it.each([
 {type:'paragraph',content:[{type:'text',text:1}]},
 {type:'paragraph',content:[{type:'text',text:'text',url:'https://untrusted.invalid'}]},
 {type:'paragraph',content:[{type:'image',text:'hidden'}]},
 {type:'paragraph',content:[{type:'paragraph',content:[{type:'text',text:'nested'}]}]},
 {type:'paragraph',content:[]},
 {type:'paragraph',content:'not-an-array'},
 {type:'paragraph',content:[null]},
 {type:'paragraph',text:'fallback must not bypass validation',content:[{type:'text',text:'text'}]},
 {...publishedParagraph,attrs:{unsupported:true}},
 {...publishedParagraph,attrs:{structuredDocument:{...publicationMetadata,artifactHash:'invalid'}}},
 {...publishedParagraph,attrs:{structuredDocument:{...publicationMetadata,documentRevision:0}}},
 {...publishedParagraph,attrs:{structuredDocument:{...publicationMetadata,verification:'verified'}}},
 {...publishedParagraph,attrs:{structuredDocument:{...publicationMetadata,schemaVersion:2}}},
 {...sourceBlock,schemaVersion:'family-work-source/2.0'},
 {...sourceBlock,goal:null},
 {type:'unknown',text:'must not silently drop'},
 null,
])('rejects malformed or unknown formal document blocks %#',block=>{
 expect(()=>sourceMessageText({type:'document',blocks:[sourceBlock,block]})).toThrow('UNAVAILABLE');
});
it.each([null,{},'bad',undefined])('rejects malformed document containers instead of using fallback text %#',blocks=>{
 expect(()=>sourceMessageText({type:'document',blocks,text:'must not escape'})).toThrow('UNAVAILABLE');
});
