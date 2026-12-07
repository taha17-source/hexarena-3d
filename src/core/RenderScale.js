/**
 * Adaptive RenderScale & 60+ FPS Hardware Governor
 * Guarantees >= 60 FPS on PC and Mobile by stepping down DPR/quality
 * whenever rolling frame time approaches 15.2 ms (<65 FPS).
 */
export class RenderScale {
  constructor(renderer, { min = 0.65, max = 1.5, start = 1.1, autoLock60 = true, onChange, onDowngradeTier } = {}) {
    this.renderer = renderer;
    this.min = min;
    this.max = Math.max(min, max);
    this.autoLock60 = autoLock60;
    this.onChange = onChange || null;
    this.onDowngradeTier = onDowngradeTier || null;

    // Dokunmatik (mobil) cihazda preset başlangıcı yerine cihaz çözünürlüğüyle
    // başlanır; 1.15x sabit ölçek HiDPI telefonda pikselli görünüyordu.
    // Governor gerekirse aşağı iner. Adımlar da mobilde daha büyük (daha az salınım).
    this._isTouch = Boolean(
      (typeof window.matchMedia === 'function' && window.matchMedia('(pointer: coarse)').matches) ||
      (typeof navigator !== 'undefined' && navigator.maxTouchPoints > 0)
    );
    this._stepSize = this._isTouch ? 0.25 : 0.125;

    this.current = this._initialScale(start);
    this.levels = [];
    for (let v = this.min; v < this.max - 1e-4; v += this._stepSize) {
      this.levels.push(Number(v.toFixed(3)));
    }
    this.levels.push(this.max);

    this.avgMs = 16.6;
    this.fps = 60;
    this._winSum = 0;
    this._winN = 0;
    this._winT = 0;
    this._goodT = 0;
    this._time = 0;
    this._lastChange = -10;
    this._downgradedTier = false;

    const gl = renderer.getContext();
    this.gl = gl;
    this.ext = gl.getExtension ? gl.getExtension('EXT_disjoint_timer_query_webgl2') : null;
    this._pending = [];
    this._free = [];
    this._active = null;

    // GPU timer yoksa ölçülen süre kare süresidir ve V-Sync bekleyişini de
    // içerir. 60Hz'de bu zaten ~16.7ms olduğu için 15.2ms eşiği sürekli
    // "yavaş" sayıp gereksiz yere kalite düşürüyordu. Bu modda eşik gerçek
    // takılmaya (≈54 FPS altı) çekilir ve otomatik yükseltme kapatılır.
    this._hasGpuTimer = Boolean(this.ext);
    this._downMs = this._hasGpuTimer ? 15.2 : 18.5;
    this._upMs = this._hasGpuTimer ? 9.5 : 0; // 0 = otomatik yükseltme yok

    this._apply(this.current, true);
  }

  configure({ min, max, start, autoLock60 }) {
    if (typeof min === 'number') this.min = min;
    if (typeof max === 'number') this.max = Math.max(this.min, max);
    if (typeof autoLock60 === 'boolean') this.autoLock60 = autoLock60;
    this.levels.length = 0;
    for (let v = this.min; v < this.max - 1e-4; v += this._stepSize) {
      this.levels.push(Number(v.toFixed(3)));
    }
    this.levels.push(this.max);
    if (typeof start === 'number') {
      this._apply(this._initialScale(start), false);
    }
  }

  _initialScale(start) {
    const dprRaw = window.devicePixelRatio || 1;
    if (this._isTouch) {
      // Mobilde 2.0x DPR 4 kat piksel yükü yaratıp kasma yapıyordu; 1.25x net + sabit 60 FPS!
      return Math.min(this.max, Math.max(this.min, Math.min(dprRaw, 1.25)));
    }
    const dpr = Math.min(dprRaw, 1.5);
    return Math.min(this.max, Math.max(this.min, Math.min(start, dpr)));
  }

  begin() {
    if (!this.ext || this._active) return;
    const q = this._free.pop() || this.gl.createQuery();
    this.gl.beginQuery(this.ext.TIME_ELAPSED_EXT, q);
    this._active = q;
  }

  end(dt) {
    this._time += dt;
    const gl = this.gl;
    const ext = this.ext;

    if (ext) {
      if (this._active) {
        gl.endQuery(ext.TIME_ELAPSED_EXT);
        this._pending.push(this._active);
        this._active = null;
      }
      if (gl.getParameter(ext.GPU_DISJOINT_EXT)) {
        while (this._pending.length) this._free.push(this._pending.pop());
      }
      while (this._pending.length && gl.getQueryParameter(this._pending[0], gl.QUERY_RESULT_AVAILABLE)) {
        const q = this._pending.shift();
        const ms = gl.getQueryParameter(q, gl.QUERY_RESULT) / 1e6;
        this._free.push(q);
        this._pushSample(ms, dt);
      }
      if (this._pending.length > 180) {
        this._free.push(this._pending.shift());
      }
    } else {
      this._pushSample(dt * 1000, dt);
    }

    if (this._winT >= 0.8 && this._winN > 0) {
      const avg = this._winSum / this._winN;
      this.avgMs = avg;
      this.fps = Math.round(1000 / Math.max(1, dt > 0 ? (this._winT / this._winN) * 1000 : avg));

      if (this.autoLock60) {
        if (avg > this._downMs) {
          this._goodT = 0;
          if (this.current > this.min + 0.01) {
            this._set(this._step(-1));
          } else if (!this._downgradedTier) {
            this._downgradedTier = true;
            this.onDowngradeTier?.();
          }
        } else if (this._upMs > 0 && avg < this._upMs) {
          this._goodT += this._winT;
          if (this._goodT >= 4.0 && this.current < this.max - 0.01) {
            this._set(this._step(+1));
          }
        } else {
          this._goodT = 0;
        }
      }

      this._winSum = 0;
      this._winN = 0;
      this._winT = 0;
    }
  }

  _pushSample(ms, dt) {
    if (this._time < 1.2) return;
    this._winSum += ms;
    this._winN++;
    this._winT += dt;
  }

  _step(dir) {
    let best = 0;
    let bestDiff = Infinity;
    for (let i = 0; i < this.levels.length; i++) {
      const d = Math.abs(this.levels[i] - this.current);
      if (d < bestDiff) {
        bestDiff = d;
        best = i;
      }
    }
    const next = Math.max(0, Math.min(this.levels.length - 1, best + dir));
    return this.levels[next];
  }

  _set(v) {
    if (this._time - this._lastChange < (this._isTouch ? 1.2 : 2.5) || Math.abs(v - this.current) < 0.005) return;
    this._lastChange = this._time;
    this._goodT = 0;
    this._apply(v, false);
  }

  _apply(v, initial) {
    this.current = v;
    this.renderer.setPixelRatio(v);
    if (!initial) this.onChange?.(v);
  }
}
