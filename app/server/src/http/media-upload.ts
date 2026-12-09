import { rmSync } from 'node:fs';
import { Readable } from 'node:stream';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { rest, multipartMediaFields, isMarkdownFile, markdownMime } from '@sakkan/shared';
import { fileRecord, stageUpload, withStagedFile, type Thumbnails } from '../blobs/store.js';
import { compareCardRoutes } from './compare-card.js';
import { cropItemRoutes } from './crop-item.js';
import { download } from '../blobs/download.js';
import { maxVideoBytes } from '../blobs/media.js';
import { placeItem } from '../db/canvas.js';
import { fail, localClock, type ImageName } from '../works/paths.js';
import type { Catalog, WorkHandle } from '../works/catalog.js';
async function multipart(req: FastifyRequest, h: WorkHandle) {
  let staged: Awaited<ReturnType<typeof stageUpload>> | undefined;
  const data: Record<string, unknown> = {};
  try {
    for await (const part of req.parts({ limits: { fileSize: maxVideoBytes + 1, files: 1, fields: 6, parts: 8 } })) {
      if (part.type === 'file') {
        if (staged || !['file', 'bytes'].includes(part.fieldname)) fail(400, '上傳欄位無效');
        const markdown = isMarkdownFile(part.filename ?? '', part.mimetype);
        staged = await stageUpload(h, part.file, { filename: part.filename ?? '', mime: part.mimetype });
        if (part.file.truncated) fail(413, '媒體太大');
        data.mime = markdown ? markdownMime : part.mimetype;
        data.name = part.filename;
      } else if (
        ['kind', 'source_version_id', 'at_sec', 'x', 'y', 'w'].includes(part.fieldname) &&
        !(part.fieldname in data)
      ) {
        const numeric = ['x', 'y', 'w', 'at_sec'].includes(part.fieldname);
        data[part.fieldname] =
          numeric && typeof part.value === 'string' && part.value.trim() ? Number(part.value) : part.value;
      } else fail(400, '上傳欄位無效');
    }
    data.kind ??= 'file';
    if (data.kind === 'clipboard') delete data.name;
    const fields = multipartMediaFields.safeParse(data);
    if (!fields.success || !staged || (!staged.bytes && fields.data.mime !== markdownMime)) fail(400, '上傳欄位無效');
    return {
      body: fields.data,
      source: {
        staged,
        mime: fields.data.mime,
        filename: fields.data.kind === 'file' ? fields.data.name : fields.data.mime === 'text/html' ? 'index.html' : '',
      },
    };
  } catch (e) {
    if (staged) rmSync(staged.path, { force: true });
    throw e;
  }
}
async function readUpload(req: FastifyRequest, h: WorkHandle) {
  if (req.isMultipart()) return multipart(req, h);
  const checked = rest.upload.request.safeParse({ params: { id: h.id }, body: req.body });
  if (!checked.success) fail(400, '上傳欄位無效');
  const body = checked.data.body;
  if (body.kind === 'url') {
    const { name, stream, mime } = await download(body.url);
    return { body, source: { stream, filename: name, mime } };
  }
  return {
    body,
    source: {
      stream: Readable.from([body.bytes]),
      mime: body.mime,
      filename: body.kind === 'file' ? body.name : body.mime === 'text/html' ? 'index.html' : '',
    },
  };
}
export function mediaUpload(app: FastifyInstance, works: Catalog, thumbs: Thumbnails) {
  compareCardRoutes(app, works, thumbs);
  cropItemRoutes(app, works, thumbs);
  const contract = rest.upload;
  app.route({
    method: contract.method,
    url: contract.path,
    config: { auth: contract.auth },
    handler: async (req) => {
      const params = rest.upload.request.shape.params.safeParse(req.params);
      if (!params.success || Object.keys(req.query as object).length) fail(400, '請求欄位或格式無效');
      const h = works.get(params.data.id);
      h.pending++;
      try {
        const { body, source } = await readUpload(req, h);
        const filename = source.filename;
        const name: ImageName =
          body.kind === 'clipboard' ? { kind: 'paste', clock: localClock() } : { kind: 'upload', original: filename };
        return await withStagedFile(h, source, name, (publish) => {
          const { file, meta } = publish();
          const result = placeItem(h, 'user', file, {
            x: body.kind === 'url' ? 0 : (body.x ?? 0),
            y: body.kind === 'url' ? undefined : body.y,
            w: body.kind === 'file' ? body.w : undefined,
            title: name.kind === 'paste' ? `貼上_${name.clock}` : filename,
            sourceUrl: body.kind === 'url' ? body.url : undefined,
            media_json: meta.media_json,
            design: meta.displaySize ?? meta,
            source_version_id: 'source_version_id' in body ? body.source_version_id : undefined,
            at_sec: 'at_sec' in body ? body.at_sec : undefined,
          });
          if (result.version.poster_sha) thumbs.enqueue(h, fileRecord(h, result.version.poster_sha));
          else if (meta.mime.startsWith('image/')) thumbs.enqueue(h, file);
          return contract.response.parse(result);
        });
      } finally {
        h.pending--;
      }
    },
  });
}
