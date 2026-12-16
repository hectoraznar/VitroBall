/**
 * src/js/audioManager.js
 * ---------------------------------------------------------------------------
 * Sonidos sintetizados con Web Audio API (sin archivos externos).
 * Estilo pinball/arcade: golpes metálicos, bumpers, lanzador y música de fondo.
 *
 * El AudioContext se crea/reanuda en la primera interacción del usuario
 * (requisito de los navegadores). Hasta entonces las llamadas son no-ops.
 * ---------------------------------------------------------------------------
 */

const NOTE = {
  C2: 65.41, D2: 73.42, E2: 82.41, G2: 98.0, A2: 110.0,
  C3: 130.81, D3: 146.83, E3: 164.81, F3: 174.61, G3: 196.0, A3: 220.0, B3: 246.94,
  C4: 261.63, D4: 293.66, E4: 329.63, F4: 349.23, G4: 392.0, A4: 440.0, B4: 493.88,
  C5: 523.25, D5: 587.33, E5: 659.25, G5: 783.99, A5: 880.0,
};

export class AudioManager {
  constructor() {
    this.ctx = null;
    this.master = null;
    this.musicGain = null;
    this.sfxGain = null;
    this.enabled = true;
    this.musicEnabled = this.#loadMusicPref(); // preferencia del usuario (botón música)
    this._musicOn = false;
    this._musicTimer = null;
    this._step = 0;
    this._noiseBuffer = null;
    this._lastCollision = 0;
  }

  /** Llamar desde un gesto del usuario (click/tecla/touch). */
  unlock() {
    if (!this.enabled) return;
    if (!this.ctx) {
      const Ctx = window.AudioContext || window.webkitAudioContext;
      if (!Ctx) return;
      this.ctx = new Ctx();
      this.master = this.ctx.createGain();
      this.master.gain.value = 0.7;
      this.master.connect(this.ctx.destination);

      this.sfxGain = this.ctx.createGain();
      this.sfxGain.gain.value = 0.9;
      this.sfxGain.connect(this.master);

      this.musicGain = this.ctx.createGain();
      this.musicGain.gain.value = 0.22;
      this.musicGain.connect(this.master);

      this._noiseBuffer = this.#makeNoiseBuffer();

      // Si el contexto pasa a "running" en cualquier momento (p. ej. al desbloquearlo
      // el navegador tras un gesto), arranca la música automáticamente.
      this.ctx.onstatechange = () => {
        if (this.ctx?.state === 'running' && this.musicEnabled && !this._musicOn) this.startMusic();
      };
    }
    if (this.ctx.state === 'suspended') {
      this.ctx.resume().then(() => { if (this.musicEnabled && !this._musicOn) this.startMusic(); }).catch(() => {});
    } else if (this.musicEnabled && !this._musicOn) {
      this.startMusic();
    }
  }

  get ready() {
    return !!this.ctx && this.ctx.state === 'running';
  }

  // --------------------------------------------------------------------------
  // Música de fondo (loop arcade/pinball)
  // --------------------------------------------------------------------------

  startMusic() {
    if (!this.musicEnabled) return;
    if (!this.ctx) this.unlock();
    if (!this.ready || this._musicOn) return;
    this._musicOn = true;
    this._step = 0;
    // Cama de bajo + arpegio sintetizado, tempo pinball.
    const bpm = 132;
    const stepDur = 60 / bpm / 2; // corcheas
    const bass = [NOTE.C2, NOTE.C2, NOTE.G2, NOTE.C2, NOTE.A2, NOTE.A2, NOTE.E2, NOTE.G2];
    const arp = [NOTE.C4, NOTE.E4, NOTE.G4, NOTE.C5, NOTE.G4, NOTE.E4, NOTE.C4, NOTE.B3,
                 NOTE.A3, NOTE.C4, NOTE.E4, NOTE.A4, NOTE.E4, NOTE.C4, NOTE.A3, NOTE.G3];
    const lead = [NOTE.E5, null, NOTE.G5, null, NOTE.E5, null, NOTE.C5, null,
                  NOTE.D5, null, NOTE.E5, null, null, null, null, null];

    const schedule = () => {
      if (!this._musicOn || !this.ready) return;
      const t = this.ctx.currentTime;
      const s = this._step;
      // Bajo (pulso)
      this.#tone({ freq: bass[s % bass.length], t, dur: stepDur * 0.85, type: 'square', gain: 0.18, dest: this.musicGain, slide: 0.98 });
      // Arpegio brillante
      const a = arp[s % arp.length];
      this.#tone({ freq: a, t: t + 0.01, dur: stepDur * 0.6, type: 'triangle', gain: 0.07, dest: this.musicGain });
      // Lead cada 16 pasos
      const l = lead[s % lead.length];
      if (l) this.#tone({ freq: l, t, dur: stepDur * 1.8, type: 'sawtooth', gain: 0.035, dest: this.musicGain, attack: 0.01, release: 0.12 });
      // Hi-hat suave en negras
      if (s % 2 === 0) this.#noise({ t, dur: 0.03, gain: s % 4 === 0 ? 0.05 : 0.025, hp: 7000, dest: this.musicGain });
      this._step = (s + 1) % 16;
    };

    schedule();
    this._musicTimer = setInterval(schedule, stepDur * 1000);
  }

