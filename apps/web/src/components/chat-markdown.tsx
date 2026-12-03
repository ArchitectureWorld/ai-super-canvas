import type {ReactNode} from 'react';

function safeHref(value:string){try{const url=new URL(value);return ['https:','http:','mailto:'].includes(url.protocol)?url.href:null;}catch{return null;}}
function inline(text:string):ReactNode[]{
 const nodes:ReactNode[]=[];const pattern=/(`[^`\n]+`|\*\*[^*\n]+\*\*|\*[^*\n]+\*|\[[^\]\n]+\]\([^\s)]+\))/g;let offset=0;let match:RegExpExecArray|null;
 while((match=pattern.exec(text))){if(match.index>offset)nodes.push(text.slice(offset,match.index));const token=match[0];const key=match.index;
  if(token.startsWith('`'))nodes.push(<code key={key}>{token.slice(1,-1)}</code>);
  else if(token.startsWith('**'))nodes.push(<strong key={key}>{token.slice(2,-2)}</strong>);
  else if(token.startsWith('*'))nodes.push(<em key={key}>{token.slice(1,-1)}</em>);
  else{const link=/^\[([^\]]+)\]\((.+)\)$/.exec(token)!;const href=safeHref(link[2]);nodes.push(href?<a key={key} href={href} target="_blank" rel="noopener noreferrer">{link[1]}</a>:token);}
  offset=match.index+token.length;
 }
 if(offset<text.length)nodes.push(text.slice(offset));return nodes;
}
/** A deliberately small Markdown subset. React escapes all text; message HTML is never interpreted. */
export function ChatMarkdown({text}:{text:string}){
 const lines=text.replace(/\r\n?/g,'\n').split('\n');const blocks:ReactNode[]=[];let index=0;
 while(index<lines.length){const line=lines[index];const key=index;if(!line.trim()){index++;continue;}
  const fence=/^\s*```([a-zA-Z0-9_-]*)\s*$/.exec(line);
  if(fence){index++;const body:string[]=[];while(index<lines.length&&!/^\s*```\s*$/.test(lines[index]))body.push(lines[index++]);if(index<lines.length)index++;blocks.push(<pre key={key} data-language={fence[1]||undefined}><code>{body.join('\n')}</code></pre>);continue;}
  const heading=/^(#{1,6})\s+(.+)$/.exec(line);if(heading){blocks.push(<h2 key={key}>{inline(heading[2])}</h2>);index++;continue;}
  if(/^\s*([-*+] |\d+[.)] )/.test(line)){const ordered=/^\s*\d+[.)] /.test(line);const entries:ReactNode[]=[];const pattern=ordered?/^\s*\d+[.)] (.*)$/:/^\s*[-*+] (.*)$/;while(index<lines.length){const item=pattern.exec(lines[index]);if(!item)break;entries.push(<li key={index}>{inline(item[1])}</li>);index++;}blocks.push(ordered?<ol key={key}>{entries}</ol>:<ul key={key}>{entries}</ul>);continue;}
  if(/^>\s?/.test(line)){const quoted:string[]=[];while(index<lines.length&&/^>\s?/.test(lines[index]))quoted.push(lines[index++].replace(/^>\s?/,''));blocks.push(<blockquote key={key}>{inline(quoted.join(' '))}</blockquote>);continue;}
  const paragraph:string[]=[line];index++;while(index<lines.length&&lines[index].trim()&&!/^\s*```|^#{1,6}\s|^\s*[-*+] |^\s*\d+[.)] |^>/.test(lines[index]))paragraph.push(lines[index++]);blocks.push(<p key={key}>{paragraph.map((value,i)=><span key={i}>{i>0?<br/>:null}{inline(value)}</span>)}</p>);
 }
 return <div className="chat-markdown">{blocks}</div>;
}
