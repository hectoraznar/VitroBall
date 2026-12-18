/**
 * src/js/audioManager.js
 * ---------------------------------------------------------------------------
 * Sonidos sintetizados con Web Audio API (sin archivos externos).
 * Estilo pinball/arcade: golpes metálicos, bumpers, lanzador y música de fondo.
 *
 * Política de autoplay de los navegadores: un AudioContext creado sin que el
 * usuario haya interactuado con la página nace "suspended" y no suena. Por eso:
 *   1. El contexto se crea nada más arrancar (si el navegador permite el audio,
 *      p. ej. porque el usuario ya lo autorizó para este sitio, suena desde el
 *      primer momento).
 *   2. Si nace suspendido, se reanuda en el primer gesto válido (clic, toque o
 *      tecla). Los listeners se quitan solos en cuanto el audio está en marcha.
 *   3. La música es un "deseo": `playMusic()` la pide y empieza a sonar en cuanto
 *      el contexto esté en marcha; `stopMusic()` la quita. Así ningún gesto
 *      vuelve a encender la música cuando no toca (p. ej. en el fin de partida).
 *
 * La música usa un planificador con margen (lookahead): las notas se programan
 * en el reloj del AudioContext con antelación, así el ritmo no depende de la
 * precisión de setInterval. Con la pestaña oculta la música se pausa.
 * ---------------------------------------------------------------------------
 */

const NOTE = {
  C2: 65.41, D2: 73.42, E2: 82.41, G2: 98.0, A2: 110.0,
  C3: 130.81, D3: 146.83, E3: 164.81, F3: 174.61, G3: 196.0, A3: 220.0, B3: 246.94,
  C4: 261.63, D4: 293.66, E4: 329.63, F4: 349.23, G4: 392.0, A4: 440.0, B4: 493.88,
  C5: 523.25, D5: 587.33, E5: 659.25, G5: 783.99, A5: 880.0,
};

/** Bucle de música: bajo, arpegio, melodía y hi-hat (tempo pinball). */
const MUSIC = Object.freeze({
  bpm: 132,
  bass: [NOTE.C2, NOTE.C2, NOTE.G2, NOTE.C2, NOTE.A2, NOTE.A2, NOTE.E2, NOTE.G2],
  arp: [NOTE.C4, NOTE.E4, NOTE.G4, NOTE.C5, NOTE.G4, NOTE.E4, NOTE.C4, NOTE.B3,
        NOTE.A3, NOTE.C4, NOTE.E4, NOTE.A4, NOTE.E4, NOTE.C4, NOTE.A3, NOTE.G3],
  lead: [NOTE.E5, null, NOTE.G5, null, NOTE.E5, null, NOTE.C5, null,
         NOTE.D5, null, NOTE.E5, null, null, null, null, null],
});

const LOOKAHEAD_S = 0.15; // cuánto se programa por adelantado
const SCHEDULER_MS = 40; // cada cuánto se revisa la cola
const GESTURES = ['pointerdown', 'pointerup', 'touchend', 'keydown', 'click'];

const MUSIC_PREF_KEY = 'vitroball-music';

/** Preferencia guardada del botón de música (por defecto, activada). */
function loadMusicPref() {
  try {
    return localStorage.getItem(MUSIC_PREF_KEY) !== 'off';
  } catch {
    return true;
  }
}

export class AudioManager {
  ctx = null;
  #master = null;
  #musicGain = null;
  #sfxGain = null;
  #noiseBuffer = null;
  #wantMusic = false; // el juego quiere música (menú, partida...)
  #musicEnabled = loadMusicPref(); // el jugador no la ha quitado con el botón
  #musicTimer = null;
  #nextStepTime = 0;
  #step = 0;
  #lastCollision = 0;
  #listening = false;
  #readyCallbacks = [];

  constructor() {
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) return; // navegador sin Web Audio: todas las llamadas son no-ops
    this.ctx = new Ctx({ latencyHint: 'interactive' });
    this.#master = this.ctx.createGain();
    this.#master.gain.value = 0.7;
    this.#master.connect(this.ctx.destination);
    this.#sfxGain = this.#bus(0.9);
    this.#musicGain = this.#bus(0.22);
    this.#noiseBuffer = this.#makeNoiseBuffer();

