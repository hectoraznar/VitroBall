/**
 * src/js/main.js
 * ---------------------------------------------------------------------------
 * Punto de entrada y "raíz de composición" de Vitro Ball.
 *
 * Aquí se crean los módulos, se conectan entre sí y se registra qué hace cada
 * estado de la FSM. La lógica concreta vive en cada módulo:
 *
 *   StateManager  -> reglas de transición entre estados
 *   SceneManager  -> todo lo 3D (escena, cámara, placeholders)
 *   PhysicsWorld  -> Cannon-es
 *   UIManager     -> todo el DOM superpuesto
 *
 * Flujo:  LOADING -> MENU -> TRANSITION -> GAMEPLAY
 *                      \-> HISTORY / HOW_TO_PLAY (escena 3D en pausa)
 *                                    \-> TRANSITION (botón "Jugar" de cada modo)
 * ---------------------------------------------------------------------------
 */

import '../style.css';

import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { FXAAPass } from 'three/addons/postprocessing/FXAAPass.js';

import { StateManager, GameState } from './stateManager.js';
import { SceneManager, LEVEL_LAYOUTS, MACHINE_IDS } from './sceneManager.js';
import { PhysicsWorld } from './physics.js';
import { randomSpots } from './spawner.js';
import { UIManager } from './uiManager.js';
import { AudioManager } from './audioManager.js';

// ===========================================================================
// 1. Renderer + post-procesado (bloom para el efecto neón)
// ===========================================================================

// Bloom activado por defecto. Para probar sin él (equipos lentos): http://localhost:5173/?bloom=0
const USE_BLOOM = new URLSearchParams(window.location.search).get('bloom') !== '0';

const canvas = document.getElementById('webgl');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: !USE_BLOOM, powerPreference: 'high-performance' });
// Resolución: hasta 1,5x en pantallas de alta densidad (2x cuadruplica el coste del post-procesado
// y apenas se nota). Si el equipo no llega a ~50 FPS en partida se baja sola (ver adaptQuality).
const BASE_PIXEL_RATIO = Math.min(window.devicePixelRatio, 1.5);
renderer.setPixelRatio(BASE_PIXEL_RATIO);
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.0;

const sceneManager = new SceneManager({ aspect: window.innerWidth / window.innerHeight });
const audio = new AudioManager();

// Música desde el primer instante posible. Los navegadores bloquean el audio
// hasta que hay un gesto real del usuario, así que:
//   1) se intenta arrancar ya al cargar,
//   2) se reintenta en cuanto ocurre CUALQUIER gesto (clic, tecla, rueda, touch…),
//   3) y se reintenta al volver a la pestaña.
// En cuanto uno de esos intentos desbloquea el AudioContext, la música sigue sola
// sin que el jugador tenga que hacer nada especial.
const startAudioOnce = () => {
  try { audio.unlock(); } catch {}
  if (audio.isMusicEnabled()) {
    try { audio.startMusic(); } catch {}
  }
};
startAudioOnce();

const GESTURES = ['pointerdown', 'pointerup', 'click', 'keydown', 'touchstart', 'touchend', 'wheel'];
const removeGestureUnlock = () => {
  for (const type of GESTURES) window.removeEventListener(type, startAudioOnce, true);
  document.removeEventListener('visibilitychange', onVisible);
};
const onVisible = () => {
  if (document.visibilityState === 'visible') startAudioOnce();
};
for (const type of GESTURES) window.addEventListener(type, startAudioOnce, true);
document.addEventListener('visibilitychange', onVisible);
// Refuerzos tras el load (algunos navegadores permiten resume tras el primer tick).
setTimeout(startAudioOnce, 300);
setTimeout(startAudioOnce, 1000);
// Si ya suena la música, dejamos de escuchar gestos (no hace falta más).
const audioPoll = setInterval(() => {
  if (audio.ready && audio.isMusicEnabled()) {
    removeGestureUnlock();
    clearInterval(audioPoll);
  }
}, 250);

// --- Auto-click único al cargar (petición explícita) -------------------------
// Se crea un botón oculto y se "pulsa" una sola vez al cargar. Los navegadores
// pueden ignorar clics sintéticos para autoplay; si lo permiten, la música
// arranca aquí; si no, los listeners de gestos reales de arriba la arrancarán.
const audioAutoBtn = document.createElement('button');
audioAutoBtn.type = 'button';
audioAutoBtn.className = 'audio-autoclick';
audioAutoBtn.tabIndex = -1;
audioAutoBtn.setAttribute('aria-hidden', 'true');
audioAutoBtn.addEventListener('click', startAudioOnce);
(document.body || document.documentElement).appendChild(audioAutoBtn);
const fireAutoClick = () => {
  try { audioAutoBtn.click(); } catch {}
  try {
    // Además, un pointerdown sintético por si el navegador lo tiene en cuenta.
    window.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, composed: true, pointerType: 'mouse' }));
  } catch {}
};
setTimeout(fireAutoClick, 0);
setTimeout(fireAutoClick, 600);
if (document.readyState !== 'complete') {
  window.addEventListener('load', () => setTimeout(fireAutoClick, 0), { once: true });
}

