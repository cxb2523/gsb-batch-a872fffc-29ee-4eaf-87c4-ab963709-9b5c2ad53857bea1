import { EventEmitter } from 'node:events';
import { PassThrough, Readable, Writable } from 'node:stream';
import { query, type Query, type SDKUserMessage } from '@anthropic-ai/claude-agent-sdk';
import { commandCatalogSchema } from '@sakkan/shared';
import { afterEach, expect, it, vi } from 'vitest';
import { acpAdapter } from '../src/agents/acp.js';
import type { AgentAdapter, AgentContext, AgentProcess, ProgressUpdate } from '../src/agents/adapter.js';
import { claudeAdapter } from '../src/agents/claude.js';
import { codexAdapter } from '../src/agents/codex.js';
import { piAdapter } from '../src/agents/pi.js';
import { closeChild, startChild } from '../src/platform/agent-process.js';

vi.mock('@anthropic-ai/claude-agent-sdk', () => ({ query: vi.fn() }));
vi.mock('../src/platform/agent-process.js', () => ({ startChild: vi.fn(), closeChild: vi.fn() }));
const cwd = import.meta.dirname;
const executable = () => ({ command: 'offline-fixture', args: [] });
const opened: AgentProcess[] = [];
async function open(adapter: AgentAdapter) {
  const updates: ProgressUpdate[] = [];
  const context: AgentContext = {
    cwd,
    nativeSessionId: null,
    mcp: { url: 'offline', token: '' },
    ask: async () => null,
    onSessionId() {},
    onExit() {},
    onProgress(update) {
      updates.push(update);
    },
  };
  const proc = await adapter.open(context);
  opened.push(proc);
  return { proc, updates };
}
afterEach(async () => {
  await Promise.all(opened.splice(0).map((p) => p.close()));
  vi.resetAllMocks();
});
const slash = (text: string) => ({ text, images: [], isSlashCommand: true });
const catalog = (value: unknown) => commandCatalogSchema.parse(value).commands;
type Send = (packet: object) => void;
type Packet = {
  id: number | string;
  method?: string;
  type?: string;
  message?: string;
  params?: Record<string, unknown>;
};
// Keep the real pi / app-server line parsers and ACP SDK. Only replace the OS process boundary.
function peer(handle: (p: Packet, send: Send) => void) {
  const requests: Packet[] = [];
  vi.mocked(startChild).mockImplementation(() => {
    const stdout = new PassThrough();
    const stdin = new Writable({
      write(chunk, _enc, done) {
        for (const line of String(chunk).trimEnd().split('\n')) {
          const packet: Packet = JSON.parse(line);
          requests.push(packet);
          handle(packet, (data) => stdout.write(JSON.stringify(data) + '\n'));
        }
        done();
      },
    });
    return Object.assign(new EventEmitter(), { stdin, stdout }) as unknown as ReturnType<typeof startChild>;
  });
  vi.mocked(closeChild).mockImplementation(async (child) => {
    child.stdin.end();
    child.stdout.push(null);
  });
  return requests;
}

