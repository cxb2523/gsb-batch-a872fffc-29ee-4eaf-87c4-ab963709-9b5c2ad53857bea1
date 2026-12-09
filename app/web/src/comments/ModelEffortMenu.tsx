import { useLayoutEffect, useRef, type KeyboardEvent, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { Check } from 'lucide-react';
import { VIEWPORT_EDGE, clampEdge, useUiScale, viewportLayoutSize } from '../ui/scale';

export const EFFORT_MENU_WIDTH = 140;
const gap = 4;

export type EffortMenuProps = {
  menuRef: RefObject<HTMLDivElement | null>;
  flyoutRef: RefObject<HTMLDivElement | null>;
  rowId: string;
  efforts: readonly string[];
  selectedEffort: string | null | undefined;
  disabled?: boolean;
  onSideChange?: (toLeft: boolean) => void;
  onPick: (effort: string) => void;
  onBack: () => void;
  onClose: () => void;
  onMouseEnter?: () => void;
};

export function ModelEffortMenu({
  menuRef,
  flyoutRef,
  rowId,
  efforts,
  selectedEffort,
  disabled,
  onSideChange,
  onPick,
  onBack,
  onClose,
  onMouseEnter,
}: EffortMenuProps) {
  const zoom = useUiScale();
  const localRef = useRef<HTMLDivElement>(null);
  const ref = flyoutRef ?? localRef;

  useLayoutEffect(() => {
    const main = menuRef.current;
    const sub = ref.current;
    if (!main || !sub) return;
    const place = () => {
      const row = main.querySelector<HTMLElement>(`[data-model-row="${CSS.escape(rowId)}"]`);
      if (!row) return;
      const { width: vw, height: vh } = viewportLayoutSize(zoom);
      const mainBox = main.getBoundingClientRect();
      const rowBox = row.getBoundingClientRect();
      const mainLeft = mainBox.left / zoom;
      const mainRight = mainBox.right / zoom;
      const rowTop = rowBox.top / zoom;
      const subW = sub.offsetWidth || EFFORT_MENU_WIDTH;
      const subH = sub.offsetHeight;
      const fitsRight = mainRight + gap + subW <= vw - VIEWPORT_EDGE;
      const fitsLeft = mainLeft - gap - subW >= VIEWPORT_EDGE;
      const toLeft = !fitsRight && fitsLeft;
      onSideChange?.(toLeft);
      const rawLeft = toLeft ? mainLeft - gap - subW : mainRight + gap;
      sub.style.left = `${clampEdge(rawLeft, subW, vw)}px`;
      sub.style.top = `${clampEdge(rowTop - 4, subH, vh)}px`;
      sub.style.maxHeight = `${Math.max(80, vh - VIEWPORT_EDGE * 2)}px`;
    };
    place();
    const observer = new ResizeObserver(place);
    observer.observe(main);
    observer.observe(sub);
    const rows = main.querySelector('.model-rows');
    rows?.addEventListener('scroll', place);
    window.addEventListener('resize', place);
    return () => {
      observer.disconnect();
      rows?.removeEventListener('scroll', place);
      window.removeEventListener('resize', place);
    };
  }, [menuRef, ref, rowId, zoom, efforts.length, onSideChange]);

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const buttons = Array.from(e.currentTarget.querySelectorAll<HTMLButtonElement>('button:not(:disabled)'));
    const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      e.stopPropagation();
      const next = ((index < 0 ? 0 : index) + (e.key === 'ArrowDown' ? 1 : -1) + buttons.length) % buttons.length;
      buttons[next]?.focus();
    } else if (e.key === 'ArrowLeft') {
      e.preventDefault();
      e.stopPropagation();
      onBack();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      onClose();
    }
  };

  const content = (
    <div
      ref={ref}
      className="glass model-effort-menu"
      role="menu"
      aria-label="思考強度"
      onPointerDown={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
      onMouseEnter={onMouseEnter}
      onKeyDown={onKeyDown}
    >
      <small>思考強度</small>
      {efforts.map((level) => {
        const active = selectedEffort === level;
        return (
          <button
            key={level}
            type="button"
            role="menuitemradio"
            aria-checked={active}
            aria-pressed={active}
            disabled={disabled}
            onClick={() => onPick(level)}
          >
            {level}
            {active && <Check size={13} />}
          </button>
        );
      })}
    </div>
  );

  if (typeof document === 'undefined') return content;
  return createPortal(content, document.body);
}
