import { readFileSync } from 'node:fs';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, expect, it, vi } from 'vitest';
import { DEFAULT_BACKGROUND } from '@sakkan/shared';
import { item, work } from '../src/api/fixtures';
import { useSpace } from '../src/api/workspace';
import { world, type Scene, type Tile } from '../src/canvas/geometry';
import { BackgroundMenu, fitAllItems, fitAllView, resetZoomTo100 } from '../src/ui/BackgroundMenu';
import { FolderField, suggestWorksDir } from '../src/ui/FolderField';
import { artistShortcuts, InputPanel } from '../src/ui/InputMenu';
import { SettingsButton, shouldOpenShortcutsKey } from '../src/ui/SettingsWindow';
import { Setup } from '../src/ui/Setup';

vi.mock('../src/api/client', async (load) => ({
  ...(await load<typeof import('../src/api/client')>()),
  api: vi.fn().mockResolvedValue({}),
}));

afterEach(() => {
  vi.unstubAllGlobals();
  useSpace.setState({ scene: null, view: { x: 0, y: 0, scale: 1 } });
});

it('Proposal 1: renders setup eyebrow, plain-language hints, and one-click SakkanWorks path suggestion', () => {
  const html = renderToStaticMarkup(
    <Setup info={{ agent_dir: '', works_dir: '', source: 'setup', can_pick: true }} onReady={() => {}} />,
  );
  expect(html).toContain('SAKKAN · IMAGENATION IS ALL YOU NEED');
  expect(html).toContain('還沒有設定檔時，先選任一個現有資料夾即可，隨時可改。');
  expect(html).toContain('所有作品的存放位置（輸入新資料夾名稱會自動建立）。');
  expect(html).not.toContain('folder-suggestion');

  expect(suggestWorksDir('C:\\workspace\\agent')).toBe('C:\\workspace\\agent\\SakkanWorks');
  expect(suggestWorksDir('C:\\workspace\\agent\\')).toBe('C:\\workspace\\agent\\SakkanWorks');
  expect(suggestWorksDir('C:\\')).toBe('C:\\SakkanWorks');
  expect(suggestWorksDir('C:/workspace/agent')).toBe('C:/workspace/agent/SakkanWorks');
  expect(suggestWorksDir('/Users/alice/agent')).toBe('/Users/alice/agent/SakkanWorks');
  expect(suggestWorksDir('/Users/alice/agent/')).toBe('/Users/alice/agent/SakkanWorks');
  expect(suggestWorksDir('/')).toBe('/SakkanWorks');
  expect(suggestWorksDir('   ')).toBe('');

  const withSuggestion = renderToStaticMarkup(
    <FolderField
      which="works"
      value=""
      canPick={false}
      isSetup
      suggestedPath="C:\workspace\agent\SakkanWorks"
      onChange={() => {}}
    />,
  );
  expect(withSuggestion).toContain('class="folder-suggestion"');
  expect(withSuggestion).toContain('直接設為 C:\\workspace\\agent\\SakkanWorks');

  const alreadyFilled = renderToStaticMarkup(
    <FolderField
      which="works"
      value="C:\CustomWorks"
      canPick={false}
      isSetup
      suggestedPath="C:\workspace\agent\SakkanWorks"
      onChange={() => {}}
    />,
  );
  expect(alreadyFilled).not.toContain('folder-suggestion');
});

it('Proposal 3: updates Settings button tooltip and gates ? shortcut outside editable inputs and modals', () => {
  const html = renderToStaticMarkup(<SettingsButton />);
  expect(html).toContain('title="設定（按 ? 查看快捷鍵）"');
  expect(html.match(/<button\b/g)).toHaveLength(1);

  class FakeElement {
    constructor(readonly kind: 'div' | 'input' | 'textarea' | 'editable') {}
    closest(sel: string) {
      return (this.kind === 'input' || this.kind === 'textarea') && sel.includes(this.kind) ? this : null;
    }
    get isContentEditable() {
      return this.kind === 'editable';
    }
  }
  vi.stubGlobal('Element', FakeElement);
  let hasModal = false;
  vi.stubGlobal('document', {
    querySelector: () => (hasModal ? {} : null),
  });

  const base = {
    key: '?',
    code: 'Slash',
    shiftKey: true,
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    defaultPrevented: false,
    isComposing: false,
    repeat: false,
    target: new FakeElement('div') as unknown as EventTarget,
  };
  expect(shouldOpenShortcutsKey(base)).toBe(true);
  expect(shouldOpenShortcutsKey({ ...base, code: 'IntlRo', shiftKey: false })).toBe(true);
  expect(shouldOpenShortcutsKey({ ...base, key: '/', shiftKey: false })).toBe(false);
  expect(shouldOpenShortcutsKey({ ...base, ctrlKey: true })).toBe(false);
  expect(shouldOpenShortcutsKey({ ...base, metaKey: true })).toBe(false);
  expect(shouldOpenShortcutsKey({ ...base, altKey: true })).toBe(false);
  expect(shouldOpenShortcutsKey({ ...base, defaultPrevented: true })).toBe(false);
  expect(shouldOpenShortcutsKey({ ...base, isComposing: true })).toBe(false);
  expect(shouldOpenShortcutsKey({ ...base, repeat: true })).toBe(false);
  expect(shouldOpenShortcutsKey({ ...base, target: new FakeElement('input') as unknown as EventTarget })).toBe(false);
  expect(shouldOpenShortcutsKey({ ...base, target: new FakeElement('textarea') as unknown as EventTarget })).toBe(
    false,
  );
  expect(shouldOpenShortcutsKey({ ...base, target: new FakeElement('editable') as unknown as EventTarget })).toBe(
    false,
  );
  hasModal = true;
  expect(shouldOpenShortcutsKey(base)).toBe(false);
});

