/**
 * src/js/sceneManager.js
 * ---------------------------------------------------------------------------
 * Todo lo que se ve en 3D: escena, luces, cámara, máquinas del menú y mesas
 * de juego, raycasting y animaciones de cámara (GSAP).
 *
 * No toca el DOM de la UI ni crea cuerpos físicos. Con la UI solo hay unos
 * pocos puntos de contacto, todos en forma de datos: `projectToScreen()`
 * (posición 2D de una etiqueta), `pick()` (qué máquina hay bajo el cursor) y
 * `pickMenuTarget()` (máquina o cartel de la sala del menú bajo el cursor).
 *
 * Modelos de Blender (src/assets/models):
 *   - menu.glb: sala del menú (pasillo con carteles "Cómo jugar" / "Historia" y asteroides).
 *   - Arcade1Player.glb / Arcade2Players.glb: muebles arcade del menú (si no están,
 *     se usan 1PlayerMode.glb / 2PlayersMode.glb, que son el mismo mueble).
 *   - Maquina1PlayerVacia.glb / Maquina2PlayerVacia.glb: caja del mueble en partida.
 *   - inside1Player.glb / inside2Players.glb: mesas de juego (Solitario / Multijugador).
 *   - boost.glb, blackHole.glb, multiplier_*.glb: piezas de la partida.
 * Si menu.glb no carga, el menú usa el fondo espacial (rejilla, estrellas y planeta).
 * Las colisiones (LEVEL_LAYOUTS) están medidas sobre esas mesas. Si un .glb no
 * carga, se dibujan los placeholders de siempre (cajas, cilindros y esferas).
 * ---------------------------------------------------------------------------
 */

import * as THREE from 'three';
import gsap from 'gsap';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';

// ===========================================================================
// Constantes y paleta neón
// ===========================================================================

export const MACHINE_IDS = ['machine1', 'machine2'];

export const PALETTE = Object.freeze({
  space: 0x06041a,
  panel: 0x1c1558,
  cyan: 0x35f0ff,
  lightGreen: 0x9dffc0,
  magenta: 0xff3df2,
  amber: 0xffc247,
  violet: 0x8a5cff,
  blue: 0x6c7cff,
  red: 0xff4d6d,
  pink: 0xe58cff,
});

/*
 * Escala de los modelos de Blender (inside1Player / inside2Players) en el juego.
 * 1 unidad de Blender = 0.35 unidades de juego: con ella los flippers del modelo
 * miden lo mismo que antes (~1.9) y la bola (0.35) conserva la sensación de juego.
 * La mesa de un jugador del modelo mide 49.85 x 74 unidades de Blender.
 */
const MODEL_SCALE = 0.35;
const TABLE = Object.freeze({ width: 17.45, length: 25.9 }); // mesa de UN jugador (medida del modelo)
const WALL_HEIGHT = 1.5;
const WALL_THICKNESS = 0.5;

/**
 * Colocación de cada mueble en el menú. `rotationY` gira el modelo desde su
 * orientación original (mirando a la izquierda) hasta mirar hacia la cámara;
 * el +/- hacia el centro lo abre ligeramente y el `roll` lo ladea.
 */
const MENU_MACHINES = Object.freeze({
  machine1: {
    // z > 0 acerca la máquina a la cámara del menú.
    x: -8, y: 0, z: 30, rotationY: Math.PI / 2 + 0.4, roll: 0, height: 10,
    color: PALETTE.cyan,
    hoverColor: PALETTE.lightGreen,
    brightness: 0.08, // atenúa el emisivo del GLB (neón propio del modelo)
    glowIntensity: 10, // luz de neón más suave
  },
  machine2: {
    x: 8, y: 0, z: 30, rotationY: Math.PI / 2 - 0.2, roll: 0, height: 10,
    color: PALETTE.magenta,
    hoverColor: PALETTE.magenta,
    brightness: 0.1,
    glowIntensity: 12,
  },
});

/**
 * Sala del menú (menu.glb): el decorado que sustituye al fondo espacial.
 * El modelo es un pasillo con las máquinas a los lados; se gira 90° para que
 * ese pasillo vaya en profundidad (-Z). Como la cámara del menú se aleja en
 * pantallas estrechas (móvil), la sala se escala y desplaza para que la
 * cámara siempre quede dentro de ella. Las máquinas interactivas
 * (MENU_MACHINES) no se tocan: la sala es solo decorado.
 */
const MENU_ROOM = Object.freeze({
  // Se gira en sentido contrario para que la ventana/impresoras queden al
  // fondo y el extremo abierto quede detrás de la cámara.
  rotationY: -Math.PI / 2,
  backGap: 15, // sala por detrás de la cámara
  frontPadding: 20, // distancia entre las máquinas y la ventana/impresoras
  depth: 85.9, // longitud del pasillo en el GLB (eje X original)
  floorTop: -0.7, // altura del suelo del GLB (para apoyarlo a y = 0)
});

/** Distancia mínima de la cámara del menú en escritorio (más atrás = plano más abierto). */
const MENU_CAMERA_DISTANCE = 70;

/** Altura fija de la cámara del menú: no debe crecer con la distancia o acaba en el techo. */
const MENU_CAMERA_HEIGHT = 15;

/** Escala del emisivo de la sala: el GLB trae luces y pantallas muy fuertes. */
const MENU_ROOM_EMISSIVE = 0.1;

/** Carteles del GLB que abren cada página del menú. */
const MENU_SCREEN_PAGES = Object.freeze({
  Cartel_comojugar: 'HOW_TO_PLAY',
  Cartel_historia: 'HISTORY',
});

// ===========================================================================
// Layouts de nivel (datos puros).
// El SceneManager los usa para crear meshes y physics.js para crear cuerpos.
// Coordenadas [x, z] sobre la mesa; el centro de la mesa es (0, 0).
// ===========================================================================

/** Pared recta entre dos puntos [x, z]. */
function wallBetween(id, [x1, z1], [x2, z2]) {
  const dx = x2 - x1;
  const dz = z2 - z1;
  return {
    id,
    pos: [(x1 + x2) / 2, WALL_HEIGHT / 2, (z1 + z2) / 2],
    size: [Math.hypot(dx, dz) + WALL_THICKNESS * 0.5, WALL_HEIGHT, WALL_THICKNESS],
    rotY: -Math.atan2(dz, dx), // mismo convenio de giro en Three.js y Cannon
  };
}

/** Flipper con el pivote en `pivot` [x, z]. El derecho es el espejo exacto del izquierdo. */
function flipperDef(side, pivot, length = 1.9) {
  const rest = side === 'left' ? -0.52 : 0.52; // ~30° hacia abajo
  return { side, pivot, length, thickness: 0.5, restAngle: rest, activeAngle: -rest };
}

/*
 * Colisiones extraídas de los modelos de Blender (nodos "Cubo*", "circular*",
 * "rombo", "meteor*", "Cilindro*", "star*" y "*Flopper*"), ya convertidas a
 * coordenadas de juego. Coordenadas [x, z] de UNA mesa con x en [-17.45, 0]:
 * carril del muelle a la izquierda (x = -17.45) y el borde x = 0 es el centro
 * de la máquina de 2 jugadores. Es la mesa azul (J1); la roja (J2) y la del
 * solitario (modelo 1, carril a la derecha como en Blender) son su espejo.
 *
 * boxes: [nodo, centro, [largo, grosor], rotY] — paredes del modelo.
 * walls: [id, desde, hasta] — carril del muelle (la pieza "Cilindro"/"BlackHoleLauncher").
 */
const MODEL_LANE = {
  walls: [
    ['lane', [-15.03, 11.15], [-15.03, -10.8]], // pared interior del carril
    // Repisa de la salida del carril: inclinada hacia la mesa. Plana, la bola que caía encima se
    // quedaba quieta (la "inclinación" de la mesa la apretaba contra ella).
    ['lane-exit', [-15.03, -10.95], [-13.98, -10.55]],
    ['lane-top', [-15.9, -12.97], [-17.45, -11.43]], // chaflán de la curva: desvía la bola hacia la mesa
  ],
  lane: [-17.45, -15.28],
  laneTop: -10.8,
  plunger: [-16.37, 10.85],
  plungerWidth: 1.9,
  spawn: [-16.37, 10.0],
  boost: [-7.65, -1.6], // pista de impulso (boost.glb), apunta hacia arriba
  padSpots: [[-7.6, -6.5], [-4.7, -2.4], [-10.7, -2.4], [-7.6, 4.3]], // huecos libres para los multiplicadores
};

/** Bumpers y estrellas de una mesa del modelo (posiciones medidas en el .glb). */
function modelBumpers({ circular, meteor, rombo, stars, post }) {
  return [
    { id: 'circular-l', pos: circular[0], radius: 0.91, points: 100 },
    { id: 'circular-r', pos: circular[1], radius: 0.91, points: 100 },
    // Meteoritos de arriba: se mueven al azar (physics.js, wander).
    { id: 'meteor-l', pos: meteor[0], radius: 0.92, points: 100, color: 0xdfe3ff, wander: true },
    { id: 'meteor-r', pos: meteor[1], radius: 0.92, points: 100, color: 0xdfe3ff, wander: true },
    { id: 'rombo', pos: rombo, radius: 1.36, sides: 4, points: 150 },
    ...(post ? [{ id: 'post', pos: post, radius: 0.79, points: 100 }] : []),
    // Estrellas: sensores sin rebote que dan puntos al pasar por encima.
    ...stars.map((pos, i) => ({ id: `star-${i}`, pos, radius: 0.35, points: 50, star: true, color: PALETTE.amber })),
  ];
}

const modelFlippers = (leftX, rightX) => [flipperDef('left', [leftX, 11.17], 1.86), flipperDef('right', [rightX, 11.17], 1.86)];

// Modelo 1 (inside1Player.glb): mesa del Solitario.
const PLAYFIELD_SOLO = {
  ...MODEL_LANE,
  boxes: [
    // Rampa maciza en la esquina de arriba a la izquierda (en el Solitario la guía "cubo-7" toca la
    // pared exterior): su cara superior y la pared formaban una "V" donde la bola se quedaba
    // atrapada. Este bloque rellena toda la V (sin huecos debajo) y su cara de arriba baja a 45°
    // hacia la mesa, así la bola rueda y sale sola.
    ['corner', [0.09, -10.98], [2.3, 1.6], 0.785],
    ['cubo', [-11.16, 10.33], [3.29, 0.7], 2.62],
    ['cubo-1', [-12.41, 7.98], [3.41, 0.7], 1.75],
    ['cubo-2', [-13.38, 2.73], [5.85, 0.7], 1.75],
    ['cubo-3', [-13.82, -0.6], [1.99, 1.64], 2.36],
    ['cubo-4', [-14.31, -5.08], [8.01, 0.95], 1.57],
    ['cubo-5', [-14.06, -9.57], [1.88, 1.64], 0.79],
    ['cubo-6', [-3.87, 10.38], [3.08, 0.7], 0.52],
    ['cubo-7', [-0.87, -9.57], [1.88, 1.64], 2.36],
    ['cubo-8', [-0.62, -5.08], [8.01, 0.95], 1.57],
    ['cubo-9', [-1.11, -0.6], [1.99, 1.64], 0.79],
    ['cubo-10', [-1.55, 2.73], [5.85, 0.7], 1.4],
    ['cubo-11', [-2.52, 7.98], [3.41, 0.7], 1.4],
  ],
  bumpers: modelBumpers({
    circular: [[-4.9, 6.27], [-9.49, 6.27]],
    meteor: [[-2.5, -8.24], [-12.48, -8.24]],
    rombo: [-7.69, 1.74],
    stars: [[-5.39, -8.41], [-9.74, -8.41], [-12.29, -4.49], [-2.55, -4.49], [-4.7, -0.18], [-7.6, -4.61], [-10.72, -0.18]],
  }),
  flippers: modelFlippers(-9.74, -5.26),
};

/*
 * Modelo 2 (inside2Players.glb): las dos mesas del Multijugador. La guía interior es
 * más corta (la zona de arriba se comparte) y lleva un poste junto al centro.
 * En Blender la mesa azul no es un espejo exacto de la roja, así que cada una
 * tiene sus medidas: J1 (azul) en coordenadas directas, J2 (roja) en espejo.
 */
const PLAYFIELD_VERSUS_J1 = {
  ...MODEL_LANE,
  boxes: [
    ['cubo', [-11.18, 10.38], [3.08, 0.7], 2.62],
    ['cubo-1', [-12.53, 7.98], [3.41, 0.7], 1.75],
    ['cubo-2', [-13.47, 2.87], [5.55, 0.7], 1.75],
    ['cubo-3', [-13.94, -0.6], [1.99, 1.64], 2.36],
    ['cubo-4', [-14.43, -5.03], [7.88, 0.95], 1.57],
    ['cubo-5', [-14.18, -9.57], [1.88, 1.64], 0.79],
    ['cubo-6', [-3.98, 10.39], [3.07, 0.7], 0.52],
    ['cubo-9', [-1.78, 1.86], [1.69, 1.64], 0.79],
    ['cubo-10', [-1.88, 3.95], [3.03, 0.69], 1.4],
    ['cubo-11', [-2.64, 7.98], [3.41, 0.7], 1.4],
  ],
  bumpers: modelBumpers({
    circular: [[-5.56, 6.27], [-10.15, 6.27]],
    meteor: [[-2.57, -8.23], [-12.55, -8.23]],
    rombo: [-7.36, 1.74],
    post: [-1.48, 1.07],
    stars: [[-5.31, -8.41], [-9.66, -8.41], [-12.5, -4.49], [-2.76, -4.49], [-4.33, -0.18], [-7.45, -4.61], [-10.35, -0.18]],
  }),
  flippers: modelFlippers(-9.79, -5.31),
};

