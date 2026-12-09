import Model from "./Model.js";
import Chunk from "../Chunk.js";
import glUtils from "../glUtils.js";

// UV sprite index for each face of each block type.
const BLOCK_UVS = [
  [4, 1, 4, 1, 4, 1, 4, 1, 5, 1, 5, 1],
  [3, 0, 3, 0, 3, 0, 3, 0, 0, 0, 2, 0],
  [0, 1, 0, 1, 0, 1, 0, 1, 0, 1, 0, 1],
  [3, 2, 4, 0, 3, 2, 4, 0, 4, 0, 4, 0]
];

// For every face direction: the two "side" cells and the "corner" cell that
// occlude each of a quad's four vertices. Offsets are relative to the block.
const AO_SAMPLES = [];
AO_SAMPLES[Chunk.NORTH] = [
  [0, -1, -1, 1, 0, -1, 1, -1, -1],
  [0, -1, -1, -1, 0, -1, -1, -1, -1],
  [0, 1, -1, -1, 0, -1, -1, 1, -1],
  [0, 1, -1, 1, 0, -1, 1, 1, -1]
];
AO_SAMPLES[Chunk.EAST] = [
  [-1, -1, 0, -1, 0, -1, -1, -1, -1],
  [-1, -1, 0, -1, 0, 1, -1, -1, 1],
  [-1, 1, 0, -1, 0, 1, -1, 1, 1],
  [-1, 1, 0, -1, 0, -1, -1, 1, -1]
];
AO_SAMPLES[Chunk.SOUTH] = [
  [0, -1, 1, -1, 0, 1, -1, -1, 1],
  [0, -1, 1, 1, 0, 1, 1, -1, 1],
  [0, 1, 1, 1, 0, 1, 1, 1, 1],
  [0, 1, 1, -1, 0, 1, -1, 1, 1]
];
AO_SAMPLES[Chunk.WEST] = [
  [1, -1, 0, 1, 0, 1, 1, -1, 1],
  [1, -1, 0, 1, 0, -1, 1, -1, -1],
  [1, 1, 0, 1, 0, -1, 1, 1, -1],
  [1, 1, 0, 1, 0, 1, 1, 1, 1]
];
AO_SAMPLES[Chunk.UP] = [
  [-1, 1, 0, 0, 1, 1, -1, 1, 1],
  [1, 1, 0, 0, 1, 1, 1, 1, 1],
  [1, 1, 0, 0, 1, -1, 1, 1, -1],
  [-1, 1, 0, 0, 1, -1, -1, 1, -1]
];
AO_SAMPLES[Chunk.DOWN] = [
  [-1, -1, 0, 0, -1, -1, -1, -1, -1],
  [1, -1, 0, 0, -1, -1, 1, -1, -1],
  [1, -1, 0, 0, -1, 1, 1, -1, 1],
  [-1, -1, 0, 0, -1, 1, -1, -1, 1]
];

// One reusable set of mesh scratch buffers. Meshing is synchronous and chunk
// by chunk, so a single set is enough: repeated generations then produce no
// per-chunk JS garbage (which would otherwise mean GC spikes while rebuilding).
const createScratch = () => ({
  verts: new Float32Array(4096 * 3),
  normals: new Float32Array(4096 * 3),
  uvs: new Float32Array(4096 * 2),
  faces: new Float32Array(4096 * 2),
  ao: new Float32Array(4096),
  indices: new Uint32Array(4096 * 6),
  quadCount: 0,
  vertCount: 0
});

const scratch = createScratch();

const grow = (arr, needed) => {
  if (arr.length >= needed) return arr;
  let size = arr.length;
  while (size < needed) size *= 2;
  const next = new arr.constructor(size);
  next.set(arr.subarray(0, arr.length));
  return next;
};

const resetScratch = () => {
  scratch.quadCount = 0;
  scratch.vertCount = 0;
};

class ChunkModel extends Model {
  constructor(gl, chunk, world = null) {
    super();
    this.gl = gl;
    this.chunk = chunk;
    this.world = world;
    this.meshGeneration = -1;
  }

  // Release the GPU resources owned by the previous mesh before building a
  // new one, otherwise every rebuild permanently leaks buffers and VAOs.
  dispose() {
    if (!this.mesh) return;
    glUtils.deleteMesh(this.gl, this.mesh);
    this.mesh = null;
  }

