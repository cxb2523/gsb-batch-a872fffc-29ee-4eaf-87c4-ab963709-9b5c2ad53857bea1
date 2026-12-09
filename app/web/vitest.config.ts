import { defineConfig, mergeConfig } from 'vitest/config';
import viteConfig from './vite.config';

export default mergeConfig(
  viteConfig,
  defineConfig({
    test: {
      hookTimeout: 30_000,
      maxWorkers: process.env.CI ? 2 : undefined,
      globalSetup: ['./tests/e2e-build.ts'],
      setupFiles: ['./tests/platform.ts'],
    },
  }),
);
