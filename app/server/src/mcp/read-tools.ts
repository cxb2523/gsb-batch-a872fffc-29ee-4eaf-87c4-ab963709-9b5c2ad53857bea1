import { z } from 'zod';
import {
  psdKeySchema,
  messageStatus,
  messageTextSchema,
  selectionSchema,
  THUMB_SIZES,
  agentStatusSchema,
  type Actor,
} from '@sakkan/shared';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { selectionMedia } from '../db/selection-media.js';
import { threadDetail, agentReply } from '../db/discussion.js';
import { claimMessages, releaseClaimedMessages, resolveMessages } from '../db/feedback.js';
import { setStatus } from '../db/runtime.js';
import { filePath, fileRecord } from '../blobs/store.js';
import type { WorkHandle } from '../works/catalog.js';
import { itemDetail, listCanvas } from './canvas-reads.js';
import { viewImage, imageContent } from './image-output.js';
import { id, label, result, text, type Tool } from './tools.js';
import { instructions } from './instructions.js';

const max_size = z
  .int()
  .min(1)
  .max(4096)
  .default(THUMB_SIZES[1])
  .describe('Maximum output edge in pixels (1–4096); small images are not enlarged.');
export const region = selectionSchema.shape.norm_rect_json
  .unwrap()
  .refine((r) => r.w > 0 && r.h > 0, 'Region must have positive area');
async function feedback(
  h: WorkHandle,
  agentId: string,
  actor: Actor,
  status: z.infer<typeof messageStatus>,
  claim: boolean,
  maxSize: number,
  signal: AbortSignal,
): Promise<CallToolResult> {
  const rows = h.db
    .prepare(
      `SELECT m.id,t.id thread_id FROM messages m JOIN threads t ON t.id=m.thread_id JOIN sessions s ON s.id=t.session_id WHERE s.agent_id=? AND m.role='user' AND m.status=? ORDER BY t.created_at,t.id,m.rowid`,
    )
    .all(agentId, status);
  const content: CallToolResult['content'] = [];
  let inlineCount = 0,
    inlineBytes = 0,
    omitted = false;
  const byteBudget = 16 * 1024 ** 2;
  signal.throwIfAborted();
  const claimed =
    claim && status === 'queued' && rows.length
      ? new Set(
          claimMessages(
            h,
            actor,
            rows.map((row) => String(row.id)),
          ),
        )
      : undefined;
  try {
    for (const row of rows) {
      if (claimed && !claimed.has(String(row.id))) continue;
      signal.throwIfAborted();
      const {
        handoff,
        messages: [{ message, selections }],
      } = threadDetail(h, String(row.thread_id), String(row.id));
      if (!claimed && message.status !== status) continue;
      content.push(
        text({
          thread_id: row.thread_id,
          message_id: message.id,
          text: message.text,
          status: message.status,
          ...(handoff && { handoff }),
        }),
      );
      for (const s of selections) {
        signal.throwIfAborted();
        const shot = fileRecord(h, s.screenshot_blob);
        content.push(
          text({
            selection_id: s.id,
            media: selectionMedia(h, s),
            item_id: s.item_id,
            group: s.context_json?.group?.name,
            norm_rect: s.norm_rect_json,
            version_id: s.version_id,
            version: s.version_num,
            paths: s.image_refs_json,
            screenshot_path: filePath(h, shot),
          }),
        );
        if (!omitted && inlineCount < 20 && inlineBytes < byteBudget) {
          const image = await imageContent(h, shot, maxSize);
          if (!inlineCount || inlineBytes + image.data.length <= byteBudget) {
            content.push(image);
            inlineCount++;
            inlineBytes += image.data.length;
            continue;
          }
        }
        omitted = true;
      }
    }
    signal.throwIfAborted();
  } catch (error) {
    if (claimed?.size) releaseClaimedMessages(h, actor, [...claimed]);
    throw error;
  }
  if (omitted) content.push(text('Additional screenshots omitted. Use screenshot_path or view_image to inspect them.'));
  if (claimed?.size) content.push(text({ claimed: [...claimed] }));
  return { content: content.length ? content : [text('No matching feedback.')] };
}
export function readTools(tool: Tool, h: WorkHandle, agentId: string, options?: { includeActiveWork?: boolean }) {
  tool(
    'sakkan_info',
    "Sakkan platform guide: what Sakkan is, how the user's comments and selections reach you, and what you can put on the canvas. Call it when you start working on a Sakkan work if you have not seen the full guide.",
    {},
    () =>
      result(options?.includeActiveWork ? `Active work: ${h.work.title} (${h.id})\n\n${instructions}` : instructions),
  );
  tool(
    'list_canvas',
    'List live canvas items, one line per item: id, kind, title, version, bounds, stacking key, group, layer and annotation counts, flags and unresolved feedback count. All permissions; use get_item for details.',
    {},
    () => result(listCanvas(h)),
  );
  tool(
    'get_item',
    'Read all fields, versions, internal layers, annotation count and child IDs for item_id. Missing or archived targets are rejected.',
    { item_id: id },
    ({ item_id }) => result(itemDetail(h, item_id)),
  );
  tool(
    'view_image',
    'Read item_id with its visible image layers as a WebP preview with original file path. Choose a version number or ID (default: current), max_size, optional normalized {x,y,w,h} crop and annotations=true for visible user marks. PSDs show the saved composite; optionally specify comp_id or layer_id (not both) to inspect another comp or an isolated layer without changing state. Rejects missing images, foreign versions and invalid crops.',
    {
      item_id: id,
      version: z.union([id, z.int().positive()]).optional(),
      max_size,
      region: region.optional(),
      annotations: z.boolean().default(false),
      comp_id: psdKeySchema.optional(),
      layer_id: psdKeySchema.optional(),
    },
    ({ item_id, version, max_size, region, annotations, comp_id, layer_id }) =>
      viewImage(h, item_id, version, max_size, region, annotations, comp_id, layer_id),
  );
  tool(
    'get_feedback',
    'Read user messages in this agent’s sessions filtered by status. Returns selection snapshots at max_size, normalized rectangles, versions, original paths, and group names when sent as a group. claim=true claims returned queued messages only. Other agents’ feedback is excluded.',
    { status: messageStatus.default('queued'), claim: z.boolean().default(false), max_size },
    ({ status, claim, max_size }, actor, signal) => feedback(h, agentId, actor, status, claim, max_size, signal),
  );
  tool(
    'reply',
    'Post text to thread_id and mark the thread unread. Optionally pass claimed message_ids (from the turn prompt or get_feedback) when answering specific inputs; when provided, only those inputs count as answered. Empty replies and foreign threads or inputs are rejected.',
    {
      thread_id: id,
      text: messageTextSchema,
      message_ids: z
        .array(id)
        .min(1)
        .optional()
        .describe('Optional claimed user message_ids being answered; omit for a general reply.'),
    },
    ({ thread_id, text, message_ids }, actor) =>
      result(agentReply(h, actor, thread_id, text, { answers: message_ids })),
  );
  tool(
    'resolve',
    'Mark the listed user message_ids resolved. Foreign or non-user messages are rejected.',
    { message_ids: z.array(id).min(1) },
    ({ message_ids }, actor) => result(resolveMessages(h, actor, message_ids)),
  );
  tool(
    'set_status',
    'Publish working or idle with optional text describing the task. Invalid states are rejected.',
    { state: agentStatusSchema.shape.state, text: label.optional() },
    ({ state, text }, actor) => result(setStatus(h, actor, state, text)),
  );
}