let composer = null;
if (USE_BLOOM) {
  // Con post-procesado se pierde el antialiasing del canvas. Antes se usaba MSAA x4 en el render
  // target HalfFloat: era la parte más cara de cada frame (≈17 ms en una GPU integrada a 1024×768,
  // más que la escena y el bloom juntos). Ahora el suavizado lo hace FXAA al final (≈3 ms).
  const target = new THREE.WebGLRenderTarget(window.innerWidth, window.innerHeight, { type: THREE.HalfFloatType });
  composer = new EffectComposer(renderer, target);
  composer.addPass(new RenderPass(sceneManager.scene, sceneManager.camera));
  // Bloom contenido (umbral más alto): brillan los neones, no las pantallas ni los textos.
  composer.addPass(new UnrealBloomPass(new THREE.Vector2(window.innerWidth, window.innerHeight), 0.6, 0.5, 0.4));
  composer.addPass(new OutputPass());
  composer.addPass(new FXAAPass()); // después de OutputPass: trabaja sobre la imagen final (sRGB)
}

/**
 * Calidad adaptativa: si en partida la media de frames pasa de ~21 ms (< 48 FPS) durante 2 s,
 * se baja la resolución interna un 10 % (como mucho hasta el 75 %, para no perder nitidez).
 * Nunca toca la física ni los efectos: solo cuántos píxeles se dibujan.
 */
const quality = { scale: 1, time: 0, frames: 0 };
function adaptQuality(dt) {
  if (dt >= 0.1) return; // pestaña en segundo plano o pausa: no cuenta
  quality.time += dt;
  quality.frames++;
  if (quality.time < 2) return;
  const average = quality.time / quality.frames;
  quality.time = 0;
  quality.frames = 0;
  if (average <= 1 / 48 || quality.scale <= 0.75) return;
  quality.scale = Math.max(0.75, quality.scale - 0.1);
  renderer.setPixelRatio(BASE_PIXEL_RATIO * quality.scale);
  composer?.setPixelRatio(BASE_PIXEL_RATIO * quality.scale);
}

// ===========================================================================
// 2. Sesión de juego (puntuaciones y bolas)
// ===========================================================================

const RULES = Object.freeze({
  balls: 3, // bolas por jugador
  crossPoints: 50, // multijugador: pasar la bola a la mesa rival
  drainBonus: 500, // multijugador: el rival pierde una bola
});

/** Bolas simultáneas en la mesa. */
const COREANO_BALL_COUNT = 3; // modo coreano
const BALL_COUNT = Object.freeze({ normal: 1, coreano: COREANO_BALL_COUNT });

/**
 * Multiplicadores de puntos (multiplier_x*.glb): aparece uno en cada mesa en un
 * sitio al azar (spawner.js) y, si nadie lo recoge en 10 s, desaparece. Al pasar la
 * bola por encima, los puntos de ese jugador se multiplican 10 s. Los hay buenos
 * (x2, x4) y malos (x0.5, x0.25).
 *
 * Cola (FIFO): solo hay uno activo por jugador. Si recoge otro mientras tanto, espera
 * en la cola y se activa (con sus 10 s completos) cuando termina el actual.
 */
const MULTIPLIERS = Object.freeze({
  types: [
    { type: 'x2', factor: 2, weight: 0.35 },
    { type: 'x4', factor: 4, weight: 0.15 },
    { type: 'x0.5', factor: 0.5, weight: 0.3 },
    { type: 'x0.25', factor: 0.25, weight: 0.2 },
  ],
  duration: 10, // segundos que dura el efecto, contados desde que se ACTIVA
  life: 10, // segundos que está en la mesa esperando a que lo recojan
  respawn: 4, // segundos hasta que aparece otro
  radius: 1.05, // distancia bola-centro para recogerlo (≈ radio del disco)
});

/**
 * Pistas de impulso (por mesa y partida): sitio y dirección al azar. Solitario: exactamente 2;
 * multijugador: 2-3 por jugador. La dirección se elige al crearlas y no cambia: las flechas del
 * modelo apuntan a donde empujan (cualquier ángulo salvo los 90° que miran al desagüe).
 */
const BOOSTS = Object.freeze({ solo: [2, 2], versus: [2, 3], downCone: Math.PI / 4 });

