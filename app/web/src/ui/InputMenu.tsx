import { Fragment, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { Plus, RotateCcw, X } from 'lucide-react';
import type { InputBinding, InputOverrides } from '@sakkan/shared';
import { saveInputOverrides } from '../api/client';
import { actionIds, actions, actionName, platformOf, type ActionId, type Group, type Platform } from '../input/actions';
import { label } from '../input/match';
import { useInputs, type Bindings } from '../input/store';
import { knownOverrides, planInputEdit, type Transfer } from './inputEdits';
import { useInputRecorder } from './useInputRecorder';
import './input-menu.css';

const instructions = '按下按鍵，或在框裡用滑鼠點、拖、滾';
const groups = new Map<Group, ActionId[]>();
for (const id of actionIds) {
  const group = actions[id].group;
  const ids = groups.get(group);
  if (ids) ids.push(id);
  else groups.set(group, [id]);
}
type Recording = {
  id: ActionId;
  focus: HTMLButtonElement;
  hint?: string;
  conflict?: { transfers: Transfer[]; binding?: InputBinding; base: Bindings };
};

type RowProps = {
  id: ActionId;
  changed: boolean;
  bindings: readonly InputBinding[];
  busy: boolean;
  record: (focus: HTMLButtonElement) => void;
  remove: (index: number) => void;
  reset: (focus: HTMLButtonElement) => void;
};
function InputRow({ id, changed, bindings, busy, record, remove, reset }: RowProps) {
  const { fixed } = actions[id];
  const platform = platformOf();
  const name = actionName(id, platform);
  return (
    <div className="input-row" data-action={id}>
      <div className="input-name">
        {name}
        {!fixed && changed && (
          <button
            type="button"
            className="icon input-reset"
            title="恢復預設"
            aria-label="恢復預設"
            disabled={busy}
            onClick={(e) => reset(e.currentTarget)}
          >
            <RotateCcw size={12} />
          </button>
        )}
      </div>
      <div className="input-bindings">
        {bindings.length ? (
          bindings.map((binding, index) => {
            const text = label(binding, platform);
            return (
              <span className="input-chip" key={`${text}:${index}`}>
                {text}
                {!fixed && (
                  <button
                    type="button"
                    className="input-remove"
                    aria-label={`拿掉 ${text}`}
                    disabled={busy}
                    onClick={() => remove(index)}
                  >
                    <X size={10} />
                  </button>
                )}
              </span>
            );
          })
        ) : (
          <span className="input-unset">沒有設定</span>
        )}
        {!fixed && (
          <button
            type="button"
            className="icon input-add"
            title="加一個按法"
            aria-label={`加一個按法：${name}`}
            disabled={busy}
            onClick={(e) => record(e.currentTarget)}
          >
            <Plus size={12} />
          </button>
        )}
      </div>
    </div>
  );
}

function ConflictLine({
  transfers,
  accept,
  cancel,
}: {
  transfers: Transfer[];
  accept: () => void;
  cancel: () => void;
}) {
  const platform = platformOf();
  const message = transfers
    .map(({ binding, conflicts }) => {
      const names = conflicts.map((id) => `「${actionName(id, platform)}」`).join('、');
      return `「${label(binding, platform)}」已經用在${names}`;
    })
    .join('；');
  return (
    <div className="input-conflict">
      <span role="status">{message}</span>
      <button type="button" className="link" onClick={accept} autoFocus>
        改用在這裡
      </button>
      <button type="button" className="input-text-button" onClick={cancel}>
        取消
      </button>
    </div>
  );
}

function useInputSave() {
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const busy = useRef(false);
  async function save(next: InputOverrides) {
    if (busy.current) return;
    busy.current = true;
    setSaving(true);
    setError('');
    try {
      // The client replaces the live bindings only after a successful PATCH.
      await saveInputOverrides(next);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      busy.current = false;
      setSaving(false);
    }
  }
  return { saving, error, save };
}

function useInputRecording(
  area: RefObject<HTMLDivElement | null>,
  close: () => void,
  save: (next: InputOverrides) => Promise<void>,
) {
  const [recording, setRecording] = useState<Recording>();
  const box = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (recording && !recording.conflict) box.current?.focus();
  }, [recording?.id]);

  function stop(restoreFocus = false) {
    resetRecorder();
    if (restoreFocus) recording?.focus.focus({ preventScroll: true });
    setRecording(undefined);
  }
  const resetRecorder = useInputRecorder({
    area,
    box,
    close,
    cancel: recording ? () => stop(true) : undefined,
    emit(binding) {
      if (!recording || recording.conflict) return;
      review(recording.id, recording.focus, binding);
    },
  });

  function review(id: ActionId, focus: HTMLButtonElement, binding?: InputBinding, confirmed?: Bindings) {
    resetRecorder();
    const edit = planInputEdit(id, binding, confirmed);
    if ('hint' in edit) setRecording({ id, focus, hint: edit.hint });
    else if ('transfers' in edit) setRecording({ id, focus, conflict: { binding, ...edit } });
    else {
      setRecording(undefined);
      focus.focus({ preventScroll: true });
      if (edit.next) void save(edit.next);
    }
  }
  function start(id: ActionId, focus: HTMLButtonElement) {
    resetRecorder();
    if (useInputs.getState().held.length) useInputs.setState({ held: [] });
    setRecording({ id, focus });
  }
  return { box, recording, start, stop, review };
}

