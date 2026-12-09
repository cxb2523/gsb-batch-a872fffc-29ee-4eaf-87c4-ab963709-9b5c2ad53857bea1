// A stdio peer, deliberately not a wrapper around Codex. Never runs a shell or makes network calls.
import { createInterface } from 'node:readline';
const cfg = JSON.parse(process.argv[2]);
if (process.argv[3] !== 'app-server') throw Error('expected app-server');
const send = (packet) => process.stdout.write(JSON.stringify(packet) + '\n');
const reply = (id, result) => send({ id, result });
const fail = (id, code, message) => send({ id, error: { code, message } });
const notify = (method, params) => send({ method, params });
const audit = [];
let threadId,
  turnId,
  next = 0;
const methodFor = {
  command: 'item/commandExecution/requestApproval',
  files: 'item/fileChange/requestApproval',
  profile: 'item/permissions/requestApproval',
  questions: 'item/tool/requestUserInput',
  mcp: 'mcpServer/elicitation/request',
  mcpTool: 'mcpServer/elicitation/request',
  unknown: 'unknown/request',
};
const permissions = { network: null, fileSystem: { read: null, write: ['art.png'] } };
function ask(which) {
  const itemId = `item-${which}`;
  const profile = { permissions, cwd: process.cwd(), reason: '存圖' };
  const questions = cfg.questions ?? [
    {
      id: 'tone',
      header: '筆刷',
      question: '哪一款？',
      isSecret: false,
      options: [
        { label: '藍色', description: '冷色' },
        { label: '紅色', description: '暖色' },
      ],
    },
  ];
  const change = { reason: '加入圖檔', grantRoot: null };
  const mcp = {
    serverName: 'sakkan',
    mode: 'form',
    message: '允許 add_note 加入備註？',
    requestedSchema: {
      type: 'object',
      properties: cfg.formFields ?? {},
      ...(cfg.formRequired ? { required: cfg.formRequired } : {}),
    },
  };
  const input = {
    command: { command: 'echo codex-check', cwd: process.cwd() },
    profile,
    files: change,
    questions: { questions },
    mcp,
    mcpTool: {
      ...mcp,
      message: 'Allow the sakkan MCP server to run tool "add_note"?',
      _meta: {
        codex_approval_kind: 'mcp_tool_call',
        persist: cfg.persist,
        ...(cfg.showToolTitle && { tool_title: '新增備註' }),
        tool_params_display: cfg.displayParams,
        tool_params: { opaque: 'private-fixture-argument' },
      },
    },
    unknown: {},
  }[which];
  if (which === 'files')
    notify('item/started', {
      threadId,
      turnId,
      item: { type: 'fileChange', id: itemId, changes: [{ path: 'art.png' }, { path: 'caption.txt' }] },
    });
  send({
    id: 'approval',
    method: methodFor[which],
    params: { threadId, turnId: which.startsWith('mcp') ? null : turnId, itemId, ...input },
  });
  if (cfg.revoked) notify('serverRequest/resolved', { threadId, requestId: 'approval' });
}
function finish(text, status = 'completed', error = null) {
  const item = { type: 'agentMessage', id: 'reply', text };
  if (status === 'completed') notify('item/completed', { threadId, turnId, item });
  notify('turn/completed', { threadId, turn: { id: turnId, items: cfg.includeItems ? [item] : [], status, error } });
}
function modelPage(cursor) {
  const model = cursor ? (cfg.secondModel ?? 'b') : 'a';
  const efforts = cursor ? (cfg.secondEfforts ?? ['low', 'medium', 'high']) : ['medium', 'high'];
  return {
    data: [
      {
        id: `row-${model}`,
        model,
        displayName: model.toUpperCase(),
        description: 'fixture',
        defaultReasoningEffort: 'medium',
        supportedReasoningEfforts: efforts.map((reasoningEffort) => ({ reasoningEffort })),
        isDefault: !cursor,
      },
    ],
    nextCursor: cursor ? null : 'second',
  };
}
createInterface({ input: process.stdin, crlfDelay: Infinity }).on('line', (line) => {
  const { id, method, params, result, error } = JSON.parse(line);
  if (!method) {
    if (id === 'approval') finish(JSON.stringify(result ?? error));
    return;
  }
  audit.push({ method, params });
  if (cfg.stall) return; // Keep stdin open without acknowledging, for virtual-clock deadline tests.
  if (cfg.auth === method) return fail(id, -32000, 'Authentication required (sensitive provider detail)');
  switch (method) {
    case 'initialize':
      return reply(id, { userAgent: 'codex fake', platformOs: process.platform });
    case 'initialized':
      return;
    case 'account/read':
      return reply(id, { account: null, requiresOpenaiAuth: false });
    case 'config/read':
      if (params.cwd !== process.cwd()) return fail(id, -32602, 'missing project cwd');
      return reply(id, { config: cfg.config ?? { model: 'b', model_reasoning_effort: 'high' } });
    case 'model/list':
      return reply(id, modelPage(params.cursor));
    case 'thread/start':
    case 'thread/resume':
    case 'thread/fork': {
      if (cfg.failMethod === method) return fail(id, cfg.failCode ?? -32000, cfg.failMessage ?? 'thread error');
      if (cfg.rejectFork && method === 'thread/fork') return fail(id, -32000, 'unknown last turn');
      threadId =
        method === 'thread/start' ? 'fresh' : method === 'thread/resume' || cfg.sameId ? params.threadId : 'copy';
      if (cfg.expectedToken !== null && process.env.SAKKAN_MCP_TOKEN !== (cfg.expectedToken ?? 'fake-canvas-value'))
        return fail(id, -32602, 'missing fixture credential');
      return reply(id, {
        thread: { id: threadId, turns: params.lastTurnId ? [{ id: params.lastTurnId }] : [] },
        model: cfg.threadModel ?? 'b',
        reasoningEffort: cfg.threadEffort ?? 'high',
        modelProvider: 'local-fixture',
      });
    }
    case 'turn/start': {
      turnId = `turn-${++next}`;
      const text = params.input[0].text;
      const started = () => reply(id, { turn: { id: turnId, status: 'inProgress', items: [] } });
      if (cfg.die) return process.exit(2);
      if (!cfg.early) started();
      const action = cfg.forceAsk ?? text;
      if (action in methodFor) ask(action);
      else if (text === 'audit') finish(JSON.stringify(audit));
      else if (text === 'fail')
        finish('', 'failed', { message: 'private provider detail', codexErrorInfo: cfg.turnError ?? 'unauthorized' });
      else if (text !== 'wait') {
        const item = (type, text, id) => ({ type, id, text });
        notify('item/completed', { threadId: 'foreign', turnId, item: item('agentMessage', 'foreign', 'foreign') });
        notify('item/completed', { threadId, turnId: 'old-turn', item: item('agentMessage', 'old', 'old') });
        notify('item/completed', { threadId, turnId, item: item('reasoning', 'hidden', 'r') });
        notify('item/completed', { threadId, turnId, item: item('mcpToolCall', 'ignore tool payload', 't') });
        notify('item/agentMessage/delta', { threadId, turnId, itemId: 'commentary', delta: '第一段' });
        notify('item/agentMessage/delta', { threadId, turnId, itemId: 'reply', delta: '部分草稿' });
        finish('第二段');
      }
      if (cfg.early) started();
      return;
    }
    case 'turn/interrupt':
      if (params.threadId !== threadId || params.turnId !== turnId) return fail(id, -32602, 'wrong turn');
      reply(id, {});
      return finish('', 'interrupted');
    default:
      fail(id, -32601, 'unexpected method');
  }
});
