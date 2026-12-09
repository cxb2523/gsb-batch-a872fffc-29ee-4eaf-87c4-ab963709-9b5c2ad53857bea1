import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import { AGENT_COLORS, AGENT_INFO, AGENT_KINDS, type Agent } from '@sakkan/shared';
import type { Scene } from '../src/canvas/geometry';
import { AgentMenu, Avatar } from '../src/comments/AgentMenu';
import { Handoff } from '../src/comments/Handoff';

vi.mock('../src/comments/useAgentMenu', () => ({
  useAgentMenu: () => ({
    menu: true,
    branch: null,
    rows: ['agy', 'codex'].map((key) => ({ key, kind: key, name: AGENT_INFO[key as 'agy' | 'codex'].name })),
    ref: { current: null },
    main: { current: null },
  }),
}));

it('provides installed agy in the agent menu with the shared name, avatar and color', () => {
  const scene = { agents: [], sessions: [] } as unknown as Scene;
  const menu = renderToStaticMarkup(createElement(AgentMenu, { scene, target: { agentId: '', sessionId: '' } }));
  expect(menu).toMatch(/av-agy[^>]+linear-gradient\(140deg,#ecdcff,#b28cf2\);color:#2a1450[^>]*>A<\/span><span>agy/);
  expect(AGENT_COLORS.agy).toBe('#c9a4ff');
  expect(AGENT_INFO.agy.canHandoff).toBe(false);
});

it('lists installed Codex with its own avatar', () => {
  const scene = { agents: [], sessions: [] } as unknown as Scene;
  const menu = renderToStaticMarkup(createElement(AgentMenu, { scene, target: { agentId: '', sessionId: '' } }));
  expect(menu).toMatch(
    /av-codex[^>]+linear-gradient\(140deg,#dbe6ff,#8eaef5\);color:#0f2147[^>]*>Cx<\/span><span>Codex/,
  );
  expect(AGENT_COLORS.codex).toBe('#9fb8f5');
  expect(AGENT_INFO.codex.canHandoff).toBe(false);
});

it('keeps Claude Code and pi avatars and hides handoff only when the agent does not support it', () => {
  expect(renderToStaticMarkup(createElement(Avatar, { kind: 'claude-code' }))).toContain('av-claude-code">C</span>');
  expect(renderToStaticMarkup(createElement(Avatar, { kind: 'pi' }))).toContain('av-pi">π</span>');
  const render = (kind: Agent['kind']) =>
    renderToStaticMarkup(createElement(Handoff, { work: 'w', session: 's', busy: false, kind }));
  for (const kind of AGENT_KINDS) {
    if (AGENT_INFO[kind].canHandoff) expect(render(kind)).toContain('交給終端');
    else expect(render(kind)).toBe('');
  }
});
