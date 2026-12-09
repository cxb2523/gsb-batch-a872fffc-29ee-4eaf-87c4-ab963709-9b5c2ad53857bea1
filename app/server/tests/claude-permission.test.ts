import { expect, it, vi } from 'vitest';
import type { CanUseTool, Options } from '@anthropic-ai/claude-agent-sdk';
import type { AskRequest } from '@sakkan/shared';
import { claudeAdapter } from '../src/agents/claude.js';
import { claudePermission } from '../src/agents/claude-permission.js';

const { query } = vi.hoisted(() => ({ query: vi.fn((_req: { options: Options }) => ({})) }));
vi.mock('@anthropic-ai/claude-agent-sdk', () => ({ query }));

const suggestions = [
  { type: 'addRules', rules: [{ toolName: 'Bash' }], behavior: 'allow', destination: 'userSettings' },
] satisfies NonNullable<Parameters<CanUseTool>[2]['suggestions']>;
const signal = new AbortController().signal;
const input = { command: 'npm test --token="fixture hidden" package.json', file_path: 'package.json' };
async function permission(choice: string | null, opts: Partial<Parameters<CanUseTool>[2]> = {}) {
  const ask = vi.fn(async () => choice);
  await claudeAdapter(() => 'unused').open({
    ask,
    cwd: '.',
    nativeSessionId: null,
    mcp: { url: 'http://localhost/fixture', token: '' },
    onSessionId() {},
    onExit() {},
  });
  const { options } = query.mock.lastCall![0];
  expect(options).not.toHaveProperty('permissionMode');
  expect(options).not.toHaveProperty('allowedTools');
  expect(options).not.toHaveProperty('settingSources');
  const result = await options.canUseTool!('Bash', input, {
    signal,
    suggestions,
    toolUseID: 'fake-tool',
    requestId: 'fake-request',
    ...opts,
  });
  return { ask, result, options };
}

it('Claude SDK keeps the claude_code preset with no appended platform instructions', async () => {
  const { options } = await permission(null);
  expect(options.systemPrompt).toStrictEqual({ type: 'preset', preset: 'claude_code' });
});

it.each([
  ['allow', { behavior: 'allow', updatedInput: input, decisionClassification: 'user_temporary' }],
  [
    'always',
    {
      behavior: 'allow',
      updatedInput: input,
      updatedPermissions: suggestions,
      decisionClassification: 'user_permanent',
    },
  ],
  ['deny', { behavior: 'deny', message: '使用者拒絕了這一步', decisionClassification: 'user_reject' }],
  [null, { behavior: 'deny', message: '這次詢問被取消了，使用者沒有回答' }],
] as const)('Claude canUseTool asks and translates %s', async (choice, expected) => {
  const { ask, result } = await permission(choice);
  expect(ask).toHaveBeenCalledWith({
    kind: 'tool',
    title: 'Claude Code 想要執行指令',
    detail: 'npm test --token=[已遮蔽] package.json',
    signal,
    options: [
      { id: 'allow', label: '允許', role: 'allow' },
      { id: 'always', label: '以後都允許', role: 'always' },
      { id: 'deny', label: '拒絕', role: 'deny' },
    ],
  });
  expect(result).toEqual(expected);
});

it('Claude suppressAlwaysAllowRule hides always and defaultToNo focuses deny', async () => {
  const { ask } = await permission('deny', { suppressAlwaysAllowRule: true, defaultToNo: true });
  expect(ask).toHaveBeenCalledWith(
    expect.objectContaining({
      default_option: 'deny',
      options: [
        { id: 'allow', label: '允許', role: 'allow' },
        { id: 'deny', label: '拒絕', role: 'deny' },
      ],
    }),
  );
});

const toolOpts = { signal, toolUseID: 'tool', requestId: 'request' };
it('015 redacts URL and JSON fallback before clipping, preserving the action and target', async () => {
  const ask = vi.fn(async (_: AskRequest) => 'deny');
  const permission = claudePermission(ask);
  await permission('WebFetch', { url: 'https://fixture:private@example.test/page?sig=private&size=2' }, toolOpts);
  expect(ask.mock.calls[0][0]).toMatchObject({
    title: 'Claude Code 想要讀取網頁',
    detail: 'https://[已遮蔽]@example.test/page?sig=[已遮蔽]&size=2',
  });
  const opaque = 'a8PzM94BqtDwV1Fn0XkULv8sb7yW6hE3';
  await permission('Other', { nested: { password: 'private', label: `${'x '.repeat(115)} ${opaque}` } }, toolOpts);
  const detail = ask.mock.calls[1][0].detail;
  expect(detail).toContain('"password":"[已遮蔽]"');
  expect(detail).not.toMatch(/private|a8PzM/);
  expect(Array.from(detail).length).toBeLessThanOrEqual(300);
});

const question = (question: string) => ({
  question,
  header: '選項',
  multiSelect: false,
  options: [
    { label: 'A', description: '快速' },
    { label: 'B', description: '精細' },
  ],
});
it('021 asks select cards one at a time and returns the selected labels keyed by the original questions', async () => {
  const q = { questions: [question('顏色？'), question(' 明暗？ ')], metadata: { source: 'example' } };
  let next!: (choice: string) => void;
  const ask = vi.fn(
    async (_: AskRequest): Promise<string | null> =>
      new Promise((resolve) => {
        next = resolve;
      }),
  );
  const result = claudePermission(ask)('AskUserQuestion', q, toolOpts);
  expect(ask).toHaveBeenCalledTimes(1);
  expect(ask.mock.calls[0][0]).toMatchObject({
    signal,
    kind: 'select',
    detail: expect.stringContaining('顏色？'),
    options: [
      { id: '0', label: 'A', role: 'choice' },
      { id: '1', label: 'B', role: 'choice' },
    ],
  });
  next('1');
  await vi.waitFor(() => expect(ask).toHaveBeenCalledTimes(2));
  next('0');
  expect(await result).toMatchObject({
    behavior: 'allow',
    updatedInput: { ...q, answers: { '顏色？': 'B', ' 明暗？ ': 'A' } },
  });
});
it.each([{ multiSelect: true }, { options: [] }, { options: undefined }])(
  '021 redirects unsupported questions to the terminal: %j',
  async (change) => {
    const ask = vi.fn();
    const q = { questions: [question('A?'), { ...question('B?'), ...change }] };
    expect(await claudePermission(ask)('AskUserQuestion', q, toolOpts)).toEqual({
      behavior: 'deny',
      message: '這一題要在終端回答',
    });
    expect(ask).not.toHaveBeenCalled();
  },
);
it.each([null, 'unknown'])(
  '021 never returns partial answers after cancellation or invalid choice (%s)',
  async (end) => {
    const ask = vi.fn().mockResolvedValueOnce('0').mockResolvedValueOnce(end);
    const q = { questions: ['a', 'b', 'c'].map(question) };
    const result = await claudePermission(ask)('AskUserQuestion', q, toolOpts);
    expect(result).toMatchObject({ behavior: 'deny' });
    expect(result).not.toHaveProperty('updatedInput');
    expect(ask).toHaveBeenCalledTimes(2);
  },
);
