import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { expect, vi } from 'vitest';
import { AGENT_INFO, BUILTIN_AGENT_KINDS } from '@sakkan/shared';
import { adapters } from '../src/agents/registry.js';
import * as hooks from '../src/agents/hook-client.js';
import registerSakkan from '../src/agents/pi-extension.js';
import type { BridgeConfig } from '../src/agents/terminal-files.js';
import { createServer } from '../src/http/app.js';
import { mcpAgentToken } from '../src/http/security.js';
import { environment } from '../src/works/environment.js';
import { programRoot } from '../src/works/paths.js';
import { conversation, uploadImage } from './discussion-fixture.js';
import { test, host } from './fixture.js';

for (const kind of BUILTIN_AGENT_KINDS.filter((kind) => AGENT_INFO[kind].canHandoff)) {
  test(`regenerates terminal handoff files for ${kind} after migrating a legacy work`, async ({ f }) => {
    const { id, agent, session } = await conversation(f, kind);
    const image = await uploadImage(f, id, 'reference.png');
    await f.app.close();

    const legacyRoot = join(dirname(f.env.root), 'ParallelWorks');
    const legacyPlatform = join(legacyRoot, '.parallel');
    const legacyTokenPath = join(legacyPlatform, 'token');
    renameSync(f.env.platform, join(f.env.root, '.parallel'));
    renameSync(f.env.root, legacyRoot);
    const oldFiles = join(legacyPlatform, 'agents', agent.id);
    mkdirSync(oldFiles, { recursive: true });
    if (kind === 'claude-code') {
      writeFileSync(join(oldFiles, 'mcp.json'), JSON.stringify({ mcpServers: { parallel: {} } }));
      writeFileSync(join(oldFiles, 'settings.json'), JSON.stringify({ hooks: { Stop: [legacyTokenPath] } }));
    } else {
      writeFileSync(
        join(oldFiles, 'pi-bridge.mjs'),
        `export default pi => pi.registerMcpServer('parallel', { tokenPath: ${JSON.stringify(legacyTokenPath)} });`,
      );
    }

    const env = environment(f.dir);
    const open = vi.fn(() => {
      throw new Error('test must not launch an agent');
    });
    const { app, works } = await createServer(env, { adapters: { ...adapters, [kind]: { ...adapters[kind], open } } });
    try {
      const headers = { host, cookie: `sakkan=${f.cookie}` };
      works.get(id);
      const blob = await app.inject({ url: `/api/works/${id}/blobs/${image.version.blob_sha}`, headers });
      expect(blob.statusCode).toBe(200);
      expect(blob.headers['content-type']).toBe('image/png');

      const response = await app.inject({
        method: 'POST',
        url: `/api/works/${id}/sessions/${session.id}/handoff`,
        headers,
      });
      expect(response.statusCode).toBe(200);
      const { command } = response.json();
      const directory = join(env.platform, 'agents', agent.id, id);
      const tokenPath = join(env.platform, 'token');
      const scopedToken = mcpAgentToken(readFileSync(tokenPath, 'utf8'), id, agent.id);
      expect(command).toContain(directory);
      expect(command).not.toMatch(/ParallelWorks|\.parallel/);
      expect(open).not.toHaveBeenCalled();
      if (kind === 'claude-code') {
        const mcpPath = join(directory, 'mcp.json');
        const settingsPath = join(directory, 'settings.json');
        expect(command).toContain(mcpPath);
        expect(command).toContain(settingsPath);
        const mcp = JSON.parse(readFileSync(mcpPath, 'utf8'));
        expect(Object.keys(mcp.mcpServers)).toEqual(['sakkan']);
        expect(mcp.mcpServers.sakkan.url).toContain(`/works/${id}/agents/${agent.id}`);
        expect(mcp.mcpServers.sakkan.headers.Authorization).toBe(`Bearer ${scopedToken}`);
        const hook = JSON.parse(readFileSync(settingsPath, 'utf8')).hooks.Stop[0].hooks[0].command;
        expect(hook).toContain(join(programRoot, 'app', 'server', 'dist', 'agents', 'claude-stop-hook.js'));
        expect(hook).toContain(tokenPath);
        expect(hook).not.toMatch(/ParallelWorks|\.parallel/);
      } else {
        const bridgePath = join(directory, 'pi-bridge.mjs');
        expect(command).toContain(bridgePath);
        const source = readFileSync(bridgePath, 'utf8');
        const url = pathToFileURL(join(programRoot, 'app', 'server', 'dist', 'agents', 'pi-extension.js')).href;
        expect(source).toContain(`import sakkan from ${JSON.stringify(url)}`);
        expect(source).not.toMatch(/ParallelWorks|\.parallel/);
        const config: BridgeConfig = JSON.parse(source.match(/sakkan\(pi, (\{.*\})\)/)![1]);
        expect(config).toMatchObject({ tokenPath, work: id, agent: agent.id, mcpToken: scopedToken });
        const calls: { name: string; url: string; authorization: string }[] = [];
        type Handler = Parameters<NonNullable<Parameters<typeof registerSakkan>[0]['on']>>[1];
        const handlers = new Map<string, Handler>();
        const post = vi.spyOn(hooks, 'postHook').mockResolvedValue({});
        try {
          registerSakkan(
            {
              registerMcpServer: (name, server) =>
                calls.push({ name, url: server.url, authorization: server.headers.Authorization }),
              on: (name, fn) => {
                handlers.set(name, fn);
              },
            },
            config,
          );
          const ctx = {
            sessionManager: { getSessionId: () => session.id, getSessionFile: () => undefined, getBranch: () => [] },
          };
          await handlers.get('session_start')!({}, ctx);
          expect(calls).toEqual([
            {
              name: 'sakkan',
              url: expect.stringContaining(`/works/${id}/agents/${agent.id}`),
              authorization: `Bearer ${scopedToken}`,
            },
          ]);
          await handlers.get('session_shutdown')!({}, ctx);
        } finally {
          post.mockRestore();
        }
      }
    } finally {
      await app.close();
    }
  });
}
