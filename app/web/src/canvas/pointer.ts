import type Konva from 'konva';
import type { PointerEvent as UiPointer } from 'react';
import { useEffect, useRef, useState } from 'react';
import { createStore } from 'zustand/vanilla';
import { enclosedItems } from './groupGeometry';
import { remove, run, select, selectedIds, selectMany, toggleSelected, viewport, useSpace } from '../api/workspace';
import { beginDraft, useComments } from '../comments/state';
import { bounds, box, splitArea, type Rect } from '../comments/model';
import { isAdditive, isArea, isComment, isPan, snapPaused, type ActionId } from '../input/actions';
import { inputDebugEnabled, reportWheel } from '../debugReport';
import { dragTrace, inputName, observeInput, traceInput, traceMouse, traceKey, type DragTrace } from '../input/trace';
import {
  areaHoldTime,
  clickSequence,
  doubleClickTime,
  fixedOutsideClick,
  matchWheel,
  mouseButton,
  pointerBinding,
  readModifiers,
  trackPointer,
  type Location,
} from '../input/match';
import { world, zoom, type Point, type Tile, type View } from './geometry';
import { reflect, useCanvasInspect } from './artist/useCanvasInspect';
import { pointerPoint, type useSurface } from './useSurface';

type Gesture = {
  start: Point;
  at: Point;
  tile?: string;
  inkBounds?: Rect;
  keepPanel: boolean;
  timer?: ReturnType<typeof setTimeout>;
  drawing: boolean;
  trace?: DragTrace;
};
function useContextGesture(tiles: Tile[]) {
  const gesture = useRef<Gesture | null>(null);
  const cancel = () => {
    if (!gesture.current) return;
    clearTimeout(gesture.current.timer);
    gesture.current = null;
    useComments.setState({ drawing: null });
  };
  useEffect(() => {
    const escape = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && gesture.current) {
        gesture.current.trace?.end('操作已取消');
        e.preventDefault();
        cancel();
      }
    };
    document.addEventListener('keydown', escape, true);
    window.addEventListener('blur', cancel);
    return () => {
      document.removeEventListener('keydown', escape, true);
      window.removeEventListener('blur', cancel);
      cancel();
    };
  }, []);
  const draw = (g: Gesture) => {
    if (!g.drawing) g.trace?.start();
    g.drawing = true;
    useComments.setState({ drawing: box(g.start, world(g.at, useSpace.getState().view)) });
  };
  return {
    down(at: Point, hit: Konva.Shape | null, waitsForArea: boolean, trace?: DragTrace) {
      cancel();
      if (useComments.getState().sending) return '留言正在送出';
      const ink = hit?.findAncestor('.annotation', true),
        inkRect = ink?.getClientRect(),
        view = useSpace.getState().view;
      const g: Gesture = {
        inkBounds: inkRect
          ? {
              ...world(inkRect, view),
              w: Math.max(1, inkRect.width / view.scale),
              h: Math.max(1, inkRect.height / view.scale),
            }
          : undefined,
        at,
        start: world(at, view),
        tile: (ink ?? hit?.findAncestor('.tile', true))?.id(),
        keepPanel: !useComments.getState().hidden,
        drawing: false,
        trace,
      };
      if (waitsForArea) g.timer = setTimeout(() => draw(g), areaHoldTime);
      gesture.current = g;
    },
    move(at: Point, dragged: boolean) {
      const g = gesture.current;
      if (!g) return;
      g.at = at;
      if (dragged || g.drawing) draw(g);
    },
    take(at: Point, action: ActionId | null, blocked?: string) {
      const g = gesture.current;
      cancel();
      return () => {
        const { scene, view } = useSpace.getState();
        if (!isComment(action)) return;
        if (!g) return blocked ?? '選取已取消';
        if (!scene) return '沒有開啟作品';
        const r = box(g.start, world(at, view)),
          t = scene.items.find((t) => t.id === g.tile),
          drawing = isArea(action);
        if (drawing) {
          r.w = Math.max(1 / view.scale, r.w);
          r.h = Math.max(1 / view.scale, r.h);
        }
        select(!drawing && t ? t.id : null, reflect(at));
        return beginDraft(
          scene,
          g.start,
          drawing
            ? splitArea(r, tiles)
            : t
              ? [{ kind: 'element', item_id: t.id, world_rect_json: g.inkBounds ?? bounds(t) }]
              : [],
          isAdditive(action),
          drawing ? r : undefined,
          reflect(at),
          g.keepPanel,
        );
      };
    },
    cancel,
  };
}

