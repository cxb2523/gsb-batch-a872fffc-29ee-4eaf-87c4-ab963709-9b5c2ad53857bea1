import type { CanUseTool } from '@anthropic-ai/claude-agent-sdk';
import { MCP_SERVER_NAME } from '@sakkan/shared';
import { z } from 'zod';
import { redactPermissionText } from '../db/permissions-ask.js';
import type { AgentContext } from './adapter.js';
import { displayToolValue, permissionDisplayText } from './permission-display.js';

function action(name: string) {
  switch (name) {
    case 'Bash':
    case 'PowerShell':
      return '執行指令';
    case 'Write':
      return '寫入檔案';
    case 'Edit':
    case 'MultiEdit':
    case 'NotebookEdit':
      return '修改檔案';
    case 'Read':
      return '讀取檔案';
    case 'WebFetch':
      return '讀取網頁';
    case 'WebSearch':
      return '搜尋網路';
    default: {
      const mcp = /^mcp__(.+?)__(.+)$/.exec(name);
      if (!mcp) return `使用 ${name}`;
      return mcp[1] === MCP_SERVER_NAME ? `使用畫布工具 ${mcp[2]}` : `使用 ${mcp[1]} 的 ${mcp[2]}`;
    }
  }
}
function detail(name: string, input: Record<string, unknown>, blockedPath?: string) {
  const fields = ['command', 'file_path', 'notebook_path', 'path', 'url', 'query'];
  const first = [...fields.map((key) => input[key]), blockedPath].find(
    (value): value is string => typeof value === 'string' && !!value,
  );
  if (first) return permissionDisplayText(first);
  const json = name.startsWith(`mcp__${MCP_SERVER_NAME}__`) ? displayToolValue(input) : JSON.stringify(input);
  return Array.from(permissionDisplayText(json)).slice(0, 300).join('');
}
const cancelled = { behavior: 'deny', message: '這次詢問被取消了，使用者沒有回答' } as const;
const questionSchema = z
  .array(
    z.object({
      question: z.string().refine((text) => text.trim().length > 0),
      header: z.string().optional(),
      multiSelect: z.literal(false).optional(),
      options: z.array(z.object({ label: z.string().min(1), description: z.string().optional() })).min(1),
    }),
  )
  .min(1);

async function askQuestions(ask: AgentContext['ask'], input: Record<string, unknown>, signal: AbortSignal) {
  const parsed = questionSchema.safeParse(input.questions);
  if (!parsed.success || new Set(parsed.data.map((q) => q.question)).size !== parsed.data.length)
    return { behavior: 'deny', message: '這一題要在終端回答' } as const;
  const answers = new Map<string, string>();
  for (const q of parsed.data) {
    if (signal.aborted) return cancelled;
    const options = q.options.map(({ label }, i) => ({
      id: String(i),
      role: 'choice' as const,
      label: redactPermissionText(label),
    }));
    const choice = await ask({
      kind: 'select',
      title: redactPermissionText(`Claude Code 想問你：${q.header || q.question}`),
      detail: redactPermissionText(
        [q.question, ...q.options.flatMap((o) => (o.description ? [`${o.label}：${o.description}`] : []))].join('\n'),
      ),
      options,
      signal,
    });
    const index = options.findIndex((o) => o.id === choice);
    if (index < 0 || signal.aborted) return cancelled;
    answers.set(q.question, q.options[index].label);
  }
  return {
    behavior: 'allow',
    updatedInput: { ...input, answers: Object.fromEntries(answers) },
    decisionClassification: 'user_temporary',
  } as const;
}
export function claudePermission(ask: AgentContext['ask']): CanUseTool {
  return async (name, input, opts) => {
    if (name === 'AskUserQuestion') return askQuestions(ask, input, opts.signal);
    const persistent = opts.suggestions?.length && !opts.suppressAlwaysAllowRule ? opts.suggestions : undefined;
    const options: Parameters<typeof ask>[0]['options'] = [{ id: 'allow', label: '允許', role: 'allow' }];
    if (persistent) options.push({ id: 'always', label: '以後都允許', role: 'always' });
    options.push({ id: 'deny', label: '拒絕', role: 'deny' });
    const choice = await ask({
      kind: 'tool',
      title: redactPermissionText(`Claude Code 想要${action(name)}`),
      detail: detail(name, input, opts.blockedPath),
      options,
      ...(opts.defaultToNo ? { default_option: 'deny' } : {}),
      signal: opts.signal,
    });
    if (choice === 'allow') return { behavior: 'allow', updatedInput: input, decisionClassification: 'user_temporary' };
    if (choice === 'always' && persistent)
      return {
        behavior: 'allow',
        updatedInput: input,
        updatedPermissions: persistent,
        decisionClassification: 'user_permanent',
      };
    if (choice === 'deny')
      return { behavior: 'deny', message: '使用者拒絕了這一步', decisionClassification: 'user_reject' };
    return cancelled;
  };
}
