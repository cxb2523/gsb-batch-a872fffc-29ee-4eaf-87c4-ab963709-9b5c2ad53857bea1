import { beforeAll, afterAll, describe, expect, it } from 'vitest';
import { chromium, type Browser, type Page } from 'playwright-core';
import { build } from 'vite';
import { fileURLToPath } from 'node:url';
import {
  compositeLayerIntoBuffer,
  PSD_BLEND_MODES,
  initialPsdState,
  type PsdLayerNode,
  type PsdManifest,
  type PsdViewState,
} from '@sakkan/shared';
import { pendingState } from '../src/canvas/psd/pendingState';
import type { PsdPixels, renderPsd } from '../src/canvas/psd/compositor';
import type { mediaFrame } from '../src/canvas/media/MediaPicture';
import type { MediaSession } from '../src/canvas/media/session';
import type * as store from '../src/canvas/psd/psdStore';

declare global {
  interface Window {
    psd: {
      renderPsd: typeof renderPsd;
      mediaFrame: typeof mediaFrame;
      MediaSession: typeof MediaSession;
      bind: (id: string, item: string, v: string) => void;
      state: typeof store;
      doc?: store.PsdDocument;
    };
    contexts: WebGL2RenderingContext[];
    lose: WEBGL_lose_context;
  }
}
const root = fileURLToPath(new URL('..', import.meta.url));
let browser: Browser, page: Page;
const address = 'http://127.0.0.1:34123';
const work = '01H00000000000000000000001',
  item = '01H00000000000000000000002',
  version = '01H00000000000000000000003';