type Press = {
  pointerId: number;
  track: ReturnType<typeof trackPointer>;
  blockedMove?: () => void;
  contextBlocked?: string;
  click: ReturnType<typeof pointerBinding>;
  dragTrace?: DragTrace;
  double: ReturnType<typeof pointerBinding>;
  place: Location;
  area: ActionId | null;
  marquee?: Point;
  item?: string;
  deferSelect?: boolean;
  clearBlank?: boolean;
  closeMedia: boolean;
};
export function useCanvasPointer(
  id: string,
  tiles: Tile[],
  surface: ReturnType<typeof useSurface>,
  showThreads: (at: Point) => void,
  closeMedia: () => void,
  groups: Tile[] = [],
) {
  const comment = useContextGesture(tiles);
  const [marquee] = useState(() => createStore<Rect | null>(() => null));
  const press = useRef<Press | null>(null);
  const sequence = useRef(clickSequence());
  const timer = useRef<{ handle: ReturnType<typeof setTimeout>; fire: () => void } | null>(null);
  function flushClick() {
    if (timer.current) {
      clearTimeout(timer.current.handle);
      timer.current.fire();
      timer.current = null;
    }
  }
  function cancel(pointerId?: number) {
    if (pointerId !== undefined && press.current?.pointerId !== pointerId) return;
    if (timer.current) clearTimeout(timer.current.handle);
    timer.current = null;
    sequence.current.clear();
    press.current?.dragTrace?.end('操作已取消');
    if (press.current?.marquee) marquee.setState(null);
    press.current = null;
    surface.end(pointerId);
    comment.cancel();
  }
  useEffect(() => {
    const blur = () => cancel();
    // A press without capture can end outside the surface. Its release must not block the next press.
    const releaseOutside = (e: PointerEvent) => cancel(e.pointerId);
    const escape = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && press.current?.marquee) {
        cancel();
        traceKey('escape', e)?.();
      }
    };
    document.addEventListener('keydown', escape, true);
    window.addEventListener('blur', blur);
    window.addEventListener('pointerup', releaseOutside);
    window.addEventListener('pointercancel', releaseOutside);
    return () => {
      document.removeEventListener('keydown', escape, true);
      window.removeEventListener('blur', blur);
      window.removeEventListener('pointerup', releaseOutside);
      window.removeEventListener('pointercancel', releaseOutside);
      if (timer.current) clearTimeout(timer.current.handle);
    };
  }, []);

  function down(e: UiPointer, usePen?: () => void) {
    if (!e.isPrimary || press.current) return;
    const header = (e.target as Element).closest('.group-label');
    if (
      (e.target as Element).closest('[data-group-ui]') &&
      !(header && isPan(pointerBinding(e, 'item', 'drag')?.id ?? null))
    )
      return;
    const at = pointerPoint(e),
      hit = surface.stage.current?.getIntersection(at) ?? null,
      tile = header?.closest<HTMLElement>('[data-group-id]')?.dataset.groupId ?? hit?.findAncestor('.tile', true)?.id(),
      target = header ? tile : (hit?.findAncestor('.annotation', true)?.id() ?? tile),
      place = hit || header ? 'item' : 'blank',
      drag = pointerBinding(e, place, 'drag'),
      pan = isPan(drag?.id ?? null),
      overlay = (e.target as Element).closest('[data-media-overlay]');
    if (!surface.stage.current || (overlay && !(pan && drag?.binding.hold))) return;
    const handle = !!hit?.findAncestor('Transformer', true),
      hold = pan ? drag?.binding.hold : undefined,
      bindingFor = (gesture: 'click' | 'double') => {
        if (handle) return null;
        const binding = pointerBinding(e, place, gesture);
        return hold && binding?.binding.hold !== hold ? null : binding;
      },
      clickMatch = bindingFor('click'),
      click = clickMatch?.id ?? null,
      double = bindingFor('double'),
      area = drag && isArea(drag.id) ? drag.id : null,
      marquee = drag?.id === 'marquee' ? world(at, useSpace.getState().view) : undefined,
      context = !!area || isComment(click);
    const button = mouseButton(e.button);
    const deferSelect = button === 'left' && !!tile && useSpace.getState().multi.includes(tile);
    const tracing = inputDebugEnabled ? dragTrace(traceInput(drag)) : undefined;
    press.current = {
      pointerId: e.pointerId,
      track: trackPointer(e),
      click: clickMatch,
      dragTrace: tracing,
      double,
      place,
      item: click === 'toggleSelection' || deferSelect ? tile : target,
      deferSelect: deferSelect && !handle && !hold && !context,
      clearBlank: place === 'blank' && button === 'left' && !hold && !context,
      area,
      marquee,
      closeMedia: !hold && (!!fixedOutsideClick(e) || isComment(click)),
    };
    if (inputDebugEnabled && !drag && !handle && button === 'left' && !context && click !== 'toggleSelection' && tile) {
      const blocked = hit?.findAncestor('.tile', true)?.getAttr?.('dragBlock');
      if (blocked) {
        const report = traceMouse('moveItem', 'drag', e);
        press.current.blockedMove = () => report?.(blocked);
      }
    }
    if (context) press.current.contextBlocked = comment.down(at, hit, !!area, tracing);
    if (pan) surface.start(e, hold, tracing);
    // A primary-modifier click shares its press with Konva's unsnapped drag. Decide on release.
    if (pan || area || marquee || (click === 'toggleSelection' && !snapPaused(e))) {
      e.preventDefault();
      e.stopPropagation();
      e.currentTarget.setPointerCapture(e.pointerId);
    } else {
      if (button !== 'left' && (click || double)) e.preventDefault();
      if (!context && !click && !double) usePen?.();
    }
    if (
      !handle &&
      button === 'left' &&
      !context &&
      !marquee &&
      click !== 'toggleSelection' &&
      !deferSelect &&
      !!tile &&
      !hold &&
      (!pan || place === 'blank') &&
      (!e.defaultPrevented || pan)
    ) {
      select(tile ?? null, reflect(at));
    }
  }
  function move(e: UiPointer) {
    const p = press.current;
    const dragged = p?.pointerId === e.pointerId && p.track.move(e);
    if (dragged && p?.blockedMove) {
      p.blockedMove();
      p.blockedMove = undefined;
    }
    if (dragged && p?.marquee) {
      p.dragTrace?.start();
      marquee.setState(box(p.marquee, world(pointerPoint(e), useSpace.getState().view)));
      return true;
    }
    if (surface.move(e, dragged) || (p?.pointerId === e.pointerId && (p.area || isComment(p.click?.id ?? null)))) {
      comment.move(pointerPoint(e), !!p?.area && dragged);
      return true;
    }
    return false;
  }
  function up(e: UiPointer) {
    const p = press.current;
    if (p?.pointerId !== e.pointerId) return;
    press.current = null;
    const result = p.track.release(e, !!p.area),
      at = pointerPoint(e);
    if (p.marquee && result === 'drag') {
      marquee.setState(null);
      const { scene, view } = useSpace.getState();
      p.dragTrace?.start();
      if (scene) {
        closeMedia();
        selectMany(enclosedItems(box(p.marquee, world(at, view)), [...tiles, ...groups], scene.items), reflect(at));
      }
      comment.cancel();
      p.dragTrace?.end(scene ? undefined : '沒有開啟作品');
      sequence.current.clear();
      return;
    }
    if (result === 'drag') {
      flushClick();
      sequence.current.clear();
      surface.move(e, !p.area);
      if (p.area) p.dragTrace?.start();
      p.blockedMove?.();
      const reason = comment.take(at, p.area, p.contextBlocked)();
      if (p.area) p.dragTrace?.end(reason);
    } else if (result === 'click') {
      if (p.closeMedia) closeMedia();
      if (p.clearBlank) select(null, reflect(at));
      const click = p.click?.id ?? null;
      const finishComment = comment.take(at, click, p.contextBlocked);
      const fire = () => {
        const done = traceInput(p.click);
        if (click === 'toggleSelection') {
          const reason = p.item ? toggleSelected(p.item, reflect(at)) : '找不到這個物件';
          done?.(reason);
        } else if (click === 'delete') {
          if (p.item) run(async () => observeInput(() => remove(id, p.item!), done));
          else done?.('找不到這個物件');
        } else {
          if (p.deferSelect && p.item && selectedIds().includes(p.item)) select(p.item, reflect(at));
          const reason = finishComment();
          done?.(reason);
        }
      };
      if (p.double) {
        if (sequence.current.click(p.double.binding, p.place, e) === 'double') {
          if (timer.current) clearTimeout(timer.current.handle);
          timer.current = null;
          comment.cancel();
          if (p.double.id === 'threadList') {
            showThreads(reflect(at));
            traceInput(p.double)?.();
          }
        } else if (p.click) {
          flushClick();
          timer.current = { handle: setTimeout(flushClick, doubleClickTime), fire };
        }
      } else {
        flushClick();
        sequence.current.clear();
        fire();
      }
    } else comment.cancel();
    surface.end(e.pointerId);
  }
  return { down, move, up, cancel, marquee };
}

