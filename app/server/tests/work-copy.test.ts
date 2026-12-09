import { randomUUID } from 'node:crypto';
import { appendFileSync, cpSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, vi } from 'vitest';
import { ulid } from 'ulid';
import type { WorkSummary } from '@sakkan/shared';
import { claudeAdapter } from '../src/agents/claude.js';
import { piAdapter } from '../src/agents/pi.js';
import { adapters as registeredAdapters } from '../src/agents/registry.js';
import { positionHeader } from '../src/agents/hook-client.js';
import { getSession, nativeSessionOptions, saveNativePosition, saveNativeSession } from '../src/db/agents.js';
import { createPermission } from '../src/db/permissions-ask.js';
import { createServer } from '../src/http/app.js';
import { Catalog, type WorkHandle } from '../src/works/catalog.js';
import { conversation } from './discussion-fixture.js';
import { host, test, type TestEnv } from './fixture.js';

const fake = (name: string) => fileURLToPath(new URL(`./fake-${name}.mjs`, import.meta.url));
const adapters = {
  ...registeredAdapters,
  'claude-code': claudeAdapter(() => fake('claude')),
  pi: piAdapter(() => ({ command: process.execPath, args: [fake('pi'), '--fixture-transcripts'] })),
};
const copyFolder = '0000-copy';
const sourceId = '8ec62bb8-15a5-40d8-afbc-4c31158c4401';
const options = (argv: string[], name: string) =>
  argv.find((arg) => arg.startsWith(`${name}=`))?.slice(name.length + 1) ??
  (argv.includes(name) ? argv[argv.indexOf(name) + 1] : undefined);
const cases = [
  { kind: 'claude-code', cutoff: true },
  { kind: 'claude-code', cutoff: false },
  { kind: 'pi', cutoff: true },
] as const;
function claudeFiles(cwd: string) {
  const config = join(cwd, 'claude');
  // The SDK uses fs.promises.realpath: on Windows its project key contains the long name, even under RUNNER~1.
  const project = join(config, 'projects', realpathSync.native(cwd).replace(/[^a-zA-Z0-9]/g, '-'));
  mkdirSync(project, { recursive: true });
  vi.stubEnv('CLAUDE_CONFIG_DIR', config);
  vi.stubEnv('SAKKAN_FAKE_CLAUDE_PROJECT', project);
  return {
    config,
    file: (id: string) => join(project, `${id}.jsonl`),
  };
}
function seedClaude(path: string, position: string) {
  const later = randomUUID();
  const turn = (uuid: string, parentUuid: string | null, content: string) =>
    JSON.stringify({
      type: 'assistant',
      uuid,
      parentUuid,
      sessionId: sourceId,
      message: { role: 'assistant', content },
    });
  writeFileSync(path, turn(position, null, 'original A') + '\n' + turn(later, position, 'original B') + '\n');
  return later;
}
// Read the SDK's actual fork, independently of the argv reported by the fake CLI.
function checkHistory(path: string, cutoff: boolean, a: string, b: string) {
  const content = readFileSync(path, 'utf8');
  expect(content).toContain('original A');
  expect(content.includes('original B')).toBe(!cutoff);
  const rows = content
    .trimEnd()
    .split('\n')
    .map((line) => JSON.parse(line));
  const copiedA = rows.find((row) => row.forkedFrom?.messageUuid === a);
  expect(copiedA?.uuid).toEqual(expect.any(String));
  expect(copiedA.uuid).not.toBe(a);
  expect(rows.some((row) => row.forkedFrom?.messageUuid === b)).toBe(!cutoff);
}
function clone(f: TestEnv, dir: string) {
  cpSync(dir, join(f.env.root, copyFolder), { recursive: true, force: false, errorOnExist: true });
}
async function restart(f: TestEnv) {
  const server = await createServer(f.env, { adapters });
  server.recoverQueued();
  const { app, works } = server;
  const inject = (
    url: string,
    payload?: object,
    headers: Record<string, string> = {},
    method: 'GET' | 'POST' = payload ? 'POST' : 'GET',
  ) => app.inject({ method, url, payload, headers: { host, cookie: `sakkan=${f.cookie}`, ...headers } });
  async function copy() {
    const response = await inject('/api/works');
    expect(response.statusCode, response.body).toBe(200);
    const listed = (response.json() as WorkSummary[]).find((work) => work.folder === copyFolder)!;
    expect(listed).toBeDefined();
    return works.get(listed.id);
  }
  return { ...server, inject, copy };
}

