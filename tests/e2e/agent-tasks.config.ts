import { defineConfig } from '@playwright/test';
// Explicit opt-in only (pnpm test:agent-tasks); never part of the deterministic CI testMatch.
export default defineConfig({testDir:'.',testMatch:process.env.AB_TASKS_SPEC??'agent-tasks.spec.ts',workers:1,retries:0,timeout:5*60_000,expect:{timeout:10_000},reporter:'list',outputDir:'.artifacts/agent-tasks'});
