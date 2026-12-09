import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type Dispatch,
  type SetStateAction,
  type MouseEvent,
} from 'react';
import { createPortal } from 'react-dom';
import {
  ChevronDown,
  ChevronRight,
  Copy,
  Download,
  Eye,
  EyeOff,
  Folder as FolderIcon,
  Layers,
  LayoutGrid,
  Pin,
  Plus,
  RotateCcw,
} from 'lucide-react';
import { titleOf } from '@sakkan/shared';
import { run, select, useSpace } from '../api/workspace';
import type { Size } from '../comments/model';
import { clampEdge, useUiScale, viewportLayoutSize } from '../ui/scale';
import { opacityOf, type Point, type Tile } from './geometry';
import { imageUrl } from './layerAssets';
import {
  blendLabel,
  blendModes,
  blendOf,
  noPreview,
  visibleOverlapLayers,
  intervenesInMerge,
  type BlendMode,
  type Cluster,
  type OverlapPreview,
} from './overlapLayers';
import {
  compsOf,
  compStates,
  snapshot,
  useLayerActions,
  keyOf,
  ownHidden,
  useRows,
  useEyes,
  type Comp,
  type Entry,
  type LayerActions,
} from './overlapTree';
import './psd/psd-panel.css';
import { MaskBadge, editMask } from './artist/MaskBadge';
import { maskOf } from './artist/softMask';
import { usePanelPlacement } from './layerPosition';
import './overlap-panel.css';

