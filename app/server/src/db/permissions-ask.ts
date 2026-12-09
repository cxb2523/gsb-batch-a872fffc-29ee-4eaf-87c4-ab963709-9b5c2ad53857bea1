import { monotonicFactory } from 'ulid';
import { permissionRequestSchema, type AskRequest, type PermissionInput, type PermissionRequest } from '@sakkan/shared';
import type { WorkHandle } from '../works/catalog.js';
import { fail } from '../works/paths.js';
import { mutation, type Notify } from './events.js';
import { threadSummaries } from './discussion.js';
import { decode, insert, now, update } from './records.js';

const nextId = monotonicFactory();
const hidden = '[已遮蔽]';
const secretName = /key|token|secret|pass|auth/i;
export const isSecretQueryName = (decodedName: string) =>
  /token|key|secret|sig|auth|password|credential|x-amz-/i.test(decodedName);
// A quoted value may contain whitespace or escapes; also cover a truncated closing quote.
const value = String.raw`(?:"(?:\\.|[^"\\])*(?:"|$)|'(?:\\.|[^'\\])*(?:'|$)|(?:\\.|[^\\\s"';&|])+)`;
const assignment = new RegExp(
  String.raw`(?<![\w?&.-])((?=[\w-]*(?:key|token|secret|pass|auth))[a-z_][\w-]*\s*=\s*)${value}`,
  'gi',
);
const flagName = String.raw`--[\w-]*(?:pass(?:word|wd)?|token|api[-_]?key|secret|credential|auth)[\w-]*`;
const flag = new RegExp(String.raw`(${flagName}(?:\s*=\s*|\s+))${value}`, 'gi');
const standaloneFlag = new RegExp(`^(?:${flagName}|Bearer|Authorization:?)$`, 'i');
// Keep the rest of a shell command when the header has an outer quote. For
// unfamiliar authentication schemes without that boundary, hide the whole line.
const quotedHeader = /(["'])(\b(?:proxy-)?authorization[ \t]*[:=：][ \t]*)(?:\\.|(?!\1)[^\\\r\n])*(?:\1|$)/gi;
const authorization = new RegExp(
  String.raw`(\b(?:proxy-)?authorization\b["']?(?:[ \t]*[:=：][ \t]*|[ \t]+))(?:\[已遮蔽\]|(?:bearer|basic)[ \t]+${value}|[^\r\n]+)`,
  'gi',
);
const bearer = new RegExp(String.raw`(\bbearer[ \t]+)${value}`, 'gi');

function maskOpaque(word: string) {
  const chars = word.replace(/=+$/, '');
  const mixed = /[a-z]/.test(chars) && /[A-Z]/.test(chars);
  const alphabet = new Set(chars).size;
  if (
    /^[\da-f]{32,}$/i.test(chars) ||
    /^\d{32,}$/.test(chars) ||
    ((mixed || (/\d/.test(chars) && /[a-z]/i.test(chars)) || /[+/]/.test(chars)) && alphabet >= 10) ||
    (!/[-_/]/.test(chars) && alphabet >= 16)
  )
    return hidden;
  return word;
}
function maskText(text: string) {
  return (
    text
      .replace(/(\b[a-z][\w+.-]*:\/\/)[^\s/?#"'@]*:[^\s/?#"']*@/gi, `$1${hidden}@`)
      .replace(/([?&])([^\s?&#="']+)=([^\s&#"']*)/g, (match, sep, name: string) => {
        let key = name;
        try {
          key = decodeURIComponent(key);
        } catch {
          /* Unescaped query text. */
        }
        return isSecretQueryName(key) ? `${sep}${name}=${hidden}` : match;
      })
      .replace(quotedHeader, `$1$2${hidden}$1`)
      .replace(authorization, `$1${hidden}`)
      .replace(bearer, `$1${hidden}`)
      .replace(flag, `$1${hidden}`)
      .replace(assignment, `$1${hidden}`)
      // Tool display parameters can also be passed one per line as `name：value`.
      .replace(/^(\s*([\w-]+)[：:][ \t]*)[^\r\n]+/gim, (match, prefix, name) =>
        secretName.test(name) || /credential/i.test(name) ? `${prefix}${hidden}` : match,
      )
      // Named values must be handled first: a long environment variable or flag
      // name could itself look opaque. Preserve ordinary URL/path components.
      .replace(/(?<![\w/])[a-z\d+/]{30,}={1,2}(?![\w/=])|(?<![\w/])[a-z\d/]+\+[a-z\d+/]+/gi, (word) =>
        word.length >= 32 ? maskOpaque(word) : word,
      )
      .replace(/[a-z\d+_-]{32,}/gi, maskOpaque)
  );
}
function maskJson(value: unknown): unknown {
  if (typeof value === 'string') return maskText(value);
  if (Array.isArray(value))
    return value.map((v, i) =>
      i && typeof value[i - 1] === 'string' && standaloneFlag.test(value[i - 1]) ? hidden : maskJson(v),
    );
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, v]) => [
      maskText(key),
      secretName.test(key) || /credential/i.test(key) ? hidden : maskJson(v),
    ]),
  );
}

// All four adapters persist and broadcast permissions through this boundary. Adapters
// that shorten a display string must also call this BEFORE shortening it.
export function redactPermissionText(text: string): string {
  const trimmed = text.trimStart();
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    try {
      // Serialize the sanitized structure, even if the parsed value looks safe:
      // JSON.parse discards earlier duplicate keys that can still contain secrets in text.
      return JSON.stringify(maskJson(JSON.parse(text)));
    } catch {
      // For clipped JSON (including partial quoted/escaped values) there is no
      // reliable boundary at which to stop redacting a field. Omit the detail.
      if (/^\s*(?:\{\s*"|\[\s*[\[{"])/.test(text)) return hidden;
    }
  }
  return maskText(text);
}
function publish(
  h: WorkHandle,
  send: Notify,
  type: 'permission.created' | 'permission.updated',
  payload: PermissionRequest,
) {
  send({ type, payload });
  const thread = h.db.prepare('SELECT id FROM threads WHERE session_id=?').get(payload.session_id);
  if (!thread) return;
  const threadId = String(thread.id);
  if (type === 'permission.created') update(h.db, 'threads', threadId, { hidden: false });
  send({ type: 'thread.updated', payload: threadSummaries(h, threadId)[0] });
}
function list(h: WorkHandle, clause: string, ...args: string[]) {
  return h.db
    .prepare(`SELECT * FROM permission_requests ${clause} ORDER BY created_at,id`)
    .all(...args)
    .map((row) => permissionRequestSchema.parse(decode(row)));
}
export const pendingPermissions = (h: WorkHandle) => list(h, "WHERE status='pending'");
export const sessionPermissions = (h: WorkHandle, session: string) => list(h, 'WHERE session_id=?', session);

