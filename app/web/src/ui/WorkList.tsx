import { useEffect, useRef, useState, type MouseEvent } from 'react';
import type { WorkSummary } from '@sakkan/shared';
import { ChevronDown, ChevronRight, Plus, Search } from 'lucide-react';
import { lists, newWork, run, useSpace } from '../api/workspace';
import { Panel } from './components';
import { WorkRow } from './WorkRow';
interface Props {
  current: string;
  editing: string | null;
  menuOpen: boolean;
  close: () => void;
  choose: (id: string) => void;
  finish: (id: string, name: string | null) => void;
  context: (w: WorkSummary, e: MouseEvent) => void;
}
export function WorkList({ current, editing, menuOpen, close, choose, finish, context }: Props) {
  const [query, search] = useState(''),
    [index, highlight] = useState(-1),
    [expanded, expand] = useState(false),
    active = useSpace((s) => s.active),
    archived = useSpace((s) => s.archived);
  const searchBox = useRef<HTMLInputElement>(null);
  useEffect(() => {
    run(lists);
    searchBox.current?.focus();
  }, []);
  useEffect(() => {
    if (index >= 0)
      searchBox.current
        ?.closest('.work-list')
        ?.querySelector(`[data-index="${index}"]`)
        ?.scrollIntoView({ block: 'nearest' });
  }, [index]);
  const needle = query.toLowerCase();
  const matches = (w: WorkSummary) => w.title.toLowerCase().includes(needle);
  const filtered = active.filter(matches);
  const row = (w: WorkSummary, i?: number) => (
    <WorkRow
      key={w.id}
      w={w}
      index={i}
      current={w.id === current}
      highlight={i === index}
      editing={editing === w.id}
      choose={() => choose(w.id)}
      finish={(v) => finish(w.id, v)}
      menu={(e) => context(w, e)}
    />
  );
  const create = () => {
    close();
    run(newWork);
  };
  return (
    <>
      <Panel
        className="work-list"
        onKeyDown={(e) => {
          if (editing || menuOpen || e.nativeEvent.isComposing) return;
          if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
            e.preventDefault();
            highlight(Math.max(-1, Math.min(filtered.length - 1, index + (e.key === 'ArrowDown' ? 1 : -1))));
          }
          // Arrow navigation moves the highlight, but focus stays in the search box.
          if (e.key === 'Enter' && e.target === searchBox.current) {
            e.preventDefault();
            if (index >= 0 && filtered[index]) choose(filtered[index].id);
            else if (query && filtered[0]) choose(filtered[0].id);
            else if (!query) create();
          }
        }}
      >
        <label className="search">
          <Search size={14} />
          <input
            ref={searchBox}
            placeholder="搜尋作品"
            aria-label="搜尋作品"
            value={query}
            onChange={(e) => {
              search(e.target.value);
              highlight(e.target.value ? 0 : -1);
            }}
          />
        </label>
        <button className="work-new" onClick={create}>
          <span>
            <Plus size={14} />
          </span>
          <div>
            新作品<small>帶上目前的 agent 設定</small>
          </div>
        </button>
        {filtered.map((w, i) => row(w, i))}
        {archived.length > 0 && (
          <>
            <button className="archived-toggle" onClick={() => expand(!expanded)}>
              已封存（{archived.length}）{expanded ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
            </button>
            {expanded && archived.filter(matches).map((w) => row(w))}
          </>
        )}
      </Panel>
    </>
  );
}
