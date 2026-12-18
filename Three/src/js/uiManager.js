/**
 * src/js/uiManager.js
 * ---------------------------------------------------------------------------
 * Toda la interfaz HTML/CSS superpuesta al canvas: pantalla de carga, menú
 * (etiquetas sobre las máquinas + botones), páginas a pantalla completa y HUD.
 *
 * Regla de oro: este archivo NO importa Three.js ni Cannon. Solo recibe datos
 * (posiciones en píxeles, puntuaciones) y avisa con callbacks cuando el
 * usuario hace algo. Quien decide qué ocurre es main.js.
 * ---------------------------------------------------------------------------
 */

import { LoadingScreen } from './loadingScreen.js';

const FADE_MS = 300; // debe coincidir con la transición de opacidad de .layer en style.css

/** Explicación de los estilos y su habilidad (común a los dos modos). */
const VITRO_HELP = `
  <h3 class="page__subtitle">¡VITRO! — habilidades</h3>
  <ul class="rules">
    <li>Antes de cada partida, cada jugador elige su estilo.</li>
    <li><strong>Default — Sacudida:</strong> sacude la máquina para mover la bola y llevarla hacia más puntos. Si sacudes 3 veces en 6 s, <strong>TILT</strong>: tus flippers se bloquean 3 s.</li>
    <li><strong>Ninja — Sombra:</strong> durante 5 s la bola se vuelve invisible y solo deja un rastro. Se recarga en 15 s.</li>
  </ul>
`;

