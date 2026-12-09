import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Check, ChevronRight, X } from 'lucide-react';
import type { Agent, ProgressStep, ThreadProgress as Snapshot } from '@sakkan/shared';
import { durationLabel } from '../ui/duration';
import { toggleProgress, useProgress } from './progress';

function Elapsed({ since, active, endedAt }: { since: string; active: boolean; endedAt?: number }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!active) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [active]);
  const end = active ? now : endedAt;
  return end === undefined ? null : (
    <span className="elapsed">{durationLabel(Math.max(0, (end - Date.parse(since)) / 1000), true)}</span>
  );
}
function StepIcon({ status }: { status: ProgressStep['status'] }) {
  return (
    <span
      className={`step-icon ${status}`}
      role="img"
      aria-label={{ running: '執行中', done: '完成', error: '失敗' }[status]}
    >
      {status === 'running' ? <span className="dot-spin" /> : status === 'done' ? <Check size={13} /> : <X size={13} />}
    </span>
  );
}
function ThinkingSnippet({ text }: { text: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const follow = useRef(true);
  const tail = text.trim().slice(-600);
  useLayoutEffect(() => {
    const el = ref.current;
    if (follow.current && el) el.scrollTop = el.scrollHeight;
  }, [tail]);
  if (!tail) return null;
  return (
    <div
      className="thinking-snippet"
      ref={ref}
      onScroll={({ currentTarget: el }) => {
        follow.current = el.scrollHeight - el.scrollTop - el.clientHeight < 2;
      }}
    >
      {tail}
    </div>
  );
}
export function ThreadProgress({ progress, agent }: { progress: Snapshot; agent: Agent }) {
  const display = useProgress((s) => s.display[progress.thread_id]);
  const expanded = display?.expanded ?? progress.active;
  return (
    <>
      <div className="process-box">
        <button
          type="button"
          className="process-summary"
          aria-expanded={expanded}
          onClick={() => toggleProgress(progress.thread_id)}
        >
          <ChevronRight size={12} className="chev" aria-hidden="true" />
          <StepIcon status={progress.active ? 'running' : 'done'} />
          <span className="process-label">{progress.summary || (progress.active ? '處理中' : '已完成')}</span>
          <Elapsed
            key={progress.started_at}
            since={progress.started_at}
            active={progress.active}
            endedAt={display?.endedAt}
          />
        </button>
        {expanded && (
          <div className="process-body">
            <ThinkingSnippet text={progress.thinking} />
            {progress.steps.map((step) => (
              <div className="step-row" key={step.id}>
                <StepIcon status={step.status} />
                <span>
                  {step.title}
                  {step.detail && <small>{step.detail}</small>}
                </span>
              </div>
            ))}
          </div>
        )}
      </div>
      {progress.active && progress.text && (
        <article className="thread-streaming">
          <small className={`author-${agent.kind}`}>{agent.name}</small>
          <p>
            {progress.text}
            <span className="cursor-blink" aria-hidden="true" />
          </p>
        </article>
      )}
    </>
  );
}
