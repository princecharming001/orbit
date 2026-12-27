import { defineConfig } from 'vitest/config';
import base from '../vitest.config.ts';

export default defineConfig({
  ...base,
  test: {
    ...base.test,
    include: ['evals/**/*.eval.ts'],
    hookTimeout: 300_000,
    maxConcurrency: 50,
  },
});
