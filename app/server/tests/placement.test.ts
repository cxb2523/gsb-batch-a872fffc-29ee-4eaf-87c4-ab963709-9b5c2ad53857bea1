import { expect } from 'vitest';
import type { CanvasEvent } from '@sakkan/shared';
import { claimMessages } from '../src/db/feedback.js';
import { scene } from './agent-fixture.js';
import { png } from './discussion-fixture.js';
import { test, type TestEnv } from './fixture.js';
import { connect, json } from './mcp-fixture.js';

const point = { x: 40, y: -12 };
async function blankComment(f: TestEnv) {
  const work = await scene(f);
  const { message, thread } = await f.success(
    'createMessage',
    { id: work.id },
    {
      ...work.body,
      anchor_x: point.x,
      anchor_y: point.y,
    },
  );
  claimMessages(work.h, work.actor, [message.id]);
  const mcp = await connect(f, work.id, work.agent.id, work.session.id);
  return { ...mcp, work, thread };
}
const image = async () => ({ base64: (await png(60, 30, '#ffffff')).toString('base64'), mime: 'image/png' });

test('blank-canvas comments place the first item at the comment point and step rightward for subsequent items', async ({
  f,
}) => {
  const { call } = await blankComment(f);
  const media = await image();
  expect(json(await call('place_item', { media, w: 120 })).item).toMatchObject({ x: 40, y: -12, w: 120, h: 60 });
  expect(json(await call('place_item', { media, w: 100, ...point })).item).toMatchObject({
    x: 40 + 120 + 24,
    y: -12,
    w: 100,
    h: 50,
  });
  expect(json(await call('add_note', { text: 'summary' })).note).toMatchObject({
    x: 40 + 120 + 24 + 100 + 24,
    y: -12,
    w: 220,
  });
});

test('item-anchored comments skip over both the target item and existing neighbors on the right', async ({ f }) => {
  const work = await scene(f);
  const { call: plain } = await connect(f, work.id, work.agent.id);
  const media = await image();
  const orig = json(await plain('place_item', { media, x: 100, y: 50, w: 200 })).item;
  const neighbor = json(await plain('place_item', { media, x: 324, y: 50, w: 140 })).item;
  expect(neighbor).toMatchObject({ x: 324, y: 50, w: 140 });

  // Comment bubble is pinned right inside the middle of orig (180, 80).
  const { message } = await f.success(
    'createMessage',
    { id: work.id },
    {
      ...work.body,
      anchor_item_id: orig.id,
      anchor_x: 180,
      anchor_y: 80,
    },
  );
  claimMessages(work.h, work.actor, [message.id]);
  const { call } = await connect(f, work.id, work.agent.id, work.session.id);
  const first = json(await call('place_item', { media, w: 120 })).item;
  const second = json(await call('place_item', { media, w: 120 })).item;
  expect(first).toMatchObject({ x: 324 + 140 + 24, y: 50, w: 120, h: 60 });
  expect(second).toMatchObject({ x: first.x + 120 + 24, y: 50, w: 120, h: 60 });
});

test('both tools treat a copied comment within half a pixel as omitted and preserve explicit positions', async ({
  f,
}) => {
  const { call } = await blankComment(f);
  const media = await image();
  expect(json(await call('place_item', { media, w: 120, x: 40.5, y: -12.49 })).item).toMatchObject({
    x: 40,
    y: -12,
  });
  expect(json(await call('place_item', { media, w: 120, x: 40.51, y: -12 })).item).toMatchObject({
    x: 40.51,
    y: -12,
  });
  expect(json(await call('add_note', { text: 'note', w: 120, x: 40, y: -11.49 })).note).toMatchObject({
    x: 40,
    y: -11.49,
  });
});

test('MCP tools emit transient agent.cursor events including mark drawing ids', async ({ f }) => {
  const { call, work, thread } = await blankComment(f);
  const captured: Extract<CanvasEvent, { type: 'agent.cursor' }>['payload'][] = [];
  const listener = (event: CanvasEvent) => {
    if (event.type === 'agent.cursor') captured.push(event.payload);
  };
  work.h.listeners.add(listener);
  try {
    const media = await image();
    const placed = json(await call('place_item', { media, w: 120 })).item;
    await call('view_image', { item_id: placed.id, region: { x: 0.2, y: 0.2, w: 0.4, h: 0.4 } });
    const marked = json(
      await call('add_note', {
        item_id: placed.id,
        text: 'check highlight',
        marks: [{ tool: 'ellipse', points: [0.1, 0.1, 0.5, 0.5] }],
      }),
    );
    await call('set_status', { state: 'idle' });

    expect(captured.some((e) => e.phase === 'move' && e.thread_id === thread.id && e.label === '放上畫布')).toBe(true);
    expect(captured.some((e) => e.phase === 'act' && e.item_id === placed.id && e.label === '放上畫布')).toBe(true);
    expect(captured.some((e) => e.phase === 'move' && e.item_id === placed.id && e.label === '查看圖片')).toBe(true);
    // Before add_note with ellipse [0.1, 0.1, 0.5, 0.5], cursor moves directly to ellipse top (u=0.3, v=0.1)
    expect(
      captured.some(
        (e) =>
          e.phase === 'move' &&
          e.item_id === placed.id &&
          e.label === '畫標記' &&
          Math.abs((e.x ?? 0) - (placed.x + placed.w * 0.3)) < 1e-6 &&
          Math.abs((e.y ?? 0) - (placed.y + placed.h * 0.1)) < 1e-6,
      ),
    ).toBe(true);
    expect(
      captured.some(
        (e) =>
          e.phase === 'act' &&
          e.label === '畫標記' &&
          e.drawing?.item_id === placed.id &&
          e.drawing?.stroke_ids[0] === marked.strokes[0].id &&
          e.drawing?.note_id === marked.note.id,
      ),
    ).toBe(true);
    expect(captured.at(-1)).toMatchObject({ agent_id: work.agent.id, phase: 'hide' });
  } finally {
    work.h.listeners.delete(listener);
  }
});

test('external sessionless MCP calls emit cursor updates for get_feedback and set_status', async ({ f }) => {
  const work = await scene(f);
  const { thread } = await f.success('createMessage', { id: work.id }, { ...work.body, anchor_x: 75, anchor_y: 95 });
  const { call } = await connect(f, work.id, work.agent.id);
  const captured: Extract<CanvasEvent, { type: 'agent.cursor' }>['payload'][] = [];
  const listener = (event: CanvasEvent) => {
    if (event.type === 'agent.cursor') captured.push(event.payload);
  };
  work.h.listeners.add(listener);
  try {
    await call('get_feedback', { claim: true });
    await call('set_status', { state: 'working', text: '檢查透視' });
    await call('set_status', { state: 'idle' });
    expect(captured).toEqual([
      { agent_id: work.agent.id, thread_id: thread.id, phase: 'move', x: 75, y: 95, label: '讀取留言' },
      { agent_id: work.agent.id, phase: 'move', label: '檢查透視' },
      { agent_id: work.agent.id, phase: 'hide' },
    ]);
  } finally {
    work.h.listeners.delete(listener);
  }
});
