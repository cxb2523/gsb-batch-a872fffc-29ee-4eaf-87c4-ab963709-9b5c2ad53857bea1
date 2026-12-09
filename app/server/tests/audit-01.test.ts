import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { ClientContext } from '@agentclientprotocol/sdk/unstable';
import type { AskRequest, ModelCatalog } from '@sakkan/shared';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { acpAdapter } from '../src/agents/acp.js';
import { AgentFailure, type AgentContext, type AgentProcess } from '../src/agents/adapter.js';
import { ModelCache } from '../src/agents/model-cache.js';
import {
  changeModel,
  modelRequest,
  ModelDefaultUnavailable,
  ModelRollbackFailure,
} from '../src/agents/model-control.js';
import * as processes from '../src/platform/agent-process.js';
import type { WorkHandle } from '../src/works/catalog.js';

type Message = { id: number; method?: string; params?: { configId?: string; value?: string }; result?: unknown };
const choices: Record<string, string[]> = { a: ['low', 'high'], b: ['low'], c: [] };
const select = (category: string, currentValue: string, values: string[]) => ({
  id: category,
  name: category,
  type: 'select',
  category,
  currentValue,
  options: values.map((value) => ({ name: value, value })),
});

// Real ACP framing, handlers, request IDs and shutdown semantics; no child process or server.
class Peer {
  readonly stdin = new PassThrough();
  readonly stdout = new PassThrough();
  readonly child = Object.assign(new EventEmitter(), { stdin: this.stdin, stdout: this.stdout });
  readonly calls: Message[] = [];
  model = 'a';
  effort = 'high';
  holdSet = false;
  constructor() {
    this.stdin.on('data', (bytes: Buffer) => this.receive(JSON.parse(bytes.toString())));
  }
  private receive(call: Message) {
    this.calls.push(call);
    switch (call.method) {
      case 'initialize':
        return this.reply(call, {
          protocolVersion: 1,
          agentCapabilities: { sessionCapabilities: { resume: {}, fork: {}, close: {} } },
        });
      case 'session/new':
      case 'session/fork':
        return this.reply(call, { sessionId: 'created', ...this.state() });
      case 'session/resume':
        return this.reply(call, this.state());
      case 'session/set_config_option':
        if (!this.holdSet) this.apply(call);
        return;
      case 'session/close':
        return this.reply(call, {});
    }
  }
  private state() {
    const levels = choices[this.model];
    return {
      configOptions: [
        select('model', this.model, Object.keys(choices)),
        ...(levels.length ? [select('thought_level', this.effort, levels)] : []),
      ],
    };
  }
  apply(call: Message) {
    const { configId, value } = call.params!;
    if (configId === 'model') {
      this.model = value!;
      this.effort = choices[this.model][0];
    } else this.effort = value!;
    this.reply(call, this.state());
  }
  send(fields: object) {
    this.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...fields }) + '\n');
  }
  reply(call: Message, result: object) {
    this.send({ id: call.id, result });
  }
  update(update: object, sessionId = 'created') {
    this.send({ method: 'session/update', params: { sessionId, update } });
  }
  wait(method: string, index = 0) {
    return vi.waitFor(
      () => {
        const call = this.calls.filter((m) => m.method === method)[index];
        if (!call) throw Error(`Missing ${method} (${index})`);
        return call;
      },
      { interval: 5 },
    );
  }
  async permission(id: number, optionId = 'allow', fields: object = {}) {
    this.send({
      id,
      method: 'session/request_permission',
      params: {
        sessionId: 'created',
        toolCall: { toolCallId: 'call', ...fields },
        options: [{ optionId, name: 'Allow', kind: 'allow_once' }],
      },
    });
    return vi.waitFor(
      () => {
        const call = this.calls.find((m) => !m.method && m.id === id);
        if (!call) throw Error('Missing permission response');
        return call.result;
      },
      { interval: 5 },
    );
  }
}
const adapter = acpAdapter({ kind: 'agy', command: 'fake', args: [] }, () => ({ command: 'fake', args: [] }));
const context = (overrides: Partial<AgentContext> = {}): AgentContext => ({
  cwd: process.cwd(),
  nativeSessionId: null,
  mcp: { url: 'http://localhost.invalid', token: 'fixture' },
  onSessionId: vi.fn(),
  onExit: vi.fn(),
  ask: async () => null,
  ...overrides,
});
const input = { text: 'test', images: [] };
const h = { id: 'work', root: process.cwd() } as WorkHandle;
let peers: Peer[], opened: AgentProcess[];
let configure: (peer: Peer) => void;
async function open(ctx = context()) {
  const proc = await adapter.open(ctx);
  opened.push(proc);
  return proc;
}
beforeEach(() => {
  peers = [];
  opened = [];
  configure = () => {};
  vi.spyOn(processes, 'startChild').mockImplementation(() => {
    const peer = new Peer();
    configure(peer);
    peers.push(peer);
    return peer.child as unknown as ReturnType<typeof processes.startChild>;
  });
  vi.spyOn(processes, 'closeChild').mockImplementation(async (child) => {
    child.emit('exit', 0, null);
  });
});
afterEach(async () => {
  vi.useRealTimers();
  for (const peer of peers) peer.child.emit('exit', 0, null);
  await Promise.allSettled(opened.map((proc) => proc.close()));
  for (const peer of peers) {
    peer.stdout.end();
    peer.stdin.end();
  }
  vi.restoreAllMocks();
});

