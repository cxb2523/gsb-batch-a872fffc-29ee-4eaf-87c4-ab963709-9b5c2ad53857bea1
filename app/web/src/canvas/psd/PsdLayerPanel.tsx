import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type MouseEvent,
  type PointerEvent,
} from 'react';
import { createPortal } from 'react-dom';
import {
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  Download,
  Eye,
  EyeOff,
  Folder,
  Layers,
  LayoutGrid,
  Link2,
  Pin,
  Plus,
  RotateCcw,
} from 'lucide-react';
import {
  bounds,
  PSD_BLEND_LABELS,
  PSD_BLEND_MODES,
  PSD_SPECIAL_8_MODES,
  titleOf,
  type PsdLayerNode,
} from '@sakkan/shared';
import { asset } from '../../api/client';
import { run } from '../../api/workspace';
import type { Size } from '../../comments/model';
import { clampEdge, useUiScale, viewportLayoutSize } from '../../ui/scale';
import type { Point, Tile } from '../geometry';
import { usePanelPlacement } from '../layerPosition';
import { tileMedia, useTilePosition } from '../media/session';
import {
  applyLayerComp,
  downloadCurrentPng,
  materializeComps,
  materializeCurrent,
  organizeLayers,
  renameLayerComp,
  resetDocument,
  saveLayerComp,
  setLayerBlend,
  setLayerFill,
  setLayerOpacity,
  setLayerVisibility,
  toggleMaskPreview,
  toggleOriginalComposite,
  toggleSolo,
  usePsdDocument,
  type PsdDocument,
} from './psdStore';
import { flatten, menuActions, type Row, type Ready, type Menu, type MenuAction } from './psdMenu';
import './psd-panel.css';
type Mode = keyof typeof PSD_BLEND_LABELS;
const rowHeight = 39,
  listHeight = 310,
  overscan = 4;
const special = new Set<string>(PSD_SPECIAL_8_MODES);
const percent = (v: number) => Math.round(v * 100);
const act = (fn: () => unknown) => run(async () => fn());
function usePlacement(t: Tile, size: Size) {
  return usePanelPlacement(bounds(useTilePosition(t) ?? t), size, t.id);
}

