import {defineConfig} from '@playwright/test';
export default defineConfig({testDir:'./scripts',testMatch:'graph-collapse-flow.spec.ts',fullyParallel:false,expect:{timeout:30000},outputDir:'/tmp/canvas-graph-collapse-results',use:{headless:true,launchOptions:{args:['--no-sandbox','--enable-webgl','--use-gl=angle','--use-angle=swiftshader','--enable-unsafe-swiftshader']}}});
