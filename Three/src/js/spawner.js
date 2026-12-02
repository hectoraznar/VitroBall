/**
 * spawner.js — Posiciones aleatorias válidas sobre la mesa (boosts, multiplicadores,
 * agujeros negros).
 *
 * Una posición es válida si:
 *   - la bola puede llegar a ella: relleno por inundación (flood fill) desde un punto
 *     abierto de cada mesa, sin pasar por huecos más estrechos que la bola;
 *   - tiene hueco alrededor: lejos de paredes, bumpers, el carril del
 *     lanzador, su salida y la zona de los flippers;
 *   - en el multijugador, fuera de la franja central que separa las dos mesas.
 * La rejilla se calcula una vez por layout y se guarda en caché.
 */

const CELL = 0.25; // tamaño de celda de la rejilla
const BALL_R = 0.35;
const FLIPPER_ZONE = 7.5; // por debajo de esta z empiezan las guías y los flippers
const CENTER_FREE = 3.2; // multijugador: nada aparece a menos de esto del centro (separación de las mesas)
const cache = new WeakMap();

/** Distancia de p al segmento a-b. */
function segDist(p, a, b) {
  const abx = b[0] - a[0];
  const abz = b[1] - a[1];
  const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * abx + (p[1] - a[1]) * abz) / (abx * abx + abz * abz || 1)));
  return Math.hypot(p[0] - a[0] - abx * t, p[1] - a[1] - abz * t);
}

/** Cada pared (caja girada) como segmento a lo largo de su lado largo + medio grosor. */
function wallSegments(walls) {
  return walls.map(({ pos, size, rotY = 0 }) => {
    const long = size[0] >= size[2];
    const [len, thick] = long ? [size[0], size[2]] : [size[2], size[0]];
    const dir = long ? [Math.cos(rotY), -Math.sin(rotY)] : [Math.sin(rotY), Math.cos(rotY)];
    return {
      a: [pos[0] - (dir[0] * len) / 2, pos[2] - (dir[1] * len) / 2],
      b: [pos[0] + (dir[0] * len) / 2, pos[2] + (dir[1] * len) / 2],
      half: thick / 2,
    };
  });
}

/** Celdas libres y alcanzables de cada jugador (con su hueco libre `room` alrededor). */
function buildGrid(layout) {
  const { width, length } = layout.table;
  const hw = width / 2;
  const hl = length / 2;
  const cols = Math.ceil(width / CELL);
  const rows = Math.ceil(length / CELL);
  const segs = wallSegments(layout.walls);
  const statics = layout.bumpers.filter((b) => !b.wander);
  const at = (c, r) => [-hw + (c + 0.5) * CELL, -hl + (r + 0.5) * CELL];

  // Hueco libre de cada celda (distancia a la pared o bumper más cercano).
  const room = new Float32Array(cols * rows);
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const p = at(c, r);
      let d = Infinity;
      for (const s of segs) d = Math.min(d, segDist(p, s.a, s.b) - s.half);
      for (const b of statics) d = Math.min(d, Math.hypot(p[0] - b.pos[0], p[1] - b.pos[1]) - b.radius);
      room[r * cols + c] = d;
    }
  }

  // Relleno por inundación desde un punto abierto de cada mesa (donde iba el boost fijo).
  const reach = new Uint8Array(cols * rows);
  const stack = [];
  for (const half of layout.halves) {
    const seed = half.boost ?? [half.centerX, 0];
    const c = Math.floor((seed[0] + hw) / CELL);
    const r = Math.floor((seed[1] + hl) / CELL);
    stack.push(r * cols + c);
  }
  while (stack.length) {
    const i = stack.pop();
    if (reach[i] || room[i] < BALL_R) continue;
    reach[i] = 1;
    const c = i % cols;
    const r = (i - c) / cols;
    if (c > 0) stack.push(i - 1);
    if (c < cols - 1) stack.push(i + 1);
    if (r > 0) stack.push(i - cols);
    if (r < rows - 1) stack.push(i + cols);
  }

  const cells = [];
  for (let i = 0; i < reach.length; i++) {
    if (!reach[i]) continue;
    const c = i % cols;
    const p = at(c, (i - c) / cols);
    if (p[1] > FLIPPER_ZONE || p[1] < -hl + 1.2) continue;
    const half = layout.halves.reduce((a, b) => (Math.abs(b.centerX - p[0]) < Math.abs(a.centerX - p[0]) ? b : a));
    // Ni en el carril del lanzador ni junto a su salida (por ahí entra la bola a la mesa).
    if (p[0] > half.lane[0] - 0.8 && p[0] < half.lane[1] + 0.8) continue;
    if (Math.hypot(p[0] - (half.lane[0] + half.lane[1]) / 2, p[1] - (half.laneTop ?? -10)) < 3.2) continue;
    if (layout.halves.length > 1 && Math.abs(p[0]) < CENTER_FREE) continue;
    cells.push({ p, room: room[i], player: half.player });
  }
  return cells;
}

/**
 * Elige `count` posiciones al azar.
 * @param {object} layout  LEVEL_LAYOUTS[id]
 * @param {object} [opts]
 * @param {number|null} [opts.player]   Solo en la mesa de ese jugador (null = toda la máquina).
 * @param {number} [opts.room]          Hueco libre mínimo alrededor (paredes y bumpers).
 * @param {number} [opts.minDist]       Distancia mínima entre las elegidas y con `taken`.
 * @param {number[][]} [opts.taken]     Posiciones ya ocupadas (otros boosts, multiplicadores...).
 * @returns {number[][]} [[x, z], ...] (puede devolver menos si no caben)
 */
export function randomSpots(layout, { player = null, count = 1, room = 1.1, minDist = 2.4, taken = [] } = {}) {
  if (!cache.has(layout)) cache.set(layout, buildGrid(layout));
  const pool = cache.get(layout).filter((cell) => cell.room >= room && (player === null || cell.player === player));
  const chosen = [];
  for (let tries = 0; chosen.length < count && tries < 400 && pool.length; tries++) {
    const { p } = pool[Math.floor(Math.random() * pool.length)];
    if ([...taken, ...chosen].every((q) => Math.hypot(q[0] - p[0], q[1] - p[1]) >= minDist)) chosen.push(p);
  }
  return chosen;
}
