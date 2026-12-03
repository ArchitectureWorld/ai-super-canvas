import tokens from './theme-tokens.json';
export type Theme='light'|'dark';
export type ThemePreference=Theme|'system';
export const THEME_STORAGE_KEY='canvas:appearance:theme:v1';
export const validThemePreference=(value:unknown):value is ThemePreference=>value==='light'||value==='dark'||value==='system';
export const resolveTheme=(preference:ThemePreference,systemDark:boolean):Theme=>preference==='system'?(systemDark?'dark':'light'):preference;
export const graphPalette={dark:{background:'#0c151a',text:'#e0edf0',selected:'#ffffff',mutedNode:'#8299a5',mutedEdge:'#6c8592',types:['#74dfbc','#70c6de','#b3a2e0','#deb77c','#92c9a5']},light:{background:'#f6f8fa',text:'#24323c',selected:'#152f4c',mutedNode:'#5b7381',mutedEdge:'#657e8d',types:['#14614d','#165d78','#654687','#77541d','#3c6647']}} as const;
/** Constant trusted bootstrap: no user content or identity enters the script. */
export const themeBootstrap=`(()=>{let p='system';try{const v=localStorage.getItem('${THEME_STORAGE_KEY}');if(v==='light'||v==='dark'||v==='system')p=v;}catch{}const dark=typeof matchMedia==='function'&&matchMedia('(prefers-color-scheme: dark)').matches;document.documentElement.dataset.theme=p==='system'?(dark?'dark':'light'):p;})();`;

/** Shared product palette: the same source generates the CSS theme variables. */
export const productPalette=Object.fromEntries((['dark','light'] as const).map(theme=>{const t=tokens[theme];return[theme,{background:t['--page-bg'],text:t['--text'],brand:t['--brand'],selected:t['--graph-select'],session:t['--accent-text'],mutedNode:t['--muted'],mutedEdge:t['--line']}];})) as Record<Theme,{background:string;text:string;brand:string;selected:string;session:string;mutedNode:string;mutedEdge:string}>;
