import { MCP_SERVER_NAME, type AskRequest, type PermissionInput } from '@sakkan/shared';
import type { AgentContext } from './adapter.js';
import { isObject, UnsupportedRequest, type Params } from './codex-rpc.js';
import { canvasIdField, displayToolValue, permissionDisplayText } from './permission-display.js';

type Ask = AgentContext['ask'];
const options: AskRequest['options'] = [
  { id: 'accept', label: '允許一次', role: 'allow' },
  { id: 'acceptForSession', label: '這個 session 都允許', role: 'always' },
  { id: 'decline', label: '拒絕', role: 'deny' },
];
const confirm = options.filter((o) => o.id !== 'acceptForSession');
const describe = (...parts: unknown[]) => parts.filter((s) => typeof s === 'string' && s).join('\n');
const cancelled = { action: 'cancel', content: null, _meta: null };
type Question = {
  id: string;
  header: string;
  question: string;
  isSecret: boolean;
  options?: { label: string; description: string }[] | null;
};
type Field = {
  type: string;
  title?: string;
  description?: string;
  format?: string;
  writeOnly?: boolean;
  enum?: string[];
  enumNames?: string[];
  oneOf?: { const: string; title: string }[];
  minimum?: number;
  maximum?: number;
  minLength?: number;
  maxLength?: number;
  default?: string | number | boolean;
};

const inputOptions: AskRequest['options'] = [
  { id: 'submit', label: '送出', role: 'allow' },
  { id: 'cancel', label: '取消', role: 'deny' },
];
const secretFieldKey = /pass(?:word|wd)?|secret|token|api[-_]?key|credential/i;

function promptInput(ask: Ask, title: string, detail: string, input: PermissionInput) {
  return ask({ kind: 'input', title, detail, input, options: inputOptions, default_option: 'cancel' });
}