it('Claude discovers headless commands and emits partial frames, complete tool inputs and correlated tool results', async () => {
  const adapter = claudeAdapter(() => 'offline-claude');
  const supportedCommands = vi.fn(async () => [
    { name: '/compact', description: '壓縮' },
    { name: 'paint', description: '畫圖', argumentHint: '<color>' },
    { name: 'about', description: '資訊', builtin: true },
    { name: 'theme' },
    { name: '/permissions' },
    { name: '/' },
  ]);
  let result!: () => void;
  let sent: SDKUserMessage | undefined;
  vi.mocked(query).mockImplementation(({ prompt }) => {
    const events = new PassThrough({ objectMode: true });
    const emit = (type: string, extra: object) => events.write({ type, session_id: 'session', ...extra });
    (prompt as Readable).on('data', (msg: SDKUserMessage) => {
      sent = msg;
      emit('system', { subtype: 'init' });
      const frame = (event: object) => emit('stream_event', { event });
      const block = { type: 'tool_use', id: 'image', name: 'mcp__sakkan__view_image' };
      frame({ type: 'content_block_delta', delta: { type: 'thinking_delta', thinking: '想' } });
      frame({ type: 'content_block_start', content_block: block });
      emit('assistant', {
        message: {
          content: [
            { ...block, input: { file_path: 'a.png' } },
            { type: 'tool_use', id: 'read', name: 'Read', input: {} },
          ],
        },
      });
      emit('user', {
        message: {
          content: [
            { type: 'tool_result', tool_use_id: 'image' },
            { type: 'tool_result', tool_use_id: 'read', is_error: true },
          ],
        },
      });
      frame({ type: 'content_block_delta', delta: { type: 'text_delta', text: '回' } });
      result = () =>
        emit('result', { subtype: 'success', is_error: false, result: '回覆', user_message_uuids: [msg.uuid] });
    });
    return Object.assign(events, {
      supportedCommands,
      initializationResult: async () => ({}),
      setMcpServers: async () => ({ errors: {} }),
      close: () => events.end(),
    }) as unknown as Query;
  });
  const commands = catalog(await adapter.listCommands!({ cwd }));
  expect(commands).toEqual([
    { name: 'compact', description: '壓縮', kind: 'builtin' },
    { name: 'paint', description: '畫圖', kind: 'custom', hint: '<color>' },
    { name: 'about', description: '資訊', kind: 'builtin' },
  ]);
  const { proc, updates } = await open(adapter);
  expect(vi.mocked(query).mock.lastCall?.[0].options).toMatchObject({ includePartialMessages: true });
  expect(catalog(await proc.listCommands!())).toEqual(commands);
  const pending = proc.run(slash('/paint blue'));
  await vi.waitFor(() => expect(updates.at(-1)).toEqual({ type: 'text', delta: '回' }));
  expect(sent?.message.content).toEqual([{ type: 'text', text: '/paint blue' }]);
  const tool = { type: 'step', title: '使用畫布工具 view_image', id: 'image' };
  expect(updates).toEqual([
    { type: 'thinking', delta: '想' },
    { ...tool, status: 'running' },
    { ...tool, status: 'running', detail: 'a.png' },
    { type: 'step', title: '讀取檔案', id: 'read', status: 'running' },
    { ...tool, status: 'done', detail: 'a.png' },
    { type: 'step', title: '讀取檔案', id: 'read', status: 'error' },
    { type: 'text', delta: '回' },
  ]);
  result();
  expect(await pending).toEqual({ ok: true, text: '回覆' });
  supportedCommands.mockRejectedValueOnce(Error('unsupported'));
  expect(await proc.listCommands!()).toEqual({ commands: [] });
});

it('pi streams text/thinking/tool events, filters private fork commands, runs compact and settles handled commands', async () => {
  const adapter = piAdapter(executable);
  let settle!: () => void;
  const requests = peer(({ id, type, message }, send) => {
    const reply = (data = {}) => send({ type: 'response', id, success: true, data });
    if (type === 'get_state') return reply({ sessionId: 'session' });
    if (type === 'get_commands')
      return reply({
        commands: [
          { name: '/skill:paint', source: 'skill', description: '顏色' },
          { name: 'draw', source: 'extension' },
          { name: 'preset', source: 'prompt' },
          { name: 'sakkan-fork-fixture', source: 'extension' },
          { name: '/' },
          null,
        ],
      });
    if (type === 'compact') return reply();
    if (type !== 'prompt') throw Error(`unexpected pi request ${type}`);
    if (message === '/draw') return reply({ disposition: 'handled' });
    reply();
    const delta = (type: string, delta: string) =>
      send({ type: 'message_update', assistantMessageEvent: { type, delta } });
    delta('thinking_delta', '想');
    for (const [id, isError] of [
      ['r', false],
      ['w', true],
    ] as const) {
      send({ type: 'tool_execution_start', toolCallId: id, toolName: '看檔案', args: { path: 'a.png' } });
      send({ type: 'tool_execution_end', toolCallId: id, isError });
    }
    delta('text_delta', '回');
    settle = () => {
      send({ type: 'message_end', message: { role: 'assistant', content: [{ type: 'text', text: '回覆' }] } });
      send({ type: 'agent_settled' });
    };
  });
  const commands = catalog(await adapter.listCommands!({ cwd }));
  expect(commands).toEqual([
    { name: 'skill:paint', description: '顏色', kind: 'skill' },
    { name: 'draw', description: '', kind: 'custom' },
    { name: 'preset', description: '', kind: 'builtin' },
    { name: 'compact', description: '壓縮目前對話的上下文', kind: 'builtin' },
  ]);
  const { proc, updates } = await open(adapter);
  expect(catalog(await proc.listCommands!())).toEqual(commands);
  const pending = proc.run(slash('/skill:paint blue'));
  await vi.waitFor(() => expect(updates.at(-1)).toEqual({ type: 'text', delta: '回' }));
  const tool = { type: 'step', title: '看檔案', detail: '{"path":"a.png"}' };
  expect(updates).toEqual([
    { type: 'thinking', delta: '想' },
    { ...tool, id: 'r', status: 'running' },
    { ...tool, id: 'r', status: 'done' },
    { ...tool, id: 'w', status: 'running' },
    { ...tool, id: 'w', status: 'error' },
    { type: 'text', delta: '回' },
  ]);
  settle();
  expect(await pending).toEqual({ ok: true, text: '回覆' });
  expect(await proc.run(slash('/compact'))).toEqual({ ok: true, text: '已完成對話壓縮。' });
  expect(requests.at(-1)?.type).toBe('compact');
  expect(await proc.run(slash('/draw'))).toEqual({ ok: true, text: '' });
  expect(requests.filter((r) => r.type === 'prompt').map((r) => r.message)).toEqual(['/skill:paint blue', '/draw']);
});

