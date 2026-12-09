import { once } from 'node:events';
import { Readable } from 'node:stream';
import { afterEach, expect, it, vi } from 'vitest';
import { ulid } from 'ulid';
import type { ModelInfo, Options, SDKUserMessage } from '@anthropic-ai/claude-agent-sdk';
import type { AskRequest } from '@sakkan/shared';
import { claudeAdapter } from '../src/agents/claude.js';
import type { AgentContext } from '../src/agents/adapter.js';
import {
  answerPermission,
  createPermission,
  pendingPermissions,
  redactPermissionText,
  sessionPermissions,
} from '../src/db/permissions-ask.js';
import { openDb } from '../src/db/schema.js';
import type { WorkHandle } from '../src/works/catalog.js';

const { query } = vi.hoisted(() => ({ query: vi.fn<(req: { options: Options; prompt: Readable }) => unknown>() }));
vi.mock('@anthropic-ai/claude-agent-sdk', () => ({ query }));
const base: ModelInfo = { value: 'base', displayName: 'Base', description: '', supportedEffortLevels: ['low'] };
const alias: ModelInfo = {
  value: 'alias',
  resolvedModel: 'full-id',
  displayName: 'Next',
  description: '',
  supportedEffortLevels: ['low', 'high'],
};
function peer(models = [base, alias]) {
  const messages = new Readable({ objectMode: true, read() {} });
  return {
    [Symbol.asyncIterator]: () => messages[Symbol.asyncIterator](),
    emit: (event: object) => messages.push(event),
    initializationResult: vi.fn(async () => ({ models })),
    supportedModels: vi.fn(async () => models),
    reinitialize: vi.fn(async () => ({ models })),
    getSettings: vi.fn(async () => ({ applied: { model: 'base', effort: 'low' } })),
    setMcpServers: vi.fn(async () => ({ errors: {} })),
    setModel: vi.fn(async () => {}),
    applyFlagSettings: vi.fn(async () => {}),
    close: vi.fn(() => messages.push(null)),
  };
}
const adapter = claudeAdapter(() => 'mock-only');
const ctx = (extra: Partial<AgentContext> = {}): AgentContext => ({
  cwd: '.',
  nativeSessionId: null,
  ask: async () => null,
  onExit: vi.fn(),
  onSessionId: vi.fn(),
  mcp: { url: 'https://example.invalid/mock', token: 'fixture' },
  ...extra,
});
const prompt = { text: 'hello', images: [] };
const readPrompt = async (input: Readable): Promise<SDKUserMessage> => {
  if (!input.readableLength) await once(input, 'readable');
  return input.read();
};
const result = (text: string, fields: object) => ({
  type: 'result',
  subtype: 'success',
  is_error: false,
  result: text,
  ...fields,
});
afterEach(() => {
  query.mockReset();
  vi.useRealTimers();
});

it('001/015 stores only the redacted card in pending/history and both permission event payloads, including denial', () => {
  const db = openDb(':memory:');
  const events = vi.fn();
  const h = { db, emit: events } as unknown as WorkHandle;
  const session = ulid(),
    agent = ulid(),
    now = new Date().toISOString();
  try {
    db.prepare('INSERT INTO agents (id,kind,name,permission,created_at) VALUES (?,?,?,?,?)').run(
      agent,
      'agy',
      'fixture',
      'ask',
      now,
    );
    db.prepare('INSERT INTO sessions (id,agent_id,title,writer_mode,created_at,updated_at) VALUES (?,?,?,?,?,?)').run(
      session,
      agent,
      'fixture',
      'idle',
      now,
      now,
    );
    const request: AskRequest = {
      kind: 'tool',
      title: 'ACP: Bearer private-title',
      detail:
        'write /work/asset.png --password="private with spaces"\nhttps://demo:private@example.test/a?X-Amz-Signature=private&size=4',
      options: [{ id: 'deny', role: 'deny', label: '拒絕 (MY_TOKEN=private-label)' }],
      default_option: 'deny',
    };
    let id = '';
    createPermission(h, session, request, (created) => {
      id = created;
    });
    const [card] = pendingPermissions(h);
    expect(card).toMatchObject({
      id,
      title: 'ACP: Bearer [已遮蔽]',
      status: 'pending',
      detail: expect.stringContaining('/work/asset.png'),
      default_option: 'deny',
    });
    expect(card.detail).toContain('example.test/a?X-Amz-Signature=[已遮蔽]&size=4');
    const answered = answerPermission(h, id, 'deny');
    expect(sessionPermissions(h, session)).toEqual([answered]);
    const stored = db.prepare("SELECT type,payload_json FROM events WHERE type LIKE 'permission.%' ORDER BY seq").all();
    expect(stored.map((row) => JSON.parse(String(row.payload_json)))).toEqual([card, answered]);
    expect(events.mock.calls.map(([event]) => event.payload)).toEqual([card, answered]);
    expect(JSON.stringify([card, answered, stored, db.prepare('SELECT * FROM permission_requests').all()])).not.toMatch(
      /private|demo:/,
    );
    expect(() =>
      createPermission(
        h,
        session,
        { ...request, options: [{ ...request.options[0], id: 'Bearer private-id' }] },
        () => {},
      ),
    ).toThrow('識別碼');
    expect(sessionPermissions(h, session)).toEqual([answered]);
  } finally {
    db.close();
  }
});

