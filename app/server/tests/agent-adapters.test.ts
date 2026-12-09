import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { EventEmitter } from 'node:events';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { mkdir, mkdtemp, rmdir, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { claudeAdapter } from '../src/agents/claude.js';
import { piAdapter } from '../src/agents/pi.js';
import extension, { mcpEnv } from '../src/agents/pi-extension.js';
import { killTree } from '../src/platform/agent-process.js';
import { adapters } from '../src/agents/registry.js';
import { AGENT_INFO, BUILTIN_AGENT_KINDS } from '@sakkan/shared';
const fixture = (name: string) => fileURLToPath(new URL(`./fake-${name}.mjs`, import.meta.url));
const ctx = () => ({
  cwd: import.meta.dirname,
  nativeSessionId: null,
  mcp: { url: 'http://localhost/fixture', token: randomUUID() },
  onSessionId: vi.fn(),
  onExit: vi.fn(),
  ask: vi.fn(async (_request: { title: string }): Promise<string | null> => null),
});
const claude = claudeAdapter(() => fixture('claude'));
const pi = piAdapter(() => ({ command: process.execPath, args: [fixture('pi')] }));
const scratch = process.env.SAKKAN_TEST_TMP || tmpdir();
let transcript: string;
let sessionDir: string;
beforeAll(async () => {
  await mkdir(scratch, { recursive: true });
  sessionDir = await mkdtemp(join(scratch, 'adapter-'));
  transcript = join(sessionDir, 'source.jsonl');
  await writeFile(transcript, JSON.stringify({ type: 'session', id: randomUUID() }) + '\n');
});
afterAll(async () => {
  await unlink(transcript);
  await rmdir(sessionDir);
});
const input = { text: 'one\u2028two\u2029three', images: [{ mime: 'image/png', base64: 'YWJj' }] };
it('Claude discovers models through the SDK without running a prompt', async () => {
  expect(await claude.listModels({ cwd: import.meta.dirname })).toEqual({
    models: [
      { id: 'fixture-claude', name: 'Fixture Claude', detail: 'Fixture model', efforts: ['low', 'high'] },
      { id: 'fixture-deep', name: 'Fixture Deep', efforts: ['low', 'high'] },
    ],
    current: { model: 'fixture-claude', effort: 'low' },
  });
});
it('pi discovers configured models and reports only their supported thinking levels and the default', async () => {
  expect(await pi.listModels({ cwd: import.meta.dirname })).toEqual({
    models: [
      {
        id: 'fixture/base',
        name: 'Fixture Base',
        detail: 'fixture',
        efforts: ['off', 'minimal', 'low', 'medium', 'high'],
      },
      {
        id: 'fixture/think',
        name: 'Fixture Think',
        detail: 'fixture',
        efforts: ['off', 'minimal', 'medium', 'high', 'xhigh', 'max'],
      },
      { id: 'fixture/fast', name: 'Fixture Fast', detail: 'fixture', efforts: [] },
    ],
    current: { model: 'fixture/base', effort: 'medium' },
  });
});
it.each([
  [claude, 'fixture-claude', '--effort'],
  [pi, 'fixture/think', '--thinking'],
] as const)('includes selected model and effort in the terminal command (%#)', (adapter, model, flag) => {
  const ref = {
    ...ctx(),
    directory: import.meta.dirname,
    fresh: false,
    heartbeat: 0,
    nativeSessionId: 'example',
    model,
    effort: 'high',
  };
  const command = adapter.terminalCommand(ref);
  expect(command).toContain(`--model '${model}'`);
  expect(command).toContain(`${flag} 'high'`);
});
it('Claude applies launch settings and SDK controls, and rolls back a rejected effort after switching models', async () => {
  const p = await claude.open({ ...ctx(), modelChoice: { model: 'fixture-deep', effort: 'high' } });
  const read = async () => JSON.parse((await p.run({ text: 'model-state', images: [] })).text);
  try {
    expect(await read()).toEqual({ model: 'fixture-deep', effort: 'high', controls: [] });
    await expect(p.applyModel({ model: 'fixture-claude', effort: 'high' })).rejects.toThrow('fixture refusal');
    expect(await read()).toEqual({
      model: 'fixture-deep',
      effort: 'high',
      controls: ['set_model', 'apply_flag_settings', 'set_model', 'apply_flag_settings'],
    });
    await p.applyModel({ model: 'fixture-claude', effort: 'low' });
    expect(await read()).toMatchObject({ model: 'fixture-claude', effort: 'low' });
  } finally {
    await p.close();
  }
});
it('pi uses RPC to change model and effort, rolls back silently clamped effort, and can restore defaults', async () => {
  const p = await pi.open({ ...ctx(), modelChoice: { model: 'fixture/think', effort: 'max' } });
  const read = async () => JSON.parse((await p.run(input)).text);
  try {
    expect(await read()).toMatchObject({
      model: 'fixture/think',
      effort: 'max',
      changes: ['set_model', 'set_thinking_level'],
    });
    await expect(p.applyModel({ model: 'fixture/fast', effort: 'high' })).rejects.toThrow('pi 未套用指定的思考強度');
    expect(await read()).toMatchObject({ model: 'fixture/think', effort: 'max' });
    await p.applyModel({ model: null, effort: null });
    expect(await read()).toMatchObject({ model: 'fixture/base', effort: 'medium' });
  } finally {
    await p.close();
  }
});
it('pi can keep the resumed process after a startup model switch is rejected', async () => {
  const p = await pi.open({
    ...ctx(),
    nativeSessionId: transcript,
    modelChoice: { model: 'fixture/fast', effort: 'high' },
  });
  try {
    expect(p.modelWarning?.message).toBe('pi 未套用指定的思考強度');
    expect(JSON.parse((await p.run(input)).text)).toMatchObject({ model: 'fixture/base', effort: 'medium' });
  } finally {
    await p.close();
  }
});
it('registers every agent kind with a terminal resume command', async () => {
  for (const kind of BUILTIN_AGENT_KINDS.filter((kind) => AGENT_INFO[kind].canHandoff)) {
    const a = adapters[kind];
    expect(a.kind).toBe(kind);
    const ref = { ...ctx(), directory: import.meta.dirname, fresh: false, heartbeat: 0 };
    expect(a.terminalCommand({ ...ref, nativeSessionId: 'example' })).toContain(
      kind === 'pi' ? '--session' : '--resume',
    );
    expect(await a.terminalOccupied(ref)).toBe(false);
  }
});
it.each([null, 'tip'])('pi clones only a legacy copy without a checkpoint or a verified tip (%s)', async (position) => {
  const context = { ...ctx(), nativeSessionId: transcript, forkPending: true, nativePosition: position };
  const process = await pi.open(context);
  try {
    const result = await process.run({ text: 'copy-fixture', images: [] });
    expect(result.ok).toBe(true);
    const { calls } = JSON.parse(result.text);
    expect(calls).toContainEqual({ type: 'clone' });
    expect(calls).not.toContainEqual(expect.objectContaining({ type: 'fork' }));
    if (position) expect(calls).toContainEqual({ type: 'get_entries', since: position });
    expect(process.nativeSessionId).not.toBe(context.nativeSessionId);
    expect(context.onSessionId).toHaveBeenCalledWith(process.nativeSessionId);
  } finally {
    await process.close();
  }
});
it('Claude SDK sends MCP credentials on stdin only and correlates permission results across turns', async () => {
  const context = ctx();
  const p = await claude.open(context);
  try {
    for (let i = 0; i < 2; i++) {
      const result = await p.run(input);
      expect(result.ok).toBe(true);
      expect(JSON.parse(result.text)).toMatchObject({
        configured: true,
        permission: { behavior: 'deny', message: expect.stringContaining('使用者沒有回答') },
        images: [{ type: 'image', source: { media_type: 'image/png', data: 'YWJj' } }],
      });
    }
    expect(context.onSessionId).toHaveBeenCalledWith(p.nativeSessionId);
  } finally {
    await p.close();
  }
});
it('Claude interrupts the active stream-json turn and shuts down on EOF', async () => {
  const c = ctx();
  const p = await claude.open(c);
  try {
    const result = p.run({ ...input, text: 'wait-for-interrupt' });
    await vi.waitFor(() => expect(c.onSessionId).toHaveBeenCalled());
    await p.interrupt();
    expect((await result).ok).toBe(false);
  } finally {
    await p.close();
  }
});
it('pi starts without an appended platform prompt and waits for agent_settled, preserving U+2028 and images', async () => {
  const c = { ...ctx(), nativeSessionId: transcript };
  const p = await pi.open(c);
  try {
    const r = await p.run(input);
    expect(r.ok).toBe(true);
    const result = JSON.parse(r.text);
    expect(result).toMatchObject({
      text: input.text,
      images: [{ type: 'image', data: 'YWJj', mimeType: 'image/png' }],
    });
    expect(result.args).toEqual(['--mode', 'rpc', '--session', transcript, '-e', expect.stringContaining('pi-fork.')]);
    expect(p.nativeSessionId).toBe(transcript);
  } finally {
    await p.close();
  }
});
it('pi confirm and select ask, input/editor cancel, and notify needs no reply', async () => {
  const c = ctx();
  c.ask.mockImplementation(async ({ title }) =>
    title === 'pi 想問你：Clear?' ? 'no' : title === 'pi 想問你：Pick' ? '1' : null,
  );
  const p = await pi.open(c);
  try {
    const result = await p.run({ ...input, text: 'dialogs' });
    expect(c.ask).toHaveBeenCalledTimes(3);
    expect(c.ask).toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'confirm', detail: 'All messages', timeout_ms: 5000 }),
    );
    expect(c.ask).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: 'select',
        options: [
          { id: '0', label: 'One', role: 'choice' },
          { id: '1', label: 'Two', role: 'choice' },
        ],
      }),
    );
    expect(JSON.parse(result.text)).toEqual(
      Object.fromEntries(
        Object.entries({
          confirm: { confirmed: false },
          select: { value: 'Two' },
          input: { cancelled: true },
          editor: { cancelled: true },
          cancel: { cancelled: true },
        }).map(([id, response]) => [id, { type: 'extension_ui_response', id, ...response }]),
      ),
    );
  } finally {
    await p.close();
  }
});
it('pi correlates abort and prompt replies by id when they arrive in reverse order', async () => {
  const c = ctx();
  const p = await pi.open(c);
  try {
    const result = p.run({ ...input, text: 'wait-for-interrupt' });
    await vi.waitFor(() => expect(c.onSessionId).toHaveBeenCalled());
    await p.interrupt();
    expect(await result).toMatchObject({ ok: false, error: 'pi 已中止這一輪' });
  } finally {
    await p.close();
  }
});
it('pi extension registers a direct HTTP MCP server from child-only environment', () => {
  const c = ctx();
  vi.stubEnv(mcpEnv.url, c.mcp.url);
  vi.stubEnv(mcpEnv.token, c.mcp.token);
  const registerMcpServer = vi.fn();
  try {
    extension({ registerMcpServer });
    expect(registerMcpServer.mock.calls[0][0]).toBe('sakkan');
    const config = registerMcpServer.mock.calls[0][1];
    expect(config.url).toBe(c.mcp.url);
    expect(config.type).toBe('streamable-http');
    expect(config.exposure).toBe('direct');
    expect(config.headers.Authorization === `Bearer ${c.mcp.token}`).toBe(true);
  } finally {
    vi.unstubAllEnvs();
  }
});
it.each(['win32', 'linux', 'darwin'] as const)('kills the entire process tree on %s', async (os) => {
  const child = new EventEmitter();
  const launch = vi.fn(() => child);
  const kill = vi.fn(() => true as const);
  const done = killTree(123, os, kill, launch as never);
  if (os === 'win32') {
    expect(launch).toHaveBeenCalledWith('taskkill.exe', ['/T', '/F', '/PID', '123'], {
      windowsHide: true,
      stdio: 'ignore',
    });
    child.emit('close', 0);
  } else expect(kill).toHaveBeenCalledWith(-123, 'SIGKILL');
  await done;
});