/** Dirección al azar [x, z] (z negativa = hacia arriba de la mesa), nunca hacia el desagüe. */
function randomBoostDir() {
  // Ángulo desde "arriba" en sentido horario: ±(180° - 45°) deja fuera solo el cono de abajo.
  const angle = (Math.random() * 2 - 1) * (Math.PI - BOOSTS.downCone);
  return [Math.sin(angle), -Math.cos(angle)];
}

/**
 * Agujeros negros: aparece una pareja en dos sitios al azar de la máquina, dura 15 s
 * y desaparecen los dos a la vez. La bola que entra en uno sale por el otro.
 */
const BLACK_HOLES = Object.freeze({ life: 15, firstDelay: 6, gap: 9 });

/**
 * VITRO: habilidad única de cada estilo.
 *   default -> Sacudida: empuja la bola. Abusar (3 en 6 s) provoca TILT: flippers bloqueados 3 s.
 *   ninja   -> la bola se vuelve invisible 5 s y solo deja un rastro.
 */
const VITRO = Object.freeze({
  cooldown: { default: 1.2, ninja: 15 },
  ninjaTime: 5,
  tiltShakes: 3,
  tiltWindow: 6,
  tiltTime: 3,
});

/** Estilo elegido por cada jugador (se recuerda entre partidas). */
const playerStyles = ['default', 'default'];

const session = {
  mode: 'solo',
  gameMode: 'normal', // 'normal' (una bola) | 'coreano' (tres a la vez)
  scores: [0],
  balls: [RULES.balls],
  ballSide: 0, // jugador en cuya mesa está la bola (se resalta en el HUD)
  started: false, // false mientras se eligen estilos
  over: false,
  time: 0,
  ghost: 0, // segundos de bola invisible (Ninja) que quedan
  vitro: [], // por jugador: { cooldown, tilt, shakes: number[] }
  mult: [], // por jugador: { factor, time, queue: number[] } activo + pendientes (FIFO)
  pads: [], // por jugador: { type, factor, pos, timer, life } multiplicador sobre la mesa
  boosts: [], // [{ player, pos }] pistas de impulso de esta partida
  holes: { pos: null, timer: 0 }, // pareja de agujeros negros: posiciones (o null) y su temporizador
};

/** Mesa en juego: { machineId, meshes } (la rellena TRANSITION). */
let currentLevel = null;

function refreshHud() {
  ui.updateScores(session.scores, session.ballSide, session.balls, RULES.balls, session.mult);
  refreshCabinet();
}

/** Marcador del propio mueble: pantallas (puntos, multiplicador, VITRO) y LEDs de vidas. */
function refreshCabinet() {
  sceneManager.updateCabinet({
    scores: session.scores,
    balls: session.balls,
    mult: session.mult,
    vitro: session.vitro,
    active: session.ballSide,
    versus: (LEVEL_LAYOUTS[currentLevel?.machineId]?.players ?? 1) > 1,
  });
}

/** (Re)empieza la partida en la mesa actual. */
function startGame() {
  const layout = LEVEL_LAYOUTS[currentLevel.machineId];
  // En multijugador la primera bola sale hacia un jugador al azar.
  const server = layout.players > 1 ? Math.floor(Math.random() * layout.players) : 0;

  session.mode = layout.mode;
  session.scores = Array(layout.players).fill(0);
  session.balls = Array(layout.players).fill(RULES.balls);
  session.ballSide = server;
  session.started = false;
  session.over = false;
  session.time = 0;
  session.ghost = 0;
  session.vitro = Array.from({ length: layout.players }, () => ({ cooldown: 0, tilt: 0, shakes: [] }));
  session.mult = Array.from({ length: layout.players }, () => ({ factor: 1, time: 0, queue: [] }));
  session.pads = Array.from({ length: layout.players }, () => ({ type: null, timer: 2, life: 0 }));
  session.pads.forEach((_, player) => sceneManager.setMultiplierPad(player, null));
  session.holes = { pos: null, timer: BLACK_HOLES.firstDelay };

  releaseAllFlippers();
  // En solitario no hay estilos ni habilidades: empieza el pinball directamente.
  // En multijugador se conserva el selector de estilos y su funcionamiento original.
  physics.buildLevel(layout, currentLevel.meshes, {
    server,
    serving: false,
    ballCount: BALL_COUNT[session.gameMode] ?? 1, // modo coreano: 3 bolas a la vez
    gameMode: session.gameMode, // 'normal' | 'coreano': en coreano, al drenar se repone otra
  });
  // Pistas de impulso nuevas en cada partida: 2-3 por mesa, en sitios al azar de esa mesa.
  session.boosts = [];
  const [min, max] = BOOSTS[layout.mode];
  for (const { player } of layout.halves) {
    const count = min + Math.floor(Math.random() * (max - min + 1));
    const taken = session.boosts.map((b) => b.pos);
    for (const pos of randomSpots(layout, { player, count, minDist: 3.2, taken })) session.boosts.push({ player, pos, dir: randomBoostDir() });
  }
  physics.setBoosts(session.boosts);
  sceneManager.setBoosts(session.boosts);
  physics.setBlackHoles(null);
  sceneManager.setBlackHoles(null);
  sceneManager.setBallTrail(false);
  ui.hideGameOver();
  if (layout.mode === 'solo') beginPlay();
  else ui.showStylePicker(playerStyles.slice(0, layout.players));
  refreshHud();
}

