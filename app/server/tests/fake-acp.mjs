import { createInterface } from 'node:readline';

const cfg = JSON.parse(process.argv[2] ?? '{}');
const sessionId = cfg.sessionId ?? 'fake-new';
let model = 'a';
let effort = 'high';
let nextId = 1000;
let prompt;
const send = (msg) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...msg }) + '\n');
const reply = (id, result) => send({ id, result });
const error = (id, code, message) => send({ id, error: { code, message } });
const notify = (update, id = sessionId) => send({ method: 'session/update', params: { sessionId: id, update } });
const chunk = (sessionUpdate, text, id) => notify({ sessionUpdate, content: { type: 'text', text } }, id);
const opt = (category, currentValue, ids, id = category) => ({
  type: 'select',
  id,
  name: category,
  category,
  currentValue,
  options: ids.map((value) => ({ value, name: value.toUpperCase() })),
});
const efforts = () => (model === 'a' ? ['low', 'high', 'xhigh'] : ['low', 'high']);
const models = () => ({
  models: {
    currentModelId: model,
    availableModels: [
      { modelId: 'a', name: 'A' },
      { modelId: 'b', name: 'B' },
    ],
  },
  ...(!cfg.legacy && {
    configOptions: [
      {
        ...opt('model', model, ['a', 'b'], 'engine'),
        options: [{ group: 'models', name: 'Models', options: opt('model', model, ['a', 'b']).options }],
      },
      opt('thought_level', effort, efforts(), 'thinking'),
      opt('mode', 'default', ['default', 'other']),
    ],
  }),
});
const options = [
  { optionId: 'permit', name: 'Do it', kind: 'allow_once' },
  { optionId: 'permit-always', name: 'Always do it', kind: 'allow_always' },
  { optionId: 'skip', name: 'Skip it', kind: 'reject_once' },
  { optionId: 'skip-always', name: 'Never do it', kind: 'reject_always' },
];
const audit = [];
let permissionId;
let permissionResult;
function finish(reason) {
  if (!prompt) return;
  const { id, params } = prompt;
  prompt = undefined;
  if (params.prompt[0]?.text === 'audit') {
    chunk('agent_message_chunk', JSON.stringify(audit), params.sessionId);
  } else if (params.prompt[0]?.text === 'permission') {
    chunk('agent_message_chunk', JSON.stringify(permissionResult.outcome), params.sessionId);
  } else if (reason === 'end_turn') {
    chunk('agent_message_chunk', 'first ', params.sessionId);
    chunk('agent_thought_chunk', 'ignore thought', params.sessionId);
    chunk('agent_message_chunk', 'wrong session', 'other');
    notify(
      {
        sessionUpdate: 'tool_call',
        toolCallId: 'fake',
        title: 'Tool output',
        content: [{ type: 'content', content: { type: 'text', text: 'ignore tool result' } }],
      },
      params.sessionId,
    );
    chunk('agent_message_chunk', 'second', params.sessionId);
    if (cfg.cursors)
      notify(
        {
          sessionUpdate: 'cursor_update',
          cursorId: 'after-turn',
          capabilities: { fork: {} },
          anchor: { type: 'message', messageId: 'message', position: 'after' },
        },
        params.sessionId,
      );
  }
  reply(id, { stopReason: reason });
}
function permission(params) {
  permissionId = nextId++;
  send({
    id: permissionId,
    method: 'session/request_permission',
    params: {
      sessionId: params.sessionId,
      toolCall: { title: 'Write a note file', toolCallId: 'ask', rawInput: { path: 'note.txt' } },
      options,
    },
  });
}
createInterface({ input: process.stdin, crlfDelay: Infinity }).on('line', (line) => {
  const { id, method, params, result } = JSON.parse(line);
  if (!method) {
    if (id === permissionId) {
      permissionResult = result;
      if (prompt?.params.prompt[0]?.text === 'permission') finish('end_turn');
    }
    return;
  }
  audit.push({ method, params });
  switch (method) {
    case 'initialize': {
      if (cfg.auth === 'initialize') return error(id, -32000, 'Authentication required');
      return reply(id, {
        protocolVersion: 1,
        agentCapabilities: {
          loadSession: !!cfg.load,
          promptCapabilities: { image: !!cfg.image },
          ...(cfg.http && { mcpCapabilities: { http: true } }),
          sessionCapabilities: {
            ...(cfg.close !== false && { close: {} }),
            ...(cfg.resume && { resume: {} }),
            ...(cfg.fork && { fork: {} }),
          },
        },
      });
    }
    case 'session/new':
    case 'session/fork':
      if (cfg.auth === method) return error(id, -32000, 'Authentication required');
      if (cfg.failMethod === method) return error(id, cfg.failCode ?? -32602, cfg.failMessage ?? 'Session error');
      if (method === 'session/fork' && params.cursorId && cfg.rejectCursor) return error(id, -32602, 'Unknown cursor');
      return reply(id, { sessionId, ...models() });
    case 'session/load':
      if (cfg.auth === method) return error(id, -32000, 'Authentication required');
      if (cfg.failMethod === method) return error(id, cfg.failCode ?? -32602, cfg.failMessage ?? 'Session not found');
      chunk('agent_message_chunk', 'old replay', params.sessionId);
      if (cfg.revokeCursor) {
        for (const cursorId of ['unrelated-cursor', 'saved-cursor'])
          notify({ sessionUpdate: 'cursor_update', cursorId, capabilities: null }, params.sessionId);
      }
      return reply(id, models());
    case 'session/resume':
      if (cfg.auth === method) return error(id, -32000, 'Authentication required');
      if (cfg.failMethod === method) return error(id, cfg.failCode ?? -32602, cfg.failMessage ?? 'Session not found');
      return reply(id, models());
    case 'session/close':
      if (cfg.reportClose) process.stderr.write('fixture closed the session\n');
      return reply(id, {});
    case 'session/set_config_option':
      if (params.configId === 'engine') {
        model = params.value;
        if (!efforts().includes(effort)) effort = 'high';
      } else if (params.configId === 'thinking' && efforts().includes(params.value)) effort = params.value;
      else return error(id, -32602, 'unexpected config');
      return reply(id, models());
    case 'session/set_model':
      model = params.modelId;
      return reply(id, { models: models().models });
    case 'session/prompt': {
      if (cfg.auth === method) return error(id, -32000, 'Authentication required');
      prompt = { id, params };
      const text = params.prompt[0]?.text;
      if (text === 'permission' || text === 'wait') return permission(params);
      return finish(text === 'audit' ? 'end_turn' : (cfg.stop ?? 'end_turn'));
    }
    case 'session/cancel':
      return finish('cancelled');
    default:
      if (id !== undefined) error(id, -32601, 'unknown method');
  }
});
