/**
 * src/js/loadingIntro.js
 * ---------------------------------------------------------------------------
 * Cinemática 3D de la pantalla de carga: dos naves (nave.glb) entran una por
 * cada lado, llegan al centro, hacen un giro inclinándose de lado, se nivelan
 * mirando a la cámara, se acercan y atraviesan la explosión del título.
 *
 * Vive en su propio canvas transparente dentro de .loading (no usa la escena
 * del juego, que todavía se está cargando). La animación es una timeline de
 * GSAP; en el instante de la explosión avisa con `onBurst` para que la pantalla
 * de carga haga explotar el título en el DOM, sincronizado con las naves.
 * ---------------------------------------------------------------------------
 */

import * as THREE from 'three';
import gsap from 'gsap';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';

const SHIP_URL = new URL('../assets/models/nave.glb', import.meta.url).href;

/**
 * Tiempos de la cinemática en segundos. Total 6,3 s; con el fundido de salida
 * de .loading (0,7 s) la pantalla de carga dura ~7 s.
 */
export const INTRO_TIMING = Object.freeze({
  enter: 1.85, // entran desde fuera de pantalla hasta el centro
  turn: 2.65, // fin del giro inclinado para encarar la cámara
  burst: 4.05, // explosión del título (las naves ya están cerca)
  lunge: 4.2, // fin del primer tramo de acercamiento
  exit: 5.8, // ya han pasado la cámara y salen de plano
  end: 6.3, // fin de la cinemática
});

// Encuadre. La cámara está en el origen mirando hacia -Z.
const FOV = 38;
const STAGE_Z = -12; // plano donde vuelan al entrar
const PAST_Z = 4.5; // detrás de la cámara (ya no se ve)
const PASS_END = 6.0; // segundo en que la nave ya está detrás de la cámara
const SHIP_LENGTH = 2.9; // longitud de la nave en unidades de escena
const SIDE_OFFSET = 0.72; // cada nave pasa a un lado del centro para no solaparse
const TURN_BANK = 1.25; // inclinación máxima al girar en el centro (≈72°)
const BANK_END_S = 0.68; // fracción del recorrido en la que la nave ya va nivelada

// Motor de la nave en coordenadas del GLB (la punta mira a +Z; el brillo del
// material "glow" está en z ≈ -4,4).
const ENGINE_LOCAL = new THREE.Vector3(0, 0.31, -4.4);

// Estela de motores.
const TRAIL_PER_SHIP = 18; // sprites en la reserva de cada nave
const TRAIL_EMIT = 0.032; // segundos entre sprites
const TRAIL_LIFE = 0.42; // segundos que vive cada sprite

/** Textura radial blanca para los sprites aditivos (motor y estela). */
function makeGlowTexture() {
  const size = 128;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = size;
  const ctx = canvas.getContext('2d');
  const gradient = ctx.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
  gradient.addColorStop(0, 'rgba(255, 255, 255, 1)');
  gradient.addColorStop(0.25, 'rgba(255, 255, 255, 0.8)');
  gradient.addColorStop(1, 'rgba(255, 255, 255, 0)');
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, size, size);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}

export class LoadingIntro {
  #onBurst;
  #renderer;
  #scene;
  #camera;
  #pmrem = null;
  #envTexture = null;
  #glowTexture = null;
  #ships = [];
  #timeline = null;
  #burst = false;
  #completed = false;
  #disposed = false;
  #resolveDone = null;
  #done;
  #lastFrame = 0;
  #tmp = new THREE.Vector3();