function beginPlay() {
  if (session.started || session.over) return;
  session.started = true;
  ui.hideStylePicker();
  physics.startServing();
  audio.playStart();
  audio.startMusic();
}

/** Usa la habilidad VITRO de un jugador. */
function useVitro(player) {
  if (session.mode === 'solo') return;
  const state = session.vitro[player];
  if (!session.started || session.over || !state || state.cooldown > 0 || state.tilt > 0) return;
  const style = playerStyles[player];

  if (style === 'ninja') {
    session.ghost = VITRO.ninjaTime;
    physics.ghost = true;
    sceneManager.setBallTrail(true);
  } else {
    if (!physics.nudge()) return;
    state.shakes = state.shakes.filter((t) => session.time - t < VITRO.tiltWindow);
    state.shakes.push(session.time);
    if (state.shakes.length >= VITRO.tiltShakes) {
      // Penalización por abusar de la vibración.
      state.tilt = VITRO.tiltTime;
      state.shakes = [];
      physics.setTilted(player, true);
    }
  }
  state.cooldown = VITRO.cooldown[style];
}

/** Cuenta atrás de habilidades y TILT (cada frame en partida). */
function tickVitro(dt) {
  if (!session.started || session.mode === 'solo') return;
  session.time += dt;
  if (session.ghost > 0) {
    session.ghost -= dt;
    if (session.ghost <= 0) {
      physics.ghost = false;
      sceneManager.setBallTrail(false);
    }
  }
  session.vitro.forEach((state, player) => {
    state.cooldown = Math.max(0, state.cooldown - dt);
    if (state.tilt > 0) {
      state.tilt -= dt;
      if (state.tilt <= 0) physics.setTilted(player, false);
    }
  });
  ui.updateVitro(session.vitro);
}

/** Sitios ocupados por boosts, multiplicadores y agujeros negros (para no superponerlos). */
function takenSpots() {
  return [...session.boosts.map((b) => b.pos), ...session.pads.filter((p) => p.type).map((p) => p.pos), ...(session.holes.pos ?? [])];
}

/**
 * Recoge un multiplicador: si no hay ninguno activo se activa ya (10 s); si lo hay,
 * espera en la cola y no toca al activo.
 */
function collectMultiplier(mult, factor) {
  if (mult.time > 0) mult.queue.push(factor);
  else Object.assign(mult, { factor, time: MULTIPLIERS.duration });
  audio.playMultiplier();
}

/** Avanza el multiplicador activo; al acabar entra el siguiente de la cola (o vuelve a x1). */
function advanceMultiplier(mult, dt) {
  if (mult.time <= 0) return false;
  mult.time -= dt;
  if (mult.time > 0) return false;
  const next = mult.queue.shift();
  Object.assign(mult, next === undefined ? { factor: 1, time: 0 } : { factor: next, time: MULTIPLIERS.duration });
  return true;
}

/** Multiplicadores: aparición, caducidad, recogida por la bola y cola de efectos (cada frame). */
function tickMultipliers(dt) {
  if (!session.started || session.over || !physics.isActive) return;
  const layout = LEVEL_LAYOUTS[currentLevel.machineId];
  const balls = physics.inPlayPositions; // [x, z] de cada bola en juego (1 o 3)
  let changed = false;

  session.pads.forEach((pad, player) => {
    if (!pad.type) {
      pad.timer -= dt;
      if (pad.timer > 0) return;
      // Tipo al azar según su peso y sitio al azar de esa mesa (lejos de lo que ya hay).
      const [pos] = randomSpots(layout, { player, count: 1, minDist: 2.4, taken: takenSpots() });
      if (!pos) {
        pad.timer = 1; // sin sitio libre ahora: se reintenta en 1 s
        return;
      }
      let roll = Math.random();
      const pick = MULTIPLIERS.types.find((t) => (roll -= t.weight) <= 0) ?? MULTIPLIERS.types[0];
      Object.assign(pad, { ...pick, pos, life: MULTIPLIERS.life });
      sceneManager.setMultiplierPad(player, pad.type, pad.pos);
      return;
    }
    if (balls.some(([x, z]) => Math.hypot(x - pad.pos[0], z - pad.pos[1]) < MULTIPLIERS.radius)) {
      collectMultiplier(session.mult[player], pad.factor);
      changed = true;
    } else {
      // Nadie lo ha recogido: caduca a los 10 s de aparecer.
      pad.life -= dt;
      sceneManager.setPadLife(player, pad.life / MULTIPLIERS.life);
      if (pad.life > 0) return;
    }
    Object.assign(pad, { type: null, timer: MULTIPLIERS.respawn });
    sceneManager.setMultiplierPad(player, null);
  });

  for (const mult of session.mult) changed = advanceMultiplier(mult, dt) || changed;
  if (changed) refreshHud();
  ui.updateMultipliers(session.mult);
}