const entry = `import {renderPsd} from '/src/canvas/psd/compositor.ts';
import {mediaFrame} from '/src/canvas/media/MediaPicture.tsx';import {MediaSession} from '/src/canvas/media/session.ts';
import * as state from '/src/canvas/psd/psdStore.ts';import {createRoot} from 'react-dom/client';import {createElement} from 'react';
const bind=(id,item,v)=>{function Probe(){window.psd.doc=state.usePsdDocument(id,item,v);return null;}createRoot(document.body.appendChild(document.createElement('div'))).render(createElement(Probe));};
window.psd={renderPsd,mediaFrame,MediaSession,bind,state};`;
beforeAll(async () => {
  const bundle = await build({
    root,
    configFile: false,
    publicDir: false,
    logLevel: 'error',
    esbuild: { jsx: 'automatic' },
    define: { 'import.meta.env.VITE_CANVAS_MOCK': 'undefined' },
    plugins: [
      {
        name: 'psd-browser',
        resolveId(id) {
          if (id === 'psd-test') return '\0psd-test';
        },
        load(id) {
          if (id === '\0psd-test') return entry;
        },
      },
    ],
    build: {
      target: 'es2022',
      minify: false,
      write: false,
      rollupOptions: { input: 'psd-test', output: { inlineDynamicImports: true } },
    },
  });
  if (!('output' in bundle)) throw Error('Missing browser bundle');
  const js = bundle.output.find((v) => v.type === 'chunk')!;
  const args = ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'];
  browser = await chromium
    .launch({
      ...(process.env.SAKKAN_CHROME ? { executablePath: process.env.SAKKAN_CHROME } : { channel: 'chrome' }),
      args,
    })
    .catch(() => chromium.launch({ args }));
  page = await browser.newPage();
  page.on('pageerror', (e) => console.error(e));
  page.on('console', (m) => {
    if (m.type() === 'warning' && m.text().startsWith('PSD')) console.warn(m.text());
  });
  await page.addInitScript(() => {
    window.contexts = [];
    const get = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function (...args: unknown[]) {
      const ctx = Reflect.apply(get, this, args);
      if (ctx && args[0] === 'webgl2') window.contexts.push(ctx);
      return ctx;
    } as typeof get;
  });
  await page.route(address + '/**', (route) =>
    route.request().url().endsWith('bundle.js')
      ? route.fulfill({ contentType: 'text/javascript', body: js.code })
      : route.fulfill({
          contentType: 'text/html',
          body: '<!doctype html><script type="module" src="/bundle.js"></script>',
        }),
  );
  await page.goto(address);
  await page.waitForFunction(() => !!window.psd);
}, 60_000);
afterAll(async () => {
  await browser?.close();
});
const box = { left: 0, top: 0, right: 3, bottom: 2 };
function layer(id: string, extra: Partial<PsdLayerNode> = {}): PsdLayerNode {
  return {
    id,
    name: id,
    kind: 'pixel',
    bbox: box,
    visible: true,
    opacity: 1,
    fillOpacity: 1,
    transparencyShapesLayer: true,
    blendMode: 'normal',
    clipping: false,
    blendClippedElements: true,
    assets: { proxy: id + '.png', original: id + '-original.png', thumbnail: id + '-thumb.png' },
    ...extra,
  };
}
const tex = {
  'b.png': [5, 128, 201, 255, 168, 55, 246, 150, 16, 212, 182, 128, 211, 157, 33, 70, 250, 71, 19, 255, 80, 99, 65, 33],
  's.png': [
    255, 12, 118, 255, 72, 208, 90, 157, 210, 15, 111, 0, 26, 192, 38, 101, 86, 147, 98, 219, 222, 133, 90, 118,
  ],
  'k.png': [127, 127, 127, 255, 32, 32, 32, 255],
  'n.png': [250, 250, 250, 255, 80, 80, 80, 255],
};
const delta = (a: number[], b: number[] | Uint8Array) => Math.max(...a.map((v, i) => Math.abs(v - b[i])));
function pixels(name: string) {
  const a = tex[name as keyof typeof tex];
  if (!a) throw Error(`Unexpected non-proxy asset: ${name}`);
  return { width: name === 'n.png' ? 1 : name === 'k.png' ? 2 : 3, height: name === 'k.png' ? 1 : 2, data: a };
}
const assets = Object.fromEntries(Object.keys(tex).map((k) => [k, pixels(k)]));
async function compare(cases: { name: string; layers: PsdLayerNode[]; ruby?: string }[]) {
  return page.evaluate(
    async ({ cases, assets }) => {
      const result: { name: string; gpu: number[]; cpu: number[]; engine: string }[] = [];
      for (const { name, layers, ruby } of cases) {
        const r = {
          width: 3,
          height: 2,
          layers,
          namespace: 'fixture:' + name,
          maskPreviewLayerId: ruby,
          load: async (name: string): Promise<PsdPixels> => ({
            ...assets[name],
            data: Uint8Array.from(assets[name].data),
          }),
        };
        const g = await window.psd.renderPsd(r, { raw: true }),
          c = await window.psd.renderPsd(r, { raw: true, cpu: true });
        result.push({ name, gpu: [...g.data!], cpu: [...c.data!], engine: g.engine });
      }
      return result;
    },
    { cases, assets },
  );
}
const mask = {
  bbox: { left: 1, top: 0, right: 3, bottom: 1 },
  defaultColor: 0 as const,
  disabled: false,
  fromVectorData: false,
  density: 0.8,
  feather: 0,
  proxyAsset: 'k.png',
};
const realMask = {
  ...mask,
  bbox: { left: 1, top: 0, right: 2, bottom: 2 },
  proxyAsset: 'n.png',
  density: 1,
  fromVectorData: true,
};
const manifest: PsdManifest = {
  schemaVersion: 1,
  isPsb: false,
  sourceSoftwareHint: 'fixture',
  width: 3,
  height: 2,
  colorMode: 'RGB',
  bitsPerChannel: 8,
  workingColorSpace: 'sRGB',
  hasCompositePreview: true,
  layers: [layer('b'), layer('s', { mask, realMask })],
  layerComps: [],
  capabilitiesReport: {
    hasAdjustmentLayers: false,
    hasPassThroughWithAlphaOrMask: false,
    hasUnflattenedLinkedSmartObjects: false,
    hasUnsupportedEffects: false,
  },
};
it('rebases pending PSD fields without reverting remote edits on the same layer', () => {
  const base = { ...initialPsdState(manifest), overrides: { b: { visible: false } } };
  const remote = { ...base, overrides: { b: { visible: false, opacity: 0.5 }, s: { fillOpacity: 0.7 } } };
  expect(pendingState(base, { ...base, overrides: { b: { visible: true } } }, remote, manifest).overrides).toEqual({
    b: { visible: true, opacity: 0.5 },
    s: { fillOpacity: 0.7 },
  });
  expect(pendingState(base, { ...base, overrides: {} }, remote, manifest).overrides).toEqual({
    b: { opacity: 0.5 },
    s: { fillOpacity: 0.7 },
  });
});

