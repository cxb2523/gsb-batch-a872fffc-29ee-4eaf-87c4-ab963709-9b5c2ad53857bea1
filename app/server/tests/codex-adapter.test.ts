import { fileURLToPath } from 'node:url';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import type { AskRequest } from '@sakkan/shared';
import { codexAdapter } from '../src/agents/codex.js';
import { CodexRpc } from '../src/agents/codex-rpc.js';
import { startChild } from '../src/platform/agent-process.js';
import type { AgentContext, AgentProcess } from '../src/agents/adapter.js';
import { DebugLog } from '../src/debug-log.js';
import { test } from './fixture.js';

const mcp = { url: 'http://127.0.0.1:8800/never-contacted', token: 'fake-canvas-value' };
const fake = fileURLToPath(new URL('./fake-codex.mjs', import.meta.url));
const adapter = (cfg = {}) => codexAdapter(() => ({ command: process.execPath, args: [fake, JSON.stringify(cfg)] }));
const context = (extra: Partial<AgentContext> = {}): AgentContext => ({
  cwd: process.cwd(),
  nativeSessionId: null,
  mcp,
  ask: vi.fn(async () => null),
  onExit: vi.fn(),
  onSessionId: vi.fn(),
  onNativePosition: vi.fn(),
  ...extra,
});
const opened = new Set<AgentProcess>();
afterEach(async () => {
  await Promise.all([...opened].map((p) => p.close()));
  opened.clear();
});
async function open(ctx = context(), cfg = {}) {
  const proc = await adapter(cfg).open(ctx);
  opened.add(proc);
  return proc;
}
const run = (proc: AgentProcess, text: string) => proc.run({ text, images: [] });
async function history(proc: AgentProcess) {
  const result = await run(proc, 'audit');
  expect(result.ok).toBe(true);
  return JSON.parse(result.text) as { method: string; params: Record<string, unknown> }[];
}

it.each([
  [null, false, null, 'thread/start', 'fresh'],
  ['source', false, 'saved', 'thread/resume', 'source'],
  ['source', true, 'saved', 'thread/fork', 'copy'],
  ['source', true, null, 'thread/fork', 'copy'],
] as const)(
  'opens %s pending=%s position=%s using only thread config',
  async (nativeSessionId, forkPending, nativePosition, method, id) => {
    const ctx = context({ nativeSessionId, forkPending, nativePosition });
    const proc = await open(ctx, { early: true, includeItems: true });
    expect(proc.nativeSessionId).toBe(id);
    if (id !== nativeSessionId) expect(ctx.onSessionId).toHaveBeenCalledExactlyOnceWith(id);
    else expect(ctx.onSessionId).not.toHaveBeenCalled();
    const text = '備註\n和選區';
    expect(await proc.run({ text, images: [{ mime: 'image/png', base64: 'YWJj' }] })).toEqual({
      ok: true,
      text: '第一段\n第二段',
    });
    expect(ctx.onNativePosition).toHaveBeenLastCalledWith(id, 'turn-1');
    const rows = await history(proc);
    expect(rows.at(0)?.method).toBe('initialize');
    expect(rows.at(1)?.method).toBe('initialized');
    expect(rows.at(2)).toEqual({
      method,
      params: {
        cwd: ctx.cwd,
        config: { 'mcp_servers.sakkan': { url: mcp.url, bearer_token_env_var: 'SAKKAN_MCP_TOKEN' } },
        ...(nativeSessionId && { threadId: nativeSessionId }),
        ...(forkPending && nativePosition && { lastTurnId: nativePosition }),
      },
    });
    expect(rows.find((r) => r.method === 'turn/start')?.params).toEqual({
      threadId: id,
      input: [
        { type: 'text', text, text_elements: [] },
        { type: 'image', url: 'data:image/png;base64,YWJj' },
      ],
    });
    expect(rows.map((r) => r.method)).not.toContain('account/read');
    expect(JSON.stringify(rows)).not.toMatch(
      /approvalPolicy|approvalsReviewer|sandbox|baseInstructions|developerInstructions|fake-canvas-value/,
    );
    expect(ctx.onNativePosition).toHaveBeenLastCalledWith(id, 'turn-2');
  },
);
it.each([{ sameId: true }, { rejectFork: true }])(
  'falls back to a fresh thread when fork fails with %j',
  async (cfg) => {
    const onSessionWarning = vi.fn();
    const ctx = context({ nativeSessionId: 'source', forkPending: true, nativePosition: 't', onSessionWarning });
    const proc = await open(ctx, cfg);
    expect(proc.nativeSessionId).toBe('fresh');
    expect(ctx.onSessionId).toHaveBeenCalledExactlyOnceWith('fresh');
    expect(ctx.onNativePosition).toHaveBeenCalledWith('fresh', null);
    expect(onSessionWarning).toHaveBeenCalledExactlyOnceWith('未能分岔先前的對話紀錄，已改開新對話繼續處理畫布。');
  },
);