async function select(ask: Ask, title: string, detail: string, labels: string[]) {
  const choices = labels.map((label, i) => ({ id: String(i), label, role: 'choice' as const }));
  const answer = await ask({ kind: 'select', title, detail, options: choices });
  return choices.findIndex((o) => o.id === answer);
}
async function userInput(questions: Question[], ask: Ask) {
  const answers: [string, { answers: string[] }][] = [];
  for (const q of questions) {
    if (q.isSecret || !q.options?.length) {
      const detail = describe(
        q.question,
        ...(q.options?.map((o) => (o.description ? `${o.label}：${o.description}` : o.label)) ?? []),
      );
      const value = await promptInput(ask, `Codex 想問你：${q.header}`, detail, {
        type: q.isSecret ? 'password' : 'text',
        required: true,
      });
      if (value === null) return { answers: {} };
      answers.push([q.id, { answers: [value] }]);
      continue;
    }
    const i = await select(
      ask,
      `Codex 想問你：${q.header}`,
      describe(q.question, ...q.options.map((o) => o.description && `${o.label}：${o.description}`)),
      q.options.map((o) => o.label),
    );
    if (i < 0) return { answers: {} };
    answers.push([q.id, { answers: [q.options[i].label] }]);
  }
  return { answers: Object.fromEntries(answers) };
}
function shortValue(value: unknown) {
  const text = typeof value === 'string' ? value : JSON.stringify(value);
  const chars = Array.from(text.replace(/[\r\n\u2028\u2029]+/g, ' ↵ '));
  return chars.length > 200 ? chars.slice(0, 199).join('') + '…' : chars.join('');
}
function displayParams(display: unknown, sakkan: boolean) {
  if (typeof display === 'string') {
    const visible = sakkan
      ? display
          .split('\n')
          .filter((line) => !canvasIdField(line.split(/[：:=]/, 1)[0]))
          .join('\n')
      : display;
    return visible.trim() ? shortValue(sakkan ? permissionDisplayText(visible) : visible) : '';
  }
  if (!Array.isArray(display)) return '';
  const lines: string[] = [];
  for (const param of display) {
    if (!isObject(param) || !Object.hasOwn(param, 'value')) continue;
    if (sakkan && (canvasIdField(param.name) || canvasIdField(param.display_name))) continue;
    const label = [param.display_name, param.name].find((v): v is string => typeof v === 'string' && !!v.trim());
    if (!label) continue;
    const text = sakkan ? permissionDisplayText(displayToolValue(param.value)) : param.value;
    lines.push(`${shortValue(label)}：${shortValue(text)}`);
  }
  return lines.join('\n');
}
// rust-v0.144.5: core/src/mcp_tool_call.rs (build_mcp_tool_approval_elicitation_meta,
// parse_mcp_tool_approval_elicitation_response). Only return a scope offered by this request.
async function mcpToolApproval(p: Params, meta: Params, ask: Ask) {
  const [once, session, deny] = options;
  const choices = [once];
  const scopes = Array.isArray(meta.persist) ? meta.persist : [meta.persist];
  if (scopes.includes('session')) choices.push(session);
  if (scopes.includes('always'))
    choices.push({ id: 'acceptAlways', label: '永遠允許（會寫進 Codex 設定）', role: 'always' });
  choices.push(deny);
  const sakkan = p.serverName === MCP_SERVER_NAME;
  const server = sakkan ? 'Sakkan' : p.serverName;
  const message = typeof p.message === 'string' ? p.message : '';
  const usable = (name: unknown): name is string => typeof name === 'string' && !!name.trim();
  const name = [meta.tool_name, /\bto run tool "([^"]+)"\?$/u.exec(message)?.[1]].find(usable);
  const label = usable(meta.tool_title) ? meta.tool_title : name;
  const tool = name ?? label;
  const fallback = sakkan
    ? describe(tool ? `要使用 Sakkan 的 ${tool} 工具` : '要使用 Sakkan 的工具', meta.tool_description)
    : message;
  const answer = await ask({
    kind: 'tool',
    title: `Codex 想用 ${server} 的 ${label ?? '工具'}`,
    detail: displayParams(meta.tool_params_display, sakkan) || fallback,
    options: choices,
    default_option: deny.id,
  });
  if (answer === deny.id) return { ...cancelled, action: 'decline' };
  if (!choices.some((o) => o.id === answer)) return cancelled;
  const persist = answer === session.id ? 'session' : answer === 'acceptAlways' ? 'always' : null;
  return { action: 'accept', content: {}, _meta: persist ? { persist } : null };
}
async function elicitation(p: Params, ask: Ask) {
  const schema = p.requestedSchema;
  if (
    p.mode === 'form' &&
    isObject(p._meta) &&
    p._meta.codex_approval_kind === 'mcp_tool_call' &&
    isObject(schema) &&
    schema.type === 'object' &&
    isObject(schema.properties) &&
    !Object.keys(schema.properties).length
  )
    return mcpToolApproval(p, p._meta, ask);
  const title = `Codex 的 ${p.serverName} 想問你`;
  const detail = describe(p.message, p.url);
  const answer = await ask({ kind: 'confirm', title, detail, options: confirm, default_option: 'decline' });
  if (answer !== 'accept') return answer === 'decline' ? { ...cancelled, action: 'decline' } : cancelled;
  if (p.mode === 'url') return { ...cancelled, action: 'accept' };
  if (p.mode !== 'form') return cancelled;
  const form = schema as { type?: string; properties?: Record<string, Field>; required?: string[] } | undefined;
  if (form?.type !== 'object' || !form.properties) return cancelled;
  const requiredFields = new Set(Array.isArray(form.required) ? form.required : []);
  const fields: [string, string | number | boolean][] = [];
  for (const [key, f] of Object.entries(form.properties)) {
    const fieldTitle = `${title}：${f.title ?? key}`;
    const fieldDetail = describe(p.message, f.description);
    const values =
      f.type === 'boolean' ? [true, false] : f.type === 'string' && (f.enum ?? f.oneOf?.map((o) => o.const));
    if (values && values.length) {
      const labels =
        f.type === 'boolean' ? ['是', '否'] : (f.enumNames ?? f.oneOf?.map((o) => o.title) ?? values.map(String));
      const i = await select(ask, fieldTitle, fieldDetail, labels);
      if (i < 0 || i >= values.length) return cancelled;
      fields.push([key, values[i]]);
      continue;
    }
    const isRequired = requiredFields.has(key);
    const placeholder = typeof f.description === 'string' ? f.description.slice(0, 200) : undefined;
    if (f.type === 'string') {
      const isSecret = f.format === 'password' || f.writeOnly === true || secretFieldKey.test(key);
      const value = await promptInput(ask, fieldTitle, fieldDetail, {
        type: isSecret ? 'password' : 'text',
        ...(placeholder ? { placeholder } : {}),
        ...(isRequired ? { required: true } : {}),
        ...(!isSecret && typeof f.default === 'string' ? { default_value: f.default } : {}),
        ...(typeof f.minLength === 'number' && Number.isInteger(f.minLength) && f.minLength >= 0
          ? { min_length: f.minLength }
          : {}),
        ...(typeof f.maxLength === 'number' && Number.isInteger(f.maxLength) && f.maxLength > 0
          ? { max_length: f.maxLength }
          : {}),
      });
      if (value === null) return cancelled;
      if (value !== '' || isRequired) fields.push([key, value]);
      continue;
    }
    if (f.type === 'number' || f.type === 'integer') {
      const value = await promptInput(ask, fieldTitle, fieldDetail, {
        type: f.type,
        ...(placeholder ? { placeholder } : {}),
        ...(isRequired ? { required: true } : {}),
        ...(typeof f.default === 'number' && Number.isFinite(f.default) ? { default_value: String(f.default) } : {}),
        ...(typeof f.minimum === 'number' && Number.isFinite(f.minimum) ? { minimum: f.minimum } : {}),
        ...(typeof f.maximum === 'number' && Number.isFinite(f.maximum) ? { maximum: f.maximum } : {}),
      });
      if (value === null) return cancelled;
      const trimmed = value.trim();
      if (!trimmed) {
        if (isRequired) return cancelled;
        continue;
      }
      const parsed = Number(trimmed);
      if (!Number.isFinite(parsed) || (f.type === 'integer' && !Number.isInteger(parsed))) return cancelled;
      if ((f.minimum !== undefined && parsed < f.minimum) || (f.maximum !== undefined && parsed > f.maximum))
        return cancelled;
      fields.push([key, parsed]);
      continue;
    }
    return cancelled;
  }
  return { action: 'accept', content: Object.fromEntries(fields), _meta: null };
}
export async function codexPermission(method: string, p: Params, itemDetail: string | undefined, ask: Ask) {
  if (method === 'item/tool/requestUserInput') return userInput(p.questions as Question[], ask);
  if (method === 'mcpServer/elicitation/request') return elicitation(p, ask);
  const profile = p.permissions as { network?: object | null; fileSystem?: object | null } | undefined;
  let title: string;
  let detail: string;
  switch (method) {
    case 'item/commandExecution/requestApproval':
      title = 'Codex 想要執行指令';
      detail = describe(
        p.command ?? itemDetail,
        p.cwd,
        p.reason,
        p.networkApprovalContext && JSON.stringify(p.networkApprovalContext),
      );
      break;
    case 'item/fileChange/requestApproval':
      title = 'Codex 想要修改檔案';
      detail = describe(itemDetail, p.grantRoot, p.reason);
      break;
    case 'item/permissions/requestApproval':
      title = 'Codex 想要取得額外權限';
      detail = describe(JSON.stringify(profile), p.cwd, p.reason);
      break;
    default:
      throw new UnsupportedRequest();
  }
  const selected = await ask({ kind: 'tool', title, detail, options, default_option: 'decline' });
  const decision = options.some((o) => o.id === selected) ? selected : 'cancel';
  if (method !== 'item/permissions/requestApproval') return { decision };
  // Unlike command/file approvals, this method has no decision or cancel field.
  // Echo exactly the requested non-null grants on acceptance; otherwise grant nothing.
  const grants = {
    ...(profile?.fileSystem && { fileSystem: profile.fileSystem }),
    ...(profile?.network && { network: profile.network }),
  };
  return {
    permissions: decision === 'accept' || decision === 'acceptForSession' ? grants : {},
    scope: decision === 'acceptForSession' ? 'session' : 'turn',
  };
}
