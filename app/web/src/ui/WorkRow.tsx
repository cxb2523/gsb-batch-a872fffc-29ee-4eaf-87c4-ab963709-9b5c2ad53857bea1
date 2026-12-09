import { traceKey } from '../input/trace';
import { useEffect, useRef, type MouseEvent } from 'react';
import type { WorkSummary } from '@sakkan/shared';
import { gridStyle } from './gridStyle';
import { asset } from '../api/client';
import { restore, run } from '../api/workspace';
export function edited(time: string, now = new Date()) {
  const date = new Date(time),
    min = (+now - +date) / 60000,
    clock = date.toLocaleTimeString('zh-TW', { hour: '2-digit', minute: '2-digit', hour12: false });
  if (min < 1) return '剛剛';
  if (min < 60) return `${Math.floor(min)} 分鐘前`;
  if (date.toDateString() === now.toDateString()) return `今天 ${clock}`;
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  if (yesterday.toDateString() === date.toDateString()) return `昨天 ${clock}`;
  const iso = date.toLocaleDateString('sv-SE');
  return +now - +date > 365 * 86400000 ? iso : iso.slice(5);
}
export function NameInput({ name, finish }: { name: string; finish: (name: string | null) => void }) {
  const ref = useRef<HTMLInputElement>(null),
    done = useRef(false);
  const end = (v: string | null) => {
    if (!done.current) {
      done.current = true;
      finish(v);
    }
  };
  useEffect(() => {
    ref.current?.focus();
    ref.current?.select();
  }, []);
  return (
    <input
      ref={ref}
      aria-label="作品新名稱"
      className="rename"
      defaultValue={name}
      onMouseDown={(e) => e.stopPropagation()}
      onClick={(e) => e.stopPropagation()}
      onBlur={(e) => end(e.target.value)}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === 'Enter' && !e.nativeEvent.isComposing) end(e.currentTarget.value);
        if (e.key === 'Escape') {
          end(null);
          traceKey('escape', e.nativeEvent)?.();
        }
      }}
    />
  );
}
interface Props {
  w: WorkSummary;
  index?: number;
  current: boolean;
  highlight: boolean;
  editing: boolean;
  choose: () => void;
  finish: (v: string | null) => void;
  menu: (e: MouseEvent) => void;
}
export function WorkRow({ w, index, current, highlight, editing, choose, finish, menu }: Props) {
  const arch = !!w.archived_at;
  return (
    <div
      data-index={index}
      className={['work-row', arch ? 'archived' : '', current ? 'current' : '', highlight ? 'highlight' : ''].join(' ')}
      onClick={() => {
        if (!editing && !arch) choose();
      }}
      onContextMenu={(e) => {
        e.preventDefault();
        if (!arch) menu(e);
      }}
    >
      <div className="work-thumb" style={w.has_cover ? undefined : gridStyle(w.background_json, 9)}>
        {w.has_cover && <img loading="lazy" alt="" src={asset('getCover', { id: w.id })} />}
      </div>
      <div className="work-copy">
        {editing ? <NameInput name={w.title} finish={finish} /> : <span>{w.title}</span>}
        <small>{edited(w.updated_at)}</small>
      </div>
      {arch ? (
        <button className="link" onClick={() => run(() => restore(w.id))}>
          復原
        </button>
      ) : (
        <span className="status-icons">
          {w.asking ? (
            <b className="asking-mark" aria-label="等你允許">
              !
            </b>
          ) : (
            w.busy && <i className="spinner" aria-label="處理中" />
          )}
          {w.unread_count > 0 && <i className="dot" aria-label="未讀回覆" />}
        </span>
      )}
    </div>
  );
}
