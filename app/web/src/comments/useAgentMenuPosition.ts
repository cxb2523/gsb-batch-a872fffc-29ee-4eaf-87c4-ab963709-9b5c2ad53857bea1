import { useLayoutEffect, useRef, useState } from 'react';
import { VIEWPORT_EDGE, clampEdge, useUiScale, viewportLayoutSize } from '../ui/scale';

// Submenus track the active row as the list scrolls and the prompt card grows.
export function useAgentMenuPosition(open: boolean, context: boolean, branch: string | null, count: number) {
  const zoom = useUiScale();
  const ref = useRef<HTMLDivElement>(null),
    main = useRef<HTMLDivElement>(null);
  const [left, setLeft] = useState(false);
  function position() {
    const panel = main.current,
      trigger = ref.current;
    if (!panel || !trigger) return;
    const { width: vw, height: vh } = viewportLayoutSize(zoom);
    const rect = trigger.getBoundingClientRect();
    if (!context) {
      const trigLeft = rect.left / zoom;
      const trigTop = rect.top / zoom;
      const trigBottom = rect.bottom / zoom;
      const panelW = panel.offsetWidth;
      const panelH = panel.offsetHeight;
      const clampedX = clampEdge(trigLeft, panelW, vw);
      const below = vh - VIEWPORT_EDGE - trigBottom - 4;
      const above = trigTop - VIEWPORT_EDGE - 4;
      const desiredY = below < panelH && above > below ? trigTop - 4 - panelH : trigBottom + 4;
      const clampedY = clampEdge(desiredY, panelH, vh);
      panel.style.left = `${clampedX - trigLeft}px`;
      panel.style.top = `${clampedY - trigTop}px`;
    }
    const box = panel.getBoundingClientRect();
    const sub = panel.querySelector<HTMLElement>('.agent-sub');
    const row = panel.querySelector<HTMLElement>(`[data-branch="${branch}"]`);
    if (!sub || !row) return;
    const right = box.right / zoom,
      panelLeft = box.left / zoom,
      panelTop = box.top / zoom;
    const subW = sub.offsetWidth;
    const subH = sub.offsetHeight;
    const fitsRight = right + 4 + subW <= vw - VIEWPORT_EDGE;
    const fitsLeft = panelLeft - 4 - subW >= VIEWPORT_EDGE;
    const toLeft = !fitsRight;
    setLeft(toLeft);
    const desiredSubX = toLeft ? (fitsLeft ? panelLeft - 4 - subW : panelLeft) : right + 4;
    const clampedSubX = clampEdge(desiredSubX, subW, vw);
    const desiredSubY = row.getBoundingClientRect().top / zoom;
    const clampedSubY = clampEdge(desiredSubY, subH, vh);
    sub.style.left = `${clampedSubX - panelLeft - panel.clientLeft}px`;
    sub.style.top = `${clampedSubY - panelTop - panel.clientTop}px`;
  }
  useLayoutEffect(() => {
    if (!open || !main.current) return;
    main.current.getAnimations().forEach((a) => a.finish());
    position();
    if (context && !branch) main.current.focus({ preventScroll: true });
    const observer = new ResizeObserver(position);
    observer.observe(main.current);
    const sub = main.current.querySelector('.agent-sub');
    if (sub) observer.observe(sub);
    window.addEventListener('resize', position);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', position);
    };
  }, [open, context, branch, count, zoom]);
  return { ref, main, left, position };
}
