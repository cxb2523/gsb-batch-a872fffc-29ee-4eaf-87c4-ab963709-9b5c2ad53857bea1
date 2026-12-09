import { create } from 'zustand';
import {
  isPsdBudgetError,
  type CanvasEvent,
  type Item,
  type RequestOf,
  type Thread,
  type WorkSummary,
} from '@sakkan/shared';
import { loadSettings, openAgentView, openSettings, useAgentView } from './agentView';
import { ApiError } from './apiError';
import { flushBackground } from './background';
import { commentEvent, invalidateOpenThread } from './commentEvents';
import { switchCommentWork } from '../comments/state';
import { applyProgress } from '../comments/progress';
import { applyAgentCursor, clearAgentCursors } from '../canvas/agentCursorStore';
import { createViewSaver, createWorkNavigation, saveCoverSafely } from './workNavigation';
import { api, events, uploadFile, workEvents } from './client';
import { initialView, type Point, type Scene, type View } from '../canvas/geometry';
import { invalidatePsdVersion } from '../canvas/psd/psdStore';
import { itemTree } from '../canvas/groupGeometry';
import type { ActionId } from '../input/actions';
import { reportFailure } from '../debugReport';

type Notice = {
  text: string;
  command?: boolean;
  action?: () => void;
  label?: string;
  hint?: { id: ActionId; text: string };
};
interface State {
  scene: Scene | null;
  active: WorkSummary[];
  archived: WorkSummary[];
  selected: string | null;
  selectionEpoch: number;
  multi: string[];
  groupEdit: string | null;
  selectAt: Point | null;
  view: View;
  notice: Notice | null;
  fading: boolean;
  dirty: number;
}
export const useSpace = create<State>(() => ({
  scene: null,
  active: [],
  archived: [],
  selected: null,
  selectionEpoch: 0,
  multi: [],
  groupEdit: null,
  selectAt: null,
  view: initialView,
  notice: null,
  fading: false,
  dirty: 0,
}));
const set = useSpace.setState,
  get = useSpace.getState;
let toastTimer: ReturnType<typeof setTimeout>,
  viewTimer: ReturnType<typeof setTimeout>,
  stopEvents: (() => void) | undefined,
  stopGlobalEvents: (() => void) | undefined;
let capture: (() => string) | null = null;
let opening = 0;
const isCurrent = (id: string, order: number) => order === opening && get().scene?.work.id === id;
export function toast(text: string, action?: () => void, label?: string, hint?: Notice['hint'], durationMs = 3000) {
  clearTimeout(toastTimer);
  set({ notice: { text, action, label, ...(hint && { hint }) } });
  toastTimer = setTimeout(() => set({ notice: null }), durationMs);
}
export function showCommand(text: string) {
  clearTimeout(toastTimer);
  set({ notice: { text, command: true, label: '關閉', action: () => set({ notice: null }) } });
}
const PSD_LIMIT_REMINDED_KEY = 'sakkan.psdLimitReminded';
let psdLimitRemindedMemory = false;
function consumeFirstPsdLimitReminder(): boolean {
  try {
    if (typeof localStorage !== 'undefined') {
      if (localStorage.getItem(PSD_LIMIT_REMINDED_KEY) === '1') return false;
      localStorage.setItem(PSD_LIMIT_REMINDED_KEY, '1');
      return true;
    }
  } catch {
    /* Storage is optional. */
  }
  if (psdLimitRemindedMemory) return false;
  psdLimitRemindedMemory = true;
  return true;
}
function failureToast(text: string) {
  toast(text);
  reportFailure(text);
}
function handleRunError(e: unknown) {
  const message = e instanceof Error ? e.message : '操作失敗';
  if (e instanceof ApiError && isPsdBudgetError(e.status, message) && consumeFirstPsdLimitReminder()) {
    toast(
      `${message}。首次提醒：可在「設定 → 畫布」調高 PSD 解析上限後再試。`,
      () => {
        clearTimeout(toastTimer);
        set({ notice: null });
        openSettings('畫布');
      },
      '開啟設定',
      undefined,
      10000,
    );
    reportFailure(message);
    return;
  }
  failureToast(message);
}
export const run = (fn: () => Promise<unknown>) => {
  void fn().catch(handleRunError);
};
export const select = (id: string | null, at?: Point) =>
  set({ selectionEpoch: get().selectionEpoch + 1, selected: id, multi: [], groupEdit: null, selectAt: at ?? null });
