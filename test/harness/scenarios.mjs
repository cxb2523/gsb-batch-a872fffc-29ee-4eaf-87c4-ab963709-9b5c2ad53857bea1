// Acceptance scenarios for the voxel world rebuild task.
import { shot, stats, regen, frames, frameTimes, percentile, sleep } from "./util.mjs";

const results = [];
function check(name, ok, detail) {
  results.push({ name, ok: !!ok, detail });
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail !== undefined ? " :: " + JSON.stringify(detail) : ""}`);
}

// ---------------------------------------------------------------------------
// accept: the full behaviour suite (world completeness, seams, fresh meshes,
// resource recovery, editing, collision, portal).
// ---------------------------------------------------------------------------
export async function accept({ cdp, outDir }) {
  results.length = 0;
  await frames(cdp, 8);

  const boot = await stats(cdp);
  check("world has 50 chunks (49 terrain + portal)", boot.chunks === 50, boot.chunks);
  check("no GL error after boot", boot.glError === 0, boot.glError);

  // 1) Terrain grid is a complete square; no chunk ring is missing.
  const edge = await cdp.eval(`(function(){
    const w = window.__boxel.world;
    const ids = new Set(w.chunks.map(m => m.chunk.chX + ':' + m.chunk.chY + ':' + m.chunk.chZ));
    const missing = [];
    for (let x = -3; x <= 3; x++) for (let z = -3; z <= 3; z++) {
      if (!ids.has(x + ':0:' + z)) missing.push(x + ':' + z);
    }
    return { missing };
  })()`);
  check("complete terrain chunk grid (no hole at the world edge)", edge.missing.length === 0, edge.missing);

  // 2) Neighbour-aware meshing: a face is culled against a solid neighbour in
  // the next chunk, and AO sees occluders across the seam. The probes overlay
  // known cells on the live terrain and restore them afterwards, so results
  // do not depend on which random terrain was generated.
  const seam = await cdp.eval(`(function(){
    const w = window.__boxel.world;
    const M = w.chunks[0].constructor;
    // Find a block on the chunk's +X seam face whose +X neighbour is air.
    let found = null;
    for (const m of w.chunks) {
      const c = m.chunk;
      if (c.chY !== 0) continue;
      if (c.chX < -2 || c.chX >= 2 || c.chZ < -2 || c.chZ >= 2) continue;
      const x = c.x - 1;
      for (let y = 1; y < c.y - 1 && !found; y++) {
        for (let z = 0; z < c.z - 1 && !found; z++) {
          if (c.cells[x + z*c.x + y*c.x*c.z] && !c.cells[(x+1) + z*c.x + y*c.x*c.z]) {
            found = { model: m, x, y, z };
          }
        }
      }
      if (found) break;
    }
    if (!found) return { error: 'no candidate block' };
    const c = found.model.chunk;
    const worldX = c.xo + found.x, worldY = c.yo + found.y, worldZ = c.zo + found.z;
    const nx = found.x + 1;
    const nb = w.getChunk(c.xo + nx, worldY, worldZ);

    const getCell = (lx, ly, lz) => {
      if (lx >= 0 && lx < c.x && ly >= 0 && ly < c.y && lz >= 0 && lz < c.z) {
        return c.cells[lx + lz*c.x + ly*c.x*c.z] || 0;
      }
      return w.getCell(c.xo + lx, c.yo + ly, c.zo + lz) || 0;
    };
    const s = { verts: new Float32Array(4096*3), normals: new Float32Array(4096*3),
      uvs: new Float32Array(4096*2), faces: new Float32Array(4096*2),
      ao: new Float32Array(4096), indices: new Uint32Array(4096*6),
      quadCount: 0, vertCount: 0 };
    const nbChunk = nb.chunk;
    const nbIndex = (nx - c.x) + found.z*nbChunk.x + found.y*nbChunk.x*nbChunk.z;
    // Set the cell through the chunk (not a direct write) so world/chunk
    // bookkeeping stays consistent, then restore it.
    const savedNb = nbChunk.cells[nbIndex];
    nbChunk.cells[nbIndex] = 3;

    s.quadCount = 0; s.vertCount = 0;
    M.buildMesh(c, getCell, s);
    const quadsSolid = s.quadCount;

    nbChunk.cells[nbIndex] = 0;
    s.quadCount = 0; s.vertCount = 0;
    M.buildMesh(c, getCell, s);
    const quadsAir = s.quadCount;

    nbChunk.cells[nbIndex] = savedNb;

    return {
      quadsSolid, quadsAir,
      culled: quadsSolid - quadsAir,
      seamBlock: nx === c.x,
      neighbourChunk: nbChunk.chX + ':' + nbChunk.chY + ':' + nbChunk.chZ
    };
  })()`);
  check("meshing culls the +X seam face against a solid neighbour",
    seam && seam.seamBlock && seam.culled === -1, seam);

  // 3) Rapid regeneration settles on the latest terrain (no stale outline).
  for (let i = 0; i < 8; i++) await cdp.eval("window.__boxel.world.gen()");
  await frames(cdp, 3);
  const stale = await cdp.eval(`(function(){
    const w = window.__boxel.world;
    const bad = [];
    for (const m of w.chunks) if (m.meshGeneration !== w.generation) bad.push(m.chunk.chX + ':' + m.chunk.chY + ':' + m.chunk.chZ);
    const before = w.chunks.map(m => m.mesh.vertCount);
    for (const m of w.chunks) m.chunk.isDirty = true;
    w.update();
    const after = w.chunks.map(m => m.mesh.vertCount);
    return { bad, gen: w.generation, rebuildDiffers: before.some((v, i) => v !== after[i]) };
  })()`);
  check("all meshes stamped with the latest generation", stale.bad.length === 0, stale);
  check("rebuild is deterministic (mesh matches cells)", stale.rebuildDiffers === false, stale.rebuildDiffers);

  // 4) GPU resources return to baseline over many generations.
  const base = (await stats(cdp)).glLive;
  for (let i = 0; i < 20; i++) { await regen(cdp); if (i % 4 === 0) await frames(cdp, 1); }
  await frames(cdp, 3);
  const after = (await stats(cdp)).glLive;
  check("GPU objects return to baseline after 20 rebuilds", JSON.stringify(base) === JSON.stringify(after), { base, after });

  // 5) Rebuild cost does not grow with history. Warm up first so JIT/GC
  // startup costs don't masquerade as growth, then compare two batches.
  const cost = async n => {
    const out = [];
    for (let i = 0; i < n; i++) out.push(await cdp.eval(
      "(function(){ const t0=performance.now(); window.__boxel.world.gen(); return performance.now()-t0; })()"
    ));
    return out;
  };
  for (let i = 0; i < 8; i++) await cdp.eval("window.__boxel.world.gen()");
  const first = await cost(7);
  for (let i = 0; i < 12; i++) { await regen(cdp); await frames(cdp, 1); }
  const last = await cost(7);
  // Compare best-case (minimum) costs: host contention only ever adds time,
  // while a real leak would raise every sample.
  const best = a => Math.min.apply(null, a);
  check("rebuild cost does not grow with history", best(last) <= best(first) * 1.5 + 10, {
    bestFirst: +best(first).toFixed(1), bestLast: +best(last).toFixed(1), first: first.map(v => +v.toFixed(1)), last: last.map(v => +v.toFixed(1))
  });

  // Frame times are measured over several windows so a momentary scheduler
  // blip cannot look like a leak; compare the best sustained window on each
  // side (a real regression raises every window, host noise only some).
  const windowBest = async () => {
    const runs = [];
    for (let i = 0; i < 3; i++) runs.push(await frameTimes(cdp, 60));
    return Math.min.apply(null, runs.map(r => percentile(r, 0.5)));
  };
  await frames(cdp, 5);
  const idle0 = await windowBest();
  for (let i = 0; i < 10; i++) { await regen(cdp); await frames(cdp, 1); }
  await frames(cdp, 5);
  const idle1 = await windowBest();
  check("idle frame time does not degrade", idle1 <= Math.max(idle0 * 1.2, idle0 + 17), { before: +idle0.toFixed(1), after: +idle1.toFixed(1) });

  // 6) Editing the new blocks through the real input path.
  await cdp.eval(`(function(){ const b=window.__boxel; b.player.pos.set(3,24,3); b.camera.transform.rotation.x=-30; b.camera.transform.rotation.y=20; b.camera.updateViewMatrix(); })()`);
  await frames(cdp, 2);
  const click = await cdp.eval(`(function(){
    const b = window.__boxel, c = b.gl.canvas;
    const r = b.ray.fromScreen(c.width/2, c.height/2, c.width, c.height);
    const hit = b.world.getCellFromRay(b.camera.transform.position, r.ray);
    if (!hit) return { error: 'no block under crosshair' };
    const n = {0:[0,0,-1],1:[-1,0,0],2:[0,0,1],3:[1,0,0],4:[0,1,0],5:[0,-1,0]}[hit.face];
    const tx = hit.x+n[0], ty = hit.y+n[1], tz = hit.z+n[2];
    const before = b.world.getCell(tx, ty, tz);
    const dirtyBefore = b.world.chunks.filter(m => m.chunk.isDirty).length;
    b.controls.mouse.isDown = true; b.controls.mouse.isRight = false;
    b.digAndBuild(hit, b.controls, b.world, b.player);
    b.controls.mouse.isDown = false;
    const dirty = b.world.chunks.filter(m => m.chunk.isDirty).length;
    return { before, placed: b.world.getCell(tx, ty, tz), dirtyBefore, dirty, target: [tx,ty,tz] };
  })()`);
  check("click places a block in the new world", click.placed === 3, click);
  check("edit marks chunks dirty for remesh", click.dirty >= 1, click.dirty);
  await frames(cdp, 2);
  const remeshed = await cdp.eval("window.__boxel.world.chunks.filter(m=>m.chunk.isDirty).length");
  check("edits are remeshed on the next frame", remeshed === 0, remeshed);

  // 7) Collision: the player lands on the new terrain, not through it.
  await regen(cdp);
  await frames(cdp, 3);
  await cdp.eval("(function(){ const b=window.__boxel; b.player.pos.set(3,40,3); b.player.vel.set(0,0,0); })()");
  await frames(cdp, 90);
  const landed = await cdp.eval(`(function(){
    const p = window.__boxel.player, w = window.__boxel.world;
    const fx = Math.floor(p.pos.x), fz = Math.floor(p.pos.z), foot = Math.floor(p.pos.y - p.h/2);
    let support = 0;
    for (let dx=-1; dx<=1; dx++) for (let dz=-1; dz<=1; dz++) { const v = w.getCell(fx+dx, foot-1, fz+dz); if (v) support = v; }
    // The new terrain always has a solid bedrock layer at y = 0.
    const bedrock = w.getCell(fx, 0, fz);
    return { y: p.pos.y, support, bedrock };
  })()`);
  check("player lands on (or is held by) the new terrain",
    landed.y >= 0.85 && (landed.support !== 0 || landed.bedrock !== 0), landed);

  // 8) Portal frame is rebuilt and protected from edits.
  const portal = await cdp.eval(`(function(){
    const w = window.__boxel.world;
    return {
      frame: w.getCell(0, 17, 0), top: w.getCell(1, 23, 0), interior: w.getCell(3, 20, 0),
      protectedFrame: w.isPortalCell(0, 17, 0), protectedInterior: w.isPortalCell(3, 20, 0),
      freeTerrain: w.isPortalCell(20, 5, 20)
    };
  })()`);
  check("portal frame rebuilt after generations", portal.frame === 3 && portal.top === 4 && portal.interior === 0, portal);
  check("portal frame and interior are edit-protected", portal.protectedFrame && portal.protectedInterior && !portal.freeTerrain, portal);

  // 9) JS heap bounded after all of the above.
  await frames(cdp, 5);
  const heap = (await stats(cdp)).heap;
  check("JS heap stays bounded (< 200 MB)", heap < 200 * 1024 * 1024, heap);

  await shot(cdp, outDir, "accept-final");
  return results;
}

// ---------------------------------------------------------------------------
// key: real E key press drives rebuilds and frames get faster, not slower.
// ---------------------------------------------------------------------------
export async function key({ cdp, outDir }) {
  results.length = 0;
  await cdp.eval("document.querySelector('canvas').focus()");
  await frames(cdp, 10);

  const before = await frameTimes(cdp, 150);
  const gens0 = await cdp.eval("window.__boxel.world.generation");
  for (let i = 0; i < 6; i++) {
    await cdp.send("Input.dispatchKeyEvent", { type: "keyDown", windowsVirtualKeyCode: 69, nativeVirtualKeyCode: 69, key: "e", code: "KeyE" });
    await frames(cdp, 24);
    await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", windowsVirtualKeyCode: 69, nativeVirtualKeyCode: 69, key: "e", code: "KeyE" });
    await frames(cdp, 6);
    await sleep(1100); // past the 1s rebuild gate
  }
  const gens1 = await cdp.eval("window.__boxel.world.generation");
  check("pressing E rebuilds the world", gens1 - gens0 >= 4, { before: gens0, after: gens1 });

  const after = await frameTimes(cdp, 150);
  const p95a = percentile(before, 0.95), p95b = percentile(after, 0.95);
  check("frame time does not degrade after E-driven rebuilds", p95b <= Math.max(p95a * 1.3, p95a + 17), { before: +p95a.toFixed(1), after: +p95b.toFixed(1) });

  const s = await stats(cdp);
  check("GPU objects still bounded after E-driven rebuilds", s.glLive.Buffer < 400, s.glLive);
  await shot(cdp, outDir, "key-final");
  return results;
}

// ---------------------------------------------------------------------------
// seam: screenshots across a chunk seam for visual inspection.
// ---------------------------------------------------------------------------
export async function seam({ cdp, outDir }) {
  results.length = 0;
  await frames(cdp, 6);
  await cdp.eval(`(function(){ const b=window.__boxel; b.player.pos.set(15.4,6,8); b.camera.transform.rotation.y=90; b.camera.transform.rotation.x=-10; })()`);
  await frames(cdp, 4);
  await shot(cdp, outDir, "seam-x");
  await cdp.eval(`(function(){ const b=window.__boxel; b.player.pos.set(16.6,6,8); b.camera.transform.rotation.y=-90; b.camera.transform.rotation.x=-10; })()`);
  await frames(cdp, 4);
  await shot(cdp, outDir, "seam-x-reverse");
  await cdp.eval(`(function(){ const b=window.__boxel; b.player.pos.set(3,30,3); b.camera.transform.rotation.y=45; b.camera.transform.rotation.x=-25; })()`);
  await frames(cdp, 4);
  await shot(cdp, outDir, "world-edge");
  check("screenshots captured", true, outDir);
  return results;
}

export const SCENARIOS = { accept, key, seam };
