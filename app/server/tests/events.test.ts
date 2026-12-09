import { get } from 'node:http';
import { expect } from 'vitest';
import { eventSchema } from '@sakkan/shared';
import { test, host } from './fixture.js';

// Use a real socket for an intentionally unending response; inject buffers until end.
test('SSE replays, remains live across rename, honors Last-Event-ID, resets large gaps', async ({ f }) => {
  const w = await f.success('createWork', {}, {}),
    p = { id: w.id },
    h = f.works.get(w.id);
  await f.success('createItem', p, { kind: 'note' });
  const addr = await f.app.listen({ host: '127.0.0.1', port: 0 });
  async function next(query: string, last?: string, whileOpen?: () => Promise<void>) {
    const controller = new AbortController(),
      timeout = setTimeout(() => controller.abort(), 3000);
    try {
      const res = await new Promise<import('node:http').IncomingMessage>((resolve, reject) => {
        get(
          `${addr}/api/works/${w.id}/events${query}`,
          {
            headers: { host, cookie: `sakkan=${f.cookie}`, ...(last ? { 'last-event-id': last } : {}) },
            signal: controller.signal,
          },
          resolve,
        ).once('error', reject);
      });
      expect(res.statusCode).toBe(200);
      expect(res.headers['content-type']).toBe('text/event-stream');
      await whileOpen?.();
      let text = '';
      for await (const chunk of res) {
        text += chunk;
        const m = /id: (\d+)\nevent: ([^\n]+)\ndata: (.+)\n\n/.exec(text);
        if (m) {
          const e = eventSchema.parse(JSON.parse(m[3]));
          expect(e.seq).toBe(Number(m[1]));
          expect(e.type).toBe(m[2]);
          return e;
        }
      }
      throw new Error('No event');
    } finally {
      clearTimeout(timeout);
      controller.abort();
    }
  }
  expect((await next('?after=0')).type).toBe('item.created');
  expect((await next('?after=1')).type).toBe('history.updated');
  expect(
    (
      await next('?after=0', '2', async () => {
        await f.success('patchWork', p, { title: 'rename' });
      })
    ).type,
  ).toBe('work.updated');
  h.db.exec(`WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<1000)
    INSERT INTO events(type,payload_json,created_at) SELECT 'snapshot.reset','{}',datetime('now') FROM n`);
  expect(await next('?after=0')).toEqual({ seq: 1003, type: 'snapshot.reset', payload: {} });
});
