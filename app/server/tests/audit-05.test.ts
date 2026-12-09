import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import Fastify from 'fastify';
import { afterEach, expect, it, vi } from 'vitest';
import { ulid } from 'ulid';
import { type BuiltinAgentKind, type RequestOf } from '@sakkan/shared';
import { Catalog } from '../src/works/catalog.js';
import { terminalRoutes } from '../src/http/terminal-routes.js';
import type { AgentRunner } from '../src/agents/runner.js';
import {
  createAgent,
  createSession,
  nativeSessionOptions,
  saveNativePosition,
  sessionWriter,
} from '../src/db/agents.js';
import { agentReply, createMessage } from '../src/db/discussion.js';
import { terminalCommand } from '../src/platform/terminal.js';
import { closeChild, startChild } from '../src/platform/agent-process.js';
import { positionHeader } from '../src/agents/hook-client.js';
import * as feedback from '../src/agents/terminal-feedback.js';
import * as transcripts from '../src/agents/claude-transcript.js';
import { deferred } from './agent-fixture.js';

const cleanup: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const fn of cleanup.splice(0).reverse()) await fn();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});
function tmp() {
  const parent = process.env.SAKKAN_TEST_TMP || tmpdir();
  mkdirSync(parent, { recursive: true });
  const dir = mkdtempSync(join(parent, 'case-'));
  cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}
function fixture(kind: BuiltinAgentKind) {
  const dir = tmp(),
    catalog = new Catalog({ agentDir: dir, root: dir, platform: dir, thumbs: dir });
  cleanup.push(() => catalog.close());
  const h = catalog.get(catalog.create().id),
    agent = createAgent(h, { kind, name: 'fixture' });
  const id = createSession(h, agent.id).id,
    native = randomUUID();
  sessionWriter(h, id, 'attached', native);
  h.db.prepare('INSERT INTO terminal_state(session_id) VALUES (?)').run(id);
  const app = Fastify();
  const attach = vi.fn(async () => {});
  terminalRoutes(app, catalog, { terminal: { attach } } as unknown as AgentRunner);
  cleanup.push(() => app.close());
  const config = join(dir, 'config'),
    project = join(config, 'projects', 'fake');
  mkdirSync(project, { recursive: true });
  vi.stubEnv('CLAUDE_CONFIG_DIR', config);
  const path = join(project, `${native}.jsonl`);
  const post = async (route: string, payload: object, headers?: Record<string, string>) => {
    const r = await app.inject({
      method: 'POST',
      url: `/api/agent/hooks/${route}`,
      payload: { work: h.id, agent: agent.id, session: native, ...payload },
      headers,
    });
    expect(r.statusCode, r.body).toBe(200);
    return r.json();
  };
  return {
    h,
    id,
    native,
    path,
    agent,
    attach,
    send: (text: string) =>
      createMessage(h, { session_id: id, text, selections: [], client_key: ulid(), anchor_x: 0, anchor_y: 0 }),
    append(type: string, content: unknown, other: object = {}) {
      const uuid = randomUUID();
      appendFileSync(
        path,
        JSON.stringify({ type, uuid, parentUuid: null, sessionId: native, message: { content }, ...other }) + '\n',
      );
      return uuid;
    },
    stop: () => post('claude-stop', { transcript_path: path, stop_hook_active: false }),
    settle: (
      cursor: string,
      text = '',
      delivery?: RequestOf<'piSettled'>['body']['delivery'],
      headers?: Record<string, string>,
    ) => post('pi-settled', { file: null, cursor, text, delivery }, headers),
    position: () => nativeSessionOptions(h, id).nativePosition,
    messages: () => h.db.prepare('SELECT text,status FROM messages ORDER BY rowid').all(),
  };
}

