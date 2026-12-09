import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'vite';
import type { TestProject } from 'vitest/node';

declare module 'vitest' {
  export interface ProvidedContext {
    webBundleDir?: string;
  }
}

const root = fileURLToPath(new URL('..', import.meta.url));

/** Build the production web app once per Vitest run so browser E2E suites share one bundle. */
export async function setup(project: TestProject) {
  const dir = await mkdtemp(join(process.env.SAKKAN_TEST_TMP ?? tmpdir(), 'sakkan-web-bundle-'));
  try {
    await build({
      root,
      configFile: false,
      publicDir: false,
      logLevel: 'error',
      define: { 'import.meta.env.VITE_CANVAS_MOCK': 'undefined' },
      esbuild: { jsx: 'automatic' },
      build: { target: 'es2022', minify: false, outDir: dir, emptyOutDir: true },
    });
  } catch (error) {
    await rm(dir, { recursive: true, force: true, maxRetries: 5 });
    throw error;
  }
  project.provide('webBundleDir', dir);
  return async () => {
    await rm(dir, { recursive: true, force: true, maxRetries: 5 });
  };
}
