import { MCP_SERVER_NAME } from '@sakkan/shared';
import { inlineMediaMiB } from '../agents/acp-mcp-stdio.js';

export const mediaSizeHint = `Use an absolute local path instead of base64 for files over ${inlineMediaMiB} MiB before encoding. File-type limits still apply.`;

const openToolCeilingNote =
  'Sakkan 只負責開放畫布，不會綁定單一模型；環境裡開放給你的外部工具／MCP／腳本越多（如生圖、修圖、程式碼工具），你在畫布上的能力上限就越高。若使用者要求生圖或改圖但目前尚未接入生圖工具，請直接說明並建議加掛生圖工具，同時仍可協助看圖評圖與紅筆標註。';

export const externalPrompt = (url: string, token: string) => `Sakkan 是我用來和 agent 一起審閱美術作品的本機開放畫布。
請用 Streamable HTTP 連到這個作品的 MCP 接口：
${url}
請加上這個 HTTP 標頭：
Authorization: Bearer ${token}
${openToolCeilingNote}
連上後先呼叫 sakkan_info 了解畫布用法，再用 get_feedback（claim: true）領取我的留言；處理完用 reply 回覆對應的 thread_id，再用 resolve 標記已處理的 message_ids。`;

export const workspaceExternalPrompt = (
  url: string,
  token: string,
) => `Sakkan 是我用來和 agent 一起審閱美術作品的本機開放畫布。
請用 Streamable HTTP 連到這個固定 MCP 接口（會自動跟隨 Sakkan 目前開啟中的作品，不需切換網址）：
${url}
請加上這個 HTTP 標頭：
Authorization: Bearer ${token}
${openToolCeilingNote}
連上後先呼叫 sakkan_info 確認目前開啟的作品與畫布用法，再用 get_feedback（claim: true）領取我的留言；處理完用 reply 回覆對應的 thread_id，再用 resolve 標記已處理的 message_ids。`;

export const instructions = `Sakkan is the user's local canvas for reviewing artwork with agents; call the ${MCP_SERVER_NAME} tool sakkan_info if you only see this first line.

Sakkan is an open visual canvas that does not lock you to a single model or built-in generator—combine Sakkan's canvas tools with every external tool, MCP server, script, or CLI open to you (image generation/editing, Python/Pillow, browsers, etc.); the more tools open to you, the higher your capability ceiling on this canvas. Present whatever fits best—images, PSDs, interactive HTML/Markdown cards, video, SVG, overlays, A/B sliders, or notes & marks. If the user asks to generate or edit pixels and no image tool is available in your environment, say so clearly and suggest connecting an image MCP or script, while still helping with visual critique, red-pen add_note marks, HTML prototypes, or layer organization. Originals are never overwritten; canvas edits are undoable.

Comments & placement
- Comments arrive with thread_id, message_id, position, and any selections (marked screenshots, item_id, 0–1 rect, original paths, and media context like time_sec, frame, page_rect, or viewbox_rect).
- When a managed turn includes place_here, omit both x and y on place_item or an untargeted add_note so Sakkan places it in the first free spot to the right of the commented item (or starting at a blank-canvas comment; add_note with item_id anchors beside that item). Without a current comment (including terminal turns), omitted coordinates use a free spot.

Canvas toolkit
- Inspect: list_canvas (board overview), get_item (metadata/versions/layers), view_image (preview + local original path; supports version, 0–1 region crop, annotations=true for user marks, or PSD comp_id/layer_id).
- Create & iterate: place_item (new item—raster/PSD/SVG/animated/video, {markdown}/.md card, or {html}/.html/folder with index.html + relative assets); add_version (new version keeping history on image/PSD/video/HTML/Markdown); add_layer (aligned image overlay or cropped 0–1 patch); create_compare_card (interactive A/B slider between items or versions). HTML runs in an offline sandbox by default (set csp_domains for HTTPS origins).
- Notes & layout: add_note places a Markdown card anywhere or on item_id with optional 0–1 marks (pen, ellipse, arrow, text)—works at every permission; group_items titles also render Markdown. Organize with arrange, update_item, group_items, ungroup, duplicate_item, archive_item, and set_layer (canvas item stacking/visibility—not internal layers).
- PSD & image stacks: call inspect_psd before edit_psd (overrides, comps, groups, rename, clip, merge, materialize, reset). For overlapping canvas images, set overlap styles via update_item (blend_mode, opacity, clipping, layer_group, layer_comps), then stack_canvas_images to flatten to PNG or pack a .psd.
- Limits & files: edits follow this agent's permission (view/edit/full); add_version and add_layer fork protected targets safely. ${mediaSizeHint} Files outside the canvas are yours to manage.

Replying & closing
- Managed turns: your final text posts to the thread bubble automatically and resolves the input—do not claim other messages with get_feedback. Use reply (with thread_id and message_ids) only to answer early; approvals appear on the canvas.
- External Streamable HTTP: get_feedback (claim: true) -> work -> reply to thread_id -> resolve handled message_ids (optional set_status updates your status).
- Subagents: pass your name as author on canvas calls.`;
