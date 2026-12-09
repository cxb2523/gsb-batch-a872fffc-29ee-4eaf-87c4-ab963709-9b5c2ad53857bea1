import type { PsdLayerNode, PsdManifest, PsdViewState } from '@sakkan/shared';

// Replay only differences between the last acknowledged document and the local editor.
// Array entries (user comps) have stable IDs; unrelated remote additions survive local edits.
function object(x: unknown): x is Record<string, unknown> {
  return !!x && typeof x === 'object' && !Array.isArray(x);
}
function rebase(base: unknown, local: unknown, remote: unknown): unknown {
  if (local === base || JSON.stringify(local) === JSON.stringify(base)) return remote;
  if (Array.isArray(local) && Array.isArray(base) && Array.isArray(remote)) {
    const index = (rows: { id: string }[]) => Object.fromEntries(rows.map((row) => [row.id, row]));
    const before = index(base),
      wanted = index(local),
      current = index(remote);
    // A deleted comp cannot be reconstructed from a later local rename alone.
    for (const id of Object.keys(before)) if (!(id in current)) delete wanted[id];
    return Object.values(rebase(before, wanted, current) as Record<string, unknown>);
  }
  if (object(local) && (base === undefined || object(base))) {
    const before = base ?? {},
      after = object(remote) ? remote : {},
      out = { ...after };
    for (const k of new Set([...Object.keys(before), ...Object.keys(local)])) {
      const value = rebase(before[k], local[k], after[k]);
      if (value === undefined) delete out[k];
      else out[k] = value;
    }
    return out;
  }
  return local;
}
export function pendingState(base: PsdViewState, local: PsdViewState, remote: PsdViewState, manifest: PsdManifest) {
  if (base === local) return remote;
  const next = rebase(base, local, remote) as PsdViewState;
  if (next === remote) return remote;
  const ids = new Set<string>();
  function visit(layers: PsdLayerNode[]) {
    for (const l of layers) {
      ids.add(l.id);
      if (l.children) visit(l.children);
    }
  }
  visit(manifest.layers);
  function prune<T>(obj: Record<string, T>) {
    return Object.fromEntries(Object.entries(obj).filter(([id]) => ids.has(id)));
  }
  // A local reset removes the layer fields it knew about, not fields that a
  // different editor added on the same layer while the reset was pending.
  for (const id of Object.keys(base.overrides))
    if (!local.overrides[id] && remote.overrides[id]) {
      const fields = rebase(base.overrides[id], {}, remote.overrides[id]) as PsdViewState['overrides'][string];
      if (Object.keys(fields).length) next.overrides[id] = fields;
    }
  next.overrides = prune(next.overrides);
  next.radioGroups = prune(next.radioGroups);
  next.userComps = next.userComps.map((c) => ({ ...c, layerOverrides: prune(c.layerOverrides) }));
  if (![...manifest.layerComps, ...next.userComps].some((c) => c.id === next.activeCompId)) next.activeCompId = null;
  return JSON.stringify(next) === JSON.stringify(remote) ? remote : next;
}
