/**
 * src/js/loadingScreen.js
 * ---------------------------------------------------------------------------
 * Pantalla de carga espacio-futurista: el título "Vitro Ball" donde la "o" de
 * "Vitro" es un aro neón (un portal orbital) y dentro rebota una bola.
 *
 * Fondo de estrellas, nebulosa, planeta lejano y scanlines en capas DOM.
 *
 * El rebote es una mini simulación 2D (gravedad + colisión contra un círculo),
 * por eso las trayectorias son parábolas reales y no una animación en bucle.
 * Todo vive en el DOM: no usa Three.js.
 * ---------------------------------------------------------------------------
 */

const RESTITUTION = 0.86; // energía que conserva la bola en cada choque
const GRAVITY_FACTOR = 16; // gravedad = radio del aro * factor (escala con la tipografía)

const SPACE_SHIP_SVG = `
  <svg viewBox="0 0 48 24" focusable="false" aria-hidden="true">
    <path
      d="M1 12 14 3 14 8 38 8 45 12 38 16 14 16 14 21Z"
      fill="currentColor"
      stroke="#fff"
      stroke-opacity=".62"
      stroke-width=".7"
      stroke-linejoin="round"
    />
    <path d="M14 8 24 3 35 8Z" fill="currentColor" opacity=".78" stroke="#fff" stroke-opacity=".3" stroke-width=".45" />
    <path d="M14 16 24 21 35 16Z" fill="currentColor" opacity=".78" stroke="#fff" stroke-opacity=".3" stroke-width=".45" />
    <path d="M24 3 24 8" stroke="#fff" stroke-opacity=".45" stroke-width=".5" />
    <path d="M24 21 24 16" stroke="#fff" stroke-opacity=".45" stroke-width=".5" />
    <path d="M17 10 33 10" stroke="#fff" stroke-opacity=".42" stroke-width=".45" />
    <path d="M17 14 33 14" stroke="#fff" stroke-opacity=".42" stroke-width=".45" />
    <path d="M18 12 34 12" stroke="#000" stroke-opacity=".28" stroke-width=".5" />
    <path d="M24 8 24 16" stroke="#fff" stroke-opacity=".32" stroke-width=".45" />
    <path d="M30 8 30 16" stroke="#fff" stroke-opacity=".32" stroke-width=".45" />
    <path d="M17 10 24 8 24 16 17 14Z" fill="#fff" opacity=".2" />
    <circle cx="9" cy="12" r="3" fill="#e8fbff" stroke="#fff" stroke-opacity=".55" stroke-width=".45" />
    <circle cx="9" cy="12" r="1.35" fill="currentColor" opacity=".48" />
    <path d="M9 8.4 13 8.4" stroke="#fff" stroke-opacity=".4" stroke-width=".45" />
    <path d="M9 15.6 13 15.6" stroke="#fff" stroke-opacity=".4" stroke-width=".45" />
    <rect x="38" y="4" width="5" height="4" rx="1" fill="currentColor" opacity=".55" />
    <rect x="38" y="16" width="5" height="4" rx="1" fill="currentColor" opacity=".55" />
    <rect x="39" y="9" width="5" height="6" rx="1" fill="#fff" opacity=".88" />
    <rect x="43" y="10" width="1" height="4" rx=".5" fill="currentColor" opacity=".55" />
    <rect x="42" y="5" width="1.5" height="2" rx=".4" fill="#fff" opacity=".65" />
    <rect x="42" y="17" width="1.5" height="2" rx=".4" fill="#fff" opacity=".65" />
  </svg>
`;

export class LoadingScreen {
  #root;
  #ring;
  #ball;
  #fill;
  #percent;
  #bar;

