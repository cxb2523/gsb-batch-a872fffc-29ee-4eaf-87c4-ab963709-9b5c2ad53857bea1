import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { InputBinding } from '@sakkan/shared';
import { EmptyHint } from '../src/canvas/Canvas';

const rightClick: InputBinding = {
  type: 'mouse',
  button: 'right',
  gesture: 'click',
  ctrl: false,
  shift: false,
  alt: false,
  meta: false,
};

describe('EmptyHint', () => {
  it('renders Ctrl shortcuts and comment binding on non-Mac platforms when empty', () => {
    const html = renderToStaticMarkup(<EmptyHint hidden={false} commentBinding={rightClick} platform="other" />);
    expect(html).toContain('class="empty-hint"');
    expect(html).not.toContain('invisible');
    expect(html).not.toContain('<button');
    expect(html).toContain('把圖片、PSD、網頁或文件拖進來（或 Ctrl+V 貼上），或右鍵點一下跟 agent 說話');
    expect(html).toContain(
      '<span class="empty-hint-sub" style="font-size:var(--size-xs);opacity:0.72">兩張圖疊在一起就是活圖層 · 空白處點兩下看對話清單 · Ctrl+K 搜尋畫布 · 按 ? 看快捷鍵</span>',
    );
  });

  it('renders macOS command symbols when platform is mac or navigator.platform is MacIntel', () => {
    const explicit = renderToStaticMarkup(<EmptyHint hidden={false} commentBinding={rightClick} platform="mac" />);
    expect(explicit).toContain('把圖片、PSD、網頁或文件拖進來（或 ⌘V 貼上），或右鍵點一下跟 agent 說話');
    expect(explicit).toContain('兩張圖疊在一起就是活圖層 · 空白處點兩下看對話清單 · ⌘K 搜尋畫布 · 按 ? 看快捷鍵');

    const prev = Object.getOwnPropertyDescriptor(globalThis.navigator, 'platform');
    Object.defineProperty(globalThis.navigator, 'platform', { configurable: true, value: 'MacIntel' });
    try {
      const detected = renderToStaticMarkup(<EmptyHint hidden={false} commentBinding={rightClick} />);
      expect(detected).toContain('（或 ⌘V 貼上）');
      expect(detected).toContain('⌘K 搜尋畫布');
    } finally {
      if (prev) Object.defineProperty(globalThis.navigator, 'platform', prev);
    }
  });

  it('omits the comment hint when no comment binding is configured', () => {
    const html = renderToStaticMarkup(<EmptyHint hidden={false} platform="other" />);
    expect(html).toContain('<span>把圖片、PSD、網頁或文件拖進來（或 Ctrl+V 貼上）</span>');
    expect(html).not.toContain('跟 agent 說話');
  });

  it('marks the hint invisible immediately when the canvas has items', () => {
    const html = renderToStaticMarkup(<EmptyHint hidden={true} commentBinding={rightClick} platform="other" />);
    expect(html).toContain('class="empty-hint invisible"');
  });
});
