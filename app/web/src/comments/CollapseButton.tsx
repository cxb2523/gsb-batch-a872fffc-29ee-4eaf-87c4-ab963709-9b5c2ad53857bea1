import type { SyntheticEvent } from 'react';
import { X } from 'lucide-react';
import type { ThreadSummary } from '@sakkan/shared';
import { run } from '../api/workspace';
import { collapseThread } from './collapse';

// The offset puts the button 6px left of and above the bubble's top-left corner.
const outside = 6;
export function CollapseButton({ thread: t, height }: { thread: ThreadSummary; height: number }) {
  const keep = (e: SyntheticEvent) => e.stopPropagation();
  return (
    <button
      className="bubble-collapse"
      style={{ left: -outside, top: -height - outside }}
      aria-label="收起氣泡"
      title="收起氣泡"
      onPointerDown={keep}
      onClick={(e) => {
        keep(e);
        run(() => collapseThread(t));
      }}
    >
      <X size={10} />
    </button>
  );
}