const acp = acpAdapter({ kind: 'agy', command: 'fixture', args: [] }, executable);
it('ACP captures command notifications around session/new and keeps only active-session prompt updates', async () => {
  let finish!: () => void;
  const requests = peer(({ id, method }, send) => {
    const reply = (result: object) => send({ jsonrpc: '2.0', id, result });
    const update = (data: object, sessionId = 'session') =>
      send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId, update: data } });
    const commands = (name: string, session?: string) =>
      update(
        {
          sessionUpdate: 'available_commands_update',
          availableCommands: [{ name, description: '畫圖', input: { hint: '顏色' } }],
        },
        session,
      );
    if (method === 'initialize')
      return reply({ protocolVersion: 1, agentCapabilities: { sessionCapabilities: { close: {} } } });
    if (method === 'session/new') {
      commands('/paint');
      commands('foreign', 'elsewhere');
      update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'history' } });
      reply({ sessionId: 'session' });
      return;
    }
    if (method === 'session/close') return reply({});
    if (method !== 'session/prompt') throw Error(`unexpected ACP request ${method}`);
    commands('/brush');
    update({ sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: '想' } });
    update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'foreign' } }, 'elsewhere');
    for (const [toolCallId, status] of [
      ['ok', 'completed'],
      ['err', 'failed'],
    ]) {
      update({ sessionUpdate: 'tool_call', toolCallId, title: '看檔案', rawInput: { description: 'a.png' } });
      update({ sessionUpdate: 'tool_call_update', toolCallId, status });
    }
    update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '回' } });
    finish = () => reply({ stopReason: 'end_turn' });
  });
  const command = { name: 'paint', description: '畫圖', hint: '顏色', kind: 'custom' };
  expect(catalog(await acp.listCommands!({ cwd }))).toEqual([command]);
  expect(requests.map((r) => r.method)).toEqual(['initialize', 'session/new', 'session/close']);
  const { proc, updates } = await open(acp);
  expect(catalog(await proc.listCommands!())).toEqual([command]);
  const pending = proc.run(slash('/paint blue'));
  await vi.waitFor(() => expect(updates.at(-1)).toEqual({ type: 'text', delta: '回' }));
  expect(requests.at(-1)?.params?.prompt).toEqual([{ type: 'text', text: '/paint blue' }]);
  const tool = { type: 'step', title: '看檔案', detail: 'a.png' };
  expect(updates).toEqual([
    { type: 'thinking', delta: '想' },
    { ...tool, id: 'ok', status: 'running' },
    { ...tool, id: 'ok', status: 'done' },
    { ...tool, id: 'err', status: 'running' },
    { ...tool, id: 'err', status: 'error' },
    { type: 'text', delta: '回' },
  ]);
  finish();
  expect(await pending).toEqual({ ok: true, text: '回' });
  expect(catalog(await proc.listCommands!())).toEqual([{ ...command, name: 'brush' }]);
});
it('ACP does not create temporary sessions when close is unsupported', async () => {
  const requests = peer(({ id }, send) =>
    send({ jsonrpc: '2.0', id, result: { protocolVersion: 1, agentCapabilities: {} } }),
  );
  expect(await acp.listCommands!({ cwd })).toEqual({ commands: [] });
  expect(requests.map((r) => r.method)).toEqual(['initialize']);
});

