import { bounds, itemToWorld, type Actor, type Item } from '@sakkan/shared';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { emptyRight } from '../db/copies.js';
import { commentPosition } from '../agents/input.js';
import { getThread } from '../db/discussion.js';
import { getItem } from '../db/records.js';
import { emitAgentCursor } from '../db/runtime.js';
import type { WorkHandle } from '../works/catalog.js';
import type { CommentTarget } from './edit-tools.js';

const TOOL_LABELS: Record<string, string> = {
  sakkan_info: '瀏覽說明',
  list_canvas: '瀏覽畫布',
  get_feedback: '讀取留言',
  get_item: '查看物件',
  view_image: '查看圖片',
  inspect_psd: '檢查圖層',
  place_item: '放上畫布',
  add_version: '新增版本',
  add_layer: '疊加圖層',
  create_compare_card: '建立對比卡',
  add_note: '新增備註',
  edit_psd: '編輯 PSD',
  stack_canvas_images: '合併圖層',
  update_item: '調整物件',
  arrange: '排列物件',
  group_items: '建立群組',
  ungroup: '解散群組',
  set_layer: '調整層級',
  duplicate_item: '複製物件',
  archive_item: '封存物件',
  reply: '回覆留言',
};

function actorSubagent(actor: Actor) {
  if (!actor.startsWith('subagent:')) return undefined;
  return actor.split(':').slice(2).join(':') || undefined;
}

function liveItemOrUndefined(h: WorkHandle, id: unknown): Item | undefined {
  if (typeof id !== 'string' || !id) return undefined;
  try {
    const item = getItem(h.db, h.id, id);
    return item.archived_at ? undefined : item;
  } catch {
    return undefined;
  }
}

function targetItemFromInput(h: WorkHandle, input: Record<string, unknown>): Item | undefined {
  const direct = input.anchor_item_id ?? input.item_id ?? input.left_item_id ?? input.group_id;
  const found = liveItemOrUndefined(h, direct);
  if (found) return found;
  if (Array.isArray(input.item_ids) && input.item_ids.length) return liveItemOrUndefined(h, input.item_ids[0]);
  if (Array.isArray(input.moves) && input.moves.length) {
    const first = input.moves[0] as { item_id?: unknown } | undefined;
    return liveItemOrUndefined(h, first?.item_id);
  }
  return undefined;
}

function firstMarkStart(marks: unknown): { u: number; v: number } | undefined {
  if (!Array.isArray(marks) || !marks.length) return undefined;
  const m = marks[0] as { tool?: unknown; points?: unknown } | undefined;
  if (!m || !Array.isArray(m.points) || typeof m.points[0] !== 'number' || typeof m.points[1] !== 'number') {
    return undefined;
  }
  const [x0, y0, x1, y1] = m.points as number[];
  if (m.tool === 'ellipse' && typeof x1 === 'number' && typeof y1 === 'number') {
    return { u: (x0 + x1) / 2, v: (y0 + y1) / 2 - Math.abs(y1 - y0) / 2 };
  }
  return { u: x0, v: y0 };
}

function pointOnItem(item: Item, region?: unknown, marks?: unknown) {
  const markPt = firstMarkStart(marks);
  if (markPt) return itemToWorld(item, markPt);
  if (region && typeof region === 'object') {
    const r = region as { x?: unknown; y?: unknown; w?: unknown; h?: unknown };
    if (typeof r.x === 'number' && typeof r.y === 'number' && typeof r.w === 'number' && typeof r.h === 'number') {
      return itemToWorld(item, { u: r.x + r.w / 2, v: r.y + r.h / 2 });
    }
  }
  return itemToWorld(item, { u: 0.5, v: 0.5 });
}