  /**
   * @param {HTMLCanvasElement} canvas Canvas transparente donde se dibuja.
   * @param {() => void} onBurst Se llama cuando las naves llegan cerca de la cámara.
   */
  constructor(canvas, onBurst) {
    this.#onBurst = onBurst;
    this.#done = new Promise((resolve) => {
      this.#resolveDone = resolve;
    });

    this.#renderer = new THREE.WebGLRenderer({
      canvas,
      alpha: true,
      antialias: true,
      powerPreference: 'high-performance',
    });
    this.#renderer.setPixelRatio(1); // las naves son grandes: no hace falta más resolución
    this.#renderer.setClearColor(0x000000, 0);
    this.#renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.#renderer.toneMappingExposure = 1.15;

    this.#scene = new THREE.Scene();
    this.#camera = new THREE.PerspectiveCamera(FOV, 1, 0.1, 100);

    // Luces: relleno general + luz frontal y rímeles de color para que el casco
    // se lea bien contra el fondo oscuro.
    this.#scene.add(new THREE.AmbientLight(0x8894ff, 0.7));
    const key = new THREE.DirectionalLight(0xffffff, 2.6);
    key.position.set(3, 5, 6);
    this.#scene.add(key);
    const rimCyan = new THREE.DirectionalLight(0x35f0ff, 2.2);
    rimCyan.position.set(-6, 1, 2);
    this.#scene.add(rimCyan);
    const rimMagenta = new THREE.DirectionalLight(0xff3df2, 2.2);
    rimMagenta.position.set(6, -1, 2);
    this.#scene.add(rimMagenta);

    // Entorno para los materiales PBR (metales y cristal reflejan algo).
    try {
      this.#pmrem = new THREE.PMREMGenerator(this.#renderer);
      const room = new RoomEnvironment();
      this.#envTexture = this.#pmrem.fromScene(room, 0.04).texture;
      this.#scene.environment = this.#envTexture;
      room.dispose?.();
    } catch (error) {
      console.warn('[VitroBall] Sin entorno PBR en la cinemática de carga.', error);
    }

    this.resize(window.innerWidth, window.innerHeight);
  }

  /** Carga nave.glb, prepara las dos naves y precalienta shaders. Se llama antes de play(). */
  async load() {
    if (this.#disposed) return;
    const gltf = await new GLTFLoader().loadAsync(SHIP_URL);
    if (this.#disposed) return;

    const source = gltf.scene;
    source.updateMatrixWorld(true);

    // Medidas del modelo para centrarlo y escalarlo a SHIP_LENGTH.
    const box = new THREE.Box3().setFromObject(source);
    const size = box.getSize(new THREE.Vector3());
    const center = box.getCenter(new THREE.Vector3());
    const scale = SHIP_LENGTH / size.z;

    // El brillo del motor se refuerza para que se lea sin post-procesado.
    source.traverse((obj) => {
      if (!obj.isMesh || obj.material?.name !== 'glow') return;
      obj.material = obj.material.clone();
      obj.material.emissiveIntensity = Math.max(obj.material.emissiveIntensity ?? 1, 2.2);
      obj.material.toneMapped = false;
    });

    this.#glowTexture = makeGlowTexture();

    // Nave izquierda (cian) y derecha (magenta). La punta del modelo mira a +Z:
    // yaw +90° la orienta hacia +X (centro desde la izquierda) y -90° hacia -X.
    const sides = [
      { side: -1, color: 0x35f0ff, yaw: Math.PI / 2 },
      { side: 1, color: 0xff3df2, yaw: -Math.PI / 2 },
    ];

    for (const { side, color, yaw } of sides) {
      const pivot = new THREE.Group();
      pivot.rotation.order = 'YXZ'; // yaw primero; el roll (z) es sobre el morro
      pivot.position.set(side * 100, 0, STAGE_Z); // fuera de plano mientras se precalienta

      const model = source.clone(true);
      model.scale.setScalar(scale);
      model.position.set(-center.x * scale, -center.y * scale, -center.z * scale);
      pivot.add(model);

      // Brillo aditivo + luz puntual en la tobera del motor.
      const engine = ENGINE_LOCAL.clone().sub(center).multiplyScalar(scale);
      const glow = new THREE.Sprite(
        new THREE.SpriteMaterial({
          map: this.#glowTexture,
          color,
          blending: THREE.AdditiveBlending,
          transparent: true,
          depthWrite: false,
          toneMapped: false,
        })
      );
      glow.position.copy(engine);
      glow.scale.setScalar(1.1);
      pivot.add(glow);

      const light = new THREE.PointLight(color, 10, 7, 2);
      light.position.copy(engine);
      pivot.add(light);

      this.#scene.add(pivot);

      // Reserva de sprites de estela (mismo color que el motor).
      const trail = [];
      for (let i = 0; i < TRAIL_PER_SHIP; i++) {
        const sprite = new THREE.Sprite(
          new THREE.SpriteMaterial({
            map: this.#glowTexture,
            color,
            blending: THREE.AdditiveBlending,
            transparent: true,
            depthWrite: false,
            toneMapped: false,
          })
        );
        sprite.visible = false;
        this.#scene.add(sprite);
        trail.push({ sprite, life: 0 });
      }

      this.#ships.push({
        side,
        yaw,
        color,
        pivot,
        glow,
        light,
        baseGlow: 1.1,
        trail,
        trailNext: 0,
        trailTimer: 0,
      });
    }

    // Precalienta shaders/materiales y arranca el bucle de dibujo (naves ocultas)
    // para que la timeline no empiece con tirones de compilación.
    this.#renderer.compile(this.#scene, this.#camera);
    this.#lastFrame = performance.now();
    this.#renderer.setAnimationLoop(this.#render);
    this.#renderer.render(this.#scene, this.#camera);
  }

  /**
   * Lanza la cinemática. Devuelve una promesa que se resuelve al terminar
   * (o si se destruye antes).
   */
  play() {
    if (this.#timeline || this.#disposed) return this.#done;

    const T = INTRO_TIMING;
    // La cinemática va a reloj real: sin lagSmoothing, un tirón largo (compilar
    // shaders, procesar modelos) no la ralentiza ni la deja a medias.
    gsap.ticker.lagSmoothing(0);
    const halfWidth = Math.tan(THREE.MathUtils.degToRad(FOV / 2)) * Math.abs(STAGE_Z) * this.#camera.aspect;
    const tl = gsap.timeline({
      onUpdate: () => this.#checkBurst(),
      onComplete: () => this.#complete(),
    });
    this.#timeline = tl;

    for (const ship of this.#ships) {
      const { side, pivot } = ship;
      const startX = side * (halfWidth + 2.8); // fuera de pantalla
      const endX = side * (SIDE_OFFSET + 0.25);
      const endY = -side * 0.16;

      // Trayectoria: curva de Bézier cuadrática desde fuera de pantalla (en
      // horizontal) hasta pasar junto a la cámara (en profundidad). La unión
      // entre "acercarse al centro" y "venir hacia la cámara" es un arco
      // continuo, sin esquina en L: el control está alineado con la entrada.
      const dx = endX - startX;
      const dz = PAST_Z - STAGE_Z;

      // Ondulación vertical suave durante la entrada (no vuelan rectas).
      pivot.position.set(startX, endY * 0.4, STAGE_Z);
      tl.to(pivot.position, { y: endY + side * 0.24, duration: T.enter * 0.5, ease: 'sine.inOut' }, 0);
      tl.to(pivot.position, { y: endY, duration: T.enter * 0.5, ease: 'sine.inOut' }, T.enter * 0.5);

      // Un único progreso s (lineal en el tiempo) mueve posición y rumbo:
      // la nave siempre mira hacia donde vuela (tangente de la curva) y se
      // inclina de lado (bank) durante el viraje, nivelándose al encarar la cámara.
      const path = { s: 0 };
      const applyPath = () => {
        const s = path.s;
        pivot.position.x = startX + dx * (2 * s - s * s);
        pivot.position.z = STAGE_Z + dz * s * s;
        // Tangente de la curva: dx/ds = 2·dx·(1−s), dz/ds = 2·dz·s.
        pivot.rotation.y = Math.atan2(dx * (1 - s), dz * s);
        const bankP = Math.min(s / BANK_END_S, 1);
        pivot.rotation.z = -side * TURN_BANK * Math.sin(Math.PI * bankP);
      };
      applyPath();
      tl.to(path, { s: 1, duration: PASS_END, ease: 'none', onUpdate: applyPath }, 0);
    }

    // La explosión del título (T.burst) se dispara desde #checkBurst mirando el
    // tiempo de la timeline: así no se pierde aunque un tirón del hilo principal
    // se salte ese punto. Aquí solo se rellena hasta T.end para que dure lo previsto.
    tl.to({}, { duration: T.end - T.exit }, T.exit);

    return this.#done;
  }

  /** Ajusta el canvas y la cámara al tamaño de la ventana. */
  resize(width, height) {
    if (this.#disposed) return;
    const w = Math.max(1, width);
    const h = Math.max(1, height);
    this.#renderer.setSize(w, h, false);
    this.#camera.aspect = w / h;
    this.#camera.updateProjectionMatrix();
  }

  /** Detiene la cinemática, libera GPU/DOM y resuelve la promesa de play(). */
  dispose() {
    if (this.#disposed) return;
    this.#disposed = true;
    this.#timeline?.kill();
    this.#timeline = null;
    gsap.ticker.lagSmoothing(500, 33); // por si se destruye a mitad de cinemática
    this.#renderer.setAnimationLoop(null);

    this.#scene.traverse((obj) => {
      obj.geometry?.dispose?.();
      if (obj.isSprite) {
        obj.material?.dispose?.();
        return;
      }
      const materials = Array.isArray(obj.material) ? obj.material : obj.material ? [obj.material] : [];
      for (const material of materials) {
        for (const key of ['map', 'emissiveMap', 'normalMap', 'roughnessMap', 'metalnessMap', 'aoMap', 'alphaMap']) {
          material[key]?.dispose?.();
        }
        material.dispose?.();
      }
    });

    this.#glowTexture?.dispose();
    this.#scene.environment = null;
    this.#envTexture?.dispose();
    this.#pmrem?.dispose();
    this.#renderer.dispose();
    this.#renderer.forceContextLoss?.();
    this.#resolveDone();
  }

  // ------------------------------------------------------------------------
  // Interno
  // ------------------------------------------------------------------------

  /** Dispara la explosión del título una sola vez, al llegar las naves a T.burst. */
  #checkBurst() {
    if (this.#burst || this.#disposed || !this.#timeline) return;
    if (this.#timeline.time() < INTRO_TIMING.burst) return;
    this.#burst = true;
    this.#onBurst?.();
  }

  /** Suelta un sprite de estela en la tobera del motor. */
  #emitTrail(ship) {
    ship.glow.getWorldPosition(this.#tmp);
    const item = ship.trail[ship.trailNext];
    ship.trailNext = (ship.trailNext + 1) % ship.trail.length;
    item.life = TRAIL_LIFE;
    const sprite = item.sprite;
    sprite.position.copy(this.#tmp);
    sprite.scale.setScalar(0.85);
    sprite.material.opacity = 0.9;
    sprite.visible = true;
  }

  #render = () => {
    if (this.#disposed) return;
    this.#checkBurst();

    const now = performance.now();
    const dt = Math.min((now - this.#lastFrame) / 1000, 0.1);
    this.#lastFrame = now;

    const t = now;
    const flying = !!this.#timeline && !this.#completed;
    for (const ship of this.#ships) {
      // Parpadeo del motor.
      const flicker = 0.82 + 0.18 * Math.sin(t * 0.02 + ship.side * 1.7);
      ship.glow.material.opacity = flicker;
      ship.glow.scale.setScalar(ship.baseGlow * (0.9 + 0.15 * flicker));
      ship.light.intensity = 7 + 5 * flicker;

      // Estela mientras la nave está en vuelo.
      if (flying) {
        ship.trailTimer += dt;
        while (ship.trailTimer >= TRAIL_EMIT) {
          ship.trailTimer -= TRAIL_EMIT;
          this.#emitTrail(ship);
        }
      }

      for (const item of ship.trail) {
        if (item.life <= 0) continue;
        item.life -= dt;
        if (item.life <= 0) {
          item.sprite.visible = false;
          continue;
        }
        const k = item.life / TRAIL_LIFE;
        item.sprite.material.opacity = k * 0.85;
        item.sprite.scale.setScalar(0.35 + 0.6 * k);
      }
    }

    this.#renderer.render(this.#scene, this.#camera);
  };

  #complete() {
    if (this.#completed) return;
    this.#completed = true;
    gsap.ticker.lagSmoothing(500, 33); // restaura el ajuste por defecto de GSAP
    this.#renderer.setAnimationLoop(null);
    this.#renderer.clear(); // ya no queda nada que mostrar
    this.#resolveDone();
  }
}