  // Only rebuild from current cell data. The world's current generation is
  // stamped on the mesh; a rebuild always settles on the latest terrain.
  rechunk(world = this.world, neighbours = null) {
    const { gl, chunk } = this;

    this.dispose();

    // Occlusion and ambient occlusion must see the neighbouring chunks,
    // otherwise the visible border of every chunk is treated as empty space.
    // `neighbours` is a 3x3x3 table of Chunk instances (or null). Missing
    // neighbours resolve to air, so the outer shell of the world stays closed.
    const getCell = (lx, ly, lz) => {
      if (
        lx >= 0 && lx < chunk.x &&
        ly >= 0 && ly < chunk.y &&
        lz >= 0 && lz < chunk.z
      ) {
        return chunk.cells[lx + lz * chunk.x + ly * chunk.x * chunk.z] || 0;
      }
      let ox = 0;
      let oy = 0;
      let oz = 0;
      let x = lx;
      let y = ly;
      let z = lz;
      if (lx < 0) { x += chunk.x; ox = -1; }
      else if (lx >= chunk.x) { x -= chunk.x; ox = 1; }
      if (ly < 0) { y += chunk.y; oy = -1; }
      else if (ly >= chunk.y) { y -= chunk.y; oy = 1; }
      if (lz < 0) { z += chunk.z; oz = -1; }
      else if (lz >= chunk.z) { z -= chunk.z; oz = 1; }

      let src;
      if (neighbours) {
        src = neighbours[(oz + 1) * 9 + (oy + 1) * 3 + (ox + 1)];
      } else if (world) {
        src = world.getChunk(
          chunk.xo + x + ox * chunk.x,
          chunk.yo + y + oy * chunk.y,
          chunk.zo + z + oz * chunk.z
        );
      } else {
        src = null;
      }
      if (!src) return 0;
      src = src.chunk || src;
      return src.cells[x + z * chunk.x + y * chunk.x * chunk.z] || 0;
    };

    resetScratch();
    ChunkModel.buildMesh(chunk, getCell, scratch);

    const quadCount = scratch.quadCount;
    const vertCount = scratch.vertCount;
    // Pass views of the scratch buffers, not copies: uploads happen
    // synchronously in createMeshVAO, so a rebuild allocates no new arrays.
    const mesh = (this.mesh = glUtils.createMeshVAO(
      gl,
      "ch",
      scratch.indices.subarray(0, quadCount * 6),
      scratch.verts.subarray(0, vertCount * 3),
      scratch.normals.subarray(0, vertCount * 3),
      scratch.uvs.subarray(0, vertCount * 2)
    ));
    this.position.set(chunk.xo, chunk.yo, chunk.zo);

    // Push uv indexes and ambient occlusion as extra vertex attributes.
    gl.bindVertexArray(mesh.vao);
    glUtils.createAttribute(gl, mesh, scratch.faces.subarray(0, vertCount * 2), 3, 2);
    glUtils.createAttribute(gl, mesh, scratch.ao.subarray(0, vertCount), 4, 1);
    gl.bindVertexArray(null);

    this.meshGeneration = world ? world.generation : -1;
    chunk.isDirty = false;
    return mesh;
  }

  // Append every visible face of `chunk` into `out` (a scratch/builder object
  // with verts, normals, uvs, faces, ao, indices and quad/vert counters).
  // `getCell` resolves a chunk-local cell plus the one-cell border outside it.
  static buildMesh(chunk, getCell, out) {
    const sx = chunk.x;
    const sy = chunk.y;
    const sz = chunk.z;
    const cells = chunk.cells;

    for (let y = 0; y < sy; y++) {
      for (let z = 0; z < sz; z++) {
        const rowBase = z * sx + y * sx * sz;
        for (let x = 0; x < sx; x++) {
          const idx = cells[rowBase + x];
          if (!idx) continue;

          const blockUVs = BLOCK_UVS[idx - 1];

          // Check each face direction
          for (let j = 0; j < Chunk.FACES.length; j++) {
            const n = Chunk.FACES[j].n;
            if (getCell(x + n[0], y + n[1], z + n[2])) continue;

            const xf = blockUVs[j * 2];
            const yf = blockUVs[j * 2 + 1];

            ChunkModel.appendQuad(chunk, j, x, y, z, out);
            // uv sprite indexes, repeated per vertex
            const f = out.faces;
            let fo = out.quadCount * 8;
            for (let k = 0; k < 4; k++) {
              f[fo++] = xf;
              f[fo++] = yf;
            }

            // Ambient Occlusion: "side" and "corner" blocks for each vertex.
            // Samples outside the chunk are resolved by `getCell` so shadows
            // continue across chunk borders instead of stopping at them.
            const samples = AO_SAMPLES[j];
            const a = out.ao;
            let ao = out.quadCount * 4;
            for (let k = 0; k < 4; k++) {
              const s = samples[k];
              const side1 = getCell(x + s[0], y + s[1], z + s[2]) ? 1 : 0;
              const side2 = getCell(x + s[3], y + s[4], z + s[5]) ? 1 : 0;
              const corner = getCell(x + s[6], y + s[7], z + s[8]) ? 1 : 0;
              const vo = side1 && side2 ? 0 : (3 - (side1 + side2 + corner)) / 3;
              a[ao++] = vo * 0.5 + 0.5;
            }

            out.quadCount++;
            out.vertCount += 4;
          }
        }
      }
    }
  }

  static appendQuad(chunk, faceDir, x, y, z, out) {
    const face = Chunk.FACES[faceDir];
    const v = face.v;
    const quad = out.quadCount;

    const vertBase = quad * 4;
    out.verts = grow(out.verts, (vertBase + 4) * 3);
    out.normals = grow(out.normals, (vertBase + 4) * 3);
    out.uvs = grow(out.uvs, (vertBase + 4) * 2);
    out.faces = grow(out.faces, (quad + 1) * 8);
    out.ao = grow(out.ao, (quad + 1) * 4);
    out.indices = grow(out.indices, (quad + 1) * 6);

    if (face.nOffset) {
      // Move origin of quad by normal pos
      x += face.n[0];
      y += face.n[1];
      z += face.n[2];
    }

    const verts = out.verts;
    const normals = out.normals;
    const uvs = out.uvs;
    let vo = vertBase * 3;
    let uo = vertBase * 2;
    for (let i = 0; i < 4; i++) {
      verts[vo++] = v[i * 3 + 0] + x;
      verts[vo++] = v[i * 3 + 1] + y;
      verts[vo++] = v[i * 3 + 2] + z;
      normals[vo - 3] = face.n[0];
      normals[vo - 2] = face.n[1];
      normals[vo - 1] = face.n[2];
      uvs[uo++] = Chunk.UV[i * 2];
      uvs[uo++] = Chunk.UV[i * 2 + 1];
    }

    const indices = out.indices;
    const io = quad * 6;
    for (let i = 0; i < Chunk.INDEX.length; i++) {
      indices[io + i] = Chunk.INDEX[i] + vertBase;
    }
  }
}

export default ChunkModel;