export function selectMany(ids: string[], at?: Point) {
  if (ids.length < 2) select(ids[0] ?? null, at);
  else set({ selectionEpoch: get().selectionEpoch + 1, selected: null, multi: ids, groupEdit: null, selectAt: null });
}
export const selectedIds = ({ selected, multi }: Pick<State, 'selected' | 'multi'> = get()) =>
  selected ? [selected] : multi;
export function toggleSelected(id: string, at: Point) {
  const { scene } = get();
  if (!scene) return '沒有開啟作品';
  const tree = itemTree(scene.items);
  const t = tree.index.get(id);
  if (!t) return '找不到這個物件';
  const ids = selectedIds();
  // The most recently added item takes precedence over overlapping ancestors/descendants.
  const related = new Set([id, ...Array.from(tree.ancestors(t), (p) => p.id), ...tree.descendants(t).map((p) => p.id)]);
  const next = ids.includes(id) ? ids.filter((i) => i !== id) : [...ids.filter((i) => !related.has(i)), id];
  selectMany(next, at);
}
export function setCapture(fn: (() => string) | null) {
  capture = fn;
}
export async function cover(keepalive = false) {
  const s = get().scene;
  if (!capture || !s) return;
  const url = capture();
  const png = Uint8Array.from(atob(url.split(',')[1]), (c) => c.charCodeAt(0));
  await api('putCover', { params: { id: s.work.id }, body: png }, keepalive && png.length < 60000);
}
const viewSaver = createViewSaver((id, view) =>
  api('patchWork', { params: { id }, body: { viewport_json: view } }, true),
);
export function viewport(view: View) {
  const id = get().scene?.work.id;
  if (!id) return;
  set({ view });
  viewSaver.queueView(id, view);
  clearTimeout(viewTimer);
  viewTimer = setTimeout(() => run(() => flushView()), 1000);
}
export async function flushView() {
  clearTimeout(viewTimer);
  await viewSaver.flushView();
}
let listSequence = 0;
// The global summary may remove the current row before its work.updated or reset arrives.
let lastActivePosition = -1;
type WorkLists = Pick<State, 'active' | 'archived'>;
function publishLists(rows: WorkLists) {
  const id = get().scene?.work.id;
  const position = rows.active.findIndex((w) => w.id === id);
  if (position >= 0) lastActivePosition = position;
  set(rows);
}
const readingLists = new Set<Map<string, WorkSummary>>();
function mergeSummaries(rows: WorkLists, updates: ReadonlyMap<string, WorkSummary>): WorkLists {
  const active = rows.active.filter((w) => !updates.has(w.id));
  const archived = rows.archived.filter((w) => !updates.has(w.id));
  for (const w of updates.values()) (w.archived_at ? archived : active).push(w);
  active.sort((a, b) => b.updated_at.localeCompare(a.updated_at));
  return { active, archived };
}
export function applyWorkSummary(summary: WorkSummary) {
  for (const updates of readingLists) updates.set(summary.id, summary);
  publishLists(mergeSummaries(get(), new Map([[summary.id, summary]])));
}
export function dismissPermission(requestId: string) {
  const scene = get().scene;
  if (!scene) return;
  const permissions = scene.permissions.filter((request) => request.id !== requestId);
  set({ scene: { ...scene, permissions } });
}
// A newer call may overwrite the store first, so callers that need the list use the returned rows.
export async function lists() {
  const n = ++listSequence;
  const updates = new Map<string, WorkSummary>();
  readingLists.add(updates);
  try {
    const [active, archived] = await Promise.all([
      api('listWorks', {}),
      api('listWorks', { query: { archived: '1' } }),
    ]);
    const rows = mergeSummaries({ active, archived }, updates);
    if (n === listSequence) publishLists(rows);
    return rows.active;
  } finally {
    readingLists.delete(updates);
  }
}
export function applyThread(t: Thread) {
  const scene = get().scene;
  if (!scene || scene.work.id !== t.work_id) return;
  const threads = scene.threads.map((row) =>
    row.id === t.id && row.updated_at <= t.updated_at ? { ...row, ...t } : row,
  );
  set({ scene: { ...scene, threads } });
}
function liveSelection(items: TileSummary[]) {
  const { selected, multi, groupEdit } = get();
  const ids = new Set(items.map((t) => t.id));
  const next = multi.filter((id) => ids.has(id));
  return {
    selected: next.length === 1 ? next[0] : selected && ids.has(selected) ? selected : null,
    multi: next.length > 1 ? (next.length === multi.length ? multi : next) : multi.length ? [] : multi,
    groupEdit: groupEdit && ids.has(groupEdit) ? groupEdit : null,
  };
}
type TileSummary = Scene['items'][number];
const itemIndex = new WeakMap<TileSummary[], Map<string, TileSummary>>();
function indexed(items: TileSummary[]) {
  let map = itemIndex.get(items);
  if (!map) itemIndex.set(items, (map = new Map(items.map((t) => [t.id, t]))));
  return map;
}
// The scene omits archived rows; keep their revisions until a restore or a new opening.
const archivedItemRevs = new Map<string, number>();
let installedSnapshot = 0;
export function applyItems(rows: readonly Item[], seq?: number) {
  const scene = get().scene;
  if (!scene || !rows.length) return;
  const byId = new Map(scene.items.map((t) => [t.id, t]));
  let changed = false;
  for (const t of rows) {
    if (t.work_id !== scene.work.id || (archivedItemRevs.get(t.id) ?? -1) >= t.rev) continue;
    const { work_id, created_at, updated_at, archived_at, ...row } = t;
    const old = byId.get(t.id);
    // markSeen publishes a badge change at the same revision. A delayed HTTP response must not restore the badge.
    const badgeChanged = seq !== undefined && (old?.new_by !== row.new_by || old?.new_at !== row.new_at);
    if (old && (old.rev > row.rev || (old.rev === row.rev && !archived_at && !badgeChanged))) continue;
    changed = true;
    if (archived_at) {
      archivedItemRevs.set(t.id, row.rev);
      byId.delete(t.id);
    } else {
      archivedItemRevs.delete(t.id);
      byId.set(t.id, {
        ...row,
        current_version: old?.current_version_id === row.current_version_id ? old.current_version : null,
      });
    }
  }
  if (!changed) {
    if (seq !== undefined && seq > scene.seq) set({ scene: { ...scene, seq } });
    return;
  }
  const items = [...byId.values()];
  set({
    scene: { ...scene, items, seq: Math.max(seq ?? scene.seq, scene.seq) },
    dirty: get().dirty + 1,
    ...liveSelection(items),
  });
}
const applyItem = (t: Item) => applyItems([t]);

