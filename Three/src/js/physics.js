/**
 * src/js/physics.js
 * ---------------------------------------------------------------------------
 * Física de la mesa con Cannon-es.
 *
 * Recibe un "layout" (datos puros, ver LEVEL_LAYOUTS en sceneManager.js) y los
 * meshes que ya creó el SceneManager. Crea los cuerpos físicos y, en cada
 * paso, copia posición/rotación de los cuerpos dinámicos a sus meshes.
 *
 * Convención de ejes (la mesa está plana, vista desde arriba):
 *   +X = derecha   |   +Y = arriba   |   -Z = "arriba" de la pantalla
 *   +Z = hacia el jugador (por ahí está el desagüe)
 *
 * La inclinación real de un pinball se simula con la gravedad: además de caer
 * hacia -Y (para apoyarse en el suelo) tiene una componente Z que empuja la
 * bola hacia los flippers.
 *
 * Multijugador: dos mesas lado a lado (J1 en x < 0, J2 en x > 0) que comparten
 * la zona de arriba. Si la bola pasa por arriba al otro lado, cae en la mesa
 * del rival. Cada mesa tiene su muelle en el carril exterior.
 * ---------------------------------------------------------------------------
 */

import * as CANNON from 'cannon-es';

// --- Parámetros de ajuste (tócalos para cambiar la "sensación" del juego) ---
export const PHYSICS_CONFIG = Object.freeze({
  fixedStep: 1 / 120, // paso fijo: estable y evita que la bola atraviese paredes
  gravityY: -30, // mantiene la bola pegada al suelo
  gravityZ: 26, // "inclinación" de la mesa: tira de la bola hacia el jugador
  maxBallSpeed: 52, // límite de velocidad (evita túneles de colisión; antes 48)
  bumperKick: 17, // impulso extra al chocar contra un bumper
  starKick: 9, // las estrellas también rebotan, algo menos que un bumper
  flipperSpeedUp: 24, // rad/s al pulsar (antes 16: golpe más fuerte)
  flipperKick: 6, // impulso extra hacia arriba cuando un flipper que sube golpea la bola
  flipperSpeedDown: 9, // rad/s al soltar
  spawnDelay: 0.7, // segundos antes de lanzar la bola
  drainZMargin: 0.6, // la bola se da por perdida si z > mitad de la mesa - margen
  stuckTime: 2.5, // segundos sin salir de un círculo pequeño (parada o rebotando en un hueco)...
  stuckRadius: 0.9, // ...de este radio: entonces se considera atascada y se recupera
  recoverSpeed: 7, // empujón de recuperación hacia la zona abierta de su mesa (crece si se repite)...
  recoverSpeedMax: 12, // ...hasta este máximo (nada de teletransportes)
  crossMargin: 1, // multijugador: la bola "cambia de mesa" al pasar esta distancia del centro
  plungerPullTime: 1, // segundos para cargar del todo el agujero negro lanzador
  plungerSpeedMin: 28, // velocidad de lanzamiento sin cargar...
  plungerSpeedMax: 44, // ...y totalmente cargado
  launcherOffset: 0.65, // la bola gira en el agujero negro, por encima del tope del carril
  boostSpeed: 32, // pista de impulso (boost.glb): la bola sale a esta velocidad en la dirección de sus flechas
  boostRadius: 0.8,
  boostCooldown: 0.6,
  meteorSpeed: 5, // los meteoritos van en línea recta a esta velocidad constante y solo giran al chocar
  meteorMaxZ: 3.4, // límite inferior de su zona (no bajan a los flippers): barrera solo para ellos
  meteorJitter: 0.06, // desvío máximo (rad) que se añade al rebote: evita recorridos que se repiten siempre
  holeRadius: 0.6, // agujeros negros: la bola entra si su centro pasa a esta distancia...
  holeExitSpeed: 5, // ...y sale por el otro con al menos esta velocidad
  holeCooldown: 0.8, // segundos sin teletransporte tras uno (evita ir y volver al rebotar)
  starCooldown: 0.6, // segundos antes de que una estrella vuelva a puntuar
});

const AXIS_Y = new CANNON.Vec3(0, 1, 0);

export class PhysicsWorld {
  /**
   * @param {{ onBumperHit?: (id: string, points: number, player: number) => void,
   *           onCross?: (toPlayer: number, fromPlayer: number) => void,
   *           onDrain?: (player: number) => void,
   *           onBoost?: (player: number) => void,
   *           onTeleport?: (from: number[], to: number[]) => void,
   *           onRecover?: (x: number, z: number) => void,
   *           onCollision?: (strength: number, kind: string) => void }} callbacks
   *   player = índice del jugador (0 = J1, 1 = J2). En solitario siempre 0.
   */
  constructor(callbacks = {}) {
    this.callbacks = callbacks;
    this.world = null;
    this.balls = []; // por bola: { body, mesh, inPlay, stuck, holeLock, holeReadyAt, boostReadyAt, lastHitter, ballSide, pendingKicks, flipperKick, onCollide }
    this.ballCount = 1; // bolas simultáneas en juego (modo normal = 1, modo coreano = 3)
    this.gameMode = 'normal'; // 'normal' | 'coreano'
    this.ballMesh = null; // alias: mesh de la primera bola
    this.flippers = [];
    this.plungers = [];
    this.movers = []; // meteoritos: van en línea recta y rebotan al chocar
    this.boosts = []; // [{ player, pos: [x, z] }] pistas de impulso de esta partida (al azar)
    this.holes = null; // [[x, z], [x, z]] pareja de agujeros negros activa (o null)
    this.layout = null;

    this._time = 0;
    this._accumulator = 0;
    this._spawnTimer = 0;
    this._serving = true; // false al terminar la partida: no se lanzan más bolas
    this._server = 0; // jugador hacia el que sale la próxima bola
    this._tilted = new Set(); // jugadores con los flippers bloqueados (TILT)
    this.ghost = false; // habilidad Ninja: la bola se vuelve invisible
  }

