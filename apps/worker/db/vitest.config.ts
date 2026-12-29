import { defineConfig } from 'vitest/config';

/** One file at a time: they share one database. */
export default defineConfig({ test: { include: ['db/**/*.dbtest.ts'], fileParallelism: false, testTimeout: 60_000, hookTimeout: 60_000 } });
