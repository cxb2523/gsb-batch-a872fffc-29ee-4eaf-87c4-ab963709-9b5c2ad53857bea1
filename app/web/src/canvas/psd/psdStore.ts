import { useMemo, useSyncExternalStore } from 'react';
import {
  bounds,
  titleOf,
  type PsdLayerNode,
  type PsdManifest,
  type PsdViewState,
  type RequestOf,
  type ResponseOf,
} from '@sakkan/shared';
import { ApiError } from '../../api/apiError';
import { pendingState } from './pendingState';
import { api, asset } from '../../api/client';
import { applyItems, useSpace } from '../../api/workspace';
import { decodePsdPng, releasePsdAssets, renderPsd } from './compositor';

/** All actions take this handle (a hook snapshot); they always operate on the latest state for this version. */
export interface PsdDocument {
  workId: string;
  itemId: string;
  versionId: string;
  manifest: PsdManifest | null;
  updatedAt?: string;
  frameRevision: number;
  manifestModified: boolean;
  state: PsdViewState | null;
  /** Effective layers, in paint order (bottom to top), including transient solo. */
  layers: PsdLayerNode[];
  soloLayerId: string | null;
  maskPreviewLayerId: string | null;
  loading: boolean;
  busy: boolean;
  error: string | null;
  canvas: HTMLCanvasElement | null;
  /** Temporary, non-interactive canvas copy while the server renders the original resolution. */
  placing: { x: number; y: number; image: HTMLCanvasElement | null } | null;
}
type Identity = Pick<PsdDocument, 'workId' | 'itemId' | 'versionId'>;
type Overrides = PsdViewState['overrides'];
type Override = Overrides[string];
export type PsdMerge = RequestOf<'mergePsdLayers'>['body'];
export type PsdOrganize = RequestOf<'organizePsdLayers'>['body'];
const message = (e: unknown) => (e instanceof Error ? e.message : 'PSD 操作失敗');
const key = ({ workId, itemId, versionId }: Identity) => `${workId}/${itemId}/${versionId}`;
const params = ({ workId: id, itemId: item_id }: Identity) => ({ id, item_id });
const entries = new Map<string, Entry>();
function* walk(ls: PsdLayerNode[]): Generator<PsdLayerNode> {
  for (const l of ls) {
    yield l;
    if (l.children) yield* walk(l.children);
  }
}
function mergedOverrides(s: PsdViewState, m: PsdManifest): Overrides {
  const comp = [...m.layerComps, ...s.userComps].find((c) => c.id === s.activeCompId);
  const out = { ...comp?.layerOverrides };
  for (const [id, patch] of Object.entries(s.overrides)) out[id] = { ...out[id], ...patch };
  return out;
}
function effective(d: PsdDocument): PsdLayerNode[] {
  if (!d.manifest || !d.state) return [];
  const overrides = mergedOverrides(d.state, d.manifest);
  const visit = (ls: PsdLayerNode[]): PsdLayerNode[] =>
    ls.map((l) => ({ ...l, ...overrides[l.id], ...(l.children && { children: visit(l.children) }) }));
  const layers = visit(d.manifest.layers);
  if (!d.soloLayerId) return layers;
  // Solo is a view, not a visibility edit. Keep the selected folder's subtree and the clipping base(s)
  // needed to display the selected layer. Exiting never reconstructs or persists the previous switches.
  const isolate = (ls: PsdLayerNode[]): boolean => {
    let found = -1;
    for (let i = 0; i < ls.length; i++) {
      const l = ls[i];
      if (l.id === d.soloLayerId || (l.children && isolate(l.children))) {
        found = i;
        break;
      }
    }
    if (found === -1) return false;
    let base = found;
    while (base > 0 && ls[base].clipping) base--;
    for (let i = 0; i < ls.length; i++) ls[i].visible = i === found || i === base;
    return true;
  };
  isolate(layers);
  return layers;
}
// An unchanged document can show its poster. Structural edits need a fresh render even without an embedded preview.
function needsCanvas(d: PsdDocument) {
  const s = d.state,
    m = d.manifest;
  if (!s || !m) return false;
  return !!d.soloLayerId || !!d.maskPreviewLayerId || !(m.hasCompositePreview && s.useOriginalComposite);
}
function exportState(d: PsdDocument) {
  const s = d.state!;
  if (!d.soloLayerId) return s;
  const overrides = { ...s.overrides };
  for (const l of walk(d.layers)) overrides[l.id] = { ...overrides[l.id], visible: l.visible };
  return { ...s, useOriginalComposite: false, overrides };
}
class Entry {
  doc: PsdDocument;
  listeners = new Set<() => void>();
  read?: Promise<void>;
  private eviction?: ReturnType<typeof setTimeout>;
  private raf?: number;
  private microtask = false;
  private controller?: AbortController;
  private generation = 0;
  private rendered = -1;
  private drawing?: Promise<HTMLCanvasElement | null>;
  private structural?: Promise<void>;
  async pauseDraw(resume: Promise<void>) {
    this.structural = resume;
    if (this.raf !== undefined) cancelAnimationFrame(this.raf);
    this.raf = undefined;
    this.controller?.abort();
    await this.drawing?.catch(() => {});
  }
  resumeDraw() {
    this.structural = undefined;
    this.schedule();
  }
  private saved: PsdViewState | null = null;
  private invalid = false;
  private idleRetries = 0;
  private timer?: ReturnType<typeof setTimeout>;
  private saving?: Promise<void>;
  constructor(id: Identity) {
    this.doc = {
      ...id,
      manifest: null,
      frameRevision: 0,
      manifestModified: false,
      state: null,
      layers: [],
      soloLayerId: null,
      maskPreviewLayerId: null,
      loading: true,
      busy: false,
      error: null,
      canvas: null,
      placing: null,
    };
  }
  snapshot = () => this.doc;
  subscribe = (fn: () => void) => {
    clearTimeout(this.eviction);
    this.idleRetries = 0;
    this.listeners.add(fn);
    void this.load().catch(() => {});
    this.schedule();
    return () => {
      this.listeners.delete(fn);
      this.idle();
    };
  };
  idle() {
    if (this.listeners.size) return;
    clearTimeout(this.eviction);
    this.eviction = setTimeout(() => {
      if (this.listeners.size || this.doc.busy) return;
      this.controller?.abort();
      if (this.raf !== undefined) cancelAnimationFrame(this.raf);
      this.raf = undefined;
      releasePsdAssets(key(this.doc));
      this.rendered = -1;
      this.set({ canvas: null });
      if (this.read || this.saving || this.timer) {
        this.idle();
        return;
      }
      if (this.doc.state !== this.saved && this.idleRetries++ < 1) {
        void this.flush().catch(() => {});
        this.idle();
      } else if (entries.get(key(this.doc)) === this) entries.delete(key(this.doc));
    }, 1000);
  }
  set(p: Partial<PsdDocument>) {
    this.doc = { ...this.doc, ...p };
    for (const fn of this.listeners) fn();
  }
  assertVersion() {
    const d = this.doc,
      scene = useSpace.getState().scene;
    if (scene?.work.id === d.workId && scene.items.find((t) => t.id === d.itemId)?.current_version_id !== d.versionId)
      throw Error('PSD 版本已切換，請重新開啟面板');
  }
  load() {
    if (this.doc.manifest) return Promise.resolve();
    return (this.read ??= api('getPsdManifest', { params: params(this.doc) })
      .then((doc) => this.install(doc))
      .catch((e) => {
        this.set({ loading: false, error: message(e) });
        throw e;
      })
      .finally(() => {
        this.read = undefined;
      }));
  }
  expected() {
    return { expected_version_id: this.doc.versionId, expected_updated_at: this.doc.updatedAt };
  }
  invalidate() {
    this.invalid = true;
    if (!this.doc.busy) void this.flush().catch(() => {});
  }
  async refresh() {
    await this.read;
    this.invalid = false;
    const remote = await api('getPsdManifest', { params: params(this.doc) }).catch((error) => {
      // Do not send a stale PATCH if the refresh itself lost the connection.
      this.invalid = true;
      throw error;
    });
    if (remote.version_id !== this.doc.versionId) throw Error('PSD 版本已切換');
    if (remote.updated_at && remote.updated_at === this.doc.updatedAt) return;
    const local =
      this.saved && this.doc.state && pendingState(this.saved, this.doc.state, remote.state, remote.manifest);
    this.install(remote, local ?? remote.state, true);
  }
  install(doc: ResponseOf<'getPsdManifest'>, state = doc.state, preservePreview = false) {
    if (doc.version_id !== this.doc.versionId) throw Error('PSD 版本已切換，請重新開啟面板');
    this.controller?.abort();
    this.saved = doc.state;
    this.change({
      updatedAt: doc.updated_at,
      state,
      manifest: doc.manifest,
      manifestModified: doc.manifest_modified === true,
      loading: false,
      error: null,
      soloLayerId:
        preservePreview && this.doc.soloLayerId && locate(doc.manifest.layers, this.doc.soloLayerId)
          ? this.doc.soloLayerId
          : null,
      maskPreviewLayerId:
        preservePreview && this.doc.maskPreviewLayerId && locate(doc.manifest.layers, this.doc.maskPreviewLayerId)
          ? this.doc.maskPreviewLayerId
          : null,
    });
  }
  change(p: Partial<PsdDocument>) {
    const d = { ...this.doc, ...p };
    d.layers = effective(d);
    this.generation++;
    if (needsCanvas(d)) {
      // A newer edit supersedes the in-flight frame. Abort it now so an abandoned composite can
      // neither write its stale canvas back over the current state nor keep decoding proxies/
      // allocating textures until it drains the serial render queue.
      this.controller?.abort();
    } else if (this.raf !== undefined) {
      cancelAnimationFrame(this.raf);
      this.raf = undefined;
      this.controller?.abort();
    }
    if (!needsCanvas(d)) {
      d.canvas = null;
      releasePsdAssets(key(d));
    }
    this.set(d);
    this.schedule();
  }
  schedule() {
    if (
      this.structural ||
      this.raf !== undefined ||
      this.microtask ||
      this.drawing ||
      !this.listeners.size ||
      !needsCanvas(this.doc) ||
      this.rendered === this.generation
    )
      return;
    if (!this.doc.canvas) {
      this.microtask = true;
      queueMicrotask(() => {
        this.microtask = false;
        if (
          this.structural ||
          this.drawing ||
          !this.listeners.size ||
          !needsCanvas(this.doc) ||
          this.rendered === this.generation
        )
          return;
        void this.draw().catch(() => {});
      });
      return;
    }
    this.raf = requestAnimationFrame(() => {
      this.raf = undefined;
      void this.draw().catch(() => {});
    });
  }
  private draw() {
    if (this.drawing) return this.drawing;
    const d = this.doc,
      m = d.manifest!,
      gen = this.generation,
      controller = new AbortController();
    this.controller = controller;
    const promise = renderPsd({
      width: m.width,
      height: m.height,
      layers: d.layers,
      maskPreviewLayerId: d.maskPreviewLayerId,
      namespace: key(d),
      signal: controller.signal,
      load: async (name) => {
        const url = asset('psdAsset', { id: d.workId, version_id: d.versionId, asset: name });
        const res = await fetch(url, { signal: controller.signal });
        if (!res.ok) throw Error(`無法載入 PSD 代理圖（${res.status}）`);
        return decodePsdPng(await res.blob());
      },
    })
      .then(
        (r) => {
          // Only the latest requested composite may touch the visible canvas. A frame that
          // survived its abort (e.g. resolved between checks) is dropped instead of written back.
          if (!controller.signal.aborted && gen === this.generation && needsCanvas(this.doc)) {
            this.rendered = gen;
            this.set({ canvas: r.canvas!, frameRevision: this.doc.frameRevision + 1 });
          }
          return r.canvas ?? null;
        },
        (e) => {
          if (controller.signal.aborted || gen !== this.generation) return null;
          this.rendered = gen;
          this.set({ error: message(e) });
          throw e;
        },
      )
      .finally(() => {
        // Only clear bookkeeping that still belongs to this frame; a superseding draw may own it now.
        if (this.controller === controller) this.controller = undefined;
        if (this.drawing === promise) this.drawing = undefined;
        // Let the trailing (current) generation start even if this draw was superseded.
        this.schedule();
      });
    this.drawing = promise;
    return promise;
  }
  async capture() {
    await this.load();
    while (needsCanvas(this.doc)) {
      if (this.structural) {
        await this.structural;
        continue;
      }
      if (this.rendered === this.generation && this.doc.canvas) return this.doc.canvas;
      if (this.raf !== undefined) cancelAnimationFrame(this.raf);
      this.raf = undefined;
      await this.draw();
    }
    return null;
  }
  mutate(s: PsdViewState, preview: Partial<Pick<PsdDocument, 'soloLayerId' | 'maskPreviewLayerId'>> = {}) {
    this.change({ state: s, error: null, ...preview });
    this.scheduleSave();
  }
  private scheduleSave() {
    // Throttle, not a PATCH per pointermove. At most one write in flight; trailing changes always win.
    if (!this.timer)
      this.timer = setTimeout(() => {
        this.timer = undefined;
        void this.flush().catch(() => {});
      }, 220);
  }
  flush(): Promise<void> {
    clearTimeout(this.timer);
    this.timer = undefined;
    if (this.saving) return this.saving;
    this.saving = (async () => {
      while (this.invalid || this.doc.state !== this.saved) {
        if (this.invalid) {
          await this.refresh();
          continue;
        }
        this.assertVersion();
        const d = this.doc,
          state = d.state!;
        try {
          const r = await api('patchPsdState', { params: params(d), body: { ...state, ...this.expected() } });
          if (r.version_id !== d.versionId) throw Error('PSD 版本已切換');
          const next = pendingState(state, this.doc.state!, r.state, this.doc.manifest!);
          this.saved = r.state;
          this.set({ updatedAt: r.updated_at });
          if (JSON.stringify(this.doc.state) !== JSON.stringify(next)) this.change({ state: next });
          else this.set({ state: next });
        } catch (error) {
          if (error instanceof ApiError && error.status === 409) {
            // The rejected snapshot must not be retried over a newer edit. Keep only
            // slider changes made while that request was in flight.
            this.saved = state;
            await this.refresh();
            if (this.doc.state !== this.saved) this.scheduleSave();
          }
          throw error;
        }
      }
    })()
      .catch((e) => {
        this.set({ error: message(e) });
        throw e;
      })
      .finally(() => {
        this.saving = undefined;
        this.idle();
      });
    return this.saving;
  }
}
export function invalidatePsdVersion(workId: string, itemId: string, versionId: string) {
  entries.get(key({ workId, itemId, versionId }))?.invalidate();
}
export function subscribePsd(ref: Identity, notify: () => void) {
  return entry(ref).subscribe(notify);
}
// The search palette only reads documents already in memory; never load a PSD to search it.
export function cachedLayerNames(ref: Identity) {
  const d = entries.get(key(ref))?.doc;
  return d ? [...walk(d.layers)].map((l) => l.name) : [];
}
export function psdSnapshot(ref: Identity) {
  return entry(ref).snapshot();
}
function entry(ref: Identity) {
  const k = key(ref);
  let e = entries.get(k);
  if (!e) {
    e = new Entry({ workId: ref.workId, itemId: ref.itemId, versionId: ref.versionId });
    entries.set(k, e);
  }
  return e;
}
export function usePsdDocument(workId: string, itemId: string, versionId: string) {
  const e = useMemo(() => entry({ workId, itemId, versionId }), [workId, itemId, versionId]);
  return useSyncExternalStore(e.subscribe, e.snapshot, e.snapshot);
}
export function usePsdPreviewCanvas(workId: string, itemId: string, versionId: string) {
  return usePsdDocument(workId, itemId, versionId).canvas;
}
/** Captures the current requested combination even between a pointer event and the next animation frame. */
export async function capturePsdCanvas(ref: Identity) {
  const e = entry(ref);
  try {
    return await e.capture();
  } finally {
    e.idle();
  }
}
function ready(ref: Identity) {
  const e = entry(ref);
  e.assertVersion();
  if (!e.doc.state || !e.doc.manifest) throw Error('PSD 圖層還沒載入');
  if (e.doc.busy) throw Error('請等目前的 PSD 操作完成');
  return e;
}
function locate(
  ls: PsdLayerNode[],
  id: string,
  parent?: PsdLayerNode,
): { node: PsdLayerNode; parent?: PsdLayerNode } | undefined {
  for (const node of ls) {
    if (node.id === id) return { node, parent };
    const child = node.children && locate(node.children, id, node);
    if (child) return child;
  }
}
const unit = (v: number) => Math.min(1, Math.max(0, Number.isFinite(v) ? v : 1));
function patchLayer(doc: PsdDocument, id: string, patch: Override) {
  const e = ready(doc),
    s = e.doc.state!;
  if (!locate(e.doc.layers, id)) return;
  e.mutate({
    ...s,
    useOriginalComposite: false,
    overrides: { ...s.overrides, [id]: { ...s.overrides[id], ...patch } },
  });
}
export function setLayerVisibility(doc: PsdDocument, ids: string | readonly string[], visible: boolean) {
  const e = ready(doc),
    s = e.doc.state!,
    overrides = { ...s.overrides };
  const set = (id: string, v: boolean) => {
    overrides[id] = { ...overrides[id], visible: v };
  };
  for (const id of typeof ids === 'string' ? [ids] : ids) {
    const row = locate(e.doc.layers, id);
    if (!row) continue;
    const p = row.parent;
    if (visible && p && (s.radioGroups[p.id] ?? p.isRadioGroup)) for (const l of p.children!) set(l.id, l.id === id);
    else set(id, visible);
  }
  e.mutate({ ...s, useOriginalComposite: false, overrides }, { soloLayerId: null });
}
export function toggleLayerVisibility(doc: PsdDocument, id: string) {
  const node = locate(ready(doc).doc.layers, id)?.node;
  if (node) setLayerVisibility(doc, id, !node.visible);
}
export function toggleSolo(doc: PsdDocument, id: string) {
  const e = ready(doc);
  if (locate(e.doc.layers, id)) e.change({ soloLayerId: e.doc.soloLayerId === id ? null : id });
}
export function toggleMaskPreview(doc: PsdDocument, id: string) {
  const e = ready(doc),
    n = locate(e.doc.layers, id)?.node;
  if (n?.mask || n?.realMask) e.change({ maskPreviewLayerId: e.doc.maskPreviewLayerId === id ? null : id });
}
export const setLayerBlend = (doc: PsdDocument, id: string, blendMode: NonNullable<Override['blendMode']>) =>
  patchLayer(doc, id, { blendMode });