it.each(['command', 'files', 'profile'] as const)(
  'requires an explicit human decision for %s and denies on cancel',
  async (method) => {
    let choice: string | null = null;
    const ask = vi.fn(async (_r: AskRequest) => choice);
    const proc = await open(context({ ask }), { early: true });
    for (choice of ['accept', 'acceptForSession', 'decline', null]) {
      const r = await run(proc, method);
      expect(r.ok).toBe(true);
      const accepted = choice === 'accept' || choice === 'acceptForSession';
      const result =
        method === 'profile'
          ? {
              permissions: accepted ? { fileSystem: { read: null, write: ['art.png'] } } : {},
              scope: choice === 'acceptForSession' ? 'session' : 'turn',
            }
          : { decision: choice ?? 'cancel' };
      expect(JSON.parse(r.text)).toEqual(result);
      expect(ask.mock.lastCall?.[0]).toMatchObject({
        kind: 'tool',
        detail: expect.stringContaining(method === 'command' ? 'echo codex-check' : 'art.png'),
        options: [
          { id: 'accept', role: 'allow' },
          { id: 'acceptForSession', role: 'always' },
          { id: 'decline', role: 'deny' },
        ],
      });
    }
    expect(ask).toHaveBeenCalledTimes(4);
  },
);

it('gives Codex session startup 60 seconds, model queries 30 seconds and other acknowledgements 10 seconds', async () => {
  const child = startChild(process.execPath, [fake, JSON.stringify({ stall: true }), 'app-server'], process.cwd());
  const rpc = new CodexRpc(child, 'deadlines', { notify() {}, request: async () => null, end() {} });
  const expired: string[] = [];
  const request = (method: string) =>
    rpc.request(method, {}).catch((error: Error) => {
      expect(error.message).toContain(`Codex ${method} 沒有回應`);
      expired.push(method);
    });
  const session = ['initialize', 'thread/start', 'thread/resume', 'thread/fork'];
  const models = ['config/read', 'model/list'];
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  try {
    const pending = Promise.all(['turn/interrupt', ...models, ...session].map(request));
    await vi.advanceTimersByTimeAsync(10_000);
    expect(expired).toEqual(['turn/interrupt']);
    await vi.advanceTimersByTimeAsync(19_999);
    expect(expired).toEqual(['turn/interrupt']);
    await vi.advanceTimersByTimeAsync(1);
    expect(expired).toEqual(['turn/interrupt', ...models]);
    await vi.advanceTimersByTimeAsync(29_999);
    expect(expired).toEqual(['turn/interrupt', ...models]);
    await vi.advanceTimersByTimeAsync(1);
    await pending;
    expect(expired).toEqual(['turn/interrupt', ...models, ...session]);
  } finally {
    vi.useRealTimers();
    await rpc.close();
  }
});

const approvalScopes: { persist?: string | string[]; offered: string[] }[] = [
  { offered: [] },
  { persist: 'session', offered: ['session'] },
  { persist: 'always', offered: ['always'] },
  { persist: ['session', 'always'], offered: ['session', 'always'] },
];
it.each(approvalScopes)(
  'only offers the advertised scopes for MCP tool approval: $persist',
  async ({ persist, offered }) => {
    const ask = vi.fn<AgentContext['ask']>().mockResolvedValue(null);
    const showToolTitle = Array.isArray(persist);
    const proc = await open(context({ ask }), {
      persist,
      showToolTitle,
      ...(showToolTitle && { displayParams: [{ name: 'text', display_name: 'text', value: '第一張' }] }),
    });
    const answer = async (choice: string | null) => {
      ask.mockResolvedValueOnce(choice);
      const result = await run(proc, 'mcpTool');
      expect(result.ok).toBe(true);
      return JSON.parse(result.text);
    };
    expect(await answer('accept')).toEqual({ action: 'accept', content: {}, _meta: null });
    const options = [
      { id: 'accept', role: 'allow', label: '允許一次' },
      ...(offered.includes('session')
        ? [{ id: 'acceptForSession', role: 'always', label: '這個 session 都允許' }]
        : []),
      ...(offered.includes('always')
        ? [{ id: 'acceptAlways', role: 'always', label: '永遠允許（會寫進 Codex 設定）' }]
        : []),
      { id: 'decline', role: 'deny', label: '拒絕' },
    ];
    expect(ask.mock.lastCall?.[0]).toMatchObject({
      kind: 'tool',
      title: `Codex 想用 Sakkan 的 ${showToolTitle ? '新增備註' : 'add_note'}`,
      detail: showToolTitle ? 'text：第一張' : '要使用 Sakkan 的 add_note 工具',
      default_option: 'decline',
    });
    expect(ask.mock.lastCall?.[0].options).toEqual(options);
    const cancelled = { action: 'cancel', content: null, _meta: null };
    for (const [id, scope] of [
      ['acceptForSession', 'session'],
      ['acceptAlways', 'always'],
    ]) {
      expect(await answer(id)).toEqual(
        offered.includes(scope) ? { action: 'accept', content: {}, _meta: { persist: scope } } : cancelled,
      );
    }
    expect(await answer('decline')).toEqual({ action: 'decline', content: null, _meta: null });
    expect(await answer(null)).toEqual(cancelled);
  },
);

