import { useEffect, useRef, useState } from 'react';
import { useUiScale } from '../ui/scale';
import { Archive, ChevronDown, FolderOpen, Pencil } from 'lucide-react';
import type { WorkSummary } from '@sakkan/shared';
import { api } from '../api/client';
import { archive, openWork, rename, run, useSpace } from '../api/workspace';
import { Panel } from './components';
import { WorkList } from './WorkList';
import { NameInput } from './WorkRow';
type Menu = { w: WorkSummary; x: number; y: number };
type EditTarget = { id: string; place: 'pill' | 'row' };
function WorkMenu({
  menu,
  edit,
  close,
  dismiss,
}: {
  menu: Menu;
  edit: () => void;
  close: () => void;
  dismiss: () => void;
}) {
  return (
    <Panel className="work-context" style={{ left: menu.x, top: menu.y }}>
      <button onClick={edit}>
        <Pencil size={14} />
        改名
      </button>
      <button
        onClick={() => {
          run(() => api('revealWork', { params: { id: menu.w.id } }));
          dismiss();
        }}
      >
        <FolderOpen size={14} />
        在檔案總管打開
      </button>
      <button
        className="danger"
        onClick={() => {
          run(() => archive(menu.w));
          close();
        }}
      >
        <Archive size={14} />
        封存
      </button>
    </Panel>
  );
}
function useWorkMenu(currentId: string | undefined) {
  const root = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false),
    [editing, edit] = useState<EditTarget | null>(null),
    [menu, setMenu] = useState<Menu | null>(null);
  const close = () => {
    setOpen(false);
    setMenu(null);
    edit(null);
  };
  useEffect(() => {
    function outside(e: PointerEvent) {
      if (!root.current?.contains(e.target as Node)) {
        if (editing) (document.activeElement as HTMLElement)?.blur();
        close();
      } else if (!(e.target as Element).closest('.work-context')) setMenu(null);
    }
    function esc(e: KeyboardEvent) {
      if (open && e.key === 'Escape' && !e.defaultPrevented) {
        e.preventDefault();
        if (menu) setMenu(null);
        else close();
      }
    }
    document.addEventListener('pointerdown', outside);
    document.addEventListener('keydown', esc);
    return () => {
      document.removeEventListener('pointerdown', outside);
      document.removeEventListener('keydown', esc);
    };
  }, [open, menu, editing]);
  useEffect(() => {
    if (editing?.place === 'pill' && editing.id !== currentId) edit(null);
  }, [editing, currentId]);
  return { root, open, setOpen, editing, edit, menu, setMenu, close };
}
export function Works() {
  const zoom = useUiScale();
  const current = useSpace((s) => s.scene?.work),
    active = useSpace((s) => s.active);
  const { root, open, setOpen, editing, edit, menu, setMenu, close } = useWorkMenu(current?.id);
  if (!current) return null;
  const editingPill = editing?.place === 'pill' && editing.id === current.id;
  const choose = (id: string) => {
    close();
    run(() => openWork(id));
  };
  const finish = (id: string, name: string | null) => {
    edit(null);
    if (name?.trim()) run(() => rename(id, name));
  };
  return (
    <div className="work-switch" ref={root}>
      <div
        className="work-pill glass"
        role="button"
        aria-label="作品清單"
        aria-expanded={open}
        tabIndex={0}
        onKeyDown={(e) => {
          if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) {
            e.preventDefault();
            setOpen(!open);
          }
        }}
        onClick={() => {
          if (!editingPill) setOpen(!open);
        }}
      >
        {editingPill ? (
          <NameInput name={current.title} finish={(v) => finish(editing.id, v)} />
        ) : (
          <span
            className="work-title"
            onDoubleClick={(e) => {
              e.stopPropagation();
              setOpen(false);
              edit({ id: current.id, place: 'pill' });
            }}
          >
            {current.title}
          </span>
        )}
        <ChevronDown size={14} />
        {active.some((w) => w.id !== current.id && w.asking) && (
          <i className="warn-dot badge" aria-label="有作品在等你允許" />
        )}
        {active.some((w) => w.id !== current.id && w.unread_count > 0) && (
          <i className={'dot badge' + (active.some((w) => w.id !== current.id && w.asking) ? ' badge-unread' : '')} />
        )}
      </div>
      {open && (
        <WorkList
          current={current.id}
          editing={editing?.place === 'row' ? editing.id : null}
          {...{ close, choose, finish }}
          menuOpen={!!menu}
          context={(w, e) => {
            const vw = (document.documentElement.clientWidth || innerWidth) / zoom;
            const vh = (document.documentElement.clientHeight || innerHeight) / zoom;
            setMenu({
              w,
              x: Math.max(8, Math.min(vw - 8 - 174, e.clientX / zoom)),
              y: Math.max(8, Math.min(vh - 8 - 110, e.clientY / zoom)),
            });
          }}
        />
      )}
      {menu && (
        <WorkMenu
          menu={menu}
          close={close}
          dismiss={() => setMenu(null)}
          edit={() => {
            edit({ id: menu.w.id, place: 'row' });
            setMenu(null);
          }}
        />
      )}
    </div>
  );
}
