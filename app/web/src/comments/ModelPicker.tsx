import { useEffect, useRef, useState, type KeyboardEvent, type MouseEvent, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { Check, ChevronDown, ChevronRight, Search } from 'lucide-react';
import { type ModelCatalog, type ModelChoice } from '@sakkan/shared';
import { api } from '../api/client';
import type { Point, Scene } from '../canvas/geometry';
import type { Target } from './model';
import { modelChoice, saveModelChoice } from './modelChoice';
import { ModelEffortMenu } from './ModelEffortMenu';
import { useComments } from './state';
import { useModelMenuPosition } from './useModelMenuPosition';

type Data = { catalog?: ModelCatalog; error?: string; loading?: boolean };
const DEFAULT_ROW_KEY = '__default__';
// Shown until the next answer arrives; every request still goes to the server, which owns the cache lifetime.
const knownCatalogs = new Map<string, ModelCatalog>();

function selection(choice: ModelChoice, catalog?: ModelCatalog) {
  const id = choice.model ?? catalog?.current?.model;
  const model = catalog?.models.find((m) => m.id === id);
  const effort = choice.effort ?? (id === catalog?.current?.model ? catalog?.current?.effort : undefined);
  return { model, effort };
}

export function ModelTag({
  choice,
  catalog,
  open,
  onToggle,
  disabled,
  title,
}: {
  choice: ModelChoice;
  catalog?: ModelCatalog;
  open: boolean;
  onToggle: () => void;
  disabled?: boolean;
  title?: string;
}) {
  const { model, effort } = selection(choice, catalog);
  const name = model?.name ?? (choice.model ? '模型名稱未取得' : '預設');
  const displayedEffort = model ? effort : choice.effort;
  const label = name + (displayedEffort ? ` · ${displayedEffort}` : '');
  return (
    <button
      type="button"
      className="agent-trigger model-trigger"
      aria-label={`模型：${label}`}
      aria-expanded={open}
      disabled={disabled}
      onClick={onToggle}
      title={title ?? label}
    >
      <span>{name}</span>
      {displayedEffort && <span className="model-effort-label">· {displayedEffort}</span>}
      <ChevronDown size={12} />
    </button>
  );
}

type ModelRow = {
  key: string;
  modelId: string | null;
  name: string;
  detail?: string;
  efforts: readonly string[];
  selected: boolean;
};

export function ModelOptions({
  data,
  choice,
  onChoose,
  disabled,
  menuRef,
  flyoutRef,
  onClose,
}: {
  data: Data;
  choice: ModelChoice;
  onChoose: (choice: ModelChoice) => void;
  disabled?: boolean;
  menuRef?: RefObject<HTMLDivElement | null>;
  flyoutRef?: RefObject<HTMLDivElement | null>;
  onClose?: () => void;
}) {
  const { catalog, loading, error } = data;
  const { effort: currentEffort } = selection(choice, catalog);
  const defaultModel = catalog?.models.find((m) => m.id === catalog.current?.model);
  const [query, setQuery] = useState('');
  const [activeKey, setActiveKey] = useState<string | null>(() => choice.model ?? DEFAULT_ROW_KEY);
  const [flyoutLeft, setFlyoutLeft] = useState(false);
  const localMenuRef = useRef<HTMLDivElement>(null);
  const localFlyoutRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const lastPointer = useRef<Point | null>(null);
  const effectiveMenuRef = menuRef ?? localMenuRef;
  const effectiveFlyoutRef = flyoutRef ?? localFlyoutRef;
  const showSearch = (catalog?.models.length ?? 0) > 8;

  useEffect(() => {
    if (showSearch) searchRef.current?.focus({ preventScroll: true });
  }, [showSearch]);

  const normalized = query.trim().toLowerCase();
  const filteredModels = (catalog?.models ?? []).filter(
    (option) =>
      !normalized ||
      option.name.toLowerCase().includes(normalized) ||
      (option.detail?.toLowerCase().includes(normalized) ?? false),
  );

  const rows: ModelRow[] = [
    ...(!normalized
      ? [
          {
            key: DEFAULT_ROW_KEY,
            modelId: null,
            name: 'agent 預設',
            detail: defaultModel?.name,
            efforts: defaultModel?.efforts ?? [],
            selected: choice.model === null,
          },
        ]
      : []),
    ...filteredModels.map((option) => ({
      key: option.id,
      modelId: option.id,
      name: option.name,
      detail: option.detail,
      efforts: option.efforts,
      selected: choice.model === option.id,
    })),
  ];

  const activeRow = rows.find((row) => row.key === activeKey && row.efforts.length > 0);

  const pickModel = (row: ModelRow) => {
    if (row.modelId === null) {
      onChoose({
        model: null,
        effort: !choice.effort || row.efforts.includes(choice.effort) ? choice.effort : null,
      });
      return;
    }
    onChoose({
      model: row.modelId,
      effort: !choice.effort || row.efforts.includes(choice.effort) ? choice.effort : null,
    });
  };

  const handleHover = (rowKey: string, e: MouseEvent) => {
    const at = { x: e.clientX, y: e.clientY };
    const from = lastPointer.current;
    const sub = effectiveFlyoutRef.current?.getBoundingClientRect();
    if (activeRow && activeRow.key !== rowKey && from && sub) {
      const edge = flyoutLeft ? sub.right : sub.left;
      const denom = edge - from.x;
      if (denom !== 0) {
        const t = (at.x - from.x) / denom;
        if (t > 0 && t < 1 && at.y >= from.y + t * (sub.top - from.y) && at.y <= from.y + t * (sub.bottom - from.y))
          return;
      }
    }
    lastPointer.current = at;
    setActiveKey(rowKey);
  };

  const focusEffortMenu = (row: ModelRow) => {
    setActiveKey(row.key);
    requestAnimationFrame(() => {
      const menu = effectiveFlyoutRef.current;
      if (!menu) return;
      const target =
        menu.querySelector<HTMLButtonElement>('[aria-checked="true"]') ??
        menu.querySelector<HTMLButtonElement>('button');
      target?.focus();
    });
  };

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      if (query) {
        setQuery('');
        searchRef.current?.focus();
      } else {
        onClose?.();
      }
      return;
    }
    const root = effectiveMenuRef.current;
    if (!root) return;
    const buttons = Array.from(root.querySelectorAll<HTMLButtonElement>('.model-rows button[data-model-row]'));
    if (!buttons.length) return;
    const inSearch = document.activeElement === searchRef.current;
    const currentIndex = buttons.indexOf(document.activeElement as HTMLButtonElement);
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      const nextIndex = inSearch
        ? e.key === 'ArrowDown'
          ? 0
          : buttons.length - 1
        : ((currentIndex < 0 && e.key === 'ArrowUp' ? 0 : currentIndex) +
            (e.key === 'ArrowDown' ? 1 : -1) +
            buttons.length) %
          buttons.length;
      const btn = buttons[nextIndex];
      btn?.focus();
      const key = btn?.dataset.modelRow;
      if (key) setActiveKey(key);
    } else if (e.key === 'ArrowRight' && !inSearch) {
      const key = (buttons[currentIndex] ?? buttons[0])?.dataset.modelRow;
      const row = rows.find((r) => r.key === key);
      if (row && row.efforts.length > 0) {
        e.preventDefault();
        focusEffortMenu(row);
      }
    } else if (e.key === 'ArrowLeft' && !inSearch) {
      e.preventDefault();
      setActiveKey(null);
    }
  };

  const selectedEffortFor = (row: ModelRow) => (row.selected ? currentEffort : null);

  return (
    <div className="model-menu-body" onKeyDown={onKeyDown}>
      {showSearch && (
        <div className="model-search">
          <Search size={14} aria-hidden="true" />
          <input
            ref={searchRef}
            type="text"
            value={query}
            placeholder="搜尋模型"
            aria-label="搜尋模型"
            onChange={(e) => setQuery(e.currentTarget.value)}
          />
        </div>
      )}
      <div className="model-rows">
        {loading && !catalog ? (
          <p role="status">讀取中…</p>
        ) : error && !catalog ? (
          <p role="alert">{error}</p>
        ) : rows.length ? (
          rows.map((row) => (
            <button
              type="button"
              key={row.key}
              data-model-row={row.key}
              className={activeRow?.key === row.key ? 'active' : undefined}
              disabled={disabled}
              aria-pressed={row.selected}
              aria-haspopup={row.efforts.length ? 'menu' : undefined}
              onMouseEnter={(e) => handleHover(row.key, e)}
              onMouseMove={(e) => handleHover(row.key, e)}
              onFocus={() => setActiveKey(row.key)}
              onClick={() => pickModel(row)}
            >
              <span title={row.name}>{row.name}</span>
              {row.detail && <small title={row.detail}>{row.detail}</small>}
              {row.selected && <Check size={13} className="model-check" />}
              {row.efforts.length > 0 && <ChevronRight size={13} className="model-arrow" />}
            </button>
          ))
        ) : normalized ? (
          <p>找不到符合的模型</p>
        ) : (
          <p>agent 沒有回傳可用的模型</p>
        )}
        {!loading && error && catalog && <p role="alert">{error}</p>}
      </div>
      {activeRow && (
        <ModelEffortMenu
          menuRef={effectiveMenuRef}
          flyoutRef={effectiveFlyoutRef}
          rowId={activeRow.key}
          efforts={activeRow.efforts}
          selectedEffort={selectedEffortFor(activeRow)}
          disabled={disabled}
          onSideChange={setFlyoutLeft}
          onPick={(effort) => onChoose({ model: activeRow.modelId, effort })}
          onBack={() => {
            effectiveMenuRef.current
              ?.querySelector<HTMLButtonElement>(`[data-model-row="${CSS.escape(activeRow.key)}"]`)
              ?.focus();
            setActiveKey(null);
          }}
          onClose={() => onClose?.()}
        />
      )}
    </div>
  );
}

