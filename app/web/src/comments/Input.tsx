import { useLayoutEffect, useRef } from 'react';
import { run } from '../api/workspace';
import { assignedKey } from '../input/match';
import { traceKey, observeInput, type InputAction } from '../input/trace';
import { ArrowUp } from 'lucide-react';
import { SlashMenu, type SlashContext, type SlashHandle } from './SlashMenu';
export function CommentInput({
  value,
  onChange,
  onSend,
  placeholder,
  disabledReason,
  hint,
  focusKey,
  slashContext,
}: {
  value: string;
  onChange: (text: string) => void;
  onSend: InputAction;
  placeholder: string;
  disabledReason?: string;
  hint?: string;
  focusKey?: unknown;
  slashContext?: SlashContext;
}) {
  const slash = useRef<SlashHandle>(null);
  const ref = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => {
    ref.current?.focus({ preventScroll: true });
  }, [focusKey]);
  useLayoutEffect(() => {
    const el = ref.current!;
    el.style.height = 'auto';
    el.style.height = Math.min(140, el.scrollHeight) + 'px';
  }, [value]);
  return (
    <div className="comment-entry">
      <textarea
        ref={ref}
        className="comment-input"
        rows={1}
        value={value}
        placeholder={placeholder}
        aria-label={placeholder}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => {
          const event = e.nativeEvent;
          if (event.defaultPrevented || event.isComposing || event.keyCode === 229) return;
          if (slash.current?.handleKey(e) || e.key !== 'Enter') return;
          const action = assignedKey(event, { fixed: true });
          if (action !== 'send' && action !== 'newline') return;
          const result = traceKey(action, event);
          if (action === 'newline') {
            result?.();
            return;
          }
          e.preventDefault();
          if (disabledReason || !value.trim()) result?.(disabledReason || '留言是空的');
          else run(async () => observeInput(onSend, result));
        }}
      />
      {slashContext?.workId && slashContext.agentId && slashContext.agentKind !== 'external' && (
        <SlashMenu
          key={JSON.stringify([slashContext.workId, slashContext.agentId, slashContext.sessionId])}
          ref={slash}
          value={value}
          input={ref}
          context={slashContext}
          onChange={onChange}
        />
      )}
      <div className="comment-footer">
        <small>{hint}</small>
        <button
          className="comment-send"
          aria-label="送出留言"
          disabled={!!disabledReason || !value.trim()}
          onClick={() => run(async () => onSend())}
        >
          <ArrowUp size={17} />
        </button>
      </div>
    </div>
  );
}
