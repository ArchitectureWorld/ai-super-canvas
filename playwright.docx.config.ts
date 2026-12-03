import {defineConfig} from '@playwright/test';
export default defineConfig({testDir:'./scripts',testMatch:'docx-*.spec.ts',fullyParallel:false,expect:{timeout:30000},outputDir:process.env.DOCX_TEST_OUTPUT??'/tmp/canvas-docx-results',use:{headless:true,launchOptions:{args:['--no-sandbox']}}});