  stopMusic() {
    this._musicOn = false;
    if (this._musicTimer) {
      clearInterval(this._musicTimer);
      this._musicTimer = null;
    }
  }

  /** Activa/desactiva la música. Devuelve el estado final (true = sonando). */
  toggleMusic() {
    this.musicEnabled = !this.musicEnabled;
    try { localStorage.setItem('vitroball-music', this.musicEnabled ? 'on' : 'off'); } catch {}
    if (this.musicEnabled) this.startMusic();
    else this.stopMusic();
    return this.musicEnabled;
  }

  isMusicEnabled() {
    return this.musicEnabled;
  }

  #loadMusicPref() {
    try {
      const v = localStorage.getItem('vitroball-music');
      if (v === 'off') return false;
      if (v === 'on') return true;
    } catch {}
    return true; // por defecto: música activada
  }

  // --------------------------------------------------------------------------
  // SFX
  // --------------------------------------------------------------------------

  /** Choque genérico de la bola contra cualquier cosa. */
  playCollision(strength = 1) {
    if (!this.ready) return;
    const now = this.ctx.currentTime;
    // Pequeño throttle para no saturar en contactos continuos (bola rodando).
    if (now - this._lastCollision < 0.035) return;
    this._lastCollision = now;
    const s = Math.max(0.15, Math.min(strength, 1));
    // "Clack" metálico: ruido corto + tono agudo descendente.
    this.#noise({ t: now, dur: 0.035 + s * 0.025, gain: 0.18 * s, hp: 1800, lp: 9000, dest: this.sfxGain });
    this.#tone({ freq: 1800 + s * 1400, t: now, dur: 0.06, type: 'sine', gain: 0.12 * s, dest: this.sfxGain, slide: 0.3 });
    this.#tone({ freq: 220 + s * 120, t: now, dur: 0.05, type: 'triangle', gain: 0.06 * s, dest: this.sfxGain, slide: 0.5 });
  }

  playBumper() {
    if (!this.ready) return;
    const t = this.ctx.currentTime;
    this.#tone({ freq: 520, t, dur: 0.12, type: 'square', gain: 0.16, dest: this.sfxGain, slide: 1.8 });
    this.#tone({ freq: 1040, t: t + 0.01, dur: 0.1, type: 'sine', gain: 0.12, dest: this.sfxGain, slide: 0.6 });
    this.#noise({ t, dur: 0.05, gain: 0.12, hp: 2500, dest: this.sfxGain });
  }

  playFlipper() {
    if (!this.ready) return;
    const t = this.ctx.currentTime;
    this.#noise({ t, dur: 0.04, gain: 0.12, hp: 900, lp: 5000, dest: this.sfxGain });
    this.#tone({ freq: 160, t, dur: 0.05, type: 'triangle', gain: 0.12, dest: this.sfxGain, slide: 0.5 });
  }

  playLaunch(power = 0.5) {
    if (!this.ready) return;
    const t = this.ctx.currentTime;
    const p = Math.max(0.2, Math.min(power, 1));
    this.#tone({ freq: 120, t, dur: 0.25, type: 'sawtooth', gain: 0.1 * p, dest: this.sfxGain, slide: 3.5 });
    this.#tone({ freq: 240, t, dur: 0.18, type: 'square', gain: 0.05 * p, dest: this.sfxGain, slide: 2.5 });
    this.#noise({ t, dur: 0.12, gain: 0.12 * p, hp: 600, lp: 4000, dest: this.sfxGain });
  }

  playDrain() {
    if (!this.ready) return;
    const t = this.ctx.currentTime;
    this.#tone({ freq: 420, t, dur: 0.35, type: 'triangle', gain: 0.16, dest: this.sfxGain, slide: 0.25 });
    this.#tone({ freq: 220, t: t + 0.05, dur: 0.35, type: 'sine', gain: 0.1, dest: this.sfxGain, slide: 0.3 });
  }

  playBoost() {
    if (!this.ready) return;
    const t = this.ctx.currentTime;
    this.#tone({ freq: 260, t, dur: 0.22, type: 'sawtooth', gain: 0.1, dest: this.sfxGain, slide: 2.8 });
    this.#noise({ t, dur: 0.15, gain: 0.08, hp: 1200, dest: this.sfxGain });
  }

  playTeleport() {
    if (!this.ready) return;
    const t = this.ctx.currentTime;
    this.#tone({ freq: 300, t, dur: 0.25, type: 'sine', gain: 0.12, dest: this.sfxGain, slide: 4 });
    this.#tone({ freq: 900, t: t + 0.04, dur: 0.18, type: 'sine', gain: 0.08, dest: this.sfxGain, slide: 0.3 });
  }

  playMultiplier() {
    if (!this.ready) return;
    const t = this.ctx.currentTime;
    [NOTE.C5, NOTE.E5, NOTE.G5].forEach((f, i) => {
      this.#tone({ freq: f, t: t + i * 0.06, dur: 0.12, type: 'square', gain: 0.07, dest: this.sfxGain });
    });
  }

  playGameOver() {
    if (!this.ready) return;
    const t = this.ctx.currentTime;
    [NOTE.A3, NOTE.F3, NOTE.D3, NOTE.A2].forEach((f, i) => {
      this.#tone({ freq: f, t: t + i * 0.18, dur: 0.28, type: 'triangle', gain: 0.1, dest: this.sfxGain });
    });
  }

  playStart() {
    if (!this.ready) return;
    const t = this.ctx.currentTime;
    [NOTE.C4, NOTE.E4, NOTE.G4, NOTE.C5].forEach((f, i) => {
      this.#tone({ freq: f, t: t + i * 0.07, dur: 0.12, type: 'square', gain: 0.06, dest: this.sfxGain });
    });
  }

  // --------------------------------------------------------------------------
  // Internos
  // --------------------------------------------------------------------------

  #tone({ freq, t, dur, type = 'sine', gain = 0.1, dest, attack = 0.005, release = 0.08, slide = 1 }) {
    if (!freq || !this.ctx) return;
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, t);
    if (slide !== 1) osc.frequency.exponentialRampToValueAtTime(Math.max(40, freq * slide), t + dur);
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(gain, t + attack);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    osc.connect(g);
    g.connect(dest);
    osc.start(t);
    osc.stop(t + dur + 0.02);
  }

  #noise({ t, dur, gain = 0.1, hp, lp, dest }) {
    if (!this.ctx || !this._noiseBuffer) return;
    const src = this.ctx.createBufferSource();
    src.buffer = this._noiseBuffer;
    let node = src;
    if (hp) {
      const f = this.ctx.createBiquadFilter();
      f.type = 'highpass';
      f.frequency.value = hp;
      node.connect(f);
      node = f;
    }
    if (lp) {
      const f = this.ctx.createBiquadFilter();
      f.type = 'lowpass';
      f.frequency.value = lp;
      node.connect(f);
      node = f;
    }
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(gain, t);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    node.connect(g);
    g.connect(dest);
    src.start(t);
    src.stop(t + dur + 0.02);
  }

  #makeNoiseBuffer() {
    const size = this.ctx.sampleRate * 0.5;
    const buffer = this.ctx.createBuffer(1, size, this.ctx.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < size; i++) data[i] = Math.random() * 2 - 1;
    return buffer;
  }
}

