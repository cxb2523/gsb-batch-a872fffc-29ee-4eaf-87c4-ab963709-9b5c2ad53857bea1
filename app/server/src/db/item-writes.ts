import { lstatSync } from 'node:fs';
import { ulid } from 'ulid';
import {
  isPsd,
  psdMime,
  hasVersionDesignSize,
  isMarkdown,
  markdownSource,
  itemSchema,
  noteStyleSchema,
  rest,
  strokeDataSchema,
  versionSchema,
  type Actor,
  type FileRecord,
  type Item,
  type Version,
  type RequestOf,
} from '@sakkan/shared';
import { directPath, fail } from '../works/paths.js';
import type { WorkHandle } from '../works/catalog.js';
import { psdForVersion } from '../blobs/psd-parse.js';
import { filePath, fileRecord } from '../blobs/store.js';

import { getItem, insert, now, update } from './records.js';
import type { Changes, Step } from './history.js';
import { authorize } from './permissions.js';
import { isSecretQueryName } from './permissions-ask.js';
import { requireAvailable } from './protection.js';

function requireStrokeParent(h: WorkHandle, id: string | null | undefined) {
  if (
    !id ||
    !h.db.prepare("SELECT 1 FROM items WHERE id=? AND kind IN ('image','video','html') AND archived_at IS NULL").get(id)
  )
    fail(400, '標註需要同作品的未封存圖片、影片或網頁');
}

