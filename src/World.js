import ChunkModel from "./models/ChunkModel.js";
import Cube from "./models/Cube.js";

import Chunk from "./Chunk.js";

import SimplexNoise from "../vendor/simplex-noise.js";
import spiral2D from "./math/spiral2D.js";
import Vec3 from "./math/Vec3.js";

const AIR = 0;
const TREE = 1;
const GRASS = 2;
const STONE = 3;
const PORTAL_BLOCK = 4;

class World {
  constructor(gl, x = 16, y = 16, z = 16) {
    this.gl = gl;
    this.chunks = [];
    this.chunkById = new Map();
    this.cx = x;
    this.cy = y;
    this.cz = z;

    // Every chunk mesh records which generation it was built from; meshes
    // from an older generation are never left on screen.
    this.generation = 0;

    // Build the terrain chunk grid. `spiral2D(3)` is a complete 7x7 block, so
    // the world has a solid outer ring instead of a missing edge.
    const spiral = spiral2D(3);
    spiral.forEach(([chX, chZ]) => {
      this.addChunk(x, y, z, chX, 0, chZ);
    });

    // Extra chunk for portal (stacked above the centre chunk).
    this.addChunk(x, y, z, 0, 1, 0);

    this.portal = {
      renderable: Cube.create(gl, "portal", 3.99, 4.99, 1),
      timeInPortal: 0,
      leftPortal: false,
      // Cells occupied by the portal frame, rebuilt each generation.
      cells: []
    };

    this.ad = {
      visible: false,
      renderable: Cube.create(gl)
    };
    this.ad.renderable.scale.set(0.75, 0.75, 0.75);
  }

  addChunk(x, y, z, chX, chY, chZ) {
    const model = new ChunkModel(
      this.gl,
      new Chunk(x, y, z, chX, chY, chZ),
      this
    );
    this.chunks.push(model);
    this.chunkById.set(`${chX}:${chY}:${chZ}`, model);
    return model;
  }

  update() {
    this.chunks.forEach(c => {
      if (c.chunk.isDirty) {
        c.rechunk(this, this.getNeighbourhood(c));
      }
    });
  }

  getChunk(x, y, z) {
    const { cx, cy, cz } = this;
    // get chunk
    const chX = Math.floor(x / cx);
    const chZ = Math.floor(z / cz);
    const chY = Math.floor(y / cy);
    return this.chunkById.get(chX + ":" + chY + ":" + chZ) || null;
  }

  getCell(x, y, z) {
    x = Math.floor(x);
    y = Math.floor(y);
    z = Math.floor(z);
    const chunk = this.getChunk(x, y, z);
    if (!chunk) return 0;
    const c = chunk.chunk;
    return c.get(x - c.xo, y - c.yo, z - c.zo);
  }

  setCell(x, y, z, v) {
    x = Math.floor(x);
    y = Math.floor(y);
    z = Math.floor(z);
    const chunk = this.getChunk(x, y, z);
    if (!chunk) return null;
    const c = chunk.chunk;
    c.set(x - c.xo, y - c.yo, z - c.zo, v);
    // Neighbouring chunks share the face/AO data on their common border, so
    // they are dirty too when a block on a chunk edge changes.
    this.markNeighboursDirty(x, y, z);
    return chunk;
  }

  markNeighboursDirty(x, y, z) {
    const { cx, cy, cz } = this;
    // A block's faces and ambient occlusion sample cells up to one cell away,
    // so every chunk whose volume touches that 3x3x3 box must be rebuilt.
    // With 16x16x16 chunks this is at most 2 chunks per axis (2x2x2).
    const chunkSpan = v => {
      const lo = Math.floor((v - 1) / cx);
      const hi = Math.floor((v + 1) / cx);
      return lo === hi ? [lo] : [lo, hi];
    };
    const spanY = v => {
      const lo = Math.floor((v - 1) / cy);
      const hi = Math.floor((v + 1) / cy);
      return lo === hi ? [lo] : [lo, hi];
    };
    const spanZ = v => {
      const lo = Math.floor((v - 1) / cz);
      const hi = Math.floor((v + 1) / cz);
      return lo === hi ? [lo] : [lo, hi];
    };

    // The edited chunk itself is already dirty via chunk.set().
    for (const chX of chunkSpan(x)) {
      for (const chY of spanY(y)) {
        for (const chZ of spanZ(z)) {
          const m = this.chunkById.get(`${chX}:${chY}:${chZ}`);
          if (m) m.chunk.isDirty = true;
        }
      }
    }
  }