/** Contenido de las páginas a pantalla completa (texto provisional, edítalo a tu gusto). */
const PAGES = {
  // Las pestañas [data-mode] cambian de panel y los botones [data-play] arrancan esa máquina.
  HOW_TO_PLAY: {
    title: 'Cómo jugar',
    html: `
      <div class="mode-tabs" role="tablist" aria-label="Modo de juego">
        <button type="button" role="tab" class="mode-tab" data-mode="solo">Solitario</button>
        <button type="button" role="tab" class="mode-tab mode-tab--versus" data-mode="versus">Multijugador</button>
      </div>

      <section class="mode-panel" data-mode-panel="solo" role="tabpanel" aria-label="Solitario">
        <div class="mode-panel__cols">
          <div class="mode-panel__main">
            <p>Una mesa, una bola y tú. Cada bola empieza en el carril de la derecha, sobre el muelle: tensa el muelle, suéltalo para lanzarla y mantenla en juego con los flippers.</p>
            <ul class="rules">
          <li>Tienes <strong>3 bolas</strong>.</li>
          <li>Cuanto más tiempo tenses el muelle, más fuerte sale la bola. Si se queda corta, vuelve al muelle y puedes lanzarla otra vez.</li>
          <li>Planetas, lunas y rombo dan <strong>100–150</strong> puntos al golpearlos; cada estrella por la que pasa la bola da <strong>50</strong>.</li>
            <li>Si la bola cae por el desagüe, entre los flippers, pierdes esa bola y sale la siguiente.</li>
            <li>Si la bola se queda atascada en un hueco, la mesa le da un pequeño empujón para sacarla.</li>
            <li>La partida acaba cuando te quedas sin bolas.</li>
            </ul>
        </div>
<div class="mode-panel__side">
<dl class="controls">
            <div><dt><kbd>←</kbd> <kbd>A</kbd></dt><dd>Flipper izquierdo</dd></div>
            <div><dt><kbd>→</kbd> <kbd>D</kbd></dt><dd>Flipper derecho</dd></div>
            <div><dt><kbd>W</kbd> <kbd>↑</kbd> <kbd>Espacio</kbd></dt><dd>Mantén para tensar el muelle, suelta para lanzar</dd></div>
          <div><dt>Pantalla táctil</dt><dd>Toca el carril para el muelle, o la mitad izquierda / derecha de la mesa para los flippers</dd></div>
          <div><dt><kbd>Esc</kbd></dt><dd>Salir de la partida y volver al menú</dd></div>
            </dl>
<button type="button" class="btn btn--play" data-play="machine1">Jugar en solitario</button>
</div>
</div>
            </section>

            <section class="mode-panel" data-mode-panel="versus" role="tabpanel" aria-label="Multijugador" hidden>
          <div class="mode-panel__cols">
          <div class="mode-panel__main">
            <p>Dos mesas lado a lado que comparten la zona de arriba. Si la bola pasa por arriba al otro lado, cae en la mesa de tu rival. Defiende tu mitad y cuélasela al otro.</p>
            <ul class="rules">
        <li>El <strong class="p1">Jugador 1</strong> juega en la mesa de la izquierda (azul) y el <strong class="p2">Jugador 2</strong> en la de la derecha (roja). Se juega a la vez, en el mismo teclado.</li>
          <li>Cada uno lanza sus bolas con el muelle de su carril exterior: mantén para tensar, suelta para lanzar.</li>
          <li>Cada jugador tiene <strong>3 bolas</strong>.</li>
          <li>Regla de oro: los puntos de una mitad son de quien juega en ella. Las piezas del centro puntúan para quien golpeó la bola por última vez.</li>
          <li>Pasar la bola a la mesa rival: <strong>+50</strong>.</li>
          <li>Si la bola cae por tu desagüe, pierdes una bola y tu rival gana <strong>+500</strong>. La siguiente bola sale de tu muelle.</li>
          <li>Si te quedas sin bolas y tu rival aún tiene alguna, <strong>gana él al instante</strong>.</li>
        </ul>
                ${VITRO_HELP}
</div>
<div class="mode-panel__side">
<dl class="controls">
            <div><dt><span class="p1">J1</span> <kbd>A</kbd> <kbd>D</kbd></dt><dd>Flipper izquierdo / derecho</dd></div>
            <div><dt><span class="p1">J1</span> <kbd>W</kbd> <kbd>S</kbd></dt><dd>Muelle (mantén y suelta) / habilidad VITRO</dd></div>
            <div><dt><span class="p2">J2</span> <kbd>←</kbd> <kbd>→</kbd></dt><dd>Flipper izquierdo / derecho</dd></div>
            <div><dt><span class="p2">J2</span> <kbd>↑</kbd> <kbd>↓</kbd></dt><dd>Muelle (mantén y suelta) / habilidad VITRO</dd></div>
            <div><dt>Pantalla táctil</dt><dd>Cada jugador toca su mesa: el carril para el muelle, o el lado del flipper que quiere mover</dd></div>
            <div><dt><kbd>Esc</kbd></dt><dd>Salir de la partida y volver al menú</dd></div>
            </dl>
<button type="button" class="btn btn--play" data-play="machine2">Jugar multijugador</button>
</div>
</div>
            </section>
          `,
          },
            HISTORY: {
            title: 'Historia',
            html: `
            <p>La estación Vitro-9 flota en el borde de una nebulosa que nadie ha cartografiado. Sus tripulantes la construyeron para investigar el vidrio de origen estelar; con el tiempo, también para pasar las noches largas.</p>
            <p>Durante un turno de mantenimiento, un técnico dejó rodar una esfera de vidrio sobre un panel inclinado. El panel la devolvió con una fuerza imposible. Desde entonces, cada mesa de Vitro-9 es una máquina que juega contigo.</p>
            <p>Hoy hay dos activas: Nebulosa, para quien viene solo, y Púlsar, para dos jugadores.</p>
          `,
        },
};

export class UIManager {
  /**
   * @param {HTMLElement} root  Contenedor #ui-root
   * @param {{
   *   onSelectMachine: (id: string) => void,
   *   onHoverMachine: (id: string|null) => void,
   *   onPlayMachine: (id: string) => void,
   *   onBackToMenu: () => void,
   *   onExitGame: () => void,
   *   onRestart: () => void,
   *   onGameModeChange?: (mode: 'normal'|'coreano') => void,
   * }} callbacks
   */
  constructor(root, callbacks) {
    this.root = root;
    this.callbacks = callbacks;
    this.loading = null;
    this.labels = new Map(); // id -> HTMLElement
    this.labelSizes = new Map(); // id -> { width, height } medidos en este viewport
    this.labelSizesViewport = -1;

    this.gameMode = 'normal'; // 'normal' | 'coreano'
    this.menuLayer = this.#buildMenu();
    this.pageLayer = this.#buildPage();
    this.hudLayer = this.#buildHud();
    this.musicButton = this.#buildMusicButton();
    root.append(this.menuLayer, this.pageLayer, this.hudLayer, this.musicButton);

    window.addEventListener('resize', () => {
      if (!this.pageLayer.hidden) this.#updateScrollHint();
    });
  }

