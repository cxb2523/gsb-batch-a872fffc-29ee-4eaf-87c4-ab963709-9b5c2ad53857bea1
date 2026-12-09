import { ulid } from 'ulid';
import { expect, vi } from 'vitest';
import { rest, type CanvasEvent, type HandoffOptions } from '@sakkan/shared';
import { turnInput } from '../src/agents/input.js';
import { AgentRunner } from '../src/agents/runner.js';
import { getSession, pendingExternal } from '../src/db/agents.js';
import { addVersion, archiveItem, createItem, patchItem } from '../src/db/canvas.js';
import { agentReply, retryMessage, transferSession } from '../src/db/discussion.js';
import { latest, replay } from '../src/db/events.js';
import { claimMessages, resolveMessages } from '../src/db/feedback.js';
import { createPermission } from '../src/db/permissions-ask.js';
import { createServer } from '../src/http/app.js';
import { conversation, screenshot, uploadImage } from './discussion-fixture.js';
import { host, test } from './fixture.js';
import { scene, versionFields } from './agent-fixture.js';
import { connect, json } from './mcp-fixture.js';

const defaultNote = '請接手這段工作，先閱讀交班單確認目前進度後繼續處理。';
const edited = '## 使用者編輯的交班單\n\n- 素材已確認，先處理背景。';

// WorkHandle reopens through the same migration path as an existing work on disk.
test('upgrades a populated v20 database without changing messages or rewriting old session events', async ({ f }) => {
  const { id, h, session, body } = await scene(f);
  const { thread, message } = await f.success('createMessage', { id }, body);
  const before = replay(h, 0);
  const latestSchema = h.db.prepare('SELECT max(version) n FROM schema_version').get()?.n;
  h.db.exec('DROP TABLE session_handoffs; DELETE FROM schema_version WHERE version>=21');
  expect(h.db.prepare('SELECT max(version) n FROM schema_version').get()?.n).toBe(20);
  h.close();
  const plain = await f.success('getThread', { id, thread_id: thread.id });
  expect(plain.handoff).toBeNull();
  expect(plain.messages[0].message).toEqual(message);
  expect(replay(h, 0)).toEqual(before);
  expect(h.db.prepare('SELECT max(version) n FROM schema_version').get()?.n).toBe(latestSchema);
  const result = await f.success(
    'transferSession',
    { id, session_id: session.id },
    { target_agent_kind: 'codex', summary: edited, client_key: ulid() },
  );
  h.close();
  expect((await f.success('getThread', { id, thread_id: result.thread.id })).handoff?.summary).toBe(edited);
});

test('rejects empty conversations with 409 before creating an agent, session, or event', async ({ f }) => {
  const { id, session, h } = await scene(f);
  const params = { id, session_id: session.id },
    seq = latest(h);
  const transfer = { target_agent_kind: 'codex', client_key: ulid(), summary: edited };
  for (const response of [
    await f.call('handoffSummary', params, {}),
    await f.call('transferSession', params, transfer),
  ]) {
    expect(response.statusCode).toBe(409);
    expect(response.json().reason).toContain('還沒有任何留言');
  }
  expect((await f.success('getWork', { id })).sessions).toHaveLength(1);
  expect(h.agents()).toHaveLength(1);
  expect(latest(h)).toBe(seq);
});

