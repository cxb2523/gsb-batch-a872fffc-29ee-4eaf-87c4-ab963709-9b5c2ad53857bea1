import { afterEach, expect, it, vi } from 'vitest';
import { useImageDrop } from '../src/canvas/useImageDrop';
import { uploadFile } from '../src/api/client';

const effects = vi.hoisted(() => ({ clean: undefined as (() => void) | undefined }));
vi.mock('react', async (importOriginal) => ({
  ...(await importOriginal<typeof import('react')>()),
  useEffect: (fn: () => () => void) => {
    effects.clean = fn();
  },
}));
vi.mock('../src/api/client', () => ({ uploadFile: vi.fn().mockResolvedValue(undefined) }));
vi.mock('../src/api/workspace', () => ({
  run: (fn: () => Promise<unknown>) => void fn(),
  useSpace: { getState: () => ({ view: { x: 20, y: -10, scale: 2 } }) },
}));
afterEach(() => {
  effects.clean?.();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

it.for([
  { isPaste: false, name: 'readme.MD' },
  { isPaste: true, name: 'readme.markdown' },
])('places $name at the world-space mouse position on drop or paste (paste=$isPaste)', async ({ isPaste, name }) => {
  vi.stubGlobal('document', new EventTarget());
  vi.stubGlobal('HTMLInputElement', class {});
  vi.stubGlobal('HTMLTextAreaElement', class {});
  const mouse = { current: { x: 140, y: 250 } };
  const onDrop = useImageDrop('work', mouse);
  const content = '# 讀我';
  const file = new File([content], name);
  if (isPaste) {
    const paste = Object.assign(new Event('paste', { cancelable: true }), { clipboardData: { files: [file] } });
    document.dispatchEvent(paste);
    expect(paste.defaultPrevented).toBe(true);
  } else {
    const drop = { clientX: 100, clientY: 150, dataTransfer: { files: [file] }, preventDefault: vi.fn() };
    onDrop(drop as unknown as Parameters<typeof onDrop>[0]);
    expect(drop.preventDefault).toHaveBeenCalledOnce();
  }
  const point = isPaste ? { x: 60, y: 130 } : { x: 40, y: 80 };
  expect(uploadFile).toHaveBeenCalledExactlyOnceWith(
    'work',
    expect.objectContaining({ name, type: 'text/markdown' }),
    isPaste,
    point,
  );
  expect(await vi.mocked(uploadFile).mock.calls[0][1].text()).toBe(content);
});
