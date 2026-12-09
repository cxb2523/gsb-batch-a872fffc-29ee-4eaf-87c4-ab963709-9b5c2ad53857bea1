import { runInNewContext } from 'node:vm';
import { expect } from 'vitest';
import { API_PORT, BRIDGE_PATH, DEV_PORT, HOST, HTML_PORT } from '@sakkan/shared';
import { createSandbox } from '../src/sandbox/server.js';
import { test as withWork } from './fixture.js';

const allowed = `http://${HOST}:${API_PORT}`;
const dev = `http://localhost:${DEV_PORT}`;
const other = 'https://example.org';
const png = 'data:image/png;base64,AA==';

function bridge(script: string, referrer: string, ancestor?: string, framed = true) {
  const sent: unknown[][] = [],
    raf: (() => void)[] = [],
    listeners = new Map<string, (event?: unknown) => void>();
  const canvases: unknown[] = [];
  const main = { postMessage: (...args: unknown[]) => sent.push(args) };
  const window = { __sakkanReady: false, parent: framed ? main : undefined, innerWidth: 100, innerHeight: 100 };
  if (!framed) Object.assign(window, { parent: window });
  runInNewContext(script, {
    window,
    parent: window.parent,
    document: { referrer, readyState: 'loading', querySelectorAll: () => canvases },
    location: { ancestorOrigins: ancestor ? [ancestor] : [] },
    URL,
    addEventListener: (type: string, handle: (event?: unknown) => void) => listeners.set(type, handle),
    requestAnimationFrame: (callback: () => void) => raf.push(callback),
  });
  return { window, main, sent, raf, canvases, listeners };
}

const it = withWork.extend<{ script: string }>({
  script: async ({ f }, use) => {
    const sandbox = createSandbox(f.works, { dev: true });
    try {
      const res = await sandbox.inject({ url: BRIDGE_PATH, headers: { host: `localhost:${HTML_PORT}` } });
      expect(res.statusCode).toBe(200);
      expect(res.headers['content-type']).toMatch(/javascript/);
      expect(res.headers['cache-control']).toBe('no-cache');
      expect(res.headers['content-security-policy']).toContain('frame-ancestors');
      await use(res.body);
    } finally {
      await sandbox.close();
    }
  },
});

it('bridge posts ready and Escape only to the allowed parent origin', ({ script }) => {
  for (const [referrer, ancestor, target] of [
    [`${allowed}/canvas`, undefined, allowed],
    ['', dev, dev],
  ]) {
    const b = bridge(script, referrer!, ancestor);
    expect(b.window.__sakkanReady).toBe(false);
    b.listeners.get('load')?.();
    b.listeners.get('keydown')?.({ key: 'Enter' });
    b.listeners.get('keydown')?.({ key: 'Escape' });
    expect(b.window.__sakkanReady).toBe(true);
    expect(b.sent).toEqual([
      [{ type: 'sakkan:ready' }, target],
      [{ type: 'sakkan:key', key: 'Escape' }, target],
    ]);
  }
});

it('bridge ignores untrusted sources and captures visible canvases on the next frame', ({ script }) => {
  const b = bridge(script, allowed);
  const message = b.listeners.get('message')!;
  const data = { type: 'sakkan:capture', id: 'request' };
  message({ origin: allowed, source: {}, data });
  message({ origin: dev, source: b.main, data });
  message({ origin: allowed, source: b.main, data: { ...data, id: 1 } });
  message({ origin: allowed, source: b.main, data: null });
  expect(b.raf).toHaveLength(0);
  b.canvases.push({
    getBoundingClientRect: () => ({ left: -30, top: 0, right: 79, bottom: 100 }),
    toDataURL: () => png,
  });
  const capture = (expected: string | null) => {
    message({ origin: allowed, source: b.main, data });
    expect(b.sent).toEqual([]);
    expect(b.raf).toHaveLength(1);
    b.raf.shift()!();
    expect(b.sent.pop()).toEqual([{ type: 'sakkan:captured', id: 'request', png: expected }, allowed]);
  };
  capture(null);
  const canvas = { getBoundingClientRect: () => ({ left: 0, top: 0, right: 80, bottom: 100 }), toDataURL: () => png };
  b.canvases.push(canvas);
  capture(png);
  canvas.toDataURL = () => {
    throw new Error('not readable');
  };
  capture(null);
});

it('bridge marks top-level previews ready without addressing an unknown origin', ({ script }) => {
  for (const [referrer, ancestor, framed] of [
    [other, undefined, true],
    [allowed, other, true],
    [allowed, undefined, false],
  ] as const) {
    const b = bridge(script, referrer, ancestor, framed);
    b.listeners.get('load')?.();
    b.listeners.get('keydown')?.({ key: 'Escape' });
    expect(b.window.__sakkanReady).toBe(true);
    expect(b.sent).toEqual([]);
  }
});
