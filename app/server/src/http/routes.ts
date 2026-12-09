import type { FastifyInstance, FastifyRequest } from 'fastify';
import { revealFolder } from '../platform/reveal-folder.js';
import { readFileSync, statSync, existsSync, createReadStream } from 'node:fs';
import { Readable } from 'node:stream';
import { imageBackground, isMarkdown, MAX_AVATAR_BYTES, psdMime, rest } from '@sakkan/shared';
import type { Catalog, WorkHandle } from '../works/catalog.js';
import { directPath, fail, localClock } from '../works/paths.js';
import { decode, getItem, now, update, versions } from '../db/records.js';
import { latest, mutation, replay } from '../db/events.js';
import { addVersion, archiveItem, archiveItems, createItem, patchItem } from '../db/canvas.js';
import { arrangeGroup, groupItems, moveItems, ungroup } from '../db/layout.js';
import { listLayers } from '../db/layer-records.js';
import { changeLayer, composeLayers } from '../db/layers.js';
import { undoRedo, listHistory } from '../db/history.js';
import { currentProgresses, currentStatuses, putPresence, presenceConnection, markSeen } from '../db/runtime.js';
import { avatarFilePath, getSettings, removeAvatar, saveAvatar, saveSettings } from '../works/settings.js';
import { cover, filePath, fileRecord, putFile, setPoster, Thumbnails } from '../blobs/store.js';
import { psdRoutes } from './psd-routes.js';
import { mediaUpload } from './media-upload.js';