it('renders each display parameter on its own line and truncates individual values without splitting emoji', async () => {
  const ask = vi.fn<AgentContext['ask']>().mockResolvedValue('decline');
  const proc = await open(context({ ask }), {
    displayParams: [
      { name: 'text', display_name: '備註', value: '第一張\r\n下一行' },
      { name: 'details', display_name: '說明', value: '🎨'.repeat(201) },
      { name: 'x', value: 0 },
    ],
  });
  await run(proc, 'mcpTool');
  expect(ask.mock.lastCall?.[0].detail).toBe(`備註：第一張 ↵ 下一行\n說明：${'🎨'.repeat(199)}…\nx：0`);
});

it('routes user questions and MCP approval forms to the canvas, including decline and cancel', async () => {
  const ask = vi.fn<AgentContext['ask']>().mockResolvedValue(null);
  const proc = await open(context({ ask }), {
    formFields: { tone: { type: 'string', oneOf: [{ const: 'b', title: '藍' }] }, outline: { type: 'boolean' } },
  });
  const result = async (text: string) => JSON.parse((await run(proc, text)).text);
  ask.mockResolvedValueOnce('1');
  expect(await result('questions')).toEqual({ answers: { tone: { answers: ['紅色'] } } });
  expect(ask.mock.lastCall?.[0]).toMatchObject({ kind: 'select', detail: expect.stringContaining('哪一款') });
  expect(await result('questions')).toEqual({ answers: {} });
  ask.mockResolvedValueOnce('decline');
  expect(await result('mcp')).toEqual({ action: 'decline', content: null, _meta: null });
  expect(ask.mock.lastCall?.[0]).toMatchObject({
    kind: 'confirm',
    title: expect.stringContaining('sakkan'),
    detail: expect.stringContaining('add_note'),
  });
  expect(await result('mcp')).toEqual({ action: 'cancel', content: null, _meta: null });
  ask.mockResolvedValueOnce('accept').mockResolvedValueOnce('0').mockResolvedValueOnce('1');
  expect(await result('mcp')).toEqual({ action: 'accept', content: { tone: 'b', outline: false }, _meta: null });
  expect(await result('unknown')).toMatchObject({ code: -32601 });
});
it('will not grant a request revoked by Codex', async () => {
  const ask = vi.fn<AgentContext['ask']>(
    ({ signal }) =>
      new Promise((resolve) => {
        // Simulate a still-open UI even if it returns a stale click while closing.
        signal!.addEventListener('abort', () => resolve('accept'), { once: true });
      }),
  );
  const proc = await open(context({ ask }), { revoked: true });
  expect(await run(proc, 'command')).toEqual({ ok: true, text: JSON.stringify({ decision: 'cancel' }) });
});
it('interrupts the active turn and cancels its open questions', async () => {
  let ready!: () => void;
  const asked = new Promise<void>((resolve) => {
    ready = resolve;
  });
  const ctx = context({
    ask: ({ signal }) =>
      new Promise((resolve) => {
        signal!.addEventListener('abort', () => resolve(null), { once: true });
        ready();
      }),
  });
  const proc = await open(ctx);
  const pending = run(proc, 'command');
  await asked;
  await proc.interrupt();
  expect(await pending).toMatchObject({ ok: false, error: 'Codex 已中斷這一輪' });
  expect(ctx.onNativePosition).toHaveBeenCalledWith('fresh', 'turn-1');
  expect((await history(proc)).filter((r) => r.method === 'turn/interrupt')).toEqual([
    { method: 'turn/interrupt', params: { threadId: 'fresh', turnId: 'turn-1' } },
  ]);
});

