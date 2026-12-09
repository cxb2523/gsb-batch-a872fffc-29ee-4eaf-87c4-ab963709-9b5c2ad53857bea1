import {
  AGENT_COLORS,
  bounds,
  noteLimits,
  strokeDataSchema,
  type Actor,
  type Item,
  type StrokeData,
} from '@sakkan/shared';
import type { WorkHandle } from '../works/catalog.js';
import { fail } from '../works/paths.js';
import { visibleNotePosition } from './runtime.js';
import { emptyRight } from './copies.js';
import { create, liveItem } from './item-writes.js';
import { editCanvas, type Step } from './history.js';
import { authorize } from './permissions.js';

type MarkInput = Omit<StrokeData, 'color' | 'width'> & {
  text?: string;
  font_size?: number;
  background?: string | null;
  color?: string;
  width?: number;
};
function marks(s: Step, item: Item, inputs: MarkInput[]) {
  const agent = authorize(s.h, s.actor, 'mark') ?? fail(400, '請提供 agent');
  return inputs.map((input) => {
    const data = strokeDataSchema.safeParse({ ...input, width: 2, color: AGENT_COLORS[agent.kind] });
    if (!data.success) fail(400, '標記資料無效');
    const stroke = create(s, { kind: 'stroke', parent_id: item.id, data_json: data.data });
    s.notify({ type: 'item.created', payload: stroke });
    return stroke;
  });
}
export function addMarks(h: WorkHandle, actor: Actor, id: string, inputs: MarkInput[]) {
  return editCanvas(h, actor, 'mark', (s) => {
    if (!inputs.length) fail(400, '需要至少一個標記');
    const item = liveItem(h, id);
    const strokes = marks(s, item, inputs);
    s.description = { kind: 'mark', item };
    return { item, strokes };
  });
}
export const defaultAgentNoteWidth = 220;
export function addNote(
  h: WorkHandle,
  actor: Actor,
  input: {
    text: string;
    w?: number;
    font_size?: number;
    x?: number;
    y?: number;
    topRight?: { x: number; y: number };
    item_id?: string;
    marks?: MarkInput[];
  },
) {
  return editCanvas(h, actor, 'note', (s) => {
    if (!input.text.trim()) fail(400, '備註不能空白');
    const target = input.item_id ? liveItem(h, input.item_id) : undefined;
    const strokes = input.marks?.length ? marks(s, target ?? fail(400, '標記需要圖片、影片或網頁'), input.marks) : [];
    const box = target && bounds(target);
    if (input.w !== undefined && input.w < noteLimits.minWidth) fail(400, '備註寬度太小');
    const size = { w: input.w ?? defaultAgentNoteWidth, h: 80 };
    const topRight = !target && input.x === undefined && input.y === undefined ? input.topRight : undefined;
    const visible =
      !target && !topRight && input.x === undefined && input.y === undefined ? visibleNotePosition(h, size) : undefined;
    const y = input.y ?? box?.y ?? topRight?.y ?? visible?.y ?? 0;
    const x =
      input.x ??
      (box
        ? box.x + box.w + 16
        : topRight
          ? topRight.x - size.w
          : input.y === undefined
            ? (visible?.x ?? emptyRight(h, { ...size, x: 0, y, rotation: 0 }))
            : 0);
    const note = create(s, {
      kind: 'note',
      x,
      y,
      ...size,
      data_json: {
        text: input.text,
        ...(target && { target_item_id: target.id }),
        ...(input.w !== undefined && { note_size: 'width' }),
        ...(input.font_size !== undefined && { font_size: input.font_size }),
      },
    });
    s.notify({ type: 'item.created', payload: note });
    s.description = { kind: 'note', item: note };
    return {
      note,
      strokes,
      ...(strokes.length ? { item: target } : {}),
    };
  });
}
