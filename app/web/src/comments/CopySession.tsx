import { Copy } from 'lucide-react';
import { useState } from 'react';
import type { Agent } from '@sakkan/shared';
import { api } from '../api/client';
import { run, showCommand, toast } from '../api/workspace';

type Props = { work: string; session: string; kind: Agent['kind']; hasNative: boolean };
export function CopySession({ work, session, kind, hasNative }: Props) {
  const [pending, setPending] = useState(false);
  if (kind === 'external') return null;
  const label = hasNative ? '複製對話資訊' : '送出一則留言後才會有 Session ID';
  async function copy() {
    setPending(true);
    try {
      const { text } = await api('sessionInfo', { params: { id: work, session_id: session } });
      try {
        await navigator.clipboard.writeText(text);
        toast('已複製對話資訊，貼給終端或桌面 App 就能找這段 session');
      } catch {
        showCommand(text);
      }
    } finally {
      setPending(false);
    }
  }
  return (
    <button
      type="button"
      className="session-copy"
      title={label}
      aria-label={label}
      disabled={!hasNative || pending}
      onPointerDown={(e) => e.stopPropagation()}
      onClick={() => run(copy)}
    >
      <Copy size={14} />
    </button>
  );
}