const ephemeralInputValues = new Map<string, string>();
export function takePermissionInputValue(id: string): string | undefined {
  const value = ephemeralInputValues.get(id);
  ephemeralInputValues.delete(id);
  return value;
}
function sanitizeInput(input: PermissionInput): PermissionInput {
  return {
    ...input,
    ...(input.placeholder !== undefined ? { placeholder: redactPermissionText(input.placeholder) } : {}),
    ...(input.default_value !== undefined
      ? input.type === 'password'
        ? { default_value: undefined }
        : { default_value: redactPermissionText(input.default_value) }
      : {}),
  };
}
function validateInputValue(input: PermissionInput | null | undefined, value: string | undefined): string {
  if (typeof value !== 'string') fail(400, '請輸入內容');
  const spec = input ?? { type: 'text' as const };
  const isNumeric = spec.type === 'number' || spec.type === 'integer';
  const trimmed = value.trim();
  if (spec.required && (isNumeric ? trimmed.length === 0 : value.length === 0)) fail(400, '請輸入內容');
  if (isNumeric) {
    if (trimmed.length === 0) return '';
    const parsed = Number(trimmed);
    if (!Number.isFinite(parsed)) fail(400, '請輸入有效數字');
    if (spec.type === 'integer' && !Number.isInteger(parsed)) fail(400, '請輸入整數');
    if (spec.minimum !== undefined && parsed < spec.minimum) fail(400, `數值不能小於 ${spec.minimum}`);
    if (spec.maximum !== undefined && parsed > spec.maximum) fail(400, `數值不能大於 ${spec.maximum}`);
    return trimmed;
  }
  if (spec.min_length !== undefined && value.length < spec.min_length) fail(400, `至少需要 ${spec.min_length} 個字`);
  if (spec.max_length !== undefined && value.length > spec.max_length) fail(400, `最多只能 ${spec.max_length} 個字`);
  return value;
}

