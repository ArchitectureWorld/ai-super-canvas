import {readFileSync,writeFileSync} from 'node:fs';
const source=new URL('../apps/web/src/lib/theme-tokens.json',import.meta.url),target=new URL('../apps/web/src/app/theme-tokens.css',import.meta.url);
const tokens=JSON.parse(readFileSync(source,'utf8'));
const declarations=values=>Object.entries(values).map(([key,value])=>`  ${key}: ${value};`).join('\n');
const dark=declarations({...tokens.shared,...tokens.dark}),light=declarations(tokens.light);
const css=`/* Generated from lib/theme-tokens.json. Run node scripts/generate-theme-tokens.mjs. */\n:root {\n  color-scheme: dark;\n${dark}\n}\n:root[data-theme="light"] {\n  color-scheme: light;\n${light}\n}\n@media (prefers-color-scheme: light) {\n  :root:not([data-theme]) {\n    color-scheme: light;\n${light}\n  }\n}\n`;
if(process.argv.includes('--check')){if(readFileSync(target,'utf8')!==css)throw new Error('Theme CSS is stale; regenerate from the canonical tokens');}else writeFileSync(target,css);
