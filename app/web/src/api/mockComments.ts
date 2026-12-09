import {
  AGENT_INFO,
  defaultModelChoice,
  type ModelChoice,
  type ModelCatalog,
  DEFAULT_SESSION_TITLE as newSessionTitle,
  MESSAGE_PREVIEW_LENGTH,
  itemToWorld,
  worldToItem,
  type Item,
  type PermissionRequest,
  rest,
  type Agent,
  type CanvasEvent,
  type Endpoint,
  type Message,
  type RequestOf,
  type ResponseOf,
  type Session,
  type Thread,
  type ThreadSummary,
} from '@sakkan/shared';
import { uid } from './fixtures';
const stamp = () => new Date().toISOString();
type Detail = ResponseOf<'getThread'>;
type Emit = (e: CanvasEvent) => void;
type StoreScreenshot = (url: string) => Promise<string>;
type InputSelection = RequestOf<'createMessage'>['body']['selections'][number];
type LookupItem = (itemId: string) => Item | undefined;
type HistoryLabel = Pick<
  ResponseOf<'createMessage'>['selections'][number],
  'item_id' | 'item_title' | 'version_id' | 'version_num' | 'norm_rect_json'
>;
const posted = new Map<string, ResponseOf<'createMessage'>>();
const modelCatalogs = new Map<string, ModelCatalog>();
export const agents: Agent[] = [];
const sessions: Session[] = [],
  details: Detail[] = [];