test('assembles a local brief with live versions, file paths, selected/grouped assets and independent section switches', async ({
  f,
}) => {
  const { id, h, session, actor, sub, agent, body } = await scene(f);
  await f.success('patchWork', { id }, { title: '春日插畫' });
  const image = await uploadImage(f, id, 'draft.png');
  const second = await uploadImage(f, id, 'final.png', '#ff1122');
  const selected = {
    kind: 'element',
    item_id: image.item.id,
    images: [{ item_id: image.item.id, version_id: image.version.id }],
    screenshot: await screenshot(),
    world_rect_json: { x: image.item.x, y: image.item.y, w: image.item.w, h: image.item.h },
  };
  const { thread, message, selections } = await f.success(
    'createMessage',
    { id },
    { ...body, text: '請畫春日場景。' + '🌸'.repeat(600) + '目標過長尾端', selections: [selected, selected] },
  );
  resolveMessages(h, actor, [message.id]);
  await f.success('createGroup', { id }, { item_ids: [image.item.id, second.item.id], title: '參考圖組' });
  addVersion(h, actor, image.item.id, { ...versionFields(image.version), blob_sha: second.version.blob_sha });
  const moved = createItem(h, 'user', { kind: 'image', data_json: { name: '布料光澤' } });
  patchItem(h, sub, moved.id, { x: 25 });
  await f.success('markSeen', { id }, { item_ids: [moved.id] });
  const note = createItem(h, actor, {
    kind: 'note',
    data_json: { text: '保留右上方留白' + '藍'.repeat(250) + '備註過長尾端' },
  });
  archiveItem(
    h,
    'user',
    createItem(h, actor, { kind: 'note', data_json: { name: '舊色稿', text: '已封存的備註' } }).id,
  );
  const unrelated = createItem(h, 'user', { kind: 'image', data_json: { name: '無關圖' } });
  agentReply(h, actor, thread.id, '已完成線稿，等待上色。');
  const progress = '左側的光源要再柔和一點';
  await f.success('createMessage', { id }, { ...body, client_key: ulid(), text: progress });
  const { rel_path } = h.db.prepare('SELECT rel_path FROM files WHERE sha=?').get(second.version.blob_sha)!;
  const preview = (options: Partial<HandoffOptions> = {}) =>
    f.success('handoffSummary', { id, session_id: session.id }, options);
  const seq = latest(h),
    full = await preview();
  expect(full).toMatchObject({
    source_title: getSession(h, session.id).title,
    source_agent_name: agent.name,
    source_agent_kind: 'pi',
    source_session_id: session.id,
    source_thread_id: thread.id,
    source_agent_id: agent.id,
    stats: { messages: 2, pending: 1, assets: 3, notes: 1 },
  });
  for (const text of [
    '春日插畫',
    '請畫春日場景。',
    '原 Agent：畫師',
    '已完成線稿',
    `User：${progress}`,
    '## 尚未完成的指點',
    '分組：參考圖組',
    '來自選區',
    'draft.png',
    'image，v2',
    moved.id,
    note.id,
    '保留右上方留白',
    'list_canvas',
    'get_item',
  ])
    expect(full.summary).toContain(text);
  expect(full.summary).toContain(h.dir);
  expect(full.summary.replaceAll('\\', '/')).toContain(String(rel_path).replaceAll('\\', '/'));
  expect(full.summary.split(image.item.id)).toHaveLength(2);
  for (const text of [
    '目標過長尾端',
    '備註過長尾端',
    '已封存的備註',
    '舊色稿',
    unrelated.id,
    selections[0].image_refs_json[0],
  ])
    expect(full.summary).not.toContain(text);
  const withoutMessages = await preview({ include_messages: false });
  expect(withoutMessages.stats).toEqual({ ...full.stats, messages: 0, pending: 0 });
  expect(withoutMessages.summary).not.toMatch(/近期對話進度|尚未完成的指點|已完成線稿|左側的光源/);
  expect(withoutMessages.summary).toContain('請畫春日場景。');
  const withoutAssets = await preview({ include_assets: false });
  expect(withoutAssets.stats).toEqual({ ...full.stats, assets: 0 });
  expect(withoutAssets.summary).not.toMatch(/相關畫布素材|draft.png/);
  const withoutNotes = await preview({ include_notes: false });
  expect(withoutNotes.stats).toEqual({ ...full.stats, notes: 0 });
  expect(withoutNotes.summary).not.toMatch(/畫布備註|保留右上方留白/);
  expect(latest(h)).toBe(seq);
});