/** Agujeros negros: aparece una pareja, dura 15 s, desaparecen los dos y al rato sale otra. */
function tickBlackHoles(dt) {
  if (!session.started || session.over || !physics.isActive) return;
  const holes = session.holes;
  holes.timer -= dt;
  if (holes.timer > 0) return;
  if (holes.pos) {
    holes.pos = null;
    holes.timer = BLACK_HOLES.gap;
  } else {
    // Dos sitios distintos y separados de toda la máquina (pueden caer en mesas distintas).
    const layout = LEVEL_LAYOUTS[currentLevel.machineId];
    const pos = randomSpots(layout, { count: 2, room: 1.3, minDist: 6, taken: takenSpots() });
    if (pos.length < 2) {
      holes.timer = 1;
      return;
    }
    holes.pos = pos;
    holes.timer = BLACK_HOLES.life;
  }
  physics.setBlackHoles(holes.pos);
  sceneManager.setBlackHoles(holes.pos);
}

/** Guarda el mejor marcador local de cada modo. */
function saveRecord(score) {
  const key = `vitroball-best-${session.mode}${session.gameMode === 'coreano' ? '-coreano' : ''}`;
  let best = 0;
  try {
    best = Number(localStorage.getItem(key)) || 0;
    if (score > best) localStorage.setItem(key, String(score));
  } catch {
    // Sin almacenamiento (modo privado): simplemente no hay récord.
  }
  return { best: Math.max(best, score), isNew: score > best };
}

/** @param {number} loser  Jugador que se ha quedado sin bolas. */
function endGame(loser) {
  session.over = true;
  physics.stopServing();
  audio.playGameOver();
  audio.stopMusic();

  const fmt = (n) => n.toLocaleString('es-ES');
  const { best, isNew } = saveRecord(Math.max(...session.scores));
  const record = isNew ? ' · ¡Nuevo récord!' : ` · Récord: ${fmt(best)}`;
  if (session.mode === 'solo') {
    ui.showGameOver({ title: 'Fin de la partida', text: `Puntuación final: ${fmt(session.scores[0])}${record}` });
    return;
  }
  // Victoria instantánea: gana quien aún conserva bolas.
  ui.showGameOver({
    title: `¡Gana el Jugador ${2 - loser}!`,
    text: `Jugador 1: ${fmt(session.scores[0])}  ·  Jugador 2: ${fmt(session.scores[1])}${record}`,
  });
}

// ===========================================================================
// 3. Física, FSM y UI
// ===========================================================================

const physics = new PhysicsWorld({
  onBumperHit: (id, points, player) => {
    sceneManager.flashBumper(id);
    audio.playBumper();
    if (session.over) return;
    session.scores[player] += Math.round(points * (session.mult[player]?.factor ?? 1));
    refreshHud();
  },
  onCross: (toPlayer, fromPlayer) => {
    session.ballSide = toPlayer;
    if (!session.over) session.scores[fromPlayer] += RULES.crossPoints;
    refreshHud();
  },
  onTeleport: () => {
    sceneManager.pulseBlackHoles();
    audio.playTeleport();
  },
  onBoost: () => audio.playBoost(),
  onCollision: (strength, kind) => {
    // Los bumpers ya tienen su sonido propio (onBumperHit).
    if (kind === 'bumper') return;
    // Ignora roces muy suaves (bola rodando) para no hacer ruido constante.
    if (strength < 0.08) return;
    audio.playCollision(strength);
  },
  onDrain: (player) => {
    if (session.over) return;
    audio.playDrain();
    session.ballSide = player; // la siguiente bola sale hacia quien la perdió
    if (session.mode === 'versus') session.scores[1 - player] += RULES.drainBonus;

    if (session.gameMode === 'coreano') {
      // Pierde una vida, pero la bola se repone arriba (sin lanzar) y siguen 3 en juego.
      session.balls[player] -= 1;
      refreshHud();
      if (session.balls[player] === 0) endGame(player);
      return;
    }

    session.balls[player] -= 1;
    refreshHud();
    if (session.balls[player] === 0) endGame(player);
  },
});