function seedAsks(detail: Detail) {
  const options = [
    { id: 'allow', label: '允許', role: 'allow' as const },
    { id: 'always', label: '以後都允許', role: 'always' as const },
    { id: 'deny', label: '拒絕', role: 'deny' as const },
  ];
  for (let index = 0; index < 2; index++) {
    const request: PermissionRequest = {
      id: uid(),
      session_id: detail.thread.session_id,
      kind: 'tool',
      title: 'Claude Code 想要執行指令',
      detail: index === 0 ? 'npm test' : 'git status --short',
      options_json: options,
      default_option: 'deny',
      status: 'pending',
      choice: null,
      created_at: new Date(Date.now() + index).toISOString(),
      answered_at: null,
    };
    detail.permissions.push(request);
  }
}
function addAgent(work_id: string, kind: Agent['kind'], name: string) {
  const a: Agent = {
    id: uid(),
    work_id,
    kind,
    name,
    model: null,
    permission: 'edit',
    avatar_blob: null,
    created_at: stamp(),
  };
  agents.push(a);
  return a;
}
function addSession(agent_id: string, title = newSessionTitle, choice?: Partial<ModelChoice>) {
  const s: Session = {
    ...defaultModelChoice,
    ...choice,
    id: uid(),
    agent_id,
    title,
    native_session_id: null,
    lease_id: null,
    writer_mode: 'idle',
    created_at: stamp(),
    updated_at: stamp(),
  };
  sessions.push(s);
  return s;
}
function addThread(work_id: string, session_id: string, anchor_x: number, anchor_y: number) {
  const thread: Thread = {
    id: uid(),
    work_id,
    session_id,
    anchor_x,
    anchor_y,
    anchor_item_id: null,
    anchor_u: null,
    anchor_v: null,
    unread: false,
    hidden: false,
    created_at: stamp(),
    updated_at: stamp(),
  };
  const detail: Detail = { thread, messages: [], archived_items: [], permissions: [] };
  details.push(detail);
  return detail;
}
function userMessage(thread_id: string, text: string): Message {
  return {
    id: uid(),
    thread_id,
    role: 'user',
    author: null,
    status: 'queued',
    claimed_at: null,
    text,
    created_at: stamp(),
  };
}
function reply(d: Detail, text: string) {
  const m: Message = {
    id: uid(),
    thread_id: d.thread.id,
    role: 'agent',
    status: null,
    claimed_at: null,
    author: null,
    text,
    created_at: stamp(),
  };
  d.messages.push({ message: m, selections: [] });
  d.thread.unread = true;
  d.thread.hidden = false;
  return m;
}
function seedModelCatalog(id: string) {
  const agent = addAgent(id, 'pi', 'pi · 美術審閱與背景光色研究');
  const efforts = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'];
  const models = Array.from({ length: 48 }, (_, i) => ({
    id: i === 0 ? 'agent-plan/doubao-seed-2.1-pro' : `catalog/model-${i + 1}`,
    name: i === 0 ? '遠山光影與繁複材質研究・超長顯示名稱模型' : `美術審閱模型 ${String(i + 1).padStart(2, '0')}`,
    detail: i === 0 ? '提供者說明・用於顯示下拉選單中的長文字' : '展示提供者',
    efforts,
  }));
  addSession(agent.id, '立繪草稿的色彩與輪廓檢查', { model: models[0].id, effort: 'off' });
  modelCatalogs.set(agent.id, { models, current: { model: models[1].id, effort: 'medium' } });
}
export function seedComments(id: string, fixture: string | null, item_id?: string, version_id?: string | null) {
  if (fixture === 'models') return seedModelCatalog(id);
  if (fixture === 'groups' || fixture === 'groups-agent') {
    const agent = addAgent(id, 'claude-code', AGENT_INFO['claude-code'].name);
    addSession(agent.id, '構圖檢查');
    return;
  }
  if (!['threads', '500', 'six', 'asking'].includes(fixture ?? '')) return;
  const a = addAgent(id, 'claude-code', AGENT_INFO['claude-code'].name),
    b = addAgent(id, 'pi', AGENT_INFO.pi.name);
  for (let i = 0; i < (fixture === '500' ? 20 : 3); i++) {
    const s = addSession(i % 2 ? b.id : a.id, ['山稜色稿', '配色檢查', '立繪草稿'][i % 3]);
    if (fixture === 'six') continue;
    const d = addThread(id, s.id, 405 + (i % 3) * 291, 122 + Math.floor(i / 3) * 86),
      m = userMessage(d.thread.id, '請看看山稜和天空的交界。');
    const r = { x: 190, y: 166, w: 120, h: 65 };
    d.messages.push({
      message: m,
      selections: [
        {
          id: uid(),
          message_id: m.id,
          kind: 'area',
          item_title: item_id ? '山稜' : null,
          version_num: version_id ? 1 : null,
          item_id: item_id ?? null,
          version_id: version_id ?? null,
          world_rect_json: r,
          norm_rect_json: null,
          screenshot_blob: '0'.repeat(64),
          image_refs_json: [],
        },
      ],
    });
    if (m.role === 'user' && i % 3 !== 0) m.status = i % 3 === 1 ? 'claimed' : 'resolved';
    if (m.role === 'user' && m.status === 'claimed') {
      m.claimed_at = m.created_at;
      s.writer_mode = 'managed';
    }
    if (i % 3 === 2) reply(d, '可以保留遠山的冷色，讓近處輪廓更清楚。');
    if (fixture === 'asking' && i === 0) seedAsks(d);
  }
}
function summary(d: Detail, itemFor: LookupItem): ThreadSummary {
  const { role, text, created_at, status, claimed_at } = d.messages.at(-1)!.message;
  return {
    ...d.thread,
    ...anchorCoordinates(d.thread, itemFor),
    last_message: { role, created_at, text: Array.from(text).slice(0, MESSAGE_PREVIEW_LENGTH).join('') },
    last_user_message_at: d.messages.filter((m) => m.message.role === 'user').at(-1)!.message.created_at,
    agent_id: sessions.find((s) => s.id === d.thread.session_id)!.agent_id,
    state: d.permissions.some((request) => request.status === 'pending')
      ? 'asking'
      : role === 'agent'
        ? 'replied'
        : status === 'claimed'
          ? 'working'
          : status === 'skipped'
            ? 'skipped'
            : 'waiting',
    working_since: status === 'claimed' ? claimed_at : null,
  };
}
function anchorCoordinates(thread: Thread, itemFor: LookupItem) {
  const item = thread.anchor_item_id && itemFor(thread.anchor_item_id);
  if (!item || thread.anchor_u === null || thread.anchor_v === null) return {};
  const { x, y } = itemToWorld(item, { u: thread.anchor_u, v: thread.anchor_v });
  return { anchor_x: x, anchor_y: y };
}
function setAnchor(thread: Thread, itemFor: LookupItem, itemId: string | null | undefined) {
  const item = itemId && itemFor(itemId);
  const local = item && worldToItem(item, { x: thread.anchor_x, y: thread.anchor_y });
  Object.assign(thread, {
    anchor_item_id: local ? item.id : null,
    anchor_u: local ? local.u : null,
    anchor_v: local ? local.v : null,
  });
}
export function commentSnapshot(id: string, itemFor: LookupItem) {
  const own = agents.filter((a) => a.work_id === id);
  return {
    agents: own,
    sessions: sessions.filter((s) => own.some((a) => a.id === s.agent_id)),
    threads: details.filter((d) => d.thread.work_id === id).map((d) => summary(d, itemFor)),
    permissions: details.filter((d) => d.thread.work_id === id).flatMap((d) => d.permissions),
  };
}
function notify(d: Detail, s: Session, m: Message, emit: Emit, itemFor: LookupItem) {
  s.updated_at = stamp();
  d.thread.updated_at = s.updated_at;
  emit({ seq: 0, type: 'session.updated', payload: s });
  emit({ seq: 0, type: 'thread.updated', payload: summary(d, itemFor) });
  emit({ seq: 0, type: 'message.created', payload: m });
}
function simulateAgent(d: Detail, s: Session, m: Message, emit: Emit, itemFor: LookupItem) {
  if (m.role !== 'user' || agents.find((a) => a.id === s.agent_id)?.kind === 'external') return;
  setTimeout(() => {
    if (s.writer_mode === 'attached') return;
    s.writer_mode = 'managed';
    emit({ seq: 0, type: 'session.updated', payload: s });
    emit({ seq: 0, type: 'agent.status', payload: { agent_id: s.agent_id, state: 'working' } });
    m.status = 'claimed';
    m.claimed_at = stamp();
    emit({ seq: 0, type: 'message.status', payload: { id: m.id, status: 'claimed' } });
  }, 1200);
  setTimeout(() => {
    if (s.writer_mode === 'attached') return;
    s.writer_mode = 'idle';
    emit({ seq: 0, type: 'agent.status', payload: { agent_id: s.agent_id, state: 'idle' } });
    m.status = 'resolved';
    notify(d, s, reply(d, '收到，我會依這則留言調整。'), emit, itemFor);
  }, 3200);
}
export async function commentDispatch(
  key: Endpoint,
  input: unknown,
  id: string,
  emit: Emit,
  store: StoreScreenshot,
  label: (s: InputSelection) => HistoryLabel,
  itemFor: LookupItem,
) {
  switch (key) {
    case 'answerPermission': {
      const { params, body } = rest.answerPermission.request.parse(input);
      const request = details.flatMap((detail) => detail.permissions).find((row) => row.id === params.request_id);
      if (!request || request.status !== 'pending') throw new Error('這個詢問已經結束');
      request.status = 'answered';
      request.choice = body.option_id;
      request.answered_at = stamp();
      emit({ seq: 0, type: 'permission.updated', payload: request });
      const owner = details.find((detail) => detail.permissions.includes(request));
      if (owner) emit({ seq: 0, type: 'thread.updated', payload: summary(owner, itemFor) });
      return request;
    }
    case 'externalPrompt': {
      const existing = agents.find((a) => a.work_id === id && a.kind === 'external' && !a.external_connected_at);
      const agent = existing ?? addAgent(id, 'external', AGENT_INFO.external.name);
      if (!existing) emit({ seq: 0, type: 'agent.updated', payload: agent });
      return {
        agent,
        prompt: `Sakkan 是我用來和 agent 一起審閱美術作品的本機畫布。\nStreamable HTTP：http://127.0.0.1:8800/mcp/works/${id}/agents/${agent.id}\nAuthorization: Bearer <展示模式>\n接上後先呼叫 sakkan_info，用 get_feedback（claim: true）拿我的留言。`,
      };
    }
    case 'createAgent': {
      const { body } = rest.createAgent.request.parse(input);
      const existing = agents.find((a) => a.work_id === id && a.kind === body.kind);
      if (existing) return existing;
      const a = addAgent(id, body.kind, body.name);
      emit({ seq: 0, type: 'agent.updated', payload: a });
      return a;
    }
    case 'handoff': {
      const { params } = rest.handoff.request.parse(input);
      const s = sessions.find((s) => s.id === params.session_id)!;
      const info = AGENT_INFO[agents.find((agent) => agent.id === s.agent_id)!.kind];
      if (!info.canHandoff) throw Error(`${info.name} 還不能交給終端`);
      if (s.writer_mode === 'managed') throw Error('做完這一則再交');
      s.writer_mode = 'attached';
      emit({ seq: 0, type: 'session.updated', payload: s });
      return { command: `claude --resume '${s.id}'` };
    }
    case 'getAgentModels': {
      const { params } = rest.getAgentModels.request.parse(input);
      const catalog = modelCatalogs.get(params.agent_id);
      if (!catalog || !agents.some((agent) => agent.id === params.agent_id && agent.work_id === id))
        throw Error('展示模式無法向 agent 詢問模型');
      return catalog;
    }
    case 'patchSessionModel': {
      const { params, body } = rest.patchSessionModel.request.parse(input);
      const s = sessions.find((s) => s.id === params.session_id)!;
      Object.assign(s, body);
      emit({ seq: 0, type: 'session.updated', payload: s });
      return s;
    }
    case 'createSession': {
      const { params, body } = rest.createSession.request.parse(input);
      const s = addSession(params.agent_id, newSessionTitle, body);
      emit({ seq: 0, type: 'session.updated', payload: s });
      return s;
    }
    case 'getThread': {
      const d = details.find((d) => d.thread.id === rest.getThread.request.parse(input).params.thread_id);
      if (!d) return;
      const ids = new Set(d.messages.flatMap((m) => m.selections).map((m) => m.item_id));
      const archived_items = [...ids].flatMap((id) => {
        const item = id && itemFor(id);
        if (!item || !item.archived_at) return [];
        const { x, y, w, h, rotation } = item;
        return [{ id: item.id, x, y, w, h, rotation }];
      });
      return { ...d, thread: { ...d.thread, ...anchorCoordinates(d.thread, itemFor) }, archived_items };
    }
    case 'patchThread': {
      const { params, body } = rest.patchThread.request.parse(input);
      const d = details.find((d) => d.thread.id === params.thread_id)!;
      const { seen_reply_id, ...changes } = body;
      if (
        changes.unread === false &&
        (!seen_reply_id || d.messages.filter((m) => m.message.role === 'agent').at(-1)?.message.id !== seen_reply_id)
      )
        delete changes.unread;
      Object.assign(d.thread, anchorCoordinates(d.thread, itemFor), changes, { updated_at: stamp() });
      if (body.anchor_x !== undefined || body.anchor_y !== undefined)
        setAnchor(d.thread, itemFor, d.thread.anchor_item_id);
      emit({ seq: 0, type: 'thread.updated', payload: summary(d, itemFor) });
      return d.thread;
    }
    case 'createMessage': {
      const { body } = rest.createMessage.request.parse(input),
        s = sessions.find((s) => s.id === body.session_id)!;
      const key = `${id}:${body.client_key}`;
      const previous = posted.get(key);
      if (previous) return previous;
      const d = details.find((d) => d.thread.session_id === s.id) ?? addThread(id, s.id, body.anchor_x, body.anchor_y);
      const message = userMessage(d.thread.id, body.text);
      if (!d.messages.length && s.title === newSessionTitle) s.title = Array.from(body.text).slice(0, 16).join('');
      const selections = await Promise.all(
        body.selections.map(async (sel) => ({
          kind: sel.kind,
          world_rect_json: sel.world_rect_json,
          id: uid(),
          message_id: message.id,
          ...label(sel),
          context_json: sel.context ?? null,
          image_refs_json: [],
          screenshot_blob: await store(sel.screenshot),
        })),
      );
      d.messages.push({ message, selections });
      Object.assign(d.thread, { anchor_x: body.anchor_x, anchor_y: body.anchor_y, unread: false, hidden: false });
      setAnchor(d.thread, itemFor, body.anchor_item_id);
      notify(d, s, message, emit, itemFor);
      simulateAgent(d, s, message, emit, itemFor);
      const response = { message, selections, thread: d.thread };
      posted.set(key, response);
      return response;
    }
  }
}
