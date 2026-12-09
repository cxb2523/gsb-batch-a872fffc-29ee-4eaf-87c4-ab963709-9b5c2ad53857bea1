import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { expect, onTestFinished, test } from 'vitest';
import type { Item } from '@sakkan/shared';
import { Catalog } from '../src/works/catalog.js';
import { putFile } from '../src/blobs/store.js';
import { createAgent } from '../src/db/agents.js';
import { addMarks, addNote } from '../src/db/annotations.js';
import { addVersion, archiveItem, archiveItems, createItem, patchItem, placeItem } from '../src/db/canvas.js';
import { operating, putPresence, presenceConnection } from '../src/db/runtime.js';
import { latest, replay } from '../src/db/events.js';
import { liveChildren } from '../src/db/group-frames.js';
import { listHistory, undoRedo } from '../src/db/history.js';
import { layerById, listLayers } from '../src/db/layer-records.js';
import { addLayer, changeLayer } from '../src/db/layers.js';
import { duplicateItem, groupItems, setLayer } from '../src/db/layout.js';
import { getItem } from '../src/db/records.js';
import { png } from './discussion-fixture.js';
import { placePage } from './page-fixture.js';

async function work() {
  const root = await mkdtemp(join(process.env.SAKKAN_TEST_TMP || tmpdir(), 'sakkan-audit-09-'));
  const catalog = new Catalog({ agentDir: root, root, platform: root, thumbs: root });
  onTestFinished(async () => {
    catalog.close();
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
  const { id } = catalog.create();
  const h = catalog.get(id);
  const agent = createAgent(h, { kind: 'pi', name: '畫師' });
  return { h, id, actor: `agent:${agent.id}` as const };
}

const arrow = { tool: 'arrow' as const, points: [0, 0, 1, 1], color: '#fff', width: 2 };

test('064: removing the last member of a locked group rolls back the entire operation, including a nested cascade', async () => {
  const { id, h } = await work();
  const tile = () => createItem(h, 'user', { kind: 'note' });
  const [a, b, other] = [tile(), tile(), tile()];
  const inner = groupItems(h, 'user', [a.id, b.id]);
  const outer = groupItems(h, 'user', [inner.id]);
  const read = (item: Item) => getItem(h.db, id, item.id);
  const snapshot = () => [a, b, other, inner, outer].map(read);
  const unchangedOnRefusal = (run: () => void) => {
    const before = snapshot(),
      seq = latest(h),
      history = listHistory(h);
    expect(run).toThrow(expect.objectContaining({ statusCode: 423 }));
    expect(snapshot()).toEqual(before);
    expect(latest(h)).toBe(seq);
    expect(listHistory(h)).toEqual(history);
  };
  patchItem(h, 'user', inner.id, { locked: true });
  // Removing a member remains legal when the locked group will survive.
  archiveItem(h, 'user', a.id);
  unchangedOnRefusal(() => archiveItem(h, 'user', b.id));
  unchangedOnRefusal(() => patchItem(h, 'user', b.id, { parent_id: null }));
  patchItem(h, 'user', inner.id, { locked: false });
  patchItem(h, 'user', outer.id, { locked: true });
  unchangedOnRefusal(() =>
    archiveItems(
      h,
      'user',
      [other, b].map((item) => ({ item_id: item.id, rev: read(item).rev })),
    ),
  );
  patchItem(h, 'user', outer.id, { locked: false });
  archiveItem(h, 'user', b.id);
  expect([inner, outer].every((group) => read(group).archived_at !== null)).toBe(true);
  archiveItem(h, 'user', b.id, false);
  expect([b, inner, outer].every((item) => read(item).archived_at === null)).toBe(true);
});

for (const protectedCopy of [false, true]) {
  test(`069: ${protectedCopy ? 'adding a layer to a protected image' : 'duplicating an image'} copies the current editable layer stack in the same step`, async () => {
    const { h, actor } = await work();
    const file = await putFile(h, await png(100, 80, 'white'), { kind: 'upload', original: 'base.png' });
    const { item, version: first } = placeItem(h, 'user', file);
    const add = (color: string) => addLayer(h, actor, item.id, () => png(100, 80, color), color);
    const previousLayer = (await add('green')).layer;
    const { version } = addVersion(h, 'user', item.id, {
      blob_sha: file.sha,
      mime: file.mime,
      width: file.width,
      height: file.height,
      parent_version_id: first.id,
      source_tool: null,
      gen_meta_json: null,
    });
    const red = (await add('red')).layer,
      blue = (await add('blue')).layer;
    changeLayer(h, blue.id, { visible: false, opacity: 0.5, z: red.z });
    changeLayer(h, (await add('gray')).layer.id, { archived_at: new Date().toISOString() });
    if (protectedCopy) patchItem(h, 'user', item.id, { locked: true });
    const files = () => h.db.prepare('SELECT COUNT(*) n FROM files').get()!.n;
    const src = listLayers(h, version.id),
      steps = listHistory(h).length,
      fileCount = files(),
      seq = latest(h);
    // Reuse the red bytes for the additional layer to keep the file count constant in both paths.
    const copied = protectedCopy ? (await add('red')).item : duplicateItem(h, 'user', item.id);
    const dest = listLayers(h, copied.current_version_id!);
    expect(dest).toHaveLength(src.length + Number(protectedCopy));
    for (const [i, old] of src.entries()) {
      const layer = dest[i];
      expect(layer).toMatchObject({
        ...old,
        id: expect.any(String),
        item_id: copied.id,
        base_version_id: copied.current_version_id,
      });
      expect(layer.id).not.toBe(old.id);
    }
    expect(listLayers(h, version.id)).toEqual(src);
    expect(listLayers(h, first.id)).toEqual([previousLayer]);
    expect(files()).toBe(fileCount);
    expect(
      replay(h, seq)
        .filter((e) => e.type === 'layer.created')
        .map((e) => e.payload.id),
    ).toEqual(dest.map((l) => l.id));
    const stepsAfter = listHistory(h);
    expect(stepsAfter).toHaveLength(steps + 1);
    undoRedo(h, 'user', true, stepsAfter[0].id);
    expect(dest.every((l) => layerById(h, l.id).archived_at !== null)).toBe(true);
    expect(listLayers(h, version.id)).toEqual(src);
    undoRedo(h, 'user', false, stepsAfter[0].id);
    expect(listLayers(h, copied.current_version_id!)).toEqual(dest);
    changeLayer(h, dest[0].id, { name: '修改副本圖層' });
    expect(listLayers(h, version.id)).toEqual(src);
  });
}

test('070: a nested group copy keeps video, HTML and Markdown agent strokes, excluding user and archived strokes', async () => {
  const { h, actor } = await work();
  const video = createItem(h, 'user', { kind: 'video', data_json: { name: '影片' } });
  const page = (await placePage(h, '<p>Page</p>', { title: '網頁' })).item;
  const md = await putFile(
    h,
    { stream: Readable.from(['# Markdown']), filename: 'note.md' },
    { kind: 'upload', original: 'note.md' },
  );
  const markdown = placeItem(h, 'user', md.file, { title: '文件', media_json: md.meta.media_json });
  expect(markdown.version.media_json).toMatchObject({ format: 'markdown' });
  const media = [video, page, markdown.item];
  const inner = groupItems(
    h,
    actor,
    media.map((item) => item.id),
  );
  const outer = groupItems(h, actor, [inner.id]);
  for (const item of media) {
    const { strokes } = addMarks(h, actor, item.id, [arrow, arrow]);
    archiveItem(h, 'user', strokes[1].id);
    createItem(h, 'user', { kind: 'stroke', parent_id: item.id, data_json: arrow });
  }
  const copied = duplicateItem(h, actor, outer.id);
  const [branch] = liveChildren(h, copied.id);
  const members = liveChildren(h, branch.id);
  expect(members.map((item) => item.data_json.name)).toEqual(media.map((item) => item.data_json.name));
  for (const [i, member] of members.entries()) {
    const originalMark = liveChildren(h, media[i].id).find((item) => item.owner === actor)!;
    const marks = liveChildren(h, member.id);
    expect(marks).toHaveLength(1);
    expect(marks[0]).toMatchObject({
      parent_id: member.id,
      owner: actor,
      kind: 'stroke',
      data_json: originalMark.data_json,
    });
    expect(marks[0].id).not.toBe(originalMark.id);
  }
});

test('071: note links to later descendants use copy IDs; external targets and originals stay unchanged through replay', async () => {
  const { id, h, actor } = await work();
  const target = createItem(h, actor, { kind: 'image' });
  const outside = createItem(h, actor, { kind: 'image' });
  const internal = addNote(h, actor, { item_id: target.id, text: '組內' }).note;
  const external = addNote(h, actor, { item_id: outside.id, text: '組外' }).note;
  const branch = groupItems(h, actor, [target.id]);
  const root = groupItems(h, actor, [internal.id, external.id, branch.id]);
  const copy = duplicateItem(h, actor, root.id);
  const notes = liveChildren(h, copy.id);
  const copyTarget = liveChildren(h, notes.find((item) => item.kind === 'group')!.id)[0];
  const check = () => {
    for (const [note, dest] of [
      [internal, copyTarget],
      [external, outside],
    ]) {
      const copiedNote = notes.find((item) => item.data_json.text === note.data_json.text)!;
      expect(getItem(h.db, id, copiedNote.id).data_json).toEqual({
        text: note.data_json.text,
        target_item_id: dest.id,
      });
      expect(getItem(h.db, id, note.id).data_json).toEqual(note.data_json);
    }
  };
  check();
  const step = listHistory(h)[0];
  undoRedo(h, 'user', true, step.id);
  undoRedo(h, 'user', false, step.id);
  check();
});

test('075: exhausted and tied sort keys are rebalanced only among live siblings, with undo and redo in one step', async () => {
  const { h, actor } = await work();
  const group = createItem(h, 'user', { kind: 'group' });
  const tile = (z: string) => createItem(h, 'user', { kind: 'note', parent_id: group.id, z });
  const a = tile('!'),
    b = tile('m'),
    c = tile('m'),
    d = tile('z');
  const gone = tile('g');
  archiveItem(h, 'user', gone.id);
  const other = createItem(h, 'user', { kind: 'note', z: '!' });
  const children = () => liveChildren(h, group.id).map(({ id, z }) => [id, z]);
  const before = children();
  for (const order of ['back', 'down'] as const) {
    const steps = listHistory(h).length;
    const seq = latest(h);
    setLayer(h, actor, d.id, { order });
    const after = children();
    const ids = before.map(([id]) => id);
    ids.pop();
    ids.splice(order === 'back' ? 0 : 2, 0, d.id);
    expect(after.map(([id]) => id)).toEqual(ids);
    expect(new Set(after.map(([, z]) => z)).size).toBe(4);
    expect(listHistory(h)).toHaveLength(steps + 1);
    const changed = replay(h, seq)
      .filter((e) => e.type === 'item.updated')
      .map((e) => e.payload.id);
    expect(changed.every((id) => [a.id, b.id, c.id, d.id].includes(id))).toBe(true);
    expect(getItem(h.db, h.id, gone.id).z).toBe('g');
    expect(getItem(h.db, h.id, other.id)).toEqual(other);
    const step = listHistory(h)[0];
    undoRedo(h, 'user', true, step.id);
    expect(children()).toEqual(before);
    undoRedo(h, 'user', false, step.id);
    expect(children()).toEqual(after);
    undoRedo(h, 'user', true, step.id);
  }
  patchItem(h, 'user', d.id, { locked: true });
  const seq = latest(h);
  expect(() => setLayer(h, actor, d.id, { order: 'back' })).toThrow(expect.objectContaining({ statusCode: 423 }));
  expect(children()).toEqual(before);
  expect(latest(h)).toBe(seq);
});

test('077: fresh viewing presence places a note by the visible object without locking it or overriding explicit placement', async () => {
  const { h, actor } = await work();
  const near = createItem(h, 'user', { kind: 'image', x: 30, y: 10, w: 80, h: 60 });
  createItem(h, 'user', { kind: 'image', x: 9000, y: 10, w: 160, h: 120 });
  const send = () => {};
  h.listeners.add(send);
  presenceConnection(h);
  putPresence(h, [], [near.id], { x: 0, y: 0, w: 640, h: 360 });
  expect(operating(h, near.id)).toBe(false);
  expect(addNote(h, actor, { text: '可見' }).note).toMatchObject({ x: 134, y: 10 });
  expect(addNote(h, actor, { text: '留言位置', topRight: { x: 1200, y: 50 } }).note).toMatchObject({ x: 980, y: 50 });
  expect(addNote(h, actor, { text: '指定', x: 1100, y: 32 }).note).toMatchObject({ x: 1100, y: 32 });
  h.listeners.delete(send);
  presenceConnection(h);
  expect(addNote(h, actor, { text: '已關閉' }).note).toMatchObject({ x: 9184, y: 0 });
});

test('077/D15: a work without an open canvas still places an untargeted note to the right of the whole work', async () => {
  const { h, actor } = await work();
  createItem(h, 'user', { kind: 'image', x: 30, y: 10, w: 80, h: 60 });
  createItem(h, 'user', { kind: 'image', x: 9000, y: -7000, w: 160, h: 120 });
  expect(addNote(h, actor, { text: '離線備註' }).note).toMatchObject({ x: 9184, y: 0 });
});