export function createPermission(
  h: WorkHandle,
  sessionId: string,
  request: AskRequest,
  afterCommit: (id: string) => void,
) {
  // IDs are returned verbatim to the provider. Require adapters with sensitive
  // wire IDs to map them to local choice IDs, rather than persisting or merging them.
  if ([...request.options.map((o) => o.id), request.default_option].some((id) => id && redactPermissionText(id) !== id))
    fail(400, '權限選項識別碼不適合保存');
  const row = permissionRequestSchema.parse({
    id: nextId(),
    session_id: sessionId,
    kind: request.kind,
    title: redactPermissionText(request.title),
    detail: redactPermissionText(request.detail),
    options_json: request.options.map(({ id, role, label }) => ({ id, role, label: redactPermissionText(label) })),
    input_json: request.input ? sanitizeInput(request.input) : null,
    default_option: request.default_option ?? null,
    status: 'pending',
    choice: null,
    created_at: now(),
    answered_at: null,
  });
  mutation(
    h,
    (send) => {
      insert(h.db, 'permission_requests', row);
      publish(h, send, 'permission.created', row);
    },
    () => afterCommit(row.id),
  );
}

function finish(
  h: WorkHandle,
  id: string,
  result: { status: 'answered'; choice: string } | { status: 'cancelled' | 'expired'; choice: null },
  inputValue?: string,
) {
  let deliverValue: string | undefined;
  try {
    return mutation(
      h,
      (send) => {
        const entry =
          h.db.prepare('SELECT * FROM permission_requests WHERE id=?').get(id) ?? fail(404, '找不到權限詢問');
        const row = permissionRequestSchema.parse(decode(entry));
        if (row.status !== 'pending') {
          if (result.status === 'answered') fail(409, '這個詢問已經結束');
          return row;
        }
        const selected =
          result.status === 'answered' ? row.options_json.find((option) => option.id === result.choice) : undefined;
        if (result.status === 'answered' && !selected) fail(400, '選項無效');
        if (result.status === 'answered' && row.kind === 'input' && selected?.role === 'allow') {
          deliverValue = validateInputValue(row.input_json, inputValue);
        }
        const changes = { ...result, answered_at: now() };
        update(h.db, 'permission_requests', id, changes);
        const updated = { ...row, ...changes };
        publish(h, send, 'permission.updated', updated);
        return updated;
      },
      () => {
        if (deliverValue !== undefined) ephemeralInputValues.set(id, deliverValue);
      },
    );
  } finally {
    ephemeralInputValues.delete(id);
  }
}
export const answerPermission = (h: WorkHandle, id: string, choice: string, value?: string) =>
  finish(h, id, { status: 'answered', choice }, value);
export const cancelPermission = (h: WorkHandle, id: string, status: 'cancelled' | 'expired') =>
  finish(h, id, { status, choice: null });
export function cancelOrphanPermissions(h: WorkHandle) {
  for (const request of pendingPermissions(h)) cancelPermission(h, request.id, 'cancelled');
}
