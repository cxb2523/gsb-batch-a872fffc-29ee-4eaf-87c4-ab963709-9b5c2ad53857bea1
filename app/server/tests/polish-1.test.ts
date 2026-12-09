import { expect, it, vi } from 'vitest';
import { ulid } from 'ulid';
import type { AgentContext } from '../src/agents/adapter.js';
import { codexPermission } from '../src/agents/codex-permission.js';
import { claudePermission } from '../src/agents/claude-permission.js';
import { PermissionWait } from '../src/agents/permission-wait.js';
import { pendingPermissions, answerPermission } from '../src/db/permissions-ask.js';
import { AgentRunner } from '../src/agents/runner.js';
import { adapters } from '../src/agents/registry.js';
import { claimManagedMessage } from '../src/db/feedback.js';
import { threadDetail } from '../src/db/discussion.js';
import { conversation } from './discussion-fixture.js';
import { test } from './fixture.js';

const english = 'Allow the sakkan MCP server to run tool "sakkan_info"?';
async function tool(meta: Record<string, unknown>, message = english, serverName = 'sakkan') {
  const ask = vi.fn<AgentContext['ask']>().mockResolvedValue(null);
  await codexPermission(
    'mcpServer/elicitation/request',
    {
      serverName,
      mode: 'form',
      message,
      requestedSchema: { type: 'object', properties: {} },
      _meta: { codex_approval_kind: 'mcp_tool_call', ...meta },
    },
    undefined,
    ask,
  );
  return ask.mock.calls[0][0];
}
it.each(
  [undefined, [], '', [{ name: 'x' }], [{ name: 'thread_id', display_name: '對話', value: ulid() }]].map(
    (tool_params_display) => ({ tool_params_display }),
  ),
)('empty or display-only internal parameters get a Chinese explanation (%#)', async ({ tool_params_display }) => {
  const ask = await tool({ tool_description: '畫布平台說明', tool_params_display });
  expect(ask.detail).toBe('要使用 Sakkan 的 sakkan_info 工具\n畫布平台說明');
});
it('uses metadata or a generic Chinese fallback, never the raw message; unrelated servers keep theirs', async () => {
  expect((await tool({ tool_name: 'list_canvas' }, 'provider wording')).detail).toBe(
    '要使用 Sakkan 的 list_canvas 工具',
  );
  expect((await tool({ tool_title: '畫布說明', tool_name: 'sakkan_info' })).detail).toBe(
    '要使用 Sakkan 的 sakkan_info 工具',
  );
  expect((await tool({}, 'provider wording')).detail).toBe('要使用 Sakkan 的工具');
  expect((await tool({}, 'provider wording', 'other')).detail).toBe('provider wording');
});
it('omits routing IDs at all levels, keeps other parameters in order and does not modify the tool arguments', async () => {
  const id = ulid();
  const params = [
    { name: 'text', value: '畫布備註' },
    { name: 'message_ids', value: [id] },
    { name: 'session_id', value: 'native-session' },
    { name: 'moves', value: [{ item_id: id, x: 0, y: -2 }] },
  ];
  const ask = await tool({ tool_description: '不要覆蓋參數', tool_params_display: params });
  expect(ask.detail).toBe('text：畫布備註\nmoves：[{"x":0,"y":-2}]');
  expect(params[3].value).toEqual([{ item_id: id, x: 0, y: -2 }]);
});

it('Claude shows only the visible parameters and returns the original input on allow', async () => {
  const input = { thread_id: ulid(), text: '完成', message_ids: [ulid()] };
  const ask = vi.fn<AgentContext['ask']>().mockResolvedValue('allow');
  const result = await claudePermission(ask)('mcp__sakkan__reply', input, {
    signal: new AbortController().signal,
    toolUseID: 'tool',
    requestId: 'req',
  });
  expect(ask.mock.calls[0][0].detail).toBe('{"text":"完成"}');
  expect(result).toMatchObject({ behavior: 'allow', updatedInput: input });
});
test('the shared permission path hides internal numbers in display fields without changing the option returned', async ({
  f,
}) => {
  const { id, session } = await conversation(f);
  const h = f.works.get(id);
  const wait = new PermissionWait(h, session.id, '');
  const choice = ulid();
  try {
    const result = wait.ask({
      kind: 'select',
      title: `選擇 ${session.id}`,
      detail: '對話：8ec62bb8-15a5-40d8-afbc-4c31158c4401',
      options: [{ id: choice, label: `回覆 ${choice}`, role: 'choice' }],
    });
    const [visible] = pendingPermissions(h);
    expect([visible.title, visible.detail, visible.options_json[0].label]).toEqual([
      '選擇 （內部編號）',
      '對話：[已遮蔽]',
      '回覆 （內部編號）',
    ]);
    answerPermission(h, visible.id, choice);
    expect(await result).toBe(choice);
  } finally {
    wait.close();
  }
});

test('two interrupted turns in one thread each get one explanation and their own retry', async ({ f }) => {
  const { id, agent, session, body } = await conversation(f);
  const h = f.works.get(id);
  const open = vi.fn(async () => {
    throw Error('recovery must not open an agent');
  });
  const runner = new AgentRunner(f.works, { ...adapters, pi: { ...adapters.pi, open } }, 'unused');
  try {
    for (let n = 0; n < 2; n++) {
      const input = await f.success('createMessage', { id }, { ...body, client_key: ulid() });
      expect(claimManagedMessage(h, `agent:${agent.id}`, session.id, input.message.id)).toBe(true);
      // Crash just after the explanatory reply commits, before the lease release commits.
      h.db.exec(
        `CREATE TEMP TRIGGER release_failure BEFORE UPDATE OF writer_mode ON sessions WHEN NEW.writer_mode='idle' BEGIN SELECT RAISE(ABORT,'fixture'); END`,
      );
      expect(() => runner.recover()).toThrow('fixture');
      h.db.exec('DROP TRIGGER release_failure');
      runner.recover();
      const rows = threadDetail(h, input.thread.id).messages;
      const notices = rows.filter((r) => r.message.author === 'Sakkan');
      expect(notices.map((r) => r.message.text)).toEqual(
        Array(n + 1).fill('這則留言沒有完成：Sakkan 重開時中斷了，已經做的部分可能已經生效，沒有自動重做。'),
      );
      expect(rows.filter((r) => r.can_retry)).toHaveLength(n + 1);
    }
    expect(open).not.toHaveBeenCalled();
  } finally {
    await runner.close();
  }
});
