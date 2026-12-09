import { filePath, fileRecord } from '../src/blobs/store.js';
import { rename } from 'node:fs/promises';
import { isAbsolute } from 'node:path';
import { ulid } from 'ulid';
import { expect } from 'vitest';
import sharp from 'sharp';
import { test } from './fixture.js';
import { conversation, screenshot } from './discussion-fixture.js';
import { connect, firstText, imageBytes, json } from './mcp-fixture.js';

test('SDK reads and claims feedback across own sessions, replies unread, resolves messages and publishes status', async ({
  f,
}) => {
  const { id, agent, body } = await conversation(f);
  const { call } = await connect(f, id, agent.id);
  const shot = await screenshot();
  const image = json(await call('place_item', { media: { base64: shot.split(',')[1], mime: 'image/png' } }));
  const item_id = image.item.id;
  const first = await f.success(
    'createMessage',
    { id },
    {
      ...body,
      selections: [
        {
          kind: 'element',
          item_id,
          images: [{ item_id, version_id: image.version.id }],
          screenshot: shot,
          world_rect_json: { x: 0, y: 0, w: 12, h: 8 },
        },
      ],
    },
  );
  const other = await f.success('createAgent', { id }, { kind: 'codex', name: 'other' });
  for (const agent_id of [agent.id, other.id]) {
    const s = await f.success('createSession', { id, agent_id });
    await f.success(
      'createMessage',
      { id },
      { ...body, client_key: ulid(), session_id: s.id, text: agent_id === agent.id ? 'also mine' : 'not mine' },
    );
  }
  expect(firstText(await call('list_canvas'))).toContain('feedback=1');
  await f.success('patchAgent', { id, agent_id: agent.id }, { permission: 'view' });
  // A missing snapshot must not claim even the text-only messages in the same batch.
  const h = f.works.get(id),
    shotPath = filePath(h, fileRecord(h, first.selections[0].screenshot_blob));
  await rename(shotPath, shotPath + '.missing');
  try {
    await call('get_feedback', { claim: true }, true);
    expect(h.db.prepare("SELECT count(*) n FROM messages WHERE status='claimed'").get()?.n).toBe(0);
  } finally {
    await rename(shotPath + '.missing', shotPath);
  }
  const feedback = await call('get_feedback', { claim: true, max_size: 6 });
  const texts = feedback.content.filter((c) => c.type === 'text').map((c) => JSON.parse(c.text));
  expect(
    texts
      .filter((r) => r.message_id)
      .map((r) => r.text)
      .sort(),
  ).toEqual(['also mine', body.text].sort());
  expect(texts.filter((r) => r.message_id).map((r) => r.status)).toEqual(['claimed', 'claimed']);
  const selection = texts.find((r) => r.selection_id);
  expect(selection).toMatchObject({ norm_rect: { x: 0, y: 0, w: 1, h: 1 }, version_id: image.version.id, version: 1 });
  expect(isAbsolute(selection.paths[0]) && isAbsolute(selection.screenshot_path)).toBe(true);
  expect(await sharp(imageBytes(feedback)).metadata()).toMatchObject({ format: 'webp', width: 6, height: 4 });
  const summary = () => f.success('getWork', { id }).then((s) => s.threads.find((t) => t.id === first.thread.id));
  expect(await summary()).toMatchObject({ state: 'working' });
  expect(firstText(await call('get_feedback'))).toBe('No matching feedback.');
  await call('reply', { thread_id: first.thread.id, text: '已完成', author: 'ink' });
  const thread = await f.success('getThread', { id, thread_id: first.thread.id });
  expect(thread.thread.unread).toBe(true);
  expect(thread.messages.at(-1)?.message).toMatchObject({ role: 'agent', text: '已完成', author: 'ink' });
  await call('resolve', { message_ids: [first.message.id] });
  expect((await f.success('getThread', { id, thread_id: first.thread.id })).messages[0].message.status).toBe(
    'resolved',
  );
  expect(firstText(await call('list_canvas'))).toContain('feedback=0');
  await call('set_status', { state: 'working', text: 'Rendering' });
  expect((await f.success('listWorks'))[0].busy).toBe(true);
  await call('set_status', { state: 'idle' });
  expect((await f.success('listWorks'))[0].busy).toBe(false);
});