describe('real Chromium PSD compositor', () => {
  it('matches shared RGBA8 on all 27 modes, both tsly settings, partial Fill and Opacity; all documents share one context', async () => {
    const cases = PSD_BLEND_MODES.flatMap((mode) =>
      [true, false].map((tsly) => ({
        name: mode + tsly,
        layers: [
          layer('b'),
          layer('s', { blendMode: mode, transparencyShapesLayer: tsly, fillOpacity: 0.69, opacity: 0.92 }),
        ],
      })),
    );
    const results = await compare(cases);
    let max = 0;
    for (const [index, { name, gpu, cpu, engine }] of results.entries()) {
      const l = cases[index].layers[1],
        ref = compositeLayerIntoBuffer(Uint8Array.from(tex['b.png']), Uint8Array.from(tex['s.png']), {
          ...l,
          seed: 's'.charCodeAt(0),
          width: 3,
        });
      expect(engine, name).toBe('webgl2');
      expect(cpu, name).toEqual([...ref]);
      const error = delta(gpu, ref);
      max = Math.max(error, max);
      expect(error, name).toBeLessThanOrEqual(2);
    }
    expect(await page.evaluate(() => window.contexts.length)).toBe(1);
    console.info(`27 modes × 2 tsly: max RGBA byte error = ${max}`);
  }, 30_000);
  it('composes tight dual masks, masked pass-through snapshots, isolated groups, overlay and consecutive clips on a folder union alpha', async () => {
    const masks = { mask, realMask },
      child = layer('s', { ...masks, blendMode: 'screen', opacity: 0.8 }),
      group = layer('folder', {
        assets: undefined,
        kind: 'group',
        children: [layer('s'), child],
        ...masks,
        fillOpacity: 0.7,
        opacity: 0.63,
      });
    const cases = [
      { name: 'mask', layers: manifest.layers },
      { name: 'ruby', layers: manifest.layers, ruby: 's' },
      {
        name: 'mask disabled',
        layers: [
          layer('b'),
          layer('s', { mask: { ...mask, disabled: true }, realMask: { ...realMask, disabled: true } }),
        ],
      },
      { name: 'pass through', layers: [layer('b'), { ...group, blendMode: 'pass through' }] },
      { name: 'isolated', layers: [layer('b'), group] },
      ...[false, true].flatMap((clip) =>
        ['pass through', 'multiply'].map((blendMode) => ({
          name: blendMode + clip,
          layers: [
            layer('b'),
            { ...group, blendMode, blendClippedElements: clip },
            layer('s', { clipping: true, blendMode: 'difference' }),
            layer('b', { clipping: true, opacity: 0.58 }),
          ],
        })),
      ),
      {
        name: 'overlay',
        layers: [
          layer('b'),
          layer('s', {
            effects: { solidFill: [{ color: { r: 8, g: 240, b: 80 }, opacity: 0.65, blendMode: 'linear dodge' }] },
          }),
        ],
      },
    ];
    const results = await compare(cases);
    let max = 0;
    for (const { name, engine, gpu, cpu } of results) {
      expect(engine).toBe('webgl2');
      const error = delta(gpu, cpu);
      expect(error, name).toBeLessThanOrEqual(2);
      max = Math.max(max, error);
    }
    const result = (name: string) => results.find((s) => s.name === name)!.gpu;
    // Density .8 leaves 20% coverage outside mask A. Outside mask B (full density), black wins.
    const combinedMask = new Uint8Array([
      0,
      Math.round((Math.round(255 + (127 - 255) * 0.8) * 250) / 255),
      0,
      0,
      Math.round((51 * 80) / 255),
      0,
    ]);
    expect(
      delta(
        result('mask'),
        compositeLayerIntoBuffer(Uint8Array.from(tex['b.png']), Uint8Array.from(tex['s.png']), {
          width: 3,
          mask: combinedMask,
        }),
      ),
    ).toBeLessThanOrEqual(1);
    expect(result('ruby')).not.toEqual(result('mask'));
    expect(result('isolated')).not.toEqual(result('pass through'));
    expect(result('mask disabled')).not.toEqual(result('mask'));
    expect(result('multiplytrue')).not.toEqual(result('multiplyfalse'));
    console.info(`groups, consecutive clips, masks, overlay: max RGBA byte error = ${max}`);
  });
  it('keeps per-document output and mediaFrame snapshots independent of later draws (including Y orientation)', async () => {
    const result = await page.evaluate(
      async ({ assets, item, version, work }) => {
        const render = async (name: string) => {
          const px = assets[name];
          const l = {
            id: 'p',
            name: 'p',
            kind: 'pixel',
            visible: true,
            opacity: 1,
            fillOpacity: 1,
            blendMode: 'normal',
            transparencyShapesLayer: true,
            blendClippedElements: true,
            clipping: false,
            bbox: { left: 0, top: 0, right: 3, bottom: 2 },
            assets: { original: name, proxy: name, thumbnail: name },
          } as PsdLayerNode;
          return window.psd.renderPsd({
            width: 3,
            height: 2,
            namespace: 'canvas:' + name,
            layers: [l],
            load: async () => ({ ...px, data: new Uint8Array(px.data) }),
          });
        };
        const first = await render('b.png'),
          canvas = first.canvas!,
          session = new window.psd.MediaSession(),
          remove = session.bindPsdFrame(item + ':' + version, canvas)!;
        const frame = await window.psd.mediaFrame(
          {
            id: work,
            t: {
              id: item,
              current_version_id: version,
              current_version: { mime: 'image/vnd.adobe.photoshop' },
            } as never,
            quality: 'original',
            width: 3,
            height: 2,
          },
          session,
        );
        await render('s.png');
        const read = (c: HTMLCanvasElement) => [...c.getContext('2d')!.getImageData(0, 0, 3, 2).data];
        const before = read(canvas);
        canvas.getContext('2d')!.clearRect(0, 0, 3, 2);
        remove();
        const reference = document.createElement('canvas');
        reference.width = 3;
        reference.height = 2;
        const ctx = reference.getContext('2d')!;
        ctx.putImageData(new ImageData(new Uint8ClampedArray(assets['b.png'].data), 3, 2), 0, 0);
        return {
          before,
          displayedReference: read(reference),
          snapshot: read(frame!.image as HTMLCanvasElement),
          count: session.frames.size,
          contexts: window.contexts.length,
          engine: first.engine,
        };
      },
      { assets, item, version, work },
    );
    expect(result.engine).toBe('webgl2');
    expect(result.count).toBe(0);
    expect(result.contexts).toBe(1);
    expect(result.before).toEqual(result.snapshot);
    // Both display surfaces have premultiplied backing; raw straight RGBA is compared separately above.
    expect(delta(result.before, result.displayedReference)).toBeLessThanOrEqual(2);
  });
  it('renders the poster without a GL allocation, persists trailing scrubs and restores solo without persisting it', async () => {
    await page.reload();
    await page.waitForFunction(() => !!window.psd);
    let state = initialPsdState(manifest);
    const patches: PsdViewState[] = [];
    await page.route('**/api/works/*/items/*/psd', (route) =>
      route.fulfill({ json: { version_id: version, manifest, state } }),
    );
    await page.route('**/api/works/*/items/*/psd/state', (route) => {
      const { expected_version_id, expected_updated_at, ...fields } = route.request().postDataJSON();
      expect(expected_version_id).toBe(version);
      state = { ...state, ...fields };
      patches.push(state);
      return route.fulfill({ json: { state, version_id: version } });
    });
    const pngs = await page.evaluate(
      ({ assets }) =>
        Object.fromEntries(
          Object.entries(assets).map(([key, v]) => {
            const c = document.createElement('canvas');
            c.width = v.width;
            c.height = v.height;
            c.getContext('2d')!.putImageData(new ImageData(new Uint8ClampedArray(v.data), v.width, v.height), 0, 0);
            return [key, c.toDataURL().split(',')[1]];
          }),
        ),
      { assets },
    );
    await page.route('**/psd-assets/**', (route) =>
      route.fulfill({
        contentType: 'image/png',
        body: Buffer.from(pngs[route.request().url().split('/').at(-1)!], 'base64'),
      }),
    );
    await page.evaluate(([w, i, v]) => window.psd.bind(w, i, v), [work, item, version]);
    await page.waitForFunction(() => !!window.psd.doc?.manifest);
    expect(await page.evaluate(() => window.contexts.length)).toBe(0);
    await page.evaluate(() => {
      const { state: s, doc } = window.psd;
      s.toggleLayerVisibility(doc!, 's');
      for (const opacity of [0.5, 0.6, 0.73]) s.setLayerOpacity(doc!, 'b', opacity);
    });
    await page.waitForFunction(() => !!window.psd.doc?.canvas);
    await expect.poll(() => patches.length).toBe(1);
    expect(state.overrides.b.opacity).toBe(0.73);
    const before = await page.evaluate(() => JSON.stringify(window.psd.doc!.state));
    await page.evaluate(() => window.psd.state.toggleSolo(window.psd.doc!, 's'));
    await page.waitForFunction(() => window.psd.doc?.layers[1].visible && !window.psd.doc?.layers[0].visible);
    await page.evaluate(() => window.psd.state.toggleSolo(window.psd.doc!, 's'));
    await page.waitForFunction(() => !window.psd.doc?.soloLayerId);
    expect(await page.evaluate(() => JSON.stringify(window.psd.doc!.state))).toBe(before);
    expect(patches).toHaveLength(1);
    await page.evaluate(() => window.psd.state.toggleOriginalComposite(window.psd.doc!));
    await page.waitForFunction(() => window.psd.doc?.canvas === null);
  });
  it('uses the shared CPU path during context loss and reinitializes GL resources on the same canvas after restoration', async () => {
    const run = () =>
      page.evaluate(async (l) => {
        const r = {
          width: 3,
          height: 2,
          namespace: 'restore',
          layers: [l],
          load: async () => ({ width: 3, height: 2, data: new Uint8Array(24).fill(127) }),
        };
        const result = await window.psd.renderPsd(r, { raw: true });
        return { engine: result.engine, bytes: [...result.data!] };
      }, layer('restore'));
    const before = await run();
    expect(before.engine).toBe('webgl2');
    await page.evaluate(
      () =>
        new Promise<void>((resolve) => {
          const g = window.contexts[0];
          g.canvas.addEventListener('webglcontextlost', () => resolve(), { once: true });
          window.lose = g.getExtension('WEBGL_lose_context')!;
          window.lose.loseContext();
        }),
    );
    const lost = await run();
    expect(lost.engine).toBe('cpu');
    expect(lost.bytes).toEqual(before.bytes);
    await page.evaluate(
      () =>
        new Promise<void>((resolve) => {
          const g = window.contexts[0];
          g.canvas.addEventListener('webglcontextrestored', () => resolve(), { once: true });
          window.lose.restoreContext();
        }),
    );
    expect(await run()).toEqual(before);
    expect(await page.evaluate(() => window.contexts.length)).toBe(1);
  });
  it('refreshes a conflicting PATCH and keeps only newer local changes made in flight', async () => {
    await page.reload();
    await page.waitForFunction(() => !!window.psd);
    let stamp = 'a',
      remote = initialPsdState(manifest);
    await page.route('**/api/works/*/items/*/psd', (route) =>
      route.fulfill({ json: { manifest, state: remote, version_id: version, updated_at: stamp } }),
    );
    const first = Promise.withResolvers<import('playwright-core').Route>();
    await page.route('**/api/works/*/items/*/psd/state', (route) => {
      if (stamp === 'a') {
        first.resolve(route);
        return;
      }
      const { expected_updated_at, expected_version_id, ...state } = route.request().postDataJSON();
      expect(expected_updated_at).toBe('b');
      expect(expected_version_id).toBe(version);
      remote = state;
      stamp = 'c';
      return route.fulfill({ json: { state, version_id: version, updated_at: stamp } });
    });
    await page.evaluate(([w, i, v]) => window.psd.bind(w, i, v), [work, item, version]);
    await page.waitForFunction(() => window.psd.doc?.updatedAt === 'a');
    await page.evaluate(() => window.psd.state.setLayerOpacity(window.psd.doc!, 'b', 0.2));
    const request = await first.promise;
    await page.evaluate(() => window.psd.state.setLayerFill(window.psd.doc!, 's', 0.4));
    stamp = 'b';
    remote = { ...remote, useOriginalComposite: false, overrides: { b: { opacity: 0.9 }, s: { visible: false } } };
    await request.fulfill({ status: 409, json: { reason: '版本已變更' } });
    await page.waitForFunction(() => window.psd.doc?.updatedAt === 'c');
    expect(remote.overrides).toEqual({ b: { opacity: 0.9 }, s: { visible: false, fillOpacity: 0.4 } });
  });
});