const PLAYFIELD_VERSUS_J2 = {
  ...MODEL_LANE,
  boxes: [
    ['cubo', [-11.07, 10.39], [3.07, 0.7], 2.62],
    ['cubo-1', [-12.41, 7.98], [3.41, 0.7], 1.75],
    ['cubo-2', [-13.36, 2.87], [5.55, 0.7], 1.75],
    ['cubo-3', [-13.82, -0.6], [1.99, 1.64], 2.36],
    ['cubo-4', [-14.31, -5.03], [7.88, 0.95], 1.57],
    ['cubo-5', [-14.06, -9.57], [1.88, 1.64], 0.79],
    ['cubo-6', [-3.87, 10.38], [3.08, 0.7], 0.52],
    ['cubo-9', [-1.57, 1.74], [1.99, 1.64], 0.79],
    ['cubo-10', [-1.77, 3.94], [3.05, 0.69], 1.4],
    ['cubo-11', [-2.52, 7.98], [3.41, 0.7], 1.4],
  ],
  bumpers: modelBumpers({
    circular: [[-4.9, 6.27], [-9.49, 6.27]],
    meteor: [[-2.51, -8.24], [-12.48, -8.23]],
    rombo: [-7.69, 1.74],
    post: [-1.38, 1.05],
    stars: [[-5.39, -8.41], [-9.74, -8.41], [-12.29, -4.49], [-2.55, -4.49], [-4.7, -0.18], [-7.6, -4.61], [-10.72, -0.18]],
  }),
  flippers: modelFlippers(-9.74, -5.26),
};

/**
 * Coloca la mesa de un jugador en la máquina.
 * side: 0 = solitario (centrada), -1 = J1 (izquierda), +1 = J2 (derecha).
 * J2 y el solitario son el espejo de J1 (carril del muelle a la derecha).
 */
function placeHalf(def, { player, side, accent }) {
  const mirror = side >= 0;
  const px = (x) => (mirror ? -x - (side === 0 ? TABLE.width / 2 : 0) : x);
  const point = ([x, z]) => [px(x), z];
  const tag = (id) => `p${player}-${id}`;
  const swap = { left: 'right', right: 'left' };

  return {
    player,
    side,
    accent,
    centerX: px(-TABLE.width / 2),
    flipperMidX: (px(def.flippers[0].pivot[0]) + px(def.flippers[1].pivot[0])) / 2,
    lane: def.lane.map(px).sort((a, b) => a - b),
    laneTop: def.laneTop,
    boost: point(def.boost),
    padSpots: def.padSpots.map(point),
    spawn: point(def.spawn),
    // Las paredes del modelo ya se ven en el .glb: solo hace falta su cuerpo físico (hidden).
    walls: [
      ...def.walls.map(([id, a, b]) => ({ ...wallBetween(tag(id), point(a), point(b)), hidden: true })),
      ...def.boxes.map(([id, [x, z], [length, thickness], rotY]) => ({
        id: tag(id),
        pos: [px(x), WALL_HEIGHT / 2, z],
        size: [length, WALL_HEIGHT, thickness],
        rotY: mirror ? -rotY : rotY,
        hidden: true,
      })),
    ],
    bumpers: def.bumpers.map((b) => ({ ...b, id: tag(b.id), pos: point(b.pos), color: b.color ?? accent })),
    flippers: def.flippers.map((f) => {
      const s = mirror ? swap[f.side] : f.side; // en espejo el izquierdo pasa a ser el derecho
      return { ...flipperDef(s, point(f.pivot), f.length), id: tag(`flipper-${s}`), player, color: accent };
    }),
    plunger: { id: tag('plunger'), player, pos: point(def.plunger), width: def.plungerWidth, color: PALETTE.pink },
  };
}

/** Une una o dos mesas en un layout completo (paredes exteriores con raíles y extras centrales). */
function createLayout({ id, name, mode, accent, halves, model, extraBumpers = [], extraWalls = [] }) {
  const T = WALL_THICKNESS;
  const width = TABLE.width * halves.length;
  const hw = width / 2;
  const hl = TABLE.length / 2;
  const outer = (wallId, x) => ({ id: wallId, pos: [x, WALL_HEIGHT / 2, 0], size: [T, WALL_HEIGHT, TABLE.length + T * 2], rotY: 0, rail: true });

  return {
    id,
    name,
    mode, // 'solo' | 'versus'
    players: halves.length,
    accent,
    model, // { key, offset }: .glb de la mesa y su colocación (rotación 90° y MODEL_SCALE)
    table: { width, length: TABLE.length },
    halves: halves.map(({ player, side, accent, centerX, flipperMidX, lane, laneTop, spawn, boost, padSpots }) => ({ player, side, accent, centerX, flipperMidX, lane, laneTop, spawn, boost, padSpots })),
    walls: [
      outer('wall-left', -hw - T / 2),
      outer('wall-right', hw + T / 2),
      { id: 'wall-top', pos: [0, WALL_HEIGHT / 2, -hl - T / 2], size: [width + T * 2, WALL_HEIGHT, T], rotY: 0, rail: true },
      ...halves.flatMap((half) => half.walls),
      ...extraWalls,
    ],
    bumpers: [...halves.flatMap((half) => half.bumpers), ...extraBumpers],
    flippers: halves.flatMap((half) => half.flippers),
    plungers: halves.map((half) => half.plunger),
    ball: { radius: 0.35 },
  };
}

export const LEVEL_LAYOUTS = Object.freeze({
  // Máquina 1: Solitario — modelo 1 de Blender (inside1Player.glb).
  machine1: createLayout({
    id: 'machine1',
    name: 'Nebulosa',
    mode: 'solo',
    accent: PALETTE.blue,
    model: { key: 'inside1', offset: [-0.98, 3.507, 2.8175], shell: 'shell1' },
    halves: [placeHalf(PLAYFIELD_SOLO, { player: 0, side: 0, accent: PALETTE.blue })],
  }),

  // Máquina 2: Multijugador — modelo 2 de Blender (inside2Players.glb): dos mesas que comparten la zona de arriba.
  machine2: createLayout({
    id: 'machine2',
    name: 'Púlsar',
    mode: 'versus',
    accent: PALETTE.magenta,
    model: { key: 'inside2', offset: [0, 0.35, 0.476], shell: 'shell2' },
    halves: [
      placeHalf(PLAYFIELD_VERSUS_J1, { player: 0, side: -1, accent: PALETTE.blue }),
      placeHalf(PLAYFIELD_VERSUS_J2, { player: 1, side: 1, accent: PALETTE.red }),
    ],
    extraBumpers: [
      { id: 'center-tri', pos: [0, -2.29], radius: 0.98, sides: 3, points: 250, color: PALETTE.violet },
      { id: 'center-star', pos: [0, -7.61], radius: 0.35, points: 50, star: true, color: PALETTE.amber },
    ],
    // Isla central (solo física): tapa el hueco muerto entre las dos guías interiores.
    // Sin Núcleo: la zona central que separa las dos mesas queda libre (sin agujero negro). El Núcleo
    // tapaba el hueco en "V" que dejan los dos postes centrales; sin él, la bola caía ahí y no salía.
    // Lo cubre un "tejado" (solo física) de dos losas tangentes a los postes: la bola rueda hacia
    // una de las dos mesas.
    extraWalls: [
      { id: 'island', pos: [0, WALL_HEIGHT / 2, 7.5], size: [1.8, WALL_HEIGHT, 11], rotY: 0, hidden: true },
      { id: 'center-roof-l', pos: [-0.778, WALL_HEIGHT / 2, 0.444], size: [2.012, WALL_HEIGHT, 0.8], rotY: -2.8412, hidden: true },
      { id: 'center-roof-r', pos: [0.678, WALL_HEIGHT / 2, 0.434], size: [1.997, WALL_HEIGHT, 0.8], rotY: -0.2894, hidden: true },
    ],
  }),
});

// ===========================================================================
// Utilidades
// ===========================================================================

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// --- Marcador sci-fi (mismo lenguaje visual que el menú: Bungee + neón + paneles oscuros) ---
const SCREEN_PALETTE = Object.freeze({
  cyan: '#35f0ff',
  magenta: '#ff3df2',
  amber: '#ffc247',
  violet: '#8a5cff',
  pink: '#e58cff',
  red: '#ff4d6d',
  ink: '#f3eeff',
  dim: '#b2a8e0',
  bg0: '#06041a',
  bg1: '#0e0a2e',
  bg2: '#1b1450',
  panel: '#1c1558',
  black: '#080520',
});

const SCREEN_FONT_DISPLAY = '"Bungee", "Arial Black", Impact, sans-serif';
const SCREEN_FONT_BODY = '"Chakra Petch", "Segoe UI", system-ui, sans-serif';

function roundedRect(ctx, x, y, w, h, r) {
  const radius = Math.max(0, Math.min(r, w / 2, h / 2));
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.lineTo(x + w - radius, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + radius);
  ctx.lineTo(x + w, y + h - radius);
  ctx.quadraticCurveTo(x + w, y + h, x + w - radius, y + h);
  ctx.lineTo(x + radius, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - radius);
  ctx.lineTo(x, y + radius);
  ctx.quadraticCurveTo(x, y, x + radius, y);
  ctx.closePath();
}

function fillRounded(ctx, x, y, w, h, r, fill) {
  roundedRect(ctx, x, y, w, h, r);
  ctx.fillStyle = fill;
  ctx.fill();
}

function strokeRounded(ctx, x, y, w, h, r, stroke, lineWidth = 2) {
  roundedRect(ctx, x, y, w, h, r);
  ctx.strokeStyle = stroke;
  ctx.lineWidth = lineWidth;
  ctx.stroke();
}

function drawPill(ctx, text, x, y, { accent, width = null, align = 'left', font = SCREEN_FONT_BODY, size = 18, color = accent } = {}) {
  const padX = size * 0.85;
  ctx.font = `600 ${Math.round(size)}px ${font}`;
  const textWidth = ctx.measureText(text).width;
  const w = width ?? textWidth + padX * 2;
  const h = size * 1.55;
  const left = align === 'right' ? x - w : align === 'center' ? x - w / 2 : x;
  const top = y - h / 2;

  ctx.save();
  ctx.shadowColor = accent;
  ctx.shadowBlur = 12;
  fillRounded(ctx, left, top, w, h, h / 2, SCREEN_PALETTE.black);
  ctx.shadowBlur = 0;
  strokeRounded(ctx, left, top, w, h, h / 2, accent, 1.6);
  ctx.fillStyle = color;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, left + w / 2, y + 1, w - padX * 0.7);
  ctx.restore();
  return { left, right: left + w, width: w, height: h };
}

function drawScreenPanel(ctx, w, h, accent) {
  ctx.save();
  ctx.shadowColor = accent;
  ctx.shadowBlur = 22;
  fillRounded(ctx, 12, 12, w - 24, h - 24, h * 0.09, SCREEN_PALETTE.bg1);
  ctx.restore();

  ctx.save();
  roundedRect(ctx, 12, 12, w - 24, h - 24, h * 0.09);
  ctx.clip();
  const bg = ctx.createLinearGradient(0, 0, w, h);
  bg.addColorStop(0, SCREEN_PALETTE.bg0);
  bg.addColorStop(0.45, SCREEN_PALETTE.bg2);
  bg.addColorStop(1, SCREEN_PALETTE.panel);
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, w, h);

  // Brillo superior + rejilla tenue + scanlines: pantalla arcade sci-fi sin tapar los dígitos.
  const shine = ctx.createLinearGradient(0, 0, 0, h * 0.45);
  shine.addColorStop(0, 'rgba(255,255,255,0.16)');
  shine.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.fillStyle = shine;
  ctx.fillRect(0, 0, w, h * 0.45);
  ctx.strokeStyle = 'rgba(53,240,255,0.055)';
  ctx.lineWidth = 1;
  for (let x = 32; x < w - 32; x += 48) {
    ctx.beginPath();
    ctx.moveTo(x, 24);
    ctx.lineTo(x, h - 24);
    ctx.stroke();
  }
  ctx.fillStyle = 'rgba(0,0,0,0.16)';
  for (let y = 8; y < h; y += 8) ctx.fillRect(0, y, w, 1);
  ctx.restore();

  ctx.save();
  ctx.shadowColor = accent;
  ctx.shadowBlur = 18;
  strokeRounded(ctx, 12, 12, w - 24, h - 24, h * 0.09, accent, 4);
  ctx.restore();

  // Acentos de esquina, inspirados en la marquesina neón del menú.
  ctx.save();
  ctx.strokeStyle = accent;
  ctx.lineWidth = 3;
  ctx.shadowColor = accent;
  ctx.shadowBlur = 12;
  const corner = h * 0.12;
  const inset = 24;
  ctx.beginPath(); ctx.moveTo(inset, inset + corner); ctx.lineTo(inset, inset); ctx.lineTo(inset + corner, inset); ctx.stroke();
  ctx.beginPath(); ctx.moveTo(w - inset - corner, inset); ctx.lineTo(w - inset, inset); ctx.lineTo(w - inset, inset + corner); ctx.stroke();
  ctx.beginPath(); ctx.moveTo(inset, h - inset - corner); ctx.lineTo(inset, h - inset); ctx.lineTo(inset + corner, h - inset); ctx.stroke();
  ctx.beginPath(); ctx.moveTo(w - inset - corner, h - inset); ctx.lineTo(w - inset, h - inset); ctx.lineTo(w - inset, h - inset - corner); ctx.stroke();
  ctx.restore();

  // Rail neón inferior.
  ctx.save();
  ctx.strokeStyle = accent;
  ctx.lineWidth = 2;
  ctx.shadowColor = accent;
  ctx.shadowBlur = 12;
  ctx.beginPath();
  ctx.moveTo(w * 0.18, h - 28);
  ctx.lineTo(w * 0.82, h - 28);
  ctx.stroke();
  ctx.restore();
}

/** Libera lo creado para un nivel. Lo marcado con userData.shared es del modelo cargado y se reutiliza. */
function disposeObject(root) {
  root.traverse((obj) => {
    if (obj.userData.shared) return;
    obj.geometry?.dispose();
    const materials = Array.isArray(obj.material) ? obj.material : obj.material ? [obj.material] : [];
    for (const material of materials) {
      if (!material.userData.sharedMap) material.map?.dispose();
      material.dispose();
    }
  });
}

// ===========================================================================
// SceneManager
// ===========================================================================