  // ------------------------------------------------------------------------
  // Pantalla de carga
  // ------------------------------------------------------------------------

  /**
   * Muestra la pantalla de carga. Ver LoadingScreen.start() para las opciones.
   * @returns {Promise<void>} Se resuelve cuando empieza la cinemática.
   */
  showLoading(options) {
    this.loading = new LoadingScreen(this.root);
    return this.loading.start(options);
  }

  setLoadingProgress(progress) {
    this.loading?.setProgress(progress);
  }

  async hideLoading() {
    await this.loading?.hide();
    this.loading = null;
  }

  /** Muestra el canvas 3D con un fundido (el CSS hace la transición). */
  revealScene() {
    document.body.classList.add('scene-ready');
  }

  setCursor(cursor) {
    document.body.style.cursor = cursor;
  }

  // ------------------------------------------------------------------------
  // Menú principal
  // ------------------------------------------------------------------------

  #buildMenu() {
    const layer = this.#createLayer('menu');

    // Selector de modo: normal (una bola) o coreano (tres bolas a la vez).
    const modeSelect = document.createElement('div');
    modeSelect.className = 'menu-mode menu-mode-select';
    modeSelect.setAttribute('role', 'group');
    modeSelect.setAttribute('aria-label', 'Modo de juego');
    modeSelect.innerHTML = `
      <button type="button" class="mode-tab" data-game-mode="normal" aria-selected="true">Modo normal</button>
      <button type="button" class="mode-tab mode-tab--versus" data-game-mode="coreano" aria-selected="false">Modo coreano</button>
    `;
    modeSelect.querySelectorAll('[data-game-mode]').forEach((button) => {
      button.addEventListener('click', () => this.setGameMode(button.dataset.gameMode));
    });
    layer.append(modeSelect);

    const machines = [
      { id: 'machine1', text: 'Solitario' },
      { id: 'machine2', text: 'Multijugador' },
    ];
    for (const { id, text } of machines) {
      const label = document.createElement('button');
      label.type = 'button';
      label.className = 'machine-label';
      label.dataset.machine = id;
      label.textContent = text;
      label.addEventListener('click', () => this.callbacks.onSelectMachine(id));
      label.addEventListener('pointerenter', () => this.callbacks.onHoverMachine(id));
      label.addEventListener('pointerleave', () => this.callbacks.onHoverMachine(null));
      label.addEventListener('focus', () => this.callbacks.onHoverMachine(id));
      label.addEventListener('blur', () => this.callbacks.onHoverMachine(null));
      this.labels.set(id, label);
      layer.append(label);
    }