  // Neighbour lookup table for meshing: for every chunk, the 3x3x3 block of
  // neighbouring chunk models (indexed by axis offset + 1). Missing chunks
  // (outside the world) resolve to air, so the outer shell is drawn closed.
  getNeighbourhood(model) {
    const c = model.chunk;
    const out = new Array(27).fill(null);
    for (let dz = -1; dz <= 1; dz++) {
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const other = this.chunkById.get(`${c.chX + dx}:${c.chY + dy}:${c.chZ + dz}`);
          out[(dz + 1) * 9 + (dy + 1) * 3 + (dx + 1)] = other ? other.chunk : null;
        }
      }
    }
    return out;
  }

  // Fill a chunk's cells with a fresh terrain sample. Pure data operation:
  // no GPU resources are touched and nothing is drawn until the next update().
  generateCells(chunk, simplex, density) {
    const { x: sx, y: sy, z: sz } = chunk;
    const cells = chunk.cells;
    const xo = chunk.xo;
    const zo = chunk.zo;

    for (let y = 0; y < sy; y++) {
      const yWorld = y + chunk.yo;
      for (let z = 0; z < sz; z++) {
        const zWorld = z + zo;
        const rowBase = z * sx + y * sx * sz;
        for (let x = 0; x < sx; x++) {
          let v = AIR;
          if (yWorld < 1) {
            v = GRASS; // Ground
          } else {
            const n =
              simplex.noise3D(
                (x + xo) / density,
                yWorld / density,
                zWorld / density
              ) * 8;
            const solid = Math.max(0, Math.min(1, Math.floor(n)));
            if (solid) {
              const isStone = (n / 3) | (0 == 1);
              const isWood = (n | 0) % 3 == 2;
              v = isStone ? STONE : isWood ? TREE : GRASS;
            }          }
          cells[rowBase + x] = v;
        }
      }
    }
  }

  gen(initDensity) {
    const simplex = new SimplexNoise();
    const density = initDensity || Math.random() * Math.random() * 40 + 6;

    // Regenerate all terrain chunks' cell arrays first.
    this.chunks.forEach(chunkModel => {
      const { chunk } = chunkModel;
      // Slice out portal chunk!
      if (chunk.chY !== 0) return;
      this.generateCells(chunk, simplex, density);
    });

    // Paint the portal frame into the new terrain, then rebuild everything
    // once. Doing this before the meshes are built means there is exactly one
    // rebuild per chunk per generation and no stale geometry can survive.
    const portalCells = this.setPortal();
    this.setAd();

    this.generation++;

    // The portal chunk sits directly above the centre chunk; its six faces
    // must be re-evaluated against the terrain just generated next to it.
    this.chunks.forEach(chunkModel => {
      chunkModel.rechunk(this, this.getNeighbourhood(chunkModel));
    });

    // The portal frame is placed on purpose; remember those cells so edits
    // cannot remove them and the portal stays intact across generations.
    this.portal.cells = portalCells;
  }

  // Traverse world down ray until hit a cell.
  getCellFromRay(point, direction) {
    const { x: px, y: py, z: pz } = point;
    let { x: dirX, y: dirY, z: dirZ } = direction;
    let x = Math.floor(px);
    let y = Math.floor(py);
    let z = Math.floor(pz);

    const stepX = Math.sign(dirX);
    const stepY = Math.sign(dirY);
    const stepZ = Math.sign(dirZ);

    const dtX = 1 / dirX * stepX;
    const dtY = 1 / dirY * stepY;
    const dtZ = 1 / dirZ * stepZ;

    /*
      The point of toX/Y/Z is to find the number of units to the nearest
      edge. If the point was in the middle of a cube, then it would be +0.5
      or -0.5 for each value (depending on direction, and if chunk is -ve)
      * chunk > 0 && dir > 0 && pos = 0.7 => 0.3;
      * chunk > 0 && dir < 0 && pos = 0.7 => 0.7;
    */
    const frac = (dir, a) => (dir > 0 ? 1 - a % 1 : a % 1);
    let toX = x >= 0 ? frac(stepX, px) : frac(-stepX, -px);
    let toY = y >= 0 ? frac(stepY, py) : frac(-stepY, -py);
    let toZ = z >= 0 ? frac(stepZ, pz) : frac(-stepZ, -pz);

    toX *= dtX;
    toY *= dtY;
    toZ *= dtZ;

    let found = false;
    let maxDist = 20;
    let face;

    while (!found && maxDist-- > 0) {
      if (toX < toY) {
        if (toX < toZ) {
          x += stepX;
          toX += dtX;
          face = stepX > 0 ? Chunk.EAST : Chunk.WEST;
        } else {
          z += stepZ;
          toZ += dtZ;
          face = stepZ > 0 ? Chunk.NORTH : Chunk.SOUTH;
        }
      } else {
        if (toY < toZ) {
          y += stepY;
          toY += dtY;
          face = -stepY > 0 ? Chunk.UP : Chunk.DOWN;
        } else {
          z += stepZ;
          toZ += dtZ;
          face = stepZ > 0 ? Chunk.NORTH : Chunk.SOUTH;
        }
      }
      const cell = this.getCell(x, y, z);
      if (cell) {
        return { x, y, z, face };
      }
    }
    return null;
  }

  setPortal() {
    const { portal } = this;
    const { renderable } = portal;
    const x = 0;
    const y = 17;
    const z = 0;
    const cells = [];

    portal.timeInPortal = 0;
    portal.leftPortal = false;
    renderable.position.set(x + 3, y + 3.5, z + 0.5);
    // Bounding box of the portal, used to keep the frame and its open
    // interior intact while the surrounding new terrain stays editable.
    portal.bounds = {
      x0: x,
      x1: x + 5,
      y0: y,
      y1: y + 6,
      z0: z,
      z1: z
    };

    const place = (px, py, pz, v) => {
      if (this.setCell(px, py, pz, v)) cells.push(`${px}:${py}:${pz}`);
    };

    for (let i = 1; i < 6; i++) {
      place(x + i, y, z, PORTAL_BLOCK);
      place(x + i, y + 6, z, PORTAL_BLOCK);
    }
    for (let i = 0; i < 7; i++) {
      place(x, y + i, z, STONE);
      place(x + 5, y + i, z, STONE);
    }
    return cells;
  }

  // Cells that make up the portal frame, and the empty space inside it. Both
  // are preserved by editing so the portal keeps working across generations.
  isPortalCell(x, y, z) {
    if (this.portal.cells.indexOf(`${x}:${y}:${z}`) !== -1) return true;
    const b = this.portal.bounds;
    return (
      b &&
      x > b.x0 && x < b.x1 &&
      y > b.y0 && y < b.y1 &&
      z === b.z0
    );
  }

  didTriggerPortal(pos, dt) {
    const { portal } = this;
    const { leftPortal, timeInPortal } = portal;
    const distToPortal = Vec3.from(pos)
      .scale(-1)
      .addv(portal.renderable.position)
      .lengthSq();

    if (distToPortal <= 6) {
      portal.timeInPortal = leftPortal ? timeInPortal + dt : 0;
    } else if (!leftPortal) {
      portal.leftPortal = true;
      portal.timeInPortal = 0;
    }

    if (portal.timeInPortal > 2) {
      portal.timeInPortal = 0;
      portal.leftPortal = false;
      return true;
    }

    return false;
  }

  didTriggerAd(pos) {
    const { ad } = this;
    const distToAd = Vec3.from(pos)
      .scale(-1)
      .addv(ad.renderable.position)
      .lengthSq();
    return distToAd < 10;
  }

  setAd() {
    const { ad } = this;
    let found = false;
    let max = 20;
    let x;
    let z;
    while (!found && max-- > 0) {
      x = Math.floor(Math.random() * 60 - 30);
      z = Math.floor(Math.random() * 60 - 30);
      let hit = false;
      for (let yo = 1; yo < 4; yo++) {
        for (let zo = -1; zo < 2; zo++) {
          for (let xo = -1; xo < 2; xo++) {
            if (hit) break;
            const c = this.getCell(x + xo, yo, z + zo);
            if (c) {
              hit = true;
              break;
            }
          }
        }
      }
      if (!hit) {
        found = true;
      }
    }
    ad.renderable.position.set(x, 2.5, z);
  }
}

export default World;