test('cold catalog scan rekeys only the copy and resets copied activity in the rekey transaction', async ({ f }) => {
  const { id, session, body, agent } = await conversation(f);
  const h = f.works.get(id);
  const hDir = h.dir;
  const fresh = await f.success('createSession', { id, agent_id: agent.id });
  const history = await f.success('createMessage', { id }, { ...body, text: 'history' });
  h.db.prepare("UPDATE messages SET status='resolved' WHERE id=?").run(history.message.id);
  await f.success('createMessage', { id }, { ...body, session_id: fresh.id, client_key: ulid(), text: 'queued' });
  saveNativeSession(h, session.id, sourceId);
  saveNativePosition(h, session.id, sourceId, 'stop-at-this-leaf');
  h.db.prepare("UPDATE sessions SET writer_mode='attached',lease_id='source-lease'").run();
  h.db.prepare("INSERT INTO terminal_state(session_id,heartbeat,cursor) VALUES(?,42,'source-cursor')").run(session.id);
  createPermission(
    h,
    session.id,
    {
      kind: 'confirm',
      title: 'Waiting',
      detail: 'Confirm?',
      options: [{ id: 'yes', label: 'Yes', role: 'allow' }],
    },
    () => {},
  );
  const state = (work: WorkHandle) => ({
    sessions: work.db
      .prepare(
        'SELECT id,native_session_id,writer_mode,lease_id,fork_pending,native_position FROM sessions ORDER BY rowid',
      )
      .all(),
    messages: work.db.prepare('SELECT text,status FROM messages ORDER BY rowid').all(),
    terminal: work.db.prepare('SELECT * FROM terminal_state').all(),
    permissions: work.db.prepare('SELECT status,answered_at FROM permission_requests').all(),
  });
  const before = state(h);
  await f.app.close();
  clone(f, hDir);
  const catalog = new Catalog(f.env);
  try {
    const entries = catalog.list();
    expect(entries).toHaveLength(2);
    expect(entries.find((work) => work.id === id)).toMatchObject({ folder: h.folder, busy: true, asking: true });
    const copy = entries.find((work) => work.folder === copyFolder)!;
    expect(copy).toMatchObject({ busy: false, asking: false });
    expect(copy.id).not.toBe(id);
    expect(state(catalog.get(id))).toEqual(before);
    const copied = catalog.get(copy.id);
    expect(state(copied)).toEqual({
      sessions: [
        {
          id: session.id,
          native_session_id: sourceId,
          writer_mode: 'idle',
          lease_id: null,
          fork_pending: 1,
          native_position: 'stop-at-this-leaf',
        },
        {
          id: fresh.id,
          native_session_id: null,
          writer_mode: 'idle',
          lease_id: null,
          fork_pending: 0,
          native_position: null,
        },
      ],
      messages: [
        { text: 'history', status: 'resolved' },
        { text: 'queued', status: 'skipped' },
      ],
      terminal: [],
      permissions: [{ status: 'cancelled', answered_at: expect.any(String) }],
    });
    expect(copied.db.prepare('SELECT type FROM events ORDER BY seq DESC LIMIT 1').get()?.type).toBe('snapshot.reset');
    expect(catalog.list().find((work) => work.folder === copyFolder)?.id).toBe(copy.id);
  } finally {
    catalog.close();
  }
});

