import { defineConfig } from 'vitest/config';

/** One file at a time: they share one database. */
export default defineConfig({ test: { include: ['db/**/*.dbtest.ts'], fileParallelism: false, testTimeout: 15_000, hookTimeout: 15_000 } });