import { register } from './register.js';
import { threadSummaries } from '../db/discussion.js';
import { answerPermission, pendingPermissions } from '../db/permissions-ask.js';
import { listSessions } from '../db/agents.js';
import { streamEvents } from './sse.js';
import { downloadablePage, downloadItem, revealItemPath } from './item-export.js';
function snapshot(h: WorkHandle) {
  update(h.db, 'works', h.id, { opened_at: now() });
  const downloadable = new Map<string, boolean>();
  const items = h.db
    .prepare(
      `SELECT i.id,i.parent_id,i.kind,i.x,i.y,i.w,i.h,i.rotation,i.z,i.hidden,i.locked,i.owner,i.new_by,i.new_at,i.current_version_id,i.data_json,i.rev,
    f.rel_path AS page_path,
    CASE WHEN v.id IS NULL THEN NULL ELSE json_object('blob_sha',v.blob_sha,'mime',v.mime,'num',v.num,'width',v.width,'height',v.height,'created_by',v.created_by,'poster_sha',v.poster_sha,'media_json',json(v.media_json)) END current_version_json
    FROM items i LEFT JOIN versions v ON i.current_version_id=v.id
    LEFT JOIN files f ON f.sha=v.blob_sha AND v.mime='text/html'
    WHERE i.archived_at IS NULL ORDER BY i.z,i.id`,
    )
    .all()
    .map((row) => {
      const { current_version_json, page_path, ...item } = decode(row);
      if (typeof page_path === 'string') {
        if (isMarkdown(current_version_json.media_json)) current_version_json.downloadable = true;
        else {
          if (!downloadable.has(page_path)) downloadable.set(page_path, downloadablePage(h, page_path));
          current_version_json.downloadable = downloadable.get(page_path);
        }
      }
      return { ...item, current_version: current_version_json };
    });
  return {
    work: h.work,
    agents: h.agents(),
    sessions: listSessions(h),
    items,
    threads: threadSummaries(h),
    permissions: pendingPermissions(h),
    layers: listLayers(h),
    seq: latest(h),
  };
}
function emitWork(h: WorkHandle, fields: Record<string, unknown>, push: boolean) {
  return mutation(h, (notify) => {
    update(h.db, 'works', h.id, { ...fields, updated_at: now(), rev: h.work.rev + 1 });
    const work = h.work;
    if (push) notify({ type: 'work.updated', payload: work });
    return work;
  });
}
async function avatarUpload(req: FastifyRequest) {
  const invalid = '請上傳單一 file 圖片欄位';
  if (!req.isMultipart()) fail(400, invalid);
  let bytes: Buffer | undefined;
  try {
    for await (const part of req.parts({ limits: { fileSize: MAX_AVATAR_BYTES, files: 1, fields: 0, parts: 1 } })) {
      if (part.type !== 'file' || part.fieldname !== 'file' || bytes) {
        if (part.type === 'file') part.file.resume();
        fail(400, invalid);
      }
      bytes = await part.toBuffer();
    }
  } catch (error) {
    if (error instanceof req.server.multipartErrors.RequestFileTooLargeError) fail(400, '頭像不能超過 8 MB');
    fail(400, invalid);
  }
  return bytes ?? fail(400, invalid);
}
export function routes(app: FastifyInstance, works: Catalog, thumbs: Thumbnails, reveal = revealFolder, debug = false) {
  register(app, 'globalEvents', (_input, reply) => {
    const stream = streamEvents(reply);
    stream.onClose(
      works.subscribeSummaries((payload) =>
        stream.send(rest.globalEvents.response.parse({ type: 'work.summary', payload })),
      ),
    );
  });
  register(app, 'getSettings', () => ({ ...getSettings(works.env.platform), ...(debug && { debug: true }) }));
  register(app, 'patchSettings', ({ body }) => saveSettings(works.env.platform, body));
  register(
    app,
    'uploadAvatar',
    ({ params, body }) =>
      saveAvatar(works.env.platform, params.target, Buffer.from(body.buffer, body.byteOffset, body.byteLength)),
    avatarUpload,
  );
  register(app, 'deleteAvatar', ({ params }) => removeAvatar(works.env.platform, params.target));
  register(app, 'avatarFile', ({ params }, reply) => {
    const path = avatarFilePath(works.env.platform, params.file);
    reply.type('image/png').header('Cache-Control', 'private, max-age=31536000, immutable');
    if (reply.request.method === 'HEAD') return reply.header('Content-Length', statSync(path).size).send();
    return readFileSync(path);
  });
  register(app, 'putPresence', ({ params, body }) =>
    putPresence(works.get(params.id), body.item_ids, body.visible_item_ids, body.viewport),
  );
  register(app, 'markSeen', ({ params, body }) => markSeen(works.get(params.id), body.item_ids));
  register(app, 'listHistory', ({ params, query }) => listHistory(works.get(params.id), query?.before, query?.limit));
  for (const name of ['revert', 'reapply'] as const)
    register(app, name, ({ params }) => undoRedo(works.get(params.id), 'user', name === 'revert', params.history_id));
  register(app, 'health', () => ({ ok: true }));
  register(app, 'listWorks', ({ query }) => works.list(query?.archived === '1'));
  register(app, 'createWork', ({ body }) => {
    const work = works.create(body.title, body.copy_settings_from);
    works.markActive(work.id);
    return work;
  });
  register(app, 'getWork', ({ params }) => {
    const h = works.get(params.id);
    if (!h.work.archived_at) works.markActive(h.id);
    return snapshot(h);
  });
  register(app, 'answerPermission', ({ params, body }) => {
    return answerPermission(works.get(params.id), params.request_id, body.option_id, body.value);
  });
  register(app, 'patchWork', ({ params, body }) => {
    const h = works.get(params.id),
      renamed = body.title !== undefined && body.title !== h.work.title;
    if (body.background_json?.kind === 'image' && !fileRecord(h, body.background_json.sha).mime.startsWith('image/'))
      fail(400, '背景需要圖片檔案');
    return emitWork(h, body, renamed || body.background_json !== undefined);
  });
  for (const name of ['archiveWork', 'restoreWork'] as const)
    register(app, name, ({ params }) => {
      const h = works.get(params.id),
        archive = name === 'archiveWork';
      if (archive === !!h.work.archived_at) fail(409, '作品已處於指定狀態');
      return emitWork(h, { archived_at: archive ? now() : null }, true);
    });
  register(app, 'revealWork', async ({ params }) => {
    await reveal(works.get(params.id).dir);
    return { ok: true };
  });
  register(app, 'putBackground', async ({ params, body }) => {
    const h = works.get(params.id);
    const file = await putFile(h, body, { kind: 'background', clock: localClock() });
    return emitWork(h, { background_json: imageBackground(file.sha, h.work.background_json) }, true);
  });
  register(app, 'putCover', async ({ params, body }) => {
    await cover(works.get(params.id), body);
    return { ok: true };
  });
  register(app, 'getCover', ({ params }, reply) => {
    const path = directPath(works.get(params.id).dir, 'cover.webp');
    if (!existsSync(path)) fail(404, '找不到封面');
    reply.type('image/webp');
    if (reply.request.method === 'HEAD') return reply.header('Content-Length', statSync(path).size).send();
    return readFileSync(path);
  });
  canvasRoutes(app, works, thumbs, reveal);
}
function canvasRoutes(app: FastifyInstance, works: Catalog, thumbs: Thumbnails, reveal: typeof revealFolder) {
  register(app, 'downloadItem', ({ params }, reply) => downloadItem(works.get(params.id), params.item_id, reply));
  register(app, 'revealItem', async ({ params }) => {
    await reveal(revealItemPath(works.get(params.id), params.item_id), undefined, true);
    return { ok: true };
  });
  register(app, 'patchLayer', ({ params, body }) => changeLayer(works.get(params.id), params.layer_id, body));
  register(app, 'archiveLayer', ({ params }) =>
    changeLayer(works.get(params.id), params.layer_id, { archived_at: now() }),
  );
  register(app, 'composeLayers', ({ params }) => composeLayers(works.get(params.id), params.item_id));
  register(app, 'createItem', ({ params, body }) => createItem(works.get(params.id), 'user', body));
  register(app, 'patchItem', ({ params, body }) => patchItem(works.get(params.id), 'user', params.item_id, body));
  register(app, 'createGroup', ({ params, body }) =>
    groupItems(works.get(params.id), 'user', body.item_ids, body.title),
  );
  register(app, 'ungroup', ({ params }) => ungroup(works.get(params.id), 'user', params.group_id));
  register(app, 'arrangeGroup', ({ params }) => arrangeGroup(works.get(params.id), 'user', params.group_id));
  register(app, 'moveItems', ({ params, body }) => moveItems(works.get(params.id), 'user', body.items));
  register(app, 'archiveItems', ({ params, body }) => archiveItems(works.get(params.id), 'user', body.items));
  for (const name of ['archiveItem', 'restoreItem'] as const)
    register(app, name, ({ params }) =>
      archiveItem(works.get(params.id), 'user', params.item_id, name === 'archiveItem'),
    );
  mediaUpload(app, works, thumbs);
  psdRoutes(app, works, thumbs);
  register(
    app,
    'createVersion',
    ({ params, body }) => addVersion(works.get(params.id), 'user', params.item_id, body).version,
  );
  register(app, 'listVersions', ({ params }) => {
    const h = works.get(params.id);
    getItem(h.db, h.id, params.item_id);
    return versions(h.db, params.item_id);
  });
  register(app, 'putPoster', ({ params, body }) =>
    setPoster(works.get(params.id), params.version_id, body, params.item_id),
  );
  register(app, 'getBlob', ({ params, headers }, reply) => {
    const h = works.get(params.id),
      f = fileRecord(h, params.sha);
    if (f.mime === 'text/html') fail(404, '網頁資料夾不提供此接口');
    const path = filePath(h, f);
    const range = /^bytes=(\d*)-(\d*)$/i.exec(headers?.range ?? '');
    reply.type(f.mime).header('Accept-Ranges', 'bytes');
    if (f.mime === 'image/svg+xml')
      reply.header('Content-Security-Policy', `default-src 'none'; style-src 'unsafe-inline'; img-src data:`);
    const size = f.bytes;
    if (headers?.range && (!range || (!range[1] && !range[2]))) fail(416, 'Range 無效');
    if (range) {
      let start = Number(range[1] || 0);
      const end = range[1] && range[2] ? Math.min(Number(range[2]), size - 1) : size - 1;
      if (!range[1] && range[2]) start = Math.max(0, size - Number(range[2]));
      if (start > end || start >= size) fail(416, 'Range 無效');
      reply
        .code(206)
        .header('Content-Range', `bytes ${start}-${end}/${size}`)
        .header('Content-Length', String(end - start + 1));
      if (reply.request.method === 'HEAD') return reply.send(Readable.from([]));
      return reply.send(createReadStream(path, { start, end }));
    }
    reply.header('Content-Length', size);
    if (reply.request.method === 'HEAD') return reply.send(Readable.from([]));
    return reply.send(createReadStream(path));
  });
  register(app, 'getThumb', async ({ params }, reply) => {
    const h = works.get(params.id);
    const file = fileRecord(h, params.sha);
    if (file.mime.startsWith('video/') || file.mime === 'text/html' || file.mime === psdMime) fail(404, '請讀取預覽圖');
    reply.type('image/webp');
    return thumbs.get(h, file, params.size);
  });
  for (const name of ['undo', 'redo'] as const)
    register(app, name, ({ params }) => undoRedo(works.get(params.id), 'user', name === 'undo'));
  register(app, 'events', ({ params, query, headers }, reply) => {
    const h = works.get(params.id);
    if (!h.work.archived_at) works.markActive(h.id);
    const after = headers?.['last-event-id'] ?? query?.after;
    const events = after === undefined ? [] : replay(h, after);
    const stream = streamEvents(reply);
    const send = (event: (typeof events)[number]) =>
      stream.send(
        rest.events.response.parse(event),
        event.type === 'agent.status' || event.type === 'thread.progress' ? undefined : event.seq,
      );
    h.listeners.add(send);
    presenceConnection(h);
    stream.onClose(() => {
      h.listeners.delete(send);
      presenceConnection(h);
      h.touched = Date.now();
    });
    for (const event of events) send(event);
    const seq = latest(h);
    for (const payload of currentStatuses(h)) send({ type: 'agent.status', seq, payload });
    for (const payload of currentProgresses(h)) send({ type: 'thread.progress', seq, payload });
  });
}