const fsm = new StateManager();

const ui = new UIManager(document.getElementById('ui-root'), {
  onSelectMachine: (id) => selectMachine(id),
  onHoverMachine: (id) => sceneManager.setHovered(id),
  onPlayMachine: (id) =>
    fsm.transitionTo(GameState.TRANSITION, { machineId: id, gameMode: ui.getGameMode() }),
  onBackToMenu: () => fsm.transitionTo(GameState.MENU),
  onExitGame: () => fsm.transitionTo(GameState.MENU),
  onStyleChange: (player, style) => {
    playerStyles[player] = style;
  },
  onStart: () => beginPlay(),
  onRestart: () => {
    if (fsm.is(GameState.GAMEPLAY)) startGame();
  },
  onToggleMusic: () => audio.toggleMusic(),
});
ui.setMusicEnabled(audio.isMusicEnabled());

/**
 * El menú solo acepta clics cuando ya terminó su animación de entrada; así no
 * se puede elegir una máquina a mitad de un vuelo de cámara.
 */
let menuReady = false;

/** Inicia la transición hacia una máquina (solo desde el menú). */
function selectMachine(machineId) {
  if (menuReady && fsm.is(GameState.MENU)) {
    fsm.transitionTo(GameState.TRANSITION, { machineId, gameMode: ui.getGameMode() });
  }
}

/** Abre una página desde su cartel 3D (solo desde el menú). */
async function openMenuPage(pageId) {
  if (!menuReady || !fsm.is(GameState.MENU)) return;
  menuReady = false;
  sceneManager.setHoveredTarget(null);
  ui.setCursor('default');
  await ui.hideMenu();

  const arrived = await sceneManager.flyToScreen(pageId);
  if (!arrived) {
    await sceneManager.flyToMenu();
    ui.showMenu();
    menuReady = true;
    return;
  }
  await fsm.transitionTo(pageId === 'HISTORY' ? GameState.HISTORY : GameState.HOW_TO_PLAY);
}

// ===========================================================================
// 4. Qué hace cada estado
// ===========================================================================

/**
 * La pantalla de carga dura ~7 s (6,3 s de cinemática + 0,7 s de fundido). Si los
 * modelos aún no han terminado de cargar al llegar a ese tope, se entra igualmente:
 * `loadAssets` sigue en segundo plano y la escena del menú se monta al completarse.
 */
const LOADING_MAX_MS = 6300;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

fsm.register(GameState.LOADING, {
  async onEnter() {
    ui.showLoading();
    const assets = sceneManager.loadAssets((progress) => ui.setLoadingProgress(progress));
    await Promise.race([assets, sleep(LOADING_MAX_MS)]);

    // El canvas aparece mientras la pantalla de carga se desvanece (fundido cruzado).
    const hidingLoader = ui.hideLoading();
    ui.revealScene();
    await hidingLoader;

    await fsm.transitionTo(GameState.MENU);
  },
});

fsm.register(GameState.MENU, {
  async onEnter({ from }) {
    menuReady = false;
    if (from === GameState.LOADING) {
      ui.showMenu();
      await sceneManager.playIntro();
    } else if (from === GameState.GAMEPLAY) {
      // Sale de la mesa: cámara de vuelta al menú y la mesa se pliega.
      await Promise.all([sceneManager.unloadLevel(), sceneManager.flyToMenu()]);
      ui.showMenu();
    } else {
      // Viene de una pagina de UI: la camara vuelve al menu.
      await sceneManager.flyToMenu();
      ui.showMenu();
    }
    menuReady = true;
  },
  async onExit() {
    menuReady = false;
    sceneManager.setHovered(null);
    ui.setCursor('default');
    await ui.hideMenu();
  },
});

fsm.register(GameState.TRANSITION, {
  async onEnter({ payload }) {
    const { machineId } = payload;
    const gameMode = payload.gameMode === 'coreano' ? 'coreano' : 'normal';

    // 1) La cámara vuela hasta la vista de pájaro sobre la máquina elegida.
    const arrived = await sceneManager.flyToMachine(machineId);
    if (!arrived) return;

    // 2) Al llegar se cargan los placeholders de esa mesa.
    const meshes = await sceneManager.loadLevel(machineId);
    currentLevel = { machineId, meshes };

    // 3) Empieza la partida (GAMEPLAY crea la física).
    await fsm.transitionTo(GameState.GAMEPLAY, { machineId, gameMode });
  },
});