it.each([
  ['Win32', ['Alt+G', 'Alt+H', 'I', 'Ctrl+K']],
  ['MacIntel', ['⌥G', '⌥H', 'I', '⌘K']],
] as const)('Proposal 3: displays all 4 artist shortcuts in InputPanel on %s', (platform, chips) => {
  vi.stubGlobal('navigator', { platform });
  expect(artistShortcuts().map((s) => s.chip)).toEqual(chips);
  const html = renderToStaticMarkup(<InputPanel area={{ current: null }} close={() => {}} />);
  expect(html).toContain('aria-label="畫師工具與搜尋"');
  for (const name of ['黑白明度檢查', '水平鏡像翻轉', '吸色滴管', '搜尋畫布']) expect(html).toContain(name);
  for (const chip of chips) expect(html).toContain(`<span class="input-chip">${chip}</span>`);
  const section = html.match(/<section class="input-group" aria-label="畫師工具與搜尋">[\s\S]*?<\/section>/)?.[0] ?? '';
  expect(section).not.toContain('input-remove');
  expect(section).not.toContain('input-add');
});

it('Proposal 4a: renders clickable zoom button, resets to 100% on single click, and fits live items on double click', () => {
  const w = work('縮放測試');
  const t1: Tile = { ...item(w.id, 'a1'), id: 'i1', x: 100, y: 100, w: 800, h: 600, current_version: null };
  const t2: Tile = { ...item(w.id, 'a2'), id: 'i2', x: 1300, y: 500, w: 600, h: 400, current_version: null };
  const hidden: Tile = {
    ...item(w.id, 'a3'),
    id: 'i3',
    x: 9000,
    y: 9000,
    w: 500,
    h: 500,
    hidden: true,
    current_version: null,
  };
  const scene: Scene = {
    work: w,
    items: [t1, t2, hidden],
    layers: [],
    threads: [],
    agents: [],
    sessions: [],
    permissions: [],
    seq: 1,
  };
  useSpace.setState({ scene, view: { x: -120, y: 80, scale: 1.5 } });

  const html = renderToStaticMarkup(<BackgroundMenu id={w.id} setting={DEFAULT_BACKGROUND} />);
  expect(html).toMatch(
    /<button type="button" class="glass pill zoom" title="點一下重設 100%，點兩下適配全部物件"[^>]*>100%<\/button>/,
  );
  const homeCss = readFileSync(new URL('../src/home.css', import.meta.url), 'utf8');
  const zoomRule = homeCss.match(/\.zoom\s*\{[^}]*\}/)?.[0] ?? '';
  expect(zoomRule).not.toContain('pointer-events: none');

  const size = { width: 1280, height: 800 };
  const center = { x: size.width / 2, y: size.height / 2 };
  const before = useSpace.getState().view;
  resetZoomTo100(size);
  const reset = useSpace.getState().view;
  expect(reset.scale).toBe(1);
  expect(world(center, reset).x).toBeCloseTo(world(center, before).x);
  expect(world(center, reset).y).toBeCloseTo(world(center, before).y);

  fitAllItems(size);
  const fitted = useSpace.getState().view;
  expect(fitted.scale).toBeGreaterThan(0.1);
  expect(fitted.scale).toBeLessThan(1);
  // Bounding box of t1+t2 is x:[100..1900], y:[100..900] -> center (1000, 500); hidden item at 9000 is excluded.
  expect(world(center, fitted).x).toBeCloseTo(1000, 3);
  expect(world(center, fitted).y).toBeCloseTo(500, 3);
  expect(100 * fitted.scale + fitted.x).toBeGreaterThanOrEqual(63.9);
  expect(1900 * fitted.scale + fitted.x).toBeLessThanOrEqual(1280 - 63.9);

  // Empty canvas (or only hidden items) falls back to resetting zoom to 100% around viewport center.
  const emptyFitted = fitAllView([hidden], { x: 50, y: -30, scale: 1.8 }, size);
  expect(emptyFitted.scale).toBe(1);
  expect(world(center, emptyFitted).x).toBeCloseTo(world(center, { x: 50, y: -30, scale: 1.8 }).x);
  expect(world(center, emptyFitted).y).toBeCloseTo(world(center, { x: 50, y: -30, scale: 1.8 }).y);
});