    this.ctx.addEventListener('statechange', () => this.#onStateChange());
    // Pestaña oculta: solo se pausa la música. El contexto NO se suspende a propósito:
    // un contexto suspendido sin gesto del usuario puede no volver a arrancar.
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) this.#stopScheduler();
      else {
        this.unlock(); // por si el navegador lo paró mientras estaba oculta
        this.#startScheduler();
      }
    });
    this.#onStateChange();
  }

  /** true si el navegador ya deja sonar el audio. */
  get ready() {
    return this.ctx?.state === 'running';
  }

  /**
   * Reanuda el audio. Debe llamarse DENTRO de un gesto del usuario (clic, tecla,
   * toque) para que el navegador lo permita. Llamarlo de más no tiene efecto.
   */
  unlock() {
    if (!this.ctx || this.ctx.state === 'running' || this.ctx.state === 'closed') return;
    this.ctx.resume().catch(() => {});
  }

  /** Llama a `callback` en cuanto el audio esté en marcha (al momento si ya lo está). */
  whenReady(callback) {
    if (this.ready) callback();
    else this.#readyCallbacks.push(callback);
  }

  // --------------------------------------------------------------------------
  // Música de fondo (loop arcade/pinball)
  // --------------------------------------------------------------------------

  /** Pide la música: suena ya o en cuanto el navegador deje reproducir audio. */
  playMusic() {
    this.#wantMusic = true;
    this.#startScheduler();
  }

  /** Alias de compatibilidad. */
  startMusic() {
    this.playMusic();
  }

  stopMusic() {
    this.#wantMusic = false;
    this.#stopScheduler();
  }

  /** Botón de música: la activa/desactiva y lo recuerda. Devuelve el estado final. */
  toggleMusic() {
    this.#musicEnabled = !this.#musicEnabled;
    try {
      localStorage.setItem(MUSIC_PREF_KEY, this.#musicEnabled ? 'on' : 'off');
    } catch {
      // Sin almacenamiento (modo privado): la preferencia dura solo esta sesión.
    }
    if (this.#musicEnabled) this.#startScheduler();
    else this.#stopScheduler();
    return this.#musicEnabled;
  }

  isMusicEnabled() {
    return this.#musicEnabled;
  }

  #startScheduler() {
    if (!this.#wantMusic || !this.#musicEnabled || !this.ready || this.#musicTimer || document.hidden) return;
    this.#step = 0;
    this.#nextStepTime = this.ctx.currentTime + 0.05;
    this.#scheduleMusic();
    this.#musicTimer = setInterval(() => this.#scheduleMusic(), SCHEDULER_MS);
  }

  #stopScheduler() {
    clearInterval(this.#musicTimer);
    this.#musicTimer = null;
  }

  /** Programa todas las corcheas que caen dentro del margen de antelación. */
  #scheduleMusic() {
    if (!this.ready) return;
    const stepDur = 60 / MUSIC.bpm / 2; // corcheas
    // Si el contexto estuvo parado, no intenta "recuperar" las notas perdidas.
    if (this.#nextStepTime < this.ctx.currentTime) this.#nextStepTime = this.ctx.currentTime + 0.02;
    while (this.#nextStepTime < this.ctx.currentTime + LOOKAHEAD_S) {
      const t = this.#nextStepTime;
      const s = this.#step;
      const dest = this.#musicGain;
      this.#tone({ freq: MUSIC.bass[s % MUSIC.bass.length], t, dur: stepDur * 0.85, type: 'square', gain: 0.18, dest, slide: 0.98 });
      this.#tone({ freq: MUSIC.arp[s % MUSIC.arp.length], t: t + 0.01, dur: stepDur * 0.6, type: 'triangle', gain: 0.07, dest });
      const lead = MUSIC.lead[s % MUSIC.lead.length];
      if (lead) this.#tone({ freq: lead, t, dur: stepDur * 1.8, type: 'sawtooth', gain: 0.035, dest, attack: 0.01 });
      if (s % 2 === 0) this.#noise({ t, dur: 0.03, gain: s % 4 === 0 ? 0.05 : 0.025, hp: 7000, dest });
      this.#step = (s + 1) % 16;
      this.#nextStepTime += stepDur;
    }
  }

  // --------------------------------------------------------------------------
  // SFX
  // --------------------------------------------------------------------------

  /** Choque de la bola. `strength` 0..1 (velocidad de impacto normalizada). */
  playCollision(strength = 1) {
    if (!this.ready) return;
    const now = this.ctx.currentTime;
    // Pequeño throttle para no saturar con varios contactos casi simultáneos.
    if (now - this.#lastCollision < 0.035) return;
    this.#lastCollision = now;
    const s = Math.max(0.15, Math.min(strength, 1));
    // "Clack" metálico: ruido corto + tono agudo descendente.
    this.#noise({ t: now, dur: 0.035 + s * 0.025, gain: 0.18 * s, hp: 1800, lp: 9000, dest: this.#sfxGain });
    this.#tone({ freq: 1800 + s * 1400, t: now, dur: 0.06, type: 'sine', gain: 0.12 * s, dest: this.#sfxGain, slide: 0.3 });
    this.#tone({ freq: 220 + s * 120, t: now, dur: 0.05, type: 'triangle', gain: 0.06 * s, dest: this.#sfxGain, slide: 0.5 });
  }

  playBumper() {
    if (!this.ready) return;
    const t = this.ctx.currentTime;
    this.#tone({ freq: 520, t, dur: 0.12, type: 'square', gain: 0.16, dest: this.#sfxGain, slide: 1.8 });
    this.#tone({ freq: 1040, t: t + 0.01, dur: 0.1, type: 'sine', gain: 0.12, dest: this.#sfxGain, slide: 0.6 });
    this.#noise({ t, dur: 0.05, gain: 0.12, hp: 2500, dest: this.#sfxGain });
  }

  playFlipper() {
    if (!this.ready) return;
    const t = this.ctx.currentTime;
    this.#noise({ t, dur: 0.04, gain: 0.12, hp: 900, lp: 5000, dest: this.#sfxGain });
    this.#tone({ freq: 160, t, dur: 0.05, type: 'triangle', gain: 0.12, dest: this.#sfxGain, slide: 0.5 });
  }

  playLaunch(power = 0.5) {
    if (!this.ready) return;
    const t = this.ctx.currentTime;
    const p = Math.max(0.2, Math.min(power, 1));
    this.#tone({ freq: 120, t, dur: 0.25, type: 'sawtooth', gain: 0.1 * p, dest: this.#sfxGain, slide: 3.5 });
    this.#tone({ freq: 240, t, dur: 0.18, type: 'square', gain: 0.05 * p, dest: this.#sfxGain, slide: 2.5 });
    this.#noise({ t, dur: 0.12, gain: 0.12 * p, hp: 600, lp: 4000, dest: this.#sfxGain });
  }

  playDrain() {
    if (!this.ready) return;
    const t = this.ctx.currentTime;
    this.#tone({ freq: 420, t, dur: 0.35, type: 'triangle', gain: 0.16, dest: this.#sfxGain, slide: 0.25 });
    this.#tone({ freq: 220, t: t + 0.05, dur: 0.35, type: 'sine', gain: 0.1, dest: this.#sfxGain, slide: 0.3 });
  }

  playBoost() {
    if (!this.ready) return;
    const t = this.ctx.currentTime;
    this.#tone({ freq: 260, t, dur: 0.22, type: 'sawtooth', gain: 0.1, dest: this.#sfxGain, slide: 2.8 });
    this.#noise({ t, dur: 0.15, gain: 0.08, hp: 1200, dest: this.#sfxGain });
  }

  playTeleport() {
    if (!this.ready) return;
    const t = this.ctx.currentTime;
    this.#tone({ freq: 300, t, dur: 0.25, type: 'sine', gain: 0.12, dest: this.#sfxGain, slide: 4 });
    this.#tone({ freq: 900, t: t + 0.04, dur: 0.18, type: 'sine', gain: 0.08, dest: this.#sfxGain, slide: 0.3 });
  }

  playMultiplier() {
    if (!this.ready) return;
    const t = this.ctx.currentTime;
    [NOTE.C5, NOTE.E5, NOTE.G5].forEach((f, i) => {
      this.#tone({ freq: f, t: t + i * 0.06, dur: 0.12, type: 'square', gain: 0.07, dest: this.#sfxGain });
    });
  }

  playGameOver() {
    if (!this.ready) return;
    const t = this.ctx.currentTime;
    [NOTE.A3, NOTE.F3, NOTE.D3, NOTE.A2].forEach((f, i) => {
      this.#tone({ freq: f, t: t + i * 0.18, dur: 0.28, type: 'triangle', gain: 0.1, dest: this.#sfxGain });
    });
  }

  playStart() {
    if (!this.ready) return;
    const t = this.ctx.currentTime;
    [NOTE.C4, NOTE.E4, NOTE.G4, NOTE.C5].forEach((f, i) => {
      this.#tone({ freq: f, t: t + i * 0.07, dur: 0.12, type: 'square', gain: 0.06, dest: this.#sfxGain });
    });
  }

  /** Pantalla de carga: las naves cruzan la pantalla (silbido que sube y se acerca). */
  playShipsFlyby(duration = 4) {
    if (!this.ready) return;
    const t = this.ctx.currentTime;
    const src = this.ctx.createBufferSource();
    src.buffer = this.#noiseBuffer;
    src.loop = true;
    const filter = this.ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.Q.value = 2.5;
    filter.frequency.setValueAtTime(300, t);
    filter.frequency.exponentialRampToValueAtTime(2600, t + duration);
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(0.22, t + duration * 0.85);
    g.gain.exponentialRampToValueAtTime(0.0001, t + duration + 0.25);
    src.connect(filter).connect(g).connect(this.#sfxGain);
    src.start(t);
    src.stop(t + duration + 0.3);
    // Zumbido grave de los motores.
    this.#tone({ freq: 70, t, dur: duration, type: 'sawtooth', gain: 0.05, dest: this.#sfxGain, attack: 0.6, slide: 1.6 });
  }

  /** Pantalla de carga: el título estalla. */
  playExplosion() {
    if (!this.ready) return;
    const t = this.ctx.currentTime;
    this.#noise({ t, dur: 1.1, gain: 0.45, lp: 1800, dest: this.#sfxGain });
    this.#noise({ t, dur: 0.25, gain: 0.25, hp: 2500, dest: this.#sfxGain });
    this.#tone({ freq: 140, t, dur: 0.9, type: 'sine', gain: 0.35, dest: this.#sfxGain, attack: 0.004, slide: 0.25 });
  }

  // --------------------------------------------------------------------------
  // Internos
  // --------------------------------------------------------------------------

  #bus(volume) {
    const gain = this.ctx.createGain();
    gain.gain.value = volume;
    gain.connect(this.#master);
    return gain;
  }

  /** Escucha gestos del usuario hasta que el audio esté en marcha. */
  #listenForGesture() {
    if (this.#listening) return;
    this.#listening = true;
    for (const type of GESTURES) window.addEventListener(type, this.#onGesture, { capture: true, passive: true });
  }

  #onGesture = () => this.unlock();

  #onStateChange() {
    if (this.ctx.state !== 'running') {
      // Parado (sin gesto todavía, o el sistema lo interrumpió): el siguiente gesto lo reanuda.
      this.#stopScheduler();
      if (this.ctx.state !== 'closed') this.#listenForGesture();
      return;
    }
    if (this.#listening) {
      this.#listening = false;
      for (const type of GESTURES) window.removeEventListener(type, this.#onGesture, { capture: true });
    }
    for (const callback of this.#readyCallbacks.splice(0)) callback();
    this.#startScheduler();
  }

  #tone({ freq, t, dur, type = 'sine', gain = 0.1, dest, attack = 0.005, slide = 1 }) {
    if (!freq) return;
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, t);
    if (slide !== 1) osc.frequency.exponentialRampToValueAtTime(Math.max(40, freq * slide), t + dur);
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(gain, t + attack);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    osc.connect(g).connect(dest);
    osc.start(t);
    osc.stop(t + dur + 0.02);
  }

  #noise({ t, dur, gain = 0.1, hp, lp, dest }) {
    const src = this.ctx.createBufferSource();
    src.buffer = this.#noiseBuffer;
    let node = src;
    if (hp) {
      const f = this.ctx.createBiquadFilter();
      f.type = 'highpass';
      f.frequency.value = hp;
      node = node.connect(f);
    }
    if (lp) {
      const f = this.ctx.createBiquadFilter();
      f.type = 'lowpass';
      f.frequency.value = lp;
      node = node.connect(f);
    }
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(gain, t);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    node.connect(g).connect(dest);
    src.start(t);
    src.stop(t + dur + 0.02);
  }

  #makeNoiseBuffer() {
    const size = Math.floor(this.ctx.sampleRate * 1.2); // 1,2 s: cubre también la explosión
    const buffer = this.ctx.createBuffer(1, size, this.ctx.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < size; i++) data[i] = Math.random() * 2 - 1;
    return buffer;
  }
}
