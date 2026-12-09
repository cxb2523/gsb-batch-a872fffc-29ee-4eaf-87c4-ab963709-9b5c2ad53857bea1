import { useLayoutEffect, useMemo, useRef, useState, type PointerEvent } from 'react';
import { useStore, type StoreApi } from 'zustand';
import { Columns2, Group as GroupIcon, LayoutGrid, Trash2, Ungroup } from 'lucide-react';
import { Layer, Rect } from 'react-konva';
import { run, select, selectedIds, toggleSelected, useSpace } from '../api/workspace';
import { groupMarks } from '../comments/groupMarks';
import { screenRect, type Rect as Box, type Size } from '../comments/model';
import { beginDraft, useComments } from '../comments/state';
import { isAdditive, isComment, snapPaused } from '../input/actions';
import { observeInput, traceInput, traceKey } from '../input/trace';
import { bindingHint, pointerBinding, trackPointer } from '../input/match';
import { useInputs } from '../input/store';
import { clampEdge, useUiScale } from '../ui/scale';
import { IconButton, token } from '../ui/components';
import { reflect } from './artist/useCanvasInspect';
import { arrange, createSelectionGroup, deleteSelection, editGroup, finishGroupName, ungroup } from './groupActions';
import { itemTree, outerFrame } from './groupGeometry';
import { renderGroupMarkdown } from './markdown';
import { titleOf, visible, world, type Point, type Scene, type Tile, type View } from './geometry';
import { selectionComparePair, openCompareCard } from './compareCard';
import { useMediaSession } from './media/session';
import type { CanvasMovement } from './useCanvasMovement';
import './groups.css';

