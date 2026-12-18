/**
 * src/js/loadingScreen.js
 * ---------------------------------------------------------------------------
 * Pantalla de carga espacio-futurista: fondo de estrellas y nebulosa tenue,
 * título "Vitro Ball" y la cinemática 3D de dos naves (loadingIntro.js): entran
 * una por cada lado, giran inclinándose hacia la cámara, se acercan y, cuando
 * están cerca, hacen explotar el título; después lo atraviesan y salen de
 * plano. El título no se recompone y la pantalla se funde al menú.
 *
 * Si el navegador aún no deja reproducir audio (política de autoplay), antes de
 * la cinemática se muestra "Pulsa cualquier tecla o haz clic": ese gesto
 * desbloquea el sonido y la cinemática se ve ya con sus efectos. Mientras tanto
 * los modelos siguen cargando en segundo plano.
 * ---------------------------------------------------------------------------
 */

import { LoadingIntro } from './loadingIntro.js';

// Tope de seguridad: si la cinemática no ha terminado (modelo lento, pestaña en
// segundo plano...) la pantalla se funde igualmente pasado este tiempo.
const INTRO_HARD_CAP_MS = 7800;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const LETTERS = (text) => [...text].map((ch) => `<span class="loading__letter">${ch}</span>`).join('');

export class LoadingScreen {
  #root;
  #title;
  #letters;
  #sparks;
  #shipCanvas;
  #prompt;
  #onPlay = null;
  #onBurst = null;

