import { expect, it } from 'vitest';
import { DEFAULT_DISPLAY_SETTINGS, rest, type Endpoint, type RequestOf, type ResponseOf } from '../index.js';
import * as f from './fixtures.js';

const params = { id: f.id };
const byId = { params };
const byAgent = { params: { ...params, agent_id: f.agent.id } };
const byItem = { params: { ...params, item_id: f.item.id } };
const byGroup = { params: { ...params, group_id: f.id } };
const revision = { item_id: f.item.id, rev: f.item.rev };
const byThread = { params: { ...params, thread_id: f.thread.id } };
const nextVersion = { ...f.version, id: f.lineage.source_version_id, num: 2 };
const badId = { params: { id: '1' } };
const profile = { user_name: 'User', avatars: {}, ...DEFAULT_DISPLAY_SETTINGS };
const avatarParams = { target: 'user' } as const;
const avatarSettings = { ...profile, new_mark: 'click', avatars: { user: 'user-01.png' } } as const;
const bytes = new Uint8Array([137, 80, 78, 71]);
const { created_at, updated_at, work_id, archived_at, ...summary } = f.item;
const { id, item_id, num, poster_sha, created_by, created_at: versionTime, ...versionInput } = f.version;
const selectionInput = {
  images: [{ item_id: f.item.id, version_id: f.version.id }],
  kind: 'area' as const,
  world_rect_json: f.selection.world_rect_json,
  screenshot:
    'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+lm9sAAAAASUVORK5CYII=',
};
const messageDetail = { message: f.message, selections: [f.selection] };
const messageBody = {
  client_key: f.id,
  text: '請調整',
  anchor_x: 3,
  anchor_y: 5,
  session_id: id,
  selections: [selectionInput],
};
type Examples = { [K in Endpoint]: [RequestOf<K>, unknown, ResponseOf<K>, unknown] };
const psdState = { activeCompId: null, useOriginalComposite: false, overrides: {}, radioGroups: {}, userComps: [] };
const psdResult = {
  version_id: f.version.id,
  state: psdState,
  manifest: {
    schemaVersion: 1 as const,
    isPsb: false,
    sourceSoftwareHint: 'unknown',
    width: 1,
    height: 1,
    colorMode: 'RGB',
    bitsPerChannel: 8 as const,
    workingColorSpace: 'sRGB' as const,
    hasCompositePreview: false,
    layers: [],
    layerComps: [],
    capabilitiesReport: {
      hasAdjustmentLayers: false,
      hasUnsupportedEffects: false,
      hasUnflattenedLinkedSmartObjects: false,
      hasPassThroughWithAlphaOrMask: false,
    },
  },
};
const examples: Examples = {
  getPsdManifest: [byItem, byId, psdResult, {}],
  patchPsdState: [
    { ...byItem, body: { overrides: {} } },
    { ...byItem, body: { overrides: { l: { opacity: 1.5 } } } },
    { version_id: f.version.id, state: psdState },
    {},
  ],
  psdAsset: [
    { params: { ...params, version_id: f.id, asset: 'layer_1_orig.png' } },
    { params: { ...params, version_id: f.id, asset: '../a.png' } },
    bytes,
    'PNG',
  ],
  exportPsdPng: [byItem, byId, bytes, 'PNG'],
  materializePsd: [
    { ...byItem, body: { mode: 'canvas' } },
    { ...byItem, body: { mode: 'file' } },
    { items: [f.item] },
    {},
  ],
  mergePsdLayers: [
    { ...byItem, body: { op: 'merge-down', layer_id: '1' } },
    { ...byItem, body: { op: 'merge-down' } },
    psdResult,
    {},
  ],
  organizePsdLayers: [
    { ...byItem, body: { op: 'group', layer_ids: ['1', '2'], name: '差分', radio: true, state: psdState } },
    { ...byItem, body: { op: 'group', layer_ids: ['1', '1'] } },
    { ...psdResult, manifest_modified: true },
    { ...psdResult, manifest_modified: false },
  ],
  resetPsd: [byItem, byId, psdResult, {}],
  getFolders: [{}, badId, { agent_dir: '', works_dir: '', source: 'setup', can_pick: true }, {}],
  checkFolder: [{ body: { which: 'agent', path: '/tmp' } }, {}, { ok: true }, {}],
  pickFolder: [{ body: { which: 'works' } }, {}, { path: null }, {}],
  setFolders: [{ body: { agent_dir: '/a', works_dir: '/b', move_works: false } }, {}, { restarting: true }, {}],
  setupFolders: [{ body: { agent_dir: '/a', works_dir: '/b' } }, {}, { ok: true }, {}],
  patchLayer: [
    { params: { ...params, layer_id: f.id }, body: { opacity: 0.5 } },
    { params: { ...params, layer_id: f.id }, body: { opacity: 2 } },
    f.layer,
    {},
  ],
  archiveLayer: [{ params: { ...params, layer_id: f.id } }, byId, f.layer, {}],
  composeLayers: [byItem, byId, f.version, {}],
  getSettings: [{}, badId, { new_mark: 'click', debug: true, ...profile }, { new_mark: 'click', debug: false }],
  patchSettings: [
    { body: { new_mark: 'seen', user_name: '小安' } },
    { body: { avatars: { user: 'forged.png' } } },
    { ...profile, new_mark: 'seen', user_name: '小安' },
    {},
  ],
  uploadAvatar: [
    { params: avatarParams, body: bytes },
    { params: { target: 'other' }, body: bytes },
    avatarSettings,
    {},
  ],
  deleteAvatar: [{ params: avatarParams }, { params: { target: 'user.png' } }, { ...profile, new_mark: 'click' }, {}],
  avatarFile: [{ params: { file: 'user-01.png' } }, { params: { file: '../user.png' } }, bytes, 'base64'],
  putPresence: [{ params, body: { item_ids: [f.id] } }, badId, { ok: true }, {}],
  markSeen: [{ params, body: { item_ids: [f.id] } }, badId, { ok: true }, {}],
  listHistory: [{ params, query: { before: f.id, limit: '50' } }, { params, query: { limit: '-1' } }, [], {}],
  revert: [{ params: { ...params, history_id: f.id } }, byId, { applied: true, seq: 1 }, {}],
  reapply: [{ params: { ...params, history_id: f.id } }, byId, { applied: true, seq: 2 }, {}],
  health: [{}, { extra: 1 }, { ok: true }, { ok: false }],
  postDebugLog: [
    { body: { source: 'input', message: 'Ctrl+G 分組：完成\nCtrl+K：沒有對應的操作' } },
    { body: { source: 'extra', message: '網頁失敗' } },
    { ok: true },
    { ok: false },
  ],
  installedAgents: [{}, badId, ['pi', 'codex'], ['external']],
  externalPrompt: [byId, badId, { agent: { ...f.agent, kind: 'external' }, prompt: 'prompt' }, {}],
  workspaceMcpPrompt: [
    {},
    badId,
    { url: 'http://127.0.0.1:8800/mcp/active', token: 'a'.repeat(64), prompt: 'prompt' },
    {},
  ],
  listWorks: [{ query: { archived: '1' } }, { query: { archived: '0' } }, [f.workSummary], [f.work]],
  createWork: [{ body: { title: '草稿', copy_settings_from: f.id } }, { body: { copy_agents_from: f.id } }, f.work, {}],
  patchWork: [{ params, body: { viewport_json: { x: 3, y: -8, scale: 2 } } }, { params, body: {} }, f.work, {}],
  archiveWork: [byId, badId, { ...f.work, archived_at: f.now }, {}],
  restoreWork: [byId, badId, f.work, {}],
  revealWork: [byId, badId, { ok: true }, { ok: false }],
  putBackground: [{ params, body: bytes }, { params, body: new Uint8Array() }, f.work, {}],
  putCover: [{ params, body: bytes }, { params, body: new Uint8Array() }, { ok: true }, { ok: false }],
  getCover: [byId, badId, bytes, 'base64'],
  getWork: [
    byId,
    badId,
    {
      work: f.work,
      agents: [f.agent],
      sessions: [f.session],
      items: [{ ...summary, current_version: null }],
      threads: [f.threadSummary],
      permissions: [f.permission],
      layers: [f.layer],
      seq: 0,
    },
    {},
  ],
  createItem: [{ params, body: { kind: 'note' } }, { params, body: { kind: 'canvas' } }, f.item, f.work],
  patchItem: [
    { ...byItem, body: { rev: 1, current_version_id: nextVersion.id } },
    { ...byItem, body: { current_version_id: nextVersion.id } },
    f.item,
    {},
  ],
  archiveItem: [byItem, byId, { ...f.item, archived_at: f.now }, {}],
  restoreItem: [byItem, byId, f.item, {}],
  createGroup: [
    { params, body: { item_ids: [f.item.id], title: '草稿組' } },
    { params, body: { item_ids: [f.item.id, f.item.id] } },
    { ...f.item, kind: 'group' },
    {},
  ],
  ungroup: [byGroup, byId, [f.item], {}],
  arrangeGroup: [byGroup, byId, [f.item], {}],
  moveItems: [
    { params, body: { items: [{ ...revision, x: 4, y: 5 }] } },
    { params, body: { items: [{ item_id: f.item.id, x: 4, y: 5 }] } },
    [f.item],
    {},
  ],
  archiveItems: [
    { params, body: { items: [revision] } },
    { params, body: { items: [revision, revision] } },
    [{ ...f.item, archived_at: f.now }],
    {},
  ],
  undo: [byId, badId, { applied: true, seq: 3 }, { applied: 1, seq: 3 }],
  redo: [byId, badId, { applied: false, seq: 0 }, { applied: true }],
  events: [
    { params, query: { after: '2' }, headers: { 'last-event-id': '2' } },
    { params, query: { after: '' } },
    { type: 'snapshot.reset', seq: 2, payload: {} },
    {},
  ],
  downloadItem: [byItem, byId, bytes, 'base64'],
  revealItem: [byItem, byId, { ok: true }, { ok: false }],
  upload: [
    { params, body: { kind: 'file', mime: 'image/png', name: 'a.png', bytes } },
    { params, body: { kind: 'url', url: 'file:///test' } },
    { item: f.item, version: f.version },
    f.item,
  ],
  createCompareCard: [
    {
      params,
      body: {
        left: { item_id: f.item.id, version_id: f.version.id },
        right: { item_id: f.item.id, version_id: nextVersion.id },
      },
    },
    { params, body: { left: { item_id: f.item.id, version_id: f.version.id } } },
    { item: f.item, version: f.version },
    f.item,
  ],
  cropItem: [
    { ...byItem, body: { rect: { x: 0.1, y: 0.2, w: 0.5, h: 0.4 }, title: '裁切' } },
    { ...byItem, body: { rect: { x: 0.8, y: 0.2, w: 0.5, h: 0.4 } } },
    { item: f.item, version: f.version },
    f.item,
  ],
  stackCanvasImages: [
    {
      params,
      body: { item_ids: [f.item.id, nextVersion.id], mode: 'psd', bounds: 'base', replace: false },
    },
    { params, body: { item_ids: [f.item.id, f.item.id], mode: 'psd' } },
    { item: f.item, version: f.version, archived_ids: [] },
    f.item,
  ],
  exportCanvasStack: [
    { params, body: { item_ids: [f.item.id, nextVersion.id], bounds: 'union' } },
    { params, body: { item_ids: [f.item.id] } },
    bytes,
    new Uint8Array(),
  ],
  putPoster: [{ params: { ...byItem.params, version_id: f.version.id }, body: bytes }, byItem, f.version, {}],
  listVersions: [byItem, byId, [f.version, nextVersion], [nextVersion, f.version]],
  createVersion: [{ ...byItem, body: versionInput }, { ...byItem, body: { ...versionInput, num: 2 } }, f.version, {}],
  getBlob: [{ params: { ...params, sha: f.sha } }, { params: { sha: f.sha } }, bytes, 'abc'],
  getThumb: [
    { params: { ...params, sha: f.sha, size: '320' } },
    { params: { ...params, sha: f.sha, size: '80' } },
    bytes,
    new Uint8Array(),
  ],
  retryMessage: [{ params: { ...params, message_id: f.message.id } }, byId, f.message, {}],
  createMessage: [
    { params, body: messageBody },
    { params, body: { ...messageBody, selections: [{ ...selectionInput, screenshot: 'xxx' }] } },
    { ...messageDetail, thread: f.thread },
    {},
  ],
  createAgent: [
    { params, body: { kind: 'pi', name: 'pi' } },
    { params, body: { kind: 'unknown', name: 'pi' } },
    f.agent,
    {},
  ],
  patchAgent: [{ ...byAgent, body: { permission: 'edit' } }, { ...byAgent, body: {} }, f.agent, {}],
  claudeStop: [
    { body: { work: id, agent: id, session: 'session', transcript_path: '/fake', stop_hook_active: false } },
    byId,
    { decision: 'block', reason: 'comment' },
    { decision: 'allow' },
  ],
  piHeartbeat: [{ body: { work: id, agent: id, session: 's', file: null } }, byId, {}, { ok: false }],
  piSettled: [
    { body: { work: id, agent: id, session: 's', file: '/fake', cursor: 'entry', text: 'done' } },
    byId,
    {},
    { input: 42 },
  ],
  handoff: [{ params: { ...params, session_id: f.id } }, byId, { command: 'pi' }, {}],
  handoffSummary: [
    { params: { ...params, session_id: f.id }, body: {} },
    { params: { ...params, session_id: f.id }, body: { include_assets: 0 } },
    {
      summary: '交班單',
      source_session_id: f.id,
      source_thread_id: f.id,
      source_agent_id: f.id,
      source_agent_name: f.agent.name,
      source_agent_kind: f.agent.kind,
      source_title: f.session.title,
      stats: { messages: 0, pending: 0, assets: 0, notes: 0 },
    },
    {},
  ],
  transferSession: [
    { params: { ...params, session_id: f.id }, body: { target_agent_id: f.id, summary: '交班單', client_key: f.id } },
    { params: { ...params, session_id: f.id }, body: { summary: '交班單', client_key: f.id } },
    { agent: f.agent, session: f.session, thread: f.thread, message: f.message },
    {},
  ],
  getAgentModels: [byAgent, byId, { models: [{ id: 'p/id', name: 'Demo', efforts: [] }] }, {}],
  getAgentCommands: [byAgent, byId, { commands: [{ name: 'compact', description: '', kind: 'builtin' }] }, {}],
  sessionInfo: [
    { params: { ...params, session_id: f.id } },
    byId,
    { text: '資訊', native_session_id: 's', cwd: '/a' },
    {},
  ],
  patchSessionModel: [
    { params: { ...params, session_id: f.id }, body: { model: 'p/id', effort: null } },
    { params: { ...params, session_id: f.id }, body: { model: '--flag', effort: null } },
    f.session,
    f.agent,
  ],
  createSession: [byAgent, { ...byAgent, body: { agent_id: f.id } }, f.session, f.agent],
  agentReply: [
    { ...byThread, body: { text: '完成了', author: '助手' } },
    { ...byThread, body: { author: '助手' } },
    { ...f.message, role: 'agent', status: null, claimed_at: null },
    {},
  ],
  getThread: [
    byThread,
    byId,
    { thread: f.thread, messages: [messageDetail], archived_items: [], permissions: [f.permission] },
    f.thread,
  ],
  answerPermission: [
    { params: { ...params, request_id: f.id }, body: { option_id: 'allow' } },
    { params: { ...params, request_id: f.id }, body: { option_id: '' } },
    { ...f.permission, status: 'answered', choice: 'allow', answered_at: f.now },
    {},
  ],
  globalEvents: [{}, byId, { type: 'work.summary', payload: f.workSummary }, { type: 'work.summary', payload: f.work }],
  patchThread: [{ ...byThread, body: { unread: false } }, { ...byThread, body: {} }, f.thread, {}],
};
it.each(['1', 'true'] as const)('getAgentCommands accepts refresh=%s', (refresh) => {
  const request = { ...byAgent, query: { refresh } };
  expect(rest.getAgentCommands.request.parse(request)).toEqual(request);
});
it('getAgentCommands rejects unrecognized refresh values', () => {
  expect(rest.getAgentCommands.request.safeParse({ ...byAgent, query: { refresh: 'sometimes' } }).success).toBe(false);
});
it.each(Object.keys(examples) as Endpoint[])('%s validates request and response', (name) => {
  const [request, invalidRequest, response, invalidResponse] = examples[name];
  expect(rest[name].request.safeParse(request).success).toBe(true);
  expect(rest[name].request.safeParse(invalidRequest).success).toBe(false);
  expect(rest[name].response.parse(response)).toEqual(response);
  expect(rest[name].response.safeParse(invalidResponse).success).toBe(false);
});
it.each([
  ['patchItem', 'PATCH', 'items/:item_id'],
  ['archiveItem', 'DELETE', 'items/:item_id'],
  ['restoreItem', 'POST', 'items/:item_id/restore'],
  ['ungroup', 'POST', 'groups/:group_id/ungroup'],
  ['arrangeGroup', 'POST', 'groups/:group_id/arrange'],
  ['organizePsdLayers', 'POST', 'items/:item_id/psd/organize'],
  ['listVersions', 'GET', 'items/:item_id/versions'],
  ['createVersion', 'POST', 'items/:item_id/versions'],
  ['createSession', 'POST', 'agents/:agent_id/sessions'],
  ['getAgentCommands', 'GET', 'agents/:agent_id/commands'],
  ['handoffSummary', 'POST', 'sessions/:session_id/handoff-summary'],
  ['transferSession', 'POST', 'sessions/:session_id/transfer'],
  ['sessionInfo', 'GET', 'sessions/:session_id/info'],
  ['patchAgent', 'PATCH', 'agents/:agent_id'],
  ['getThread', 'GET', 'threads/:thread_id'],
  ['patchThread', 'PATCH', 'threads/:thread_id'],
] as const)('%s requires both work and resource ID', (name, method, suffix) => {
  const route = rest[name];
  expect([route.method, route.path]).toEqual([method, `/api/works/:id/${suffix}`]);
  const { id: workId, ...resourceOnly } = examples[name][0].params;
  for (const incomplete of [{ id: workId }, resourceOnly]) {
    expect(route.request.safeParse({ ...examples[name][0], params: incomplete }).success).toBe(false);
  }
});
it('accepts each PSD organization command and rejects incomplete or ambiguous operations', () => {
  const parse = (body: unknown) => rest.organizePsdLayers.request.safeParse({ ...byItem, body });
  const group = { op: 'group', layer_ids: ['a'] };
  expect(parse(group).data?.body).toEqual({ ...group, radio: false });
  for (const body of [
    { op: 'ungroup', layer_id: 'g' },
    { op: 'rename', layer_id: 'a', name: '底色' },
    { op: 'clip', layer_id: 'a', clipping: false },
  ])
    expect(parse({ ...body, state: psdState }).success).toBe(true);
  for (const body of [
    { ...group, layer_ids: [] },
    { ...group, layer_ids: Array.from({ length: 4097 }, (_, i) => String(i)) },
    { ...group, radio: 1 },
    { ...group, name: ' ' },
    { op: 'ungroup', layer_ids: ['a'] },
    { op: 'rename', layer_id: 'a', name: ' ' },
    { op: 'clip', layer_id: 'a' },
    { op: 'clip', layer_id: 'a', clipping: 'true' },
    { op: 'ungroup', layer_id: 'a', name: '底色' },
    { op: 'rename', layer_id: 'prototype', name: '底色' },
    { op: 'edit', layer_id: 'a' },
  ])
    expect(parse(body).success).toBe(false);
});
it('requires Bearer authentication for agent routes and cookies for browser routes', () => {
  for (const name of Object.keys(rest) as Endpoint[]) {
    expect(rest[name].auth).toBe(rest[name].path.startsWith('/api/agent/') ? 'bearer' : 'cookie');
  }
  expect([rest.agentReply.method, rest.agentReply.path]).toEqual([
    'POST',
    '/api/agent/works/:id/threads/:thread_id/replies',
  ]);
  expect([rest.createAgent.method, rest.createAgent.path]).toEqual(['POST', '/api/works/:id/agents']);
});
it('accepts a rename, an empty session body and a reply from the main agent', () => {
  expect(rest.patchAgent.request.safeParse({ ...byAgent, body: { name: '助手' } }).success).toBe(true);
  expect(rest.createSession.request.safeParse({ ...byAgent, body: {} }).success).toBe(true);
  expect(rest.agentReply.request.safeParse({ ...byThread, body: { text: '完成了' } }).success).toBe(true);
});
it('allows text alone or multiple selections and rejects server-owned fields', () => {
  const accepts = (selections: unknown[]) =>
    rest.createMessage.request.safeParse({ params, body: { ...messageBody, selections } }).success;
  const element = { ...selectionInput, kind: 'element', item_id: f.item.id };
  expect(accepts([])).toBe(true);
  expect(accepts([{ ...selectionInput, item_id: f.id }])).toBe(true);
  expect(accepts([element, selectionInput])).toBe(true);
  expect(accepts([{ ...element, context: { frame: 2, group: { id: f.id, name: '草稿組' } } }])).toBe(true);
  for (const invalid of [
    { ...element, context: { group: { id: 'not an id', name: '草稿組' } } },
    { ...element, context: { group: { id: f.id } } },
    { ...selectionInput, kind: 'element' },
    { ...selectionInput, kind: 'point' },
    { ...selectionInput, item_id: null },
    { ...element, version_id: f.id },
    { ...element, norm_rect_json: null },
    { ...element, image_refs_json: [] },
  ]) {
    expect(accepts([invalid])).toBe(false);
  }
});
it('checks stroke data on creation and when reading a snapshot', () => {
  for (const [data_json, valid] of [
    [f.stroke, true],
    [{}, false],
  ] as const) {
    const body = { kind: 'stroke', data_json };
    expect(rest.createItem.request.safeParse({ params, body }).success).toBe(valid);
    const items = [{ ...summary, ...body, current_version: null }];
    expect(rest.getWork.response.safeParse({ ...examples.getWork[2], items }).success).toBe(valid);
  }
});
it('allows listing and creating works without options', () => {
  expect(rest.listWorks.request.parse({})).toEqual({});
  expect(rest.createWork.request.parse({ body: {} })).toEqual({ body: {} });
});
it('accepts a rename without allowing the client to change the folder', () => {
  expect(rest.patchWork.request.parse({ params, body: { title: '新名稱' } }).body.title).toBe('新名稱');
  expect(rest.patchWork.request.safeParse({ params, body: { title: '新名稱', folder: 'moved' } }).success).toBe(false);
});
it('accepts clipboard images and remote HTTP(S) uploads', () => {
  const parse = (body: unknown) => rest.upload.request.safeParse({ params, body }).success;
  expect(parse({ kind: 'url', url: 'https://example.org/i.png' })).toBe(true);
  expect(parse({ kind: 'clipboard', mime: 'image/jpeg', bytes })).toBe(true);
  expect(parse({ kind: 'clipboard', mime: 'text/plain', bytes })).toBe(false);
});
it('returns the latest item on revision conflict', () => {
  const conflict = rest.patchItem.errors[409];
  expect(conflict.parse({ latest: f.item })).toEqual({ latest: f.item });
  expect(conflict.parse({ reason: '請先還原物件' })).toEqual({ reason: '請先還原物件' });
  expect(conflict.safeParse({ latest: null }).success).toBe(false);
});
