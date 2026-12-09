import { inputDebugEnabled } from '../debugReport';
import { escapeComments } from '../comments/state';
import { toggleSnap } from '../api/snapSettings';
import { history, select, selectedIds, useSpace, viewport } from '../api/workspace';
import { keyboardZoom } from './geometry';
import { arrange, createSelectionGroup, deleteSelection, ungroup } from './groupActions';
import { performItemAction } from './itemExport';
import type { KeyboardAction } from './shortcuts';

export function canvasEscape(e: KeyboardEvent) {
  if (!document.querySelector('.work-list,.rename,.background-menu')) {
    const closed = escapeComments();
    if (closed) {
      if (closed === 'draft' || closed === 'sending') select(null);
      e.preventDefault();
      if (closed === 'sending') return '留言正在送出，不能取消草稿';
      return;
    }
  }
  if (!document.querySelector('.work-list,.rename')) {
    const empty = inputDebugEnabled && !selectedIds().length;
    select(null);
    if (empty) return '沒有可以關閉或取消的操作';
  }
}

export function canvasKeyAction(action: KeyboardAction, repeat: boolean) {
  const { scene, selected, view, groupEdit, multi } = useSpace.getState();
  if (!scene) return '沒有開啟作品';
  if (groupEdit && (action === 'createGroup' || action === 'ungroup' || action === 'arrangeGroup'))
    return '正在編輯組名';
  if (action === 'undo' || action === 'redo') return history(action);
  if (action === 'zoomIn' || action === 'zoomOut' || action === 'zoomReset') {
    const next = keyboardZoom(action, view, { width: innerWidth, height: innerHeight });
    viewport(next);
    if (next.scale === view.scale) return action === 'zoomReset' ? '已經是 100%' : '已達縮放界限';
    return;
  }
  if (repeat) return '按住按鍵不會重複執行';
  if (action === 'toggleGridSnap') return toggleSnap('grid', true).then(() => {});
  if (action === 'createGroup') return createSelectionGroup();
  if (action === 'delete') return deleteSelection(scene);
  const tile = scene.items.find((t) => t.id === selected);
  if (action === 'ungroup' || action === 'arrangeGroup') {
    if (tile?.kind !== 'group') return '沒有選中一個群組';
    return action === 'ungroup' ? ungroup(scene.work.id, tile.id) : arrange(scene.work.id, tile.id);
  }
  if (!tile) return multi.length ? '請只選中一個物件' : '沒有選中東西';
  if (tile.kind === 'group') return '選中的是群組';
  return performItemAction(action, scene, tile);
}
