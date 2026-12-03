'use client';
import {setThemePreference,useThemePreference} from './theme-preference';
import {validThemePreference} from '../lib/theme';
export function ThemeControl(){const preference=useThemePreference();return <label className="theme-control">外观<select aria-label="外观主题" value={preference} onChange={event=>{if(validThemePreference(event.target.value))setThemePreference(event.target.value);}}><option value="system">跟随系统</option><option value="light">浅色</option><option value="dark">深色</option></select></label>;}
