import {
  useId,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type Ref,
  type RefObject,
} from 'react';
import { AGENT_INFO, type Agent, type SlashCommand } from '@sakkan/shared';
import { useUiScale, VIEWPORT_EDGE } from '../ui/scale';
import { RefreshCw } from 'lucide-react';
import { useAgentCommands, usePreloadCommands } from './useCommands';
import './slash-menu.css';

export type SlashContext = {
  workId: string;
  sessionId?: string;
  agentId?: string;
  agentKind?: Agent['kind'];
  agentName?: string;
};
export type SlashHandle = { handleKey: (event: KeyboardEvent<HTMLTextAreaElement>) => boolean };
const isCommandToken = (value: string) => value.startsWith('/') && !/\s/.test(value);
const refreshLabel = '重新整理指令清單';
const kindLabels = { builtin: '內建', skill: '技能', custom: '自訂' };
type Props = {
  value: string;
  context: SlashContext;
  input: RefObject<HTMLTextAreaElement | null>;
  onChange: (value: string) => void;
  ref: Ref<SlashHandle>;
};

// Keep the popup inside the composer/card for outside-click handling; CSS zoom affects its available room.
function useMenuRoom(menu: RefObject<HTMLDivElement | null>, open: boolean) {
  const zoom = useUiScale();
  useLayoutEffect(() => {
    const el = menu.current,
      anchor = el?.parentElement;
    if (!open || !el || !anchor) return;
    const place = () => {
      const rect = anchor.getBoundingClientRect();
      const above = rect.top / zoom - VIEWPORT_EDGE - 4;
      const below = (window.innerHeight - rect.bottom) / zoom - VIEWPORT_EDGE - 4;
      const flip = above < Math.min(230, el.scrollHeight + 2) && below > above;
      el.classList.toggle('below', flip);
      el.style.setProperty('--slash-room', `${Math.max(0, flip ? below : above)}px`);
    };
    place();
    const observer = new ResizeObserver(place);
    observer.observe(el);
    observer.observe(anchor);
    window.addEventListener('resize', place);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', place);
    };
  }, [open, zoom, menu]);
}

function useFocusedInput(input: Props['input']) {
  const [focused, setFocused] = useState(false);
  useLayoutEffect(() => {
    const field = input.current;
    if (!field) return;
    const sync = () => setFocused(document.activeElement === field);
    sync();
    field.addEventListener('focus', sync);
    field.addEventListener('blur', sync);
    return () => {
      field.removeEventListener('focus', sync);
      field.removeEventListener('blur', sync);
    };
  }, [input]);
  return focused;
}
export function SlashMenu(props: Props) {
  const { workId, agentId, agentKind } = props.context;
  const focused = useFocusedInput(props.input);
  const agent = focused && workId && agentKind !== 'external' ? agentId : undefined;
  usePreloadCommands(workId, agent, props.context.sessionId);
  if (!agent || !isCommandToken(props.value)) return null;
  return <CommandMenu {...props} agent={agent} />;
}

function CommandMenu({ value, context, input, onChange, ref, agent }: Props & { agent: string }) {
  const { workId, agentKind, agentName } = context;
  const { commands, refreshing, refresh } = useAgentCommands(workId, agent, context.sessionId);
  const [index, setIndex] = useState(0);
  const [dismissed, setDismissed] = useState(false);
  const id = useId();
  const menu = useRef<HTMLDivElement>(null);
  const query = value.toLowerCase();
  const rows = commands?.filter(
    (cmd) => `/${cmd.name.toLowerCase()}`.startsWith(query) || cmd.description.toLowerCase().includes(query.slice(1)),
  );
  useLayoutEffect(() => {
    setIndex(0);
    setDismissed(false);
  }, [value]);
  const open = !dismissed && commands !== null && (value === '/' || !rows || rows.length > 0);
  const activeIndex = Math.min(index, Math.max(0, (rows?.length ?? 0) - 1));
  const selected = rows?.[activeIndex];
  const pick = (cmd: SlashCommand) => {
    onChange(`/${cmd.name} `);
    input.current?.focus({ preventScroll: true });
  };
  useMenuRoom(menu, open);
  useLayoutEffect(() => {
    const field = input.current;
    if (!open || !field) return;
    field.setAttribute('aria-controls', id);
    if (selected) {
      field.setAttribute('aria-activedescendant', `${id}-${activeIndex}`);
      document.getElementById(`${id}-${activeIndex}`)?.scrollIntoView({ block: 'nearest' });
    }
    return () => {
      field.removeAttribute('aria-controls');
      field.removeAttribute('aria-activedescendant');
    };
  }, [open, selected, activeIndex, input, id]);
  useImperativeHandle(ref, () => ({
    handleKey(e) {
      if (!open || e.shiftKey || e.ctrlKey || e.metaKey || e.altKey) return false;
      if (e.key === 'Escape') setDismissed(true);
      else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        if (rows?.length) setIndex((activeIndex + (e.key === 'ArrowDown' ? 1 : rows.length - 1)) % rows.length);
      } else if (e.key === 'Enter' || e.key === 'Tab') {
        if (selected) pick(selected);
        else if (rows) return false;
      } else return false;
      e.preventDefault();
      e.stopPropagation();
      return true;
    },
  }));
  if (!open) return null;
  const title = `${agentName ?? (agentKind && AGENT_INFO[agentKind].name) ?? 'Agent'} 可用指令`;
  return (
    <div className="slash-menu glass" ref={menu}>
      <div className="slash-menu-head">
        <span>{title}</span>
        <div className="slash-menu-actions">
          <span>↑↓ 選擇 · Enter 填入</span>
          <button
            type="button"
            className="slash-refresh"
            aria-label={refreshLabel}
            title={refreshLabel}
            disabled={refreshing || !rows}
            onMouseDown={(e) => e.preventDefault()}
            onClick={refresh}
          >
            <RefreshCw size={14} aria-hidden="true" className={refreshing ? 'is-spinning' : undefined} />
          </button>
        </div>
      </div>
      <div role="listbox" id={id} aria-label={title}>
        {!rows && <small>讀取中…</small>}
        {rows?.length === 0 && <small>還沒有可用指令</small>}
        {rows?.map((cmd, i) => (
          <button
            type="button"
            role="option"
            tabIndex={-1}
            aria-selected={i === activeIndex}
            key={cmd.name}
            id={`${id}-${i}`}
            className="slash-item"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => pick(cmd)}
          >
            <span className="slash-cmd">/{cmd.name}</span>
            <span className="slash-desc" title={cmd.description}>
              {cmd.description}
            </span>
            <span className="slash-kind">{kindLabels[cmd.kind]}</span>
          </button>
        ))}
      </div>
    </div>
  );
}
