import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { PermissionRequest, WorkSummary } from '@sakkan/shared';
import { PermissionPrompt, keepPermissionOpen, permissionPosition } from '../src/comments/PermissionPrompt';
import { permissionResult, PermissionResult } from '../src/comments/PermissionResult';
import { ThreadStatus } from '../src/comments/ThreadStatus';
import { commentEvent } from '../src/api/commentEvents';
import { useSpace, applyWorkSummary } from '../src/api/workspace';
import { work } from '../src/api/fixtures';
import type { Scene } from '../src/canvas/geometry';

vi.mock('../src/comments/AgentMenu', () => ({
  Avatar: ({ kind }: { kind: string }) => <span className={`avatar ${kind}`} />,
}));
vi.mock('../src/comments/state', () => ({
  useComments: { getState: () => ({ threadId: null }), setState: vi.fn() },
}));
vi.mock('../src/api/client', () => ({ api: vi.fn() }));

const ask = {
  id: 'ask-1',
  session_id: 'session-1',
  kind: 'tool',
  title: 'Claude Code 想要執行指令',
  detail: 'npm test',
  options_json: [
    { id: 'allow', label: '允許', role: 'allow' },
    { id: 'always', label: '以後都允許', role: 'always' },
    { id: 'deny', label: '拒絕', role: 'deny' },
  ],
  default_option: 'deny',
  status: 'pending',
  choice: null,
  created_at: '2026-11-25T17:00:00.000Z',
  answered_at: null,
} as PermissionRequest;

describe('permission request presentation and events', () => {
  it('positions beside the bubble, opposite the open thread, and within the viewport', () => {
    const size = { width: 1280, height: 800 };
    const bubble = { x: 600, y: 200, w: 38, h: 38 };
    expect(permissionPosition(bubble, size, 250, false).x).toBe(648);
    expect(permissionPosition(bubble, size, 250, true).x).toBe(250);
    expect(permissionPosition({ x: 4, y: 790, w: 38, h: 38 }, size, 250, false)).toEqual({ x: 52, y: 538, width: 340 });
  });
  it('renders only the earliest request, reports the remainder, and marks the default deny focus', () => {
    const html = renderToStaticMarkup(
      <PermissionPrompt
        requests={[ask, { ...ask, id: 'ask-2' }]}
        workId="work-1"
        agent="claude-code"
        agentName="Claude Code"
        sessionTitle="繪圖"
        bubble={{ x: 600, y: 200, w: 38, h: 38 }}
        threadOpen={false}
        size={{ width: 1280, height: 800 }}
      />,
    );
    expect(html).toContain('還有 1 個');
    expect(html.match(/permission-card/g)).toHaveLength(1);
    expect(html).toContain('aria-label="權限詢問"');
    expect(html).toContain('data-default-option="deny"');
    expect(html).toContain('npm test');
  });
  it('does not dismiss for outside-pointer or Escape events', () => {
    const outside = { stopPropagation: vi.fn() };
    keepPermissionOpen(outside);
    expect(outside.stopPropagation).toHaveBeenCalledOnce();
    const escape = { key: 'Escape', preventDefault: vi.fn(), stopPropagation: vi.fn() };
    keepPermissionOpen(escape);
    expect(escape.preventDefault).toHaveBeenCalledOnce();
    expect(escape.stopPropagation).toHaveBeenCalledOnce();
  });
  it('updates the scene on permission.created and permission.updated', () => {
    const scene = {
      sessions: [{ id: ask.session_id }],
      permissions: [],
    } as unknown as Scene;
    const created = commentEvent(scene, { type: 'permission.created', seq: 1, payload: ask });
    expect(created?.permissions).toEqual([ask]);
    const answered = {
      ...ask,
      status: 'answered',
      choice: 'allow',
      answered_at: '2026-11-25T17:10:00.000Z',
    } as PermissionRequest;
    const updated = commentEvent(created!, { type: 'permission.updated', seq: 2, payload: answered });
    expect(updated?.permissions).toEqual([answered]);
  });
  it('renders asking status and permission results in the conversation timeline', () => {
    expect(renderToStaticMarkup(<ThreadStatus state="asking" working_since={null} />)).toContain('等你允許');
    const answered = {
      ...ask,
      status: 'answered',
      choice: 'allow',
      answered_at: '2026-11-25T17:10:00.000Z',
    } as PermissionRequest;
    expect(permissionResult(answered)).toBe('你允許了：執行指令 npm test');
    expect(renderToStaticMarkup(<PermissionResult request={answered} />)).toContain('你允許了：執行指令 npm test');
    expect(permissionResult({ ...answered, status: 'cancelled', choice: null })).toContain('已取消：');
    expect(permissionResult({ ...answered, status: 'expired', choice: null })).toContain('逾時：');
  });
  it('updates work-list asking state from a work.summary payload', () => {
    const summary = { ...work('等待權限'), asking: true, busy: true } as WorkSummary;
    useSpace.setState({ active: [summary], archived: [] });
    applyWorkSummary({ ...summary, asking: false, busy: false });
    expect(useSpace.getState().active[0]).toMatchObject({ asking: false, busy: false });
    applyWorkSummary({ ...summary, asking: true, busy: false });
    expect(useSpace.getState().active[0]).toMatchObject({ asking: true, busy: false });
  });
});