it.each([
  ['Authorization: Bearer private', 'Authorization: [已遮蔽]'],
  ['Authorization: Basic private', 'Authorization: [已遮蔽]'],
  ['Authorization: Digest realm="fixture", nonce="private"', 'Authorization: [已遮蔽]'],
  [
    `curl -H 'Authorization: Custom id="private"' https://example.test/path`,
    `curl -H 'Authorization: [已遮蔽]' https://example.test/path`,
  ],
  ['Authorization Bearer "private space" /target.png', 'Authorization [已遮蔽] /target.png'],
  [
    'command --token "private space" /work/sakkan-long-directory-name-for-backgrounds/file.png',
    'command --token [已遮蔽] /work/sakkan-long-directory-name-for-backgrounds/file.png',
  ],
  ['label：yes\napiKey：private value', 'label：yes\napiKey：[已遮蔽]'],
  ['{"argv":["save","--api-key","private","/target"]}', '{"argv":["save","--api-key","[已遮蔽]","/target"]}'],
  ['{"args":{"token":"private', '[已遮蔽]'],
  ['{"token":"private","token":"[已遮蔽]"}', '{"token":"[已遮蔽]"}'],
  ['opaque: BEByoRdsBa/eW2NPjt+QR1VGn/cZQTESdUOXIA==', 'opaque: [已遮蔽]'],
  ['Bearer private', 'Bearer [已遮蔽]'],
  [
    'cmd --password="private space" --access-token private --api-key=private path',
    'cmd --password=[已遮蔽] --access-token [已遮蔽] --api-key=[已遮蔽] path',
  ],
  [
    "MY_PASS='private space' client_auth=private ApiKey=private TOKEN=private SERVICE_SECRET=private",
    'MY_PASS=[已遮蔽] client_auth=[已遮蔽] ApiKey=[已遮蔽] TOKEN=[已遮蔽] SERVICE_SECRET=[已遮蔽]',
  ],
  [
    'https://demo:private@example.test/asset?to%6ben=private&apiKey=private&signature=private&credential=private&X-Amz-Date=private&lang=zh',
    'https://[已遮蔽]@example.test/asset?to%6ben=[已遮蔽]&apiKey=[已遮蔽]&signature=[已遮蔽]&credential=[已遮蔽]&X-Amz-Date=[已遮蔽]&lang=zh',
  ],
  ['opaque: a8PzM94BqtDwV1Fn0XkULv8sb7yW6hE3', 'opaque: [已遮蔽]'],
  [
    '{"outer":{"apiKey":"private","action":"write /assets/poster.png"}}',
    '{"outer":{"apiKey":"[已遮蔽]","action":"write /assets/poster.png"}}',
  ],
])('001/015 redacts before display, preserving safe targets: %s', (text, expected) => {
  expect(redactPermissionText(text)).toBe(expected);
  expect(redactPermissionText(expected)).toBe(expected);
});