const codex = codexAdapter(executable);
const builtins = [
  { name: 'compact', description: '壓縮目前對話的上下文', kind: 'builtin' },
  { name: 'review', description: '審查目前工作區改動', kind: 'builtin' },
  { name: 'rollback', description: '回退上一輪對話', kind: 'builtin' },
];
function codexPeer(handle: (request: Packet, send: Send) => void, skills = true) {
  return peer((p, send) => {
    const reply = (result: object) => send({ id: p.id, result });
    switch (p.method) {
      case 'initialize':
        return reply({});
      case 'initialized':
        return;
      case 'thread/start':
        return reply({ thread: { id: 'thread' }, model: 'fixture', reasoningEffort: 'low' });
      case 'skills/list':
        return skills
          ? reply({
              data: [
                {
                  cwd,
                  skills: [
                    { name: 'paint', description: '畫圖' },
                    { name: 'paint' },
                    { name: 'review' },
                    { name: 'hidden', enabled: false },
                    { name: '/' },
                  ],
                },
              ],
            })
          : send({ id: p.id, error: { code: -32601, message: 'unsupported' } });
      default:
        return handle(p, send);
    }
  });
}
it('Codex lists enabled skills, rewrites just the known slash token and streams only matching turn IDs', async () => {
  let finish!: () => void;
  let turns = 0;
  const requests = codexPeer(({ method, id }, send) => {
    if (method !== 'turn/start') throw Error(`unexpected Codex request ${method}`);
    const turnId = 'turn-' + ++turns;
    const notify = (method: string, params: object) =>
      send({ method, params: { threadId: 'thread', turnId, ...params } });
    // Even notifications received BEFORE the start acknowledgement must be matched to its ID.
    notify('item/reasoning/textDelta', { turnId: 'old', delta: 'foreign' });
    notify('item/reasoning/textDelta', { threadId: 'other', delta: 'foreign' });
    notify('item/reasoning/textDelta', { delta: '想' });
    notify('item/reasoning/summaryTextDelta', { delta: '法' });
    for (const type of ['agentMessage', 'userMessage', 'reasoning'])
      notify('item/started', { item: { id: 'ignore', type } });
    notify('item/started', { item: { id: 'cmd', type: 'commandExecution', command: 'echo paint' } });
    notify('item/completed', { item: { id: 'cmd', type: 'commandExecution', status: 'completed' } });
    notify('item/started', {
      item: { id: 'mcp', type: 'mcpToolCall', tool: 'view_image', arguments: { path: 'a.png' } },
    });
    notify('item/completed', { item: { id: 'mcp', type: 'mcpToolCall', status: 'failed' } });
    notify('item/agentMessage/delta', { itemId: 'msg', delta: '回' });
    send({ id, result: { turn: { id: turnId } } });
    finish = () =>
      notify('turn/completed', {
        turn: { id: turnId, status: 'completed', items: [{ id: 'msg', type: 'agentMessage', text: '回覆' }] },
      });
    if (turns > 1) finish();
  });
  expect(catalog(await codex.listCommands!({ cwd }))).toEqual([
    ...builtins,
    { name: 'paint', description: '畫圖', kind: 'skill' },
  ]);
  const { proc, updates } = await open(codex);
  const pending = proc.run({
    ...slash('/paint blue\n\n{"canvas":true}'),
    rawText: '/paint blue',
    images: [{ mime: 'image/png', base64: 'YWJj' }],
  });
  await vi.waitFor(() => expect(updates.at(-1)).toEqual({ type: 'text', delta: '回' }));
  const cmd = { type: 'step', id: 'cmd', title: '執行指令', detail: 'echo paint' };
  const mcp = { type: 'step', id: 'mcp', title: '呼叫工具 view_image', detail: '{"path":"a.png"}' };
  expect(updates).toEqual([
    { type: 'thinking', delta: '想' },
    { type: 'thinking', delta: '法' },
    { ...cmd, status: 'running' },
    { ...cmd, status: 'done' },
    { ...mcp, status: 'running' },
    { ...mcp, status: 'error' },
    { type: 'text', delta: '回' },
  ]);
  finish();
  expect(await pending).toEqual({ ok: true, text: '回覆' });
  expect(requests.at(-1)?.params?.input).toEqual([
    { type: 'text', text: '$paint blue\n\n{"canvas":true}', text_elements: [] },
    { type: 'image', url: 'data:image/png;base64,YWJj' },
  ]);
  await proc.run(slash('/unknown'));
  await proc.run({ text: '/paint', images: [] });
  expect(
    requests
      .filter((r) => r.method === 'turn/start')
      .slice(-2)
      .map((r) => r.params?.input),
  ).toEqual(['/unknown', '/paint'].map((text) => [{ type: 'text', text, text_elements: [] }]));
  expect(requests.filter((r) => r.method === 'skills/list').map((r) => r.params)).toEqual([
    { cwds: [cwd] },
    { cwds: [cwd] },
  ]);
});

