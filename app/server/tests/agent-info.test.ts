import { expect } from 'vitest';
import { MCP_SERVER_NAME, PERMISSIONS } from '@sakkan/shared';
import { externalPrompt, instructions, workspaceExternalPrompt } from '../src/mcp/instructions.js';
import { test } from './fixture.js';
import { scene } from './agent-fixture.js';
import { connect } from './mcp-fixture.js';

test('MCP initialize returns the full Sakkan guide covering every tool', async ({ f }) => {
  const { id, agent } = await scene(f);
  const { client } = await connect(f, id, agent.id);
  expect(client.getServerVersion()?.name).toBe(MCP_SERVER_NAME);
  const guide = client.getInstructions();
  expect(guide).toBe(instructions);
  expect(guide?.split('\n')[0]).toBe(
    `Sakkan is the user's local canvas for reviewing artwork with agents; call the ${MCP_SERVER_NAME} tool sakkan_info if you only see this first line.`,
  );
  expect(guide).toContain('higher your capability ceiling on this canvas');
  expect(guide).toContain('no image tool is available');
  const { tools } = await client.listTools();
  expect(tools).toHaveLength(23);
  for (const tool of tools) {
    expect(guide).toContain(tool.name);
  }
});

test.for(PERMISSIONS)('sakkan_info returns the full Sakkan guide at %s permission', async (access, { f }) => {
  const { id, agent, permission } = await scene(f);
  await permission(access);
  const { call } = await connect(f, id, agent.id);
  expect((await call('sakkan_info')).content).toEqual([{ type: 'text', text: instructions }]);
});

test('externalPrompt stays minimal while covering connection, guide, claim, reply, and resolve', () => {
  const url = 'http://127.0.0.1:8800/mcp/works/w1/agents/a1';
  const token = '0123456789abcdef0123456789abcdef';
  const prompt = externalPrompt(url, token);
  expect(prompt).toContain(url);
  expect(prompt).toContain(`Authorization: Bearer ${token}`);
  for (const keyword of [
    'sakkan_info',
    'get_feedback',
    'claim: true',
    'reply',
    'thread_id',
    'resolve',
    'message_ids',
    '能力上限就越高',
    '加掛生圖工具',
  ]) {
    expect(prompt).toContain(keyword);
  }
});

test('workspaceExternalPrompt explains auto-follow active work and open-tool-ceiling guidance', () => {
  const url = 'http://127.0.0.1:8800/mcp/active';
  const token = 'a'.repeat(64);
  const prompt = workspaceExternalPrompt(url, token);
  expect(prompt).toContain(url);
  expect(prompt).toContain(`Authorization: Bearer ${token}`);
  for (const keyword of [
    '自動跟隨',
    'sakkan_info',
    'get_feedback',
    'claim: true',
    'reply',
    'thread_id',
    'resolve',
    'message_ids',
    '能力上限就越高',
    '加掛生圖工具',
  ]) {
    expect(prompt).toContain(keyword);
  }
});