type Props = {
  workId: string;
  cluster: Cluster;
  size: Size;
  selectedIds: readonly string[];
  pinned: boolean;
  pin: () => void;
  preview: OverlapPreview;
  setPreview: Dispatch<SetStateAction<OverlapPreview>>;
};
type Menu = { id: string; at: Point };
type Action = { label: string; perform: () => unknown; disabled?: boolean };
const transfer = 'application/x-sakkan-overlap-layer';
const nameOf = (r: Entry) => ('members' in r ? r.group.name : titleOf(r));
function Rename({ value, label, finish }: { value: string; label: string; finish: (s?: string) => void }) {
  const cancel = useRef(false),
    done = useRef(false);
  const commit = (raw: string) => {
    if (done.current) return;
    done.current = true;
    finish(cancel.current ? undefined : raw.trim() || undefined);
  };
  return (
    <input
      className="psd-comp-rename"
      autoFocus
      aria-label={label}
      maxLength={512}
      defaultValue={value}
      onFocus={(e) => e.currentTarget.select()}
      onClick={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
      onBlur={(e) => commit(e.currentTarget.value)}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (!e.nativeEvent.isComposing && (e.key === 'Escape' || e.key === 'Enter')) {
          e.preventDefault();
          cancel.current = e.key === 'Escape';
          e.currentTarget.blur();
        }
      }}
    />
  );
}
function Opacity({
  value,
  disabled,
  preview,
  commit,
}: {
  value: number;
  disabled: boolean;
  preview: (n: number | null) => void;
  commit: (n: number) => void;
}) {
  const zoom = useUiScale(),
    [draft, edit] = useState<string | null>(null),
    cancel = useRef(false);
  const drag = useRef<{ id: number; x: number; start: number; value: number; moved: boolean } | null>(null);
  const pct = Math.round(value * 100),
    open = () => {
      cancel.current = false;
      edit(String(pct));
    };
  if (draft !== null)
    return (
      <label className="psd-scrub editing">
        <span>不透明度</span>
        <input
          type="number"
          autoFocus
          onFocus={(e) => e.currentTarget.select()}
          aria-label="不透明度"
          min={0}
          max={100}
          value={draft}
          onChange={(e) => edit(e.target.value)}
          onKeyDown={(e) => {
            if (!e.nativeEvent.isComposing && (e.key === 'Escape' || e.key === 'Enter')) {
              e.preventDefault();
              cancel.current = e.key === 'Escape';
              e.currentTarget.blur();
            }
          }}
          onBlur={() => {
            if (!disabled && !cancel.current && draft.trim() && Number.isFinite(Number(draft)))
              commit(Math.min(100, Math.max(0, Number(draft))) / 100);
            edit(null);
          }}
        />{' '}
        %
      </label>
    );
  return (
    <button
      className="psd-scrub"
      aria-label={`不透明度 ${pct}%`}
      title="左右拖曳調整，Shift 精調；點一下輸入百分比"
      disabled={disabled}
      onPointerDown={(e) => {
        if (!e.isPrimary || e.button !== 0) return;
        e.preventDefault();
        e.currentTarget.setPointerCapture(e.pointerId);
        drag.current = { id: e.pointerId, x: e.clientX, start: e.clientX, value: pct, moved: false };
      }}
      onPointerMove={(e) => {
        const d = drag.current;
        if (d?.id !== e.pointerId || (!d.moved && Math.abs(e.clientX - d.start) < 3)) return;
        d.moved = true;
        d.value = Math.min(100, Math.max(0, d.value + ((e.clientX - d.x) / zoom) * (e.shiftKey ? 0.1 : 0.5)));
        d.x = e.clientX;
        preview(Math.round(d.value) / 100);
      }}
      onPointerUp={(e) => {
        const d = drag.current;
        if (d?.id !== e.pointerId) return;
        drag.current = null;
        if (d.moved) commit(Math.round(d.value) / 100);
        else open();
      }}
      onLostPointerCapture={() => {
        if (drag.current) {
          drag.current = null;
          preview(null);
        }
      }}
      onClick={(e) => {
        if (!e.detail) open();
      }}
    >
      <span>不透明度</span>
      <b>{pct}%</b>
    </button>
  );
}
function ContextMenu({ at, actions, close }: { at: Point; actions: Action[]; close: () => void }) {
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
    el.querySelector<HTMLButtonElement>('button:enabled')?.focus({ preventScroll: true });
    window.addEventListener('resize', place);
    return () => {
      window.removeEventListener('resize', place);
      if (el.contains(document.activeElement) && before instanceof HTMLElement && before.isConnected)
        before.focus({ preventScroll: true });
    };
  }, [at.x, at.y, zoom]);
  useEffect(() => {
    const outside = (e: globalThis.PointerEvent) => {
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
      className="glass psd-context-menu overlap-context-menu"
      role="menu"
      aria-label="重疊圖層操作"
      onContextMenu={(e) => e.preventDefault()}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === 'Escape' || e.key === 'Tab') {
          e.preventDefault();
          close();
        }
        if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
          e.preventDefault();
          const buttons = Array.from(ref.current!.querySelectorAll<HTMLButtonElement>('button:enabled')),
            i = buttons.indexOf(document.activeElement as HTMLButtonElement);
          buttons.at((i + (e.key === 'ArrowDown' ? 1 : -1)) % buttons.length)?.focus();
        }
      }}
    >
      {actions.map((a) => (
        <button
          key={a.label}
          role="menuitem"
          disabled={a.disabled}
          onClick={() => {
            close();
            run(async () => a.perform());
          }}
        >
          {a.label}
        </button>
      ))}
    </div>,
    document.body,
  );
}
type ListProps = {
  work: string;
  rows: Entry[];
  a: LayerActions;
  selection: ReturnType<typeof useRows>;
  solo: string | null;
  setSolo: (id: string) => void;
  closed: Set<string>;
  fold: (key: string) => void;
  menu: (e: MouseEvent, id: string) => void;
  editing: string | null;
  endEdit: () => void;
  edit: (id: string) => void;
};
function LayerList({ work, rows, a, selection, solo, setSolo, closed, fold, menu, editing, endEdit, edit }: ListProps) {
  const toggle = (r: Entry, h: boolean) => {
      'members' in r ? run(() => a.folderEdit(r, { hidden: h })) : a.hide(r, h);
    },
    eyes = useEyes(rows, toggle, setSolo);
  return (
    <div className="psd-tree psd-list" role="tree" aria-label="畫布圖層" aria-multiselectable="true">
      {rows.map((r, i) => {
        const f = 'members' in r ? r : undefined,
          t = 'id' in r ? r : undefined,
          key = keyOf(r),
          selected = f
            ? selection.focus === key || (f.members.length > 0 && f.members.every((m) => selection.ids.includes(m.id)))
            : selection.ids.includes(key),
          parent = t && a.tree.parent.get(t.id),
          name = nameOf(r),
          own = solo
            ? f
              ? solo === key || f.members.some((m) => m.id === solo)
              : solo === key || (parent?.key === solo && !ownHidden(r))
            : !ownHidden(r),
          shown = own && (!parent?.group.hidden || !!solo),
          g = f?.group,
          mode = t ? blendOf(t) : (g?.blend_mode ?? 'pass through'),
          opacity = t ? opacityOf(t) : (g?.opacity ?? 1),
          sha = t?.current_version?.poster_sha ?? t?.current_version?.blob_sha,
          locked = f ? f.members.some((v) => v.locked) : t?.locked;
        return (
          <div
            key={key}
            className={'psd-row' + (shown ? '' : ' off')}
            role="treeitem"
            tabIndex={0}
            aria-label={name}
            title={f ? '拖入外部圖層可加入資料夾；將子圖層拖到資料夾列可移出' : undefined}
            aria-level={parent ? 2 : 1}
            aria-selected={selected}
            aria-expanded={f ? !closed.has(key) : undefined}
            draggable={!!t && !locked && !a.busy}
            onDragStart={(e) => {
              e.dataTransfer.setData(transfer, key);
              e.dataTransfer.effectAllowed = 'move';
            }}
            onDragOver={(e) => {
              if (e.dataTransfer.types.includes(transfer)) e.preventDefault();
            }}
            onDrop={(e) => {
              e.preventDefault();
              const id = e.dataTransfer.getData(transfer),
                from = useSpace.getState().scene?.items.find((v) => v.id === id);
              if (from && !a.busy) a.reorder(from, t ?? f!.members.at(-1)!, f);
            }}
            onClick={(e) => selection.pick(e, r)}
            onKeyDown={(e) => {
              if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) {
                e.preventDefault();
                selection.only(r);
                if (t) select(t.id);
              }
            }}
            onContextMenu={(e) => {
              if (!selected) selection.only(r);
              menu(e, key);
            }}
          >
            {parent && <span aria-hidden="true" className="psd-indent" style={{ width: 12 }} />}
            {t?.data_json.clipping === true && (
              <span className="psd-clip psd-clip-arrow" title="剪裁至下方基底圖層">
                ↳
              </span>
            )}
            {f ? (
              <>
                <button
                  className="psd-fold"
                  aria-label={`${closed.has(key) ? '展開' : '收合'}${name}`}
                  onClick={(e) => {
                    e.stopPropagation();
                    fold(key);
                  }}
                >
                  {closed.has(key) ? <ChevronRight size={13} /> : <ChevronDown size={13} />}
                </button>
                <FolderIcon size={15} />
              </>
            ) : (
              <span className="psd-thumb">
                {sha && <img alt="" draggable={false} loading="lazy" src={imageUrl(work, sha, 320)} />}
              </span>
            )}
            {t && <MaskBadge t={t} />}
            <div className="psd-row-info">
              <div className="psd-name-line">
                {f && editing === key ? (
                  <Rename
                    label="資料夾名稱"
                    value={name}
                    finish={(s) => {
                      endEdit();
                      if (s) run(() => a.folderEdit(f, { name: s }));
                    }}
                  />
                ) : (
                  <span
                    className={'psd-name' + (a.tree.clips.has(key) ? ' clip-base psd-clip-base' : '')}
                    title={name}
                    onDoubleClick={() => {
                      if (f && !locked) edit(key);
                    }}
                  >
                    {name}
                  </span>
                )}
                {g?.radio && <small className="radio">單選</small>}
                {g?.blend_mode === 'pass through' && <small>穿透</small>}
              </div>
              {(opacity < 1 || (mode !== 'normal' && mode !== 'pass through')) && (
                <small className="psd-sub">
                  {[
                    mode !== 'normal' && mode !== 'pass through' && blendLabel(mode),
                    opacity < 1 && `${Math.round(opacity * 100)}%`,
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                </small>
              )}
            </div>
            <button
              className={'psd-eye' + (solo === key ? ' solo' : '')}
              title="按住滑掃開關，Alt+點擊獨奏"
              aria-label={`${name}可見度`}
              aria-pressed={own}
              disabled={a.busy || locked}
              onPointerDown={(e) => eyes.down(e, i)}
              onPointerEnter={(e) => eyes.enter(e, i)}
              onClick={(e) => {
                e.stopPropagation();
                if (!e.detail) e.altKey ? setSolo(key) : toggle(r, !ownHidden(r));
              }}
            >
              {own ? <Eye size={14} /> : <EyeOff size={14} />}
            </button>
          </div>
        );
      })}
    </div>
  );
}
function CompStrip({
  a,
  base,
  rows,
  solo,
  menu,
}: {
  a: LayerActions;
  base: Tile;
  rows: Tile[];
  solo: string | null;
  menu: (e: MouseEvent, id: string) => void;
}) {
  const [editing, edit] = useState<string | null>(null),
    [chosen, choose] = useState<string | null>(null),
    states = snapshot(rows),
    cs = compsOf(base);
  return (
    <div className="psd-comps">
      <div className="psd-comp-strip" aria-label="圖層組合">
        {[undefined, ...cs].map((c: Comp | undefined) => {
          const id = c?.id ?? null,
            name = c?.name ?? '原始狀態',
            saved = chosen === id ? compStates(rows, a.tree.folders, c) : {},
            active =
              !solo &&
              chosen === id &&
              rows.every((t) => {
                const s = states[t.id],
                  v = saved[t.id];
                return (
                  v &&
                  s.hidden === v.hidden &&
                  s.opacity === v.opacity &&
                  s.blend_mode === v.blend_mode &&
                  s.clipping === v.clipping &&
                  !!s.group_hidden === !!v.group_hidden &&
                  (s.group_opacity ?? 1) === (v.group_opacity ?? 1) &&
                  (s.group_blend_mode ?? 'pass through') === (v.group_blend_mode ?? 'pass through')
                );
              });
          return c && editing === id ? (
            <Rename
              key={id}
              label="組合名稱"
              value={name}
              finish={(s) => {
                edit(null);
                if (s) run(() => a.saveComps((cs) => cs.map((v) => (v.id === id ? { ...v, name: s } : v))));
              }}
            />
          ) : (
            <button
              key={id ?? 'original'}
              className="psd-comp"
              title={c ? `${name} · 雙擊改名，右鍵刪除` : name}
              disabled={a.busy}
              aria-pressed={active}
              onClick={() => {
                choose(id);
                run(() => a.applyComp(c));
              }}
              onDoubleClick={() => {
                if (c && !base.locked) edit(id);
              }}
              onContextMenu={(e) => menu(e, id ?? 'original')}
            >
              {name}
            </button>
          );
        })}
      </div>
      <button
        className="psd-add"
        title="新增自訂組合"
        aria-label="新增自訂組合"
        disabled={a.busy || base.locked || cs.length >= 128}
        onClick={() =>
          run(async () => {
            await a.addComp();
            const latest = useSpace.getState().scene?.items.find((t) => t.id === base.id);
            if (latest) choose(compsOf(latest).at(-1)?.id ?? null);
          })
        }
      >
        <Plus size={13} />
      </button>
    </div>
  );
}
function rowMenu(
  r: Entry | undefined,
  a: LayerActions,
  layers: Tile[],
  ids: string[],
  edit: (key: string) => void,
  boundsMode: 'base' | 'union',
): Action[] {
  if (!r) return [];
  const merge = (label: string, rows: Tile[]): Action => ({
    label,
    disabled: rows.length < 2 || rows.length > 64 || rows.some((t) => t.locked),
    perform: () => a.output('flatten', rows, true),
  });
  if ('members' in r) {
    const locked = r.members.some((t) => t.locked);
    return [
      {
        label: r.group.radio ? '取消單選資料夾' : '設為互斥單選資料夾',
        disabled: locked,
        perform: () => a.folderEdit(r, { radio: !r.group.radio }),
      },
      { label: '重新命名資料夾', disabled: locked, perform: () => edit(r.key) },
      merge('合併群組', r.members),
      { label: '解散資料夾', disabled: locked, perform: () => a.folderEdit(r, null) },
    ];
  }
  const byId = new Map(useSpace.getState().scene?.items.map((t) => [t.id, t]));
  const visible = visibleOverlapLayers(layers, byId);
  const i = layers.indexOf(r),
    lo = layers[i - 1],
    hi = layers[i + 1],
    chosen = layers.filter((t) => ids.includes(t.id)),
    locked = chosen.some((t) => t.locked),
    clipped = r.data_json.clipping === true;
  const intervening = intervenesInMerge(layers, chosen, visible, a.tree, boundsMode);
  return [
    { label: '編輯軟邊遮罩', disabled: r.locked || !r.current_version, perform: () => editMask(r) },
    ...(maskOf(r).strokes.length
      ? [
          {
            label: maskOf(r).disabled ? '啟用遮罩' : '停用遮罩',
            disabled: r.locked,
            perform: () =>
              a.update(r, (t) => ({
                data_json: { ...t.data_json, soft_mask: { ...maskOf(t), disabled: !maskOf(t).disabled } },
              })),
          },
          {
            label: '清除軟邊遮罩',
            disabled: r.locked,
            perform: () => a.update(r, (t) => ({ data_json: { ...t.data_json, soft_mask: { strokes: [] } } })),
          },
        ]
      : []),
    { label: '建立圖層資料夾', disabled: locked, perform: () => a.createFolder(ids, false) },
    ...(chosen.length > 1
      ? [{ label: '建立單選差分組', disabled: locked, perform: () => a.createFolder(ids, true) }]
      : []),
    ...(clipped || a.tree.lower.has(r.id)
      ? [
          {
            label: clipped ? '釋放剪裁遮色片' : '建立剪裁遮色片',
            disabled: r.locked,
            perform: () => a.update(r, (t) => ({ data_json: { ...t.data_json, clipping: !clipped } })),
          },
        ]
      : []),
    merge('向下合併', lo ? [lo, r] : []),
    merge('向上合併', hi ? [r, hi] : []),
    merge('合併所選圖層', intervening ? [] : chosen),
    merge(
      '合併可見圖層',
      layers.filter((t) => visible.has(t.id)),
    ),
    { label: '上移一層', disabled: !hi || r.locked, perform: () => a.reorder(r, hi) },
    { label: '下移一層', disabled: !lo || r.locked, perform: () => a.reorder(r, lo) },
  ];
}
function Footer({ disabled, output }: { disabled: boolean; output: (mode: 'flatten' | 'psd' | 'export') => void }) {
  return (
    <>
      <div className="psd-hint">Alt+點眼睛 獨顯 · 按住眼睛滑掃批次開關</div>
      <footer className="psd-footer">
        <button className="psd-materialize" disabled={disabled} onClick={() => output('flatten')}>
          <Copy size={13} />
          另存組合到畫布
        </button>
        <button
          className="psd-icon"
          disabled={disabled}
          title="打包為 PSD 圖層檔"
          aria-label="打包為 PSD 圖層檔"
          onClick={() => output('psd')}
        >
          <LayoutGrid size={15} />
        </button>
        <button
          className="psd-icon"
          disabled={disabled}
          title="匯出原解析度 PNG"
          aria-label="匯出原解析度 PNG"
          onClick={() => output('export')}
        >
          <Download size={15} />
        </button>
      </footer>
    </>
  );
}
export function OverlapLayerPanel({ workId, cluster, selectedIds, pinned, pin, size, preview, setPreview }: Props) {
  const [bounds, setBounds] = useState<'base' | 'union'>('base'),
    [menu, setMenu] = useState<Menu | null>(null),
    [editing, edit] = useState<string | null>(null),
    [closed, setClosed] = useState(new Set<string>());
  const a = useLayerActions(workId, cluster, bounds, () => setPreview((p) => ({ ...p, solo: null }))),
    layers = cluster.layers,
    base = layers[0],
    ref = usePanelPlacement(cluster.box, size);
  const rows = [...a.tree.roots]
    .reverse()
    .flatMap((n): Entry[] => ('members' in n ? [n, ...(closed.has(n.key) ? [] : [...n.members].reverse())] : [n]));
  const selection = useRows(rows, selectedIds),
    active = rows.find((r) => keyOf(r) === selection.focus),
    folder = active && 'members' in active ? active : undefined,
    t = active && 'id' in active ? active : undefined,
    disabled = a.busy || !active || !!(folder ? folder.members.some((t) => t.locked) : t?.locked),
    control = folder ? `group:${folder.group.id}` : t?.id;
  const mode = folder?.group.blend_mode ?? (t ? blendOf(t) : 'normal'),
    opacity =
      control && preview.opacity?.id === control
        ? preview.opacity.value
        : (folder?.group.opacity ?? (t ? opacityOf(t) : 1));
  const solo =
    layers.some((t) => t.id === preview.solo) || a.tree.folders.some((f) => f.key === preview.solo)
      ? preview.solo
      : null;
  useEffect(() => () => setPreview(noPreview), [setPreview]);
  const open = (e: MouseEvent, id: string) => {
    e.preventDefault();
    e.stopPropagation();
    setMenu({ id, at: { x: e.clientX, y: e.clientY } });
  };
  const scrub = (v: number | null) =>
    setPreview((p) => ({ ...p, opacity: control && v !== null ? { id: control, value: v } : null }));
  const cs = compsOf(base),
    comp = cs.find((c) => c.id === menu?.id),
    row = rows.find((r) => keyOf(r) === menu?.id);
  const actions: Action[] = [
    ...(comp
      ? [
          {
            label: '刪除組合',
            disabled: base.locked,
            perform: () => a.saveComps((cs) => cs.filter((c) => c.id !== comp.id)),
          },
        ]
      : rowMenu(row, a, layers, selection.ids, edit, bounds)),
    { label: '按底圖範圍', perform: () => setBounds('base') },
    { label: '保留全部範圍', perform: () => setBounds('union') },
    { label: '打包為 PSD 圖層檔', disabled: layers.length > 64, perform: () => a.output('psd', layers) },
    ...(cs.length
      ? [
          {
            label: '批次平鋪所有組合到畫布',
            disabled: layers.length > 64,
            perform: a.tileComps,
          },
        ]
      : []),
  ];
  function change(field: { blend_mode?: BlendMode | 'pass through'; opacity?: number }) {
    return folder
      ? a.folderEdit(folder, field)
      : t
        ? a.update(t, (v) => ({ data_json: { ...v.data_json, ...field } }))
        : Promise.resolve();
  }
  return (
    <section
      ref={ref}
      className="glass panel psd-layer-panel overlap-layer-panel"
      aria-label="重疊圖層面板"
      aria-busy={a.busy}
      onContextMenu={(e) => open(e, 'panel')}
      onKeyDown={(e) => {
        if (
          e.key === 'Delete' ||
          e.key === 'Backspace' ||
          e.target instanceof HTMLInputElement ||
          e.target instanceof HTMLSelectElement
        )
          e.stopPropagation();
      }}
    >
      <header className="psd-head" title={`合成範圍：${bounds === 'base' ? '按底圖範圍' : '保留全部範圍'}（右鍵切換）`}>
        <Layers size={14} />
        <span>圖層</span>
        <small>{layers.length} 層</small>
        <i />
        <button
          className="psd-icon"
          aria-label="釘選面板"
          title={pinned ? '取消釘選' : '釘選面板'}
          aria-pressed={pinned}
          onClick={pin}
        >
          <Pin size={14} />
        </button>
        <button
          className="psd-icon"
          title="重設目前圖層"
          aria-label="重設目前圖層"
          disabled={disabled}
          onClick={() => {
            setPreview(noPreview);
            if (folder) run(() => a.folderEdit(folder, { hidden: false, blend_mode: 'pass through', opacity: 1 }));
            else if (t)
              run(() =>
                a.update(t, (v) => ({
                  hidden: false,
                  data_json: { ...v.data_json, blend_mode: 'normal', opacity: 1 },
                })),
              );
          }}
        >
          <RotateCcw size={14} />
        </button>
      </header>
      <CompStrip {...{ a, base, solo }} rows={layers} menu={open} />
      <div className="psd-controls">
        <div className="psd-active-line">
          <select
            aria-label="混合模式"
            disabled={disabled}
            value={mode}
            onChange={(e) => {
              const blend_mode = e.target.value as typeof mode;
              run(() => change({ blend_mode }));
            }}
          >
            {folder && <option value="pass through">穿透</option>}
            {blendModes.map((m) => (
              <option key={m} value={m}>
                {blendLabel(m)}
              </option>
            ))}
          </select>
          <Opacity
            key={control}
            value={opacity}
            disabled={disabled}
            preview={scrub}
            commit={(v) => {
              scrub(v);
              run(async () => {
                try {
                  await change({ opacity: v });
                } finally {
                  scrub(null);
                }
              });
            }}
          />
        </div>
      </div>
      <LayerList
        work={workId}
        {...{ rows, a, selection, solo, closed, editing, edit }}
        menu={open}
        endEdit={() => edit(null)}
        setSolo={(id) => setPreview((p) => ({ ...p, solo: p.solo === id ? null : id }))}
        fold={(key) =>
          setClosed((old) => {
            const next = new Set(old);
            if (!next.delete(key)) next.add(key);
            return next;
          })
        }
      />
      <Footer disabled={a.busy || layers.length > 64} output={(mode) => a.output(mode, layers)} />
      {menu && (
        <ContextMenu
          at={menu.at}
          actions={a.busy ? actions.map((v) => ({ ...v, disabled: true })) : actions}
          close={() => setMenu(null)}
        />
      )}
    </section>
  );
}