function predictedPlacementCenter(
  h: WorkHandle,
  target: CommentTarget | undefined,
  input: Record<string, unknown>,
): { x: number; y: number } {
  const w = typeof input.w === 'number' && input.w > 0 ? input.w : 220;
  const hSize = typeof input.h === 'number' && input.h > 0 ? input.h : 140;
  if (typeof input.x === 'number' && typeof input.y === 'number') {
    const copied = target && Math.abs(input.x - target.point.x) <= 0.5 && Math.abs(input.y - target.point.y) <= 0.5;
    if (!copied) return { x: input.x + w * 0.48, y: input.y + hSize * 0.48 };
  }
  if (!target) {
    const x = emptyRight(h, { x: 0, y: 0, w, h: hSize, rotation: 0 });
    return { x: x + w * 0.48, y: hSize * 0.48 };
  }
  if (target.item) {
    const box = bounds(target.item);
    const x = emptyRight(h, { x: 0, y: box.y, w, h: hSize, rotation: 0 }, target.item);
    return { x: x + w * 0.48, y: box.y + hSize * 0.48 };
  }
  const x = emptyRight(h, { x: 0, y: target.point.y, w, h: hSize, rotation: 0 }, undefined, target.point.x);
  return { x: x + w * 0.48, y: target.point.y + hSize * 0.48 };
}

function toolLabel(name: string, input: Record<string, unknown>) {
  if (name === 'add_note' && Array.isArray(input.marks) && input.marks.length > 0) return '畫標記';
  return TOOL_LABELS[name];
}

export function emitBeforeTool(
  h: WorkHandle,
  agentId: string,
  actor: Actor,
  name: string,
  input: Record<string, unknown>,
  commentTarget: () => CommentTarget | undefined,
) {
  if (name === 'resolve' || name === 'set_status') return;
  const target = commentTarget();
  const author = actorSubagent(actor);
  const label = toolLabel(name, input);
  const item = targetItemFromInput(h, input);
  if (item) {
    const pt = pointOnItem(item, input.region, input.marks);
    emitAgentCursor(h, {
      agent_id: agentId,
      ...(author && { author }),
      ...(target?.thread_id && { thread_id: target.thread_id }),
      phase: 'move',
      item_id: item.id,
      x: pt.x,
      y: pt.y,
      ...(label && { label }),
    });
    return;
  }
  if (name === 'place_item' || name === 'add_note') {
    const pt = predictedPlacementCenter(h, target, input);
    emitAgentCursor(h, {
      agent_id: agentId,
      ...(author && { author }),
      ...(target?.thread_id && { thread_id: target.thread_id }),
      phase: 'move',
      x: pt.x,
      y: pt.y,
      ...(label && { label }),
    });
    return;
  }
  if (name === 'reply' && typeof input.thread_id === 'string') {
    try {
      const thread = getThread(h, input.thread_id);
      const pt = commentPosition(h, thread);
      emitAgentCursor(h, {
        agent_id: agentId,
        ...(author && { author }),
        thread_id: thread.id,
        phase: 'move',
        x: pt.x,
        y: pt.y,
        ...(label && { label }),
      });
    } catch {
      /* Ignore invalid thread IDs before tool validation. */
    }
    return;
  }
  if (target && label) {
    emitAgentCursor(h, {
      agent_id: agentId,
      ...(author && { author }),
      thread_id: target.thread_id,
      phase: 'move',
      x: target.point.x,
      y: target.point.y,
      label,
    });
  }
}

function isItemShape(v: unknown): v is Item {
  return (
    !!v &&
    typeof v === 'object' &&
    typeof (v as Item).id === 'string' &&
    typeof (v as Item).x === 'number' &&
    typeof (v as Item).y === 'number' &&
    typeof (v as Item).w === 'number' &&
    typeof (v as Item).h === 'number'
  );
}