export function wheelView(
  action: ActionId | null,
  at: Point,
  view: View,
  { deltaX, deltaY }: Pick<WheelEvent, 'deltaX' | 'deltaY'>,
) {
  if (action === 'wheelZoom') return zoom(at, view, deltaY);
  if (action === 'scrollVertical') return { ...view, y: view.y - deltaY };
  if (action === 'scrollHorizontal') return { ...view, x: view.x - (deltaX || deltaY) };
  return null;
}
export function bindCanvasWheel(stage: Konva.Stage) {
  const content = stage.getContent();
  const handle = (event: WheelEvent) => {
    // View operations only need the pointer position. Skip Konva's hit-canvas readback,
    // which otherwise flushes pending Canvas2D drawing before every wheel event.
    event.preventDefault();
    event.stopImmediatePropagation();
    stage.setPointersPositions(event);
    const p = stage.getPointerPosition();
    if (!p && !inputDebugEnabled) return;
    const action = matchWheel(event);
    const before = useSpace.getState().view;
    const delta =
      useCanvasInspect.getState().flipX && action === 'scrollHorizontal'
        ? { deltaX: -(event.deltaX || event.deltaY), deltaY: 0 }
        : event;
    const view = p && wheelView(action, p, before, delta);
    if (view) viewport(view);
    if (inputDebugEnabled && action) {
      const amount = action === 'scrollHorizontal' ? event.deltaX || event.deltaY : event.deltaY;
      const direction = !amount
        ? '沒有位移'
        : action === 'scrollHorizontal'
          ? amount < 0
            ? '向左'
            : '向右'
          : amount < 0
            ? '向上'
            : '向下';
      const result = !p
        ? '找不到游標位置'
        : !useSpace.getState().scene
          ? '沒有開啟作品'
          : !amount
            ? '沒有位移'
            : action === 'wheelZoom' && view?.scale === before.scale
              ? '已達縮放界限'
              : '完成';
      reportWheel(
        inputName({ id: action, binding: { type: 'wheel', ...readModifiers(event) } }),
        `${result}（${direction}）`,
      );
    }
  };
  content.addEventListener('wheel', handle, { capture: true, passive: false });
  return () => content.removeEventListener('wheel', handle, true);
}