let pendingItems: { work: string; seq: number; rows: Item[]; frame: number } | undefined;
export function flushItemUpdates() {
  const batch = pendingItems;
  if (!batch) return;
  pendingItems = undefined;
  cancelAnimationFrame(batch.frame);
  if (get().scene?.work.id === batch.work) applyItems(batch.rows, batch.seq);
}
function queueItemUpdate(id: string, e: Extract<CanvasEvent, { type: 'item.updated' }>) {
  if (pendingItems?.work !== id) {
    flushItemUpdates();
    pendingItems = { work: id, seq: 0, rows: [], frame: requestAnimationFrame(flushItemUpdates) };
  }
  if (e.seq <= pendingItems.seq) return;
  pendingItems.seq = e.seq;
  pendingItems.rows.push(e.payload);
}

async function fetchSnapshot(id: string) {
  const scene = await api('getWork', { params: { id } });
  if (scene.work.id !== id) throw Error('快照與請求的作品不符');
  return scene;
}
type PendingReload = {
  events: CanvasEvent[];
  resets: number;
  done?: Promise<void>;
  retry?: ReturnType<typeof setTimeout>;
};
let pendingReload: PendingReload | undefined;
function reload(id: string, order: number, reset = false): Promise<void> {
  if (!isCurrent(id, order)) return Promise.resolve();
  flushItemUpdates();
  const pending: PendingReload = (pendingReload ??= { events: [], resets: 0 });
  if (reset) {
    // A reset can also rewind the server cursor. Only events following this reset can be replayed.
    pending.resets++;
    pending.events.length = 0;
  }
  if (pending.done) return pending.done;
  clearTimeout(pending.retry);
  function replay(after: number) {
    pendingReload = undefined;
    for (const e of pending.events) if (e.seq > after) receive(id, order, e, true);
  }
  pending.done = (async () => {
    while (isCurrent(id, order)) {
      const resets = pending.resets;
      let scene: Scene;
      try {
        scene = await fetchSnapshot(id);
      } catch (error) {
        if (!isCurrent(id, order)) return;
        if (pending.resets) {
          // The transport may already reconnect past the gap, even if no other event ever arrives.
          pending.done = undefined;
          pending.retry = setTimeout(() => run(() => reload(id, order)), 1000);
        } else {
          replay(-1);
        }
        throw error;
      }
      if (!isCurrent(id, order)) return;
      if (resets !== pending.resets) continue; // The GET predates a discontinuity.
      const previous = get().scene!;
      installedSnapshot++;
      // A reset can rewind the DB. Otherwise an archive acknowledged after the GET was read wins by rev.
      if (pending.resets && scene.seq < previous.seq) archivedItemRevs.clear();
      if (archivedItemRevs.size) {
        const items = scene.items.filter((t) => {
          if ((archivedItemRevs.get(t.id) ?? -1) >= t.rev) return false;
          archivedItemRevs.delete(t.id);
          return true;
        });
        scene = { ...scene, items };
      }
      set({ scene, dirty: get().dirty + 1, ...liveSelection(scene.items) });
      // A snapshot contains thread summaries, not the messages in the open card.
      invalidateOpenThread();
      if (!previous.work.archived_at && scene.work.archived_at)
        run(() => navigation.afterArchive(id, activePosition(id)));
      replay(scene.seq);
      return;
    }
  })();
  return pending.done;
}
function receive(id: string, order: number, e: CanvasEvent, replayed = false) {
  let scene = get().scene;
  if (!scene || !isCurrent(id, order)) return;
  if (e.type === 'agent.status') return;
  if (e.type === 'agent.cursor') return applyAgentCursor(id, e.payload, scene);
  if (e.type === 'thread.progress') return applyProgress(e.payload);
  if (e.type !== 'snapshot.reset' && !pendingReload?.resets && e.seq <= scene.seq) return;
  if (
    e.type === 'item.updated' &&
    !e.payload.archived_at &&
    !pendingReload &&
    typeof requestAnimationFrame === 'function' &&
    typeof document !== 'undefined' &&
    !document.hidden &&
    indexed(scene.items).get(e.payload.id)?.current_version_id === e.payload.current_version_id
  ) {
    // Group operations publish one event per row; consumers only need the latest layout per frame.
    queueItemUpdate(id, e);
    return;
  }
  flushItemUpdates();
  const changed = get().scene;
  if (!changed || !isCurrent(id, order)) return;
  scene = changed;
  if (e.type !== 'snapshot.reset' && !pendingReload?.resets && e.seq <= scene.seq) return;
  // Work snapshots don't contain history or running-agent status. Refresh those even during a reload.
  if (!replayed && (e.type === 'history.updated' || e.type === 'snapshot.reset'))
    useAgentView.setState((s) => ({ historyRevision: s.historyRevision + 1 }));
  if (!replayed && e.type === 'snapshot.reset') run(lists);
  if (!replayed && e.type === 'version.updated') invalidatePsdVersion(id, e.payload.item_id, e.payload.id);
  if (e.type === 'snapshot.reset') return run(() => reload(id, order, true));
  if (pendingReload) {
    pendingReload.events.push(e);
    return;
  }
  set({ scene: { ...scene, seq: e.seq } });
  if (e.type === 'message.status' || e.type === 'permission.created' || e.type === 'permission.updated') {
    return run(() =>
      reload(id, order).catch((error) => {
        if (isCurrent(id, order)) invalidateOpenThread();
        throw error;
      }),
    );
  }
  if (
    e.type === 'layer.created' ||
    e.type === 'layer.updated' ||
    e.type === 'layer.restored' ||
    e.type === 'layer.archived'
  ) {
    const layers = scene.layers.filter((l) => l.id !== e.payload.id);
    if (!e.payload.archived_at) layers.push(e.payload);
    set({ scene: { ...scene, layers, seq: e.seq }, dirty: get().dirty + 1 });
    return;
  }
  if (e.type === 'version.created') return run(() => reload(id, order));
  if (e.type === 'version.updated') {
    const { item_id, id: version, poster_sha, media_json, height } = e.payload;
    const items = scene.items.map((t) =>
      t.id === item_id && t.current_version_id === version && t.current_version
        ? { ...t, current_version: { ...t.current_version, poster_sha, media_json, height } }
        : t,
    );
    set({ scene: { ...scene, items, seq: e.seq }, dirty: get().dirty + 1 });
    return;
  }
  const comments = commentEvent(scene, e);
  if (comments) {
    set({ scene: { ...comments, seq: e.seq } });
    return;
  }
  if (e.type === 'work.updated') {
    if (scene.work.rev <= e.payload.rev) {
      set({ scene: { ...scene, work: e.payload, seq: e.seq } });
      if (e.payload.archived_at && !scene.work.archived_at)
        return run(() => navigation.afterArchive(id, activePosition(id)));
    }
    run(lists);
    return;
  }
  if (
    e.type === 'item.created' ||
    e.type === 'item.updated' ||
    e.type === 'item.archived' ||
    e.type === 'item.restored'
  ) {
    const old = indexed(scene.items).get(e.payload.id);
    applyItems([e.payload], e.seq);
    if (
      !e.payload.archived_at &&
      e.payload.current_version_id &&
      old?.current_version_id !== e.payload.current_version_id
    )
      run(() => reload(id, order));
  }
}
const pause = () => new Promise((r) => setTimeout(r, matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : 120));
async function installWork(id: string) {
  try {
    if (get().scene) {
      flushItemUpdates();
      await Promise.all([saveCoverSafely(cover, failureToast), flushView(), flushBackground()]);
      set({ fading: true });
      await pause();
    }
    const scene = await fetchSnapshot(id);
    stopEvents?.();
    flushItemUpdates();
    const order = ++opening;
    clearTimeout(pendingReload?.retry);
    pendingReload = undefined;
    archivedItemRevs.clear();
    lastActivePosition = get().active.findIndex((w) => w.id === id);
    switchCommentWork(id);
    clearAgentCursors(id);
    openAgentView(id);
    set({
      scene,
      selected: null,
      multi: [],
      groupEdit: null,
      selectAt: null,
      view: scene.work.viewport_json ?? initialView,
      fading: false,
      dirty: 0,
    });
    stopEvents = events(id, scene.seq, (e) => receive(id, order, e));
    if (scene.work.archived_at) run(() => navigation.afterArchive(id, activePosition(id)));
    else await lists();
  } finally {
    set({ fading: false });
  }
}
function activePosition(id: string) {
  const pos = get().active.findIndex((w) => w.id === id);
  return pos < 0 && get().scene?.work.id === id ? lastActivePosition : pos;
}
const navigation = createWorkNavigation({
  getWork: () => get().scene?.work.id,
  open: installWork,
  lists,
  create: async (previous) => {
    await flushBackground();
    return api('createWork', { body: previous ? { copy_settings_from: previous } : {} });
  },
});
export const { openWork, newWork } = navigation;
export async function start() {
  run(loadSettings);
  stopGlobalEvents?.();
  stopGlobalEvents = workEvents(
    ({ payload }) => applyWorkSummary(payload),
    () => run(lists),
  );
  const active = await lists();
  const w = [...active].sort((a, b) => (b.opened_at ?? '').localeCompare(a.opened_at ?? ''))[0];
  if (w) await openWork(w.id);
  else await newWork();
}
export async function rename(id: string, title: string) {
  if (!title.trim()) return;
  const order = opening;
  const w = await api('patchWork', { params: { id }, body: { title: title.trim() } });
  const scene = get().scene;
  if (scene && isCurrent(id, order) && w.id === id && w.rev >= scene.work.rev) set({ scene: { ...scene, work: w } });
  await lists();
}
export async function restore(id: string) {
  await api('restoreWork', { params: { id } });
  await lists();
}
export async function archive(w: WorkSummary) {
  const pos = activePosition(w.id);
  await api('archiveWork', { params: { id: w.id } });
  await navigation.afterArchive(w.id, pos);
  toast(`已封存「${w.title}」`, () => run(() => restore(w.id)), '復原');
}
export async function patch(id: string, item_id: string, body: RequestOf<'patchItem'>['body']) {
  const order = opening,
    snapshot = installedSnapshot;
  const result = await api('patchItem', { params: { id, item_id }, body }).catch(async (e) => {
    await reload(id, order);
    throw e;
  });
  if (!isCurrent(id, order)) return;
  // An intervening snapshot can cover an archive without ever delivering the archived row to us.
  if (snapshot === installedSnapshot || get().scene?.items.some((t) => t.id === item_id)) applyItem(result);
  if ('current_version_id' in body) await reload(id, order);
}
export async function remove(id: string, item_id: string) {
  const t = get().scene?.items.find((i) => i.id === item_id);
  if (!t) return '找不到這個物件';
  if (t.locked) {
    const reason = '已鎖定，不能刪除';
    failureToast(reason);
    return reason;
  }
  applyItem(await api('archiveItem', { params: { id, item_id } }));
  toast('已刪除', undefined, undefined, { id: 'undo', text: '復原' });
}
export async function history(key: 'undo' | 'redo') {
  const id = get().scene?.work.id;
  if (!id) return '沒有開啟作品';
  return historyAction(id, async () => {
    const { applied } = await api(key, { params: { id } });
    if (!applied) return key === 'undo' ? '沒有可復原的步驟' : '沒有可重做的步驟';
  });
}
export async function historyAction<T>(id: string, action: () => Promise<T>) {
  try {
    return await action();
  } catch (e) {
    if (get().scene?.work.id !== id) return '已切換作品';
    if (e instanceof ApiError && e.status === 409 && e.conflictId) {
      useAgentView.setState({ conflict: { work: id, step: e.conflictId } });
      failureToast(e.message);
      return e.message;
    } else throw e;
  }
}
export async function upload(id: string, file: File, point: { x: number; y: number }, clipboard: boolean) {
  const { item } = await uploadFile(id, file, clipboard);
  await patch(id, item.id, { ...point, rev: item.rev });
}