fsm.register(GameState.GAMEPLAY, {
  onEnter({ payload }) {
    const layout = LEVEL_LAYOUTS[payload.machineId];
    ui.showHud({ players: layout.players, mode: layout.mode });
    session.gameMode = payload.gameMode === 'coreano' ? 'coreano' : 'normal';
    startGame();
  },
  async onExit() {
    releaseAllFlippers();
    physics.dispose();
    currentLevel = null;
    await ui.hideHud();
  },
});

// HISTORY y HOW_TO_PLAY comparten comportamiento: página HTML + escena 3D en pausa
// (la pausa la aplica el bucle de animación con fsm.isUIPage()).
for (const page of [GameState.HISTORY, GameState.HOW_TO_PLAY]) {
  fsm.register(page, {
    onEnter: () => ui.showPage(page),
    onExit: () => ui.hidePage(),
  });
}

// ===========================================================================
// 5. Entrada del usuario
// ===========================================================================

const pointer = new THREE.Vector2();

function toNdc(event) {
  pointer.set((event.clientX / window.innerWidth) * 2 - 1, -(event.clientY / window.innerHeight) * 2 + 1);
  return pointer;
}

// --- Ratón / toque sobre el canvas ---
const activeTouches = new Map(); // pointerId -> { player, side }

window.addEventListener('pointerdown', () => audio.unlock(), { passive: true });

canvas.addEventListener('pointermove', (event) => {
  if (!menuReady || !fsm.is(GameState.MENU)) return;
  const target = sceneManager.pickMenuTarget(...toNdc(event).toArray());
  sceneManager.setHoveredTarget(target);
  ui.setCursor(target ? 'pointer' : 'default');
});

canvas.addEventListener('click', (event) => {
  if (!menuReady || !fsm.is(GameState.MENU)) return;
  const target = sceneManager.pickMenuTarget(...toNdc(event).toArray());
  if (!target) return;
  if (target.type === 'page') openMenuPage(target.id);
  else selectMachine(target.id);
});

// Un "control" es { player, part } con part = 'left' | 'right' (flippers), 'plunger' (muelle) o 'vitro' (habilidad).
const sameControl = (a, b) => a && b && a.player === b.player && a.part === b.part;

function pressControl({ player, part }, pressed) {
  if (part === 'left' || part === 'right') {
    sceneManager.pressCabinetButton(player, part, pressed);
    if (pressed) audio.playFlipper();
  }
  // Mientras se eligen estilos, la tecla del muelle también empieza la partida.
  if (!session.started) {
    if (pressed && part === 'plunger') beginPlay();
    return;
  }
  if (part === 'vitro') {
    if (pressed) useVitro(player);
  } else if (part === 'plunger') {
    if (!pressed) {
      // Al soltar: disparo. Sonido proporcional a la carga del muelle.
      const plunger = physics.plungers.find((p) => p.player === player);
      const power = plunger?.tension ?? 0.4;
      if (plunger?.pulling || power > 0) audio.playLaunch(power);
    }
    physics.setPlunger(player, pressed);
  } else physics.setFlipper(player, part, pressed);
}

/**
 * Control que corresponde a un toque: se mira en qué punto de la mesa cae.
 * El carril de la mesa es el muelle; si no, el lado del flipper.
 * Multijugador: J1 juega en x < 0 y J2 en x > 0.
 */
function controlAtTouch(event) {
  const point = sceneManager.pickTablePoint(...toNdc(event).toArray());
  if (!point || !currentLevel) return null;
  const { halves } = LEVEL_LAYOUTS[currentLevel.machineId];
  const half = halves.find((h) => h.side * point.x >= 0) ?? halves[0];
  const inLane = point.x > half.lane[0] - 0.5 && point.x < half.lane[1] + 0.3;
  return { player: half.player, part: inLane ? 'plunger' : point.x < half.flipperMidX ? 'left' : 'right' };
}

// En partida, tocar la mesa a la izquierda/derecha acciona ese flipper; tocar el carril, el muelle.
canvas.addEventListener('pointerdown', (event) => {
  if (!fsm.is(GameState.GAMEPLAY) || event.pointerType === 'mouse') return;
  const target = controlAtTouch(event);
  if (!target) return;
  activeTouches.set(event.pointerId, target);
  pressControl(target, true);
});
const releaseTouch = (event) => {
  const target = activeTouches.get(event.pointerId);
  if (!target) return;
  activeTouches.delete(event.pointerId);
  const stillHeld = [...activeTouches.values()].some((other) => sameControl(other, target));
  pressControl(target, stillHeld);
};
canvas.addEventListener('pointerup', releaseTouch);
canvas.addEventListener('pointercancel', releaseTouch);

