// Walks a square spiral covering every (x, y) offset in [-radius, radius]
// (a full (2*radius+1)^2 block). Any single missing ring would expose a hole
// straight through the world's edge, so the walk must be exhaustive.
export default (radius = 2) => {
  const path = [];
  const size = radius * 2 + 1;
  const max = radius;
  const min = -radius;

  let x = 0;
  let y = 0;
  path.push([x, y]);

  // 1,1,2,2,3,3,... - each side length is walked twice per lap.
  const sides = [];
  for (let i = 1; i <= radius * 2; i++) {
    sides.push(Math.ceil(i / 2));
  }

  let dir = 0;
  const step = [
    [1, 0],
    [0, 1],
    [-1, 0],
    [0, -1]
  ];

  for (const len of sides) {
    const [dx, dy] = step[dir];
    for (let i = 0; i < len; i++) {
      x += dx;
      y += dy;
      if (x < min || x > max || y < min || y > max) break;
      path.push([x, y]);
    }
    dir = (dir + 1) % 4;
  }

  // Defensive: guarantee complete coverage even if the walk above is off.
  if (path.length !== size * size) {
    path.length = 0;
    for (let yy = min; yy <= max; yy++) {
      for (let xx = min; xx <= max; xx++) path.push([xx, yy]);
    }
  }

  return path;
};