export class SceneManager {
  #machines = new Map(); // id -> { id, group, mesh, material, glow, basePosition, labelY, hover, hoverTarget }
  #pickables = [];
  #level = null; // { machineId, group, bumpers: Map<id, { material, ring, flash }> }
  #mode = 'menu'; // 'menu' | 'flying' | 'game' | 'screen'  (decide cómo reaccionar al resize)
  #activeMachineId = null;
  #activeScreenId = null;
  #cameraFlight = null; // { tween, resolve }
  #helperCamera = new THREE.PerspectiveCamera();
  #raycaster = new THREE.Raycaster();
  #tablePlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
  #tmpVec = new THREE.Vector3();
  #stars = null; // fondo espacial (solo si no hay sala del menú)
  #planet = null;
  #menuRoom = null; // sala de menu.glb
  #menuLights = null; // luces de relleno del pasillo (se ocultan en partida)
  #menuAsteroids = [];
  #menuScreens = new Map(); // pageId -> { material, baseIntensity, glowBoost, hover, hoverTarget }
  #sharedTextures = null; // { blob, glow, env }: se crean una vez y no se liberan
  #launcherTexture = null; // imagen del agujero negro lanzador (black-hole.jpg) recortada en círculo
  #padGlow = {}; // color de neón de cada multiplicador (para su halo)
  #modelSizes = new Map(); // tamaño de cada modelo cargado (se mide una sola vez)
  #cabinetFits = new Map(); // machineId -> { matrix, box, buttons, leds, screens }: caja vacía alrededor de la mesa
  #glassMaterials = []; // materiales clonados del tubo del carril (se liberan con el nivel)
  #built = false;
  models = {}; // .glb cargados: room, machine1, machine2, inside1, inside2... (null si fallan)
  roomModel = null; // sala del menú (menu.glb)

  /** @param {{ aspect: number }} options */
  constructor({ aspect }) {
    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(PALETTE.space);
    this.scene.fog = new THREE.Fog(PALETTE.space, 45, 170);

    this.camera = new THREE.PerspectiveCamera(50, aspect, 0.1, 600);
    this.#setupLights();
  }

  // ------------------------------------------------------------------------
  // Carga de assets
  // ------------------------------------------------------------------------

  /**
   * Carga los modelos de Blender (muebles del menú y mesas de juego) y construye la escena.
   * Si un .glb falla, esa pieza usa su placeholder y el juego sigue funcionando.
   * @param {(progress: number) => void} onProgress  Valor 0..1
   */
  async loadAssets(onProgress = () => {}) {
    const manager = new THREE.LoadingManager();
    manager.onProgress = (_url, loaded, total) => onProgress((loaded / total) * 0.95);
    const loader = new GLTFLoader(manager);

    // Con Vite, los archivos de src/assets se referencian así (cadena literal para que los empaquete).
    // Una lista de URLs = alternativas: se usa la primera que cargue.
    const files = {
      room: new URL('../assets/models/menu.glb', import.meta.url).href, // sala del menú
      // Muebles del menú. Arcade*.glb y *Mode.glb son el mismo mueble (misma mesa y mismas
      // piezas: la caja vacía se coloca igual con cualquiera de los dos).
      machine1: [
        new URL('../assets/models/Arcade1Player.glb', import.meta.url).href,
        new URL('../assets/models/1PlayerMode.glb', import.meta.url).href,
      ],
      machine2: [
        new URL('../assets/models/Arcade2Players.glb', import.meta.url).href,
        new URL('../assets/models/2PlayersMode.glb', import.meta.url).href,
      ],
      inside1: new URL('../assets/models/inside1Player.glb', import.meta.url).href, // modelo 1: mesa
      inside2: new URL('../assets/models/inside2Players.glb', import.meta.url).href, // modelo 2: mesa
      shell1: new URL('../assets/models/Maquina1PlayerVacia.glb', import.meta.url).href, // caja vacía del mueble 1 (en partida)
      shell2: new URL('../assets/models/Maquina2PlayerVacia.glb', import.meta.url).href, // caja vacía del mueble 2 (en partida)
      boost: new URL('../assets/models/boost.glb', import.meta.url).href, // pista de impulso
      blackHole: new URL('../assets/models/blackHole.glb', import.meta.url).href, // agujero negro (teletransporte)
      // Multiplicadores de puntos. OJO: en los .glb el texto de x0.25 y x0.5 está cambiado
      // (multiplier_x0.25.glb pone "x0.5" y multiplier_x0.5.glb pone "x0.25"): se cruzan aquí
      // para que el número que se ve sea siempre el que se aplica.
      'x0.25': new URL('../assets/models/multiplier_x0.5.glb', import.meta.url).href,
      'x0.5': new URL('../assets/models/multiplier_x0.25.glb', import.meta.url).href,
      x2: new URL('../assets/models/multiplier_x2.glb', import.meta.url).href,
      x4: new URL('../assets/models/multiplier_x4.glb', import.meta.url).href,
    };
    const minTime = sleep(900); // que la pantalla de carga no sea un parpadeo
    // Imagen del lanzador (solo el lanzador la usa; los agujeros negros de teletransporte usan blackHole.glb).
    const launcherImage = new THREE.ImageLoader(manager)
      .loadAsync(new URL('../assets/black-hole.jpg', import.meta.url).href)
      .catch((error) => {
        console.warn('[VitroBall] No se pudo cargar black-hole.jpg (lanzador).', error);
        return null;
      });
    const loadFirst = async (key, urls) => {
      for (const url of [].concat(urls)) {
        try {
          return [key, (await loader.loadAsync(url)).scene];
        } catch (error) {
          console.warn(`[VitroBall] No se pudo cargar ${url}.`, error);
        }
      }
      return [key, null]; // sin modelo: se usa el placeholder
    };
    // Como máximo 4 modelos a la vez: descargar/parsear los 13 de golpe congela
    // el hilo principal justo al arrancar la cinemática de la pantalla de carga.
    const queue = Object.entries(files);
    const entries = [];
    const workers = Array.from({ length: 4 }, async () => {
      while (queue.length) {
        const [key, urls] = queue.shift();
        entries.push(await loadFirst(key, urls));
      }
    });
    await Promise.all(workers);
    this.models = Object.fromEntries(entries);
    this.roomModel = this.models.room;

    // Los neones vienen de Blender con emisión 5-9 (pensada para Eevee): con el bloom del
    // juego saturan la imagen. Se limitan, más en las mesas para que la bola se lea bien.
    // Los muebles del menú (machine1/2) y la sala no se limitan aquí: se atenúan en proporción
    // (MENU_MACHINES.brightness y MENU_ROOM_EMISSIVE) al montar el menú.
    const emissiveCap = { shell1: 2, shell2: 2, inside1: 1.1, inside2: 1.1, boost: 0.9, blackHole: 1.6, 'x0.25': 0.85, 'x0.5': 0.85, x2: 0.85, x4: 0.85 };
    for (const [key, model] of Object.entries(this.models)) {
      if (!(key in emissiveCap)) continue;
      model?.traverse((obj) => {
        if (obj.material?.emissiveIntensity > emissiveCap[key]) obj.material.emissiveIntensity = emissiveCap[key];
      });
    }

    // Multiplicadores: el disco de neón viene con color base blanco y con la luz y el bloom se
    // quemaba en blanco tapando el número. Se oscurece (tono de su neón) para que el número
    // negro contraste y se lea.
    // x2 y x4 no brillaban: su neón es púrpura (0.21, 0, 1) y el azul apenas aporta luminancia,
    // así que con la misma intensidad que el naranja de x0.5/x0.25 quedaban por debajo del umbral
    // del bloom. Se sube su intensidad (hasta 1,7: más alto el azul se satura y el disco se vuelve
    // blanco, tapando el número) y cada multiplicador lleva además un halo de luz de su color.
    const PAD_LUMINANCE = 0.4; // ≈ la del naranja de x0.5/x0.25, que ya brillaba sin tapar el número
    for (const key of ['x0.25', 'x0.5', 'x2', 'x4']) {
      this.models[key]?.traverse((obj) => {
        if (!obj.isMesh || !obj.material.name.startsWith('neon')) return;
        const { emissive } = obj.material;
        const luminance = 0.2126 * emissive.r + 0.7152 * emissive.g + 0.0722 * emissive.b;
        obj.material.emissiveIntensity = THREE.MathUtils.clamp(PAD_LUMINANCE / (luminance || 1), 0.85, 1.7);
        obj.material.color.copy(emissive).multiplyScalar(0.25);
        this.#padGlow[key] = emissive.clone();
      });
    }
    this.#launcherTexture = this.#makeLauncherTexture(await launcherImage);

    await minTime;

    for (const layout of Object.values(LEVEL_LAYOUTS)) this.#fitCabinet(layout);
    this.#buildMenuScene();
    onProgress(1);
  }

  // ------------------------------------------------------------------------
  // Escena del menú
  // ------------------------------------------------------------------------

  #setupLights() {
    this.scene.add(new THREE.AmbientLight(0x7a6cff, 1.1));

    const key = new THREE.DirectionalLight(0xdde6ff, 2.2);
    key.position.set(8, 20, 14);
    this.scene.add(key);