it.each(['task-notification', 'auto-continuation'])(
  '016 correlates %s by consumed prompt UUID, not origin or arrival order',
  async (kind) => {
    const s = peer();
    query.mockReturnValueOnce(s);
    const proc = await adapter.open(ctx());
    try {
      const reply = proc.run(prompt);
      const { uuid } = await readPrompt(query.mock.calls[0][0].prompt);
      s.emit(result('unattributed', { origin: { kind: 'auto-continuation' } }));
      s.emit(result('restart', { resume_reason: 'interrupted_turn' }));
      s.emit(result('previous turn', { origin: { kind }, user_message_uuid: 'other' }));
      s.emit(result('another batch', { user_message_uuids: ['other'] }));
      s.emit(
        result('right turn', { origin: { kind }, user_message_uuids: [uuid, 'merged'], user_message_uuid: 'merged' }),
      );
      expect(await reply).toEqual({ ok: true, text: 'right turn' });
      const next = proc.run(prompt);
      const second = await readPrompt(query.mock.calls[0][0].prompt);
      s.emit(result('previous turn', { user_message_uuid: uuid }));
      s.emit(result('legacy single ID', { user_message_uuid: second.uuid }));
      expect(await next).toEqual({ ok: true, text: 'legacy single ID' });
    } finally {
      await proc.close();
    }
  },
);

it.each(['initializationResult', 'setMcpServers'] as const)(
  '017 times out and closes a silent %s without sending user input',
  async (stage) => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const s = peer();
    query.mockReturnValueOnce(s);
    s[stage].mockImplementationOnce(() => new Promise<never>(() => {}));
    const proc = await adapter.open(ctx());
    const reply = expect(proc.run(prompt)).rejects.toThrow(
      stage === 'initializationResult' ? '初始化逾時' : '連接畫布工具逾時',
    );
    await vi.advanceTimersByTimeAsync(10_001);
    await reply;
    await proc.close();
    expect(s.close).toHaveBeenCalledTimes(1);
    expect(query.mock.calls[0][0].prompt.readableLength).toBe(0);
    if (stage === 'initializationResult') expect(s.setMcpServers).not.toHaveBeenCalled();
  },
);
it('017 gives MCP its own full deadline after initialization, with no generation deadline', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const s = peer();
  query.mockReturnValueOnce(s);
  const delay = async () => new Promise<void>((resolve) => setTimeout(resolve, 9_000));
  s.initializationResult.mockImplementationOnce(async () => {
    await delay();
    return { models: [] };
  });
  s.setMcpServers.mockImplementationOnce(async () => {
    await delay();
    return { errors: {} };
  });
  const p = await adapter.open(ctx());
  try {
    const turn = p.run(prompt);
    await vi.advanceTimersByTimeAsync(18_000);
    const { uuid } = await readPrompt(query.mock.calls[0][0].prompt);
    await vi.advanceTimersByTimeAsync(3_600_000);
    s.emit(result('still working', { user_message_uuid: uuid }));
    expect(await turn).toMatchObject({ ok: true, text: 'still working' });
    expect(s.close).not.toHaveBeenCalled();
  } finally {
    await p.close();
  }
});

