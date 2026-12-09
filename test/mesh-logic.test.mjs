// Pure-logic tests for the voxel meshing (no GL needed).
import ChunkModel from "../src/models/ChunkModel.js";
import Chunk from "../src/Chunk.js";
import spiral2D from "../src/math/spiral2D.js";

const results = [];
const check = (name, ok, detail) => results.push({ name, ok: !!ok, detail });

const S = 16;

// Two chunks side by side along x, with an optional world for fallback lookups.
function makePair() {
  const left = new Chunk(S, S, S, 0, 0, 0);
  const right = new Chunk(S, S, S, 1, 0, 0);
  const world = {
    generation: 1,
    getChunk(wx, wy, wz) {
      if (wy !== 0) return null;
      const cx = Math.floor(wx / S);
      const cz = Math.floor(wz / S);
      if (cz !== 0) return null;
      if (cx === 0) return { chunk: left };
      if (cx === 1) return { chunk: right };
      return null;
    }
  };
  return { left, right, world };
}

function neighbourTable(centre, map) {
  // map: { "dx,dy,dz": chunk } relative offsets
  const out = new Array(27).fill(null);
  for (const [key, c] of Object.entries(map)) {
    const [dx, dy, dz] = key.split(',').map(Number);
    out[(dz + 1) * 9 + (dy + 1) * 3 + (dx + 1)] = c;
  }
  return out;
}

// Build a mesh from a chunk using the same builder as production. Returns the
// output arrays padded to the used length.
function build(chunk, getCell, out) {
  out = out || {
    verts: new Float32Array(4096 * 3),
    normals: new Float32Array(4096 * 3),
    uvs: new Float32Array(4096 * 2),
    faces: new Float32Array(4096 * 2),
    ao: new Float32Array(4096),
    indices: new Uint32Array(4096 * 6),
    quadCount: 0,
    vertCount: 0
  };
  out.quadCount = 0;
  out.vertCount = 0;
  ChunkModel.buildMesh(chunk, getCell, out);
  return {
    quadCount: out.quadCount,
    vertCount: out.vertCount,
    verts: out.verts.subarray(0, out.vertCount * 3),
    faces: out.faces.subarray(0, out.vertCount * 2),
    ao: out.ao.subarray(0, out.vertCount),
    indices: out.indices.subarray(0, out.quadCount * 6)
  };
}

function makeGetCell(chunk, neighbours, world) {
  return (lx, ly, lz) => {
    if (lx >= 0 && lx < chunk.x && ly >= 0 && ly < chunk.y && lz >= 0 && lz < chunk.z) {
      return chunk.cells[lx + lz * chunk.x + ly * chunk.x * chunk.z] || 0;
    }
    let ox = 0, oy = 0, oz = 0, x = lx, y = ly, z = lz;
    if (lx < 0) { x += chunk.x; ox = -1; } else if (lx >= chunk.x) { x -= chunk.x; ox = 1; }
    if (ly < 0) { y += chunk.y; oy = -1; } else if (ly >= chunk.y) { y -= chunk.y; oy = 1; }
    if (lz < 0) { z += chunk.z; oz = -1; } else if (lz >= chunk.z) { z -= chunk.z; oz = 1; }
    let src = null;
    if (neighbours) src = neighbours[(oz + 1) * 9 + (oy + 1) * 3 + (ox + 1)];
    else if (world) src = (world.getChunk(chunk.xo + x + ox * chunk.x, chunk.yo + y + oy * chunk.y, chunk.zo + z + oz * chunk.z) || {}).chunk || null;
    if (!src) return 0;
    return src.cells[x + z * chunk.x + y * chunk.x * chunk.z] || 0;
  };
}

// --- spiral coverage
for (const r of [1, 2, 3, 4, 5]) {
  const path = spiral2D(r);
  const seen = new Set(path.map(p => p.join(',')));
  check(`spiral(${r}) covers the full square`, path.length === (2 * r + 1) ** 2 && seen.size === path.length,
    { len: path.length, unique: seen.size });
}

// --- face culling across a chunk seam
{
  const { left, right } = makePair();
  left.set(S - 1, 5, 5, 3);
  right.set(0, 5, 5, 3);
  const nbr = neighbourTable(left, { '1,0,0': right });
  const aware = build(left, makeGetCell(left, nbr));
  const local = build(left, makeGetCell(left, null));
  check('seam face drawn when neighbour treated as air', local.quadCount === 6, local.quadCount);
  check('seam face culled when neighbour is solid', aware.quadCount === 5, aware.quadCount);
}

