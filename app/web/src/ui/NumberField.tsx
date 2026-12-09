import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react';
import { createPortal } from 'react-dom';
import { Check, ChevronDown, Minus, Plus } from 'lucide-react';
import { VIEWPORT_EDGE, clampEdge, useUiScale, viewportLayoutSize } from './scale';
import './number-field.css';

export type NumberFieldProps = {
  value: number;
  min: number;
  max: number;
  unit?: string;
  presets?: readonly number[];
  steppers?: boolean;
  resetValue?: number;
  compact?: boolean;
  disabled?: boolean;
  label: string;
  onCommit: (value: number) => void;
  onPreview?: (value: number | null) => void;
};

export function clampNumberField(raw: string, fallback: number, min: number, max: number): number {
  const trimmed = raw.trim();
  if (!trimmed) return fallback;
  const parsed = Number(trimmed);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.max(min, Math.min(max, Math.round(parsed)));
}

export function stepPreset(value: number, direction: -1 | 1, min: number, max: number, presets?: readonly number[]) {
  if (presets?.length) {
    const sorted = [...presets].filter((n) => n >= min && n <= max).sort((a, b) => a - b);
    if (direction < 0) {
      for (let i = sorted.length - 1; i >= 0; i--) if (sorted[i] < value) return sorted[i];
      return min;
    }
    for (const n of sorted) if (n > value) return n;
    return max;
  }
  return Math.max(min, Math.min(max, value + direction * 10));
}

function PresetMenu({
  anchor,
  presets,
  value,
  unit,
  onSelect,
  onPreview,
  onClose,
}: {
  anchor: React.RefObject<HTMLDivElement | null>;
  presets: readonly number[];
  value: number;
  unit?: string;
  onSelect: (n: number) => void;
  onPreview?: (n: number | null) => void;
  onClose: () => void;
}) {
  const zoom = useUiScale();
  const menuRef = useRef<HTMLDivElement>(null);
  const dialog = anchor.current?.closest('dialog') ?? null;
  const host = dialog ?? document.body;

  useLayoutEffect(() => {
    const trigger = anchor.current;
    const menu = menuRef.current;
    if (!trigger || !menu) return;
    const place = () => {
      const { width: vw, height: vh } = viewportLayoutSize(zoom);
      const hostRect = dialog?.getBoundingClientRect();
      const originX = hostRect ? hostRect.left / zoom : 0;
      const originY = hostRect ? hostRect.top / zoom : 0;
      const minX = hostRect ? Math.max(VIEWPORT_EDGE, originX + VIEWPORT_EDGE) : VIEWPORT_EDGE;
      const maxX = hostRect ? Math.min(vw - VIEWPORT_EDGE, hostRect.right / zoom - VIEWPORT_EDGE) : vw - VIEWPORT_EDGE;
      const minY = hostRect ? Math.max(VIEWPORT_EDGE, originY + VIEWPORT_EDGE) : VIEWPORT_EDGE;
      const maxY = hostRect ? Math.min(vh - VIEWPORT_EDGE, hostRect.bottom / zoom - VIEWPORT_EDGE) : vh - VIEWPORT_EDGE;
      const rect = trigger.getBoundingClientRect();
      const left = rect.left / zoom;
      const top = rect.top / zoom;
      const bottom = rect.bottom / zoom;
      const width = Math.max(84, rect.width / zoom);
      const gap = 4;
      const below = maxY - bottom - gap;
      const above = top - minY - gap;
      const maxH = Math.min(240, maxY - minY);
      const naturalH = Math.min(maxH, menu.scrollHeight + 2);
      const opensAbove = below < naturalH && above > below;
      const room = Math.max(60, Math.min(maxH, opensAbove ? above : below));
      menu.style.minWidth = `${width}px`;
      menu.style.maxHeight = `${room}px`;
      const actualW = menu.offsetWidth || width;
      const actualH = Math.min(menu.offsetHeight || naturalH, room);
      const clampedX = Math.max(minX, Math.min(left, maxX - actualW));
      const clampedY = Math.max(minY, Math.min(opensAbove ? top - gap - actualH : bottom + gap, maxY - actualH));
      menu.style.left = `${clampedX - originX}px`;
      menu.style.top = `${clampedY - originY}px`;
    };
    place();
    const active = menu.querySelector<HTMLElement>('[aria-selected="true"]');
    active?.scrollIntoView({ block: 'nearest' });
    const observer = new ResizeObserver(place);
    observer.observe(trigger);
    observer.observe(menu);
    window.addEventListener('resize', place);
    window.addEventListener('scroll', place, true);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', place);
      window.removeEventListener('scroll', place, true);
    };
  }, [anchor, dialog, zoom, presets]);

  useEffect(() => {
    const outside = (e: PointerEvent) => {
      const target = e.target as Node;
      if (!anchor.current?.contains(target) && !menuRef.current?.contains(target)) onClose();
    };
    const esc = (e: KeyboardEvent | globalThis.KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('pointerdown', outside, true);
    window.addEventListener('keydown', esc, true);
    return () => {
      window.removeEventListener('pointerdown', outside, true);
      window.removeEventListener('keydown', esc, true);
      onPreview?.(null);
    };
  }, [anchor, onClose, onPreview]);

  return createPortal(
    <div
      ref={menuRef}
      role="listbox"
      className={'glass number-field-menu' + (dialog ? ' in-dialog' : '')}
      onPointerDown={(e) => e.stopPropagation()}
      onMouseLeave={() => onPreview?.(null)}
    >
      {presets.map((n) => {
        const selected = n === value;
        return (
          <button
            key={n}
            type="button"
            role="option"
            aria-selected={selected}
            onMouseEnter={() => onPreview?.(n)}
            onFocus={() => onPreview?.(n)}
            onClick={() => {
              onPreview?.(null);
              onSelect(n);
            }}
          >
            <span>
              {n}
              {unit ?? ''}
            </span>
            {selected && <Check size={12} />}
          </button>
        );
      })}
    </div>,
    host,
  );
}