    const rim = new THREE.DirectionalLight(PALETTE.magenta, 1.2);
    rim.position.set(-12, 8, -10);
    this.scene.add(rim);
  }

  #buildMenuScene() {
    if (this.#built) return;
    this.#built = true;

    this.#buildMenuRoom();
    if (!this.#menuRoom) {
      // Sin menu.glb: fondo espacial de siempre (rejilla neón, estrellas y planeta).
      const grid = new THREE.GridHelper(180, 90, PALETTE.magenta, 0x2a1f6b);
      grid.position.y = -0.01; // a ras del suelo de las máquinas
      grid.material.transparent = true;
      grid.material.opacity = 0.4;
      this.scene.add(grid);
      this.#createStarfield();
      this.#createPlanet();
    }

    for (const id of MACHINE_IDS) this.#createMachine(id, MENU_MACHINES[id]);

    const pose = this.#getMenuPose();
    this.#placeMenuRoom(pose);
    this.#snapCamera(pose);
  }

  /**
   * Añade la sala de menu.glb como decorado del menú. Solo se transforma el
   * grupo contenedor: las máquinas y el resto del modelo quedan donde están.
   */
  #buildMenuRoom() {
    if (!this.roomModel) return;

    // Las luces y pantallas del GLB vienen con emisivos muy altos (5-6x).
    // Se atenúan una sola vez por material para no saturar la escena.
    const seenMaterials = new Set();
    this.roomModel.traverse((obj) => {
      if (!obj.isMesh) return;
      const materials = Array.isArray(obj.material) ? obj.material : obj.material ? [obj.material] : [];
      for (const material of materials) {
        if (material.emissiveIntensity === undefined || seenMaterials.has(material)) continue;
        seenMaterials.add(material);
        material.emissiveIntensity *= MENU_ROOM_EMISSIVE;
      }
    });

    // Carteles interactivos: el cartel de "Cómo jugar" abre su página y el de
    // "Historia" la suya. Se clona el material del cartel para poder subir su
    // emisivo solo mientras el cursor está encima.
    this.#menuScreens.clear();
    this.roomModel.traverse((obj) => {
      if (!obj.isMesh) return;
      const materials = Array.isArray(obj.material) ? obj.material : obj.material ? [obj.material] : [];
      const cartel = materials.find((material) => MENU_SCREEN_PAGES[material.name]);
      if (!cartel) return;

      const pageId = MENU_SCREEN_PAGES[cartel.name];
      const glowMaterial = cartel.clone();
      const baseIntensity = glowMaterial.emissiveIntensity ?? 0.2;
      glowMaterial.emissiveIntensity = baseIntensity;

      obj.material = Array.isArray(obj.material)
        ? obj.material.map((material) => (material === cartel ? glowMaterial : material))
        : glowMaterial;
      obj.userData.menuPage = pageId;
      this.#pickables.push(obj);
      this.#menuScreens.set(pageId, {
        object: obj,
        material: glowMaterial,
        baseIntensity,
        glowBoost: Math.max(0.3, baseIntensity * 2),
        hover: 0,
        hoverTarget: 0,
      });
    });

    // Los asteroides quedan muy lejos y la niebla de la escena los borraba.
    // Se desactiva la niebla solo en sus materiales y se guardan sus datos
    // para animarlos con una deriva suave, sin tocar las ventanas.
    this.#menuAsteroids = [];
    this.roomModel.traverse((obj) => {
      if (!obj.isMesh || !/^Asteroide/.test(obj.name)) return;
      const materials = Array.isArray(obj.material) ? obj.material : obj.material ? [obj.material] : [];
      for (const material of materials) {
        if (material.fog === false) continue;
        material.fog = false;
        material.needsUpdate = true;
      }
      this.#menuAsteroids.push({
        mesh: obj,
        basePosition: obj.position.clone(),
        baseRotation: obj.rotation.clone(),
        phase: Math.random() * Math.PI * 2,
        speed: THREE.MathUtils.randFloat(0.28, 0.55),
        amplitude: THREE.MathUtils.randFloat(1.0, 2.1),
        depth: THREE.MathUtils.randFloat(0.08, 0.18),
        spin: new THREE.Vector3(
          THREE.MathUtils.randFloat(-0.07, 0.07),
          THREE.MathUtils.randFloat(-0.09, 0.09),
          THREE.MathUtils.randFloat(-0.06, 0.06)
        ),
      });
    });

    const group = new THREE.Group();
    group.name = 'menu-room';
    group.rotation.y = MENU_ROOM.rotationY;
    group.add(this.roomModel);

    // Luz fría situada fuera de la ventana, apuntando hacia el espacio. Al
    // estar delante de los asteroides, ilumina la cara que mira al menú.
    const exterior = new THREE.SpotLight(0xa8c8ff, 900, 500, 1.15, 1, 1.6);
    exterior.position.set(-10, 18, 0);
    exterior.target.position.set(-115, 14, 0);
    group.add(exterior, exterior.target);

    this.scene.add(group);
    this.#menuRoom = group;

    // Relleno del pasillo: el modelo solo trae materiales emisivos, así que
    // estas luces dan volumen al suelo, paredes y máquinas. Solo en el menú:
    // en partida se ocultan con la sala y no cuestan nada a la mesa.
    this.#menuLights = new THREE.Group();
    for (const z of [14, -6]) {
      const fill = new THREE.PointLight(0x9fb8ff, 80, 55, 2);
      fill.position.set(0, 11, z);
      this.#menuLights.add(fill);
    }
    this.scene.add(this.#menuLights);
  }

  /**
   * Coloca la sala según el encuadre del menú: la entrada queda detrás de la
   * cámara y el fondo se extiende por detrás de las máquinas. En móvil la
   * cámara se aleja mucho, así que la sala se escala para no quedarse fuera.
   */
  #placeMenuRoom(pose) {
    if (!this.#menuRoom) return;
    const distance = pose.position.z;
    const scale = (distance + MENU_ROOM.backGap + MENU_ROOM.frontPadding) / MENU_ROOM.depth;
    this.#menuRoom.scale.setScalar(scale);
    // El origen del GLB está en el extremo de la ventana/impresoras. Se ancla
    // delante de las máquinas y la sala se extiende hasta detrás de la cámara.
    this.#menuRoom.position.set(0, -MENU_ROOM.floorTop * scale, -MENU_ROOM.frontPadding);
  }

  /** Muestra u oculta el decorado del menú (sala, sus luces y las máquinas). */
  #setMenuVisible(visible) {
    if (this.#menuRoom) this.#menuRoom.visible = visible;
    if (this.#menuLights) this.#menuLights.visible = visible;
    for (const { group } of this.#machines.values()) group.visible = visible;
  }

  /** Muestra u oculta solo `Techo` y `Luz` de menu.glb. */
  #setMenuRoomPartsVisible(visible) {
    for (const name of ['Techo', 'Luz']) {
      const object = this.#menuRoom?.getObjectByName(name);
      if (object) object.visible = visible;
    }
  }

  #createStarfield() {
    const count = 1600;
    const positions = new Float32Array(count * 3);
    const colors = new Float32Array(count * 3);
    const tint = [new THREE.Color(0xffffff), new THREE.Color(0xbfe9ff), new THREE.Color(0xffd0fb)];

    for (let i = 0; i < count; i++) {
      // Punto aleatorio sobre una cáscara esférica, lejos de la cámara.
      const radius = 140 + Math.random() * 180;
      const theta = Math.random() * Math.PI * 2;
      const phi = Math.acos(2 * Math.random() - 1);
      positions[i * 3] = radius * Math.sin(phi) * Math.cos(theta);
      positions[i * 3 + 1] = radius * Math.cos(phi);
      positions[i * 3 + 2] = radius * Math.sin(phi) * Math.sin(theta);
      tint[i % 3].toArray(colors, i * 3);
    }

    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3));

    this.#stars = new THREE.Points(
      geometry,
      new THREE.PointsMaterial({ size: 1.6, vertexColors: true, sizeAttenuation: true, fog: false, transparent: true, opacity: 0.9, depthWrite: false })
    );
    this.scene.add(this.#stars);
  }

  #createPlanet() {
    const group = new THREE.Group();
    group.position.set(-70, 30, -150);

    group.add(
      new THREE.Mesh(
        new THREE.SphereGeometry(16, 40, 40),
        new THREE.MeshStandardMaterial({ color: 0x2b1a78, emissive: PALETTE.violet, emissiveIntensity: 0.35, roughness: 0.8, fog: false })
      )
    );

    const ring = new THREE.Mesh(
      new THREE.RingGeometry(21, 30, 80),
      new THREE.MeshBasicMaterial({ color: PALETTE.magenta, side: THREE.DoubleSide, transparent: true, opacity: 0.45, fog: false })
    );
    ring.rotation.x = Math.PI / 2.4;
    group.add(ring);

    this.#planet = group;
    this.scene.add(group);
  }

  /**
   * Máquina del menú: copia del mueble arcade de Blender, centrada, apoyada en
   * el suelo y girada según MENU_MACHINES. Una caja invisible del mismo tamaño
   * sirve para el raycasting (barato y estable). Sin modelo, se usa el
   * placeholder de siempre: una caja con aristas neón.
   */
  #createMachine(id, config) {
    const group = new THREE.Group();
    group.position.set(config.x, config.y, config.z);
    // La rotación va en el grupo: el modelo ya está centrado sobre ese origen.
    group.rotation.y = config.rotationY;
    group.rotation.z = config.roll;

    const source = this.models[id];
    let mesh;
    let material = null; // solo el placeholder: su emisivo sube con el hover
    let labelY = 3.2;

    if (source) {
      // Se clona el modelo para que cada máquina tenga sus propios transforms
      // (el original sigue sirviendo de referencia para colocar la caja en partida).
      const model = source.clone(true);
      const bounds = new THREE.Box3().setFromObject(model);
      const size = bounds.getSize(new THREE.Vector3());
      const center = bounds.getCenter(new THREE.Vector3());
      const scale = config.height / size.y;
      model.scale.setScalar(scale);
      // El offset se aplica después del escalado (T * S), por eso se multiplica por scale.
      model.position.set(-center.x * scale, -bounds.min.y * scale, -center.z * scale);

      // Se atenúa el emisivo del GLB sin multiplicar dos veces materiales compartidos.
      const seenMaterials = new Set();
      model.traverse((obj) => {
        if (!obj.isMesh) return;
        const materials = Array.isArray(obj.material) ? obj.material : obj.material ? [obj.material] : [];
        for (const mat of materials) {
          if (mat.emissiveIntensity === undefined || seenMaterials.has(mat)) continue;
          seenMaterials.add(mat);
          mat.emissiveIntensity *= config.brightness ?? 1;
        }
      });

      const hitSize = size.clone().multiplyScalar(scale);
      mesh = new THREE.Mesh(new THREE.BoxGeometry(hitSize.x, hitSize.y, hitSize.z), new THREE.MeshBasicMaterial({ visible: false }));
      mesh.position.y = hitSize.y / 2;
      labelY = config.height + 0.8;
      group.add(model, mesh);
    } else {
      material = new THREE.MeshStandardMaterial({ color: PALETTE.panel, emissive: config.color, emissiveIntensity: 0.12, metalness: 0.6, roughness: 0.35 });
      const geometry = new THREE.BoxGeometry(6, 2.4, 11);
      mesh = new THREE.Mesh(geometry, material);
      mesh.position.y = 1.2;
      // Panel luminoso sobre la tapa: sugiere la mesa de juego.
      const top = new THREE.Mesh(
        new THREE.PlaneGeometry(4.6, 9.6),
        new THREE.MeshBasicMaterial({ color: config.color, transparent: true, opacity: 0.2, depthWrite: false })
      );
      top.rotation.x = -Math.PI / 2;
      top.position.y = 2.41;
      const edges = new THREE.LineSegments(new THREE.EdgesGeometry(geometry), new THREE.LineBasicMaterial({ color: config.color }));
      edges.position.y = 1.2;
      group.add(mesh, edges, top);
    }
    mesh.userData.machineId = id;

    const glow = new THREE.PointLight(config.color, config.glowIntensity, 22, 2);
    glow.position.set(0, config.height * 0.5, 3);
    group.add(glow);
    this.scene.add(group);

    this.#pickables.push(mesh);
    this.#machines.set(id, {
      id,
      group,
      mesh,
      material,
      glow,
      color: config.color,
      baseColor: new THREE.Color(config.color),
      hoverColor: new THREE.Color(config.hoverColor ?? config.color),
      glowIntensity: config.glowIntensity,
      basePosition: group.position.clone(),
      labelY,
      hover: 0,
      hoverTarget: 0,
    });
  }

  // ------------------------------------------------------------------------
  // Interacción (raycasting) y proyección a pantalla
  // ------------------------------------------------------------------------

  /**
   * ¿Qué elemento interactivo hay bajo el cursor? (máquina o cartel de la sala)
   * @param {number} ndcX  -1..1
   * @param {number} ndcY  -1..1
   * @returns {{ type: 'machine'|'page', id: string } | null}
   */
  pickMenuTarget(ndcX, ndcY) {
    if (this.#level) return null; // en partida el menú está oculto
    this.#raycaster.setFromCamera({ x: ndcX, y: ndcY }, this.camera);
    const hit = this.#raycaster.intersectObjects(this.#pickables, false)[0]?.object;
    if (!hit) return null;
    if (hit.userData.menuPage) return { type: 'page', id: hit.userData.menuPage };
    if (hit.userData.machineId) return { type: 'machine', id: hit.userData.machineId };
    return null;
  }

  /**
   * ¿Qué máquina hay bajo el cursor?
   * @param {number} ndcX  -1..1
   * @param {number} ndcY  -1..1
   * @returns {string|null}
   */
  pick(ndcX, ndcY) {
    const target = this.pickMenuTarget(ndcX, ndcY);
    return target?.type === 'machine' ? target.id : null;
  }

  /**
   * Punto de la mesa bajo el cursor/dedo, en coordenadas del layout ([x, z]
   * con el centro de la mesa en 0,0). Sirve para saber qué flipper se toca
   * sin depender de cómo esté girada la cámara.
   * @returns {{ x: number, z: number } | null}
   */
  pickTablePoint(ndcX, ndcY) {
    if (!this.#level) return null;
    this.#raycaster.setFromCamera({ x: ndcX, y: ndcY }, this.camera);
    const hit = this.#raycaster.ray.intersectPlane(this.#tablePlane, this.#tmpVec);
    if (!hit) return null;
    const origin = this.#level.group.position;
    return { x: hit.x - origin.x, z: hit.z - origin.z };
  }

  /** Resalta la máquina o cartel indicado (null = ninguno). */
  setHoveredTarget(target) {
    const machineId = target?.type === 'machine' ? target.id : null;
    const pageId = target?.type === 'page' ? target.id : null;
    for (const machine of this.#machines.values()) {
      machine.hoverTarget = machine.id === machineId ? 1 : 0;
    }
    for (const [page, screen] of this.#menuScreens) {
      screen.hoverTarget = page === pageId ? 1 : 0;
    }
  }

  /** Resalta una máquina (null = ninguna). */
  setHovered(id) {
    this.setHoveredTarget(id ? { type: 'machine', id } : null);
  }

  /**
   * Posición en píxeles del punto de anclaje de la etiqueta de una máquina.
   * La UI usa este dato para colocar el texto HTML encima de la máquina.
   */
  projectToScreen(id, width, height) {
    const machine = this.#machines.get(id);
    if (!machine) return { x: 0, y: 0, visible: false };

    // Se ancla a la posición base (no a la oscilación de la máquina) para que el botón no tiemble.
    this.#tmpVec.set(machine.basePosition.x, machine.basePosition.y + machine.labelY, machine.basePosition.z).project(this.camera);
    return {
      x: (this.#tmpVec.x * 0.5 + 0.5) * width,
      y: (-this.#tmpVec.y * 0.5 + 0.5) * height,
      visible: this.#tmpVec.z < 1 && Math.abs(this.#tmpVec.x) < 1.2 && Math.abs(this.#tmpVec.y) < 1.2,
    };
  }

  // ------------------------------------------------------------------------
  // Cámara
  // ------------------------------------------------------------------------

  /** Pose de la cámara en el menú: encuadra las dos máquinas (también en móvil vertical). */
  #getMenuPose() {
    const tanHalf = Math.tan(THREE.MathUtils.degToRad(this.camera.fov / 2));
    const distForWidth = 13.5 / (tanHalf * this.camera.aspect);
    const distance = Math.max(MENU_CAMERA_DISTANCE, distForWidth);
    return {
      // La altura se mantiene fija: si se multiplica por la distancia, al
      // alejar la cámara sube hasta el techo de la sala.
      position: new THREE.Vector3(0, MENU_CAMERA_HEIGHT, distance),
      target: new THREE.Vector3(0, 4.5, 0),
      up: new THREE.Vector3(0, 1, 0),
    };
  }

  /**
   * Pose cenital (vista de pájaro) sobre la mesa de una máquina.
   * En multijugador la mesa es doble de ancha: J1 a la izquierda y J2 a la derecha.
   */
  #getTopDownPose(machineId) {
    const base = this.#machines.get(machineId).basePosition;
    const { table } = LEVEL_LAYOUTS[machineId];
    const tanHalf = Math.tan(THREE.MathUtils.degToRad(this.camera.fov / 2));
    // Margen extra arriba/abajo: deja sitio al HUD (puntuaciones y ayuda de teclas).
    const fit = this.#cabinetFits.get(machineId);
    if (fit) {
      // Zoom ajustado a la pantalla: la cámara baja todo lo posible sin cortar la mesa,
      // las pantallas del marcador, los LEDs ni los botones (cálculo exacto en perspectiva:
      // lo más alto, como el marcador, se ve más grande). Abajo queda sitio para la ayuda.
      const pts = fit.focus;
      const xs = pts.map((p) => p.x);
      const zs = pts.map((p) => p.z);
      const cx = (Math.min(...xs) + Math.max(...xs)) / 2;
      const bottom = Math.max(...zs) + 2.2; // franja de la ayuda de teclas (no tapa los flippers)
      const cz = (Math.min(...zs) + bottom) / 2;
      const margin = 0.97;
      const tanX = tanHalf * this.camera.aspect * margin;
      const tanZ = tanHalf * margin;
      let height = 0;
      for (const p of [...pts, new THREE.Vector3(cx, 0, bottom)]) {
        height = Math.max(height, p.y + Math.abs(p.x - cx) / tanX, p.y + Math.abs(p.z - cz) / tanZ);
      }
      // La mesa se coloca en basePosition (incluida su z de menú): la vista se centra ahí.
      return {
        position: new THREE.Vector3(base.x + cx, base.y + height, base.z + cz),
        target: new THREE.Vector3(base.x + cx, base.y, base.z + cz),
        up: new THREE.Vector3(0, 0, -1),
      };
    }
    const heightForLength = (table.length / 2 + 3) / tanHalf;
    const heightForWidth = (table.width / 2 + 1.5) / (tanHalf * this.camera.aspect);
    return {
      position: new THREE.Vector3(base.x, base.y + Math.max(heightForLength, heightForWidth), base.z),
      target: new THREE.Vector3(base.x, base.y, base.z),
      up: new THREE.Vector3(0, 0, -1), // -Z queda arriba en pantalla
    };
  }

  #poseQuaternion({ position, target, up }) {
    this.#helperCamera.position.copy(position);
    this.#helperCamera.up.copy(up);
    this.#helperCamera.lookAt(target);
    return this.#helperCamera.quaternion.clone();
  }

  #snapCamera(pose) {
    this.camera.up.copy(pose.up);
    this.camera.position.copy(pose.position);
    this.camera.quaternion.copy(this.#poseQuaternion(pose));
  }

  /**
   * Animación de cámara con GSAP. Interpola posición (lerp) y orientación
   * (slerp), lo que funciona incluso al pasar a una vista totalmente vertical.
   * @returns {Promise<boolean>} true si llegó al destino, false si se interrumpió.
   */
  #flyCamera(pose, duration, ease = 'power3.inOut') {
    this.#killCameraFlight();
    this.#mode = 'flying';

    const startPos = this.camera.position.clone();
    const startQuat = this.camera.quaternion.clone();
    const endQuat = this.#poseQuaternion(pose);
    const progress = { t: 0 };

    return new Promise((resolve) => {
      const tween = gsap.to(progress, {
        t: 1,
        duration,
        ease,
        onUpdate: () => {
          this.camera.position.lerpVectors(startPos, pose.position, progress.t);
          this.camera.quaternion.slerpQuaternions(startQuat, endQuat, progress.t);
        },
        onComplete: () => {
          this.#snapCamera(pose);
          this.#cameraFlight = null;
          resolve(true);
        },
      });
      this.#cameraFlight = { tween, resolve };
    });
  }

  #killCameraFlight() {
    if (!this.#cameraFlight) return;
    this.#cameraFlight.tween.kill();
    this.#cameraFlight.resolve(false);
    this.#cameraFlight = null;
  }

  /** Entrada desde la pantalla de carga: la cámara se acerca a las máquinas. */
  async playIntro() {
    const pose = this.#getMenuPose();
    // Arranca dentro del pasillo, junto a la entrada, y se desliza hasta el
    // encuadre del menú. Así no atraviesa las paredes ni el techo de la sala.
    this.#snapCamera({
      position: new THREE.Vector3(pose.position.x + 7, pose.position.y + 3, pose.position.z + 13),
      target: pose.target.clone(),
      up: pose.up.clone(),
    });
    const arrived = await this.#flyCamera(pose, 2.6, 'power2.out');
    if (arrived) this.#mode = 'menu';
  }

  /** Vuelve a la vista del menú. */
  async flyToMenu() {
    const arrived = await this.#flyCamera(this.#getMenuPose(), 1.8);
    if (arrived) {
      this.#mode = 'menu';
      this.#activeScreenId = null;
    }
  }

  /** Vista de pájaro sobre la máquina elegida. */
  async flyToMachine(machineId) {
    this.#activeMachineId = machineId;
    this.#activeScreenId = null;
    setTimeout(() => this.#setMenuRoomPartsVisible(false), 800);
    const arrived = await this.#flyCamera(this.#getTopDownPose(machineId), 2.2);
    if (arrived) this.#mode = 'game';
    return arrived;
  }

  /** Punto intermedio: avanzar recto hacia las máquinas (tramo 1 de la "L"). */
  #getMachinesWaypointPose() {
    return {
      position: new THREE.Vector3(0, 11, 42),
      target: new THREE.Vector3(0, 6, 20),
      up: new THREE.Vector3(0, 1, 0),
    };
  }

  /** Pose frente a un cartel del menú, calculada desde su malla en el mundo. */
  #getScreenPose(pageId) {
    const screen = this.#menuScreens.get(pageId);
    if (!screen?.object) return null;
    screen.object.updateWorldMatrix(true, false);
    const center = new THREE.Box3().setFromObject(screen.object).getCenter(new THREE.Vector3());

    // Coloca la cámara en el lado del pasillo mirando al cartel: hacia el centro (x=0)
    // y ligeramente hacia la entrada (+z), para quedar enfrente sea cual sea su pared.
    const towardHall = new THREE.Vector3(-center.x, 0, 24 - center.z);
    if (towardHall.lengthSq() < 1e-4) towardHall.set(0, 0, 1);
    towardHall.normalize();

    const distance = 12;
    const position = center.clone().addScaledVector(towardHall, distance);
    position.y = Math.max(center.y + 0.5, 9);
    const target = center.clone();
    target.y = Math.max(target.y - 0.2, 6);
    return { position, target, up: new THREE.Vector3(0, 1, 0) };
  }

  /**
   * Vuelo curvo hasta un cartel: avanza hacia las máquinas y gira suavemente hacia la pantalla.
   */
  async flyToScreen(pageId) {
    const screenPose = this.#getScreenPose(pageId);
    if (!screenPose) return false;

    this.#killCameraFlight();
    this.#mode = 'flying';

    const startPos = this.camera.position.clone();
    const startQuat = this.camera.quaternion.clone();
    const endQuat = this.#poseQuaternion(screenPose);
    const control = this.#getMachinesWaypointPose().position; // punto de control (hacia las máquinas)
    const progress = { t: 0 };
    const tmp = new THREE.Vector3();

    return new Promise((resolve) => {
      const tween = gsap.to(progress, {
        t: 1,
        duration: 2.0,
        ease: 'power2.inOut',
        onUpdate: () => {
          const t = progress.t;
          const inv = 1 - t;
          // Bezier cuadrática: curva suave pasando cerca de las máquinas.
          this.camera.position
            .copy(startPos).multiplyScalar(inv * inv)
            .addScaledVector(control, 2 * inv * t)
            .addScaledVector(screenPose.position, t * t);
          // La rotación va un poco retrasada para que primero avance y luego gire.
          const rotT = THREE.MathUtils.smoothstep(t, 0.15, 1);
          this.camera.quaternion.slerpQuaternions(startQuat, endQuat, rotT);
        },
        onComplete: () => {
          this.#snapCamera(screenPose);
          this.#cameraFlight = null;
          this.#mode = 'screen';
          this.#activeScreenId = pageId;
          resolve(true);
        },
      });
      this.#cameraFlight = { tween, resolve };
    });
  }

  /** Mantiene el encuadre correcto al redimensionar la ventana. */
  onResize(aspect) {
    this.camera.aspect = aspect;
    this.camera.updateProjectionMatrix();

    // La sala se reajusta siempre: en partida queda oculta, pero así ya está
    // lista al volver al menú.
    const menuPose = this.#getMenuPose();
    this.#placeMenuRoom(menuPose);

    if (this.#mode === 'menu') this.#snapCamera(menuPose);
    else if (this.#mode === 'game' && this.#activeMachineId) this.#snapCamera(this.#getTopDownPose(this.#activeMachineId));
    else if (this.#mode === 'screen' && this.#activeScreenId) {
      const pose = this.#getScreenPose(this.#activeScreenId);
      if (pose) this.#snapCamera(pose);
    }
  }

  // ------------------------------------------------------------------------
  // Niveles (placeholders específicos de cada mesa)
  // ------------------------------------------------------------------------

  /**
   * Construye la mesa de la máquina elegida. La sala y las máquinas del menú
   * se ocultan y la mesa "se materializa" sobre la máquina elegida.
   * @returns {Promise<{ ball: THREE.Object3D, flippers: Record<string, THREE.Object3D> }>}
   *   Los meshes dinámicos, que physics.js sincronizará con sus cuerpos.
   */
  async loadLevel(machineId) {
    this.unloadLevelImmediately();

    const layout = LEVEL_LAYOUTS[machineId];
    const machine = this.#machines.get(machineId);
    const { group, meshes, bumpers, ball, balls, ballShadow, ballShadows, trails, ownedMaterials, launchers, boosts, pads, cabinet } = this.#buildLevelMeshes(layout);

    group.position.copy(machine.basePosition);
    group.scale.setScalar(0.55);
    this.scene.add(group);
    // Se ocultan la sala y las máquinas del menú: la mesa es larga y podría
    // taparse con el decorado o con la otra máquina.
    this.#setMenuVisible(false);
    this.#level = { machineId, group, bumpers, ball, balls, ballShadow, ballShadows, trails, ownedMaterials, launchers, boosts, pads, cabinet, holes: [] };

    await new Promise((resolve) => {
      gsap.to(group.scale, { x: 1, y: 1, z: 1, duration: 0.7, ease: 'back.out(1.5)', onComplete: resolve });
    });
    return meshes;
  }

  /** Quita la mesa con una animación inversa y vuelve a mostrar el menú. */
  async unloadLevel() {
    if (!this.#level) return;
    const { group } = this.#level;
    await new Promise((resolve) => {
      gsap.to(group.scale, { x: 0.55, y: 0.55, z: 0.55, duration: 0.6, ease: 'power2.in', onComplete: resolve });
    });
    this.unloadLevelImmediately();
  }

  unloadLevelImmediately() {
    if (!this.#level) return;
    const { group } = this.#level;
    gsap.killTweensOf(group.scale);
    this.scene.remove(group);
    disposeObject(group);
    this.#level.cabinet?.leds.forEach((led) => led.meshes.forEach((m) => gsap.killTweensOf(m.material)));
    this.#level.cabinet?.buttons.forEach((b) => gsap.killTweensOf(b.node.position));
    this.#level.cabinet?.screens.forEach((screen) => screen.texture.dispose());
    for (const material of this.#level.ownedMaterials) material.dispose();
    for (const material of this.#glassMaterials.splice(0)) material.dispose();
    this.#setMenuVisible(true);
    setTimeout(() => this.#setMenuRoomPartsVisible(true), 500);
    this.#level = null;
    this.#activeMachineId = null;
  }

  /** Destello de un bumper al recibir un golpe. */
  flashBumper(id) {
    const bumper = this.#level?.bumpers.get(id);
    if (bumper) bumper.flash = 1;
  }

  /**
   * Habilidad Ninja: activa/desactiva el rastro que dejan las bolas invisibles.
   * Hay un rastro por bola (modo coreano: tres), y solo se ve el de las bolas en juego.
   */
  setBallTrail(active) {
    const trails = this.#level?.trails;
    if (!trails) return;
    for (const trail of trails) {
      trail.active = active;
      trail.wasInPlay = false; // al activarse se rellena con la posición actual de su bola
      trail.points.visible = false;
    }
  }

  /** Rellena un rastro con la posición actual de su bola (para que no salga de otro sitio). */
  #resetTrail(trail) {
    const { x, y, z } = trail.ball.position;
    for (let i = 0; i < trail.positions.length; i += 3) trail.positions.set([x, y, z], i);
    trail.points.geometry.attributes.position.needsUpdate = true;
  }

  /**
   * Calcula dónde va la caja vacía (Maquina*Vacia.glb) para que rodee la mesa del juego:
   * una pieza que está igual en el mueble completo y en la mesa suelta da la transformación.
   */
  #fitCabinet(layout) {
    const shell = this.models[layout.model?.shell];
    const full = this.models[layout.id];
    const inside = this.models[layout.model?.key];
    if (!shell || !full || !inside) return;
    const local = (root, name) => {
      root.updateMatrixWorld(true);
      const node = root.getObjectByName(name);
      return node && root.matrixWorld.clone().invert().multiply(node.matrixWorld);
    };
    const ref = 'circular_L'; // (GLTFLoader cambia los espacios del nombre por _)
    const [inTable, inCabinet] = [local(inside, ref), local(full, ref)];
    if (!inTable || !inCabinet) return;
    const table = new THREE.Matrix4().compose(
      new THREE.Vector3(...layout.model.offset),
      new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.PI / 2),
      new THREE.Vector3().setScalar(MODEL_SCALE)
    );
    const matrix = table.multiply(inTable).multiply(inCabinet.invert());

    // Piezas de la caja: botones del frente, LEDs rojos (vidas) y pantallas (marcador).
    shell.updateMatrixWorld(true);
    const gameX = (v) => v.clone().applyMatrix4(matrix).x;
    const buttons = [];
    const leds = [];
    const screens = [];
    for (const node of shell.children) {
      const box = new THREE.Box3().setFromObject(node);
      const c = box.getCenter(new THREE.Vector3());
      const size = box.getSize(new THREE.Vector3());
      const mats = [];
      node.traverse((o) => o.isMesh && mats.push(o.material.name));
      if (mats.includes('Marcador')) {
        // La cámara mira desde arriba y la pantalla está inclinada: se ve achatada. Se calcula
        // cuánto (normal de su cara superior en el juego) para estirar el texto y compensarlo.
        const normal = new THREE.Vector3(0, 1, 0).transformDirection(node.matrixWorld).transformDirection(matrix);
        screens.push({ name: node.name, x: gameX(c), stretch: THREE.MathUtils.clamp(1 / Math.max(Math.abs(normal.y), 0.01), 1, 2.4) });
      }
      else if (!/^Cilindro/.test(node.name) || mats.includes('Metal')) continue;
      else if (c.y > 16) leds.push({ name: node.name, x: gameX(c) });
      else if (c.y < 13 && size.x > 0.8 && size.z > 0.8) {
        // El botón es un cilindro montado en el lateral: se hunde a lo largo de su propio eje
        // (Y local del cilindro). El sentido se decide por pareja (una por jugador).
        const axis = new THREE.Vector3(0, 1, 0).applyQuaternion(node.quaternion).normalize();
        buttons.push({ name: node.name, x: gameX(c), c, axis });
      }
    }
    const byX = (a, b) => a.x - b.x;
    const sortedButtons = buttons.sort(byX);
    // Cada jugador tiene dos botones (izquierdo y derecho): ambos se hunden hacia el centro
    // de su pareja (en 1 jugador coincide con el centro del mueble; en 2, cada jugador con el suyo).
    for (let i = 0; i < sortedButtons.length; i += 2) {
      const pair = sortedButtons.slice(i, i + 2);
      const mid = pair.reduce((acc, b) => acc.add(b.c), new THREE.Vector3()).multiplyScalar(1 / pair.length);
      for (const b of pair) {
        b.dir = b.axis.clone().multiplyScalar(new THREE.Vector3().subVectors(mid, b.c).dot(b.axis) >= 0 ? 1 : -1);
        delete b.c;
        delete b.axis;
      }
    }
    // Puntos que la cámara no puede cortar: la mesa entera y las pantallas, LEDs y botones del mueble.
    const focus = [];
    const { width, length } = layout.table;
    for (const x of [-width / 2, width / 2]) for (const z of [-length / 2, length / 2]) focus.push(new THREE.Vector3(x, 0.8, z));
    const keep = new Set([...buttons, ...leds, ...screens].map((p) => p.name));
    for (const node of shell.children) {
      if (!keep.has(node.name)) continue;
      const b = new THREE.Box3().setFromObject(node, true);
      for (const x of [b.min.x, b.max.x]) for (const y of [b.min.y, b.max.y]) for (const z of [b.min.z, b.max.z]) focus.push(new THREE.Vector3(x, y, z).applyMatrix4(matrix));
    }
    this.#cabinetFits.set(layout.id, { matrix, focus, buttons: sortedButtons, leds: leds.sort(byX), screens: screens.sort(byX) });
  }

  /**
   * Caja vacía del mueble alrededor de la mesa: sus botones se hunden con los
   * flippers, sus LEDs rojos son las vidas y sus pantallas el marcador.
   */
  #placeCabinet(layout, group, ownedMaterials) {
    const fit = this.#cabinetFits.get(layout.id);
    if (!fit) return null;
    const shell = this.models[layout.model.shell].clone(true);
    shell.traverse((obj) => {
      obj.userData.shared = true;
    });
    shell.matrixAutoUpdate = false;
    shell.matrix.copy(fit.matrix);
    group.add(shell);

    const perPlayer = Math.max(1, Math.ceil(fit.leds.length / layout.players));
    // Material propio (clonado) para lo que cambia en partida.
    const ownMeshes = (node) => {
      const meshes = [];
      node.traverse((o) => {
        if (!o.isMesh) return;
        o.material = o.material.clone();
        ownedMaterials.push(o.material);
        meshes.push(o);
      });
      return meshes;
    };

    const buttons = fit.buttons.map(({ name, dir }, i) => {
      const node = shell.getObjectByName(name);
      return { node, player: Math.floor(i / 2), side: i % 2 === 0 ? 'left' : 'right', rest: node.position.clone(), dir };
    });
    const leds = fit.leds.map(({ name }, i) => {
      const meshes = ownMeshes(shell.getObjectByName(name));
      meshes.forEach((m) => m.material.emissive.set(0xff2a3c));
      return { meshes, player: Math.floor(i / perPlayer), index: i % perPlayer, on: null };
    });
    const screens = fit.screens.map(({ name, stretch }, i) => {
      const canvas = document.createElement('canvas');
      canvas.width = 1024;
      canvas.height = 440; // proporción de la cara de la pantalla del modelo (≈ 2,4 : 1)
      const texture = new THREE.CanvasTexture(canvas);
      texture.colorSpace = THREE.SRGBColorSpace;
      texture.flipY = false; // UV de glTF
      texture.anisotropy = 8;
      // Pantalla "LCD": sin emisión ni tone mapping y algo atenuada, así el bloom apenas la toca
      // y los números se leen nítidos en vez de como un foco.
      const screenMaterial = new THREE.MeshBasicMaterial({ map: texture, color: 0xa2a2a2, toneMapped: false });
      ownedMaterials.push(screenMaterial);
      ownMeshes(shell.getObjectByName(name)).forEach((m) => {
        m.material = screenMaterial;
      });
      return { canvas, texture, player: i, text: '', stretch };
    });

    // Si Bungee/Chakra Petch terminan de cargar después del primer frame, rehacer el canvas.
    document.fonts?.ready
      ?.then(() => {
        for (const screen of screens) screen.text = '';
      })
      .catch(() => {});

    return { buttons, leds, screens };
  }

  /** Botón del mueble: se hunde mientras se pulsa su flipper. */
  pressCabinetButton(player, side, pressed) {
    const button = this.#level?.cabinet?.buttons.find((b) => b.player === player && b.side === side);
    if (!button) return;
    const target = button.rest.clone().addScaledVector(button.dir, pressed ? 0.3 : 0);
    gsap.to(button.node.position, { x: target.x, y: target.y, z: target.z, duration: pressed ? 0.06 : 0.14, ease: 'power2.out', overwrite: true });
  }

  /** Suelta todos los botones del mueble (al perder el foco o salir de la partida). */
  releaseCabinetButtons() {
    const cabinet = this.#level?.cabinet;
    if (!cabinet) return;
    for (const b of cabinet.buttons) this.pressCabinetButton(b.player, b.side, false);
  }

  /**
   * Marcador en el propio mueble: puntos, multiplicador y VITRO en sus pantallas y
   * las vidas en sus LEDs rojos (se encienden/apagan con un fundido).
   * Se llama cada frame: solo redibuja lo que cambia.
   */
  updateCabinet({ scores, balls, mult = [], vitro = [], active, versus }) {
    const cabinet = this.#level?.cabinet;
    if (!cabinet) return;
    for (const led of cabinet.leds) {
      const on = led.index < (balls[led.player] ?? 0);
      if (led.on === on) continue;
      led.on = on;
      for (const mesh of led.meshes) {
        gsap.to(mesh.material, { emissiveIntensity: on ? 3 : 0.04, duration: 0.45, ease: 'power2.out', overwrite: true });
        mesh.material.color.set(on ? 0xff3b4f : 0x3a0d16);
      }
    }
    for (const screen of cabinet.screens) {
      const i = screen.player;
      const m = mult[i] ?? { factor: 1, time: 0 };
      const v = vitro[i];
      const queue = m.queue?.length ? `  ▸ ${m.queue.map((q) => 'x' + q).join(' ')}` : '';
      const multText = m.factor !== 1 ? `x${m.factor} · ${Math.ceil(m.time)}s${queue}` : '';
      const vitroText = !versus || !v ? '' : v.tilt > 0 ? `TILT ${Math.ceil(v.tilt)}s` : v.cooldown > 0 ? `VITRO ${Math.ceil(v.cooldown)}s` : 'VITRO ✓';
      const text = [scores[i] ?? 0, multText, vitroText, active === i].join('|');
      if (text === screen.text) continue;
      screen.text = text;
      // Marcador sci-fi: panel neón estilo menú, tipografía Bungee/Chakra Petch,
      // píldoras de estado, brillo, scanlines y acentos de esquina.
      const ctx = screen.canvas.getContext('2d');
      const { width: w } = screen.canvas;
      const h = screen.canvas.height / screen.stretch; // alto "virtual": se estira al dibujar
      const accent = versus ? (i === 0 ? SCREEN_PALETTE.cyan : SCREEN_PALETTE.magenta) : SCREEN_PALETTE.cyan;
      ctx.setTransform(1, 0, 0, screen.stretch, 0, 0);
      drawScreenPanel(ctx, w, h, accent);

      const line = [multText, vitroText].filter(Boolean);
      const label = versus ? `J${i + 1}` : 'PTS';
      const scoreText = (scores[i] ?? 0).toLocaleString('es-ES');

      ctx.textBaseline = 'middle';
      ctx.textAlign = 'left';

      // Cabecera izquierda en píldora, como las etiquetas del menú.
      const headerY = h * (line.length ? 0.29 : 0.5);
      const headerPill = drawPill(ctx, label, 48, headerY, {
        accent,
        size: Math.round(h * 0.16),
        font: SCREEN_FONT_DISPLAY,
        color: accent,
      });
      if (versus && active === i) {
        ctx.save();
        ctx.fillStyle = accent;
        ctx.shadowColor = accent;
        ctx.shadowBlur = 12;
        ctx.beginPath();
        ctx.arc(headerPill.right + h * 0.055, headerY, h * 0.045, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      }

      // Estados (multiplicador, VITRO...) como chips futuristas.
      line.forEach((t, k) => {
        const isMult = t.startsWith('x');
        const isBad = t.startsWith('TILT') || (isMult && !(m.factor > 1));
        const statusAccent = isBad ? SCREEN_PALETTE.red : isMult ? SCREEN_PALETTE.amber : SCREEN_PALETTE.cyan;
        drawPill(ctx, t, 48, h * (0.61 + k * 0.22), {
          accent: statusAccent,
          color: statusAccent,
          size: Math.round(h * 0.13),
          width: w * 0.46,
        });
      });

      // Puntuación grande, alineada a la derecha, con halo neón y relleno metálico/futurista.
      const scoreSize = Math.round(h * 0.58);
      ctx.font = `400 ${scoreSize}px ${SCREEN_FONT_DISPLAY}`;
      const scoreX = w - 48;
      const scoreY = h * 0.52;
      const maxScoreWidth = w * (line.length ? 0.55 : 0.72);
      ctx.save();
      ctx.textAlign = 'right';
      ctx.textBaseline = 'middle';
      ctx.shadowColor = accent;
      ctx.shadowBlur = 40; // más brillo
      ctx.fillStyle = accent;
      ctx.globalAlpha = 0.4; // un poco más opaco
      ctx.fillText(scoreText, scoreX + 2, scoreY + 2, maxScoreWidth); // eco de glow más marcado
      ctx.restore();

      ctx.save();
      ctx.textAlign = 'right';
      ctx.textBaseline = 'middle';
      ctx.font = `400 ${scoreSize}px ${SCREEN_FONT_DISPLAY}`;
      const scoreGradient = ctx.createLinearGradient(scoreX - maxScoreWidth, scoreY - scoreSize / 2, scoreX, scoreY + scoreSize / 2);
      scoreGradient.addColorStop(0, SCREEN_PALETTE.ink);
      scoreGradient.addColorStop(0.55, '#ffffff');
      scoreGradient.addColorStop(1, accent);
      ctx.fillStyle = scoreGradient;
      ctx.shadowColor = accent;
      ctx.shadowBlur = 30; // más brillo
      ctx.fillText(scoreText, scoreX, scoreY, maxScoreWidth);
      ctx.restore();

      // Etiqueta pequeña sobre los dígitos para reforzar el aspecto sci-fi.
      ctx.save();
      ctx.textAlign = 'right';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = SCREEN_PALETTE.dim;
      ctx.font = `600 ${Math.max(10, Math.round(h * 0.095))}px ${SCREEN_FONT_BODY}`;
      ctx.fillText(versus ? 'POINTS' : 'SCORE', scoreX, h * 0.12, maxScoreWidth * 0.45);
      ctx.restore();

      ctx.setTransform(1, 0, 0, 1, 0, 0);
      screen.texture.needsUpdate = true;
    }
  }

  /**
   * Coloca una copia de la mesa de Blender en el grupo del nivel (rotación 90°,
   * MODEL_SCALE y desplazamiento del layout) y devuelve un buscador de sus piezas:
   * cada pieza física (bumper, estrella, flipper) toma la pieza del modelo más
   * cercana, así el destello y el movimiento se ven sobre el modelo real.
   * @returns {null | { take: (pattern: RegExp, x: number, z: number, maxDist: number) => THREE.Object3D | null }}
   */
  #placeTableModel(layout, group) {
    const source = layout.model && this.models[layout.model.key];
    if (!source) return null;

    const model = source.clone(true); // comparte geometrías y materiales con el original
    model.traverse((obj) => {
      obj.userData.shared = true; // disposeObject() no debe liberar lo que es del modelo cargado
    });
    model.rotation.y = Math.PI / 2;
    model.scale.setScalar(MODEL_SCALE);
    model.position.set(...layout.model.offset);
    group.add(model);
    group.updateMatrixWorld(true);

    const parts = [];
    for (const node of [...model.children]) {
      // La bola del modelo es decorativa: la de juego la crea este SceneManager.
      // Discos de lanzamiento del modelo: los sustituye el agujero negro lanzador.
      node.traverse((obj) => {
        if (obj.isMesh && obj.material?.name === 'Material.001') obj.visible = false;
      });
      if (/^Ball/.test(node.name)) {
        node.visible = false;
        continue;
      }
      const nodeBox = new THREE.Box3().setFromObject(node);
      const center = nodeBox.getCenter(new THREE.Vector3());
      // El tubo del carril (pieza larga) se vuelve de cristal: se ve la bola girando en el agujero negro.
      if (nodeBox.max.z - nodeBox.min.z > 15) {
        node.traverse((obj) => {
          if (!obj.isMesh || obj.material.name !== 'base') return;
          obj.material = obj.material.clone();
          Object.assign(obj.material, { transparent: true, opacity: 0.28, depthWrite: false });
          this.#glassMaterials.push(obj.material);
        });
      }
      parts.push({ node, x: center.x, z: center.z, used: false });
    }

    return {
      take(pattern, x, z, maxDist) {
        let best = null;
        let bestDist = maxDist;
        for (const part of parts) {
          if (part.used || !pattern.test(part.node.name)) continue;
          const dist = Math.hypot(part.x - x, part.z - z);
          if (dist < bestDist) {
            best = part;
            bestDist = dist;
          }
        }
        if (!best) return null;
        best.used = true;
        return best.node;
      },
    };
  }

  /** Copia centrada de un modelo pequeño (boost, multiplicadores) apoyada en la mesa en (x, z). */
  #placeProp(key, x, z, scale, rotY = 0) {
    const source = this.models[key];
    if (!source) return null;
    const inner = source.clone(true);
    inner.traverse((obj) => {
      obj.userData.shared = true;
    });
    inner.scale.setScalar(scale);
    inner.rotation.y = rotY;
    inner.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(inner);
    const center = box.getCenter(new THREE.Vector3());
    inner.position.set(-center.x, -box.min.y, -center.z);
    const holder = new THREE.Group();
    holder.add(inner);
    holder.position.set(x, 0.03, z);
    return holder;
  }

  /**
   * Multiplicador de puntos en la mesa de un jugador (null = quitarlo).
   * @param {number} player
   * @param {'x0.25'|'x0.5'|'x2'|'x4'|null} type
   * @param {[number, number]} [pos]  [x, z] en la mesa
   */
  setMultiplierPad(player, type, pos) {
    const pad = this.#level?.pads[player];
    if (!pad) return;
    for (const child of pad.children) {
      gsap.killTweensOf(child.scale);
      disposeObject(child); // la sombra y el halo son propios; el modelo (shared) no se toca
    }
    pad.clear(); // lo que hay dentro es del modelo compartido: no se libera
    pad.userData = { life: 1, prop: null, halo: null };
    if (!type) return;
    const prop = this.#placeProp(type, pos[0], pos[1], MODEL_SCALE * 1.5, Math.PI / 2);
    if (!prop) return;
    prop.position.y = 0.12;
    prop.scale.setScalar(0.01);
    gsap.to(prop.scale, { x: 1, y: 1, z: 1, duration: 0.5, ease: 'back.out(2)' });
    const shadow = this.#blobShadow(2.6, 0.55);
    shadow.position.set(pos[0], 0, pos[1]);
    // Halo de luz de su color (aditivo, alrededor del disco): brilla siempre, haya o no bloom,
    // y no tapa el número (queda por debajo del disco).
    const haloMaterial = new THREE.MeshBasicMaterial({
      map: this.#textures().glow,
      color: (this.#padGlow[type] ?? new THREE.Color(0xffffff)).clone().lerp(new THREE.Color(0xffffff), 0.35).multiplyScalar(1.3),
      transparent: true,
      opacity: 0.8,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      toneMapped: false,
    });
    haloMaterial.userData.sharedMap = true;
    const halo = new THREE.Mesh(new THREE.PlaneGeometry(4.8, 4.8), haloMaterial);
    halo.rotation.x = -Math.PI / 2;
    halo.position.set(pos[0], 0.06, pos[1]);
    halo.renderOrder = 2;
    gsap.from(halo.scale, { x: 0.01, y: 0.01, z: 0.01, duration: 0.5, ease: 'back.out(2)' });
    pad.userData = { life: 1, prop, halo };
    pad.add(shadow, halo, prop);
  }

  /** Vida que le queda al multiplicador de la mesa (1 → 0): parpadea en los últimos segundos. */
  setPadLife(player, life) {
    const pad = this.#level?.pads[player];
    if (pad) pad.userData.life = life;
  }

  /**
   * Pistas de impulso de esta partida: [{ player, pos: [x, z], dir: [x, z] }]. Sustituye a las anteriores.
   * El modelo apunta hacia arriba (-Z) con rotY = π/4; girarlo un ángulo a lo hace apuntar a
   * (-sin a, -cos a): se elige a para que las flechas miren exactamente a `dir`.
   */
  setBoosts(list) {
    const level = this.#level;
    if (!level) return;
    for (const old of level.boosts.splice(0)) {
      level.group.remove(old);
      disposeObject(old);
    }
    list.forEach(({ pos, dir = [0, -1] }, i) => {
      const holder = this.#placeProp('boost', pos[0], pos[1], MODEL_SCALE, Math.PI / 4 + Math.atan2(-dir[0], -dir[1]));
      if (!holder) return;
      holder.add(this.#blobShadow(1.8, 0.4));
      holder.scale.setScalar(0.01);
      gsap.to(holder.scale, { x: 1, y: 1, z: 1, duration: 0.5, delay: 0.08 * i, ease: 'back.out(2)' });
      level.group.add(holder);
      level.boosts.push(holder);
    });
  }

  /**
   * Pareja de agujeros negros ([[x, z], [x, z]]) o null para que desaparezcan los dos.
   * Visual: pozo con la imagen del agujero negro girando, aro cromado y viñeta.
   */
  setBlackHoles(positions) {
    const level = this.#level;
    if (!level) return;
    for (const old of level.holes.splice(0)) {
      gsap.to(old.group.scale, {
        x: 0.01, y: 0.01, z: 0.01, duration: 0.4, ease: 'back.in(2)',
        onComplete: () => {
          level.group.remove(old.group);
          disposeObject(old.group);
        },
      });
    }
    for (const [x, z] of positions ?? []) {
      const group = new THREE.Group();
      const disc = this.#blackHoleModel(0.8);
      group.add(disc);
      group.position.set(x, 0, z);
      group.scale.setScalar(0.01);
      gsap.to(group.scale, { x: 1, y: 1, z: 1, duration: 0.6, ease: 'back.out(1.8)' });
      level.group.add(group);
      level.holes.push({ group, disc, pos: [x, z], pulse: 0 });
    }
  }

  /** Destello en los dos agujeros negros al teletransportar la bola. */
  pulseBlackHoles() {
    for (const hole of this.#level?.holes ?? []) hole.pulse = 1;
  }

  /**
   * Copia del modelo blackHole.glb (disco de acreción + esfera negra) apoyada en la mesa y
   * centrada. Escala uniforme para que el disco mida `radius`: conserva sus proporciones,
   * orientación y materiales originales.
   */
  #blackHoleModel(radius) {
    const source = this.models.blackHole;
    const holder = new THREE.Group();
    if (!source) return holder;
    const inner = source.clone(true);
    inner.traverse((obj) => {
      obj.userData.shared = true;
    });
    if (!this.#modelSizes.has(source)) this.#modelSizes.set(source, new THREE.Box3().setFromObject(source).getSize(new THREE.Vector3()));
    const size = this.#modelSizes.get(source);
    inner.scale.setScalar((radius * 2) / Math.max(size.x, size.z));
    inner.updateMatrixWorld(true);
    const placed = new THREE.Box3().setFromObject(inner);
    const center = placed.getCenter(new THREE.Vector3());
    inner.position.set(-center.x, 0.02 - placed.min.y, -center.z);
    holder.add(inner);
    return holder;
  }

  /**
   * Textura del lanzador a partir de black-hole.jpg (612×535): se recorta el cuadrado central
   * (sin deformarla) a 512 px (potencia de 2: mipmaps, sin pixelado al alejarse) y se le pone un
   * borde circular suave para que encaje en el carril.
   */
  #makeLauncherTexture(image) {
    if (!image) return null;
    const size = 512;
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = size;
    const ctx = canvas.getContext('2d');
    const side = Math.min(image.width, image.height);
    ctx.drawImage(image, (image.width - side) / 2, (image.height - side) / 2, side, side, 0, 0, size, size);
    ctx.globalCompositeOperation = 'destination-in';
    const mask = ctx.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
    mask.addColorStop(0.8, 'rgba(0,0,0,1)');
    mask.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = mask;
    ctx.fillRect(0, 0, size, size);
    const texture = new THREE.CanvasTexture(canvas);
    texture.colorSpace = THREE.SRGBColorSpace;
    texture.anisotropy = 8;
    return texture;
  }

  /** Texturas generadas una vez: sombra de contacto, halo de luz y entorno para reflejos. */
  #textures() {
    if (this.#sharedTextures) return this.#sharedTextures;
    const radial = (stops) => {
      const c = document.createElement('canvas');
      c.width = c.height = 128;
      const ctx = c.getContext('2d');
      const g = ctx.createRadialGradient(64, 64, 0, 64, 64, 64);
      stops.forEach(([at, color]) => g.addColorStop(at, color));
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, 128, 128);
      return new THREE.CanvasTexture(c);
    };
    const blob = radial([[0, 'rgba(0,0,0,1)'], [0.45, 'rgba(0,0,0,0.55)'], [1, 'rgba(0,0,0,0)']]);
    const glow = radial([[0, 'rgba(255,255,255,1)'], [0.4, 'rgba(255,255,255,0.8)'], [0.62, 'rgba(255,255,255,0.3)'], [1, 'rgba(255,255,255,0)']]);
    // Entorno "de salón recreativo" (franjas de neón sobre fondo oscuro) para la bola y los cromados.
    const c = document.createElement('canvas');
    c.width = 512;
    c.height = 256;
    const ctx = c.getContext('2d');
    const sky = ctx.createLinearGradient(0, 0, 0, 256);
    sky.addColorStop(0, '#5b4b9a');
    sky.addColorStop(0.5, '#1a1238');
    sky.addColorStop(1, '#07050f');
    ctx.fillStyle = sky;
    ctx.fillRect(0, 0, 512, 256);
    [['#ffffff', 40, 70], ['#ff5ad8', 170, 90], ['#6f8bff', 300, 80], ['#ffffff', 430, 60]].forEach(([color, x, y]) => {
      ctx.fillStyle = color;
      ctx.fillRect(x, y, 46, 16);
    });
    const env = new THREE.CanvasTexture(c);
    env.mapping = THREE.EquirectangularReflectionMapping;
    env.colorSpace = THREE.SRGBColorSpace;
    this.#sharedTextures = { blob, glow, env };
    return this.#sharedTextures;
  }

  /** Sombra de contacto suave (disco con degradado) apoyada en la mesa. */
  #blobShadow(size, opacity) {
    const material = new THREE.MeshBasicMaterial({ map: this.#textures().blob, transparent: true, opacity, depthWrite: false, toneMapped: false });
    material.userData.sharedMap = true;
    const mesh = new THREE.Mesh(new THREE.PlaneGeometry(size, size), material);
    mesh.rotation.x = -Math.PI / 2;
    mesh.position.y = 0.015;
    mesh.renderOrder = 1;
    return mesh;
  }

  #buildLevelMeshes(layout) {
    const group = new THREE.Group();
    const accent = layout.accent;
    const bumpers = new Map();
    const ownedMaterials = []; // materiales clonados del modelo (destellos): se liberan al salir
    const model = this.#placeTableModel(layout, group);
    const cabinet = this.#placeCabinet(layout, group, ownedMaterials);

    // Materiales de pared por color (cada mesa lleva el de su jugador).
    const wallMaterials = new Map();
    const wallMaterialsFor = (color) => {
      if (!wallMaterials.has(color)) {
        wallMaterials.set(color, {
          wall: new THREE.MeshStandardMaterial({ color: PALETTE.panel, emissive: color, emissiveIntensity: 0.3, metalness: 0.4, roughness: 0.5 }),
          edge: new THREE.LineBasicMaterial({ color }),
        });
      }
      return wallMaterials.get(color);
    };
    // Raíles cromados como los de las máquinas reales.
    const railMaterial = new THREE.MeshStandardMaterial({ color: 0xd8dcf0, emissive: 0x2a2a44, metalness: 0.95, roughness: 0.22 });

    // --- Mesa ------------------------------------------------------------
    const { table } = layout;
    const base = new THREE.Mesh(
      new THREE.BoxGeometry(table.width + 1.4, 0.5, table.length + 1.4),
      new THREE.MeshStandardMaterial({ color: 0x0d0a30, roughness: 0.9 })
    );
    base.position.y = -0.25;
    group.add(base);

    // Una superficie por media mesa, con el color de su jugador.
    for (const half of layout.halves) {
      const surface = new THREE.Mesh(
        new THREE.PlaneGeometry(TABLE.width, TABLE.length),
        new THREE.MeshStandardMaterial({ map: this.#makeTableTexture(half.accent), roughness: 0.6, metalness: 0.1 })
      );
      surface.rotation.x = -Math.PI / 2;
      surface.position.set(half.centerX, 0.01, 0);
      group.add(surface);
    }


    // --- Paredes y guías ---------------------------------------------------
    for (const wall of layout.walls) {
      if (wall.hidden && model) continue; // la pared ya se ve en el modelo de Blender
      const { wall: wallMaterial, edge } = wallMaterialsFor(wall.color ?? accent);
      const geometry = new THREE.BoxGeometry(...wall.size);
      const mesh = new THREE.Mesh(geometry, wallMaterial);
      mesh.add(new THREE.LineSegments(new THREE.EdgesGeometry(geometry), edge));
      if (wall.rail) {
        // Tubo a lo largo de la pared (su eje largo es X, salvo las paredes laterales, que van en Z).
        const alongZ = wall.size[2] > wall.size[0];
        const rail = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.08, alongZ ? wall.size[2] : wall.size[0], 10), railMaterial);
        rail.rotation.set(alongZ ? Math.PI / 2 : 0, 0, alongZ ? 0 : Math.PI / 2);
        rail.position.y = wall.size[1] / 2 + 0.12;
        mesh.add(rail);
      }
      mesh.position.set(...wall.pos);
      mesh.rotation.y = wall.rotY ?? 0;
      group.add(mesh);
    }

    // --- Bumpers (sides = polígono: triángulo, rombo...) y estrellas -------
    const movers = {};
    for (const def of layout.bumpers) {
      // Pieza del modelo de Blender en esa posición: se clonan sus materiales para que el destello sea solo suyo.
      const node = model?.take(def.star ? /^star/ : /^(circular|rombo|meteor|Cilindro|C[ií]rculo)/, def.pos[0], def.pos[1], def.star ? 0.6 : def.radius + 0.3);
      if (node) {
        const materials = [];
        node.traverse((obj) => {
          if (!obj.isMesh) return;
          obj.material = obj.material.clone();
          obj.material.userData.baseEmissive = obj.material.emissiveIntensity;
          materials.push(obj.material);
          ownedMaterials.push(obj.material);
        });
        // Las estrellas (origen desplazado) y los meteoritos (tamaño fijo siempre) solo destellan, sin escalar.
        bumpers.set(def.id, { materials, ring: def.star || def.wander ? null : node, baseScale: node.scale.clone(), flash: 0 });
        if (def.wander) {
          // Grupo en el centro del meteorito: physics.js lo mueve con su cuerpo.
          const mover = new THREE.Group();
          mover.position.set(def.pos[0], 0, def.pos[1]);
          group.add(mover);
          mover.attach(node);
          // Antes el destello reescalaba el meteorito con su escala de ANTES de attach() (que la
          // convierte de MODEL_SCALE a la del grupo): el primer golpe lo hacía ~3 veces más grande.
          // Ahora no se escala nunca (ring: null): mantiene siempre el mismo tamaño.
          mover.add(this.#blobShadow(def.radius * 2.6, 0.5));
          movers[def.id] = mover;
        }
        continue;
      }

      const material = new THREE.MeshStandardMaterial({ color: 0x120d3a, emissive: def.color, emissiveIntensity: 0.9, roughness: 0.4 });
      material.userData.baseEmissive = 0.9;
      if (def.star) {
        const star = new THREE.Mesh(new THREE.OctahedronGeometry(def.radius), material);
        star.scale.y = 0.4;
        star.position.set(def.pos[0], 0.2, def.pos[1]);
        group.add(star);
        bumpers.set(def.id, { materials: [material], ring: star, baseScale: star.scale.clone(), flash: 0 });
        continue;
      }
      const body = new THREE.Mesh(new THREE.CylinderGeometry(def.radius, def.radius, 1.2, def.sides ?? 32), material);
      body.position.set(def.pos[0], 0.6, def.pos[1]);

      const ring = new THREE.Mesh(
        new THREE.TorusGeometry(def.radius * 0.7, 0.07, 10, 40),
        new THREE.MeshBasicMaterial({ color: 0xffffff })
      );
      ring.rotation.x = Math.PI / 2;
      ring.position.y = 0.62;
      body.add(ring);

      group.add(body);
      bumpers.set(def.id, { materials: [material], ring, baseScale: ring.scale.clone(), flash: 0 });
    }

    // --- Flippers (grupo en el pivote; la caja se desplaza para girar sobre su extremo) ---
    const flipperMeshes = {};
    for (const def of layout.flippers) {
      const dir = def.side === 'left' ? 1 : -1;
      const flipper = new THREE.Group();

      // Flipper del modelo: en Blender está en horizontal (ángulo 0), igual que el cuerpo físico sin girar.
      const modelCap = model?.take(/^CircularFlopper/, def.pivot[0], def.pivot[1], 0.5);
      const modelArm = model?.take(/^Flopper/, def.pivot[0], def.pivot[1], 1.5);
      if (modelCap && modelArm) {
        flipper.position.set(def.pivot[0], 0.4, def.pivot[1]);
        group.add(flipper);
        flipper.updateMatrixWorld(true);
        flipper.attach(modelCap);
        flipper.attach(modelArm);
        flipper.rotation.y = def.restAngle;
        flipperMeshes[def.id] = flipper;
        continue;
      }

      const arm = new THREE.Mesh(
        new THREE.BoxGeometry(def.length, 0.8, def.thickness),
        new THREE.MeshStandardMaterial({ color: 0x2a1f6b, emissive: def.color, emissiveIntensity: 0.8, roughness: 0.4 })
      );
      arm.position.x = (dir * def.length) / 2;

      const cap = new THREE.Mesh(
        new THREE.CylinderGeometry(0.42, 0.42, 0.9, 20),
        new THREE.MeshStandardMaterial({ color: 0x2a1f6b, emissive: def.color, emissiveIntensity: 1.2 })
      );

      flipper.add(arm, cap);
      flipper.position.set(def.pivot[0], 0.4, def.pivot[1]);
      flipper.rotation.y = def.restAngle;
      group.add(flipper);
      flipperMeshes[def.id] = flipper;
    }

    // --- Bola(s) ------------------------------------------------------------
    // Bola de acero como las de verdad: metálica, refleja el entorno y no "brilla" por sí sola.
    // Se crea el máximo (modo coreano: 3 a la vez); physics.js muestra las que haya en juego.
    const MAX_BALLS = 3;
    const balls = [];
    const ballShadows = [];
    for (let i = 0; i < MAX_BALLS; i++) {
      const ball = new THREE.Mesh(
        new THREE.SphereGeometry(layout.ball.radius, 40, 28),
        new THREE.MeshStandardMaterial({ color: 0xf2f4ff, metalness: 1, roughness: 0.14, envMap: this.#textures().env, envMapIntensity: 1.3, emissive: PALETTE.amber, emissiveIntensity: 0.06 })
      );
      ball.visible = false; // physics.js la muestra cuando la lanza
      ball.add(new THREE.PointLight(PALETTE.amber, 8, 7, 2)); // reflejo suave de la bola en la mesa
      group.add(ball);
      balls.push(ball);
      const ballShadow = this.#blobShadow(layout.ball.radius * 3, 0.6); // sombra de contacto (sigue a la bola)
      ballShadow.visible = false;
      group.add(ballShadow);
      ballShadows.push(ballShadow);
    }
    const ball = balls[0];
    const ballShadow = ballShadows[0];

    // Rastro de la habilidad Ninja: últimas posiciones de cada bola invisible (uno por bola).
    const TRAIL_POINTS = 60;
    const trailMaterial = new THREE.PointsMaterial({ color: PALETTE.amber, size: 0.22, transparent: true, opacity: 0.55, depthWrite: false });
    const trails = balls.map((trailBall) => {
      const positions = new Float32Array(TRAIL_POINTS * 3);
      const geometry = new THREE.BufferGeometry();
      geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
      const points = new THREE.Points(geometry, trailMaterial);
      points.visible = false;
      points.frustumCulled = false;
      group.add(points);
      return { ball: trailBall, points, positions, active: false, wasInPlay: false };
    });

    // --- Lanzador: agujero negro en el fondo del carril (gira más rápido al cargar) ---
    const plungerMeshes = {};
    const launchers = [];
    for (const def of layout.plungers) {
      const launcher = new THREE.Group(); // physics.js lo coloca en el tope del carril
      // Imagen del agujero negro (black-hole.jpg) en un disco del ancho del carril: la bola gira
      // sobre él al cargar. Va en un grupo que gira sobre el eje vertical.
      const hole = new THREE.Group();
      if (this.#launcherTexture) {
        const discMaterial = new THREE.MeshBasicMaterial({
          map: this.#launcherTexture,
          color: 0xd6d6d6,
          transparent: true,
          depthWrite: false,
          toneMapped: false,
          polygonOffset: true, // siempre por encima del suelo del carril (sin parpadeos)
          polygonOffsetFactor: -2,
          polygonOffsetUnits: -2,
        });
        discMaterial.userData.sharedMap = true;
        const disc = new THREE.Mesh(new THREE.CircleGeometry(def.width / 2, 48), discMaterial);
        disc.rotation.x = -Math.PI / 2;
        disc.renderOrder = 1;
        hole.add(disc);
      }
      hole.position.set(0, -0.165, -0.65); // justo sobre el suelo del carril del modelo (y ≈ 0,21), centrado en la bola
      const ringMaterial = new THREE.MeshBasicMaterial({ color: def.color, transparent: true, opacity: 0.5, depthWrite: false });
      const ring = new THREE.Mesh(new THREE.RingGeometry(def.width / 2, def.width / 2 + 0.06, 40), ringMaterial);
      ring.rotation.x = -Math.PI / 2;
      ring.position.set(0, -0.16, -0.65);
      launcher.add(hole, ring);
      launcher.position.set(def.pos[0], 0.4, def.pos[1]);
      group.add(launcher);
      plungerMeshes[def.id] = launcher;
      launchers.push({ launcher, hole, ringMaterial, spin: 0 });
    }

    // --- Pista de impulso (boost.glb) y huecos para los multiplicadores ---
    const boosts = [];
    const pads = [];
    for (const half of layout.halves) {
      const pad = new THREE.Group();
      group.add(pad);
      pads[half.player] = pad;
    }

    // Luz general: una por mesa, sobre su centro y con su color
    for (const half of layout.halves) {
      const tableLight = new THREE.PointLight(half.accent, 220, 40, 2);
      tableLight.position.set(half.centerX, 10, 0);
      group.add(tableLight);
    }

    return { group, meshes: { ball, balls, flippers: flipperMeshes, plungers: plungerMeshes, movers }, bumpers, ball, balls, ballShadow, ballShadows, trails, ownedMaterials, launchers, boosts, pads, cabinet };
  }

  /** Textura de la mesa dibujada en un canvas: estrellas, rejilla y órbitas. */
  #makeTableTexture(accentHex) {
    const width = 512;
    const height = 1024;
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    const accent = `#${new THREE.Color(accentHex).getHexString()}`;

    const bg = ctx.createLinearGradient(0, 0, 0, height);
    bg.addColorStop(0, '#1c1458');
    bg.addColorStop(1, '#07041c');
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, width, height);

    // Rejilla tenue
    ctx.strokeStyle = accent;
    ctx.globalAlpha = 0.08;
    ctx.lineWidth = 1;
    for (let p = 0; p <= width; p += 64) {
      ctx.beginPath();
      ctx.moveTo(p, 0);
      ctx.lineTo(p, height);
      ctx.stroke();
    }
    for (let p = 0; p <= height; p += 64) {
      ctx.beginPath();
      ctx.moveTo(0, p);
      ctx.lineTo(width, p);
      ctx.stroke();
    }

    // Estrellas (generador pseudoaleatorio fijo: la mesa siempre luce igual)
    ctx.globalAlpha = 0.8;
    ctx.fillStyle = '#ffffff';
    let seed = 7;
    const rand = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
    for (let i = 0; i < 90; i++) ctx.fillRect(rand() * width, rand() * height, 2, 2);

    // Órbitas concéntricas alrededor de un "planeta"
    ctx.globalAlpha = 0.45;
    ctx.lineWidth = 3;
    for (const radius of [90, 150, 210]) {
      ctx.beginPath();
      ctx.arc(width / 2, 400, radius, 0, Math.PI * 2);
      ctx.stroke();
    }
    ctx.globalAlpha = 0.25;
    ctx.fillStyle = accent;
    ctx.beginPath();
    ctx.arc(width / 2, 400, 46, 0, Math.PI * 2);
    ctx.fill();

    const texture = new THREE.CanvasTexture(canvas);
    texture.colorSpace = THREE.SRGBColorSpace;
    texture.anisotropy = 8;
    return texture;
  }

  // ------------------------------------------------------------------------
  // Bucle
  // ------------------------------------------------------------------------

  /** Animaciones ambientales y efectos. No toca la física. */
  update(dt, elapsed) {
    if (this.#stars) this.#stars.rotation.y += dt * 0.004;
    if (this.#planet) this.#planet.rotation.y += dt * 0.02;

    // Menú (máquinas, carteles y asteroides): en partida está oculto y no se anima.
    if (!this.#level) {
      let index = 0;
      for (const machine of this.#machines.values()) {
        machine.hover += (machine.hoverTarget - machine.hover) * Math.min(1, dt * 8);
        machine.group.position.y = machine.basePosition.y + Math.sin(elapsed * 1.2 + index * 1.7) * 0.15;
        machine.group.scale.setScalar(1 + machine.hover * 0.05);
        machine.glow.intensity = machine.glowIntensity + machine.hover * 260;
        machine.glow.color.copy(machine.baseColor).lerp(machine.hoverColor, machine.hover);
        if (machine.material) machine.material.emissiveIntensity = 0.12 + machine.hover * 0.55; // placeholder
        index++;
      }

      for (const screen of this.#menuScreens.values()) {
        screen.hover += (screen.hoverTarget - screen.hover) * Math.min(1, dt * 10);
        screen.material.emissiveIntensity = screen.baseIntensity + screen.hover * screen.glowBoost;
      }

      if (this.#menuRoom?.visible) {
        for (const asteroid of this.#menuAsteroids) {
          const t = elapsed * asteroid.speed + asteroid.phase;
          const amplitude = asteroid.amplitude;
          asteroid.mesh.position.set(
            asteroid.basePosition.x + Math.sin(t * 0.63 + 1.7) * amplitude * asteroid.depth,
            asteroid.basePosition.y + Math.sin(t) * amplitude * 0.55,
            asteroid.basePosition.z + Math.cos(t * 0.81) * amplitude
          );
          asteroid.mesh.rotation.set(
            asteroid.baseRotation.x + elapsed * asteroid.spin.x,
            asteroid.baseRotation.y + elapsed * asteroid.spin.y,
            asteroid.baseRotation.z + elapsed * asteroid.spin.z
          );
        }
      }
    }

    if (this.#level) {
      for (const bumper of this.#level.bumpers.values()) {
        if (bumper.flash <= 0) continue;
        bumper.flash = Math.max(0, bumper.flash - dt * 4);
        for (const material of bumper.materials) material.emissiveIntensity = material.userData.baseEmissive * (1 + bumper.flash * 3.9);
        bumper.ring?.scale.copy(bumper.baseScale).multiplyScalar(1 + bumper.flash * 0.18);
      }

      for (const trail of this.#level.trails) {
        if (!trail.active) continue;
        const inPlay = Boolean(trail.ball.userData.inPlay);
        trail.points.visible = inPlay;
        if (!inPlay) {
          trail.wasInPlay = false;
          continue;
        }
        // Bola que acaba de entrar en juego (o de reaparecer): el rastro empieza donde está.
        if (!trail.wasInPlay) this.#resetTrail(trail);
        trail.wasInPlay = true;
        const { x, y, z } = trail.ball.position;
        trail.positions.copyWithin(3, 0, trail.positions.length - 3);
        trail.positions.set([x, y, z], 0);
        trail.points.geometry.attributes.position.needsUpdate = true;
      }

      // Agujero negro lanzador: gira más deprisa y crece mientras se carga.
      for (const l of this.#level.launchers) {
        const charge = l.launcher.userData.charge ?? 0;
        l.spin += dt * (1.2 + charge * 16);
        l.hole.rotation.y = l.spin;
        l.hole.scale.setScalar(1 + charge * 0.12 + Math.sin(elapsed * 30) * charge * 0.03);
        l.ringMaterial.opacity = 0.35 + charge * 0.6;
      }
      // Pista de impulso: late suavemente. Multiplicadores: flotan.
      for (const boost of this.#level.boosts) boost.position.y = 0.03 + (Math.sin(elapsed * 6) + 1) * 0.02;
      for (const pad of this.#level.pads) {
        if (!pad) continue;
        const { prop, halo } = pad.userData;
        if (prop) prop.position.y = 0.12 + Math.sin(elapsed * 3) * 0.05; // flota (sin girar: el número se lee siempre)
        if (halo) halo.material.opacity = 0.78 + Math.sin(elapsed * 4) * 0.15; // el halo "respira"
        // Últimos 3 s (de 10): parpadea cada vez más rápido antes de desaparecer.
        const life = pad.userData.life ?? 1;
        pad.visible = life > 0.3 || Math.sin(elapsed * (14 + (0.3 - life) * 60)) > -0.2;
      }

      const { balls, ballShadows } = this.#level;
      for (let i = 0; i < (ballShadows?.length ?? 0); i++) {
        const mesh = balls[i];
        const shadow = ballShadows[i];
        shadow.visible = Boolean(mesh?.visible);
        if (mesh) shadow.position.set(mesh.position.x, 0.015, mesh.position.z);
      }

      for (const hole of this.#level.holes) {
        hole.pulse = Math.max(0, hole.pulse - dt * 2.5);
        hole.disc.rotation.y += dt * (1.6 + hole.pulse * 8);
        hole.disc.scale.setScalar(1 + hole.pulse * 0.25); // late al teletransportar
      }
    }
  }
}