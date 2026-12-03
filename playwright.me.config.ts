import {defineConfig} from '@playwright/test';
export default defineConfig({testDir:'./scripts',testMatch:'me-navigation.spec.ts',fullyParallel:false,outputDir:process.env.ME_UI_OUTPUT??'/tmp/canvas-me-browser',expect:{timeout:30000},use:{actionTimeout:30000,headless:true,launchOptions:{args:['--no-sandbox']}}});
