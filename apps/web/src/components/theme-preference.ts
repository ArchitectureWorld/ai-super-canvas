'use client';
import {useSyncExternalStore} from 'react';
import {THEME_STORAGE_KEY,validThemePreference,resolveTheme,type ThemePreference} from '../lib/theme';
let memoryPreference:ThemePreference|null=null;
export function getThemePreference():ThemePreference{if(typeof window==='undefined')return 'system';if(memoryPreference!==null)return memoryPreference;try{const saved=window.localStorage.getItem(THEME_STORAGE_KEY);memoryPreference=validThemePreference(saved)?saved:'system';}catch{memoryPreference='system';}return memoryPreference;}
export function getResolvedTheme(){return resolveTheme(getThemePreference(),typeof window!=='undefined'&&typeof window.matchMedia==='function'&&window.matchMedia('(prefers-color-scheme: dark)').matches);}
function applyTheme(){if(typeof document!=='undefined')document.documentElement.dataset.theme=getResolvedTheme();}
export function setThemePreference(value:ThemePreference){if(!validThemePreference(value))return;memoryPreference=value;try{window.localStorage.setItem(THEME_STORAGE_KEY,value);}catch{/* Display preference still works in memory when storage is unavailable. */}applyTheme();window.dispatchEvent(new Event('canvas-theme-change'));}
const listeners=new Set<()=>void>();let detachListeners:(()=>void)|null=null;
export function subscribeTheme(notify:()=>void){listeners.add(notify);if(!detachListeners){const media=typeof window.matchMedia==='function'?window.matchMedia('(prefers-color-scheme: dark)'):null;const sync=()=>{applyTheme();for(const listener of listeners)listener();};const storage=(event:StorageEvent)=>{if(event.key===THEME_STORAGE_KEY||event.key===null){memoryPreference=null;sync();}};window.addEventListener('canvas-theme-change',sync);window.addEventListener('storage',storage);media?.addEventListener('change',sync);applyTheme();detachListeners=()=>{window.removeEventListener('canvas-theme-change',sync);window.removeEventListener('storage',storage);media?.removeEventListener('change',sync);};}return()=>{listeners.delete(notify);if(!listeners.size){detachListeners?.();detachListeners=null;}};}

export const useResolvedTheme=()=>useSyncExternalStore(subscribeTheme,getResolvedTheme,()=> 'dark' as const);
export const useThemePreference=()=>useSyncExternalStore(subscribeTheme,getThemePreference,()=> 'system' as const);
