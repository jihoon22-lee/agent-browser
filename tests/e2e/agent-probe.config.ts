import { defineConfig } from '@playwright/test';
// Explicit opt-in only (tests/agent/live/run-live.mjs --probe); never part of the deterministic CI testMatch.
export default defineConfig({testDir:'.',testMatch:'agent-probe.spec.ts',workers:1,retries:0,timeout:4*60*60_000,reporter:'list',outputDir:'.artifacts/agent-probe'});
