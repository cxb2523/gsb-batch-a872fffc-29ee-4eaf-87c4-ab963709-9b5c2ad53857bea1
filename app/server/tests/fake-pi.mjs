import { writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';

const args = process.argv.slice(2);
const flag = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
const resumed = flag('--session');
if (resumed && process.env.SAKKAN_FAKE_PI_FAIL_RESUME === 'exit') process.exit(1);
let native = resumed ?? flag('--session-id') ?? 'example.jsonl';
let entries = [];
let leaf = null;
const calls = [];
const send = (data) => process.stdout.write(JSON.stringify(data) + '\r\n');
const reportLeaf = () => {
  if (args.includes('--fixture-transcripts')) writeFileSync(native, JSON.stringify({ type: 'session', leaf }) + '\n');
  send({
    type: 'extension_ui_request',
    method: 'setStatus',
    statusKey: 'sakkan.nativePosition',
    statusText: JSON.stringify({ session: native, leafId: leaf }),
  });
};
const response = (id, command, data) => send({ type: 'response', id, command, success: true, data });
let tail = '';
let prompt;
const models = [
  { provider: 'fixture', id: 'base', name: 'Fixture Base', reasoning: true },
  {
    provider: 'fixture',
    id: 'think',
    name: 'Fixture Think',
    reasoning: true,
    thinkingLevelMap: { low: null, xhigh: 'xhigh', max: 'max' },
  },
  { provider: 'fixture', id: 'fast', name: 'Fixture Fast', reasoning: false },
];
const dialogs = new Map();
const changes = [];
let model = models[0];
let effort = 'medium';
for await (const chunk of process.stdin.setEncoding('utf8')) {
  const lines = (tail + chunk).split('\n');
  tail = lines.pop();
  for (const line of lines) {
    const cmd = JSON.parse(line);
    calls.push({
      type: cmd.type,
      ...(cmd.since && { since: cmd.since }),
      ...(cmd.entryId && { entryId: cmd.entryId }),
    });
    if (cmd.type === 'get_state') {
      const failMode = resumed ? process.env.SAKKAN_FAKE_PI_FAIL_RESUME : undefined;
      if (failMode === '401') send({ type: 'response', id: cmd.id, success: false, error: '401 unauthorized' });
      else if (failMode === '429') send({ type: 'response', id: cmd.id, success: false, error: '429 rate limit' });
      else if (failMode === 'error')
        send({ type: 'response', id: cmd.id, success: false, error: 'Invalid session transcript' });
      else response(cmd.id, cmd.type, { sessionFile: native, model, thinkingLevel: effort });
    }
    if (cmd.type === 'get_entries') {
      if (cmd.since === 'missing')
        send({ type: 'response', id: cmd.id, success: false, error: 'Entry not found: missing' });
      else if (cmd.since === 'tip') response(cmd.id, cmd.type, { entries: [], leafId: cmd.since });
      else if (cmd.since)
        response(cmd.id, cmd.type, {
          leafId: 'new-answer',
          entries: [
            { id: 'other-branch', parentId: cmd.since, type: 'message', message: { role: 'user' } },
            { id: 'new-prompt', parentId: cmd.since, type: 'message', message: { role: 'user' } },
            { id: 'new-answer', parentId: 'new-prompt', type: 'message', message: { role: 'assistant' } },
          ],
        });
      else response(cmd.id, cmd.type, { entries, leafId: leaf });
    }
    if (cmd.type === 'fork' || cmd.type === 'clone') {
      native = `${randomUUID()}.jsonl`;
      leaf = cmd.type === 'fork' ? 'forked-leaf' : 'cloned-leaf';
      reportLeaf();
      response(cmd.id, cmd.type, { cancelled: false });
    }
    if (cmd.type === 'get_available_models') response(cmd.id, cmd.type, { models });
    if (cmd.type === 'set_model') {
      changes.push(cmd.type);
      const target = models.find((m) => m.provider === cmd.provider && m.id === cmd.modelId);
      if (target) {
        model = target;
        effort = target.reasoning ? 'medium' : 'off';
        response(cmd.id, cmd.type, target);
      } else
        send({ type: 'response', id: cmd.id, command: cmd.type, success: false, error: 'fixture cannot find model' });
    }
    if (cmd.type === 'set_thinking_level') {
      changes.push(cmd.type);
      if (model.reasoning && model.thinkingLevelMap?.[cmd.level] !== null) effort = cmd.level;
      response(cmd.id, cmd.type, {});
    }
    if (cmd.type === 'prompt') {
      prompt = cmd;
      if (cmd.message === 'wait-for-interrupt') continue;
      response(cmd.id, cmd.type, { disposition: 'started' });
      const message = (text) =>
        send({ type: 'message_end', message: { role: 'assistant', content: [{ type: 'text', text }] } });
      if (cmd.message === 'dialogs') {
        for (const [method, fields] of Object.entries({
          confirm: { title: 'Clear?', message: 'All messages', timeout: 5000 },
          select: { title: 'Pick', options: ['One', 'Two'] },
          input: { title: 'Input' },
          editor: { title: 'Editor' },
          notify: { title: '', message: 'No reply needed' },
          cancel: { title: 'Cancel?', message: 'Ignore' },
        }))
          send({
            type: 'extension_ui_request',
            id: method,
            method: method === 'cancel' ? 'confirm' : method,
            ...fields,
          });
        continue;
      }
      message('discard');
      send({ type: 'agent_end', willRetry: true });
      send({ type: 'auto_retry_start' });
      setTimeout(() => {
        send({ type: 'auto_retry_end', success: true });
        const position = randomUUID();
        entries.push({ type: 'message', id: position, parentId: leaf, message: { role: 'assistant' } });
        leaf = position;
        reportLeaf();
        message(
          JSON.stringify({
            ...(cmd.message.includes('copy-fixture') && { position, calls }),
            images: cmd.images,
            args,
            text: cmd.message,
            model: `${model.provider}/${model.id}`,
            effort,
            changes,
          }),
        );
        send({ type: 'agent_end', willRetry: false });
        send({ type: 'agent_settled', aborted: false });
      }, 30);
    }
    if (cmd.type === 'extension_ui_response') {
      dialogs.set(cmd.id, cmd);
      if (dialogs.size === 5) {
        send({
          type: 'message_end',
          message: {
            role: 'assistant',
            content: [{ type: 'text', text: JSON.stringify(Object.fromEntries(dialogs)) }],
          },
        });
        send({ type: 'agent_settled', aborted: false });
      }
    }
    if (cmd.type === 'abort') {
      response(cmd.id, cmd.type, {});
      response(prompt.id, 'prompt', { disposition: 'started' });
      send({ type: 'agent_settled', aborted: true });
    }
  }
}