it.each([false, true])('002: a rejected initial selection never publishes a new/forked id (fork=%s)', async (fork) => {
  const ctx = context({
    nativeSessionId: fork ? 'source' : null,
    forkPending: fork,
    modelChoice: { model: 'missing', effort: 'low' },
  });
  await expect(open(ctx)).rejects.toThrow('沒有提供這個選項');
  expect(ctx.onSessionId).not.toHaveBeenCalled();
  expect(peers[0].calls.map((c) => c.method)).toContain('session/close');
});
it('002: publishes exactly once after model selection is acknowledged', async () => {
  configure = (peer) => {
    peer.holdSet = true;
  };
  const ctx = context({ modelChoice: { model: 'b', effort: 'low' }, onNativePosition: vi.fn() });
  const opening = open(ctx);
  const peer = peers[0],
    change = await peer.wait('session/set_config_option');
  expect(ctx.onSessionId).not.toHaveBeenCalled();
  peer.update({
    sessionUpdate: 'cursor_update',
    cursorId: 'forkable',
    capabilities: { fork: {} },
    anchor: { type: 'message', messageId: 'start', position: 'after' },
  });
  peer.apply(change);
  await opening;
  expect(ctx.onSessionId).toHaveBeenCalledExactlyOnceWith('created');
  expect(ctx.onNativePosition).toHaveBeenCalledExactlyOnceWith('created', 'forkable');
  expect(ctx.onSessionId).toHaveBeenCalledBefore(vi.mocked(ctx.onNativePosition!));
});
it('003: main child exit settles the pending prompt with stdout still open', async () => {
  const ctx = context();
  const proc = await open(ctx),
    peer = peers[0];
  const result = proc.run(input);
  await peer.wait('session/prompt');
  expect(peer.stdout.readableEnded).toBe(false);
  peer.child.emit('exit', 1, null);
  await expect(result).resolves.toMatchObject({ ok: false, error: expect.stringContaining('程序已結束') });
  expect(ctx.onExit).toHaveBeenCalledTimes(1);
});
it('004: blocked session/cancel cannot prevent forced child cleanup', async () => {
  const proc = await open(),
    peer = peers[0];
  const result = proc.run(input);
  await peer.wait('session/prompt');
  let unblock!: () => void;
  const notify = vi.spyOn(ClientContext.prototype, 'notify').mockImplementation(
    () =>
      new Promise<void>((r) => {
        unblock = r;
      }),
  );
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const closing = proc.close();
  expect(notify).toHaveBeenCalledWith('session/cancel', { sessionId: 'created' });
  expect(processes.closeChild).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(5_000);
  expect(processes.closeChild).toHaveBeenCalledExactlyOnceWith(peer.child);
  await closing;
  expect((await result).ok).toBe(false);
  unblock();
});
it('005: a late ACP model acknowledgement cannot establish that the old process was restored', async () => {
  const proc = await open(),
    peer = peers[0];
  peer.holdSet = true;
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const discarded = expect(proc.applyModel({ model: 'b', effort: 'low' })).rejects.toBeInstanceOf(ModelRollbackFailure);
  const change = await peer.wait('session/set_config_option');
  await vi.advanceTimersByTimeAsync(10_000);
  await discarded;
  // The late write can still change the remote model, despite local current still being A.
  peer.apply(change);
  expect(peer.model).toBe('b');
  await proc.close();
  expect(processes.closeChild).toHaveBeenCalledWith(peer.child);
});
it.each(['missing', 'error'])(
  '006: stops before sending a resumed prompt when the independent default is %s',
  async (failure) => {
    const defaultModel = vi.fn(async () => {
      if (failure === 'error') throw Error('private provider error');
      return undefined;
    });
    const ctx = context({ nativeSessionId: 'old', modelChoice: { model: null, effort: null }, defaultModel });
    await expect(open(ctx)).rejects.toThrow(ModelDefaultUnavailable);
    expect(defaultModel).toHaveBeenCalledOnce();
    expect(peers[0].calls.map((c) => c.method)).not.toContain('session/prompt');
    expect(processes.closeChild).toHaveBeenCalled();
  },
);
it('006: clearing an override on a live resumed session raises a controlled failure if no default is available', async () => {
  const proc = await open(
    context({
      nativeSessionId: 'old',
      modelChoice: { model: 'b', effort: 'low' },
      defaultModel: async () => undefined,
    }),
  );
  await expect(proc.applyModel({ model: null, effort: null })).rejects.toThrow('無法確認 agent 的預設模型');
  expect(peers[0].calls.filter((c) => c.method === 'session/set_config_option')).toHaveLength(1);
});
it('006: explicitly selecting defaults uses the independent choice instead of the resumed override', async () => {
  configure = (peer) => {
    peer.model = 'b';
    peer.effort = 'low';
  };
  await open(
    context({
      nativeSessionId: 'old',
      modelChoice: { model: null, effort: null },
      defaultModel: async () => ({ model: 'a', effort: 'high' }),
    }),
  );
  expect(peers[0]).toMatchObject({ model: 'a', effort: 'high' });
});
it('007: an ID-only request receives the latest safe summary for this session, call and turn only', async () => {
  const ask = vi.fn(async ({ options }: AskRequest) => options[0].id);
  const proc = await open(context({ ask })),
    peer = peers[0];
  const turn = proc.run(input),
    prompt = await peer.wait('session/prompt');
  peer.update({
    sessionUpdate: 'tool_call',
    toolCallId: 'call',
    title: 'Edit note',
    rawInput: { description: 'first' },
  });
  peer.update({
    sessionUpdate: 'tool_call_update',
    toolCallId: 'call',
    rawInput: { description: 'edit note.txt --password secret-value' },
  });
  peer.update({ sessionUpdate: 'tool_call_update', toolCallId: 'other', title: 'other call' });
  peer.update({ sessionUpdate: 'tool_call_update', toolCallId: 'call', title: 'other session' }, 'other-session');
  const secretId = 'opaque0123456789abcdefghijklmnopqrstuvwxyz';
  expect(await peer.permission(100, secretId)).toEqual({ outcome: { outcome: 'selected', optionId: secretId } });
  const summary = ask.mock.calls[0][0];
  expect(summary).toMatchObject({
    title: 'Edit note',
    detail: expect.stringContaining('edit note.txt'),
    options: [{ id: '0' }],
  });
  expect(JSON.stringify(summary)).not.toMatch(/secret-value|opaque0123456789/);
  await peer.permission(103, 'allow', { title: 'Updated title' });
  await peer.permission(104);
  expect(ask.mock.calls.at(-1)![0]).toMatchObject({ title: 'Updated title', detail: summary.detail });
  peer.update({ sessionUpdate: 'tool_call_update', toolCallId: 'call', status: 'completed' });
  await peer.permission(101);
  expect(ask.mock.calls.at(-1)![0]).toMatchObject({ title: '工具需要權限', detail: '' });
  peer.update({ sessionUpdate: 'tool_call', toolCallId: 'call', title: 'previous turn' });
  peer.reply(prompt, { stopReason: 'end_turn' });
  await turn;
  const next = proc.run(input),
    prompt2 = await peer.wait('session/prompt', 1);
  await peer.permission(102);
  expect(ask.mock.calls.at(-1)![0]).toMatchObject({ title: '工具需要權限', detail: '' });
  peer.reply(prompt2, { stopReason: 'end_turn' });
  await next;
});
it('011: probes each unverified model in one disposable session; the managed session and default stay unchanged', async () => {
  const proc = await open();
  const cache = new ModelCache();
  const models = () => cache.get(h, 'agent', adapter, () => proc.listModels!());
  expect(await models()).toMatchObject({
    current: { model: 'a', effort: 'high' },
    models: [
      { id: 'a', efforts: ['low', 'high'] },
      { id: 'b', efforts: ['low'] },
      { id: 'c', efforts: [] },
    ],
  });
  await models();
  expect(peers).toHaveLength(2);
  expect(peers[0].calls.map((c) => c.method)).toEqual(['initialize', 'session/new']);
  expect(peers[1].calls.filter((c) => c.method === 'session/set_config_option').map((c) => c.params)).toMatchObject([
    { configId: 'model', value: 'b' },
    { configId: 'model', value: 'c' },
  ]);
  expect(peers[1].calls.at(-1)?.method).toBe('session/close');
});
it('055: coalesces the missing default lookup, caches it with the live options and never treats the override as default', async () => {
  const cache = new ModelCache();
  const active: ModelCatalog = { models: [{ id: 'live', name: 'Live', efforts: ['low'] }] };
  const live = vi.fn(async () => active);
  const current = { model: 'default', effort: 'high' };
  const probe = vi.fn(async () => ({ current, models: [] }));
  const get = () => cache.get(h, 'agent', { ...adapter, listModels: probe }, live);
  const expected = { ...active, current };
  expect(await Promise.all([get(), get()])).toEqual([expected, expected]);
  expect(await get()).toEqual(expected);
  expect(live).toHaveBeenCalledOnce();
  expect(probe).toHaveBeenCalledOnce();
  expect(await cache.get(h, 'another-agent', { ...adapter, listModels: probe }, async () => expected)).toEqual(
    expected,
  );
  expect(probe).toHaveBeenCalledOnce();
});
it('056: distinguishes local timeout from an explicit rejection with the same message', async () => {
  vi.useFakeTimers();
  const restore = vi.fn(async () => {});
  const timedOut = changeModel(() => modelRequest(new Promise<void>(() => {}), 'RPC timeout', 20), restore);
  const failure = expect(timedOut).rejects.toBeInstanceOf(ModelRollbackFailure);
  await vi.advanceTimersByTimeAsync(20);
  await failure;
  expect(restore).not.toHaveBeenCalled();
  const refusal = new AgentFailure('RPC timeout');
  await expect(changeModel(() => modelRequest(Promise.reject(refusal)), restore)).rejects.toBe(refusal);
  expect(restore).toHaveBeenCalledOnce();
});