// Input and scrubbing are mutually exclusive: never commit the click value at the end of a drag.
function PercentField({
  label,
  value,
  change,
  disabled,
}: {
  label: string;
  value: number;
  change: (v: number) => void;
  disabled: boolean;
}) {
  const [draft, edit] = useState<string | null>(null),
    input = useRef<HTMLInputElement>(null),
    cancelled = useRef(false);
  const drag = useRef<{ id: number; start: number; last: number; value: number; moved: boolean } | null>(null),
    zoom = useUiScale();
  const open = () => {
    cancelled.current = false;
    edit(String(percent(value)));
  };
  useLayoutEffect(() => {
    if (draft !== null && input.current !== document.activeElement) input.current?.select();
  }, [draft]);
  const clamp = (n: number) => Math.min(100, Math.max(0, n));
  const finish = () => {
    const n = Number(draft);
    if (!disabled && !cancelled.current && draft?.trim() && Number.isFinite(n)) change(clamp(n) / 100);
    edit(null);
  };
  return draft !== null ? (
    <label className="psd-scrub editing">
      <span>{label}</span>
      <input
        ref={input}
        aria-label={label}
        type="number"
        min="0"
        max="100"
        step="any"
        value={draft}
        disabled={disabled}
        onChange={(e) => edit(e.target.value)}
        onBlur={finish}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing) return;
          if (e.key === 'Escape' || e.key === 'Enter') {
            e.preventDefault();
            cancelled.current = e.key === 'Escape';
            e.currentTarget.blur();
          }
        }}
      />
      %
    </label>
  ) : (
    <button
      type="button"
      className="psd-scrub"
      aria-label={`${label} ${percent(value)}%`}
      title="左右拖曳調整，Shift 精調；點一下輸入百分比"
      disabled={disabled}
      onPointerDown={(e) => {
        if (!e.isPrimary || e.button !== 0) return;
        e.preventDefault();
        e.currentTarget.setPointerCapture(e.pointerId);
        drag.current = { id: e.pointerId, start: e.clientX, last: e.clientX, value: value * 100, moved: false };
      }}
      onPointerMove={(e) => {
        const d = drag.current;
        if (d?.id !== e.pointerId || (!d.moved && Math.abs(e.clientX - d.start) < 3)) return;
        d.moved = true;
        d.value = clamp(d.value + ((e.clientX - d.last) / zoom) * (e.shiftKey ? 0.1 : 0.5));
        d.last = e.clientX;
        change(Math.round(d.value * 10) / 1000);
      }}
      onPointerUp={(e) => {
        if (drag.current?.id !== e.pointerId) return;
        const { moved } = drag.current;
        drag.current = null;
        if (!moved) open();
      }}
      onLostPointerCapture={() => {
        drag.current = null;
      }}
      onClick={(e) => {
        if (!e.detail) open();
      }}
    >
      <span>{label}</span>
      <b>{percent(value)}%</b>
    </button>
  );
}
function ActiveBar({ doc, layer, disabled }: { doc: Ready; layer?: PsdLayerNode; disabled: boolean }) {
  const blocked = !layer || disabled;
  return (
    <div className="psd-controls">
      <div className="psd-active-line">
        <select
          aria-label="混合模式"
          value={layer?.blendMode ?? 'normal'}
          disabled={blocked}
          onChange={(e) => setLayerBlend(doc, layer!.id, e.target.value as Mode)}
        >
          {layer?.kind === 'group' && <option value="pass through">穿透</option>}
          {layer && !Object.hasOwn(PSD_BLEND_LABELS, layer.blendMode) && (
            <option value={layer.blendMode}>{layer.blendMode}</option>
          )}
          {PSD_BLEND_MODES.map((m) => (
            <option key={m} value={m}>
              {PSD_BLEND_LABELS[m]}
            </option>
          ))}
        </select>
        <PercentField
          label="不透明度"
          value={layer?.opacity ?? 1}
          disabled={blocked}
          change={(v) => setLayerOpacity(doc, layer!.id, v)}
        />
      </div>
      {layer && special.has(layer.blendMode) && (layer.fillOpacity < 1 || !layer.transparencyShapesLayer) && (
        <div className="psd-fill">
          <PercentField
            label="填充"
            value={layer.fillOpacity}
            disabled={disabled}
            change={(v) => setLayerFill(doc, layer.id, v)}
          />
        </div>
      )}
    </div>
  );
}