it('018: a tool-only assistant turn settles its MCP reply once and never copies old private text', async () => {
  const t = fixture('claude-code'),
    a = await t.send('canvas A');
  t.append('assistant', 'private terminal text');
  expect((await t.stop()).reason).toContain('canvas A');
  agentReply(t.h, `agent:${t.agent.id}`, a.thread.id, 'MCP answer', { answers: [a.message.id] });
  await t.send('canvas B');
  t.append('assistant', [{ type: 'tool_use', name: 'reply' }]);
  const leaf = t.append('user', [{ type: 'tool_result', content: 'private tool output' }]);
  expect((await t.stop()).reason).toContain('canvas B');
  expect(t.position()).toBe(leaf);
  expect(await t.stop()).toEqual({});
  expect(t.messages()).toEqual([
    { text: 'canvas A', status: 'resolved' },
    { text: 'MCP answer', status: null },
    { text: 'canvas B', status: 'claimed' },
  ]);
});
it('019/050: absence, invalid rows and a partial suffix cannot erase a checkpoint or settle a claimed batch', async () => {
  const t = fixture('claude-code');
  saveNativePosition(t.h, t.id, t.native, 'known');
  await t.send('first');
  expect((await t.stop()).reason).toContain('first'); // missing file, no previous batch
  expect(t.position()).toBe('known');
  await t.send('next');
  writeFileSync(t.path, 'null\nnot json\n');
  expect(await t.stop()).toEqual({});
  expect(t.position()).toBe('known');
  const valid = t.append('assistant', 'answer');
  appendFileSync(t.path, '{"type":');
  expect(await t.stop()).toEqual({});
  expect(t.position()).toBe(valid);
  expect(t.messages().map((m) => m.status)).toEqual(['claimed', 'queued']);
  appendFileSync(t.path, '"metadata"}\n');
  t.append('assistant', 'unrelated', { isSidechain: true });
  expect((await t.stop()).reason).toContain('next');
  expect(t.messages()).toContainEqual({ text: 'answer', status: null });
});
it('050: a user-only tail dispatches without using the preceding assistant turn as a reply', async () => {
  const t = fixture('claude-code');
  t.append('assistant', 'private older reply');
  t.append('user', 'new question');
  await t.send('canvas');
  expect((await t.stop()).reason).toContain('canvas');
  expect(await t.stop()).toEqual({});
  expect(t.messages()).toEqual([{ text: 'canvas', status: 'claimed' }]);
  await t.send('next');
  t.append('assistant', [{ type: 'tool_use', name: 'read' }]);
  expect(await t.stop()).toEqual({}); // No assistant text and no MCP reply for the batch.
  expect(t.messages()).toEqual([
    { text: 'canvas', status: 'claimed' },
    { text: 'next', status: 'queued' },
  ]);
  t.append('assistant', 'answer for canvas');
  expect((await t.stop()).reason).toContain('next');
  expect(t.messages()).toContainEqual({ text: 'canvas', status: 'resolved' });
});
it('049: each queued Claude Stop sees the transcript as of that request, even before the previous one resumes', async () => {
  const t = fixture('claude-code');
  await t.send('A');
  const waiting = deferred<void>(),
    release = deferred<void>();
  t.attach.mockImplementationOnce(async () => {
    waiting.resolve();
    await release.promise;
  });
  const snapshot = vi.spyOn(transcripts, 'transcriptTail');
  t.append('assistant', 'private before A');
  const first = t.stop();
  await waiting.promise;
  t.append('assistant', 'reply A');
  const second = t.stop();
  try {
    await vi.waitFor(() => expect(snapshot).toHaveBeenCalledTimes(2));
    t.append('assistant', 'later private text');
  } finally {
    release.resolve();
  }
  expect((await first).reason).toContain('A');
  expect(await second).toEqual({});
  expect(t.messages()).toEqual([
    { text: 'A', status: 'resolved' },
    { text: 'reply A', status: null },
  ]);
});
it('049: overlapping pi deliveries (including different statuses at the same cursor) commit in order', async () => {
  const t = fixture('pi'),
    a = await t.send('A');
  const id = a.message.id;
  const entered = deferred<void>(),
    release = deferred<void>();
  const original = feedback.terminalFeedback;
  vi.spyOn(feedback, 'terminalFeedback').mockImplementationOnce(async (...args) => {
    entered.resolve();
    await release.promise;
    return original(...args);
  });
  const first = t.settle('offer');
  await entered.promise;
  const accept = t.settle('next', '', { batch_id: id, status: 'accepted' });
  const complete = t.settle('next', 'one answer', { batch_id: id, status: 'completed' });
  const duplicate = t.settle('next', 'one answer', { batch_id: id, status: 'completed' });
  try {
    // Drain Fastify injection independently of the blocked offer.
    await new Promise<void>((r) => setImmediate(r));
    expect(feedback.terminalFeedback).toHaveBeenCalledTimes(1);
  } finally {
    release.resolve();
  }
  expect((await first).input.batch_id).toBe(id);
  await Promise.all([accept, complete, duplicate]);
  expect(t.messages()).toEqual([
    { text: 'A', status: 'resolved' },
    { text: 'one answer', status: null },
  ]);
});
it('pi settled distinguishes a missing checkpoint header from an explicitly empty leaf', async () => {
  const t = fixture('pi');
  await t.settle('a', '', undefined, { [positionHeader]: 'leaf' });
  await t.settle('b');
  expect(t.position()).toBe('leaf');
  await t.settle('c', '', undefined, { [positionHeader]: '' });
  expect(t.position()).toBe(null);
});

it.runIf(process.platform === 'win32')(
  '126: Windows PowerShell 5.1 runs the handoff body only after Set-Location succeeds',
  () => {
    const directory = tmp();
    const check = (cwd: string) => {
      const command = terminalCommand(
        { cwd, directory, nativeSessionId: 'fixture', fresh: false, heartbeat: 0 },
        () => "Write-Output 'started'",
        'win32',
      );
      return execFileSync(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-Command', `$ErrorActionPreference='SilentlyContinue'; ${command}; exit 0`],
        { windowsHide: true, encoding: 'utf8' },
      ).trim();
    };
    expect(check(directory)).toBe('started');
    expect(check(join(directory, 'missing'))).toBe('');
  },
);
it.each([false, true])(
  '121: reaps the fake descendant when the root exits %s before closeChild',
  async (early) => {
    const script = `const cp=require('node:child_process');const child=cp.spawn(process.execPath,['-e','setTimeout(()=>{},30000)'],{stdio:'ignore',windowsHide:true,detached:process.platform==='win32'});child.unref();process.stdout.write(child.pid+'\\n');${early ? '' : 'process.stdin.resume();'}`;
    // A detached Windows descendant outlives Node's default job; POSIX descendants stay in the managed group.
    const root = startChild(process.execPath, ['-e', script], tmp());
    const exited = once(root, 'exit');
    const [line] = await once(root.stdout, 'data');
    const pid = Number(String(line).trim());
    expect(pid).toBeGreaterThan(0);
    if (early) await exited;
    try {
      expect(process.kill(pid, 0)).toBe(true);
      await closeChild(root);
      await vi.waitFor(() => {
        try {
          process.kill(pid, 0);
        } catch (e) {
          expect((e as NodeJS.ErrnoException).code).toBe('ESRCH');
          return;
        }
        if (process.platform === 'linux') expect(readFileSync(`/proc/${pid}/stat`, 'utf8')).toMatch(/\) Z /);
        else throw Error('Descendant still running');
      });
    } finally {
      await closeChild(root);
    }
  },
  15000,
);
