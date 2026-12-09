import { useRef, useState } from 'react';
import { MCP_SERVER_NAME } from '@sakkan/shared';
import { api } from '../api/client';
import { run, toast } from '../api/workspace';

export type ExternalPromptData = { prompt: string; url?: string; token?: string; agent?: unknown };
export type ExternalPromptMode = 'prompt' | 'json';
export type ExternalPromptScope = 'active' | 'work';

const SCOPE_OPTIONS: ReadonlyArray<{ id: ExternalPromptScope; label: string; description: string }> = [
  {
    id: 'active',
    label: '跟隨目前畫布',
    description:
      '固定入口網址，設一次永久通用（Antigravity / Cursor / Claude Desktop 推薦），會自動跟隨你目前開啟的畫布。',
  },
  {
    id: 'work',
    label: '只限這個作品',
    description: '只綁定這張畫布的獨立網址與 Token，適合限制外部 AI 只碰單一作品。',
  },
];

export function extractMcpConnection(data: ExternalPromptData): { url: string; token: string } | null {
  const url = data.url?.trim() || data.prompt.match(/https?:\/\/[^\s"'<>]+/)?.[0];
  const token = data.token?.trim() || data.prompt.match(/Authorization:\s*Bearer\s+([^\r\n]+)/i)?.[1]?.trim();
  return url && token ? { url, token } : null;
}

export function buildExternalMcpJson(data: string | ExternalPromptData): string | null {
  const conn = extractMcpConnection(typeof data === 'string' ? { prompt: data } : data);
  if (!conn) return null;
  return JSON.stringify(
    {
      mcpServers: {
        [MCP_SERVER_NAME]: {
          url: conn.url,
          headers: {
            Authorization: `Bearer ${conn.token}`,
          },
        },
      },
    },
    null,
    2,
  );
}

export async function copyExternalPrompt(
  work: string,
  mode: ExternalPromptMode,
  setPreview: (text: string) => void,
  scope: ExternalPromptScope = 'active',
): Promise<void> {
  const data: ExternalPromptData =
    scope === 'active' ? await api('workspaceMcpPrompt', {}) : await api('externalPrompt', { params: { id: work } });
  if (mode === 'json') {
    const json = buildExternalMcpJson(data);
    if (!json) {
      setPreview(data.prompt);
      toast('無法解析 MCP 連線資訊');
      return;
    }
    setPreview(json);
    try {
      await navigator.clipboard.writeText(json);
      toast('已複製 MCP JSON');
    } catch {
      toast('無法使用剪貼簿，請選取 MCP JSON 複製');
    }
    return;
  }
  setPreview(data.prompt);
  try {
    await navigator.clipboard.writeText(data.prompt);
    toast('已複製');
  } catch {
    toast('無法使用剪貼簿，請選取提示詞複製');
  }
}

export function ExternalPrompt({ work }: { work: string }) {
  const [scope, setScope] = useState<ExternalPromptScope>('active');
  const [preview, setPreview] = useState('');
  const [pending, setPending] = useState(false);
  const requestRef = useRef(0);
  const current = SCOPE_OPTIONS.find((option) => option.id === scope) ?? SCOPE_OPTIONS[0];

  function selectScope(next: ExternalPromptScope) {
    if (next === scope) return;
    requestRef.current += 1;
    setScope(next);
    setPreview('');
    setPending(false);
  }

  async function handleCopy(mode: ExternalPromptMode) {
    if (pending) return;
    const requestId = ++requestRef.current;
    const activeScope = scope;
    setPending(true);
    try {
      await copyExternalPrompt(
        work,
        mode,
        (text) => {
          if (requestRef.current === requestId) setPreview(text);
        },
        activeScope,
      );
    } finally {
      if (requestRef.current === requestId) setPending(false);
    }
  }

  return (
    <>
      <strong>接上其他 agent</strong>
      <div className="external-prompt-scope" role="tablist" aria-label="連線範圍">
        {SCOPE_OPTIONS.map((option) => (
          <button
            key={option.id}
            type="button"
            role="tab"
            aria-selected={scope === option.id}
            onClick={() => selectScope(option.id)}
          >
            {option.label}
          </button>
        ))}
      </div>
      <p>{current.description}</p>
      <div className="external-prompt-actions">
        <button type="button" disabled={pending} onClick={() => run(() => handleCopy('prompt'))}>
          複製提示詞
        </button>
        <button type="button" className="secondary" disabled={pending} onClick={() => run(() => handleCopy('json'))}>
          複製 MCP JSON
        </button>
      </div>
      {preview && <pre tabIndex={0}>{preview}</pre>}
      <p className="external-prompt-tip">提示：開放給 AI 的外部工具／生圖 MCP 越多，畫布能力上限越高</p>
    </>
  );
}