it('Codex native compact, rollback and review use their own RPCs and wait for asynchronous turns', async () => {
  let finish!: () => void;
  let turn = 0;
  const requests = codexPeer(({ id, method }, send) => {
    const turnId = 'turn-' + ++turn;
    const notify = (method: string, params: object) =>
      send({ method, params: { threadId: 'thread', turnId, ...params } });
    if (method === 'thread/rollback') return send({ id, result: { thread: { id: 'thread', turns: [] } } });
    if (method === 'thread/compact/start') {
      notify('turn/started', { turn: { id: turnId, status: 'inProgress' } });
      send({ id, result: {} });
      finish = () => notify('turn/completed', { turn: { id: turnId, status: 'completed' } });
      return;
    }
    if (method !== 'review/start') throw Error(`unexpected Codex request ${method}`);
    send({ id, result: { turn: { id: turnId }, reviewThreadId: 'thread' } });
    const item = { id: 'review', type: 'exitedReviewMode', review: '審查結果' };
    notify('item/completed', { item });
    notify('turn/completed', { turn: { id: turnId, status: 'completed', items: [] } });
  }, false);
  const { proc } = await open(codex);
  expect(catalog(await proc.listCommands!())).toEqual(builtins);
  const compact = proc.run(slash('/compact'));
  await vi.waitFor(() => expect(finish).toBeTypeOf('function'));
  await expect(proc.run(slash('/rollback'))).rejects.toThrow('無法開始');
  finish();
  expect(await compact).toEqual({ ok: true, text: '已完成對話壓縮。' });
  expect(await proc.run(slash('/rollback'))).toEqual({ ok: true, text: '已回退上一輪對話。' });
  for (const line of ['/review', '/review 注意顏色\n與字級'])
    expect(await proc.run(slash(line))).toEqual({ ok: true, text: '審查結果' });
  expect(requests.slice(-4).map(({ method, params }) => ({ method, params }))).toEqual([
    { method: 'thread/compact/start', params: { threadId: 'thread' } },
    { method: 'thread/rollback', params: { threadId: 'thread', numTurns: 1 } },
    { method: 'review/start', params: { threadId: 'thread', target: { type: 'uncommittedChanges' } } },
    {
      method: 'review/start',
      params: { threadId: 'thread', target: { type: 'custom', instructions: '注意顏色\n與字級' } },
    },
  ]);
});
it('Codex also accepts an already completed compaction turn in the acknowledgement', async () => {
  codexPeer(({ id, method }, send) => {
    if (method !== 'thread/compact/start') throw Error(`unexpected Codex request ${method}`);
    send({ id, result: { turn: { id: 'compact', status: 'completed' } } });
  });
  const { proc } = await open(codex);
  expect(await proc.run(slash('/compact'))).toEqual({ ok: true, text: '已完成對話壓縮。' });
});
it('Codex reports a review startup failure without forwarding provider details', async () => {
  codexPeer(({ id }, send) => send({ id, error: { code: -32601, message: 'private provider error' } }));
  const { proc } = await open(codex);
  const result = await proc.run(slash('/review'));
  expect(result).toMatchObject({ ok: false, error: expect.stringContaining('無法開始審查') });
  expect(result.error).not.toContain('private');
});