test.for(cases)(
  'records each turn, forks the copy, then resumes the new session ($kind, cutoff=$cutoff)',
  { timeout: 25000 },
  async ({ kind, cutoff }, { f }) => {
    const { id, body, session } = await conversation(f, kind);
    const dir = f.works.get(id).dir;
    const files = kind === 'claude-code' ? claudeFiles(f.dir) : undefined;
    await f.app.close();
    let server = await restart(f);
    async function turn(work: WorkHandle, text: string) {
      const sent = await server.inject(`/api/works/${work.id}/messages`, {
        ...body,
        client_key: ulid(),
        text: `copy-fixture ${text}`,
      });
      expect(sent.statusCode, sent.body).toBe(200);
      const { message, thread } = sent.json();
      await vi.waitFor(
        () => {
          const status = work.db.prepare('SELECT status FROM messages WHERE id=?').get(message.id)?.status;
          expect(
            status,
            JSON.stringify(work.db.prepare('SELECT text,status FROM messages WHERE thread_id=?').all(thread.id)),
          ).toBe('resolved');
        },
        { timeout: 8000 },
      );
      const result = JSON.parse(
        String(
          work.db
            .prepare("SELECT text FROM messages WHERE thread_id=? AND role='agent' ORDER BY rowid DESC LIMIT 1")
            .get(thread.id)?.text,
        ),
      );
      expect(nativeSessionOptions(work, session.id)).toEqual({ forkPending: false, nativePosition: result.position });
      return { ...result, native: getSession(work, session.id).native_session_id };
    }
    try {
      const a = await turn(server.works.get(id), 'original A');
      expect(a.native).toEqual(expect.any(String));
      if (!cutoff) saveNativePosition(server.works.get(id), session.id, a.native!, null);
      await server.app.close();
      clone(f, dir);
      server = await restart(f);
      const copy = await server.copy();
      const copyId = copy.id;
      expect(copyId).not.toBe(id);
      const b = await turn(server.works.get(id), 'original B');
      expect(b.native).toBe(a.native);
      expect(b.position).not.toBe(a.position);
      expect(nativeSessionOptions(copy, session.id)).toEqual({
        forkPending: true,
        nativePosition: cutoff ? a.position : null,
      });
      expect(nativeSessionOptions(server.works.get(id), session.id)).toEqual({
        forkPending: false,
        nativePosition: b.position,
      });
      const snapshot = await server.inject(`/api/works/${copyId}`);
      expect(snapshot.statusCode, snapshot.body).toBe(200);
      expect(snapshot.json().sessions[0]).not.toHaveProperty('native_position');
      expect(snapshot.json().sessions[0]).not.toHaveProperty('fork_pending');
      if (files) {
        // A live original terminal must not prevent the copy from resuming at its own cutoff.
        const registry = join(files.config, 'sessions');
        mkdirSync(registry, { recursive: true });
        writeFileSync(join(registry, 'original.json'), JSON.stringify({ sessionId: a.native, pid: process.pid }));
      }
      const branch = await turn(copy, 'branch A');
      expect(branch.native).not.toBe(a.native);
      if (files) {
        expect(branch.args.join(' ')).not.toMatch(/--fork-session|--resume-session-at|--session-id/);
        expect(options(branch.args, '--resume')).toBe(branch.native);
        expect(branch.position).not.toBe(a.position);
        checkHistory(files.file(branch.native!), cutoff, a.position, b.position);
      } else {
        expect(options(branch.args, '--session')).toBe(a.native);
        expect(branch.calls.slice(0, 3)).toEqual([
          { type: 'get_state' },
          { type: 'get_entries', since: a.position },
          { type: 'fork', entryId: 'new-prompt' },
        ]);
      }
      expect(getSession(server.works.get(id), session.id).native_session_id).toBe(a.native);
      await server.app.close();
      server = await restart(f);
      const resumed = await turn(server.works.get(copyId), 'branch next');
      expect(resumed.native).toBe(branch.native);
      expect(resumed.position).not.toBe(branch.position);
      expect(resumed.args).not.toContain('--fork-session');
      expect(options(resumed.args, kind === 'claude-code' ? '--resume' : '--session')).toBe(branch.native);
      if (kind === 'pi') expect(resumed.calls.map((call: { type: string }) => call.type)).not.toContain('fork');
      expect(getSession(server.works.get(id), session.id).native_session_id).toBe(a.native);
    } finally {
      await server.app.close();
      vi.unstubAllEnvs();
    }
  },
);

