import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import { SAKKAN_AUTHOR, type Agent, type Message, type ThreadSummary } from '@sakkan/shared';
import { MessageText } from '../src/comments/MessageText';
import { Handoff } from '../src/comments/Handoff';
import { Bubble } from '../src/comments/Bubble';
import type { Scene } from '../src/canvas/geometry';
import { ThreadCard } from '../src/comments/Thread';
vi.mock('../src/comments/Composer', () => ({ MarkBox: () => null }));
const agent = { kind: 'pi', name: '畫師' } as Agent;
it('marks only Sakkan messages with a faint style and 14px Info icon', () => {
  const text = (author: string | null) =>
    renderToStaticMarkup(<MessageText agent={agent} message={{ role: 'agent', author, text: '說明' } as Message} />);
  expect(text(SAKKAN_AUTHOR)).toMatch(/sakkan-message.*width="14".*height="14".*Sakkan.*說明/);
  expect(text(null)).not.toContain('sakkan-message');
  expect(text('ink')).not.toContain('<svg');
});
it('handoff has a 14px terminal button and disables it while a managed turn is running', () => {
  const button = (busy: boolean) =>
    renderToStaticMarkup(<Handoff kind="pi" work="work" session="session" busy={busy} />);
  expect(button(false)).toContain('title="交給終端"');
  expect(button(false)).toContain('width="14"');
  expect(button(false)).not.toContain('disabled');
  expect(button(true)).toContain('disabled');
  expect(button(true)).toContain('title="做完這一則再交"');
});
it('a replied thread allows handoff once its session is idle, but not during an early tool reply', () => {
  const t = { id: 'thread', session_id: 'session', work_id: 'work', state: 'replied' } as ThreadSummary;
  function button(mode: 'idle' | 'managed') {
    const scene = { sessions: [{ id: t.session_id, writer_mode: mode }] } as Scene;
    const html = renderToStaticMarkup(
      <ThreadCard
        t={t}
        agent={agent}
        scene={scene}
        view={{ x: 0, y: 0, scale: 1 }}
        size={{ width: 800, height: 600 }}
        bubble={{ x: 10, y: 10, w: 30, h: 30 }}
      />,
    );
    return html.match(/<button[^>]*class="handoff"[^>]*>/)?.[0];
  }
  expect(button('managed')).toMatch(/title="做完這一則再交".*disabled/);
  expect(button('idle')).toContain('title="交給終端"');
  expect(button('idle')).not.toContain('disabled');
});
it('shows queued, elapsed or legacy working status at the bottom of the messages', () => {
  const started = '2026-11-25T17:00:00.000Z';
  const t = { id: 'thread', work_id: 'work', session_id: 'session', last_message: { role: 'user' } } as ThreadSummary;
  const html = (state: ThreadSummary['state'], working_since: string | null) =>
    renderToStaticMarkup(
      <ThreadCard
        t={{ ...t, state, working_since }}
        agent={agent}
        scene={{ sessions: [] } as unknown as Scene}
        view={{ x: 0, y: 0, scale: 1 }}
        size={{ width: 800, height: 600 }}
        bubble={{ x: 10, y: 10, w: 30, h: 30 }}
      />,
    );
  vi.useFakeTimers({ now: new Date('2026-11-25T17:59:59.000Z') });
  try {
    expect(html('waiting', null)).toMatch(/thread-messages[^>]*>.*排隊中.*thread-reply/);
    expect(html('working', started)).toMatch(/typing.*<i><\/i><i><\/i><i><\/i>.*處理中 59:59/);
    vi.advanceTimersByTime(1000);
    expect(html('working', started)).toContain('處理中 1:00:00');
    expect(html('working', null)).toMatch(/typing.*>處理中</);
    expect(html('replied', started)).not.toContain('處理中');
  } finally {
    vi.useRealTimers();
  }
});
it('shows User as the default user message author', () => {
  expect(
    renderToStaticMarkup(<MessageText agent={agent} message={{ role: 'user', text: '草稿' } as Message} />),
  ).toContain('>User</small>');
});
it.each([
  ['skipped', 'idle', '未送出'],
  ['resolved', 'idle', '已處理、無回覆'],
  ['working', 'managed', 'spinner'],
  ['waiting', 'idle', 'clock'],
  ['waiting', 'attached', '正在終端使用中'],
  ['replied', 'idle', 'reply-dot'],
  ['asking', 'idle', 'permission-mark'],
] as const)(
  '%s bubble identifies the agent, with two faces only after a reply or question',
  (state, writer_mode, marker) => {
    const html = renderToStaticMarkup(
      <Bubble
        thread={{ id: 'test', session_id: 's', state, unread: true, anchor_x: 1, anchor_y: 1 } as ThreadSummary}
        agent={agent}
        scene={{ sessions: [{ id: 's', writer_mode }] } as Scene}
        view={{ x: 0, y: 0, scale: 1 }}
        size={{ width: 1, height: 1 }}
      />,
    );
    expect(html).toContain('av-pi');
    expect(html).toContain(marker);
    if (state === 'replied' || state === 'asking') expect(html).toMatch(/av-user.*>U<.*av-pi/);
    else expect(html).not.toContain('av-user');
    if (state === 'skipped' || state === 'resolved') expect(html).not.toMatch(/class="(?:clock|spinner|reply-dot)/);
  },
);
