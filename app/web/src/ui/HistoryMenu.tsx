import { useEffect, useRef, useState } from 'react';
import { Eye, EyeOff, History } from 'lucide-react';
import type { HistoryStep } from '@sakkan/shared';
import { api } from '../api/client';
import { actorAgent, historyTitle, toggleNotes, useAgentView, useProfile } from '../api/agentView';
import { historyAction, run, selectedIds, selectMany, useSpace } from '../api/workspace';
import { Avatar } from '../comments/AgentMenu';
import { usePanTo } from '../canvas/usePanTo';
import { screenPoint } from '../canvas/pen/geometry';
import { edited } from './WorkRow';
import { Panel } from './components';
import { useMenu } from './useMenu';
const pageSize = 50;
function useHistoryPages(id: string) {
  const [rows, setRows] = useState<HistoryStep[]>([]),
    [status, setStatus] = useState<'loading' | 'more' | 'retry' | 'end'>('loading');
  const conflict = useAgentView((s) => s.conflict),
    revision = useAgentView((s) => s.historyRevision);
  const panel = useRef<HTMLDivElement>(null),
    loadedPages = useRef(1),
    nextPage = useRef<(() => void) | null>(null);
  useEffect(() => {
    // A history update refreshes the already displayed pages. Ordinary paging and
    // retries continue from the last successful page of this refresh.
    const keepPages = loadedPages.current;
    let list: HistoryStep[] = [],
      pageCount = 0,
      live = true,
      busy = false,
      more = true;
    async function load() {
      if (busy || !more) return;
      busy = true;
      setStatus('loading');
      try {
        do {
          const page = await api('listHistory', {
            params: { id },
            query: { before: list.at(-1)?.id, limit: pageSize },
          });
          if (!live) return;
          list = list.concat(page);
          pageCount++;
          more = page.length === pageSize;
        } while (
          more &&
          (pageCount < keepPages || (conflict?.work === id && !list.some((r) => r.id === conflict.step)))
        );
        setRows(list);
        loadedPages.current = pageCount;
        setStatus(more ? 'more' : 'end');
      } catch (error) {
        if (live) {
          setStatus('retry');
          throw error;
        }
      } finally {
        busy = false;
      }
    }
    nextPage.current = () => run(load);
    nextPage.current();
    return () => {
      live = false;
      nextPage.current = null;
    };
  }, [id, revision, conflict]);
  useEffect(() => {
    if (conflict?.work !== id) return;
    const row = panel.current?.querySelector<HTMLElement>(`[data-step="${conflict.step}"]`);
    if (!row) return;
    row.scrollIntoView({ block: 'nearest' });
    if (!matchMedia('(prefers-reduced-motion: reduce)').matches)
      row.animate(
        [
          { backgroundColor: 'var(--accent-fill)' },
          { backgroundColor: 'var(--accent)' },
          { backgroundColor: 'transparent' },
        ],
        650,
      );
    useAgentView.setState({ conflict: null });
  }, [id, conflict, rows]);
  return { rows, panel, status, loadMore: () => nextPage.current?.() };
}
function HistoryPanel({ id }: { id: string }) {
  const { rows, panel, status, loadMore } = useHistoryPages(id),
    scene = useSpace((s) => s.scene)!,
    userName = useProfile((s) => s.user_name),
    { pan } = usePanTo();
  function jump(step: HistoryStep) {
    let t = step.item_ids.map((id) => scene.items.find((t) => t.id === id)).find(Boolean);
    if (t?.kind === 'stroke') t = scene.items.find((i) => i.id === t!.parent_id);
    if (t) pan(screenPoint({ x: 0.5, y: 0.5 }, t, useSpace.getState().view));
  }
  return (
    <Panel className="background-menu history-menu" aria-label="歷史面板">
      <header>歷史</header>
      <div
        ref={panel}
        className="history-scroll"
        onScroll={(e) => {
          const n = e.currentTarget;
          if (n.scrollTop + n.clientHeight >= n.scrollHeight - 30) loadMore();
        }}
      >
        {rows.map((r) => {
          const agent = actorAgent(r.actor, scene.agents),
            sub = r.actor.startsWith('subagent:') ? r.actor.split(':').slice(2).join(':') : null;
          const title = historyTitle(agent?.name ?? (r.actor === 'user' ? userName : 'agent'), r.summary);
          return (
            <div key={r.id} data-step={r.id} className={'history-row' + (!r.applied ? ' undone' : '')}>
              <button className="step-target" title={title} onClick={() => jump(r)}>
                <Avatar agent={agent} />
                {sub && <small>{sub}</small>}
                <span className="step-title">{title}</span>
                <time>{edited(r.created_at)}</time>
              </button>
              <button
                className="link"
                onClick={() =>
                  run(() =>
                    historyAction(id, () =>
                      api(r.applied ? 'revert' : 'reapply', { params: { id, history_id: r.id } }),
                    ),
                  )
                }
              >
                {r.applied ? '復原' : '重做'}
              </button>
            </div>
          );
        })}
        {!rows.length && status === 'end' && <small>還沒有歷史紀錄</small>}
        {status !== 'end' && (
          <button type="button" className="link" disabled={status === 'loading'} onClick={loadMore}>
            {status === 'retry' ? '重試載入更多' : '載入更多'}
          </button>
        )}
      </div>
    </Panel>
  );
}
export function AgentControls({ id }: { id: string }) {
  const menu = useMenu(),
    hidden = useAgentView((s) => s.hiddenWork === id),
    conflict = useAgentView((s) => s.conflict);
  const { setOpen } = menu;
  useEffect(() => {
    if (conflict?.work === id) setOpen(true);
  }, [id, conflict, setOpen]);
  const label = hidden ? '顯示 agent 備註' : '隱藏 agent 備註';
  return (
    <>
      <button
        className="glass background-button"
        aria-label={label}
        title={label}
        aria-pressed={!hidden}
        onClick={() => {
          toggleNotes(id);
          if (useAgentView.getState().hiddenWork !== id) return;
          const { scene } = useSpace.getState();
          const ids = selectedIds();
          if (!ids.length || scene?.work.id !== id) return;
          const hiddenIds = new Set(
            scene.items
              .filter((t) => t.owner !== 'user' && (t.kind === 'note' || t.kind === 'stroke'))
              .map((t) => t.id),
          );
          const visible = ids.filter((id) => !hiddenIds.has(id));
          if (visible.length !== ids.length) selectMany(visible);
        }}
      >
        {hidden ? <EyeOff size={14} /> : <Eye size={14} />}
      </button>
      <div className="background-control" ref={menu.area}>
        <button
          className="glass background-button"
          aria-label="歷史"
          title="歷史"
          ref={menu.button}
          aria-expanded={menu.open}
          onClick={() => menu.setOpen(!menu.open)}
        >
          <History size={14} />
        </button>
        {menu.open && <HistoryPanel key={id} id={id} />}
      </div>
    </>
  );
}
