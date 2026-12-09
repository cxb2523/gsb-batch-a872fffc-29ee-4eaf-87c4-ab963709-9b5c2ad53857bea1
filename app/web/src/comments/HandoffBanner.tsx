import { useId, useState } from 'react';
import { ChevronRight, CornerUpLeft } from 'lucide-react';
import type { ThreadHandoff } from '@sakkan/shared';
import type { Scene } from '../canvas/geometry';
import { Avatar } from './AgentMenu';
import { useThreadList } from './useThreadList';

export function HandoffBanner({ handoff, scene }: { handoff: ThreadHandoff; scene: Scene }) {
  const [expanded, setExpanded] = useState(false);
  const summaryId = useId();
  const { choose } = useThreadList();
  const original = scene.threads.find((t) => t.id === handoff.from_thread_id);
  return (
    <section className="handoff-banner" aria-label="交接摘要">
      <div className="handoff-banner-row">
        <Avatar kind={handoff.from_agent_kind} agent={scene.agents.find((a) => a.id === handoff.from_agent_id)} />
        <strong>接手自 {handoff.from_agent_name}</strong>
        {original && (
          <button type="button" className="link" onClick={() => choose(original)}>
            <CornerUpLeft size={12} />
            看原對話
          </button>
        )}
      </div>
      <button
        type="button"
        className="handoff-disclosure"
        aria-expanded={expanded}
        aria-controls={summaryId}
        onClick={() => setExpanded(!expanded)}
      >
        <ChevronRight size={13} />
        {expanded ? '收起交班單' : '展開交班單'}
      </button>
      <pre id={summaryId} hidden={!expanded} tabIndex={0} aria-label="交班單全文">
        {handoff.summary}
      </pre>
    </section>
  );
}
