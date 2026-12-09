import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Settings, X } from 'lucide-react';
import { useStore } from 'zustand';
import {
  SETTINGS_CATEGORIES,
  closeSettings,
  openSettings,
  useSettingsModal,
  type SettingsCategory,
} from '../api/agentView';
import { restarting } from '../api/connection';
import { editable } from '../input/match';
import { FolderSettings } from './FolderSettings';
import { ProfileSettings } from './ProfileSettings';
import { CanvasSettings, MarkSetting, ScaleSetting } from './DisplaySettings';
import { InputPanel } from './InputMenu';
import './settings.css';

export type { SettingsCategory };

export function shouldOpenShortcutsKey(
  e: Pick<
    KeyboardEvent,
    | 'key'
    | 'code'
    | 'shiftKey'
    | 'ctrlKey'
    | 'metaKey'
    | 'altKey'
    | 'defaultPrevented'
    | 'isComposing'
    | 'repeat'
    | 'target'
  >,
): boolean {
  if (e.defaultPrevented || e.isComposing || e.repeat) return false;
  if (e.ctrlKey || e.metaKey || e.altKey) return false;
  if (e.key !== '?' && !(e.shiftKey && e.code === 'Slash')) return false;
  if (editable(e.target)) return false;
  if (typeof document !== 'undefined' && document.querySelector?.('dialog:modal, [role="dialog"][aria-modal="true"]'))
    return false;
  if (restarting.getState()) return false;
  return true;
}

export function SettingsWindow({
  dismiss,
  initialCategory = '資料夾',
}: {
  dismiss: () => void;
  initialCategory?: SettingsCategory;
}) {
  const dialog = useRef<HTMLDialogElement>(null),
    area = useRef<HTMLDivElement>(null);
  const [category, select] = useState<SettingsCategory>(initialCategory);
  useEffect(() => select(initialCategory), [initialCategory]);
  const restart = useStore(restarting);
  const close = () => {
    if (!restarting.getState()) dismiss();
  };
  useLayoutEffect(() => {
    const el = dialog.current!;
    el.showModal();
    return () => el.close();
  }, []);
  return createPortal(
    <dialog
      ref={dialog}
      className={'settings-dialog glass' + (restart ? ' is-restarting' : '')}
      aria-label="設定"
      onCancel={(e) => {
        e.preventDefault();
        close();
      }}
      onPointerDown={(e) => {
        if (e.target !== e.currentTarget) return;
        const r = e.currentTarget.getBoundingClientRect();
        if (e.clientX < r.left || e.clientX >= r.right || e.clientY < r.top || e.clientY >= r.bottom) close();
      }}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (!e.nativeEvent.isComposing && e.key === 'Escape') {
          e.preventDefault();
          close();
        }
      }}
    >
      {restart ? (
        <div role="status" className="restart-card">
          {restart === 'move' ? '正在移動作品…' : '正在重新啟動 Sakkan…'}
        </div>
      ) : (
        <div ref={area} className="settings-layout">
          <aside>
            <h1>設定</h1>
            <nav aria-label="設定分類">
              {SETTINGS_CATEGORIES.map((name) => (
                <button key={name} aria-current={name === category ? 'page' : undefined} onClick={() => select(name)}>
                  {name}
                </button>
              ))}
            </nav>
          </aside>
          <button type="button" aria-label="關閉設定" className="icon settings-close" onClick={close}>
            <X size={18} />
          </button>
          <div className="settings-content" key={category}>
            <h2>{category}</h2>
            {category === '資料夾' ? (
              <FolderSettings />
            ) : category === '名稱與頭像' ? (
              <ProfileSettings />
            ) : category === '畫布' ? (
              <CanvasSettings />
            ) : category === '介面大小' ? (
              <ScaleSetting field="ui_scale" />
            ) : category === '「新」字' ? (
              <MarkSetting />
            ) : (
              <InputPanel area={area} close={close} />
            )}
          </div>
        </div>
      )}
    </dialog>,
    document.body,
  );
}
export function SettingsButton() {
  const initialCategory = useSettingsModal((s) => s.category);
  const open = initialCategory !== null;
  useEffect(() => {
    if (open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (!shouldOpenShortcutsKey(e)) return;
      e.preventDefault();
      openSettings('快捷鍵和滑鼠');
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open]);
  return (
    <>
      <button
        type="button"
        title="設定（按 ? 查看快捷鍵）"
        aria-haspopup="dialog"
        aria-expanded={open}
        className="glass settings-button"
        onClick={() => openSettings('資料夾')}
      >
        <Settings size={14} />
        設定
      </button>
      {open && <SettingsWindow initialCategory={initialCategory} dismiss={closeSettings} />}
    </>
  );
}