function ContextMenu({ at, actions, close }: { at: Point; actions: MenuAction[]; close: () => void }) {
  const ref = useRef<HTMLDivElement>(null),
    zoom = useUiScale();
  useLayoutEffect(() => {
    const el = ref.current!,
      before = document.activeElement;
    const place = () => {
      const s = viewportLayoutSize(zoom);
      el.style.left = `${clampEdge(at.x / zoom, el.offsetWidth, s.width)}px`;
      el.style.top = `${clampEdge(at.y / zoom, el.offsetHeight, s.height)}px`;
    };
    place();
    el.querySelector<HTMLElement>('button:not(:disabled)')?.focus({ preventScroll: true });
    window.addEventListener('resize', place);
    return () => {
      window.removeEventListener('resize', place);
      if (el.contains(document.activeElement) && before instanceof HTMLElement && before.isConnected)
        before.focus({ preventScroll: true });
    };
  }, [at.x, at.y, zoom]);
  useEffect(() => {
    const outside = (e: PointerEventInit & Event) => {
      if (!ref.current?.contains(e.target as Node)) close();
    };
    window.addEventListener('pointerdown', outside, true);
    window.addEventListener('blur', close);
    return () => {
      window.removeEventListener('pointerdown', outside, true);
      window.removeEventListener('blur', close);
    };
  }, [close]);
  return createPortal(
    <div
      ref={ref}
      className="glass psd-context-menu"
      role="menu"
      aria-label="PSD 操作"
      onContextMenu={(e) => e.preventDefault()}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === 'Escape' || e.key === 'Tab') {
          e.preventDefault();
          close();
        }
        if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
          e.preventDefault();
          const buttons = Array.from(ref.current!.querySelectorAll<HTMLButtonElement>('button:enabled'));
          const i = buttons.findIndex((b) => b === document.activeElement);
          buttons.at((i + (e.key === 'ArrowDown' ? 1 : -1)) % buttons.length)?.focus();
        }
      }}
    >
      {actions.map((a) => (
        <button
          key={a.label}
          role="menuitem"
          disabled={a.disabled}
          title={a.title}
          onClick={() => {
            close();
            act(a.action);
          }}
        >
          {a.label}
        </button>
      ))}
    </div>,
    document.body,
  );
}
function CompStrip({ doc, disabled, menu }: { doc: Ready; disabled: boolean; menu: (m: Menu) => void }) {
  const [editing, setEditing] = useState<string | null>(null),
    strip = useRef<HTMLDivElement>(null),
    cancel = useRef(false);
  const items = [
    { id: null, name: '原始狀態', source: 'original' },
    ...doc.manifest.layerComps,
    ...doc.state.userComps,
  ];
  useLayoutEffect(() => {
    strip.current?.querySelector('[aria-pressed="true"]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [doc.state.activeCompId]);
  return (
    <div className="psd-comps">
      <div ref={strip} className="psd-comp-strip" aria-label="圖層組合">
        {items.map((c) =>
          c.id && c.id === editing ? (
            <input
              key={c.id}
              className="psd-comp-rename"
              aria-label="組合名稱"
              maxLength={512}
              defaultValue={c.name}
              autoFocus
              onFocus={(e) => e.currentTarget.select()}
              onBlur={(e) => {
                if (!cancel.current && !disabled) renameLayerComp(doc, c.id!, e.target.value);
                setEditing(null);
              }}
              onKeyDown={(e) => {
                if (!e.nativeEvent.isComposing && (e.key === 'Enter' || e.key === 'Escape')) {
                  e.preventDefault();
                  cancel.current = e.key === 'Escape';
                  e.currentTarget.blur();
                }
              }}
            />
          ) : (
            <button
              key={c.id ?? ':original:'}
              className="psd-comp"
              title={c.source === 'sakkan-user' ? `${c.name} · 雙擊改名，右鍵刪除` : c.name}
              disabled={disabled}
              aria-pressed={
                doc.state.activeCompId === c.id && !Object.keys(doc.state.overrides).length && !doc.soloLayerId
              }
              onClick={() => applyLayerComp(doc, c.id)}
              onDoubleClick={() => {
                if (c.source === 'sakkan-user') {
                  cancel.current = false;
                  setEditing(c.id);
                }
              }}
              onContextMenu={(e) => {
                if (c.source === 'sakkan-user') {
                  e.preventDefault();
                  menu({ comp: c.id!, at: { x: e.clientX, y: e.clientY } });
                }
              }}
            >
              {c.name}
            </button>
          ),
        )}
      </div>
      <button
        className="psd-add"
        title="新增自訂組合"
        aria-label="新增自訂組合"
        disabled={disabled}
        onClick={() => act(() => saveLayerComp(doc))}
      >
        <Plus size={13} />
      </button>
    </div>
  );
}
function assetUrl(doc: PsdDocument, name: string) {
  return asset('psdAsset', { id: doc.workId, version_id: doc.versionId, asset: name });
}
function Swatch({ doc, node, disabled }: { doc: Ready; node: PsdLayerNode; disabled: boolean }) {
  const mask = node.mask ?? node.realMask,
    maskAsset = mask?.proxyAsset ?? mask?.originalAsset;
  return (
    <>
      {node.kind === 'group' ? (
        <Folder size={15} />
      ) : (
        <span className="psd-thumb">
          {node.assets && <img draggable={false} src={assetUrl(doc, node.assets.thumbnail)} alt="" />}
        </span>
      )}
      {mask && (
        <>
          <Link2 size={10} className="psd-chain" />
          <button
            className="psd-mask-thumb"
            aria-label={`預覽${node.name}遮罩`}
            aria-pressed={doc.maskPreviewLayerId === node.id}
            title="預覽紅寶石遮罩"
            disabled={disabled}
            style={{ backgroundColor: mask.defaultColor ? 'var(--white)' : 'var(--shadow-ink)' }}
            onClick={(e) => {
              e.stopPropagation();
              toggleMaskPreview(doc, node.id);
            }}
          >
            {maskAsset && <img draggable={false} alt="" src={assetUrl(doc, maskAsset)} />}
          </button>
        </>
      )}
    </>
  );
}
function useSweep(doc: Ready, rows: Row[], disabled: boolean) {
  const gesture = useRef<{ pointer: number; value: boolean; last: number; seen: Set<string> } | null>(null);
  useEffect(() => {
    const end = (e: globalThis.PointerEvent) => {
      if (gesture.current?.pointer === e.pointerId) gesture.current = null;
    };
    const cancel = () => {
      gesture.current = null;
    };
    window.addEventListener('pointerup', end, true);
    window.addEventListener('pointercancel', end, true);
    window.addEventListener('blur', cancel);
    return () => {
      window.removeEventListener('pointerup', end, true);
      window.removeEventListener('pointercancel', end, true);
      window.removeEventListener('blur', cancel);
    };
  }, []);
  return {
    down(e: PointerEvent<HTMLButtonElement>, i: number) {
      if (disabled || !e.isPrimary || e.button !== 0) return;
      e.preventDefault();
      e.stopPropagation();
      // Pen/touch implicit capture would prevent pointerenter on adjacent eyes.
      if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId);
      const n = rows[i].node;
      if (e.altKey) {
        gesture.current = null;
        toggleSolo(doc, n.id);
        return;
      }
      gesture.current = { pointer: e.pointerId, value: !n.visible, last: i, seen: new Set([n.id]) };
      setLayerVisibility(doc, n.id, !n.visible);
    },
    enter(e: PointerEvent<HTMLButtonElement>, i: number) {
      const g = gesture.current;
      if (disabled || g?.pointer !== e.pointerId || !(e.buttons & 1)) return;
      const crossed = rows.slice(Math.min(i, g.last), Math.max(i, g.last) + 1);
      const ids = (g.last > i ? crossed.reverse() : crossed).map((r) => r.node.id).filter((id) => !g.seen.has(id));
      g.last = i;
      ids.forEach((id) => g.seen.add(id));
      if (ids.length) setLayerVisibility(doc, ids, g.value);
    },
  };
}
type Selection = { ids: string[]; anchor: string; focus: string };
function pick(e: MouseEvent, id: string, rows: Row[], s: Selection): Selection {
  const add = e.ctrlKey || e.metaKey;
  if (e.shiftKey) {
    const a = rows.findIndex((r) => r.node.id === s.anchor),
      b = rows.findIndex((r) => r.node.id === id);
    if (a >= 0)
      return {
        anchor: s.anchor,
        focus: id,
        ids: [
          ...new Set([...(add ? s.ids : []), ...rows.slice(Math.min(a, b), Math.max(a, b) + 1).map((r) => r.node.id)]),
        ],
      };
  }
  const ids = add ? (s.ids.includes(id) ? s.ids.filter((v) => v !== id) : [...s.ids, id]) : [id];
  return { ids, anchor: id, focus: ids.includes(id) ? id : (ids.at(-1) ?? '') };
}
function flipFolder(n: PsdLayerNode, closed: Set<string>, recursive: boolean) {
  const next = new Set(closed),
    collapse = !closed.has(n.id);
  function flip(node: PsdLayerNode) {
    if (node.kind !== 'group') return;
    if (collapse) next.add(node.id);
    else next.delete(node.id);
    if (recursive) node.children?.forEach(flip);
  }
  flip(n);
  return next;
}
function LayerNameInput({
  doc,
  n,
  done,
  disabled,
}: {
  doc: Ready;
  n: PsdLayerNode;
  done: () => void;
  disabled: boolean;
}) {
  const cancel = useRef(false);
  return (
    <input
      className="psd-comp-rename"
      aria-label="圖層名稱"
      style={{ flex: '0 1 112px', minWidth: 0 }}
      disabled={disabled}
      defaultValue={n.name}
      autoFocus
      onFocus={(e) => e.currentTarget.select()}
      onClick={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (!e.nativeEvent.isComposing && (e.key === 'Enter' || e.key === 'Escape')) {
          e.preventDefault();
          cancel.current = e.key === 'Escape';
          e.currentTarget.blur();
        }
      }}
      onBlur={(e) => {
        const name = e.currentTarget.value.trim();
        done();
        if (!disabled && !cancel.current && name && n.name !== name)
          act(() => organizeLayers(doc, { op: 'rename', layer_id: n.id, name }));
      }}
    />
  );
}
type TreeProps = {
  doc: Ready;
  disabled: boolean;
  rows: Row[];
  selection: Selection;
  choose: (s: Selection) => void;
  closed: Set<string>;
  fold: (n: PsdLayerNode, recursive: boolean) => void;
  editing: string | null;
  rename: (id: string | null) => void;
  menu: (m: Menu) => void;
};
type NameProps = Pick<TreeProps, 'doc' | 'disabled' | 'editing' | 'rename'> & { row: Row };
function RowInfo({ doc, row, disabled, editing, rename }: NameProps) {
  const n = row.node,
    group = n.kind === 'group';
  const info = [
    n.blendMode !== 'normal' &&
      n.blendMode !== 'pass through' &&
      (PSD_BLEND_LABELS[n.blendMode as Mode] ?? n.blendMode),
    n.opacity < 1 && `${percent(n.opacity)}%`,
  ]
    .filter(Boolean)
    .join(' · ');
  return (
    <div className="psd-row-info">
      <div className="psd-name-line">
        {editing === n.id ? (
          <LayerNameInput doc={doc} n={n} done={() => rename(null)} disabled={disabled} />
        ) : (
          <span
            className={'psd-name' + (row.base ? ' clip-base' : '')}
            title={n.name}
            onDoubleClick={() => !disabled && rename(n.id)}
          >
            {n.name}
          </span>
        )}
        {group && (doc.state.radioGroups[n.id] ?? n.isRadioGroup) && <small className="radio">單選</small>}
        {group && n.blendMode === 'pass through' && <small>穿透</small>}
      </div>
      {info && <small className="psd-sub">{info}</small>}
    </div>
  );
}
function Tree({ doc, disabled, rows, selection, choose, closed, fold, menu, editing, rename }: TreeProps) {
  const [scroll, setScroll] = useState(0),
    sweep = useSweep(doc, rows, disabled);
  const start = Math.max(0, Math.min(Math.floor(scroll / rowHeight), rows.length - 1) - overscan);
  const end = start + Math.ceil(listHeight / rowHeight) + 2 * overscan;
  return (
    <div
      className="psd-tree"
      role="tree"
      aria-multiselectable="true"
      aria-label="PSD 圖層樹"
      onScroll={(e) => setScroll(e.currentTarget.scrollTop)}
    >
      <div style={{ height: rows.length * rowHeight, position: 'relative' }}>
        {rows.slice(start, end).map((r, offset) => {
          const i = start + offset,
            n = r.node,
            group = n.kind === 'group';
          return (
            <div
              key={n.id}
              className={'psd-row' + (r.shown ? '' : ' off')}
              style={{ top: i * rowHeight }}
              role="treeitem"
              aria-label={n.name}
              aria-selected={selection.ids.includes(n.id)}
              aria-level={r.depth + 1}
              aria-expanded={group ? !closed.has(n.id) : undefined}
              tabIndex={0}
              onClick={(e) => choose(pick(e, n.id, rows, selection))}
              onKeyDown={(e) => {
                if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) {
                  e.preventDefault();
                  choose({ ids: [n.id], focus: n.id, anchor: n.id });
                }
              }}
              onContextMenu={(e) => {
                e.preventDefault();
                if (!selection.ids.includes(n.id)) choose({ ids: [n.id], focus: n.id, anchor: n.id });
                menu({ layer: n.id, at: { x: e.clientX, y: e.clientY } });
              }}
            >
              {r.depth > 0 && (
                <span aria-hidden="true" className="psd-indent" style={{ width: Math.min(r.depth, 5) * 12 }} />
              )}
              {n.clipping && (
                <span className="psd-clip" title="剪裁至下方基底圖層">
                  ↳
                </span>
              )}
              {group && (
                <button
                  className="psd-fold"
                  aria-label={`${closed.has(n.id) ? '展開' : '收合'}${n.name}`}
                  title="Alt+點擊遞迴展開或收合"
                  onClick={(e) => {
                    e.stopPropagation();
                    fold(n, e.altKey);
                  }}
                >
                  {closed.has(n.id) ? <ChevronRight size={13} /> : <ChevronDown size={13} />}
                </button>
              )}
              <Swatch doc={doc} node={n} disabled={doc.busy} />
              <RowInfo row={r} {...{ doc, disabled, editing, rename }} />
              <button
                className={'psd-eye' + (doc.soloLayerId === n.id ? ' solo' : '')}
                title="按住滑掃開關，Alt+點擊獨奏"
                aria-label={`${n.name}可見度`}
                aria-pressed={n.visible}
                disabled={disabled}
                onPointerDown={(e) => sweep.down(e, i)}
                onPointerEnter={(e) => sweep.enter(e, i)}
                onClick={(e) => {
                  e.stopPropagation();
                  if (!e.detail) setLayerVisibility(doc, n.id, !n.visible);
                }}
              >
                {n.visible ? <Eye size={14} /> : <EyeOff size={14} />}
              </button>
            </div>
          );
        })}
      </div>
    </div>
  );
}
function Footer({ doc }: { doc: Ready }) {
  const compIds = [...doc.manifest.layerComps, ...doc.state.userComps].map((c) => c.id);
  async function placeAll() {
    // Each server transaction accepts at most 32 IDs. Keep the single user action even for a large library.
    const batch = Math.min(32, Math.max(1, Math.floor(128_000_000 / (doc.manifest.width * doc.manifest.height))));
    for (let i = 0; i < compIds.length; i += batch) await materializeComps(doc, compIds.slice(i, i + batch));
  }
  return (
    <>
      <div className="psd-hint">Alt+點眼睛 獨奏 · 按住眼睛滑掃開關 · 右鍵整理圖層</div>
      <footer>
        <button className="psd-materialize" disabled={doc.busy} onClick={() => act(() => materializeCurrent(doc))}>
          <Copy size={13} />
          另存組合到畫布
        </button>
        <button
          className="psd-icon"
          aria-label="批次平鋪所有組合到畫布"
          title="批次平鋪所有組合到畫布"
          disabled={doc.busy || !compIds.length}
          onClick={() => act(placeAll)}
        >
          <LayoutGrid size={15} />
        </button>
        <button
          className="psd-icon"
          aria-label="匯出原解析度 PNG"
          title="匯出原解析度 PNG"
          disabled={doc.busy}
          onClick={() => act(() => downloadCurrentPng(doc))}
        >
          <Download size={15} />
        </button>
      </footer>
    </>
  );
}
function Body({ doc, locked, pin, pinned }: { doc: Ready; locked: boolean; pin: () => void; pinned: boolean }) {
  const [closed, setClosed] = useState<Set<string>>(() => new Set()),
    [selection, choose] = useState<Selection | null>(null),
    [editing, rename] = useState<string | null>(null),
    [menu, setMenu] = useState<Menu | null>(null);
  const all = useMemo(() => flatten(doc.layers, closed), [doc.layers, closed]),
    rows = useMemo(() => all.filter((r) => r.expandedPath), [all]);
  const valid = new Set(rows.map((r) => r.node.id)),
    ids = selection?.ids.filter((id) => valid.has(id)) ?? [],
    first = rows[0]?.node.id;
  if (!ids.length && first && (!selection || selection.ids.length)) ids.push(first);
  const focus = selection && ids.includes(selection.focus) ? selection.focus : (ids.at(-1) ?? ''),
    current = { ids, focus, anchor: selection?.anchor ?? focus };
  const s = doc.state,
    m = doc.manifest,
    disabled = doc.busy || locked;
  const report = m.capabilitiesReport,
    warning = report.hasAdjustmentLayers || report.hasUnsupportedEffects || report.hasUnflattenedLinkedSmartObjects;
  const dirty =
    doc.manifestModified ||
    s.activeCompId !== null ||
    s.userComps.length ||
    Object.keys(s.overrides).length ||
    Object.keys(s.radioGroups).length ||
    s.useOriginalComposite !== m.hasCompositePreview ||
    doc.soloLayerId ||
    doc.maskPreviewLayerId;
  return (
    <>
      <header>
        <Layers size={14} />
        <span>圖層</span>
        <small>{all.length} 層</small>
        <i />
        <button
          className="psd-icon"
          title={pinned ? '取消釘選' : '釘選面板'}
          aria-label="釘選面板"
          aria-pressed={pinned}
          onClick={pin}
        >
          <Pin size={14} />
        </button>
        <button
          className="psd-icon"
          title="還原原始圖層"
          aria-label="還原原始圖層"
          disabled={!dirty || disabled}
          onClick={() => {
            if (!(s.userComps.length || doc.manifestModified) || window.confirm('還原原檔圖層與開關，並清除自訂組合？'))
              act(() => resetDocument(doc));
          }}
        >
          <RotateCcw size={14} />
        </button>
      </header>
      {warning && (
        <div className="psd-fidelity">
          <span title="部分調整圖層、特效或連結智慧物件無法完整重現">部分效果僅見於原檔</span>
          {m.hasCompositePreview && (
            <button
              aria-label="對照原檔合併圖"
              aria-pressed={s.useOriginalComposite && !doc.soloLayerId && !doc.maskPreviewLayerId}
              disabled={disabled}
              title="對照原檔合併圖"
              onClick={() => toggleOriginalComposite(doc)}
            >
              {s.useOriginalComposite && !doc.soloLayerId && !doc.maskPreviewLayerId && <Check size={11} />}原檔合併圖
            </button>
          )}
        </div>
      )}
      <CompStrip doc={doc} disabled={disabled} menu={setMenu} />
      <ActiveBar key={focus} doc={doc} layer={rows.find((r) => r.node.id === focus)?.node} disabled={disabled} />
      <Tree
        {...{ doc, disabled, rows, selection: current, choose, closed, menu: setMenu, editing, rename }}
        fold={(n, recursive) => setClosed(flipFolder(n, closed, recursive))}
      />
      {!all.length && <small>原檔沒有可編輯的圖層</small>}
      <Footer doc={doc} />
      {menu && (
        <ContextMenu
          at={menu.at}
          actions={menuActions(doc, menu, all, ids, disabled, rename)}
          close={() => setMenu(null)}
        />
      )}
    </>
  );
}
function Panel({
  workId,
  t,
  size,
  pinned,
  pin,
}: {
  workId: string;
  t: Tile;
  size: Size;
  pinned: boolean;
  pin: () => void;
}) {
  const doc = usePsdDocument(workId, t.id, t.current_version_id!),
    ref = usePlacement(t, size);
  return (
    <section
      ref={ref}
      className="glass panel psd-layer-panel"
      aria-label="PSD 圖層面板"
      aria-description={titleOf(t)}
      aria-busy={doc.loading || doc.busy}
      style={{ '--psd-row': `${rowHeight}px`, '--psd-list': `${listHeight}px` } as CSSProperties}
      onKeyDown={(e) => {
        if (e.key !== 'Escape' || e.defaultPrevented) e.stopPropagation();
      }}
    >
      {doc.error && (
        <small className="psd-error" role="alert">
          {doc.error}
        </small>
      )}
      {doc.loading && <small role="status">正在讀取 PSD 圖層…</small>}
      {doc.state && doc.manifest && (
        <Body doc={{ ...doc, state: doc.state, manifest: doc.manifest }} locked={t.locked} {...{ pinned, pin }} />
      )}
    </section>
  );
}
export function PsdLayerPanel({
  workId,
  selected,
  tiles,
  size,
  pinId,
  setPin,
}: {
  workId: string;
  selected: string | null;
  tiles: Tile[];
  size: Size;
  pinId: string | null;
  setPin: (id: string | null) => void;
}) {
  const psd = (id: string | null) => tiles.find((t) => t.id === id && t.current_version_id && tileMedia(t) === 'psd');
  const pinned = psd(pinId),
    t = pinned ?? psd(selected);
  useEffect(() => {
    if (pinId && !pinned) setPin(null);
  }, [pinned, pinId]);
  return t ? (
    <Panel
      key={`${t.id}:${t.current_version_id}`}
      {...{ workId, t, size }}
      pinned={!!pinned}
      pin={() => setPin(pinned ? null : t.id)}
    />
  ) : null;
}
