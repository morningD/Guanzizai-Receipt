import { defineConfig } from 'vitest/config';
export default defineConfig({ test: { include: ['evals/recognition-perf.eval.ts'], testTimeout: 600_000, hookTimeout: 30_000 } });
