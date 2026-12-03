import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {expect,it} from 'vitest';
import {ChatMarkdown} from './chat-markdown';

it('renders conversation formatting and preserves fenced JSON/code literally',()=>{
 const html=renderToStaticMarkup(<ChatMarkdown text={'# Plan\n\n**Ready** and `const x = 1`\n\n- first\n- second\n\n```json\n{"title":"hello","html":"<script>"}\n```'}/>);
 expect(html).toContain('<h2>Plan</h2>');expect(html).toContain('<strong>Ready</strong>');expect(html).toContain('<code>const x = 1</code>');expect(html).toContain('<ul>');expect(html).toContain('data-language="json"');expect(html).toContain('&quot;title&quot;:&quot;hello&quot;');expect(html).not.toContain('<script>');
});
it('escapes HTML and restricts message links to approved protocols',()=>{
 const html=renderToStaticMarkup(<ChatMarkdown text={'<img src=x onerror=alert(1)>\n\n[unsafe](javascript:alert(1)) [data](data:text/html,evil) [safe](https://example.com/a) [mail](mailto:team@example.com)'}/>);
 expect(html).toContain('&lt;img');expect(html).not.toContain('<img');expect(html).not.toContain('href="javascript:');expect(html).not.toContain('href="data:');expect(html).toContain('href="https://example.com/a"');expect(html).toContain('href="mailto:team@example.com"');expect(html).toContain('noopener noreferrer');
});
it('keeps unclosed fences and ordinary multiline messages readable',()=>{
 const html=renderToStaticMarkup(<ChatMarkdown text={'hello\nnext\n\n```ts\nconst answer = 42;\n<raw>'}/>);
 expect(html).toContain('<span>hello</span><span><br/>next</span>');expect(html).toContain('const answer = 42;');expect(html).toContain('&lt;raw&gt;');
});

it('consumes empty list markers without stalling subsequent messages',()=>{const html=renderToStaticMarkup(<ChatMarkdown text={'- \n- populated\n\n1. \n2. next\n\nafter'}/>);expect(html).toContain('populated');expect(html).toContain('next');expect(html).toContain('after');expect(html.match(/<li>/g)).toHaveLength(4);});