test('chained handoffs preserve the approved goal and bounded, optional context without nesting briefs', async ({
  f,
}) => {
  const { id, body, h, agent, actor, session } = await scene(f);
  const goal = '請畫一張雨中的街景';
  const { thread, message } = await f.success('createMessage', { id }, { ...body, text: goal });
  resolveMessages(h, actor, [message.id]);
  agentReply(h, actor, thread.id, '草稿已完成，招牌仍待上色');
  const preview = (session_id: string, options: Partial<HandoffOptions> = {}) =>
    f.success('handoffSummary', { id, session_id }, options);
  const transfer = (session_id: string, summary: string, note?: string) =>
    f.success(
      'transferSession',
      { id, session_id },
      {
        target_agent_id: agent.id,
        client_key: ulid(),
        summary,
        note,
      },
    );
  // The snapshot sent to B can be edited or deliberately omit the original text in A.
  const approved = '將雨景做成明信片';
  let brief = (await preview(session.id)).summary.replace(`## 原始目標\n${goal}`, `## 原始目標\n${approved}`);
  let sourceId = session.id;
  for (let i = 0; i < 4; i++) {
    const next = await transfer(sourceId, brief);
    sourceId = next.session.id;
    brief = (await preview(sourceId)).summary;
    expect(brief).toContain(`## 原始目標\n${approved}\n`);
    expect(brief).toContain('草稿已完成，招牌仍待上色');
    expect(brief.match(/^# 交接摘要$/gm)).toHaveLength(1);
    expect(brief).not.toMatch(/前次交接：前次交接：/);
    expect(brief).not.toContain(defaultNote);
    expect(brief.length).toBeLessThan(1000);
  }
  expect((await preview(sourceId, { include_messages: false })).summary).not.toContain('招牌仍待上色');
  const other = await transfer(sourceId, brief, '改為製作賀年卡');
  expect((await preview(other.session.id)).summary).toContain('## 原始目標\n改為製作賀年卡\n');
  const freeForm = await transfer(sourceId, '## 交接備忘\n- 做一張風景照\n- 先改構圖' + '＊'.repeat(3000) + '超長尾端');
  const editedBrief = (await preview(freeForm.session.id)).summary;
  expect(editedBrief).toContain('## 原始目標\n做一張風景照\n');
  expect(editedBrief).toContain('先改構圖');
  expect(editedBrief).not.toContain('超長尾端');
  const titled = await transfer(sourceId, '# 交接摘要\n請把背景改成夜景');
  expect((await preview(titled.session.id)).summary).toContain('## 原始目標\n請把背景改成夜景\n');
});

test('a bound note lists the underlying captured file once without inventing an item ID for a shared image', async ({
  f,
}) => {
  const { id, h, session, body } = await scene(f);
  const image = await uploadImage(f, id, 'base.png');
  const copy = await uploadImage(f, id, 'copy.png');
  expect(copy.version.blob_sha).toBe(image.version.blob_sha);
  const note = createItem(h, 'user', { kind: 'note', data_json: { text: '看底圖' } });
  const rect = { x: image.item.x, y: image.item.y, w: image.item.w, h: image.item.h };
  const tile = { item_id: image.item.id, version_id: image.version.id, ...rect, rotation: 0 };
  const selected = {
    kind: 'element',
    item_id: note.id,
    images: [{ item_id: tile.item_id, version_id: tile.version_id }],
    screenshot: await screenshot(),
    world_rect_json: rect,
    context: { capture: [tile] },
  };
  const { selections } = await f.success('createMessage', { id }, { ...body, selections: [selected, selected] });
  const { summary, stats } = await f.success(
    'handoffSummary',
    { id, session_id: session.id },
    { include_notes: false },
  );
  const [path] = selections[0].image_refs_json;
  expect(stats.assets).toBe(2);
  expect(summary).toContain(note.id);
  expect(summary.split(path)).toHaveLength(2);
  expect(summary).not.toContain(image.item.id);
  expect(summary).not.toContain(copy.item.id);
  expect(
    (await f.success('handoffSummary', { id, session_id: session.id }, { include_assets: false })).summary,
  ).not.toContain(path);
});

test('an unbound multi-image capture uses one file slot for a shared blob and retains unambiguous item IDs', async ({
  f,
}) => {
  const { id, session, body } = await scene(f);
  const image = await uploadImage(f, id, 'original.png'),
    copy = await uploadImage(f, id, 'copy.png');
  const distinct = await uploadImage(f, id, 'other.png', '#1da789');
  const images = [image, distinct].map(({ item, version }) => ({ item_id: item.id, version_id: version.id }));
  const selected = {
    kind: 'area',
    images,
    screenshot: await screenshot(),
    world_rect_json: { x: 0, y: 0, w: 1000, h: 1000 },
    context: { capture: images.map((ref) => ({ ...ref, x: 0, y: 0, w: 20, h: 20, rotation: 0 })) },
  };
  const { selections } = await f.success('createMessage', { id }, { ...body, selections: [selected, selected] });
  expect(selections[0].item_id).toBeNull();
  const { summary, stats } = await f.success('handoffSummary', { id, session_id: session.id });
  expect(stats.assets).toBe(2);
  expect(summary).toContain(distinct.item.id);
  expect(summary).not.toContain(image.item.id);
  expect(summary).not.toContain(copy.item.id);
  const path = selections[0].image_refs_json[0];
  expect(summary).toContain(`來自選區 · 原檔：${path}`);
  expect(summary.split(path)).toHaveLength(2);
});

test('bounds lengthy histories, prioritizing selected items and listing at most twelve assets and eight notes', async ({
  f,
}) => {
  const { id, h, session, body, actor } = await scene(f);
  const image = await uploadImage(f, id, '重要.png');
  const first = await f.success(
    'createMessage',
    { id },
    {
      ...body,
      selections: [
        {
          kind: 'element',
          item_id: image.item.id,
          images: [{ item_id: image.item.id, version_id: image.version.id }],
          screenshot: await screenshot(),
          world_rect_json: { x: 0, y: 0, w: 100, h: 80 },
        },
      ],
    },
  );
  for (let i = 0; i < 15; i++) {
    createItem(h, actor, { kind: 'note', data_json: { text: `備註${i}：` + '很長'.repeat(600) } });
    await f.success(
      'createMessage',
      { id },
      { ...body, client_key: ulid(), text: `修正${i}：` + '再亮一點'.repeat(300) },
    );
  }
  const { summary, stats } = await f.success('handoffSummary', { id, session_id: session.id });
  expect(stats).toEqual({ assets: 12, notes: 8, messages: 8, pending: 8 });
  expect(summary).toContain(first.selections[0].image_refs_json[0]);
  expect(summary).toContain('修正14：');
  expect(summary).not.toMatch(/備註0：|修正0：|�/);
  expect(summary.length).toBeLessThan(10000);
});

test('distinguishes unanswered, skipped, interrupted, retried and already answered instructions and flags pending permissions', async ({
  f,
}) => {
  const { id, h, body, session, actor } = await scene(f);
  const post = (text: string) => f.success('createMessage', { id }, { ...body, text, client_key: ulid() });
  const { thread, message: goal } = await post('原始目標');
  resolveMessages(h, actor, [goal.id]);
  const skipped = await post('補上底色');
  h.db.prepare("UPDATE messages SET status='skipped' WHERE id=?").run(skipped.message.id);
  const noAnswer = await post('木頭細節'),
    answered = await post('天空色調'),
    interrupted = await post('重畫花邊'),
    priorRetry = await post('調整窗戶');
  claimMessages(h, actor, [noAnswer.message.id, answered.message.id, interrupted.message.id, priorRetry.message.id]);
  agentReply(h, actor, thread.id, '已處理天空', { answers: [answered.message.id] });
  agentReply(h, actor, thread.id, '執行中斷', {
    interrupted: interrupted.message.id,
    answers: [interrupted.message.id],
  });
  agentReply(h, actor, thread.id, '執行中斷', { interrupted: priorRetry.message.id });
  retryMessage(h, priorRetry.message.id);
  createPermission(
    h,
    session.id,
    { kind: 'tool', title: '允許讀圖？', detail: '圖檔', options: [{ id: 'ok', label: '允許', role: 'allow' }] },
    () => {},
  );
  const { summary, stats } = await f.success('handoffSummary', { id, session_id: session.id }, {});
  const pending = summary.split('## 尚未完成的指點')[1].split('##')[0];
  expect(stats.pending).toBe(4);
  for (const text of [
    '已略過：補上底色',
    '已認領、未回覆：木頭細節',
    '可重試：重畫花邊',
    '排隊中：調整窗戶',
    '權限詢問',
  ])
    expect(pending).toContain(text);
  expect(pending).not.toMatch(/天空色調|原始目標/);
  expect(pending.split('調整窗戶')).toHaveLength(2);
});

test('transfers atomically, preserves the source and enqueues only the note; repeated keys return the original transfer', async ({
  f,
}) => {
  const { id, h, body, session, agent } = await scene(f);
  const anchorItem = createItem(h, 'user', { kind: 'image', x: 0, y: 0, w: 100, h: 100 });
  const { thread } = await f.success(
    'createMessage',
    { id },
    { ...body, anchor_item_id: anchorItem.id, text: '🌸'.repeat(20) },
  );
  const src = { id, thread_id: thread.id },
    params = { id, session_id: session.id };
  await f.success('patchThread', src, { hidden: true });
  const before = await f.success('getThread', src),
    original = getSession(h, session.id);
  const req = {
    target_agent_kind: 'codex',
    client_key: ulid(),
    summary: edited,
    note: '  先處理背景。 \n',
    model: 'fixture/large',
    effort: 'high',
  };
  const start = latest(h);
  const [next, duplicate] = await Promise.all([
    f.success('transferSession', params, req),
    f.success('transferSession', params, req),
  ]);
  expect(duplicate).toEqual(next);
  expect(next.agent).toMatchObject({ kind: 'codex', name: 'Codex' });
  expect(next.session).toMatchObject({
    agent_id: next.agent.id,
    model: req.model,
    effort: 'high',
    native_session_id: null,
    title: '接手：' + '🌸'.repeat(13),
  });
  expect(next.thread).toMatchObject({
    session_id: next.session.id,
    anchor_x: 84,
    anchor_y: 32,
    anchor_item_id: anchorItem.id,
    anchor_u: 0.84,
    anchor_v: 0.32,
    hidden: false,
  });
  expect(next.message).toMatchObject({
    thread_id: next.thread.id,
    role: 'user',
    status: 'queued',
    text: '先處理背景。',
  });
  expect(getSession(h, session.id)).toEqual(original);
  expect(await f.success('getThread', src)).toEqual(before);
  expect(replay(h, start).map((e) => e.type)).toEqual([
    'agent.updated',
    'session.updated',
    'thread.updated',
    'message.created',
  ]);
  const detail = await f.success('getThread', { id, thread_id: next.thread.id });
  expect(detail.handoff).toEqual({
    from_session_id: session.id,
    from_thread_id: thread.id,
    from_title: original.title,
    from_agent_id: agent.id,
    from_agent_name: agent.name,
    from_agent_kind: agent.kind,
    summary: edited,
    created_at: next.message.created_at,
  });
  expect(detail.messages).toEqual([{ message: next.message, selections: [] }]);
  h.close();
  expect(await f.success('transferSession', params, req)).toEqual(next);
  const clean = await f.success(
    'transferSession',
    { id, session_id: next.session.id },
    { target_agent_id: next.agent.id, client_key: ulid(), summary: edited, note: '  ' },
  );
  expect(clean.agent).toEqual(next.agent);
  expect(clean.session.id).not.toBe(next.session.id);
  expect(clean.session).toMatchObject({
    title: next.session.title,
    model: null,
    effort: null,
    native_session_id: null,
  });
  expect(clean.message.text).toBe(defaultNote);
  const other = await f.success(
    'transferSession',
    { id, session_id: clean.session.id },
    { target_agent_id: agent.id, client_key: ulid(), summary: edited },
  );
  expect(other.agent).toEqual(agent);
  expect((await f.call('transferSession', params, { ...req, client_key: body.client_key })).statusCode).toBe(409);
  expect((await f.call('transferSession', { id, session_id: clean.session.id }, req)).statusCode).toBe(409);
});

test('rolls back the new target, session, thread, message, key and unpublished events if saving the snapshot fails', async ({
  f,
}) => {
  const { id, h, body, session } = await scene(f);
  await f.success('createMessage', { id }, body);
  const seq = latest(h),
    observed: CanvasEvent[] = [];
  const off = h.observe((e) => observed.push(e));
  const counts = () =>
    ['agents', 'sessions', 'threads', 'messages', 'message_keys', 'session_handoffs'].map(
      (table) => h.db.prepare(`SELECT COUNT(*) n FROM ${table}`).get()?.n,
    );
  const before = counts();
  h.db.exec(
    "CREATE TEMP TRIGGER injected_failure BEFORE INSERT ON session_handoffs BEGIN SELECT RAISE(ABORT,'test write failure'); END",
  );
  const req = { target_agent_kind: 'agy', client_key: ulid(), summary: edited } as const;
  expect(() => transferSession(h, session.id, req)).toThrow('test write failure');
  off();
  expect(counts()).toEqual(before);
  expect(latest(h)).toBe(seq);
  expect(observed).toHaveLength(0);
  h.db.exec('DROP TRIGGER injected_failure');
  expect((await f.success('transferSession', { id, session_id: session.id }, req)).message.status).toBe('queued');
});

test('injects a cleanly separated brief for the first input and its retry chain, never later inputs or their retries', async ({
  f,
}) => {
  const { id, h, body, session, agent } = await scene(f);
  const source = await f.success('createMessage', { id }, body);
  const target = await f.success(
    'transferSession',
    { id, session_id: session.id },
    { target_agent_id: agent.id, client_key: ulid(), summary: edited, note: '/先查看交班單' },
  );
  const actor = `agent:${agent.id}` as const;
  const retry = (id: string) => {
    claimMessages(h, actor, [id]);
    agentReply(h, actor, target.thread.id, '中斷', { interrupted: id });
    return retryMessage(h, id);
  };
  const first = target.message,
    retry1 = retry(first.id),
    retry2 = retry(retry1.id);
  const later = await f.success(
    'createMessage',
    { id },
    { ...body, session_id: target.session.id, client_key: ulid(), text: '後續工作' },
  );
  for (const message of [first, retry1, retry2]) {
    const input = await turnInput(h, target.thread.id, message.id);
    expect(JSON.parse(input.text.split('\n\n')[0])).toMatchObject({
      thread_id: target.thread.id,
      message_id: message.id,
      handoff: { from_agent: agent.name, from_session_id: session.id, from_thread_id: source.thread.id },
    });
    expect(input.text).toContain(
      `--- 交接摘要（來自 ${agent.name}）---\n${edited}\n--- 交接摘要結束 ---\n\n${first.text}`,
    );
    expect(input.rawText).toBe('/先查看交班單');
    expect(input.isSlashCommand).toBeFalsy();
  }
  for (const message of [later.message, retry(later.message.id), source.message]) {
    const { text } = await turnInput(h, message.thread_id, message.id);
    expect(JSON.parse(text.split('\n\n')[0])).not.toHaveProperty('handoff');
    expect(text).not.toContain(edited);
  }
});

test('external agents receive the brief through MCP get_feedback only on the first input and its retry', async ({
  f,
}) => {
  const { id, h, body, session } = await scene(f);
  const source = await f.success('createMessage', { id }, body);
  const external = pendingExternal(h),
    { call } = await connect(f, id, external.id);
  const target = await f.success(
    'transferSession',
    { id, session_id: session.id },
    { target_agent_id: external.id, client_key: ulid(), summary: edited, model: 'ignored', effort: 'high' },
  );
  expect(target.agent.kind).toBe('external');
  expect(target.session).toMatchObject({ model: null, effort: null });
  const detail = (await f.success('getThread', { id, thread_id: target.thread.id })).handoff;
  expect(detail).toMatchObject({ from_thread_id: source.thread.id, summary: edited });
  const feedback = async () => json(await call('get_feedback', { claim: true }));
  expect(await feedback()).toMatchObject({ text: defaultNote, message_id: target.message.id, handoff: detail });
  agentReply(h, `agent:${external.id}`, target.thread.id, '需要重試', { interrupted: target.message.id });
  const retry = retryMessage(h, target.message.id);
  expect(await feedback()).toMatchObject({ message_id: retry.id, handoff: detail });
  const later = await f.success(
    'createMessage',
    { id },
    { ...body, session_id: target.session.id, client_key: ulid(), text: '再畫一張' },
  );
  expect(await feedback()).toEqual({
    thread_id: target.thread.id,
    message_id: later.message.id,
    text: '再畫一張',
    status: 'claimed',
  });
});

test('the transfer route wakes only the new session after the complete snapshot is committed', async ({ f }) => {
  const { id, body, session } = await conversation(f);
  await f.success('createMessage', { id }, body);
  await f.app.close();
  const wake = vi.spyOn(AgentRunner.prototype, 'wake').mockImplementation(() => {});
  const server = await createServer(f.env);
  try {
    const response = await server.app.inject({
      method: 'POST',
      url: `/api/works/${id}/sessions/${session.id}/transfer`,
      headers: { host, cookie: `sakkan=${f.cookie}` },
      payload: { target_agent_kind: 'codex', client_key: ulid(), summary: edited },
    });
    expect(response.statusCode, response.body).toBe(200);
    const result = rest.transferSession.response.parse(response.json());
    expect(wake).toHaveBeenCalledExactlyOnceWith(server.works.get(id), result.session.id);
    expect(
      server.works
        .get(id)
        .db.prepare('SELECT first_message_id FROM session_handoffs WHERE session_id=?')
        .get(result.session.id)?.first_message_id,
    ).toBe(result.message.id);
  } finally {
    wake.mockRestore();
    await server.app.close();
  }
});