export function NumberField({
  value,
  min,
  max,
  unit,
  presets,
  steppers = false,
  resetValue,
  compact = false,
  disabled = false,
  label,
  onCommit,
  onPreview,
}: NumberFieldProps) {
  const [text, setText] = useState(String(value));
  const [editing, setEditing] = useState(false);
  const [open, setOpen] = useState(false);
  const boxRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!editing) setText(String(value));
  }, [value, editing]);

  useEffect(() => {
    if (disabled) setOpen(false);
  }, [disabled]);

  const commit = (raw: string) => {
    const next = clampNumberField(raw, value, min, max);
    setText(String(next));
    setEditing(false);
    onPreview?.(null);
    if (next !== value) onCommit(next);
  };

  const applyValue = (next: number) => {
    const clamped = Math.max(min, Math.min(max, Math.round(next)));
    setText(String(clamped));
    setEditing(false);
    onPreview?.(null);
    if (clamped !== value) onCommit(clamped);
  };

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.nativeEvent.isComposing) return;
    if (e.key === 'Enter') {
      e.preventDefault();
      commit(text);
      setOpen(false);
      inputRef.current?.blur();
      return;
    }
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      setText(String(value));
      setEditing(false);
      setOpen(false);
      onPreview?.(null);
      inputRef.current?.blur();
      return;
    }
    if (e.altKey && e.key === 'ArrowDown' && presets?.length) {
      e.preventDefault();
      setOpen((was) => !was);
      return;
    }
    if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
      e.preventDefault();
      const base = clampNumberField(text, value, min, max);
      const delta = (e.key === 'ArrowUp' ? 1 : -1) * (e.shiftKey ? 10 : 1);
      applyValue(base + delta);
    }
  };

  const hasPresets = !!presets?.length;

  return (
    <div className={'number-field-group' + (compact ? ' compact' : '')}>
      {steppers && (
        <button
          type="button"
          className="number-field-step"
          aria-label={`減小${label}`}
          disabled={disabled || value <= min}
          onClick={() => applyValue(stepPreset(value, -1, min, max, presets))}
        >
          <Minus size={13} />
        </button>
      )}
      <div className={'number-field' + (disabled ? ' is-disabled' : '')} ref={boxRef}>
        <input
          ref={inputRef}
          type="text"
          inputMode="numeric"
          aria-label={label}
          value={editing ? text : String(value)}
          disabled={disabled}
          onFocus={(e) => {
            setEditing(true);
            setText(String(value));
            e.currentTarget.select();
          }}
          onChange={(e) => {
            const raw = e.currentTarget.value;
            setEditing(true);
            setText(raw);
            if (onPreview) {
              const parsed = Number(raw.trim());
              if (raw.trim() && Number.isFinite(parsed)) onPreview(Math.max(min, Math.min(max, Math.round(parsed))));
            }
          }}
          onBlur={() => commit(text)}
          onKeyDown={onKeyDown}
        />
        {unit && <span className="number-field-unit">{unit}</span>}
        {hasPresets && (
          <button
            type="button"
            className="number-field-toggle"
            aria-label={`${label}常用值`}
            aria-haspopup="listbox"
            aria-expanded={open}
            disabled={disabled}
            onPointerDown={(e) => e.preventDefault()}
            onClick={() => setOpen((was) => !was)}
          >
            <ChevronDown size={13} />
          </button>
        )}
      </div>
      {steppers && (
        <button
          type="button"
          className="number-field-step"
          aria-label={`增大${label}`}
          disabled={disabled || value >= max}
          onClick={() => applyValue(stepPreset(value, 1, min, max, presets))}
        >
          <Plus size={13} />
        </button>
      )}
      {resetValue !== undefined && (
        <button
          type="button"
          className="link number-field-reset"
          disabled={disabled || value === resetValue}
          onClick={() => applyValue(resetValue)}
        >
          重設
        </button>
      )}
      {open && hasPresets && (
        <PresetMenu
          anchor={boxRef}
          presets={presets}
          value={value}
          unit={unit}
          onSelect={(n) => {
            applyValue(n);
            setOpen(false);
          }}
          onPreview={onPreview}
          onClose={() => setOpen(false)}
        />
      )}
    </div>
  );
}
