import { expect } from 'vitest';
import { join } from 'node:path';
import { test as it, type TestEnv } from './fixture.js';
import { png } from './discussion-fixture.js';
import { mp4 } from './video-fixture.js';
import { openDb } from '../src/db/schema.js';
import { dropThreadAnchors } from './migration-fixture.js';
const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="12" height="8"/>');
it('serves SVG with a restrictive CSP and renders its thumbnail', async ({ f }) => {
  const { id } = await f.success('createWork', {}, {});
  const res = await f.upload(id, svg, 'mark.svg');
  const { version } = res.json();
  const blob = await f.call('getBlob', { id, sha: version.blob_sha });
  expect(blob.headers['content-security-policy']).toBe("default-src 'none'; style-src 'unsafe-inline'; img-src data:");
  expect((await f.call('getThumb', { id, sha: version.blob_sha, size: 320 })).statusCode).toBe(200);
});
for (const origin of ['http://127.0.0.1:8801', 'http://localhost:8801'])
  it(`blocks ${origin} for reads, writes and preflight`, async ({ f }) => {
    for (const method of ['GET', 'POST', 'OPTIONS'] as const)
      expect((await f.inject({ method, url: '/api/health', headers: { origin } })).statusCode).toBe(403);
  });
async function poster(f: TestEnv, name: string, media: Buffer) {
  const { id } = await f.success('createWork', {}, {});
  const res = await f.upload(id, media, name);
  expect(res.statusCode, res.body).toBe(200);
  const { item, version } = res.json();
  const payload = await png(12, 8, '#aaa');
  const put = (bytes = payload, itemId = item.id) =>
    f.inject({
      url: `/api/works/${id}/items/${itemId}/versions/${version.id}/poster`,
      method: 'PUT',
      headers: { 'content-type': 'image/png' },
      payload: bytes,
    });
  return { id, item, version, put };
}
for (const [name, media] of [
  ['movie.mp4', mp4()],
  ['document.html', Buffer.from('<p>Hello</p>')],
] as const)
  it(`allows one PNG poster for ${name} and publishes version.updated`, async ({ f }) => {
    const { id, version, put } = await poster(f, name, media);
    const posted = await put();
    expect(posted.statusCode, posted.body).toBe(200);
    expect((await put()).statusCode).toBe(409);
    expect((await f.call('getThumb', { id, sha: posted.json().poster_sha, size: 320 })).statusCode).toBe(200);
    const events = f.works.get(id).db.prepare("SELECT payload_json FROM events WHERE type='version.updated'").all();
    expect(events.map((e) => JSON.parse(String(e.payload_json)))).toEqual([
      expect.objectContaining({ id: version.id, poster_sha: posted.json().poster_sha }),
    ]);
    expect((await f.success('getWork', { id })).items[0].current_version?.poster_sha).toBe(posted.json().poster_sha);
  });
it('rejects a poster on a non-video/non-page version', async ({ f }) => {
  const { put } = await poster(f, 'mark.svg', svg);
  expect((await put()).statusCode).toBe(400);
});
it('rejects a non-PNG poster and the wrong item before assigning it', async ({ f }) => {
  const { put } = await poster(f, 'movie.mp4', mp4());
  expect((await put(svg)).statusCode).toBe(400);
  expect((await put(undefined, '01J00000000000000000000000')).statusCode).toBe(404);
  expect((await put()).statusCode).toBe(200);
});
it('upgrades a pre-media work database in place and preserves its version rows', async ({ f }) => {
  const { id } = await f.success('createWork', {}, {});
  const { version } = (await f.upload(id, await png(2, 3, 'red'), 'old.png')).json();
  const h = f.works.get(id),
    path = join(h.dir, 'work.db');
  h.close();
  const db = openDb(path);
  try {
    db.exec(
      `${dropThreadAnchors} DROP TABLE permission_requests; ALTER TABLE versions DROP COLUMN media_json; ALTER TABLE versions DROP COLUMN poster_sha; ALTER TABLE selections DROP COLUMN context_json; ALTER TABLE messages DROP COLUMN claimed_at; DELETE FROM schema_version WHERE version>=10`,
    );
  } finally {
    db.close();
  }
  const upgraded = openDb(path);
  try {
    expect(upgraded.prepare('SELECT poster_sha,media_json,width FROM versions WHERE id=?').get(version.id)).toEqual({
      poster_sha: null,
      media_json: null,
      width: 2,
    });
    expect(
      upgraded
        .prepare('PRAGMA table_info(selections)')
        .all()
        .map((r) => r.name),
    ).toContain('context_json');
  } finally {
    upgraded.close();
  }
});
