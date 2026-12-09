import { useEffect, useRef, useState } from 'react';
import { useDisplay } from '../api/agentView';
import { VIEWPORT_EDGE, viewportLayoutSize } from './scale';

export function useMenu(captureOutside = false) {
  const [open, setOpen] = useState(false),
    button = useRef<HTMLButtonElement>(null),
    area = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const clamp = () => {
      const panel = area.current?.querySelector<HTMLElement>('.background-menu');
      if (!panel) return;
      const zoom = useDisplay.getState().ui_scale / 100;
      panel.style.right = '0px';
      const { width: vw } = viewportLayoutSize(zoom);
      const rect = panel.getBoundingClientRect();
      const left = rect.left / zoom;
      const right = rect.right / zoom;
      if (left < VIEWPORT_EDGE) {
        const shift = VIEWPORT_EDGE - left;
        const maxShift = Math.max(0, vw - VIEWPORT_EDGE - right);
        panel.style.right = `${-Math.min(shift, maxShift)}px`;
      }
    };
    clamp();
    const unsubScale = useDisplay.subscribe(clamp);
    if (typeof window !== 'undefined') window.addEventListener('resize', clamp);
    const escape = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        setOpen(false);
        button.current?.focus();
      }
    };
    const outside = (e: PointerEvent) => {
      if (!area.current?.contains(e.target as Node) && !button.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('keydown', escape, true);
    document.addEventListener('pointerdown', outside, captureOutside);
    return () => {
      unsubScale();
      if (typeof window !== 'undefined') window.removeEventListener('resize', clamp);
      document.removeEventListener('keydown', escape, true);
      document.removeEventListener('pointerdown', outside, captureOutside);
    };
  }, [open, captureOutside]);
  return { open, setOpen, button, area };
}
