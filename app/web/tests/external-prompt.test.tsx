import { isValidElement, type ReactElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from '../src/api/client';
import { toast } from '../src/api/workspace';
import {
  buildExternalMcpJson,
  copyExternalPrompt,
  ExternalPrompt,
  extractMcpConnection,
} from '../src/comments/ExternalPrompt';

// Drive successive renders of ExternalPrompt in node while preserving real hooks for renderToStaticMarkup.
const hooks = vi.hoisted(() => {
  let slots: unknown[] | null = null;
  let at = 0;
  function ref<T>(current: T) {
    return (slots![at++] ??= { current }) as { current: T };
  }
  return {
    mount<T>(component: () => T) {
      const own: unknown[] = [];
      return () => {
        slots = own;
        at = 0;
        try {
          return component();
        } finally {
          slots = null;
        }
      };
    },
    active: () => slots !== null,
    useRef: ref,
    useState<T>(initial: T) {
      const state = ref(initial);
      return [
        state.current,
        (value: T | ((prev: T) => T)) => {
          state.current = typeof value === 'function' ? (value as (prev: T) => T)(state.current) : value;
        },
      ] as const;
    },
  };
});

vi.mock('react', async (load) => {
  const actual = await load<typeof import('react')>();
  return {
    ...actual,
    useRef: <T,>(initial: T) => (hooks.active() ? hooks.useRef(initial) : actual.useRef(initial)),
    useState: <T,>(initial: T) => (hooks.active() ? hooks.useState(initial) : actual.useState(initial)),
  };
});

vi.mock('../src/api/client', () => ({
  api: vi.fn(),
}));

vi.mock('../src/api/workspace', () => ({
  run: (fn: () => Promise<unknown>) => fn(),
  toast: vi.fn(),
}));

const activeUrl = 'http://127.0.0.1:8800/mcp/active';
const activeToken = 'workspace-token-abc';
const activePrompt = `Sakkan 是我用來和 agent 一起審閱美術作品的本機開放畫布。
請用 Streamable HTTP 連到固定入口的 MCP 接口：
${activeUrl}
請加上這個 HTTP 標頭：
Authorization: Bearer ${activeToken}
連上後先呼叫 sakkan_info 了解畫布用法。`;

const workUrl = 'http://127.0.0.1:8800/mcp/works/w-123/agents/a-456';
const workToken = 'secret-token-xyz';
const workPrompt = `Sakkan 是我用來和 agent 一起審閱美術作品的本機開放畫布。
請用 Streamable HTTP 連到這個作品的 MCP 接口：
${workUrl}
請加上這個 HTTP 標頭：
Authorization: Bearer ${workToken}
連上後先呼叫 sakkan_info 了解畫布用法。`;

const formatJson = (url: string, token: string) =>
  JSON.stringify(
    {
      mcpServers: {
        sakkan: {
          url,
          headers: {
            Authorization: `Bearer ${token}`,
          },
        },
      },
    },
    null,
    2,
  );

const expectedActiveJson = formatJson(activeUrl, activeToken);
const expectedWorkJson = formatJson(workUrl, workToken);

function elements(node: ReactNode): ReactElement<Record<string, unknown>>[] {
  if (Array.isArray(node)) return node.flatMap(elements);
  return isValidElement<{ children?: ReactNode }>(node)
    ? [node as ReactElement<Record<string, unknown>>, ...elements(node.props.children)]
    : [];
}

function findButton(tree: ReactNode, label: string) {
  const button = elements(tree).find((el) => el.type === 'button' && el.props.children === label);
  expect(button, `expected button "${label}"`).toBeDefined();
  return button!;
}

const writeText = vi.fn();

beforeEach(() => {
  vi.mocked(api).mockReset();
  vi.mocked(toast).mockReset();
  writeText.mockReset();
  writeText.mockResolvedValue(undefined);
  vi.stubGlobal('navigator', { clipboard: { writeText } });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('ExternalPrompt', () => {
  it('renders scope segmented control (defaulting to active), helper copy, action buttons, and footer tip', () => {
    const html = renderToStaticMarkup(<ExternalPrompt work="w-123" />);
    expect(html).toContain('<strong>接上其他 agent</strong>');
    expect(html).toContain('class="external-prompt-scope" role="tablist"');
    expect(html).toContain('role="tab" aria-selected="true">跟隨目前畫布</button>');
    expect(html).toContain('role="tab" aria-selected="false">只限這個作品</button>');
    expect(html).toContain(
      '固定入口網址，設一次永久通用（Antigravity / Cursor / Claude Desktop 推薦），會自動跟隨你目前開啟的畫布。',
    );
    expect(html).toContain('class="external-prompt-actions"');
    expect(html).toContain('>複製提示詞</button>');
    expect(html).toContain('class="secondary">複製 MCP JSON</button>');
    expect(html).toContain(
      '<p class="external-prompt-tip">提示：開放給 AI 的外部工具／生圖 MCP 越多，畫布能力上限越高</p>',
    );
  });

  it('extracts MCP connection and builds formatted JSON for both workspaceMcpPrompt and externalPrompt payloads', () => {
    expect(extractMcpConnection({ url: activeUrl, token: activeToken, prompt: 'inline omitted' })).toEqual({
      url: activeUrl,
      token: activeToken,
    });
    expect(extractMcpConnection({ agent: { id: 'a-456' }, prompt: workPrompt })).toEqual({
      url: workUrl,
      token: workToken,
    });
    expect(buildExternalMcpJson({ url: activeUrl, token: activeToken, prompt: activePrompt })).toBe(expectedActiveJson);
    expect(buildExternalMcpJson({ agent: { id: 'a-456' }, prompt: workPrompt })).toBe(expectedWorkJson);
    expect(buildExternalMcpJson(workPrompt)).toBe(expectedWorkJson);

    const mockPrompt = `Sakkan 本機畫布。\nStreamable HTTP：${workUrl}\nAuthorization: Bearer <展示模式>\n`;
    expect(JSON.parse(buildExternalMcpJson(mockPrompt)!)).toEqual({
      mcpServers: {
        sakkan: {
          url: workUrl,
          headers: { Authorization: 'Bearer <展示模式>' },
        },
      },
    });

    expect(buildExternalMcpJson('missing connection details')).toBeNull();
  });

  it('defaults to active scope (workspaceMcpPrompt) and copies /mcp/active prompt and MCP JSON', async () => {
    vi.mocked(api).mockResolvedValue({ url: activeUrl, token: activeToken, prompt: activePrompt });
    const previews: string[] = [];

    await copyExternalPrompt('w-123', 'prompt', (text) => previews.push(text));
    expect(api).toHaveBeenLastCalledWith('workspaceMcpPrompt', {});
    expect(previews.at(-1)).toBe(activePrompt);
    expect(writeText).toHaveBeenLastCalledWith(activePrompt);
    expect(toast).toHaveBeenLastCalledWith('已複製');

    await copyExternalPrompt('w-123', 'json', (text) => previews.push(text));
    expect(api).toHaveBeenLastCalledWith('workspaceMcpPrompt', {});
    expect(previews.at(-1)).toBe(expectedActiveJson);
    expect(writeText).toHaveBeenLastCalledWith(expectedActiveJson);
    expect(toast).toHaveBeenLastCalledWith('已複製 MCP JSON');
  });

  it('supports work scope (externalPrompt) for single-work prompt and MCP JSON', async () => {
    vi.mocked(api).mockResolvedValue({ agent: { id: 'a-456' }, prompt: workPrompt });
    const previews: string[] = [];

    await copyExternalPrompt('w-123', 'prompt', (text) => previews.push(text), 'work');
    expect(api).toHaveBeenLastCalledWith('externalPrompt', { params: { id: 'w-123' } });
    expect(previews.at(-1)).toBe(workPrompt);
    expect(writeText).toHaveBeenLastCalledWith(workPrompt);
    expect(toast).toHaveBeenLastCalledWith('已複製');

    await copyExternalPrompt('w-123', 'json', (text) => previews.push(text), 'work');
    expect(api).toHaveBeenLastCalledWith('externalPrompt', { params: { id: 'w-123' } });
    expect(previews.at(-1)).toBe(expectedWorkJson);
    expect(writeText).toHaveBeenLastCalledWith(expectedWorkJson);
    expect(toast).toHaveBeenLastCalledWith('已複製 MCP JSON');
  });

  it('switches scopes cleanly, clears stale preview, and switches API endpoint to externalPrompt', async () => {
    vi.mocked(api)
      .mockResolvedValueOnce({ url: activeUrl, token: activeToken, prompt: activePrompt })
      .mockResolvedValueOnce({ agent: { id: 'a-456' }, prompt: workPrompt });

    const render = hooks.mount(() => ExternalPrompt({ work: 'w-123' }));
    let tree = render();

    // Default scope copies /mcp/active MCP JSON
    await (findButton(tree, '複製 MCP JSON').props.onClick as () => Promise<void>)();
    tree = render();
    expect(api).toHaveBeenLastCalledWith('workspaceMcpPrompt', {});
    expect(elements(tree).find((el) => el.type === 'pre')?.props.children).toBe(expectedActiveJson);

    // Clicking the already-active tab keeps current preview
    (findButton(tree, '跟隨目前畫布').props.onClick as () => void)();
    tree = render();
    expect(elements(tree).find((el) => el.type === 'pre')?.props.children).toBe(expectedActiveJson);

    // Switching to single-work scope clears preview and swaps description
    (findButton(tree, '只限這個作品').props.onClick as () => void)();
    tree = render();
    expect(findButton(tree, '跟隨目前畫布').props['aria-selected']).toBe(false);
    expect(findButton(tree, '只限這個作品').props['aria-selected']).toBe(true);
    expect(elements(tree).some((el) => el.type === 'pre')).toBe(false);
    expect(
      elements(tree).some(
        (el) => el.props.children === '只綁定這張畫布的獨立網址與 Token，適合限制外部 AI 只碰單一作品。',
      ),
    ).toBe(true);

    // Copying in work scope calls externalPrompt for w-123
    await (findButton(tree, '複製 MCP JSON').props.onClick as () => Promise<void>)();
    tree = render();
    expect(api).toHaveBeenLastCalledWith('externalPrompt', { params: { id: 'w-123' } });
    expect(elements(tree).find((el) => el.type === 'pre')?.props.children).toBe(expectedWorkJson);

    // Switching back to active scope clears the single-work token preview
    (findButton(tree, '跟隨目前畫布').props.onClick as () => void)();
    tree = render();
    expect(elements(tree).some((el) => el.type === 'pre')).toBe(false);
  });

  it('ignores stale in-flight preview updates if the user switches scope before the request finishes', async () => {
    let resolveActive!: (value: { url: string; token: string; prompt: string }) => void;
    vi.mocked(api).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveActive = resolve as typeof resolveActive;
        }),
    );

    const render = hooks.mount(() => ExternalPrompt({ work: 'w-123' }));
    let tree = render();

    const copyTask = (findButton(tree, '複製 MCP JSON').props.onClick as () => Promise<void>)();
    tree = render();

    // User switches to work scope while workspaceMcpPrompt is still pending
    (findButton(tree, '只限這個作品').props.onClick as () => void)();
    resolveActive({ url: activeUrl, token: activeToken, prompt: activePrompt });
    await copyTask;

    tree = render();
    expect(findButton(tree, '只限這個作品').props['aria-selected']).toBe(true);
    expect(elements(tree).some((el) => el.type === 'pre')).toBe(false);
  });

  it('still previews and shows fallback toast when clipboard access fails', async () => {
    vi.mocked(api).mockResolvedValue({ url: activeUrl, token: activeToken, prompt: activePrompt });
    writeText.mockRejectedValueOnce(new Error('denied'));
    let preview = '';

    await copyExternalPrompt('w-123', 'json', (text) => {
      preview = text;
    });
    expect(preview).toBe(expectedActiveJson);
    expect(toast).toHaveBeenCalledWith('無法使用剪貼簿，請選取 MCP JSON 複製');
  });
});
