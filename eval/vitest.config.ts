import { defineConfig } from 'vitest/config';

export default defineConfig({ test: { include: [process.env.EVAL_FILE ?? 'eval/run.eval.ts'], testTimeout: 0, hookTimeout: 0 } });