export const setLayerOpacity = (doc: PsdDocument, id: string, opacity: number) =>
  patchLayer(doc, id, { opacity: unit(opacity) });
export const setLayerFill = (doc: PsdDocument, id: string, fill: number) =>
  patchLayer(doc, id, { fillOpacity: unit(fill) });
export function toggleRadioGroup(doc: PsdDocument, id: string) {
  const e = ready(doc),
    s = e.doc.state!,
    n = locate(e.doc.layers, id)?.node;
  if (!n?.children) return;
  const enabled = !(s.radioGroups[id] ?? n.isRadioGroup),
    radioGroups = { ...s.radioGroups, [id]: enabled },
    overrides = { ...s.overrides };
  const visible = n.children.filter((l) => l.visible);
  if (enabled) for (const l of visible.slice(0, -1)) overrides[l.id] = { ...overrides[l.id], visible: false };
  e.mutate({ ...s, radioGroups, ...(enabled && visible.length > 1 && { overrides, useOriginalComposite: false }) });
}
export function toggleOriginalComposite(doc: PsdDocument) {
  const e = ready(doc),
    s = e.doc.state!;
  if (e.doc.manifest!.hasCompositePreview)
    e.mutate({ ...s, useOriginalComposite: !s.useOriginalComposite }, { soloLayerId: null, maskPreviewLayerId: null });
}
export function applyLayerComp(doc: PsdDocument, id: string | null) {
  const e = ready(doc),
    s = e.doc.state!;
  if (id !== null && ![...e.doc.manifest!.layerComps, ...s.userComps].some((c) => c.id === id))
    throw Error('找不到圖層組合');
  const state = {
    ...s,
    activeCompId: id,
    overrides: {} as Overrides,
    useOriginalComposite: id === null && e.doc.manifest!.hasCompositePreview,
  };
  const layers = effective({ ...e.doc, state, soloLayerId: null });
  for (const l of walk(layers))
    if (l.children && (s.radioGroups[l.id] ?? l.isRadioGroup)) {
      for (const c of l.children.filter((c) => c.visible).slice(0, -1)) {
        state.overrides[c.id] = { visible: false };
        state.useOriginalComposite = false;
      }
    }
  e.mutate(state, { soloLayerId: null, maskPreviewLayerId: null });
}
export function saveLayerComp(doc: PsdDocument, name?: string) {
  const e = ready(doc),
    s = e.doc.state!;
  if (s.userComps.length >= 128) throw Error('最多可保存 128 套自訂組合');
  const id = crypto.randomUUID(),
    comp = {
      id,
      name: (name?.trim() || `組合 ${s.userComps.length + 1}`).slice(0, 512),
      source: 'sakkan-user' as const,
      layerOverrides: mergedOverrides(exportState(e.doc), e.doc.manifest!),
    };
  e.mutate(
    { ...s, userComps: [...s.userComps, comp], activeCompId: id, overrides: {}, useOriginalComposite: false },
    { soloLayerId: null },
  );
  return id;
}
export function renameLayerComp(doc: PsdDocument, id: string, name: string) {
  const e = ready(doc),
    s = e.doc.state!;
  if (name.trim())
    e.mutate({
      ...s,
      userComps: s.userComps.map((c) => (c.id === id ? { ...c, name: name.trim().slice(0, 512) } : c)),
    });
}
export function deleteLayerComp(doc: PsdDocument, id: string) {
  const e = ready(doc),
    s = e.doc.state!;
  if (!s.userComps.some((c) => c.id === id)) return;
  e.mutate({
    ...s,
    ...(s.activeCompId === id && { overrides: mergedOverrides(s, e.doc.manifest!), activeCompId: null }),
    userComps: s.userComps.filter((c) => c.id !== id),
  });
}
/** Serializes structural and output operations with outstanding slider writes, not with transient previews. */
async function command<T>(doc: PsdDocument, action: (e: Entry) => Promise<T>, structural = false) {
  const e = ready(doc);
  let resume: (() => void) | undefined;
  e.set({ busy: true, error: null });
  try {
    if (structural)
      await e.pauseDraw(
        new Promise<void>((r) => {
          resume = r;
        }),
      );
    await e.flush();
    e.assertVersion();
    try {
      return await action(e);
    } catch (err) {
      if (err instanceof ApiError && err.status === 409) await e.refresh();
      throw err;
    }
  } catch (err) {
    e.set({ error: message(err) });
    throw err;
  } finally {
    if (resume) {
      e.resumeDraw();
      resume();
    }
    e.set({ busy: false, placing: null });
    void e.flush().catch(() => {});
    e.idle();
  }
}
export const mergeLayers = (doc: PsdDocument, body: PsdMerge) =>
  command(
    doc,
    async (e) => {
      if (e.doc.soloLayerId) e.change({ soloLayerId: null });
      e.install(
        await api('mergePsdLayers', { params: params(doc), body: { ...body, ...e.expected(), state: e.doc.state! } }),
      );
    },
    true,
  );
