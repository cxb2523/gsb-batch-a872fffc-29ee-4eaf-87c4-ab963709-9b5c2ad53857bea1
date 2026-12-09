import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AGENT_INFO } from '@sakkan/shared';
import type { Scene } from '../src/canvas/geometry';
import { AgentMenu, agentMenuHint } from '../src/comments/AgentMenu';
import type { MenuAgent } from '../src/comments/menuAgents';

const defaultRows: MenuAgent[] = [
  { key: 'claude-code', kind: 'claude-code', name: AGENT_INFO['claude-code'].name },
  { key: 'pi', kind: 'pi', name: AGENT_INFO.pi.name },
  { key: 'agy', kind: 'agy', name: AGENT_INFO.agy.name },
  { key: 'codex', kind: 'codex', name: AGENT_INFO.codex.name },
  { key: 'ext-1', kind: 'external', name: 'Cursor' },
];

let currentRows: MenuAgent[] = defaultRows;

vi.mock('../src/comments/useAgentMenu', () => ({
  useAgentMenu: () => ({
    menu: true,
    branch: null,
    setBranch: vi.fn(),
    left: false,
    busy: false,
    ref: { current: null },
    main: { current: null },
    rows: currentRows,
    choose: vi.fn(),
    create: vi.fn(),
    toggle: vi.fn(),
    position: vi.fn(),
  }),
}));

beforeEach(() => {
  currentRows = defaultRows;
});

const scene = {
  work: { id: 'w1' },
  agents: [],
  sessions: [],
} as unknown as Scene;

function branchMarkup(html: string, id: string) {
  const match = html.match(new RegExp(`data-branch="${id}"[\\s\\S]*?<\\/div>`));
  expect(match, `expected branch ${id}`).not.toBeNull();
  return match![0];
}

describe('AgentMenu inline hints', () => {
  it('shows subtle inline hints for abbreviated pi and agy names in the right-click menu', () => {
    const html = renderToStaticMarkup(<AgentMenu scene={scene} target={{ agentId: null, sessionId: null }} context />);

    expect(html).toContain('<small>交給誰？</small>');
    expect(html).not.toContain('agent-empty-hint');

    const piRow = branchMarkup(html, 'pi');
    expect(piRow).toContain('>pi<span class="agent-hint" aria-hidden="true">終端 agent</span></span>');
    expect(piRow).not.toContain('<small>');

    const agyRow = branchMarkup(html, 'agy');
    expect(agyRow).toContain('>agy<span class="agent-hint" aria-hidden="true">Antigravity</span></span>');
    expect(agyRow).not.toContain('<small>');
  });

  it('keeps self-explanatory agents (Claude Code, Codex, external) clean without hints', () => {
    const html = renderToStaticMarkup(<AgentMenu scene={scene} target={{ agentId: null, sessionId: null }} context />);

    for (const id of ['claude-code', 'codex', 'ext-1']) {
      const rowHtml = branchMarkup(html, id);
      expect(rowHtml).not.toContain('agent-hint');
    }

    expect(branchMarkup(html, 'claude-code')).toContain('<span>Claude Code</span>');
    expect(branchMarkup(html, 'codex')).toContain('<span>Codex</span>');
    expect(branchMarkup(html, 'ext-1')).toContain('<span>Cursor</span>');
  });

  it('does not add redundant hints when an agent already uses a custom display name', () => {
    expect(agentMenuHint({ kind: 'pi', name: 'pi' })).toBe('終端 agent');
    expect(agentMenuHint({ kind: 'agy', name: 'agy' })).toBe('Antigravity');
    expect(agentMenuHint({ kind: 'pi', name: '自訂終端' })).toBeUndefined();
    expect(agentMenuHint({ kind: 'agy', name: 'Antigravity' })).toBeUndefined();
    expect(agentMenuHint({ kind: 'claude-code', name: 'Claude Code' })).toBeUndefined();
    expect(agentMenuHint({ kind: 'codex', name: 'Codex' })).toBeUndefined();
  });

  it('shows the 1-line empty hint right above 接上其他 agent ONLY when rows.length === 0', () => {
    currentRows = [];
    const emptyContextHtml = renderToStaticMarkup(
      <AgentMenu scene={scene} target={{ agentId: null, sessionId: null }} context />,
    );
    const hintHtml = '<p class="agent-empty-hint">未偵測到本機 CLI，可點下方接上 Antigravity、Cursor 等 AI</p>';
    expect(emptyContextHtml).toContain(hintHtml);
    expect(emptyContextHtml).not.toContain('<small>交給誰？</small>');
    expect(emptyContextHtml.indexOf(hintHtml)).toBeLessThan(emptyContextHtml.indexOf('data-branch="connect"'));

    const emptyPickerHtml = renderToStaticMarkup(
      <AgentMenu scene={scene} target={{ agentId: null, sessionId: null }} />,
    );
    expect(emptyPickerHtml).toContain(hintHtml);
    expect(emptyPickerHtml.indexOf(hintHtml)).toBeLessThan(emptyPickerHtml.indexOf('data-branch="connect"'));

    currentRows = [defaultRows[0]];
    const singleBuiltinHtml = renderToStaticMarkup(
      <AgentMenu scene={scene} target={{ agentId: null, sessionId: null }} context />,
    );
    expect(singleBuiltinHtml).not.toContain('agent-empty-hint');
  });
});