export function emitAfterTool(
  h: WorkHandle,
  agentId: string,
  actor: Actor,
  name: string,
  input: Record<string, unknown>,
  out: CallToolResult,
  commentTarget: () => CommentTarget | undefined,
) {
  if (out.isError) return;
  const target = commentTarget();
  const author = actorSubagent(actor);
  if (name === 'resolve' || (name === 'set_status' && input.state === 'idle')) {
    emitAgentCursor(h, {
      agent_id: agentId,
      ...(author && { author }),
      ...(target?.thread_id && { thread_id: target.thread_id }),
      phase: 'hide',
    });
    return;
  }
  if (name === 'set_status' && input.state === 'working') {
    const text = typeof input.text === 'string' && input.text.trim() ? input.text.trim() : '處理中';
    emitAgentCursor(h, {
      agent_id: agentId,
      ...(author && { author }),
      ...(target?.thread_id && { thread_id: target.thread_id }),
      phase: 'move',
      ...(target && { x: target.point.x, y: target.point.y }),
      label: text,
    });
    return;
  }
  const first = out.content[0];
  if (!first || first.type !== 'text') return;
  const raw = first.text.trim();
  if (!raw.startsWith('{') && !raw.startsWith('[')) return;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return;
  }
  const label = toolLabel(name, input);
  if (name === 'get_feedback' && parsed && typeof parsed === 'object') {
    const threadId = (parsed as { thread_id?: unknown }).thread_id;
    if (typeof threadId === 'string') {
      try {
        const thread = getThread(h, threadId);
        const pt = commentPosition(h, thread);
        emitAgentCursor(h, {
          agent_id: agentId,
          ...(author && { author }),
          thread_id: thread.id,
          phase: 'move',
          x: pt.x,
          y: pt.y,
          ...(label && { label }),
        });
      } catch {
        /* Ignore unresolvable thread IDs. */
      }
    }
    return;
  }
  if (name === 'add_note' && parsed && typeof parsed === 'object') {
    const { note, strokes, item } = parsed as { note?: unknown; strokes?: { id?: unknown }[]; item?: unknown };
    const strokeIds = Array.isArray(strokes)
      ? strokes.map((s) => s?.id).filter((id): id is string => typeof id === 'string')
      : [];
    if (strokeIds.length && isItemShape(item) && isItemShape(note)) {
      const pt = itemToWorld(note, { u: 0.35, v: 0.5 });
      emitAgentCursor(h, {
        agent_id: agentId,
        ...(author && { author }),
        ...(target?.thread_id && { thread_id: target.thread_id }),
        phase: 'act',
        item_id: item.id,
        x: pt.x,
        y: pt.y,
        label: '畫標記',
        drawing: { item_id: item.id, stroke_ids: strokeIds, note_id: note.id },
      });
      return;
    }
    if (isItemShape(note)) {
      const pt = itemToWorld(note, { u: 0.35, v: 0.5 });
      emitAgentCursor(h, {
        agent_id: agentId,
        ...(author && { author }),
        ...(target?.thread_id && { thread_id: target.thread_id }),
        phase: 'act',
        item_id: note.id,
        x: pt.x,
        y: pt.y,
        ...(label && { label }),
      });
      return;
    }
  }
  const itemsList =
    parsed && typeof parsed === 'object' && Array.isArray((parsed as { items?: unknown }).items)
      ? ((parsed as { items: unknown[] }).items as unknown[])
      : Array.isArray(parsed)
        ? parsed
        : undefined;
  const candidate = isItemShape(parsed)
    ? parsed
    : parsed && typeof parsed === 'object' && isItemShape((parsed as { item?: unknown }).item)
      ? (parsed as { item: Item }).item
      : itemsList?.length && isItemShape(itemsList.at(-1))
        ? (itemsList.at(-1) as Item)
        : undefined;
  if (candidate) {
    const pt = itemToWorld(candidate, { u: 0.48, v: 0.48 });
    emitAgentCursor(h, {
      agent_id: agentId,
      ...(author && { author }),
      ...(target?.thread_id && { thread_id: target.thread_id }),
      phase: 'act',
      item_id: candidate.id,
      x: pt.x,
      y: pt.y,
      ...(label && { label }),
    });
  }
}
