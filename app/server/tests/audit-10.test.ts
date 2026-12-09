import { mkdtemp, readFile, rm, unlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { ulid } from 'ulid';
import { expect, test as base } from 'vitest';
import type { FileRecord, Item, Version } from '@sakkan/shared';
import { Catalog, type WorkHandle } from '../src/works/catalog.js';
import { addVersion, archiveItem, createItem, patchItem, placeItem } from '../src/db/canvas.js';
import { turnInput } from '../src/agents/input.js';
import { createAgent, createSession } from '../src/db/agents.js';
import { createMessage } from '../src/db/discussion.js';
import { latest, replay } from '../src/db/events.js';
import { listHistory, undoRedo } from '../src/db/history.js';
import { addLayer } from '../src/db/layers.js';
import { duplicateItem } from '../src/db/layout.js';
import { getItem, versions } from '../src/db/records.js';
import { filePath, putFile, setPoster } from '../src/blobs/store.js';
import { revealItemPath } from '../src/http/item-export.js';
import { png, screenshot } from './discussion-fixture.js';
import { mp4 } from './video-fixture.js';

const test = base.extend<{ h: WorkHandle }>({
  h: async ({}, use) => {
    const root = await mkdtemp(join(process.env.SAKKAN_TEST_TMP || tmpdir(), 'audit-10-'));
    const catalog = new Catalog({ agentDir: root, root, platform: root, thumbs: root });
    try {
      await use(catalog.get(catalog.create().id));
    } finally {
      catalog.close();
      await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
  },
});
const read = (h: WorkHandle, item: Item) => getItem(h.db, h.id, item.id);
const pen = { tool: 'pen', width: 2, color: 'red', points: [0.5, 0.5] };
const ingest = (h: WorkHandle, filename: string, bytes: Buffer) =>
  putFile(h, { stream: Readable.from([bytes]), filename }, { kind: 'upload', original: filename });
function versionFields({ blob_sha, mime, width, height }: Version) {
  return { blob_sha, mime, width, height, source_tool: null, parent_version_id: null, gen_meta_json: null };
}
function fileFields(file: FileRecord) {
  return {
    blob_sha: file.sha,
    mime: file.mime,
    width: file.width,
    height: file.height,
    source_tool: null,
    parent_version_id: null,
    gen_meta_json: null,
  };
}

test('060: a stroke cannot be reapplied alone until its archived base is restored', ({ h }) => {
  const base = createItem(h, 'user', { kind: 'image', data_json: { name: '底稿' } });
  const child = createItem(h, 'user', { kind: 'stroke', parent_id: base.id, data_json: pen });
  const [mark, place] = listHistory(h);
  undoRedo(h, 'user', true, mark.id);
  undoRedo(h, 'user', true, place.id);
  const seq = latest(h);
  expect(() => undoRedo(h, 'user', false, mark.id)).toThrowError(
    expect.objectContaining({ statusCode: 409, message: expect.stringContaining('底稿') }),
  );
  expect(latest(h)).toBe(seq);
  expect(read(h, child).archived_at).not.toBeNull();
  expect(listHistory(h).map((step) => step.applied)).toEqual([false, false]);
  undoRedo(h, 'user', false, place.id);
  undoRedo(h, 'user', false, mark.id);
  expect(read(h, child).archived_at).toBeNull();
});

test('060: reapplying a single restore of a media item and its stroke is allowed', ({ h }) => {
  const base = createItem(h, 'user', { kind: 'image' });
  const child = createItem(h, 'user', { kind: 'stroke', parent_id: base.id, data_json: pen });
  archiveItem(h, 'user', base.id);
  archiveItem(h, 'user', base.id, false);
  undoRedo(h, 'user', true);
  undoRedo(h, 'user', false);
  expect([base, child].map((item) => read(h, item).archived_at)).toEqual([null, null]);
});

test('060: a layer cannot be reapplied while its owner is still archived', async ({ h }) => {
  const { file } = await ingest(h, 'image.png', await png(4, 4, 'white'));
  const { item } = placeItem(h, 'user', file);
  const { layer } = await addLayer(h, 'user', item.id, () => png(4, 4, 'red'), '紅');
  const [add, place] = listHistory(h);
  undoRedo(h, 'user', true, add.id);
  undoRedo(h, 'user', true, place.id);
  expect(() => undoRedo(h, 'user', false, add.id)).toThrowError(expect.objectContaining({ statusCode: 409 }));
  expect(h.db.prepare('SELECT archived_at FROM image_layers WHERE id=?').get(layer.id)?.archived_at).not.toBeNull();
});

test('068: undoing the first video version restores the image draft, and redo reselects video', async ({ h }) => {
  const item = createItem(h, 'user', { kind: 'image' });
  const { file } = await ingest(h, 'clip.mp4', mp4());
  const { version } = addVersion(h, 'user', item.id, fileFields(file));
  const current = { kind: 'video', current_version_id: version.id };
  expect(read(h, item)).toMatchObject(current);
  const [step] = listHistory(h);
  const history = h.db.prepare('SELECT forward_json,inverse_json FROM history WHERE id=?').get(step.id)!;
  expect(JSON.parse(String(history.forward_json))[0].changes).toEqual(current);
  const draft = { kind: 'image', current_version_id: null };
  expect(JSON.parse(String(history.inverse_json))[0].changes).toEqual(draft);
  h.close();
  undoRedo(h, 'user', true, step.id);
  expect(read(h, item)).toMatchObject(draft);
  undoRedo(h, 'user', false, step.id);
  expect(read(h, item)).toMatchObject(current);
});

test('138: source URLs are masked before initial and subsequent versions and events are stored', async ({ h }) => {
  const { file } = await ingest(h, 'page.html', Buffer.from('<p>hello</p>'));
  const publicUrl = 'https://example.org/p%20q?view=one%20two&view=three#nav';
  const query = 'access_Token|apiKEY|Secret|SIG|Signature|Auth|PassWORD|CREDENTIAL|X-Amz-Date|%74oken|%74oken'.split(
    '|',
  );
  const url = (redacted: boolean) =>
    `https://${redacted ? '' : 'sample-user:sample-pass@'}example.org/p%20q?view=one%20two&${query.map((key, i) => `${key}=${redacted ? 'REDACTED' : `sample-value-${i}`}`).join('&')}&view=three#nav`;
  const first = placeItem(h, 'user', file, { sourceUrl: url(false) });
  const add = (source_url: string) =>
    addVersion(h, 'user', first.item.id, {
      ...versionFields(first.version),
      gen_meta_json: { source_url, model: 'line art' },
    }).version;
  const second = add(url(false));
  const third = add(publicUrl);
  expect(first.version.gen_meta_json).toEqual({ source_url: url(true) });
  expect(second.gen_meta_json).toEqual({ source_url: url(true), model: 'line art' });
  expect(third.gen_meta_json?.source_url).toBe(publicUrl);
  const stored = versions(h.db, first.item.id);
  expect(stored.map((v) => v.gen_meta_json)).toEqual([first.version, second, third].map((v) => v.gen_meta_json));
  expect(
    replay(h, 0)
      .filter((e) => e.type === 'version.created')
      .map((e) => e.payload),
  ).toEqual(stored);
  expect(() => add('invalid source?token=sample-value')).toThrowError(expect.objectContaining({ statusCode: 400 }));
  expect(versions(h.db, first.item.id)).toHaveLength(3);
  const session = createSession(h, createAgent(h, { kind: 'pi', name: '審稿' }).id);
  const { thread, message, selections } = await createMessage(h, {
    session_id: session.id,
    client_key: ulid(),
    anchor_x: 0,
    anchor_y: 0,
    text: '請看這一版',
    selections: [
      {
        kind: 'element',
        item_id: first.item.id,
        world_rect_json: { x: 0, y: 0, w: 10, h: 10 },
        images: [{ item_id: first.item.id, version_id: second.id }],
        screenshot: await screenshot(),
      },
    ],
  });
  expect(selections[0].image_refs_json).toContain(url(true));
  const input = await turnInput(h, thread.id, message.id, false);
  expect(input.text).toContain(url(true));
  expect(input.text).not.toMatch(/sample-(?:user|pass|value)/);
});

test('215: null, absent and plain HTML metadata cannot erase the format of a Markdown bundle', async ({ h }) => {
  const text = '# 草稿\n![sample](https://static.example.org/a.png)\n';
  const { file, meta } = await ingest(h, 'note.md', Buffer.from(text));
  const { item, version } = placeItem(h, 'user', file, { media_json: meta.media_json });
  const fields = versionFields(version);
  for (const metadata of [{ media_json: null }, {}, { media_json: { csp_domains: ['https://example.org'] } }]) {
    const added = addVersion(h, 'user', item.id, { ...fields, ...metadata });
    expect(added.version.media_json).toEqual({ ...meta.media_json, ...metadata.media_json });
    expect(await readFile(revealItemPath(h, item.id), 'utf8')).toBe(text);
    // Simulate an earlier client that previously lost the format on the latest row.
    h.db.prepare('UPDATE versions SET media_json=? WHERE id=?').run('{"csp_domains":[]}', added.version.id);
  }
  await unlink(join(filePath(h, file), 'source.md'));
  expect(() => addVersion(h, 'user', item.id, fields)).toThrowError(
    expect.objectContaining({ statusCode: 400, message: expect.stringContaining('Markdown') }),
  );
  const plain = await ingest(h, 'plain.html', Buffer.from('<p>page</p>'));
  expect(() =>
    addVersion(h, 'user', item.id, {
      ...fileFields(plain.file),
      media_json: { format: 'markdown', csp_domains: [] },
    }),
  ).toThrowError(expect.objectContaining({ statusCode: 400 }));
});

test('217: PATCH can leave an unversioned draft empty, but cannot clear a versioned item', async ({ h }) => {
  const empty = createItem(h, 'user', { kind: 'html' });
  expect(patchItem(h, 'user', empty.id, { current_version_id: null }).current_version_id).toBeNull();
  const { file } = await ingest(h, 'page.html', Buffer.from('<p>hello</p>'));
  const { item, version } = placeItem(h, 'user', file);
  const seq = latest(h);
  expect(() => patchItem(h, 'user', item.id, { current_version_id: null, x: 99, rev: item.rev })).toThrowError(
    expect.objectContaining({ statusCode: 400 }),
  );
  expect(latest(h)).toBe(seq);
  expect(read(h, item)).toEqual(item);
  expect(patchItem(h, 'user', item.id, { current_version_id: version.id }).current_version_id).toBe(version.id);
});

test('221: invisible strokes do not enter item or history storage; a single pen point does', ({ h }) => {
  const base = createItem(h, 'user', { kind: 'image' });
  const child = createItem(h, 'user', { kind: 'stroke', parent_id: base.id, data_json: pen });
  const seq = latest(h);
  const invalid = { ...pen, tool: 'arrow' };
  expect(() => createItem(h, 'user', { kind: 'stroke', parent_id: base.id, data_json: invalid })).toThrowError(
    expect.objectContaining({ statusCode: 400 }),
  );
  expect(() => patchItem(h, 'user', child.id, { data_json: invalid })).toThrowError(
    expect.objectContaining({ statusCode: 400 }),
  );
  expect(listHistory(h)).toHaveLength(2);
  expect(read(h, child).data_json).toEqual(pen);
  expect(latest(h)).toBe(seq);
  // A pre-fix row can still be read and archived rather than preventing the work from opening.
  h.db.prepare('UPDATE items SET data_json=? WHERE id=?').run(JSON.stringify(invalid), child.id);
  expect(archiveItem(h, 'user', child.id).archived_at).not.toBeNull();
});

test('225: only server copies inherit a poster, from their actual source version', async ({ h }) => {
  const { file } = await ingest(h, 'page.html', Buffer.from('<p>hello</p>'));
  const first = placeItem(h, 'user', file);
  const old = await setPoster(h, first.version.id, await png(2, 2, 'red'));
  const second = addVersion(h, 'user', first.item.id, {
    ...versionFields(first.version),
    parent_version_id: first.version.id,
  });
  expect(second.version.poster_sha).toBeNull();
  const current = await setPoster(h, second.version.id, await png(2, 2, 'blue'));
  expect(current.poster_sha).not.toBe(old.poster_sha);
  const fields = { ...versionFields(current), poster_sha: old.poster_sha };
  const before = latest(h);
  expect(() => addVersion(h, 'user', first.item.id, fields)).toThrowError(expect.objectContaining({ statusCode: 400 }));
  expect(latest(h)).toBe(before);
  const copy = () => versions(h.db, duplicateItem(h, 'user', first.item.id).id)[0];
  expect(copy()).toMatchObject({ num: 1, blob_sha: file.sha, poster_sha: current.poster_sha });
  patchItem(h, 'user', first.item.id, { current_version_id: old.id });
  expect(copy()).toMatchObject({ num: 1, blob_sha: file.sha, poster_sha: old.poster_sha });
});