function validateLinks(h: WorkHandle, id: string, changes: Changes, stroke = false) {
  if (
    changes.current_version_id &&
    !h.db.prepare('SELECT 1 FROM versions WHERE id=? AND item_id=?').get(changes.current_version_id, id)
  )
    fail(400, '版本不屬於這個物件');
  if (stroke) {
    requireStrokeParent(h, changes.parent_id);
    if (!strokeDataSchema.safeParse(changes.data_json).success) fail(400, '標註資料無效');
  } else if (changes.parent_id) {
    const parents = h.db
      .prepare(
        `WITH RECURSIVE p(id,parent_id) AS (SELECT id,parent_id FROM items WHERE id=? AND kind='group' AND archived_at IS NULL UNION SELECT i.id,i.parent_id FROM items i JOIN p ON i.id=p.parent_id) SELECT id FROM p`,
      )
      .all(changes.parent_id);
    if (!parents.length || parents.some((p) => p.id === id)) fail(400, '群組無效');
  }
}
export function liveItem(h: WorkHandle, id: string) {
  const item = getItem(h.db, h.id, id);
  if (item.archived_at) fail(409, '請先還原物件');
  return item;
}
export function newMark(actor: Actor) {
  return actor === 'user' ? {} : { new_by: actor, new_at: now() };
}
export function change(s: Step, item: Item, changes: Changes) {
  const { actor, h } = s;
  if (changes.locked !== undefined) authorize(h, actor, 'lock');
  const unlock = changes.locked === false && Object.keys(changes).length === 1;
  const moved = ['x', 'y', 'w', 'h', 'rotation', 'parent_id'].some((key) => key in changes);
  if (!unlock) requireAvailable(h, actor, item, moved);
  if (item.kind === 'note' && changes.data_json && !noteStyleSchema.safeParse(changes.data_json).success)
    fail(400, '備註字級或大小設定無效');
  validateLinks(h, item.id, item.kind === 'stroke' ? { ...item, ...changes } : changes, item.kind === 'stroke');
  if (changes.parent_id && (actor !== 'user' || item.kind !== 'stroke'))
    requireAvailable(h, actor, liveItem(h, changes.parent_id));
  if ('parent_id' in changes) {
    if (item.parent_id) s.ids.add(item.parent_id);
    if (changes.parent_id) s.ids.add(changes.parent_id);
  }
  const mark = ['x', 'y', 'w', 'h'].some((k) => k in changes);
  return s.write(item, changes, mark ? newMark(actor) : {});
}
function nextZ(top: string) {
  if (top < 'a0000000000') return 'a0000000000';
  const increment = (prefix: string, digits: string) =>
    prefix + (parseInt(digits, 36) + 1).toString(36).padStart(10, '0');
  const standard = /^a([0-9a-z]{10})/.exec(top);
  if (standard && standard[1] !== 'zzzzzzzzzz') return increment('a', standard[1]);
  const suffix = /^([\s\S]*~)([0-9a-z]{10})/.exec(top);
  if (suffix && suffix[2] !== 'zzzzzzzzzz') return increment(suffix[1], suffix[2]);
  return `${top}~0000000000`;
}
export function create(s: Step, fields: RequestOf<'createItem'>['body']) {
  const { h, actor } = s;
  const input = rest.createItem.request.safeParse({ params: { id: h.id }, body: fields });
  if (!input.success) fail(400, '物件欄位無效');
  if (fields.locked !== undefined && actor !== 'user') authorize(h, actor, 'lock');
  const time = now();
  const top = String(h.db.prepare('SELECT MAX(z) z FROM items WHERE archived_at IS NULL').get()?.z ?? '');
  const item = itemSchema.parse({
    parent_id: null,
    x: 0,
    y: 0,
    w: 200,
    h: 150,
    rotation: 0,
    hidden: false,
    locked: false,
    data_json: {},
    ...input.data.body,
    z: input.data.body.z ?? nextZ(top),
    id: ulid(),
    work_id: h.id,
    owner: actor,
    current_version_id: null,
    rev: 1,
    created_at: time,
    updated_at: time,
    archived_at: null,
    ...newMark(actor),
  });
  if (item.kind === 'note' && !noteStyleSchema.safeParse(item.data_json).success) fail(400, '備註字級或大小設定無效');
  validateLinks(h, item.id, item, item.kind === 'stroke');
  if (item.parent_id) {
    const addingMark = item.kind === 'stroke' && (s.action === 'mark' || s.action === 'note');
    if (!addingMark && (actor !== 'user' || item.kind !== 'stroke'))
      requireAvailable(h, actor, liveItem(h, item.parent_id));
    s.ids.add(item.parent_id);
  }
  insert(h.db, 'items', item);
  s.record(item.id, { archived_at: null }, { archived_at: time });
  s.frames.note(undefined, item);
  return item;
}
export type VersionInput = RequestOf<'createVersion'>['body'];
function shareableMetadata(meta: VersionInput['gen_meta_json']) {
  if (!meta || !Object.hasOwn(meta, 'source_url')) return meta;
  const raw = meta.source_url;
  const url = typeof raw === 'string' ? URL.parse(raw) : null;
  if (!url || !['http:', 'https:'].includes(url.protocol)) fail(400, '來源網址需要 HTTP 或 HTTPS');
  // Preserve order, repeated keys and the encoding of unrelated query values.
  const query = url.search.slice(1);
  const masked = query
    .split('&')
    .map((pair) => {
      const equals = pair.indexOf('=');
      if (equals < 0) return pair;
      const [name] = new URLSearchParams(pair).keys();
      return name && isSecretQueryName(name) ? `${pair.slice(0, equals + 1)}REDACTED` : pair;
    })
    .join('&');
  if (query === masked && !url.username && !url.password) return meta;
  url.username = url.password = '';
  if (query !== masked) url.search = masked;
  return { ...meta, source_url: url.href };
}