  #rafId = 0;
  #lastTime = 0;
  #metrics = { R: 0, r: 0 }; // radio útil del aro y radio de la bola, en px
  #pos = { x: 0, y: 0 };
  #vel = { x: 0, y: 0 };
  #resizeObserver = null;
  #reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  /** @param {HTMLElement} container Elemento donde se inserta la pantalla. */
  constructor(container) {
    this.#root = document.createElement('div');
    this.#root.className = 'loading';
    this.#root.innerHTML = `
      <div class="loading__stars loading__stars--far" aria-hidden="true"></div>
      <div class="loading__stars loading__stars--near" aria-hidden="true"></div>
      <div class="loading__nebula" aria-hidden="true"></div>
      <div class="loading__planet" aria-hidden="true"><span class="loading__moon"></span></div>
      <div class="loading__comet" aria-hidden="true"></div>
      <span class="loading__ship loading__ship--lead" aria-hidden="true">${SPACE_SHIP_SVG}</span>
      <span class="loading__ship loading__ship--chaser" aria-hidden="true">${SPACE_SHIP_SVG}</span>
      <div class="loading__scanlines" aria-hidden="true"></div>
      <div class="loading__frame" aria-hidden="true"></div>
      <h1 class="loading__title" aria-label="Vitro Ball">
        <span aria-hidden="true">Vitr<span class="loading__o"><span class="loading__ball"></span></span></span>
        <span aria-hidden="true">Ball</span>
      </h1>
      <div class="loading__progress">
        <div class="loading__track" role="progressbar" aria-label="Progreso de carga"
             aria-valuemin="0" aria-valuemax="100" aria-valuenow="0">
          <div class="loading__fill"></div>
        </div>
        <span class="loading__percent">Cargando 0%</span>
      </div>
    `;
    container.appendChild(this.#root);

    this.#ring = this.#root.querySelector('.loading__o');
    this.#ball = this.#root.querySelector('.loading__ball');
    this.#fill = this.#root.querySelector('.loading__fill');
    this.#percent = this.#root.querySelector('.loading__percent');
    this.#bar = this.#root.querySelector('.loading__track');
  }

  /** Arranca la animación de la bola. */
  start() {
    this.#measure();

    // Si cambia el tamaño de la tipografía (resize), se recalculan las medidas.
    this.#resizeObserver = new ResizeObserver(() => this.#measure());
    this.#resizeObserver.observe(this.#ring);

    if (this.#reducedMotion) {
      // Accesibilidad: sin movimiento, la bola queda reposando abajo del aro.
      this.#pos = { x: 0, y: this.#metrics.R - this.#metrics.r };
      this.#render();
      return;
    }

    this.#launch();
    this.#lastTime = performance.now();
    this.#rafId = requestAnimationFrame(this.#tick);
  }

  /** @param {number} progress Valor entre 0 y 1. */
  setProgress(progress) {
    const p = Math.min(1, Math.max(0, progress));
    const pct = Math.round(p * 100);
    this.#fill.style.transform = `scaleX(${p})`;
    this.#percent.textContent = `Cargando ${pct}%`;
    this.#bar.setAttribute('aria-valuenow', String(pct));
  }

  /** Desvanece la pantalla y se limpia. Resuelve cuando termina el fundido. */
  hide() {
    return new Promise((resolve) => {
      this.#root.classList.add('is-leaving');
      // Margen de seguridad por si transitionend no llega a dispararse.
      setTimeout(() => {
        this.destroy();
        resolve();
      }, 800);
    });
  }

  /** Detiene la animación y elimina el DOM. */
  destroy() {
    cancelAnimationFrame(this.#rafId);
    this.#resizeObserver?.disconnect();
    this.#root.remove();
  }

  // ------------------------------------------------------------------------
  // Simulación 2D (coordenadas relativas al centro del aro, y positiva = abajo)
  // ------------------------------------------------------------------------

  #measure() {
    // clientWidth = área interior del aro (sin el borde neón).
    const R = this.#ring.clientWidth / 2;
    const r = this.#ball.offsetWidth / 2;
    this.#metrics = { R, r };
  }

  /** Lanza la bola hacia arriba con un tiro parabólico. */
  #launch() {
    const { R, r } = this.#metrics;
    const g = R * GRAVITY_FACTOR;
    const reach = (R - r) * 1.75; // altura que alcanzará el rebote
    this.#vel.y = -Math.sqrt(2 * g * reach);
    this.#vel.x = (Math.random() < 0.5 ? -1 : 1) * R * (1.6 + Math.random() * 1.4);
  }

  #tick = (now) => {
    const dt = Math.min((now - this.#lastTime) / 1000, 1 / 30);
    this.#lastTime = now;

    const { R, r } = this.#metrics;
    if (R > 0) {
      const g = R * GRAVITY_FACTOR;
      const limit = R - r;

      // Integración
      this.#vel.y += g * dt;
      this.#pos.x += this.#vel.x * dt;
      this.#pos.y += this.#vel.y * dt;

      // Colisión con la pared circular del aro
      const dist = Math.hypot(this.#pos.x, this.#pos.y);
      if (dist > limit) {
        const nx = this.#pos.x / dist;
        const ny = this.#pos.y / dist;
        this.#pos.x = nx * limit;
        this.#pos.y = ny * limit;

        const vn = this.#vel.x * nx + this.#vel.y * ny; // velocidad hacia la pared
        if (vn > 0) {
          this.#vel.x -= (1 + RESTITUTION) * vn * nx;
          this.#vel.y -= (1 + RESTITUTION) * vn * ny;
        }
      }

      // Si la bola casi se detiene abajo, se relanza para que nunca pare.
      const speed = Math.hypot(this.#vel.x, this.#vel.y);
      if (speed < R * 1.4 && this.#pos.y > limit * 0.6) this.#launch();
    }

    this.#render();
    this.#rafId = requestAnimationFrame(this.#tick);
  };

  #render() {
    this.#ball.style.transform = `translate(${this.#pos.x}px, ${this.#pos.y}px)`;
  }
}