// --- Teclado ---
// Mantener pulsada la tecla del muelle lo tensa; al soltarla, dispara.
const FLIPPER_KEYS = {
  solo: {
    ArrowLeft: { player: 0, part: 'left' },
    KeyA: { player: 0, part: 'left' },
    ArrowRight: { player: 0, part: 'right' },
    KeyD: { player: 0, part: 'right' },
    Space: { player: 0, part: 'plunger' },
    KeyW: { player: 0, part: 'plunger' },
    ArrowUp: { player: 0, part: 'plunger' },
  },
  // Teclas de la presentación: J1 A/D/W/S, J2 flechas.
  versus: {
    KeyA: { player: 0, part: 'left' },
    KeyD: { player: 0, part: 'right' },
    KeyW: { player: 0, part: 'plunger' },
    KeyS: { player: 0, part: 'vitro' },
    ArrowLeft: { player: 1, part: 'left' },
    ArrowRight: { player: 1, part: 'right' },
    ArrowUp: { player: 1, part: 'plunger' },
    ArrowDown: { player: 1, part: 'vitro' },
  },
};
const heldKeys = new Set();

function currentFlipperKeys() {
  return currentLevel ? FLIPPER_KEYS[LEVEL_LAYOUTS[currentLevel.machineId].mode] : {};
}

function releaseAllFlippers() {
  heldKeys.clear();
  activeTouches.clear();
  physics.releaseFlippers();
  sceneManager.releaseCabinetButtons();
}

window.addEventListener('keydown', (event) => {
  audio.unlock();
  if (event.code === 'Escape') {
    if (fsm.is(GameState.GAMEPLAY, GameState.HISTORY, GameState.HOW_TO_PLAY)) fsm.transitionTo(GameState.MENU);
    return;
  }

  const target = currentFlipperKeys()[event.code];
  if (!target || !fsm.is(GameState.GAMEPLAY)) return;
  event.preventDefault();
  if (event.repeat) return;
  heldKeys.add(event.code);
  pressControl(target, true);
});

window.addEventListener('keyup', (event) => {
  const keys = currentFlipperKeys();
  const target = keys[event.code];
  if (!target) return;
  heldKeys.delete(event.code);
  // El control sigue activo si queda pulsada otra tecla del mismo (A + ←).
  const stillHeld = [...heldKeys].some((code) => sameControl(keys[code], target));
  pressControl(target, stillHeld);
});

// Si la pestaña pierde el foco con una tecla pulsada, no queda el flipper "atascado".
window.addEventListener('blur', releaseAllFlippers);

// ===========================================================================
// 6. Redimensionado
// ===========================================================================

window.addEventListener('resize', () => {
  const width = window.innerWidth;
  const height = window.innerHeight;
  renderer.setSize(width, height);
  composer?.setSize(width, height);
  sceneManager.onResize(width / height);
});

// ===========================================================================
// 7. Bucle de animación
// ===========================================================================

const timer = new THREE.Timer();
timer.connect(document); // ignora el tiempo que la pestaña pasa en segundo plano
let elapsed = 0;

function frame(timestamp) {
  // Se consume siempre el delta: al salir de una pausa no hay un salto brusco de tiempo.
  timer.update(timestamp);
  const dt = Math.min(timer.getDelta(), 0.1);

  // UI_PAGES: la escena 3D está en pausa (ni se actualiza ni se renderiza).
  if (fsm.isUIPage()) return;
  // LOADING: la pantalla de carga tapa el canvas; no gastar GPU para que la
  // cinemática de las naves no vaya a tirones mientras se cargan los modelos.
  if (fsm.is(GameState.LOADING)) return;

  elapsed += dt;
  sceneManager.update(dt, elapsed);

  if (fsm.is(GameState.GAMEPLAY)) {
    physics.update(dt);
    tickVitro(dt);
    tickMultipliers(dt);
    tickBlackHoles(dt);
    refreshCabinet(); // una vez por frame (cuentas atrás); solo redibuja si cambia el texto
    adaptQuality(dt);
  }

  // Las etiquetas HTML siguen a los modelos mientras el menú está activo.
  if (fsm.is(GameState.MENU)) {
    const labels = MACHINE_IDS.map((id) => {
      const { x, y, visible } = sceneManager.projectToScreen(id, window.innerWidth, window.innerHeight);
      return { id, x, y, visible };
    });
    ui.setMachineLabelPositions(labels);
  }

  if (composer) composer.render();
  else renderer.render(sceneManager.scene, sceneManager.camera);
}

renderer.setAnimationLoop(frame);

// ===========================================================================
// 8. Arranque
// ===========================================================================

fsm.start(GameState.LOADING);
