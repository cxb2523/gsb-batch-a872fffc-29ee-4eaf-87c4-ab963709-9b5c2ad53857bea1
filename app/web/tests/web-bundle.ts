import { readdir, readFile } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Page } from 'playwright-core';
import { build } from 'vite';
import { inject } from 'vitest';
import type {} from './e2e-build';

const root = fileURLToPath(new URL('..', import.meta.url));
let cached: Promise<Map<string, string | Uint8Array>> | undefined;

async function readBundleDir(dir: string): Promise<Map<string, string | Uint8Array>> {
  const files = new Map<string, string | Uint8Array>();
  const visit = async (current: string): Promise<void> => {
    const entries = await readdir(current, { withFileTypes: true });
    await Promise.all(
      entries.map(async (entry) => {
        const full = join(current, entry.name);
        if (entry.isDirectory()) return visit(full);
        const key = '/' + relative(dir, full).replaceAll('\\', '/');
        files.set(key, await readFile(full));
      }),
    );
  };
  await visit(dir);
  return files;
}

/**
 * Load the shared web app bundle prepared by Vitest globalSetup (`tests/e2e-build.ts`),
 * falling back to an in-memory Vite build if a test file is invoked without globalSetup.
 */
export function loadWebBundle(): Promise<Map<string, string | Uint8Array>> {
  let dir: string | undefined;
  try {
    dir = inject('webBundleDir');
  } catch {
    dir = undefined;
  }
  if (dir) return (cached ??= readBundleDir(dir));
  return (cached ??= build({
    root,
    configFile: false,
    publicDir: false,
    logLevel: 'error',
    define: { 'import.meta.env.VITE_CANVAS_MOCK': 'undefined' },
    esbuild: { jsx: 'automatic' },
    build: { target: 'es2022', minify: false, write: false },
  }).then((out) => {
    if (!('output' in out)) throw Error('Missing web bundle');
    return new Map(out.output.map((f) => ['/' + f.fileName, f.type === 'chunk' ? f.code : f.source]));
  }));
}

/** Read a single RGBA pixel from a canvas via a 1×1 `willReadFrequently` helper canvas. */
export async function readCanvasPixel(page: Page, selector: string, x: number, y: number): Promise<number[]> {
  return page
    .locator(selector)
    .first()
    .evaluate(
      (el, pt) => {
        const c = el as HTMLCanvasElement,
          r = c.getBoundingClientRect();
        const sx = Math.min(c.width - 1, Math.max(0, Math.floor(((pt.x - r.left) * c.width) / r.width))),
          sy = Math.min(c.height - 1, Math.max(0, Math.floor(((pt.y - r.top) * c.height) / r.height)));
        const out = document.createElement('canvas');
        out.width = 1;
        out.height = 1;
        const ctx = out.getContext('2d', { willReadFrequently: true })!;
        ctx.drawImage(c, sx, sy, 1, 1, 0, 0, 1, 1);
        return [...ctx.getImageData(0, 0, 1, 1).data];
      },
      { x, y },
    );
}