export const organizeLayers = (doc: PsdDocument, body: PsdOrganize) =>
  command(
    doc,
    async (e) => {
      // Solo and mask previews are transient; never persist them into an organized tree.
      e.install(await api('organizePsdLayers', { params: params(doc), body: { ...body, ...e.expected() } }));
    },
    true,
  );
export const resetDocument = (doc: PsdDocument) =>
  command(
    doc,
    async (e) => {
      e.install(await api('resetPsd', { params: params(doc), body: e.expected() }));
    },
    true,
  );
export function materializeCurrent(doc: PsdDocument) {
  return command(doc, async (e) => {
    const d = e.doc,
      scene = useSpace.getState().scene,
      t = scene?.items.find((t) => t.id === d.itemId);
    if (scene && t) {
      let x = bounds(t).x + bounds(t).w + 24;
      for (const b of scene.items
        .filter((t) => t.kind !== 'stroke')
        .map(bounds)
        .sort((a, b) => a.x - b.x))
        if (b.x < x + t.w && b.x + b.w > x && b.y < t.y + t.h && b.y + b.h > t.y) x = b.x + b.w + 24;
      e.set({ placing: { x, y: t.y, image: d.maskPreviewLayerId ? null : d.canvas } });
    }
    const result = await api('materializePsd', {
      params: params(d),
      body: { mode: 'canvas', ...e.expected(), state: exportState(d) },
    });
    applyItems(result.items);
    return result.items;
  });
}
export const materializeComps = (doc: PsdDocument, compIds?: string[]) =>
  command(doc, async (e) => {
    const result = await api('materializePsd', {
      params: params(doc),
      body: { mode: 'tile-comps', ...e.expected(), comp_ids: compIds, state: e.doc.state! },
    });
    applyItems(result.items);
    return result.items;
  });
export const downloadCurrentPng = (doc: PsdDocument) =>
  command(doc, async (e) => {
    const bytes = await api('exportPsdPng', {
      params: params(doc),
      body: { ...e.expected(), state: exportState(e.doc) },
    });
    const url = URL.createObjectURL(new Blob([new Uint8Array(bytes)], { type: 'image/png' }));
    try {
      const a = document.createElement('a'),
        t = useSpace.getState().scene?.items.find((t) => t.id === doc.itemId);
      a.download = `${t ? titleOf(t) : 'PSD'} · 目前組合.png`;
      a.href = url;
      a.click();
    } finally {
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    }
  });
