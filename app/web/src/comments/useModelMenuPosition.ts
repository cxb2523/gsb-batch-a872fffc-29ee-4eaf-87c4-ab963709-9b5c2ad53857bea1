import { useLayoutEffect, type RefObject } from 'react';
import { VIEWPORT_EDGE, clampEdge, useUiScale, viewportLayoutSize } from '../ui/scale';

const gap = 4;
const maxHeight = 420;

export function useModelMenuPosition(
  anchor: RefObject<HTMLDivElement | null>,
  panel: RefObject<HTMLDivElement | null>,
  open: boolean,
) {
  const zoom = useUiScale();
  useLayoutEffect(() => {
    if (!open) return;
    const trigger = anchor.current;
    const menu = panel.current;
    const rows = menu?.querySelector<HTMLElement>('.model-rows');
    if (!trigger || !menu || !rows) return;
    const position = () => {
      const { width: vw, height: vh } = viewportLayoutSize(zoom);
      const rect = trigger.getBoundingClientRect();
      const below = vh - VIEWPORT_EDGE - rect.bottom / zoom - gap;
      const above = rect.top / zoom - VIEWPORT_EDGE - gap;
      const chromeHeight = menu.offsetHeight - rows.offsetHeight;
      const desired = Math.min(maxHeight, vh - VIEWPORT_EDGE * 2, chromeHeight + rows.scrollHeight);
      const opensAbove = below < desired && above > below;
      const room = Math.max(80, Math.min(maxHeight, vh - VIEWPORT_EDGE * 2, opensAbove ? above : below));
      menu.style.setProperty('--model-menu-room', `${room}px`);
      const menuW = menu.offsetWidth || Math.min(280, vw - VIEWPORT_EDGE * 2);
      const menuH = Math.min(menu.offsetHeight || desired, room);
      menu.style.left = `${clampEdge(rect.left / zoom, menuW, vw)}px`;
      const top = opensAbove ? rect.top / zoom - gap - menuH : rect.bottom / zoom + gap;
      menu.style.top = `${clampEdge(top, menuH, vh)}px`;
    };
    // The opening animation transforms the composer/thread card; anchor to its final position.
    trigger
      .closest('.composer,.thread-card')
      ?.getAnimations()
      .forEach((animation) => animation.finish());
    position();
    const observer = new ResizeObserver(position);
    observer.observe(trigger);
    observer.observe(menu);
    observer.observe(rows);
    const host = trigger.closest('.composer,.thread-card');
    if (host) observer.observe(host);
    window.addEventListener('resize', position);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', position);
    };
  }, [anchor, panel, open, zoom]);
}