type Groups = { groups: Tile[]; view: View; ids: ReadonlySet<string> };
export function CanvasGroupFrames({ groups, view, ids, target }: Groups & { target: string | null }) {
  const accent = token('accent');
  return groups.map((g) => {
    const { x, y, w, h } = screenRect(g, view);
    return (
      <Rect
        key={g.id}
        name="group-frame"
        x={x}
        y={y}
        width={w}
        height={h}
        listening={false}
        cornerRadius={12}
        fill="rgba(255,255,255,.025)"
        stroke={target === g.id || ids.has(g.id) ? accent : 'rgba(255,255,255,.14)'}
        strokeWidth={ids.has(g.id) ? 1.5 : 1}
      />
    );
  });
}
export function Marquee({ state, view }: { state: StoreApi<Box | null>; view: View }) {
  const area = useStore(state);
  if (!area) return null;
  const { x, y, w, h } = screenRect(area, view);
  return (
    <Layer listening={false}>
      <Rect
        name="selection-marquee"
        x={x}
        y={y}
        width={w}
        height={h}
        stroke={token('accent')}
        strokeWidth={1}
        dash={[5, 4]}
        fill={token('accent-fill')}
      />
    </Layer>
  );
}
export function toolbarPosition(rect: Box, width: number, height: number, size: Size) {
  const above = rect.y - 8 - height;
  return {
    left: clampEdge(rect.x + rect.w / 2 - width / 2, width, size.width),
    top: clampEdge(above < 8 ? rect.y + rect.h + 8 : above, height, size.height),
  };
}
export function SelectionToolbar({ scene, items, view }: { scene: Scene; items: Tile[]; view: View }) {
  const [busy, setBusy] = useState(false);
  const session = useMediaSession();
  const hint = useInputs((s) => bindingHint('createGroup', s.bindings));
  const box = items.length > 1 && outerFrame(items);
  const el = useRef<HTMLDivElement>(null),
    scale = useUiScale();
  const rect = box ? screenRect(box, view) : null;
  useLayoutEffect(() => {
    if (!el.current || !rect) return;
    const node = el.current;
    const place = () => {
      const { left, top } = toolbarPosition(rect, node.offsetWidth * scale, node.offsetHeight * scale, {
        width: window.innerWidth,
        height: window.innerHeight,
      });
      Object.assign(node.style, { left: `${left}px`, top: `${top}px` });
    };
    place();
    const ro = new ResizeObserver(place);
    ro.observe(node);
    window.addEventListener('resize', place);
    return () => {
      ro.disconnect();
      window.removeEventListener('resize', place);
    };
  }, [rect?.x, rect?.y, rect?.w, rect?.h, scale]);
  if (!box) return null;
  const pair = selectionComparePair(items);
  return (
    <div
      ref={el}
      className="glass pill selection-toolbar"
      role="toolbar"
      aria-label="同時選好幾個"
      data-group-ui
      style={{ transform: 'none' }}
    >
      <span>已選 {items.length} 個</span>
      <button type="button" title={hint ? `分組（${hint}）` : '分組'} onClick={() => run(createSelectionGroup)}>
        <GroupIcon size={14} />
        分組
      </button>
      {pair && (
        <button
          type="button"
          data-compare-trigger
          disabled={busy}
          onClick={() => {
            if (busy) return;
            const anchor = items.find((t) => t.id === pair[1].item_id) ?? items[0];
            setBusy(true);
            run(() => openCompareCard(scene, pair, anchor, session).finally(() => setBusy(false)));
          }}
        >
          <Columns2 size={14} /> 對比
        </button>
      )}
      <IconButton icon={Trash2} label="刪除" onClick={() => run(() => deleteSelection(scene))} />
    </div>
  );
}
type NameProps = {
  g: Tile;
  scene: Scene;
  view: View;
  count: number;
  selected: boolean;
  movement: CanvasMovement;
  closeMedia: () => void;
};
function GroupNameInput({ group, work }: { group: Tile; work: string }) {
  const input = useRef<HTMLInputElement>(null);
  useLayoutEffect(() => {
    input.current?.focus();
    input.current?.select();
  }, []);
  return (
    <input
      ref={input}
      aria-label="群組名稱"
      defaultValue={titleOf(group)}
      onBlur={() => finishGroupName(work, group)}
      onKeyDown={(e) => {
        if (e.nativeEvent.isComposing || (e.key !== 'Enter' && e.key !== 'Escape')) return;
        e.preventDefault();
        e.stopPropagation();
        traceKey(
          e.key === 'Escape' ? 'escape' : 'send',
          e.nativeEvent,
        )?.(e.key === 'Enter' ? '這個鍵用來確認組名' : undefined);
        finishGroupName(work, group, e.key === 'Enter' ? e.currentTarget.value : undefined);
      }}
    />
  );
}
function useGroupNamePointer({ g, scene, view, movement, closeMedia }: NameProps) {
  const press = useRef<{
    id: number;
    tile: Tile;
    at: Point;
    tracking: ReturnType<typeof trackPointer>;
    action: ReturnType<typeof pointerBinding>;
    attempted?: boolean;
    primary: boolean;
    draggable: boolean;
    dragging: boolean;
    keepPanel: boolean;
  }>(null);
  const work = scene.work.id;
  const point = (e: MouseEvent) => ({ x: e.clientX, y: e.clientY });
  const realGroup = () => useSpace.getState().scene?.items.find((t) => t.id === g.id) ?? g;
  function move(e: PointerEvent<HTMLButtonElement>) {
    const p = press.current;
    if (!p || p.id !== e.pointerId || !p.draggable || !p.tracking.move(e)) return;
    const { tile, at: start } = p;
    function update(event: MouseEvent) {
      const at = world(reflect(point(event)), useSpace.getState().view);
      movement.update(tile.id, { x: tile.x + at.x - start.x, y: tile.y + at.y - start.y }, event);
    }
    if (!p.dragging) {
      closeMedia();
      if (!selectedIds().includes(g.id)) select(g.id);
      p.dragging = movement.begin(p.tile, { kind: 'groupName', refreshSnap: update }, e.nativeEvent, p.attempted);
      p.attempted = true;
    }
    if (p.dragging) update(e.nativeEvent);
  }
  function release(e: PointerEvent<HTMLButtonElement>) {
    const p = press.current;
    if (!p || p.id !== e.pointerId) return;
    press.current = null;
    if (p.dragging) return movement.end(g.id);
    if (p.tracking.release(e) !== 'click') return;
    const at = point(e.nativeEvent);
    const result = traceInput(p.action),
      action = p.action?.id ?? null;
    if (action === 'toggleSelection') {
      const reason = toggleSelected(g.id, at);
      result?.(reason);
    } else if (action === 'delete') run(async () => observeInput(() => deleteSelection(scene, [realGroup()]), result));
    else if (isComment(action)) {
      const live = useSpace.getState().scene;
      if (live?.work.id !== work) return result?.('已切換作品');
      const group = realGroup(),
        marks = groupMarks(group, live.items);
      const { sending } = useComments.getState();
      if (sending) return result?.('留言正在送出');
      closeMedia();
      select(g.id, at);
      const reason = beginDraft(
        live,
        world(reflect(at), useSpace.getState().view),
        marks,
        isAdditive(action),
        undefined,
        at,
        p.keepPanel,
      );
      result?.(reason);
    } else if (p.primary) {
      closeMedia();
      select(g.id, at);
    }
  }
  function cancel() {
    if (press.current?.dragging) movement.cancel(g.id);
    press.current = null;
  }
  return {
    onPointerDown(e: PointerEvent<HTMLButtonElement>) {
      if (!e.isPrimary || press.current) return;
      const action = pointerBinding(e, 'item', 'click');
      const primary = e.button === 0 && !action;
      const draggable = primary || (e.button === 0 && action?.id === 'toggleSelection' && snapPaused(e));
      if (!primary && !action) return;
      press.current = {
        id: e.pointerId,
        tile: realGroup(),
        at: world(reflect(point(e.nativeEvent)), view),
        tracking: trackPointer(e),
        action,
        primary,
        draggable,
        dragging: false,
        keepPanel: !useComments.getState().hidden,
      };
      e.currentTarget.setPointerCapture(e.pointerId);
    },
    onPointerMove: move,
    onPointerUp: release,
    onPointerCancel: cancel,
    onLostPointerCapture: cancel,
    onDoubleClick: () => editGroup(realGroup()),
  };
}
function GroupName(props: NameProps) {
  const { g, scene, view, count, selected } = props;
  const editing = useSpace((s) => s.groupEdit === g.id);
  const hint = useInputs((s) => bindingHint('ungroup', s.bindings));
  const arrangeHint = useInputs((s) => bindingHint('arrangeGroup', s.bindings));
  const pointer = useGroupNamePointer(props);
  const work = scene.work.id;
  const name = titleOf(g);
  const html = useMemo(() => ({ __html: renderGroupMarkdown(name) }), [name]);
  const { x, y } = screenRect(g, view);
  return (
    <div className="group-name" data-group-ui data-group-id={g.id} style={{ left: x, top: y - 6 }}>
      {editing ? (
        <GroupNameInput group={g} work={work} />
      ) : (
        <>
          <button
            type="button"
            className="group-label"
            aria-pressed={selected}
            aria-label={name}
            {...pointer}
            onClick={(e) => {
              if (!e.detail) select(g.id);
            }}
          >
            <span dangerouslySetInnerHTML={html} /> <small>· {count}</small>
          </button>
          <div className="group-tools">
            <IconButton
              icon={LayoutGrid}
              label="排整齊"
              title={arrangeHint ? `排整齊（${arrangeHint}）` : '排整齊'}
              size={14}
              onClick={() => run(() => arrange(work, g.id))}
            />
            <IconButton
              icon={Ungroup}
              label="解散"
              title={hint ? `解散（${hint}）` : '解散'}
              size={14}
              onClick={() => run(() => ungroup(work, g.id))}
            />
          </div>
        </>
      )}
    </div>
  );
}
export function GroupNames({
  groups,
  ids,
  view,
  scene,
  size,
  movement,
  closeMedia,
}: Groups & Omit<NameProps, 'g' | 'count' | 'selected' | 'view'> & { size: Size }) {
  const tree = useMemo(() => itemTree(scene.items), [scene.items]);
  return groups
    .filter((g) => ids.has(g.id) || visible(g, view, size.width, size.height))
    .map((g) => (
      <GroupName
        key={g.id}
        {...{ g, scene, view, movement, closeMedia }}
        count={tree.children.get(g.id)?.length ?? 0}
        selected={ids.has(g.id)}
      />
    ));
}