test.for([{ missing: 'file' }, { missing: 'position' }])(
  'failed Claude fork ($missing) falls back to a fresh session for both handoff and a managed message',
  async ({ missing }, { f }) => {
    const { id, session, body } = await conversation(f, 'claude-code');
    const original = f.works.get(id);
    const oldSessionId = randomUUID();
    const position = randomUUID();
    const files = claudeFiles(f.dir);
    if (missing === 'position') seedClaude(files.file(oldSessionId), randomUUID());
    saveNativeSession(original, session.id, oldSessionId);
    saveNativePosition(original, session.id, oldSessionId, position);
    await f.app.close();
    clone(f, original.dir);
    const copyTwoFolder = '0001-copy';
    cpSync(original.dir, join(f.env.root, copyTwoFolder), { recursive: true, force: false, errorOnExist: true });
    const server = await restart(f);
    try {
      const copy = await server.copy();
      const copyTwo = server.works.get(
        ((await server.inject('/api/works')).json() as WorkSummary[]).find((w) => w.folder === copyTwoFolder)!.id,
      );

      // 1) Terminal handoff resets the copy to a fresh --session-id command, never --resume oldSessionId.
      const handoff = await server.inject(
        `/api/works/${copy.id}/sessions/${session.id}/handoff`,
        undefined,
        {},
        'POST',
      );
      expect(handoff.statusCode, handoff.body).toBe(200);
      const command = String(handoff.json().command);
      const terminalId = getSession(copy, session.id).native_session_id!;
      expect(terminalId).toEqual(expect.any(String));
      expect(terminalId).not.toBe(oldSessionId);
      expect(command).toContain(`--session-id '${terminalId}'`);
      expect(command).not.toContain(`--resume '${oldSessionId}'`);
      expect(nativeSessionOptions(copy, session.id)).toEqual({ forkPending: false, nativePosition: null });

      // 2) Managed message falls back to a fresh session, warns once via Sakkan, and answers the comment.
      const sent = await server.inject(`/api/works/${copyTwo.id}/messages`, { ...body, text: 'copy-fixture' });
      expect(sent.statusCode, sent.body).toBe(200);
      const { message, thread } = sent.json();
      await vi.waitFor(
        () =>
          expect(copyTwo.db.prepare('SELECT status FROM messages WHERE id=?').get(message.id)?.status).toBe('resolved'),
        { timeout: 8000 },
      );
      const replies = copyTwo.db
        .prepare("SELECT author,text FROM messages WHERE thread_id=? AND role='agent' ORDER BY rowid")
        .all(thread.id);
      expect(replies[0]).toEqual({
        author: 'Sakkan',
        text: '未能分岔先前的對話紀錄，已改開新對話繼續處理畫布。',
      });
      expect(replies).toHaveLength(2);
      expect(getSession(copyTwo, session.id).native_session_id).not.toBe(oldSessionId);
      expect(nativeSessionOptions(copyTwo, session.id).forkPending).toBe(false);
      expect(getSession(server.works.get(id), session.id).native_session_id).toBe(oldSessionId);
    } finally {
      await server.app.close();
      vi.unstubAllEnvs();
    }
  },
);

