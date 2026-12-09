import { posix, win32 } from 'node:path';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  AVATAR_TARGETS,
  isPsdFile,
  isPsd,
  psdMime,
  mediaKind,
  mediaJsonSchema,
  psdMaskMetaSchema,
  initialPsdState,
  psdViewStateSchema,
  DEFAULT_USER_NAME,
  rest,
  userAvatar,
  workSchema,
  threadHandoffSchema,
  handoffOptionsSchema,
  transferSessionBodySchema,
  workSummarySchema,
  fileSchema,
  agentSchema,
  sessionSchema,
  itemSchema,
  strokeDataSchema,
  versionSchema,
  lineageSchema,
  imageLayerSchema,
  threadSchema,
  threadSummarySchema,
  messageSchema,
  selectionSchema,
  historyEntrySchema,
  eventRowSchema,
  eventSchema,
  eventNames,
} from '../index.js';
import * as f from './fixtures.js';

it('defaults legacy profiles and validates avatar targets, PNG filenames and trimmed names', () => {
  const defaults = rest.getSettings.response.parse({ new_mark: 'click' });
  expect(defaults).toMatchObject({ user_name: 'User', avatars: {} });
  expect(userAvatar(DEFAULT_USER_NAME)).toBe('U');
  expect(userAvatar('  🐻晴  ')).toBe('🐻');
  expect(userAvatar(' \t ')).toBe('U');
  const accepts = (avatars: unknown) => rest.getSettings.response.safeParse({ ...defaults, avatars }).success;
  for (const target of AVATAR_TARGETS) expect(accepts({ [target]: `${target}-abc.PNG` })).toBe(true);
  for (const invalid of [{ unknown: 'abc.png' }, { user: '../abc.png' }, { pi: 'abc.jpg' }])
    expect(accepts(invalid)).toBe(false);
  expect(rest.patchSettings.request.parse({ body: { user_name: ' 安 ' } }).body.user_name).toBe('安');
  for (const user_name of [' ', '安'.repeat(31)])
    expect(rest.patchSettings.request.safeParse({ body: { user_name } }).success).toBe(false);
});
it('identifies both Photoshop formats and validates mask bounds and state', () => {
  for (const name of ['source.PSD', 'source.psb']) expect(isPsdFile(name)).toBe(true);
  const meta = mediaJsonSchema.parse({ format: 'psd', is_psb: true, layer_count: 2 });
  expect(isPsd(meta)).toBe(true);
  expect(mediaKind({ kind: 'image' }, { mime: psdMime, media_json: meta })).toBe('psd');
  const mask = {
    bbox: { left: -5, top: 0, right: 3, bottom: 4 },
    defaultColor: 0,
    disabled: false,
    fromVectorData: false,
    density: 0.5,
    feather: 2,
  };
  expect(psdMaskMetaSchema.safeParse(mask).success).toBe(true);
  expect(psdMaskMetaSchema.safeParse({ ...mask, density: 2 }).success).toBe(false);
  expect(psdViewStateSchema.parse(initialPsdState({ hasCompositePreview: true })).useOriginalComposite).toBe(true);
});
const handoff = {
  from_session_id: f.id,
  from_thread_id: null,
  from_agent_id: f.id,
  from_agent_name: f.agent.name,
  from_agent_kind: f.agent.kind,
  from_title: f.session.title,
  summary: '交班單',
  created_at: f.now,
};
const records: [string, z.ZodType, unknown, unknown][] = [
  ['session handoffs', threadHandoffSchema, handoff, { ...handoff, from_agent_kind: 'other' }],
  ['works', workSchema, f.work, { ...f.work, created_at: 'yesterday' }],
  ['work summaries', workSummarySchema, f.workSummary, { ...f.workSummary, unread_count: -1 }],
  ['files', fileSchema, f.file, { ...f.file, sha: 'a.png' }],
  ['agents', agentSchema, f.agent, { ...f.agent, permission: 'admin' }],
  ['sessions', sessionSchema, f.session, { ...f.session, writer_mode: 'shared' }],
  ['items', itemSchema, f.item, { ...f.item, owner: 'agent:invalid' }],
  ['stroke data', strokeDataSchema, f.stroke, { ...f.stroke, tool: 'line' }],
  ['versions', versionSchema, f.version, { ...f.version, blob_sha: f.id }],
  ['lineage', lineageSchema, f.lineage, { ...f.lineage, relation: 'similar' }],
  ['image_layers', imageLayerSchema, f.layer, { ...f.layer, opacity: 2 }],
  ['threads', threadSchema, f.thread, { ...f.thread, id: 'invalid' }],
  ['thread summaries', threadSummarySchema, f.threadSummary, { ...f.threadSummary, state: 'queued' }],
  ['messages', messageSchema, f.message, { ...f.message, role: 'agent' }],
  ['selections', selectionSchema, f.selection, { ...f.selection, norm_rect_json: { x: 1, y: 0, w: 1, h: 1 } }],
  ['history', historyEntrySchema, f.history, { ...f.history, forward_json: undefined }],
  ['events', eventRowSchema, f.row, { ...f.row, type: 'message.created' }],
];
describe('database records', () => {
  it.each(records)('%s validates fields', (_name, schema, good, bad) => {
    expect(schema.parse(good)).toEqual(good);
    expect(schema.safeParse(bad).success).toBe(false);
  });
});
it.each([
  [0.1, true],
  [4, true],
  [0.09, false],
  [4.01, false],
] as const)('checks viewport scale %s', (scale, valid) => {
  const work = { ...f.work, opened_at: f.now, archived_at: f.now, viewport_json: { x: -5, y: 10, scale } };
  expect(workSchema.safeParse(work).success).toBe(valid);
});
it.each(['waiting', 'working', 'replied'])('validates thread state %s and requires its agent', (state) => {
  expect(threadSummarySchema.safeParse({ ...f.threadSummary, state }).success).toBe(true);
  expect(threadSummarySchema.safeParse({ ...f.thread, state }).success).toBe(false);
});
it.each([
  [{ ...f.stroke, tool: 'ellipse' }, true],
  [{ ...f.stroke, tool: 'arrow' }, true],
  [{ ...f.stroke, tool: 'text', text: '陰影' }, true],
  [{ ...f.stroke, tool: 'text' }, false],
  [{ ...f.stroke, text: '陰影' }, false],
  [{ ...f.stroke, color: '' }, false],
  [{ ...f.stroke, width: 0 }, false],
  [{ ...f.stroke, points: [0] }, false],
  [{ ...f.stroke, points: [-0.1, 1] }, false],
  [{ ...f.stroke, points: [0, 1.1] }, false],
] as const)('checks stroke data %o', (data_json, valid) => {
  expect(strokeDataSchema.safeParse(data_json).success).toBe(valid);
  expect(itemSchema.safeParse({ ...f.item, kind: 'stroke', data_json }).success).toBe(valid);
});
it('defaults each summary section to enabled and requires a target and nonblank handoff', () => {
  expect(handoffOptionsSchema.parse({ include_notes: false })).toEqual({
    include_notes: false,
    include_messages: true,
    include_assets: true,
  });
  const body = { client_key: f.id, summary: '  ## 保留排版\n' };
  expect(transferSessionBodySchema.parse({ ...body, target_agent_kind: 'pi' }).summary).toBe(body.summary);
  for (const extra of [
    {},
    { target_agent_kind: 'external' },
    { target_agent_id: f.id, summary: ' \n' },
    { target_agent_id: f.id, model: '--flag' },
  ]) {
    expect(transferSessionBodySchema.safeParse({ ...body, ...extra }).success).toBe(false);
  }
});
// Reject absolute paths in both conventions, regardless of the OS running the test.
it.each(['../a.png', win32.join('C:\\', 'images', 'a.png'), posix.join('/', 'images', 'a.png'), 'images/../a.png'])(
  'rejects non-local rel_path %s',
  (rel_path) => {
    expect(fileSchema.safeParse({ ...f.file, rel_path }).success).toBe(false);
  },
);
const payloads = {
  'work.updated': f.work,
  'permission.created': f.permission,
  'permission.updated': { ...f.permission, status: 'answered', choice: 'allow', answered_at: f.now },
  'item.created': f.item,
  'item.updated': f.item,
  'item.archived': { ...f.item, archived_at: f.now },
  'item.restored': f.item,
  'version.created': f.version,
  'version.updated': f.version,
  'layer.created': f.layer,
  'layer.updated': f.layer,
  'layer.archived': { ...f.layer, archived_at: f.now },
  'layer.restored': f.layer,
  'thread.updated': f.threadSummary,
  'thread.progress': {
    thread_id: f.id,
    session_id: f.id,
    agent_id: f.id,
    active: true,
    summary: '看圖',
    thinking: '',
    steps: [{ id: 'tool', title: '看圖', status: 'running' }],
    text: '',
    started_at: f.now,
  },
  'message.created': f.message,
  'message.status': { id: f.id, status: 'resolved' },
  'session.updated': f.session,
  'agent.updated': f.agent,
  'agent.status': { agent_id: f.id, state: 'working' },
  'agent.cursor': { agent_id: f.id, phase: 'move', x: 40, y: 20, label: '放上畫布' },
  'history.updated': {
    id: f.id,
    actor: 'user',
    created_at: f.now,
    applied: true,
    summary: '放了「草稿」',
    item_ids: [f.id],
  },
  'snapshot.reset': {},
} satisfies Record<(typeof eventNames)[number], unknown>;
describe('SSE', () => {
  it.each(eventNames)('%s preserves the sequence number and checks the payload', (type) => {
    const event = { seq: 12, type, payload: payloads[type] };
    expect(eventSchema.parse(event)).toEqual(event);
    expect(eventSchema.safeParse({ ...event, payload: { unrelated: true } }).success).toBe(false);
    expect(eventSchema.safeParse({ ...event, seq: -1 }).success).toBe(false);
  });
});