  #intro = null;
  #cinematic = null;
  #exploded = false;
  #destroyed = false;
  #startedAt = 0;
  #reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  /** @param {HTMLElement} container Elemento donde se inserta la pantalla. */
  constructor(container) {
    this.#root = document.createElement('div');
    this.#root.className = 'loading';
    this.#root.innerHTML = `
      <div class="loading__stars loading__stars--far" aria-hidden="true"></div>
      <div class="loading__stars loading__stars--near" aria-hidden="true"></div>
      <div class="loading__nebula" aria-hidden="true"></div>
      <h1 class="loading__title" aria-label="Vitro Ball">
        <span class="loading__word" aria-hidden="true">${LETTERS('Vitro')}</span>
        <span class="loading__word" aria-hidden="true">${LETTERS('Ball')}</span>
      </h1>
      <div class="loading__boom" aria-hidden="true">
        <span class="loading__flash"></span>
        <span class="loading__wave"></span>
        <span class="loading__wave loading__wave--2"></span>
        <span class="loading__sparks"></span>
      </div>
      <canvas class="loading__ships" aria-hidden="true"></canvas>
      <p class="loading__prompt" hidden>Pulsa cualquier tecla o haz clic para empezar</p>
    `;
    container.appendChild(this.#root);

    this.#title = this.#root.querySelector('.loading__title');
    this.#letters = [...this.#root.querySelectorAll('.loading__letter')];
    this.#sparks = this.#root.querySelector('.loading__sparks');
    this.#shipCanvas = this.#root.querySelector('.loading__ships');
    this.#prompt = this.#root.querySelector('.loading__prompt');
  }

  /**
   * Arranca la pantalla de carga.
   * @param {{ gate?: Promise<void> | null, onPlay?: () => void, onBurst?: () => void }} [options]
   *   gate: si se da, la cinemática espera a que se resuelva (gesto del usuario) y
   *         mientras tanto se muestra el aviso para empezar.
   *   onPlay: se llama cuando empieza la cinemática (o enseguida, si no la hay).
   *   onBurst: se llama cuando el título estalla.
   * @returns {Promise<void>} Se resuelve cuando la cinemática empieza a contar.
   */
  async start({ gate = null, onPlay, onBurst } = {}) {
    this.#onPlay = onPlay;
    this.#onBurst = onBurst;
    window.addEventListener('resize', this.#onResize);
    const loaded = this.#loadIntro(); // nave.glb se descarga ya, también durante el aviso
    if (gate) {
      this.#prompt.hidden = false;
      await gate;
      this.#prompt.hidden = true;
    }
    if (this.#destroyed) return;
    this.#startedAt = performance.now();
    this.#cinematic = loaded.then((ok) => {
      if (this.#destroyed) return undefined;
      this.#onPlay?.();
      return ok ? this.#intro.play() : undefined;
    });
  }

  /** La barra de progreso ya no existe; se conserva el método por compatibilidad. */
  setProgress(_progress) {
    // Sin barra de carga: la pantalla dura lo que marca la cinemática.
  }

  /**
   * Espera a que termine la cinemática (o a que se agote el tope), desvanece
   * la pantalla y se limpia. Resuelve cuando termina el fundido.
   */
  async hide() {
    if (this.#cinematic) {
      const cap = Math.max(0, this.#startedAt + INTRO_HARD_CAP_MS - performance.now());
      await Promise.race([this.#cinematic, sleep(cap)]);
    }
    return new Promise((resolve) => {
      this.#root.classList.add('is-leaving');
      // Margen de seguridad por si transitionend no llega a dispararse.
      setTimeout(() => {
        this.destroy();
        resolve();
      }, 800);
    });
  }

  /** Detiene las animaciones, libera la cinemática y elimina el DOM. */
  destroy() {
    if (this.#destroyed) return;
    this.#destroyed = true;
    window.removeEventListener('resize', this.#onResize);
    this.#intro?.dispose();
    this.#intro = null;
    this.#root.remove();
  }

  // ------------------------------------------------------------------------
  // Cinemática 3D + explosión del título
  // ------------------------------------------------------------------------

  #onResize = () => {
    this.#intro?.resize(window.innerWidth, window.innerHeight);
  };

  /** Crea la cinemática y carga su modelo. Resuelve true si se puede reproducir. */
  async #loadIntro() {
    if (this.#reducedMotion) return false;
    try {
      this.#intro = new LoadingIntro(this.#shipCanvas, () => this.#explode());
    } catch (error) {
      // Sin segundo contexto WebGL: la carga sigue sin naves.
      console.warn('[VitroBall] Sin cinemática de naves en la pantalla de carga.', error);
      this.#intro = null;
      return false;
    }
    try {
      await this.#intro.load();
      return true;
    } catch (error) {
      console.warn('[VitroBall] No se pudo cargar nave.glb para la pantalla de carga.', error);
      return false;
    }
  }

  /** El título estalla: las letras salen despedidas + flash, ondas y chispas. */
  #explode() {
    if (this.#exploded || this.#destroyed || this.#reducedMotion) return;
    this.#exploded = true;
    this.#onBurst?.();

    const reach = Math.max(window.innerWidth, window.innerHeight);
    for (const letter of this.#letters) {
      const angle = Math.random() * Math.PI * 2;
      const distance = reach * (0.1 + Math.random() * 0.3);
      letter.style.setProperty('--dx', `${Math.cos(angle) * distance}px`);
      letter.style.setProperty('--dy', `${Math.sin(angle) * distance - reach * 0.04}px`);
      letter.style.setProperty('--rot', `${(Math.random() * 2 - 1) * 190}deg`);
      letter.style.setProperty('--delay', `${Math.random() * 0.05}s`);
    }

    const sparkCount = 28;
    for (let i = 0; i < sparkCount; i++) {
      const spark = document.createElement('span');
      spark.className = 'loading__spark';
      const angle = (i / sparkCount) * Math.PI * 2 + (Math.random() - 0.5) * 0.35;
      const distance = reach * (0.06 + Math.random() * 0.22);
      spark.style.setProperty('--rot', `${angle}rad`);
      spark.style.setProperty('--d', `${distance}px`);
      spark.style.setProperty('--len', `${16 + Math.random() * 30}px`);
      spark.style.setProperty('--dur', `${0.5 + Math.random() * 0.35}s`);
      spark.style.setProperty('--delay', `${Math.random() * 0.06}s`);
      spark.style.setProperty('--c', i % 2 ? 'var(--neon-cyan)' : 'var(--neon-magenta)');
      this.#sparks.appendChild(spark);
    }

    this.#root.classList.add('is-exploding');
    this.#title.classList.add('is-exploding');
  }
}
