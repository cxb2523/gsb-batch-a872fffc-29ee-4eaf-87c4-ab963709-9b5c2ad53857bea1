import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { agent, session } from '../../shared/tests/fixtures';
import { Avatar } from '../src/comments/AgentMenu';
import { menuAgents } from '../src/comments/menuAgents';

it('lists installed kinds plus kinds with conversations in menu order', () => {
  const old = { ...agent, kind: 'claude-code' as const };
  const unused = { ...agent, id: 'unused', kind: 'agy' as const };
  const rows = (used: boolean) =>
    menuAgents([unused, old], used ? [{ ...session, agent_id: old.id }] : [], ['pi', 'codex']);
  expect(rows(false).map((r) => r.name)).toEqual(['pi', 'Codex']);
  expect(rows(true).map((r) => r.kind)).toEqual(['claude-code', 'pi', 'codex']);
  expect(rows(true)[0].saved?.id).toBe(old.id);
});
it('separates external identity from its name and uses the first Unicode character after connection', () => {
  const pending = { ...agent, kind: 'external' as const, id: 'pending' };
  const ready = { ...pending, id: 'ready', name: '🌷cursor', external_connected_at: agent.created_at };
  expect(menuAgents([pending, ready], [], ['pi']).map((a) => a.name)).toEqual([
    'pi',
    '🌷cursor',
    '其他 agent（還沒接上）',
  ]);
  expect(renderToStaticMarkup(<Avatar agent={pending} />)).toContain('>?</span>');
  expect(renderToStaticMarkup(<Avatar agent={ready} />)).toContain('>🌷</span>');
});