it('reads all catalog pages with effective config defaults, switches and restores on turn/start', async () => {
  const data = await adapter().listModels({ cwd: process.cwd() });
  expect(data).toEqual({
    current: { model: 'b', effort: 'high' },
    models: [
      { id: 'a', name: 'A', detail: 'fixture', efforts: ['medium', 'high'] },
      { id: 'b', name: 'B', detail: 'fixture', efforts: ['low', 'medium', 'high'] },
    ],
  });
  const proc = await open(context({ modelChoice: { model: 'a', effort: 'medium' } }));
  await run(proc, 'one');
  await proc.applyModel({ model: 'b', effort: 'low' });
  await run(proc, 'two');
  expect(await proc.listModels?.()).toEqual(data);
  await proc.applyModel({ model: null, effort: null });
  await run(proc, 'three');
  const turns = (await history(proc))
    .filter((r) => r.method === 'turn/start')
    .map((r) => [r.params.model, r.params.effort]);
  expect(turns).toEqual([
    ['a', 'medium'],
    ['b', 'low'],
    [undefined, 'high'],
    [undefined, undefined],
  ]);
});
it.each([false, true])('uses the configured Ark model whether or not it is listed (listed=%s)', async (listed) => {
  const model = 'doubao-seed-evolving';
  const reportedEfforts = ['high', 'xhigh'];
  const data = await adapter({
    config: { model_provider: 'ark', model, model_reasoning_effort: 'xhigh' },
    ...(listed && { secondModel: model, secondEfforts: reportedEfforts }),
  }).listModels({ cwd: process.cwd() });
  expect(data.current).toEqual({ model, effort: 'xhigh' });
  expect(data.models.filter((m) => m.id === model)).toEqual([
    listed
      ? { id: model, name: model.toUpperCase(), detail: 'fixture', efforts: reportedEfforts }
      : { id: model, name: model, efforts: ['low', 'medium', 'high', 'xhigh'] },
  ]);
  expect(data.models.map((m) => m.id)).toEqual(listed ? ['a', model] : ['a', 'b', model]);
});

it('restores configuration rather than stale resumed thread model settings', async () => {
  const proc = await open(context({ nativeSessionId: 'source' }), { threadModel: 'a', threadEffort: 'medium' });
  const rows = await history(proc);
  expect(rows.find((r) => r.method === 'turn/start')?.params).toMatchObject({ model: 'b', effort: 'high' });
});
const login = 'Codex 還沒登入或認證失敗，請在終端執行 codex 確認';
it.each(['initialize', 'thread/start'])(
  'reports actual authentication failure at %s without logging in',
  async (auth) => {
    await expect(open(context(), { auth })).rejects.toThrow(login);
  },
);
it.each([
  ['unauthorized', login],
  [{ httpConnectionFailed: { httpStatusCode: 401 } }, login],
  ['usageLimitExceeded', 'agent 的使用額度已達上限'],
  ['badRequest', 'agent 處理失敗，請到終端檢查連線和設定'],
])('classifies failed turns without surfacing provider details', async (turnError, error) => {
  const proc = await open(context(), { turnError });
  expect(await run(proc, 'fail')).toEqual({ ok: false, text: '', error });
});
it('settles a pending turn when stdout closes', async () => {
  const proc = await open(context(), { die: true });
  expect(await run(proc, 'text')).toMatchObject({ ok: false, error: 'Codex 程序已結束' });
});
test('logs process, RPC, permission and failure without the bearer value or provider payload', async ({ f }) => {
  const log = new DebugLog(f.dir);
  try {
    await log.run(async () => {
      const proc = await open(context({ cwd: f.dir }), { persist: 'session' });
      await run(proc, 'command');
      await run(proc, 'mcpTool');
      await run(proc, 'fail');
      await proc.close();
    });
  } finally {
    log.close();
  }
  const dir = join(f.dir, 'logs');
  const content = await readFile(join(dir, (await readdir(dir))[0]), 'utf8');
  for (const needle of [
    '程序啟動',
    '→ initialize',
    '→ initialized',
    '→ thread/start',
    '→ turn/start',
    '← item/commandExecution/requestApproval',
    '← mcpServer/elicitation/request _meta keys=codex_approval_kind,persist,tool_params',
    '← turn/completed',
    '權限詢問',
    'turn/completed failed',
  ])
    expect(content).toContain(needle);
  expect(content).not.toContain(mcp.token);
  expect(content).not.toContain('private provider');
  expect(content).not.toContain('private-fixture-argument');
});
