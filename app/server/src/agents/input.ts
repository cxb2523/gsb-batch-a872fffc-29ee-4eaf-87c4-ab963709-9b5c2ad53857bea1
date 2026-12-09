import { readFile } from 'node:fs/promises';
import { itemToWorld, type Thread } from '@sakkan/shared';
import { filePath, fileRecord } from '../blobs/store.js';
import { selectionMedia } from '../db/selection-media.js';
import { messageAnchor, threadDetail } from '../db/discussion.js';
import { getItem } from '../db/records.js';
import type { WorkHandle } from '../works/catalog.js';
import type { AgentInput } from './adapter.js';

export function commentPosition(h: WorkHandle, thread: Thread) {
  const { anchor_item_id, anchor_u, anchor_v, anchor_x, anchor_y } = thread;
  if (anchor_item_id && anchor_u !== null && anchor_v !== null) {
    try {
      const item = getItem(h.db, h.id, anchor_item_id);
      if (!item.archived_at) return itemToWorld(item, { u: anchor_u, v: anchor_v });
    } catch {
      /* Missing anchor item falls back to stored world coordinates. */
    }
  }
  return { x: anchor_x, y: anchor_y };
}

const placeHere =
  'Omit x and y from place_item or an untargeted add_note. Sakkan places the result in the first free spot to the right of the commented item (or starting at a blank-canvas comment).';

export async function turnInput(
  h: WorkHandle,
  threadId: string,
  messageId: string,
  attachImages = true,
  sakkanPlaces = true,
): Promise<AgentInput> {
  const {
    thread,
    handoff,
    messages: [{ message, selections }],
  } = threadDetail(h, threadId, messageId);
  const trimmed = message.text.trimStart();
  // The terminal bridge uses the leading JSON paragraph for pi batch receipts.
  // A handoff note is prose accompanying the summary, even when it starts with '/'.
  const isSlashCommand = !handoff && sakkanPlaces && trimmed.startsWith('/');
  if (isSlashCommand && !selections.length) return { text: trimmed, isSlashCommand, rawText: trimmed, images: [] };
  const position = commentPosition(h, messageAnchor(h, thread, message.id));
  const images: AgentInput['images'] = [];
  const context = [];
  for (const selection of selections) {
    const shot = fileRecord(h, selection.screenshot_blob);
    const path = filePath(h, shot);
    if (attachImages) images.push({ mime: shot.mime, base64: await readFile(path, 'base64') });
    context.push({
      screenshot: context.length + 1,
      screenshot_path: path,
      item: selection.item_title,
      item_id: selection.item_id,
      group: selection.context_json?.group?.name,
      version: selection.version_num,
      version_id: selection.version_id,
      normalized_rect: selection.norm_rect_json,
      originals: selection.image_refs_json,
      media: selectionMedia(h, selection),
    });
  }
  const contextJson = JSON.stringify({
    work: h.work.title,
    thread_id: threadId,
    message_id: messageId,
    position,
    ...(sakkanPlaces && { place_here: placeHere }),
    ...(handoff && {
      handoff: {
        from_agent: handoff.from_agent_name,
        from_session_id: handoff.from_session_id,
        from_thread_id: handoff.from_thread_id,
      },
    }),
    selections: context,
  });
  if (isSlashCommand) return { text: `${trimmed}\n\n${contextJson}`, isSlashCommand, rawText: trimmed, images };
  const brief = handoff
    ? `--- 交接摘要（來自 ${handoff.from_agent_name}）---\n${handoff.summary}\n--- 交接摘要結束 ---\n\n`
    : '';
  return { text: `${contextJson}\n\n${brief}${message.text}`, rawText: message.text, images };
}
