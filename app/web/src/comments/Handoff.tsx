import { SquareTerminal } from 'lucide-react';
import { AGENT_INFO, type Agent } from '@sakkan/shared';
import { api } from '../api/client';
import { run, showCommand, toast } from '../api/workspace';
import { useState } from 'react';

export function Handoff({
  work,
  session,
  busy,
  kind,
}: {
  work: string;
  session: string;
  busy: boolean;
  kind: Agent['kind'];
}) {
  const [pending, setPending] = useState(false);
  if (!AGENT_INFO[kind].canHandoff) return null;
  const label = busy ? '做完這一則再交' : '交給終端';
  async function handoff() {
    setPending(true);
    try {
      const { command } = await api('handoff', { params: { id: work, session_id: session } });
      try {
        await navigator.clipboard.writeText(command);
        toast('已複製，貼到終端就能接著聊');
      } catch {
        showCommand(command);
      }
    } finally {
      setPending(false);
    }
  }
  return (
    <button
      type="button"
      className="handoff"
      title={label}
      aria-label={label}
      disabled={busy || pending}
      onPointerDown={(e) => e.stopPropagation()}
      onClick={() => run(handoff)}
    >
      <SquareTerminal size={14} />
    </button>
  );
}