function versionMedia(h: WorkHandle, file: FileRecord, proposed: VersionInput['media_json']) {
  if (file.mime === 'text/html') {
    // An older client may have already written an unmarked version of this Markdown bundle.
    const row = h.db
      .prepare(
        "SELECT media_json FROM versions WHERE blob_sha=? AND media_json->>'format'='markdown' ORDER BY rowid DESC LIMIT 1",
      )
      .get(file.sha);
    const original: Version['media_json'] = row ? JSON.parse(String(row.media_json)) : null;
    const markdown = isMarkdown(proposed) ? proposed : isMarkdown(original) ? original : null;
    if (markdown) {
      const source = directPath(filePath(h, file), markdownSource);
      if (!lstatSync(source, { throwIfNoEntry: false })?.isFile()) fail(400, '找不到 Markdown 原檔');
      return {
        ...markdown,
        csp_domains: proposed && 'csp_domains' in proposed ? proposed.csp_domains : markdown.csp_domains,
      };
    }
    return proposed && 'csp_domains' in proposed ? proposed : { csp_domains: [] };
  }
  if (isPsd(proposed) && file.mime !== psdMime) fail(400, '這個原檔不是 PSD');
  if (isMarkdown(proposed)) fail(400, '這個原檔不是 Markdown 文件');
  const previous = h.db
    .prepare('SELECT media_json FROM versions WHERE blob_sha=? ORDER BY num DESC LIMIT 1')
    .get(file.sha);
  return previous ? (previous.media_json ? JSON.parse(String(previous.media_json)) : null) : proposed;
}

export function writeVersion(s: Step, item: Item, input: VersionInput, initial = false, source?: string) {
  const { h, actor } = s;
  if ('poster_sha' in input) fail(400, '建立版本時不能指定預覽圖');
  const { copy_from_version_id, ...fields } = input;
  const file = fileRecord(h, fields.blob_sha);
  const { mime, width, height } = file;
  if (!hasVersionDesignSize({ ...fields, mime })) fail(400, '網頁版本需要正整數的設計寬高');
  // This work's database owns both the source version and its poster. An edit_from parent alone
  // does not request a copy, and a client cannot choose an arbitrary poster SHA.
  const copySource = copy_from_version_id ?? (initial ? source : undefined);
  const copied = copySource
    ? h.db
        .prepare(
          `SELECT f.sha AS poster_sha FROM versions v LEFT JOIN files f ON f.sha=v.poster_sha AND f.mime='image/png'
     WHERE v.id=? AND v.blob_sha=?`,
        )
        .get(copySource, file.sha)
    : undefined;
  if (copy_from_version_id && !copied) fail(400, '複製來源版本與原檔不符');
  if (fields.parent_version_id) validateLinks(h, item.id, { current_version_id: fields.parent_version_id });
  const num = Number(h.db.prepare('SELECT MAX(num) n FROM versions WHERE item_id=?').get(item.id)?.n ?? 0) + 1;
  const media = versionMedia(h, file, fields.media_json) ?? null;
  const genMeta = shareableMetadata(fields.gen_meta_json);
  const psd = mime === psdMime ? psdForVersion(h, file.sha, copySource ?? undefined) : undefined;
  const version = versionSchema.parse({
    ...fields,
    mime,
    poster_sha: psd?.posterSha ?? copied?.poster_sha ?? null,
    media_json: media,
    gen_meta_json: genMeta,
    width: mime === 'text/html' ? fields.width : width,
    height: mime === 'text/html' ? fields.height : height,
    id: psd?.versionId ?? ulid(),
    item_id: item.id,
    num,
    created_by: actor,
    created_at: now(),
  });
  insert(h.db, 'versions', version);
  if (psd)
    insert(h.db, 'psd_documents', {
      version_id: version.id,
      item_id: item.id,
      initial_manifest_json: psd.initial,
      manifest_json: psd.manifest,
      state_json: psd.state,
      updated_at: now(),
    });
  const parent = source ?? version.parent_version_id;
  if (parent)
    insert(h.db, 'lineage', { child_version_id: version.id, source_version_id: parent, relation: 'edit_from' });
  const changes = { current_version_id: version.id };
  if (initial) {
    update(h.db, 'items', item.id, changes);
    s.notify({ type: 'item.created', payload: { ...item, ...changes } });
  }
  s.notify({ type: 'version.created', payload: version });
  if (!initial) s.write(item, changes, newMark(actor));
  return version;
}