test.for(cases)(
  'terminal handoff forks the copy and scopes files and hook identity to the correct work ($kind, cutoff=$cutoff)',
  { timeout: 15000 },
  async ({ kind, cutoff }, { f }) => {
    const { id, agent, session } = await conversation(f, kind);
    const original = f.works.get(id);
    const native = kind === 'pi' ? 'example.jsonl' : sourceId;
    const position = randomUUID();
    const claude = kind === 'claude-code' ? claudeFiles(f.dir) : undefined;
    if (kind === 'pi') writeFileSync(join(f.dir, native), JSON.stringify({ type: 'session', id: sourceId }));
    const later = claude && seedClaude(claude.file(native), position);
    saveNativeSession(original, session.id, native);
    saveNativePosition(original, session.id, native, cutoff ? position : null);
    await f.app.close();
    clone(f, original.dir);
    const server = await restart(f);
    try {
      const copy = await server.copy();
      const handoff = async (work: string) => {
        const r = await server.inject(`/api/works/${work}/sessions/${session.id}/handoff`, undefined, {}, 'POST');
        expect(r.statusCode, r.body).toBe(200);
        return String(r.json().command);
      };
      const sourceCommand = await handoff(id);
      const command = await handoff(copy.id);
      const files = (work: string) => join(f.env.platform, 'agents', agent.id, work);
      expect(sourceCommand).toContain(files(id));
      expect(command).toContain(files(copy.id));
      const headers = { authorization: `Bearer ${readFileSync(join(f.env.platform, 'token'), 'utf8')}` };
      const identity = { work: copy.id, agent: agent.id };
      if (claude) {
        const forkId = getSession(copy, session.id).native_session_id!;
        expect(forkId).toEqual(expect.any(String));
        expect(forkId).not.toBe(native);
        expect(command).toContain(`claude --resume '${forkId}' --mcp-config`);
        expect(command).not.toMatch(/--fork-session|--resume-session-at|--session-id/);
        expect(nativeSessionOptions(copy, session.id)).toEqual({ forkPending: false, nativePosition: null });
        expect(await handoff(copy.id)).toBe(command);
        const path = claude.file(forkId);
        checkHistory(path, cutoff, position, later!);
        const assistant = randomUUID(),
          attachment = randomUUID();
        appendFileSync(
          path,
          [
            { type: 'assistant', uuid: assistant, parentUuid: null, sessionId: forkId, message: { content: 'Done' } },
            { type: 'attachment', uuid: attachment, parentUuid: assistant, sessionId: forkId },
          ]
            .map((row) => JSON.stringify(row))
            .join('\n') + '\n',
        );
        const hook = (id: string) =>
          server.inject(
            '/api/agent/hooks/claude-stop',
            {
              ...identity,
              session: id,
              transcript_path: path,
              stop_hook_active: false,
            },
            headers,
          );
        expect((await hook(native)).statusCode).toBe(404);
        expect((await hook(forkId)).statusCode).toBe(200);
        expect(nativeSessionOptions(copy, session.id)).toEqual({ forkPending: false, nativePosition: attachment });
        expect(getSession(copy, session.id).native_session_id).toBe(forkId);
      } else {
        const branch = getSession(copy, session.id).native_session_id!;
        expect(branch).not.toBe(native);
        expect(command).toContain(`pi --session '${branch}'`);
        expect(nativeSessionOptions(copy, session.id)).toEqual({ forkPending: false, nativePosition: 'forked-leaf' });
        const heartbeat = await server.inject(
          '/api/agent/hooks/pi-heartbeat',
          {
            ...identity,
            session: 'pi-id',
            file: branch,
          },
          { ...headers, [positionHeader]: 'last-terminal-entry' },
        );
        expect(heartbeat.statusCode, heartbeat.body).toBe(200);
        expect(nativeSessionOptions(copy, session.id)).toEqual({
          forkPending: false,
          nativePosition: 'last-terminal-entry',
        });
      }
      expect(getSession(server.works.get(id), session.id).native_session_id).toBe(native);
      expect(nativeSessionOptions(server.works.get(id), session.id)).toEqual({
        forkPending: false,
        nativePosition: cutoff ? position : null,
      });
    } finally {
      await server.app.close();
      vi.unstubAllEnvs();
    }
  },
);