it('022 uses the refreshed catalog for additions, removed models and changed effort levels without restarting', async () => {
  const s = peer([base]);
  query.mockReturnValueOnce(s);
  s.reinitialize
    .mockResolvedValueOnce({ models: [alias] })
    .mockResolvedValueOnce({ models: [{ ...alias, supportedEffortLevels: ['low'] }] });
  const p = await adapter.open(ctx());
  try {
    expect((await p.listModels?.())?.models.map((m) => m.id)).toEqual(['alias']);
    await p.applyModel({ model: 'alias', effort: 'high' });
    expect(s.setModel).toHaveBeenCalledWith('alias');
    expect(s.applyFlagSettings).toHaveBeenCalledWith({ effortLevel: 'high' });
    await expect(p.applyModel({ model: 'base', effort: 'low' })).rejects.toThrow('已不提供');
    expect((await p.listModels?.())?.models[0].efforts).toEqual(['low']);
    await p.applyModel({ model: 'alias', effort: 'low' });
    await expect(p.applyModel({ model: 'alias', effort: 'high' })).rejects.toThrow('不支援指定的思考強度');
    expect(s.supportedModels).not.toHaveBeenCalled();
    expect(query).toHaveBeenCalledTimes(1);
  } finally {
    await p.close();
  }
});
it('022 uses the managed refresh for a resumed session and obtains only the user default from a disposable query', async () => {
  const worker = peer([base]),
    defaults = peer();
  worker.reinitialize.mockResolvedValueOnce({ models: [alias] });
  query.mockReturnValueOnce(worker).mockReturnValueOnce(defaults);
  const p = await adapter.open(ctx({ nativeSessionId: 'existing' }));
  try {
    const catalog = await p.listModels?.();
    expect(catalog?.models.map((m) => m.id)).toEqual(['alias']);
    expect(catalog?.current).toEqual({ model: 'base', effort: 'low' });
    expect(query.mock.calls[1][0].options).not.toHaveProperty('resume');
    expect(defaults.close).toHaveBeenCalledTimes(1);
    await p.applyModel({ model: 'alias', effort: 'high' });
    expect(worker.setModel).toHaveBeenCalledWith('alias');
    expect(worker.supportedModels).not.toHaveBeenCalled();
  } finally {
    await p.close();
  }
});
it('023 accepts a stored resolvedModel at startup and switch, checking the matched alias row’s effort levels', async () => {
  const s = peer();
  query.mockReturnValueOnce(s);
  const p = await adapter.open(ctx({ modelChoice: { model: 'full-id', effort: 'high' } }));
  try {
    await p.applyModel({ model: 'base', effort: 'low' });
    await p.applyModel({ model: 'full-id', effort: 'high' });
    expect(s.setModel).toHaveBeenCalledWith('full-id');
    await expect(p.applyModel({ model: 'full-id', effort: 'max' })).rejects.toThrow('不支援指定的思考強度');
  } finally {
    await p.close();
  }
  const bad = peer();
  query.mockReturnValueOnce(bad);
  await expect(adapter.open(ctx({ modelChoice: { model: 'full-id', effort: 'max' } }))).rejects.toThrow(
    '不支援指定的思考強度',
  );
  expect(bad.close).toHaveBeenCalledTimes(1);
});
it('024 restores the selected non-default model’s own effort with a non-persisting, flag-free probe', async () => {
  const worker = peer(),
    probe = peer();
  probe.getSettings.mockResolvedValue({ applied: { model: 'full-id', effort: 'low' } });
  query.mockReturnValueOnce(worker).mockReturnValueOnce(probe);
  const p = await adapter.open(ctx({ modelChoice: { model: 'alias', effort: 'high' } }));
  try {
    await p.applyModel({ model: 'alias', effort: null });
    expect(query.mock.calls[1][0].options).toMatchObject({ persistSession: false, model: 'alias' });
    expect(query.mock.calls[1][0].options).not.toHaveProperty('effort');
    expect(worker.applyFlagSettings).toHaveBeenCalledWith({ effortLevel: 'low' });
    expect(probe.close).toHaveBeenCalledTimes(1);
    expect(worker.close).not.toHaveBeenCalled();
  } finally {
    await p.close();
  }
});
it.each(['missing settings', 'wrong model'])(
  '024 resumes the original session without an effort flag when the probe returns %s',
  async (mode) => {
    const worker = peer(),
      probe = peer(),
      replacement = peer();
    if (mode === 'missing settings') probe.getSettings.mockRejectedValueOnce(new Error('unsupported'));
    query
      .mockReturnValueOnce(worker)
      .mockReturnValueOnce(probe)
      .mockImplementationOnce(() => {
        expect(worker.close).toHaveBeenCalledTimes(1);
        return replacement;
      });
    const c = ctx({ modelChoice: { model: 'alias', effort: 'high' } });
    const p = await adapter.open(c);
    try {
      const first = p.run(prompt);
      const original = await readPrompt(query.mock.calls[0][0].prompt);
      worker.emit({ type: 'system', subtype: 'init', session_id: 'session-established' });
      worker.emit(result('hello', { user_message_uuid: original.uuid }));
      await first;
      await p.applyModel({ model: 'alias', effort: null });
      expect(query.mock.calls[2][0].options).toMatchObject({ model: 'alias', resume: 'session-established' });
      expect(query.mock.calls[2][0].options).not.toHaveProperty('effort');
      expect(c.onExit).not.toHaveBeenCalled(); // Keep permission callbacks for the new worker's next turn.
      expect(worker.applyFlagSettings).not.toHaveBeenCalled();
      expect(probe.close).toHaveBeenCalledTimes(1);
      const next = p.run(prompt);
      const user = await readPrompt(query.mock.calls[2][0].prompt);
      replacement.emit(result('continued', { user_message_uuid: user.uuid }));
      expect(await next).toEqual({ ok: true, text: 'continued' });
      expect(replacement.setMcpServers).toHaveBeenCalledTimes(1);
    } finally {
      await p.close();
    }
  },
);