export function artistShortcuts(platform: Platform = platformOf()) {
  const key = (code: string, mods?: Partial<Pick<InputBinding, 'ctrl' | 'shift' | 'alt' | 'meta'>>): InputBinding => ({
    type: 'key',
    key: code,
    ctrl: false,
    shift: false,
    alt: false,
    meta: false,
    ...mods,
  });
  return [
    { id: 'artistGrayscale', name: '黑白明度檢查', chip: label(key('KeyG', { alt: true }), platform) },
    { id: 'artistFlipX', name: '水平鏡像翻轉', chip: label(key('KeyH', { alt: true }), platform) },
    { id: 'artistEyedropper', name: '吸色滴管', chip: label(key('KeyI'), platform) },
    {
      id: 'artistSearch',
      name: '搜尋畫布',
      chip: label(key('KeyK', platform === 'mac' ? { meta: true } : { ctrl: true }), platform),
    },
  ] as const;
}

function ArtistShortcutsGroup() {
  const items = artistShortcuts(platformOf());
  return (
    <section className="input-group" aria-label="畫師工具與搜尋">
      <h2>畫師工具與搜尋</h2>
      {items.map((item) => (
        <div key={item.id} className="input-row" data-action={item.id}>
          <div className="input-name">{item.name}</div>
          <div className="input-bindings">
            <span className="input-chip">{item.chip}</span>
          </div>
        </div>
      ))}
    </section>
  );
}

export function InputPanel({ area, close }: { area: RefObject<HTMLDivElement | null>; close: () => void }) {
  const inputs = useInputs((s) => s.inputs),
    bindings = useInputs((s) => s.bindings);
  const { saving, error, save } = useInputSave();
  const { box, recording, start, stop, review } = useInputRecording(area, close, save);

  function remove(id: ActionId, index: number) {
    stop();
    const { inputs, bindings } = useInputs.getState();
    const next = knownOverrides(inputs);
    next[id] = bindings[id].filter((_, i) => i !== index);
    void save(next);
  }
  function group(group: Group, ids: ActionId[]) {
    return (
      <section key={group} className="input-group" aria-label={group}>
        <h2>{group}</h2>
        {ids.map((id) => {
          const rowRecording = recording?.id === id ? recording : undefined;
          const conflict = rowRecording?.conflict;
          return (
            <div key={id}>
              <InputRow
                id={id}
                changed={!!inputs && Object.hasOwn(inputs, id)}
                bindings={bindings[id]}
                busy={saving}
                record={(focus) => start(id, focus)}
                remove={(index) => remove(id, index)}
                reset={(focus) => review(id, focus)}
              />
              {conflict ? (
                <ConflictLine
                  transfers={conflict.transfers}
                  accept={() => review(id, rowRecording.focus, conflict.binding, conflict.base)}
                  cancel={() => stop(true)}
                />
              ) : rowRecording ? (
                <div className="input-record" ref={box} tabIndex={-1}>
                  <span role="status">{rowRecording.hint ?? instructions}</span>
                </div>
              ) : null}
            </div>
          );
        })}
      </section>
    );
  }
  return (
    <div className="input-menu">
      <div className="input-groups">
        {Array.from(groups, ([name, ids]) => (
          <Fragment key={name}>
            {name === '固定的操作' && <ArtistShortcutsGroup />}
            {group(name, ids)}
          </Fragment>
        ))}
      </div>
      <footer>
        {error && (
          <div className="input-error" role="alert" title={error}>
            {error}
          </div>
        )}
        <button
          type="button"
          className="input-text-button"
          disabled={saving}
          onClick={() => {
            stop();
            void save({});
          }}
        >
          全部恢復預設
        </button>
      </footer>
    </div>
  );
}