export function ModelPicker(props: {
  scene: Scene;
  target: Target & { agentId: string };
  menuId?: string;
  disabled?: boolean;
  disabledTitle?: string;
}) {
  if (props.scene.agents?.find((a) => a.id === props.target.agentId)?.kind === 'external')
    return (
      <div className="agent-picker model-picker">
        <button type="button" className="agent-trigger model-trigger" disabled title="agent 自己決定">
          agent 自己決定
        </button>
      </div>
    );
  return <ManagedModelPicker {...props} />;
}

function ManagedModelPicker({
  scene,
  target,
  menuId = 'composer',
  disabled = false,
  disabledTitle,
}: {
  scene: Scene;
  target: Target & { agentId: string };
  menuId?: string;
  disabled?: boolean;
  disabledTitle?: string;
}) {
  const open = useComments((s) => s.modelMenu === menuId);
  const sending = useComments((s) => s.sending);
  const draftChoice = useComments((s) => s.draft?.modelChoice);
  const id = scene.work?.id ?? '';
  const choice = modelChoice(scene, target, draftChoice);
  const data = useModelCatalog(id, target.agentId, open);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState('');
  const ref = useRef<HTMLDivElement>(null);
  const popup = useRef<HTMLDivElement>(null);
  const flyout = useRef<HTMLDivElement>(null);
  const locked = disabled || (!target.sessionId && sending);

  useModelMenuPosition(ref, popup, open);

  useEffect(() => {
    if (disabled && open) useComments.setState({ modelMenu: null });
  }, [disabled, open]);

  useEffect(() => {
    if (!open) return;
    const close = (event: PointerEvent) => {
      const node = event.target as Node;
      if (!ref.current?.contains(node) && !popup.current?.contains(node) && !flyout.current?.contains(node))
        useComments.setState({ modelMenu: null });
    };
    window.addEventListener('pointerdown', close, true);
    return () => window.removeEventListener('pointerdown', close, true);
  }, [open]);

  const closeMenu = () => useComments.setState({ modelMenu: null });

  const choose = async (next: ModelChoice) => {
    if (saving || locked) return;
    setSaving(true);
    setSaveError('');
    try {
      await saveModelChoice(id, target, next);
      closeMenu();
    } catch (error) {
      setSaveError(reason(error));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="agent-picker model-picker" ref={ref}>
      <ModelTag
        choice={choice}
        catalog={data.catalog}
        open={open}
        disabled={locked}
        title={disabled ? disabledTitle : undefined}
        onToggle={() => {
          setSaveError('');
          useComments.setState({ modelMenu: open ? null : menuId, menu: false });
        }}
      />
      {open &&
        createPortal(
          <div
            className="glass agent-menu model-menu"
            aria-label="模型和思考強度"
            ref={popup}
            onPointerDown={(e) => e.stopPropagation()}
            onDoubleClick={(e) => e.stopPropagation()}
          >
            <ModelOptions
              data={data}
              choice={choice}
              onChoose={choose}
              disabled={saving || locked}
              menuRef={popup}
              flyoutRef={flyout}
              onClose={closeMenu}
            />
            {saveError && <p role="alert">{saveError}</p>}
          </div>,
          document.body,
        )}
    </div>
  );
}

function useModelCatalog(id: string, agent_id: string, open: boolean) {
  const key = `${id}:${agent_id}`;
  const [state, setState] = useState<Data & { key: string }>(() => ({ key, catalog: knownCatalogs.get(key) }));
  // Data from another agent or work is never shown; start from what this agent's last answer was.
  const data: Data = state.key === key ? state : { catalog: knownCatalogs.get(key) };
  const setData = (update: (previous: Data) => Data) =>
    setState((previous) => ({
      ...update(previous.key === key ? previous : { catalog: knownCatalogs.get(key) }),
      key,
    }));
  // Ask as soon as the pill appears so it can show the default model name; the server caches the answer.
  useEffect(() => {
    if (id) return load(id, agent_id, setData);
  }, [id, agent_id]);
  useEffect(() => {
    if (open && id) return load(id, agent_id, setData);
  }, [open, id, agent_id]);
  return data;
}

function load(id: string, agent_id: string, setData: (update: (previous: Data) => Data) => void) {
  const key = `${id}:${agent_id}`;
  let active = true;
  setData((previous) => ({ catalog: previous.catalog, loading: true }));
  void api('getAgentModels', { params: { id, agent_id } }).then(
    (catalog) => {
      if (!active) return;
      knownCatalogs.set(key, catalog);
      setData(() => ({ catalog }));
    },
    (error: unknown) => {
      if (active) setData((previous) => ({ catalog: previous.catalog, error: reason(error) }));
    },
  );
  return () => {
    active = false;
  };
}

function reason(error: unknown) {
  return error instanceof Error ? error.message : '無法讀取或儲存模型設定';
}