    return layer;
  }

  /** Modo de juego elegido en el menú: 'normal' (una bola) o 'coreano' (tres a la vez). */
  setGameMode(mode) {
    this.gameMode = mode === 'coreano' ? 'coreano' : 'normal';
    this.menuLayer.querySelectorAll('[data-game-mode]').forEach((button) => {
      button.setAttribute('aria-selected', String(button.dataset.gameMode === this.gameMode));
    });
    this.callbacks.onGameModeChange?.(this.gameMode);
  }

  getGameMode() {
    return this.gameMode;
  }

  showMenu() {
    return this.#show(this.menuLayer);
  }

  hideMenu() {
    return this.#hide(this.menuLayer);
  }

  /**
   * Coloca las etiquetas de las máquinas en pantalla. Si al alejar la cámara
   * se solapan, se reducen un poco y se separan hacia los lados manteniendo
   * su anclaje vertical sobre cada máquina.
   * @param {{ id: string, x: number, y: number, visible: boolean }[]} entries
   */
  setMachineLabelPositions(entries) {
    const gap = 12; // píxeles libres entre etiquetas
    const minScale = 0.75;
    const viewportWidth = window.innerWidth;
    const items = [];

    // Medir las etiquetas fuerza un reflujo, así que solo se hace al cambiar
    // el ancho de la ventana (el tamaño depende del font-size en vw).
    if (this.labelSizesViewport !== viewportWidth || this.labelSizes.size === 0) {
      this.labelSizesViewport = viewportWidth;
      this.labelSizes.clear();
      for (const [id, label] of this.labels) {
        this.labelSizes.set(id, { width: label.offsetWidth, height: label.offsetHeight });
      }
    }

    for (const entry of entries) {
      const label = this.labels.get(entry.id);
      if (!label) continue;
      const size = this.labelSizes.get(entry.id) ?? { width: label.offsetWidth, height: label.offsetHeight };
      items.push({
        ...entry,
        label,
        width: size.width,
        height: size.height,
      });
    }

    // Solo las etiquetas visibles participan en el reparto horizontal.
    const visible = items.filter((item) => item.visible).sort((a, b) => a.x - b.x);
    let scale = 1;
    for (let i = 1; i < visible.length; i++) {
      const prev = visible[i - 1];
      const next = visible[i];
      const spacing = next.x - prev.x;
      const needed = (prev.width + next.width) / 2 + gap;
      if (spacing <= 0) continue;
      scale = Math.min(scale, spacing / needed);
    }
    scale = Math.max(minScale, Math.min(1, scale));

    // Reparte las etiquetas de izquierda a derecha y recentra el grupo para
    // que la separación extra quede simétrica respecto a las máquinas.
    const centers = visible.map((item) => item.x);
    for (let i = 1; i < visible.length; i++) {
      const prev = visible[i - 1];
      const next = visible[i];
      const minCenter = centers[i - 1] + ((prev.width + next.width) / 2) * scale + gap;
      centers[i] = Math.max(centers[i], minCenter);
    }
    const shift = centers.reduce((sum, center, i) => sum + center - visible[i].x, 0) / (centers.length || 1);
    const margin = 12;
    centers.forEach((center, i) => {
      const halfWidth = (visible[i].width * scale) / 2;
      const leftLimit = margin + halfWidth;
      const rightLimit = viewportWidth - margin - halfWidth;
      const x = leftLimit <= rightLimit ? Math.min(Math.max(center - shift, leftLimit), rightLimit) : viewportWidth / 2;
      visible[i].label.style.transform =
        `translate(${x.toFixed(1)}px, ${visible[i].y.toFixed(1)}px) translate(-50%, -100%) scale(${scale.toFixed(3)})`;
      visible[i].label.style.visibility = 'visible';
    });

    for (const item of items) {
      if (item.visible) continue;
      item.label.style.transform =
        `translate(${item.x.toFixed(1)}px, ${item.y.toFixed(1)}px) translate(-50%, -100%)`;
      item.label.style.visibility = 'hidden';
    }
  }

  // ------------------------------------------------------------------------
  // Páginas a pantalla completa (Cómo jugar / Historia)
  // ------------------------------------------------------------------------

  #buildPage() {
    const layer = this.#createLayer('page');
    layer.setAttribute('role', 'dialog');
    layer.setAttribute('aria-modal', 'true');
    layer.innerHTML = `
      <article class="page__panel page__screen">
        <div class="page__screen-bar">
          <span class="page__screen-dot"></span>
          <span class="page__screen-name">VITRO-9 // TERMINAL</span>
          <span class="page__screen-status">ONLINE</span>
        </div>
        <div class="page__screen-body">
          <div class="page__screen-glare" aria-hidden="true"></div>
          <div class="page__screen-scanlines" aria-hidden="true"></div>
          <h2 class="page__title"></h2>
          <div class="page__body"></div>
        </div>
        <div class="page__screen-footer">
          <button type="button" class="btn page__back">Volver al menú</button>
          <span class="page__screen-scrollhint" aria-hidden="true">Desliza ↓</span>
        </div>
      </article>
    `;
    layer.querySelector('.page__back').addEventListener('click', () => this.callbacks.onBackToMenu());

    // Selector de modo y botones "Jugar" de la página Cómo jugar (el contenido se regenera en showPage).
    layer.querySelector('.page__body').addEventListener('click', (event) => {
      const tab = event.target.closest('[data-mode]');
      if (tab) this.#selectMode(tab.dataset.mode);
      const play = event.target.closest('[data-play]');
      if (play) this.callbacks.onPlayMachine(play.dataset.play);
    });
    layer.querySelector('.page__screen-body').addEventListener('scroll', () => this.#updateScrollHint(), {
      passive: true,
    });
    return layer;
  }

  showPage(pageId) {
    const page = PAGES[pageId];
    this.pageLayer.querySelector('.page__title').textContent = page.title;
    this.pageLayer.querySelector('.page__body').innerHTML = page.html;
    this.pageLayer.setAttribute('aria-label', page.title);
    this.#selectMode('solo');

    const body = this.pageLayer.querySelector('.page__screen-body');
    body.scrollTop = 0;

    this.#show(this.pageLayer);
    this.pageLayer.querySelector('.page__back').focus({ preventScroll: true });
    requestAnimationFrame(() => this.#updateScrollHint());
  }

  /** Muestra el panel de un modo en la página Cómo jugar (no hace nada en otras páginas). */
  #selectMode(mode) {
    this.pageLayer.querySelectorAll('[data-mode]').forEach((tab) => {
      tab.setAttribute('aria-selected', String(tab.dataset.mode === mode));
    });
    this.pageLayer.querySelectorAll('[data-mode-panel]').forEach((panel) => {
      panel.hidden = panel.dataset.modePanel !== mode;
    });

    const body = this.pageLayer.querySelector('.page__screen-body');
    if (body) body.scrollTop = 0;
    requestAnimationFrame(() => this.#updateScrollHint());
  }

  /** Muestra u oculta el aviso de "desliza" según si el contenido desborda la pantalla. */
  #updateScrollHint() {
    const screen = this.pageLayer.querySelector('.page__screen');
    const body = this.pageLayer.querySelector('.page__screen-body');
    if (!screen || !body) return;

    const scrollable = body.scrollHeight > body.clientHeight + 2;
    const atBottom = body.scrollTop + body.clientHeight >= body.scrollHeight - 2;
    screen.classList.toggle('is-scrollable', scrollable);
    screen.classList.toggle('is-scrolled-end', !scrollable || atBottom);
  }

  hidePage() {
    return this.#hide(this.pageLayer);
  }

  // ------------------------------------------------------------------------
  // HUD de partida
  // ------------------------------------------------------------------------

  #buildHud() {
    const layer = this.#createLayer('hud');
    layer.innerHTML = `
      <div class="hud__scores" aria-live="off"></div>
      <button type="button" class="btn hud__exit" title="Volver al menú">← Menú</button>
      <p class="hud__hint"></p>
      <div class="hud__over" role="dialog" aria-labelledby="hud-over-title" hidden>
        <h2 class="hud__over-title" id="hud-over-title"></h2>
        <p class="hud__over-text"></p>
        <div class="hud__over-actions">
          <button type="button" class="btn" data-action="restart">Jugar otra vez</button>
          <button type="button" class="btn" data-action="menu">Menú</button>
        </div>
      </div>
      <div class="hud__over hud__styles" role="dialog" aria-labelledby="hud-styles-title" hidden>
        <h2 class="hud__over-title" id="hud-styles-title">Elige tu estilo</h2>
        <div class="styles__rows"></div>
        <p class="styles__help">
          <strong>Default</strong> — Sacudida: empuja la bola. ¡Si abusas, TILT y tus flippers se bloquean!<br />
          <strong>Ninja</strong> — La bola se vuelve invisible 5 s y solo deja un rastro.
        </p>
        <button type="button" class="btn btn--play" data-action="start">¡A jugar!</button>
      </div>
    `;
    layer.querySelector('[data-action="start"]').addEventListener('click', () => this.callbacks.onStart());
    layer.querySelector('.styles__rows').addEventListener('click', (event) => {
      const button = event.target.closest('[data-style]');
      if (!button) return;
      const player = Number(button.dataset.player);
      this.#markStyle(player, button.dataset.style);
      this.callbacks.onStyleChange(player, button.dataset.style);
    });
    layer.querySelector('.hud__exit').addEventListener('click', () => this.callbacks.onExitGame());
    layer.querySelector('[data-action="restart"]').addEventListener('click', () => this.callbacks.onRestart());
    layer.querySelector('[data-action="menu"]').addEventListener('click', () => this.callbacks.onExitGame());
    return layer;
  }

  /** @param {{ players: number, mode: 'solo'|'versus' }} info */
  showHud({ players, mode }) {
    const scores = this.hudLayer.querySelector('.hud__scores');
    scores.innerHTML = Array.from(
      { length: players },
      (_, i) => `<div class="score" data-player="${i}">
        <div class="score__screen">
          <span class="score__label">Jugador ${i + 1}</span>
          <span class="score__value">0</span>
          <span class="score__mult" hidden></span>
          <span class="score__vitro"></span>
        </div>
        <span class="score__balls" role="img" aria-label="Vidas restantes"></span>
      </div>`
    ).join('');
    this.hudLayer.querySelectorAll('.score__vitro').forEach((el) => { el.hidden = mode === 'solo'; });
    this.hudLayer.querySelector('.hud__hint').innerHTML =
      mode === 'versus'
        ? '<span class="p1">J1</span> <kbd>A</kbd> <kbd>D</kbd> · <kbd>W</kbd> lanzar · <kbd>S</kbd> VITRO &nbsp;|&nbsp; <span class="p2">J2</span> <kbd>←</kbd> <kbd>→</kbd> · <kbd>↑</kbd> lanzar · <kbd>↓</kbd> VITRO'
        : '<kbd>←</kbd> / <kbd>A</kbd> izquierdo · <kbd>→</kbd> / <kbd>D</kbd> derecho · <kbd>Espacio</kbd> / <kbd>W</kbd> / <kbd>↑</kbd> lanzar';
    this.hudLayer.classList.toggle('layer--versus', mode === 'versus');
    this.hideGameOver();
    return this.#show(this.hudLayer);
  }

  /**
   * @param {number[]} scores
   * @param {number} activePlayer  Jugador resaltado (en multijugador, el que tiene la bola en su mesa).
   * @param {number[]} balls  Bolas que le quedan a cada jugador.
   * @param {number} maxBalls
   * @param {{ factor: number }[]} [mult]  Multiplicador de puntos activo de cada jugador.
   */
  updateScores(scores, activePlayer, balls, maxBalls, mult = []) {
    this.hudLayer.querySelectorAll('.score').forEach((el, i) => {
      el.classList.toggle('is-active', i === activePlayer);
      el.querySelector('.score__value').textContent = scores[i].toLocaleString('es-ES');
      const ballsEl = el.querySelector('.score__balls');
      // LEDs rojos como los del marcador del mueble: encendido = vida que queda.
      ballsEl.innerHTML = Array.from({ length: maxBalls }, (_, b) => `<i class="led${b < balls[i] ? ' is-on' : ''}"></i>`).join('');
      ballsEl.setAttribute('aria-label', `${balls[i]} vidas restantes`);
      el.classList.toggle('is-boosted', (mult[i]?.factor ?? 1) > 1);
      el.classList.toggle('is-nerfed', (mult[i]?.factor ?? 1) < 1);
    });
  }

  /**
   * Estado VITRO de cada jugador: lista, recargando o en TILT.
   * Se llama cada frame, así que solo toca el DOM si el texto cambia.
   * @param {{ cooldown: number, tilt: number }[]} states
   */
  updateVitro(states) {
    this.hudLayer.querySelectorAll('.score__vitro').forEach((el, i) => {
      const { cooldown, tilt } = states[i];
      const text = tilt > 0 ? `TILT ${Math.ceil(tilt)}s` : cooldown > 0 ? `VITRO ${Math.ceil(cooldown)}s` : 'VITRO ✓';
      if (el.textContent === text) return;
      el.textContent = text;
      el.classList.toggle('is-ready', tilt <= 0 && cooldown <= 0);
      el.classList.toggle('is-tilt', tilt > 0);
    });
  }

  /**
   * Multiplicador de puntos activo de cada jugador (se llama cada frame: solo toca el DOM si cambia).
   * @param {{ factor: number, time: number }[]} states
   */
  updateMultipliers(states) {
    this.hudLayer.querySelectorAll('.score__mult').forEach((el, i) => {
      const { factor = 1, time = 0 } = states[i] ?? {};
      const text = factor !== 1 ? `x${factor} · ${Math.ceil(time)}s` : '';
      if (el.textContent === text) return;
      el.textContent = text;
      el.hidden = !text;
      el.closest('.score').classList.toggle('is-boosted', factor > 1);
      el.closest('.score').classList.toggle('is-nerfed', factor < 1);
    });
  }

  /** Muestra un panel flotante con animación de entrada. */
  #openPanel(panel) {
    clearTimeout(panel._closeTimer);
    panel.classList.remove('is-leaving');
    panel.hidden = false;
  }

  /** Oculta un panel flotante con animación de salida. */
  #closePanel(panel) {
    if (panel.hidden || panel.classList.contains('is-leaving')) return;
    panel.classList.add('is-leaving');
    panel._closeTimer = setTimeout(() => {
      panel.hidden = true;
      panel.classList.remove('is-leaving');
    }, 320);
  }

  /** Selector de estilo antes de empezar. @param {string[]} styles  Estilo actual de cada jugador. */
  showStylePicker(styles) {
    const panel = this.hudLayer.querySelector('.hud__styles');
    panel.querySelector('.styles__rows').innerHTML = styles
      .map(
        (_, i) => `<div class="styles__row">
          <span class="p${i + 1}">Jugador ${i + 1}</span>
          <button type="button" class="mode-tab" data-player="${i}" data-style="default">Default</button>
          <button type="button" class="mode-tab mode-tab--versus" data-player="${i}" data-style="ninja">Ninja</button>
        </div>`
      )
      .join('');
    styles.forEach((style, i) => this.#markStyle(i, style));
    this.#openPanel(panel);
    panel.querySelector('[data-action="start"]').focus({ preventScroll: true });
  }

  hideStylePicker() {
    this.#closePanel(this.hudLayer.querySelector('.hud__styles'));
  }

  #markStyle(player, style) {
    this.hudLayer.querySelectorAll(`.styles__rows [data-player="${player}"]`).forEach((button) => {
      button.setAttribute('aria-pressed', String(button.dataset.style === style));
    });
    const label = this.hudLayer.querySelector(`.score[data-player="${player}"] .score__label`);
    if (label) label.textContent = `Jugador ${player + 1} · ${style === 'ninja' ? 'Ninja' : 'Default'}`;
  }

  /** Panel de fin de partida. @param {{ title: string, text: string }} result */
  showGameOver({ title, text }) {
    const panel = this.hudLayer.querySelector('.hud__over');
    panel.querySelector('.hud__over-title').textContent = title;
    panel.querySelector('.hud__over-text').textContent = text;
    this.#openPanel(panel);
    panel.querySelector('[data-action="restart"]').focus({ preventScroll: true });
  }

  hideGameOver() {
    this.#closePanel(this.hudLayer.querySelector('.hud__over'));
  }

  hideHud() {
    return this.#hide(this.hudLayer);
  }

  // ------------------------------------------------------------------------
  // Utilidades de capas
  // ------------------------------------------------------------------------

  #createLayer(name) {
    const layer = document.createElement('section');
    layer.className = `layer layer--${name}`;
    layer.hidden = true;
    return layer;
  }

  #buildMusicButton() {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'music-btn';
    button.setAttribute('aria-pressed', 'true');
    button.title = 'Desactivar música';
    button.innerHTML = `<span class="music-btn__icon" aria-hidden="true">♪</span><span class="music-btn__label">Música</span>`;
    button.addEventListener('click', () => {
      const enabled = this.callbacks.onToggleMusic?.();
      this.setMusicEnabled(Boolean(enabled));
    });
    return button;
  }

  /** Actualiza el estado visual del botón de música. */
  setMusicEnabled(enabled) {
    if (!this.musicButton) return;
    this.musicButton.setAttribute('aria-pressed', String(Boolean(enabled)));
    this.musicButton.classList.toggle('is-off', !enabled);
    this.musicButton.title = enabled ? 'Desactivar música' : 'Activar música';
    const icon = this.musicButton.querySelector('.music-btn__icon');
    const label = this.musicButton.querySelector('.music-btn__label');
    if (icon) icon.textContent = enabled ? '♪' : '🔇';
    if (label) label.textContent = enabled ? 'Música' : 'Sin música';
  }

  #show(layer) {
    layer.hidden = false;
    void layer.offsetWidth; // fuerza el reflow para que la transición de opacidad se dispare
    layer.classList.add('is-visible');
  }

  async #hide(layer) {
    layer.classList.remove('is-visible');
    await new Promise((resolve) => setTimeout(resolve, FADE_MS));
    if (!layer.classList.contains('is-visible')) layer.hidden = true;
  }
}