  /** ¿Hay un nivel construido? */
  get isActive() {
    return this.world !== null;
  }

  /** Cuerpo físico de una bola en juego (la primera; compatibilidad con el modo normal). */
  get ball() {
    return (this.balls.find((rec) => rec.inPlay) ?? this.balls[0])?.body ?? null;
  }

  /** Cuerpos de las bolas actualmente en juego. */
  get ballsInPlay() {
    return this.balls.filter((rec) => rec.inPlay).map((rec) => rec.body);
  }

  /** Posiciones [x, z] de las bolas en juego. */
  get inPlayPositions() {
    return this.ballsInPlay.map((body) => [body.position.x, body.position.z]);
  }

  /** Bolas en juego (registros internos). */
  #inPlay() {
    return this.balls.filter((rec) => rec.inPlay);
  }

  /** ¿Hay alguna bola en juego? */
  #anyInPlay() {
    return this.balls.some((rec) => rec.inPlay);
  }

  /** Registro interno nuevo para una bola. */
  #makeBallRecord() {
    return {
      body: null,
      mesh: null,
      inPlay: false,
      stuck: { x: 0, z: 0, t: 0, tries: 0, rx: 1e9, rz: 1e9 }, // detector de bola atascada
      holeLock: -1, // agujero por el que acaba de salir la bola: no cuenta hasta que se aleje
      holeReadyAt: 0,
      boostReadyAt: 0,
      lastHitter: null, // último jugador que tocó la bola con un flipper
      ballSide: 0, // mitad en la que está la bola (con margen, ver crossMargin)
      pendingKicks: [], // bumpers golpeados pendientes de aplicar
      flipperKick: false,
      onCollide: null,
    };
  }

  /**
   * Construye el mundo físico de una mesa.
   * @param {object} layout  Layout del nivel (datos puros).
   * @param {{ ball?: THREE.Object3D, balls?: THREE.Object3D[], flippers: Record<string, THREE.Object3D> }} meshes
   * @param {{ server?: number, serving?: boolean, ballCount?: number, gameMode?: string }} options
   *   server: jugador hacia el que sale la primera bola. serving: false = espera a startServing().
   *   ballCount: bolas simultáneas (1 normal, 3 en modo coreano).
   *   gameMode: 'normal' | 'coreano'.
   */
  buildLevel(layout, meshes, { server = 0, serving = true, ballCount = 1, gameMode = 'normal' } = {}) {
    this.dispose();
    this.layout = layout;
    this.ballMesh = meshes.balls?.[0] ?? meshes.ball ?? null;
    this.ballCount = Math.max(1, Math.floor(ballCount));
    this.gameMode = gameMode; // 'normal' | 'coreano'
    this._serving = serving;
    this._server = server;
    this._tilted.clear();
    this.boosts = [];
    this.holes = null;
    this.ghost = false;

    const world = new CANNON.World({
      gravity: new CANNON.Vec3(0, PHYSICS_CONFIG.gravityY, PHYSICS_CONFIG.gravityZ),
    });
    world.allowSleep = false;
    world.solver.iterations = 14;
    this.world = world;

    this.#createMaterials();
    this.#createTable(layout);
    this.#createWalls(layout);
    this._moverMeshes = meshes.movers;
    this.#createBumpers(layout);
    this.#createFlippers(layout, meshes.flippers);
    this.#createPlungers(layout, meshes.plungers);
    this.#createBall(layout, meshes);
    this.#createMeteorObstacles(layout);

    // La primera bola (o la saca de bolas) espera un instante antes de caer: así se ve aparecer.
    this._spawnTimer = PHYSICS_CONFIG.spawnDelay;
  }

  /**
   * Pulsa/suelta un flipper.
   * @param {number} player  0 = J1, 1 = J2
   * @param {'left'|'right'} side  Desde el punto de vista de ese jugador.
   */
  setFlipper(player, side, pressed) {
    for (const flipper of this.flippers) {
      if (flipper.player === player && flipper.side === side) flipper.pressed = pressed;
    }
  }

  /** Tensa (pressed = true) o suelta el muelle de un jugador. Al soltar, dispara. */
  setPlunger(player, pressed) {
    for (const plunger of this.plungers) {
      if (plunger.player === player && !plunger.firing) plunger.pulling = pressed;
    }
  }

  releaseFlippers() {
    for (const flipper of this.flippers) flipper.pressed = false;
    for (const plunger of this.plungers) plunger.pulling = false;
  }

  startServing() {
    this._serving = true;
  }

  /** Habilidad Default: sacude la mesa y empuja una bola. false si no hay bola que sacudir. */
  nudge() {
    const rec = this.#inPlay().find((r) => !this.#inLane(r.body.position));
    if (!rec) return false;
    const ball = rec.body;
    ball.velocity.x += (Math.random() < 0.5 ? -1 : 1) * (4 + Math.random() * 3);
    ball.velocity.z -= 9;
    return true;
  }

  /** TILT: bloquea (o desbloquea) los flippers de un jugador. */
  setTilted(player, tilted) {
    if (tilted) this._tilted.add(player);
    else this._tilted.delete(player);
  }

  /** Fin de partida: la bola actual termina y no sale ninguna más. */
  stopServing() {
    this._serving = false;
  }

  /** Avanza la simulación `dt` segundos con pasos fijos. */
  update(dt) {
    if (!this.world) return;

    const step = PHYSICS_CONFIG.fixedStep;
    this._accumulator += Math.min(dt, 0.05);

    while (this._accumulator >= step) {
      this._accumulator -= step;

      // Bola(s) "aparcando" tras un desagüe o al empezar.
      if (!this.#anyInPlay() && this._serving) {
        this._spawnTimer -= step;
        if (this._spawnTimer <= 0) this.#launchBall();
      }

      this._time += step;
      this.#stepFlippers(step);
      this.#stepPlungers(step);
      this.#stepMovers(step);
      this.world.step(step);
      // Procesa cada bola en juego (puede que alguna se retire por desagüe en este paso).
      for (const rec of [...this.#inPlay()]) this.#afterStep(rec);
    }

    this.#syncMeshes();
  }

  /** Libera el mundo físico (al salir de la partida). */
  dispose() {
    for (const rec of this.balls) {
      if (rec.body && rec.onCollide) rec.body.removeEventListener('collide', rec.onCollide);
    }
    this.world = null;
    this.balls = [];
    this.ballMesh = null;
    this.flippers = [];
    this.plungers = [];
    this.movers = [];
    this.layout = null;
    this._accumulator = 0;
    this._spawnTimer = 0;
  }

  // ------------------------------------------------------------------------
  // Construcción
  // ------------------------------------------------------------------------

  #createMaterials() {
    const make = (name) => new CANNON.Material(name);
    this.mats = {
      ball: make('ball'),
      table: make('table'),
      wall: make('wall'),
      bumper: make('bumper'),
      flipper: make('flipper'),
    };
    const pair = (a, b, friction, restitution) =>
      this.world.addContactMaterial(
        new CANNON.ContactMaterial(this.mats[a], this.mats[b], { friction, restitution })
      );

    pair('ball', 'table', 0.04, 0.05);
    pair('ball', 'wall', 0.02, 0.68); // antes 0.55: paredes con algo más de rebote
    pair('ball', 'bumper', 0.0, 0.7);
    pair('ball', 'flipper', 0.1, 0.4); // antes 0.3
  }

  #createTable({ table }) {
    const half = new CANNON.Vec3(table.width / 2 + 0.6, 0.25, table.length / 2 + 0.6);

    // Suelo: la superficie superior queda en y = 0.
    const floor = new CANNON.Body({ mass: 0, material: this.mats.table });
    floor.addShape(new CANNON.Box(half));
    floor.position.set(0, -0.25, 0);
    this.world.addBody(floor);

    // "Cristal" invisible: evita que la bola salte por encima de las paredes.
    const glass = new CANNON.Body({ mass: 0, material: this.mats.wall });
    glass.addShape(new CANNON.Box(new CANNON.Vec3(half.x, 0.25, half.z)));
    // Su cara inferior queda en y = 1.2: la bola (diámetro 0.7) ya no cabe por encima de
    // las paredes (1.5) ni de los bumpers (1.2). Antes estaba en 2.5 y la bola podía saltarlas.
    glass.position.set(0, 1.45, 0);
    this.world.addBody(glass);
  }

  #createWalls({ walls }) {
    for (const wall of walls) {
      const body = new CANNON.Body({ mass: 0, material: this.mats.wall });
      body.addShape(new CANNON.Box(new CANNON.Vec3(wall.size[0] / 2, wall.size[1] / 2, wall.size[2] / 2)));
      body.position.set(...wall.pos);
      body.quaternion.setFromAxisAngle(AXIS_Y, wall.rotY ?? 0);
      this.world.addBody(body);
    }
  }

  #createBumpers({ bumpers }) {
    for (const bumper of bumpers) {
      const height = 1.2;
      // Los meteoritos (wander) son KINEMATIC: van en línea recta, rebotan al chocar y transmiten su movimiento a la bola.
      const body = new CANNON.Body({ mass: 0, material: this.mats.bumper, type: bumper.wander ? CANNON.Body.KINEMATIC : CANNON.Body.STATIC });
      // En cannon-es el eje del cilindro ya es Y (vertical), y sus polígonos
      // (sides = 3, 4...) salen con la misma orientación que en Three.js.
      body.addShape(new CANNON.Cylinder(bumper.radius, bumper.radius, height, bumper.sides ?? 20));
      body.position.set(bumper.pos[0], height / 2, bumper.pos[1]);
      body.userData = { type: 'bumper', id: bumper.id, points: bumper.points, star: Boolean(bumper.star), lastHit: -Infinity };
      this.world.addBody(body);
      if (bumper.wander) {
        // Dirección inicial al azar; a partir de ahí solo cambia al chocar.
        const angle = Math.random() * Math.PI * 2;
        const { meteorSpeed: v } = PHYSICS_CONFIG;
        this.movers.push({ id: bumper.id, body, radius: bumper.radius, vx: Math.cos(angle) * v, vz: Math.sin(angle) * v, hit: false, mesh: this._moverMeshes?.[bumper.id] });
      }
    }
  }

  /**
   * Flippers: cuerpos KINEMATIC. No los mueven las fuerzas; los rotamos
   * nosotros con una velocidad angular controlada. Cannon usa esa velocidad
   * para transmitir el golpe a la bola.
   */
  #createFlippers({ flippers }, flipperMeshes) {
    for (const def of flippers) {
      const dir = def.side === 'left' ? 1 : -1; // hacia dónde se extiende desde el pivote
      const body = new CANNON.Body({ mass: 0, type: CANNON.Body.KINEMATIC, material: this.mats.flipper });

      // El pivote es el origen del cuerpo; la caja se desplaza para que gire sobre su extremo.
      body.addShape(
        new CANNON.Box(new CANNON.Vec3(def.length / 2, 0.4, def.thickness / 2)),
        new CANNON.Vec3((dir * def.length) / 2, 0, 0)
      );
      body.position.set(def.pivot[0], 0.4, def.pivot[1]);
      body.quaternion.setFromAxisAngle(AXIS_Y, def.restAngle);
      body.userData = { type: 'flipper', player: def.player };
      this.world.addBody(body);

      this.flippers.push({
        id: def.id,
        player: def.player,
        side: def.side,
        body,
        mesh: flipperMeshes[def.id],
        angle: def.restAngle,
        restAngle: def.restAngle,
        activeAngle: def.activeAngle,
        pressed: false,
      });
    }
  }

  /**
   * Lanzador de agujero negro: un tope fijo en el fondo del carril. Mientras se
   * carga, la bola gira dentro del agujero (cada vez más rápido); al soltar sale
   * disparada carril arriba con una velocidad que depende de la carga.
   */
  #createPlungers({ plungers }, plungerMeshes = {}) {
    for (const def of plungers) {
      const body = new CANNON.Body({ mass: 0, type: CANNON.Body.KINEMATIC, material: this.mats.flipper });
      body.addShape(new CANNON.Box(new CANNON.Vec3(def.width / 2, 0.4, 0.3)));
      body.position.set(def.pos[0], 0.4, def.pos[1]);
      this.world.addBody(body);
      const center = [def.pos[0], def.pos[1] - PHYSICS_CONFIG.launcherOffset];
      this.plungers.push({ player: def.player, body, mesh: plungerMeshes[def.id], center, angle: 0, tension: 0, pulling: false, firing: false });
    }
  }

  #createBall({ ball }, meshes = {}) {
    const ballMeshes = meshes.balls ?? (meshes.ball ? [meshes.ball] : []);
    this.balls = [];
    for (let i = 0; i < this.ballCount; i++) {
      const rec = this.#makeBallRecord();
      rec.mesh = ballMeshes[i] ?? null;
      rec.body = new CANNON.Body({
        mass: 1,
        material: this.mats.ball,
        shape: new CANNON.Sphere(ball.radius),
        linearDamping: 0.02,
        angularDamping: 0.3,
      });
      rec.onCollide = (event) => {
        const data = event.body?.userData;
        if (data?.type === 'bumper') rec.pendingKicks.push(event.body);
        else if (data?.type === 'flipper') {
          rec.lastHitter = data.player;
          // Flipper subiendo: golpe extra hacia arriba (palancas más fuertes).
          if (Math.abs(event.body.angularVelocity.y) > 1) rec.flipperKick = true;
        }

        // Sonido de choque: intensidad según la velocidad de impacto.
        const v = rec.body?.velocity;
        if (v) {
          const speed = Math.hypot(v.x, v.y, v.z);
          const strength = Math.min(1, speed / 35);
          const kind = data?.type === 'bumper' ? 'bumper' : data?.type === 'flipper' ? 'flipper' : 'wall';
          this.callbacks.onCollision?.(strength, kind);
        }
      };
      rec.body.addEventListener('collide', rec.onCollide);
      this.balls.push(rec);
    }
  }

  // ------------------------------------------------------------------------
  // Bucle
  // ------------------------------------------------------------------------

  #stepFlippers(dt) {
    for (const f of this.flippers) {
      const target = f.pressed && !this._tilted.has(f.player) ? f.activeAngle : f.restAngle;
      const diff = target - f.angle;

      if (Math.abs(diff) < 1e-5) {
        f.body.angularVelocity.set(0, 0, 0);
        continue;
      }

      const speed = f.pressed ? PHYSICS_CONFIG.flipperSpeedUp : PHYSICS_CONFIG.flipperSpeedDown;
      const maxStep = speed * dt;

      if (Math.abs(diff) <= maxStep) {
        // Llegó al tope: se fija el ángulo exacto y se detiene.
        f.angle = target;
        f.body.angularVelocity.set(0, 0, 0);
        f.body.quaternion.setFromAxisAngle(AXIS_Y, target);
      } else {
        const delta = Math.sign(diff) * maxStep;
        f.angle += delta;
        f.body.angularVelocity.set(0, delta / dt, 0);
      }
    }
  }

  #stepPlungers(dt) {
    const inPlay = this.#inPlay();
    for (const p of this.plungers) {
      const [cx, cz] = p.center;
      // Bola actualmente en el muelle (misma condición, buscando entre todas las bolas).
      const rec = inPlay.find((r) => Math.abs(r.body.position.x - cx) < 1 && r.body.position.z > cz - 1);
      const ballHere = Boolean(rec);
      const ball = rec?.body;
      if (p.pulling) {
        p.tension = Math.min(1, p.tension + dt / PHYSICS_CONFIG.plungerPullTime);
        if (!ballHere) continue;
        // La bola orbita en el agujero negro: más rápido y más abierta cuanto más carga.
        p.angle += (6 + 22 * p.tension) * dt;
        const r = 0.3 + 0.25 * p.tension; // sobre el remolino de la imagen, alrededor de su centro negro
        ball.position.set(cx + Math.cos(p.angle) * r, this.layout.ball.radius, cz + Math.sin(p.angle) * r);
        ball.velocity.set(0, 0, 0);
        ball.angularVelocity.set(0, 25 * p.tension, 0);
      } else if (p.tension > 0) {
        if (ballHere) {
          const { plungerSpeedMin: min, plungerSpeedMax: max } = PHYSICS_CONFIG;
          const speed = min + p.tension * (max - min);
          ball.position.set(cx, this.layout.ball.radius, cz);
          ball.velocity.set(0, 0, -speed);
          // Sale rodando (no deslizando): así no pierde velocidad al empezar a girar.
          ball.angularVelocity.set(-speed / this.layout.ball.radius, 0, 0);
          // Modo coreano: al disparar salen las bolas extra a la vez, no al iniciar.
          this.#serveExtraBalls(rec, p);
        }
        p.tension = 0;
      }
    }
  }

  /** Pistas de impulso de la partida (las coloca main.js al azar en cada mesa). */
  setBoosts(boosts) {
    this.boosts = boosts;
  }

  /** Pareja de agujeros negros ([[x, z], [x, z]]) o null para quitarlos. */
  setBlackHoles(holes) {
    this.holes = holes;
    for (const rec of this.#inPlay()) {
      const p = rec.body.position;
      rec.holeLock = holes ? holes.findIndex((h) => Math.hypot(p.x - h[0], p.z - h[1]) < PHYSICS_CONFIG.holeRadius + 0.45) : -1;
    }
    if (!holes) for (const rec of this.balls) rec.holeLock = -1;
  }

  /**
   * Obstáculos con los que rebotan los meteoritos. Son cuerpos KINEMATIC (Cannon no los hace
   * chocar con lo estático), así que el choque se calcula aquí: paredes (cajas giradas),
   * bumpers y estrellas (círculos) y dos barreras solo para ellos: el límite inferior de su
   * zona (no bajan a los flippers) y la boca de cada carril del lanzador.
   */
  #createMeteorObstacles(layout) {
    const box = (x, z, hx, hz, rotY = 0) => ({ x, z, hx, hz, c: Math.cos(rotY), s: Math.sin(rotY) });
    const boxes = layout.walls.map(({ pos, size, rotY }) => box(pos[0], pos[2], size[0] / 2, size[2] / 2, rotY));
    boxes.push(box(0, PHYSICS_CONFIG.meteorMaxZ + 0.25, layout.table.width / 2, 0.25));
    for (const { lane, laneTop = -10.8 } of layout.halves) boxes.push(box((lane[0] + lane[1]) / 2, laneTop, (lane[1] - lane[0]) / 2 + 0.3, 0.25));
    const circles = layout.bumpers.filter((b) => !b.wander).map((b) => ({ x: b.pos[0], z: b.pos[1], r: b.radius }));
    this._meteorObstacles = { boxes, circles };
  }

  /**
   * Meteoritos: se desplazan en línea recta a velocidad constante. Solo cambian de dirección
   * al chocar (con una pared, un bumper, una estrella, otro meteorito o la bola): rebotan
   * reflejando su velocidad sobre la normal del choque (ángulo de salida = ángulo de entrada).
   * El choque se mira en la posición del siguiente paso, así nunca atraviesan nada.
   */
  #stepMovers(dt) {
    const { meteorSpeed: speed, meteorJitter: jitter } = PHYSICS_CONFIG;
    const { boxes, circles } = this._meteorObstacles;
    const movers = this.movers;
    for (const m of movers) m.hit = false;

    // Rebote: refleja la velocidad si va hacia el obstáculo; si se ha metido dentro, lo separa.
    const bounce = (m, nx, nz, depth) => {
      const dot = m.vx * nx + m.vz * nz;
      if (depth > 0) {
        const push = Math.min(depth, 0.05);
        m.body.position.x += nx * push;
        m.body.position.z += nz * push;
      }
      if (dot >= 0) return false;
      m.vx -= 2 * dot * nx;
      m.vz -= 2 * dot * nz;
      m.hit = true;
      return true;
    };

    for (const m of movers) {
      // Varias pasadas: si un rebote lo manda contra otro obstáculo (una esquina), se vuelve a mirar.
      for (let pass = 0; pass < 3 && this.#meteorContacts(m, dt, boxes, circles, bounce); pass++);
    }

    // Entre meteoritos: choque elástico de masas iguales (intercambian la velocidad en la normal).
    for (let i = 0; i < movers.length; i++) {
      for (let j = i + 1; j < movers.length; j++) {
        const a = movers[i];
        const b = movers[j];
        const dx = a.body.position.x + a.vx * dt - (b.body.position.x + b.vx * dt);
        const dz = a.body.position.z + a.vz * dt - (b.body.position.z + b.vz * dt);
        const dist = Math.hypot(dx, dz);
        if (dist >= a.radius + b.radius || dist < 1e-6) continue;
        const nx = dx / dist;
        const nz = dz / dist;
        const rel = (a.vx - b.vx) * nx + (a.vz - b.vz) * nz;
        if (rel < 0) {
          a.vx -= rel * nx;
          a.vz -= rel * nz;
          b.vx += rel * nx;
          b.vz += rel * nz;
          a.hit = b.hit = true;
        }
      }
    }

    for (const m of movers) {
      let angle = Math.atan2(m.vz, m.vx);
      // Pequeño desvío al rebotar: sin él, dos paredes paralelas los dejarían en un vaivén eterno.
      if (m.hit) angle += (Math.random() * 2 - 1) * jitter;
      // Siempre la misma velocidad: nunca se quedan parados tras un choque.
      m.vx = Math.cos(angle) * speed;
      m.vz = Math.sin(angle) * speed;
      m.body.velocity.set(m.vx, 0, m.vz);
    }
  }

  /** Choques de un meteorito en su siguiente posición. true si ha rebotado contra algo. */
  #meteorContacts(m, dt, boxes, circles, bounce) {
    let reflected = false;
    const R = m.radius;
    const px = m.body.position.x + m.vx * dt;
    const pz = m.body.position.z + m.vz * dt;
    for (const o of boxes) {
      // Punto de la caja más cercano (en coordenadas de la caja).
      const dx = px - o.x;
      const dz = pz - o.z;
      const lx = o.c * dx - o.s * dz;
      const lz = o.s * dx + o.c * dz;
      if (Math.abs(lx) > o.hx + R || Math.abs(lz) > o.hz + R) continue;
      const qx = Math.max(-o.hx, Math.min(o.hx, lx));
      const qz = Math.max(-o.hz, Math.min(o.hz, lz));
      let ex = lx - qx;
      let ez = lz - qz;
      const dist = Math.hypot(ex, ez);
      let depth;
      if (dist > 1e-6) {
        if (dist >= R) continue;
        ex /= dist;
        ez /= dist;
        depth = R - dist;
      } else {
        // Centro dentro de la caja: sale por el lado más cercano.
        const ox = o.hx - Math.abs(lx);
        const oz = o.hz - Math.abs(lz);
        [ex, ez, depth] = ox < oz ? [Math.sign(lx) || 1, 0, ox + R] : [0, Math.sign(lz) || 1, oz + R];
      }
      reflected = bounce(m, o.c * ex + o.s * ez, -o.s * ex + o.c * ez, depth) || reflected;
    }
    for (const o of circles) {
      const dx = px - o.x;
      const dz = pz - o.z;
      const dist = Math.hypot(dx, dz);
      if (dist < R + o.r && dist > 1e-6) reflected = bounce(m, dx / dist, dz / dist, R + o.r - dist) || reflected;
    }
    // Cada bola en juego es un obstáculo: el meteorito rebota (y Cannon empuja a la bola).
    for (const rec of this.#inPlay()) {
      const dx = px - rec.body.position.x;
      const dz = pz - rec.body.position.z;
      const dist = Math.hypot(dx, dz);
      if (dist < R + this.layout.ball.radius && dist > 1e-6) reflected = bounce(m, dx / dist, dz / dist, 0) || reflected;
    }
    return reflected;
  }

  /** ¿La bola está en el carril de algún muelle (por debajo de su salida)? */
  #inLane(position) {
    return this.layout.halves.some(({ lane, laneTop = -6 }) => position.z > laneTop && position.x > lane[0] && position.x < lane[1]);
  }

  /** Procesa una bola tras un paso de física. */
  #afterStep(rec) {
    const ball = rec.body;
    if (!rec.inPlay) return;

    // Impulsos de los bumpers (se aplican tras el paso para no pelear con el solver).
    for (const bumper of rec.pendingKicks) {
      const data = bumper.userData;
      const dx = ball.position.x - bumper.position.x;
      const dz = ball.position.z - bumper.position.z;
      const len = Math.hypot(dx, dz) || 1;
      const kick = data.star ? PHYSICS_CONFIG.starKick : PHYSICS_CONFIG.bumperKick;
      ball.velocity.x += (dx / len) * kick;
      ball.velocity.z += (dz / len) * kick;
      if (data.star) {
        // Estrella: rebota siempre, pero no repite puntos mientras la bola sigue encima.
        const scores = this._time - data.lastHit > PHYSICS_CONFIG.starCooldown;
        data.lastHit = this._time;
        if (scores) this.callbacks.onBumperHit?.(data.id, data.points, this.#pointsOwner(bumper, rec));
        continue;
      }
      // Los puntos son de quien golpeó la bola; si nadie la ha tocado aún, del dueño de esa mitad.
      this.callbacks.onBumperHit?.(data.id, data.points, this.#pointsOwner(bumper, rec));
    }
    rec.pendingKicks.length = 0;

    // Flipper subiendo que toca la bola: empujón extra hacia arriba.
    if (rec.flipperKick) {
      rec.flipperKick = false;
      if (ball.velocity.z < 0) ball.velocity.z -= PHYSICS_CONFIG.flipperKick;
    }

    // Agujeros negros: la bola que entra en uno sale por el otro (en los dos sentidos).
    if (this.holes) {
      const { holeRadius: radius, holeExitSpeed } = PHYSICS_CONFIG;
      const dist = (h) => Math.hypot(ball.position.x - h[0], ball.position.z - h[1]);
      // El agujero de salida no cuenta hasta que la bola se aleja de él: sin bucles.
      if (rec.holeLock >= 0 && dist(this.holes[rec.holeLock]) > radius + 0.45) rec.holeLock = -1;
      const entry = this._time < rec.holeReadyAt ? -1 : this.holes.findIndex((h, i) => i !== rec.holeLock && dist(h) < radius);
      if (entry >= 0) {
        const exit = 1 - entry;
        const [x, z] = this.holes[exit];
        const v = ball.velocity;
        const speed = Math.hypot(v.x, v.z);
        // Sale con la misma dirección (y al menos holeExitSpeed) desde el centro del otro agujero.
        const scale = speed < holeExitSpeed ? holeExitSpeed / (speed || 1) : 1;
        if (speed < 0.01) v.set(0, 0, -holeExitSpeed);
        else v.set(v.x * scale, 0, v.z * scale);
        ball.position.set(x, ball.position.y, z);
        ball.previousPosition.copy(ball.position);
        ball.interpolatedPosition.copy(ball.position);
        rec.holeLock = exit;
        rec.holeReadyAt = this._time + PHYSICS_CONFIG.holeCooldown;
        this.#resetStuck(rec);
        this.callbacks.onTeleport?.(this.holes[entry], this.holes[exit]);
      }
    }

    // Pista de impulso (boost): dispara la bola en la dirección de sus flechas (dir, fija por boost).
    // Se sustituye la velocidad (no se suma): el impulso es siempre igual de fuerte y nunca pasa del
    // límite de velocidad (maxBallSpeed), así que no atraviesa paredes.
    if (this._time >= rec.boostReadyAt) {
      for (const { pos: boost, player, dir = [0, -1] } of this.boosts) {
        if (Math.hypot(ball.position.x - boost[0], ball.position.z - boost[1]) < PHYSICS_CONFIG.boostRadius) {
          ball.velocity.set(dir[0] * PHYSICS_CONFIG.boostSpeed, 0, dir[1] * PHYSICS_CONFIG.boostSpeed);
          rec.boostReadyAt = this._time + PHYSICS_CONFIG.boostCooldown;
          this.callbacks.onBoost?.(player);
        }
      }
    }

    // Multijugador: ¿la bola ha pasado a la otra mesa? El margen evita avisos
    // repetidos si la bola titubea justo en la línea central.
    if (this.layout.halves.length > 1 && Math.abs(ball.position.x) > PHYSICS_CONFIG.crossMargin) {
      const side = this.#halfAt(ball.position.x).player;
      if (side !== rec.ballSide) {
        const from = rec.ballSide;
        rec.ballSide = side;
        this.callbacks.onCross?.(side, from);
      }
    }

    // Límite de velocidad. No se aplica dentro del carril del muelle: es un canal recto
    // (sin paredes delante que atravesar) y el disparo necesita toda su fuerza para subirlo.
    const inLane = this.#inLane(ball.position);
    const speed = ball.velocity.length();
    if (speed > PHYSICS_CONFIG.maxBallSpeed && !inLane) ball.velocity.scale(PHYSICS_CONFIG.maxBallSpeed / speed, ball.velocity);

    // Bola atascada (parada en un hueco o rebotando dentro de él): se recupera.
    this.#checkStuck(rec, inLane);

    // Desagüe (cae por debajo de los flippers) o bola fuera de la mesa
    const { table } = this.layout;
    const drained = !inLane && ball.position.z > table.length / 2 - PHYSICS_CONFIG.drainZMargin;
    const escaped =
      ball.position.y < -3 || Math.abs(ball.position.x) > table.width / 2 + 1.5 || Math.abs(ball.position.z) > table.length / 2 + 1.5;
    if (drained || escaped) {
      const loser = this.#halfAt(ball.position.x).player;
      this._server = loser; // la siguiente bola sale hacia quien la perdió
      this.callbacks.onDrain?.(loser);
      // Modo coreano: si hay 3 bolas y la partida sigue, sustituye la perdida
      // por otra que aparece arriba para mantener siempre 3 bolas activas.
      // El modo normal (o fin de partida) pierde la bola.
      if (this.gameMode === 'coreano' && this.ballCount === 3 && this._serving) {
        this.#spawnReplacementBall(rec);
      } else {
        this.#parkBall(rec, PHYSICS_CONFIG.spawnDelay + 0.5);
      }
    }
  }

  /**
   * Protección contra bolas atascadas: si la bola pasa stuckTime sin salir de un círculo de
   * stuckRadius (parada en un hueco o rebotando dentro de él) recibe un empujón moderado hacia
   * la zona abierta de su mesa. Si vuelve a quedarse en el mismo sitio, el empujón crece un poco
   * y varía de ángulo. No se activa en el carril del lanzador (ahí espera al jugador), ni con la
   * bola sujeta en un flipper levantado, ni con una bola que solo va despacio (sale del círculo).
   */
  #checkStuck(rec, inLane) {
    const p = rec.body.position;
    const s = rec.stuck;
    const cradled = p.z > 8 && this.flippers.some((f) => f.pressed && Math.hypot(p.x - f.body.position.x, p.z - f.body.position.z) < 2.8);
    if (inLane || cradled || Math.hypot(p.x - s.x, p.z - s.z) > PHYSICS_CONFIG.stuckRadius) {
      s.x = p.x;
      s.z = p.z;
      s.t = 0;
      if (Math.hypot(p.x - s.rx, p.z - s.rz) > 3) s.tries = 0; // ya salió de verdad de aquel hueco
      return;
    }
    s.t += PHYSICS_CONFIG.fixedStep;
    if (s.t < PHYSICS_CONFIG.stuckTime) return;
    // Hacia el centro abierto de su mesa (por encima de los bumpers): por ahí entró en el hueco.
    const half = this.#halfAt(p.x);
    const angle = Math.atan2(-2 - p.z, half.centerX - p.x) + (s.tries ? (Math.random() * 2 - 1) * 0.35 : 0);
    const speed = Math.min(PHYSICS_CONFIG.recoverSpeed + 2.5 * s.tries, PHYSICS_CONFIG.recoverSpeedMax);
    rec.body.velocity.set(Math.cos(angle) * speed, 0, Math.sin(angle) * speed);
    s.tries++;
    s.t = 0;
    s.rx = p.x;
    s.rz = p.z;
    this.callbacks.onRecover?.(p.x, p.z);
  }

  /** Reinicia el detector de atascos en la posición actual de la bola. */
  #resetStuck(rec) {
    const p = rec?.body?.position;
    Object.assign(rec.stuck, { x: p?.x ?? 0, z: p?.z ?? 0, t: 0 });
  }

  /**
   * Regla de oro: los puntos son de quien juega en esa mitad. Las piezas del
   * centro (x = 0) son de quien golpeó la bola por última vez.
   */
  #pointsOwner(bumper, rec) {
    const central = this.layout.halves.length > 1 && Math.abs(bumper.position.x) < 0.01;
    return central && rec?.lastHitter != null ? rec.lastHitter : this.#halfAt(bumper.position.x).player;
  }

  /** Mesa en la que cae una coordenada x (J1 a la izquierda, J2 a la derecha; en solitario, la única). */
  #halfAt(x) {
    const { halves } = this.layout;
    return halves.find((half) => half.side * x >= 0) ?? halves[0];
  }

  /** Copia el estado físico a los meshes (solo lo que se mueve). */
  #syncMeshes() {
    for (const rec of this.balls) {
      const mesh = rec.mesh;
      if (!mesh) continue;
      const body = rec.body;
      mesh.visible = rec.inPlay && !this.ghost;
      mesh.position.copy(body.position);
      mesh.quaternion.copy(body.quaternion);
    }
    for (const f of this.flippers) {
      f.mesh?.position.copy(f.body.position);
      f.mesh?.quaternion.copy(f.body.quaternion);
    }
    for (const p of this.plungers) {
      if (!p.mesh) continue;
      p.mesh.position.copy(p.body.position);
      p.mesh.userData.charge = p.tension; // el SceneManager hace girar el agujero según la carga
    }
    for (const m of this.movers) m.mesh?.position.set(m.body.position.x, m.mesh.position.y, m.body.position.z);
  }

  // ------------------------------------------------------------------------
  // Ciclo de vida de la bola
  // ------------------------------------------------------------------------

  /** Saca una bola del mundo; si era la última, programa el próximo lanzamiento. */
  #parkBall(rec, delay) {
    if (rec.inPlay) this.world.removeBody(rec.body);
    rec.inPlay = false;
    rec.pendingKicks.length = 0;
    rec.stuck.tries = 0;
    this.#resetStuck(rec);
    if (!this.#anyInPlay()) this._spawnTimer = delay;
  }

  /**
   * Modo coreano: sustituye una bola drenada por otra nueva que aparece desde
   * arriba de la mesa (sin usar el muelle) para mantener siempre `ballCount` (3)
   * bolas activas. La bola perdida se retira y reaparece arriba; cae por
   * gravedad y el jugador sigue con 3 bolas a la vez (no hay que lanzarla).
   * @param {object} loserRec  Bola que acaba de drenar / salirse de la mesa.
   */
  #spawnReplacementBall(loserRec) {
    const { ball: ballDef, table } = this.layout;
    const half = this.layout.halves[this._server] ?? this.layout.halves[0];
    const radius = ballDef.radius;

    const index = this.balls.indexOf(loserRec);
    const mesh = loserRec.mesh;

    // Retira la bola perdida del mundo.
    if (loserRec.inPlay) this.world.removeBody(loserRec.body);
    if (loserRec.body && loserRec.onCollide) loserRec.body.removeEventListener('collide', loserRec.onCollide);
    loserRec.inPlay = false;
    loserRec.pendingKicks.length = 0;

    // Posición de reaparición: arriba del todo de la mesa del jugador.
    const topZ = -table.length / 2 + 1.8;
    const centerX = half.centerX ?? 0;
    // Pequeña dispersión horizontal para no caer siempre en el mismo punto.
    const spread = Math.max(1.2, (Math.abs((half.lane?.[0] ?? centerX) - centerX)) * 0.4);
    const x = centerX + (Math.random() * 2 - 1) * spread;
    const z = topZ + (Math.random() * 0.6);

    // Registro nuevo para la bola de reemplazo.
    const rec = this.#makeBallRecord();
    rec.mesh = mesh;
    rec.body = new CANNON.Body({
      mass: 1,
      material: this.mats.ball,
      shape: new CANNON.Sphere(radius),
      linearDamping: 0.02,
      angularDamping: 0.3,
    });
    rec.body.position.set(x, radius, z);
    rec.body.velocity.set(0, 0, 0);
    rec.body.angularVelocity.set(0, 0, 0);
    rec.body.quaternion.set(0, 0, 0, 1);

    rec.inPlay = true;
    rec.ballSide = this._server;
    rec.lastHitter = null;
    rec.holeLock = -1;
    rec.holeReadyAt = 0;
    rec.boostReadyAt = 0;
    rec.pendingKicks.length = 0;
    rec.flipperKick = false;
    this.#resetStuck(rec);

    rec.onCollide = (event) => {
      const data = event.body?.userData;
      if (data?.type === 'bumper') rec.pendingKicks.push(event.body);
      else if (data?.type === 'flipper') {
        rec.lastHitter = data.player;
        if (Math.abs(event.body.angularVelocity.y) > 1) rec.flipperKick = true;
      }

      const v = rec.body?.velocity;
      if (v) {
        const speed = Math.hypot(v.x, v.y, v.z);
        const strength = Math.min(1, speed / 35);
        const kind = data?.type === 'bumper' ? 'bumper' : data?.type === 'flipper' ? 'flipper' : 'wall';
        this.callbacks.onCollision?.(strength, kind);
      }
    };
    rec.body.addEventListener('collide', rec.onCollide);

    // Misma ranura en el array (mismo mesh); no aumenta el total de bolas.
    if (index >= 0) this.balls[index] = rec;
    else this.balls.push(rec);

    this.world.addBody(rec.body);
  }

  /**
   * Coloca la primera bola en el punto de salida de quien saca y la deja caer
   * por gravedad. En modo coreano las bolas extra NO salen al iniciar: entran
   * en juego a la vez al lanzar la primera (ver #serveExtraBalls).
   */
  #launchBall() {
    const { ball: ballDef } = this.layout;
    const half = this.layout.halves[this._server] ?? this.layout.halves[0];
    const { spawn } = half;
    const radius = ballDef.radius;
    const rec = this.balls[0];
    const body = rec.body;

    body.position.set(spawn[0], radius, spawn[1]);
    body.velocity.set(0, 0, 0); // se queda sobre el muelle hasta que el jugador dispara
    body.angularVelocity.set(0, 0, 0);
    body.quaternion.set(0, 0, 0, 1);

    rec.inPlay = true;
    rec.ballSide = this._server;
    rec.lastHitter = null;
    rec.holeLock = -1;
    rec.holeReadyAt = 0;
    rec.boostReadyAt = 0;
    rec.pendingKicks.length = 0;
    rec.flipperKick = false;
    this.#resetStuck(rec);
    this.world.addBody(body);
  }

  /**
   * Modo coreano: al disparar una bola, saca las bolas restantes a la vez
   * (`ballCount` en total) en huecos libres de la mesa, no al iniciar la partida.
   * @param {object} launchedRec  Bola que acaba de salir del muelle.
   * @param {object} plunger  Muelle usado.
   */
  #serveExtraBalls(launchedRec, plunger) {
    if (this.ballCount <= 1) return;
    const { ball: ballDef } = this.layout;
    const half =
      this.layout.halves.find((h) => h.player === plunger.player) ??
      this.layout.halves[this._server] ??
      this.layout.halves[0];
    const radius = ballDef.radius;

    // Huecos libres verificados por mesa (multiplicadores, impulsos).
    const safeSpots = [...(half.padSpots ?? []), ...(half.boost ? [half.boost] : [])];
    const fallbackX = half.centerX ?? 0;
    const count = Math.min(this.ballCount, this.balls.length);
    const server = launchedRec.ballSide ?? this._server;

    for (let i = 1; i < count; i++) {
      const rec = this.balls[i];
      if (rec.inPlay) continue; // por si ya había bolas extra en juego
      const body = rec.body;

      let x;
      let z;
      if (safeSpots.length > 0) {
        const spot = safeSpots[(i - 1) % safeSpots.length];
        x = spot[0];
        z = spot[1];
      } else {
        // Sin huecos listados: sale hacia el centro de la mesa en hilera.
        x = fallbackX;
        z = -4 + i * 1.5;
      }

      body.position.set(x, radius, z);
      body.velocity.set(0, 0, 0);
      body.angularVelocity.set(0, 0, 0);
      body.quaternion.set(0, 0, 0, 1);

      rec.inPlay = true;
      rec.ballSide = server;
      rec.lastHitter = null;
      rec.holeLock = -1;
      rec.holeReadyAt = 0;
      rec.boostReadyAt = 0;
      rec.pendingKicks.length = 0;
      rec.flipperKick = false;
      this.#resetStuck(rec);
      this.world.addBody(body);
    }
  }
}