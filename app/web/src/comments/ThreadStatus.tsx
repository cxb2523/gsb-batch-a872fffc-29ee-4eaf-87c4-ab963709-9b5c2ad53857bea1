import { useEffect, useState } from 'react';
import type { ThreadSummary } from '@sakkan/shared';
import { durationLabel } from '../ui/duration';

function Elapsed({ since }: { since: string }) {
  const [time, setTime] = useState(Date.now);
  useEffect(() => {
    const tick = () => setTime(Date.now());
    const timer = setInterval(tick, 1000);
    return () => clearInterval(timer);
  }, []);
  return ` ${durationLabel(Math.max(0, (time - Date.parse(since)) / 1000), true)}`;
}

export function ThreadStatus({ state, working_since }: Pick<ThreadSummary, 'state' | 'working_since'>) {
  if (state === 'asking') return <div className="thread-status asking-status">等你允許</div>;
  if (state === 'waiting') return <div className="thread-status">排隊中</div>;
  if (state !== 'working') return null;
  return (
    <div className="thread-status">
      <span className="typing" aria-hidden="true">
        <i />
        <i />
        <i />
      </span>
      <span>處理中{working_since && <Elapsed key={working_since} since={working_since} />}</span>
    </div>
  );
}