// --- AO sees occluders across the chunk seam
{
  const { left, right } = makePair();
  left.set(S - 1, 5, 5, 3);
  right.set(0, 4, 5, 3);
  right.set(0, 6, 5, 3);
  const nbr = neighbourTable(left, { '1,0,0': right });
  const aware = build(left, makeGetCell(left, nbr));
  const local = build(left, makeGetCell(left, null));
  const min = a => Math.min.apply(null, a);
  check('AO crosses the seam (aware darker than blind control)', min(aware.ao) < min(local.ao) || (aware.ao.length < local.ao.length),
    { aware: min(aware.ao), local: min(local.ao) });
  check('AO blind build stays fully lit', min(local.ao) === 1, min(local.ao));
}

// --- outside the world grid resolves to air, so edge faces are drawn
{
  const { left } = makePair();
  left.set(0, 5, 0, 2);
  const m = build(left, makeGetCell(left, null, { getChunk: () => null, generation: 1 }));
  check('outside the grid is air (all 6 faces of an isolated edge block drawn)', m.quadCount === 6, m.quadCount);
}

// --- vertex/index/AO buffer sizes agree and vertices are integral
{
  const { left } = makePair();
  left.set(3, 3, 3, 2);
  const m = build(left, makeGetCell(left, null));
  check('vertices are integral', Array.from(m.verts).every(v => Math.abs(v - Math.round(v)) < 1e-9));
  check('indices in range', Array.from(m.indices).every(i => i >= 0 && i < m.vertCount));
  check('AO length matches vertex count', m.ao.length === m.vertCount, m.ao.length);
  check('sprite length matches vertex count', m.faces.length / 2 === m.vertCount, m.faces.length / 2);
  check('index count is 6 per quad', m.indices.length === m.quadCount * 6);
}

// --- a dense chunk must stay under 16-bit limits for typical terrain
{
  const { left } = makePair();
  for (let y = 0; y < 16; y++) for (let z = 0; z < 16; z++) for (let x = 0; x < 16; x++) {
    if (y < 8) left.set(x, y, z, 2);
  }
  const m = build(left, makeGetCell(left, null));
  check('typical dense chunk fits 16-bit indices', m.vertCount <= 65535, m.vertCount);
}

// --- builder tolerates a fully solid chunk (no faces) and a fully empty one
{
  const { left } = makePair();
  const m = build(left, makeGetCell(left, null));
  check('empty chunk produces an empty mesh', m.quadCount === 0 && m.vertCount === 0);
  for (let y = 0; y < 16; y++) for (let z = 0; z < 16; z++) for (let x = 0; x < 16; x++) left.set(x, y, z, 2);
  // Fully solid implies all interior faces culled; only the 6*16*16 shell remains.
  const s = build(left, makeGetCell(left, null));
  check('solid chunk only keeps its shell', s.quadCount === 6 * 16 * 16, s.quadCount);
}

// --- repeated builds reuse one scratch buffer set (no unbounded growth)
{
  const { left, right } = makePair();
  const out = {
    verts: new Float32Array(4096 * 3), normals: new Float32Array(4096 * 3),
    uvs: new Float32Array(4096 * 2), faces: new Float32Array(4096 * 2),
    ao: new Float32Array(4096), indices: new Uint32Array(4096 * 6),
    quadCount: 0, vertCount: 0
  };
  left.set(1, 1, 1, 2);
  const sizes = [];
  for (let i = 0; i < 50; i++) {
    const m = build(left, makeGetCell(left, neighbourTable(left, { '1,0,0': right })), out);
    sizes.push(m.vertCount);
  }
  check('repeated mesh builds are deterministic', new Set(sizes).size === 1, sizes[0]);
}

const failed = results.filter(r => !r.ok);
console.log(results.map(r => `${r.ok ? 'PASS' : 'FAIL'} ${r.name}${r.detail !== undefined ? ' :: ' + JSON.stringify(r.detail) : ''}`).join('\n'));
console.log(`\n${results.length - failed.length}/${results.length} passed`);
process.exitCode = failed.length ? 1 : 0;
