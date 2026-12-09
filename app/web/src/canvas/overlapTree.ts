import { useEffect, useMemo, useRef, useState, type MouseEvent, type PointerEvent } from 'react';
import { api } from '../api/client';
import { applyItems, patch, run, select, useSpace } from '../api/workspace';
import { between, titleOf, type RequestOf } from '@sakkan/shared';
import { byZ, opacityOf, type Tile } from './geometry';
import { normalizedBlend, blendOf, type BlendMode, type Cluster } from './overlapLayers';

export type CanvasLayerGroup = {
  id: string;
  name: string;
  radio?: boolean;
  hidden?: boolean;
  blend_mode?: 'pass through' | BlendMode;
  opacity?: number;
};
export type Folder = { key: string; group: CanvasLayerGroup; members: Tile[] };
export type Entry = Tile | Folder;
export const keyOf = (r: Entry) => ('members' in r ? r.key : r.id);
export const ownHidden = (r: Entry) => ('members' in r ? !!r.group.hidden : r.hidden);
const memberIds = (r: Entry) => ('members' in r ? r.members.map((t) => t.id) : [r.id]);
export function useRows(rows: Entry[], selectedIds: readonly string[]) {
  const epoch = useSpace((s) => s.selectionEpoch);
  const canvas = useMemo(() => {
    const focus = selectedIds.at(-1) ?? null;
    return { source: JSON.stringify([epoch, ...selectedIds]), ids: [...selectedIds], focus, anchor: focus };
  }, [selectedIds, epoch]);
  const [s, set] = useState(canvas);
  // Local row picks survive scene updates and equivalent canvas selections.
  if (s.source !== canvas.source) set(canvas);
  function only(r: Entry) {
    const id = keyOf(r);
    set({ ...s, ids: memberIds(r), focus: id, anchor: id });
  }
  function pick(e: MouseEvent, r: Entry) {
    const add = e.ctrlKey || e.metaKey,
      id = keyOf(r);
    const i = rows.findIndex((t) => keyOf(t) === s.anchor),
      j = rows.indexOf(r);
    if (e.shiftKey && i >= 0) {
      const ids = rows.slice(Math.min(i, j), Math.max(i, j) + 1).flatMap(memberIds);
      set({ ...s, focus: id, ids: [...new Set([...(add ? s.ids : []), ...ids])] });
    } else if (add) {
      const members = memberIds(r),
        chosen = new Set(s.ids),
        remove = members.every((v) => chosen.has(v));
      for (const v of members) {
        if (remove) chosen.delete(v);
        else chosen.add(v);
      }
      const ids = [...chosen];
      set({ ...s, ids, focus: remove ? (ids.at(-1) ?? null) : id, anchor: id });
    } else {
      only(r);
      if (!('members' in r)) select(id);
    }
  }
  return { ...s, only, pick };
}
export function useEyes(rows: Entry[], toggle: (r: Entry, h: boolean) => void, solo: (id: string) => void) {
  const gesture = useRef<{ id: number; hidden: boolean; last: number; seen: Set<string> } | null>(null);
  useEffect(() => {
    const end = () => {
      gesture.current = null;
    };
    const ac = new AbortController();
    for (const ev of ['pointerup', 'pointercancel', 'blur'])
      window.addEventListener(ev, end, { capture: true, signal: ac.signal });
    return () => ac.abort();
  }, []);
  return {
    down(e: PointerEvent<HTMLButtonElement>, i: number) {
      if (e.button !== 0 || !e.isPrimary) return;
      e.preventDefault();
      e.stopPropagation();
      if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId);
      const r = rows[i];
      if (e.altKey) {
        solo(keyOf(r));
        return;
      }
      const hidden = !ownHidden(r);
      gesture.current = { id: e.pointerId, hidden, last: i, seen: new Set([keyOf(r)]) };
      toggle(r, hidden);
    },
    enter(e: PointerEvent, i: number) {
      const g = gesture.current;
      if (g?.id !== e.pointerId || !(e.buttons & 1)) return;
      const crossed = rows.slice(Math.min(g.last, i), Math.max(g.last, i) + 1);
      for (const r of i < g.last ? crossed.reverse() : crossed)
        if (!g.seen.has(keyOf(r))) {
          g.seen.add(keyOf(r));
          toggle(r, g.hidden);
        }
      g.last = i;
    },
  };
}
export type Fields = Omit<RequestOf<'patchItem'>['body'], 'rev'>;
const record = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
export function groupOf(t: Tile): CanvasLayerGroup | undefined {
  const g = t.data_json.layer_group;
  if (!record(g) || typeof g.id !== 'string' || !g.id) return;
  return {
    id: g.id,
    name: typeof g.name === 'string' ? g.name : '群組',
    radio: g.radio === true,
    hidden: g.hidden === true,
    blend_mode: normalizedBlend(g.blend_mode) ?? 'pass through',
    opacity: typeof g.opacity === 'number' ? Math.min(1, Math.max(0, g.opacity)) : 1,
  };
}
export function layerTree(layers: Tile[]) {
  const roots: (Tile | Folder)[] = [],
    folders: Folder[] = [],
    parent = new Map<string, Folder>(),
    lower = new Map<string, Entry>(),
    clips = new Map<string, Tile[]>();
  let last: Folder | undefined;
  for (const t of layers) {
    const g = groupOf(t);
    if (!g) {
      last = undefined;
      roots.push(t);
      continue;
    }
    if (!last || last.group.id !== g.id) {
      last = { key: `folder:${t.id}`, group: g, members: [] };
      folders.push(last);
      roots.push(last);
    }
    last.members.push(t);
    parent.set(t.id, last);
  }
  function siblings(nodes: (Tile | Folder)[]) {
    let base: Entry | undefined, prev: Entry | undefined;
    for (const n of nodes) {
      if ('members' in n) {
        siblings(n.members);
        base = prev = n;
        continue;
      }
      if (prev) lower.set(n.id, prev);
      if (n.data_json.clipping === true && base) {
        const key = keyOf(base);
        const list = clips.get(key) ?? [];
        list.push(n);
        clips.set(key, list);
      } else base = n.data_json.clipping === true ? undefined : n;
      prev = n;
    }
  }
  siblings(roots);
  return { roots, folders, parent, lower, clips };
}
export function withGroup(t: Tile, g?: CanvasLayerGroup): Fields {
  const data_json = { ...t.data_json };
  if (g) data_json.layer_group = g;
  else delete data_json.layer_group;
  return { data_json };
}
// Move only the selected rows, retaining their relative order and the highest selected paint slot.
export function contiguous(all: Tile[], members: Tile[]) {
  const keys = new Map<string, string>(),
    ids = new Set(members.map((t) => t.id));
  const rows = [...all].sort(byZ),
    end = rows.findIndex((t) => t.id === members.at(-1)?.id);
  let start = end;
  while (start > 0 && ids.has(rows[start - 1].id)) start--;
  if (end - start + 1 === members.length) return keys;
  let low = rows[start - 1]?.z;
  for (const t of members) {
    if (t.id === rows[start].id) break;
    const z = between(low, rows[start].z);
    keys.set(t.id, z);
    low = z;
  }
  return keys;
}
export type Appearance = {
  hidden: boolean;
  opacity: number;
  blend_mode: BlendMode;
  clipping: boolean;
  group_hidden?: boolean;
  group_opacity?: number;
  group_blend_mode?: CanvasLayerGroup['blend_mode'];
};
export type Overrides = Record<string, Appearance>;
export type Comp = { id: string; name: string; overrides: Record<string, Partial<Appearance>> };
export function snapshot(rows: Tile[]): Overrides {
  return Object.fromEntries(
    rows.map((t) => {
      const g = groupOf(t);
      return [
        t.id,
        {
          hidden: t.hidden,
          opacity: opacityOf(t),
          blend_mode: blendOf(t),
          clipping: t.data_json.clipping === true,
          ...(g && {
            group_hidden: !!g.hidden,
            group_opacity: g.opacity ?? 1,
            group_blend_mode: g.blend_mode ?? 'pass through',
          }),
        },
      ];
    }),
  );
}
export function compsOf(t: Tile): Comp[] {
  const comps = t.data_json.layer_comps;
  return Array.isArray(comps)
    ? (comps.filter(
        (c) => record(c) && typeof c.id === 'string' && typeof c.name === 'string' && record(c.overrides),
      ) as Comp[])
    : [];
}
export function original(t: Tile): Appearance {
  const saved = t.data_json.layer_original;
  return record(saved) ? (saved as Appearance) : snapshot([t])[t.id];
}
export function compStates(rows: Tile[], folders: Folder[], c?: Comp) {
  const states = snapshot(rows);
  for (const t of rows) {
    const v = c ? c.overrides[t.id] : original(t);
    states[t.id] = {
      ...states[t.id],
      ...v,
      blend_mode: normalizedBlend(v?.blend_mode) ?? states[t.id].blend_mode,
      ...(v?.group_blend_mode && { group_blend_mode: normalizedBlend(v.group_blend_mode) ?? 'pass through' }),
    };
  }
  // A folder can have been made exclusive AFTER a comp was captured.
  for (const f of folders)
    if (f.group.radio) {
      let found = false;
      for (const t of [...f.members].reverse()) {
        const v = states[t.id];
        if (v && !v.hidden) {
          if (found) states[t.id] = { ...v, hidden: true };
          found = true;
        }
      }
    }
  return states;
}
export function useLayerActions(work: string, cluster: Cluster, bounds: 'base' | 'union', clearSolo: () => void) {
  const pending = useRef<Promise<unknown>>(Promise.resolve()),
    lock = useRef(false),
    [busy, setBusy] = useState(false);
  const live = () => {
    const scene = useSpace.getState().scene;
    if (scene?.work.id !== work) throw Error('已切換作品');
    return scene.items;
  };
  function queue<T>(fn: () => Promise<T>) {
    const next = pending.current.then(fn);
    pending.current = next.catch(() => {});
    return next;
  }
  async function write(t: Tile, fields: (latest: Tile) => Fields | null) {
    const latest = live().find((v) => v.id === t.id);
    if (!latest) throw Error('圖層已移除');
    const body = fields(latest);
    if (!body) return;
    if (latest.locked) throw Error('圖層已鎖定');
    if (!latest.data_json.layer_original)
      body.data_json = { ...(body.data_json ?? latest.data_json), layer_original: original(latest) };
    await patch(work, t.id, { ...body, rev: latest.rev });
  }
  function update(t: Tile, fields: (t: Tile) => Fields | null) {
    return queue(() => write(t, fields));
  }
  function many(members: Tile[], fields: (t: Tile) => Fields | null) {
    if (members.some((t) => t.locked)) return Promise.reject(Error('圖層已鎖定'));
    return queue(async () => {
      for (const t of members) await write(t, fields);
    });
  }
  const tree = layerTree(cluster.layers);
  // Comps belong to the bottom image, not a particular z slot. If an explicit panel
  // reorder changes the base, move its saved comps after the ordered writes finish.
  async function migrateComps() {
    const old = live().find((t) => t.id === cluster.layers[0].id);
    const ids = new Set(cluster.layers.map((t) => t.id));
    const next = live()
      .filter((t) => ids.has(t.id))
      .sort(byZ)[0];
    if (!old || !next || old.id === next.id || !compsOf(old).length) return;
    await write(next, (t) => ({
      data_json: {
        ...t.data_json,
        layer_comps: [...new Map([...compsOf(t), ...compsOf(old)].map((c) => [c.id, c])).values()],
      },
    }));
    await write(old, (t) => {
      const data_json = { ...t.data_json };
      delete data_json.layer_comps;
      return { data_json };
    });
  }
  function folderEdit(f: Folder, change: Partial<CanvasLayerGroup> | null) {
    const top = [...f.members].reverse().find((t) => !t.hidden);
    return many(f.members, (t) => ({
      ...withGroup(t, change ? { ...(groupOf(t) ?? f.group), ...change } : undefined),
      ...(change?.radio && t.id !== top?.id && { hidden: true }),
    }));
  }
  function createFolder(ids: string[], radio: boolean) {
    const members = cluster.layers.filter((t) => ids.includes(t.id)),
      top = [...members].reverse().find((t) => !t.hidden);
    let n = 1;
    while (tree.folders.some((f) => f.group.name === `群組 ${n}`)) n++;
    const group: CanvasLayerGroup = {
      id: crypto.randomUUID(),
      name: `群組 ${n}`,
      radio,
      blend_mode: 'pass through',
      opacity: 1,
    };
    const order = contiguous(live(), members);
    return many(members, (t) => ({
      ...withGroup(t, group),
      ...(order.has(t.id) && { z: order.get(t.id) }),
      ...(radio && t.id !== top?.id && { hidden: true }),
    })).then(() => queue(migrateComps));
  }
  function hide(t: Tile, hidden: boolean) {
    clearSolo();
    const f = tree.parent.get(t.id);
    const members = !hidden && f?.group.radio ? f.members : [t];
    run(() =>
      many(members, (v) => {
        const h = v.id === t.id ? hidden : true;
        return v.hidden === h ? null : { hidden: h };
      }),
    );
  }
  function reorder(t: Tile, target: Tile, to?: Folder) {
    const from = tree.parent.get(t.id),
      leaving = !!to && from?.key === to.key;
    if ((t.id === target.id && !leaving) || t.locked) return;
    const f = leaving ? undefined : (to ?? tree.parent.get(target.id));
    const all = live()
        .filter((v) => v.id !== t.id)
        .sort(byZ),
      at = all.findIndex((v) => v.id === target.id);
    if (at < 0 && !leaving) return;
    const i = at + (to || byZ(t, target) < 0 ? 1 : 0),
      z = at < 0 ? t.z : between(all[i - 1]?.z, all[i]?.z);
    const moved = f?.key !== tree.parent.get(t.id)?.key;
    run(() =>
      update(t, (v) => ({
        ...withGroup(v, f?.group),
        z,
        ...(moved && {
          data_json: { ...withGroup(v, f?.group).data_json, clipping: false },
          ...(f?.group.radio && f.members.some((x) => !x.hidden) && { hidden: true }),
        }),
      })).then(() => queue(migrateComps)),
    );
  }
  const base = cluster.layers[0];
  function saveComps(fn: (cs: Comp[]) => Comp[]) {
    return update(base, (t) => ({ data_json: { ...t.data_json, layer_comps: fn(compsOf(t)) } }));
  }
  function addComp() {
    return saveComps((cs) => {
      let n = 1;
      while (cs.some((c) => c.name === `組合 ${n}`)) n++;
      const ids = new Set(cluster.layers.map((t) => t.id));
      return [
        ...cs,
        { id: crypto.randomUUID(), name: `組合 ${n}`, overrides: snapshot(live().filter((t) => ids.has(t.id))) },
      ];
    });
  }
  async function applyComp(c?: Comp) {
    clearSolo();
    const states = compStates(cluster.layers, tree.folders, c);
    await many(cluster.layers, (t) => restore(t, states[t.id]));
  }
  async function stack(
    mode: 'flatten' | 'psd',
    sources: Tile[],
    replace = false,
    title?: string,
    overrides?: Overrides,
  ) {
    const r = await api('stackCanvasImages', {
      params: { id: work },
      body: {
        item_ids: sources.map((t) => t.id),
        bounds,
        mode,
        replace,
        ...(title && { title }),
        ...(overrides && { overrides }),
      },
    });
    if (useSpace.getState().scene?.work.id !== work) return;
    applyItems([r.item]);
    if ((mode === 'psd' || replace) && live().some((t) => t.id === r.item.id)) select(r.item.id);
  }
  function job(fn: () => Promise<void>) {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    run(async () => {
      try {
        await pending.current;
        await fn();
      } finally {
        lock.current = false;
        setBusy(false);
      }
    });
  }
  function output(mode: 'flatten' | 'psd' | 'export', sources: Tile[], replace = false) {
    if (sources.length < 2 || sources.length > 64) return;
    job(async () => {
      if (mode !== 'export') return stack(mode, sources, replace);
      const bytes = await api('exportCanvasStack', {
        params: { id: work },
        body: { item_ids: sources.map((t) => t.id), bounds },
      });
      const url = URL.createObjectURL(new Blob([new Uint8Array(bytes)], { type: 'image/png' }));
      try {
        const a = document.createElement('a');
        a.href = url;
        a.download = `${titleOf(base)} · 組合.png`;
        a.click();
      } finally {
        setTimeout(() => URL.revokeObjectURL(url), 1000);
      }
    });
  }
  function tileComps() {
    job(async () => {
      const ids = new Set(cluster.layers.map((t) => t.id));
      const rows = live()
        .filter((t) => ids.has(t.id))
        .sort(byZ);
      const { folders } = layerTree(rows);
      for (const c of compsOf(rows[0])) {
        live(); // Stop creating outputs if the work changed between requests.
        await stack('flatten', rows, false, c.name, compStates(rows, folders, c));
      }
    });
  }
  return {
    busy,
    update,
    many,
    createFolder,
    folderEdit,
    hide,
    reorder,
    saveComps,
    addComp,
    applyComp,
    output,
    tileComps,
    tree,
  };
}
export type LayerActions = ReturnType<typeof useLayerActions>;
export function restore(t: Tile, value: Appearance | undefined): Fields | null {
  if (!value || !record(value)) return null;
  const g = groupOf(t),
    hidden = value.hidden === true,
    clipping = value.clipping === true,
    opacity = typeof value.opacity === 'number' ? Math.min(1, Math.max(0, value.opacity)) : 1,
    blend_mode = normalizedBlend(value.blend_mode) ?? 'normal';
  const group_hidden = value.group_hidden === true,
    group_opacity = value.group_opacity ?? 1,
    group_blend_mode = value.group_blend_mode ?? 'pass through';
  if (
    t.hidden === hidden &&
    opacityOf(t) === opacity &&
    blendOf(t) === blend_mode &&
    (t.data_json.clipping === true) === clipping &&
    (!g || (!!g.hidden === group_hidden && g.opacity === group_opacity && g.blend_mode === group_blend_mode))
  )
    return null;
  return {
    hidden,
    data_json: {
      ...t.data_json,
      opacity,
      blend_mode,
      clipping,
      ...(g && { layer_group: { ...g, hidden: group_hidden, opacity: group_opacity, blend_mode: group_blend_mode } }),
    },
  };
}
