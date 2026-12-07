import { PHYSICS } from '../core/Constants.js';
import { unlockAudio } from './Sfx.js';

function isEditableTarget(target) {
  if (!target) return false;
  const tag = target.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable;
}

function haptic(ms = 12) {
  try {
    if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
      navigator.vibrate(ms);
    }
  } catch {
    // ignore
  }
}

/**
 * Unified Ergonomic WASD + Mouse/Keyboard & Mobile eFootball Classic Touch Controls.
 *
 * PC (only one ergonomic layout — no arrow-key movement, no player switching):
 *   W/A/S/D   Move
 *   Shift     Sprint (Depar)
 *   LMB/Space Power Shot (Attack) / Sliding Tackle (Defense)
 *   Q         Finesse Curl Shot (Plase)
 *   F / MMB   Chip Shot / Lofted Pass
 *   RMB / K   Ground Pass / Pressure-Tackle (hold = Baskı)
 *   E         Through Ball / Teammate Press
 *   C / V     Camera
 *
 * Mobile (#mobileControls):
 *   Attack  = ŞUT (swipe down=Plase, swipe up=Aşırtma, swipe right=güç), PLASE, PAS (swipe up=Yüksek), ARA PAS, DEPAR
 *   Defense = MÜDAHALE (Kayma), BASKI, PRES, DEPAR
 */
export class Controls {
  constructor({
    canvas,
    mobileRoot = null,
    touchMode = 'auto',
    onCameraToggle = null,
    onSettingsToggle = null,
    aimProjector = null,
  } = {}) {
    this.canvas = canvas || document.getElementById('game');
    this.mobileRoot = mobileRoot || document.getElementById('mobileControls');
    this.touchMode = touchMode || 'auto';
    this.onCameraToggle = onCameraToggle;
    this.onSettingsToggle = onSettingsToggle;
    this.aimProjector = aimProjector;

    this.enabled = false;
    this.possessionMode = 'attack'; // 'attack' | 'defense'
    this._isTouchDevice = this._detectTouchDevice();
    this._touchVisible = false;

    this.state = {
      moveX: 0,
      moveZ: 0,
      aimX: 1,
      aimZ: 0,
      hasAim: false,
      shootHeld: false,
      shootJustPressed: false,
      shootJustReleased: false,
      kickCharge: 0,
      passPressed: false,
      pressHeld: false,
      throughPressed: false,
      loftPressed: false,
      chipPressed: false,
      skillPressed: false,
      powerPressed: false,
      loftThroughPressed: false,
      divePressed: false,
      diveUp: false,
      diveDir: 0, // -1 = sola uç, +1 = sağa uç, 0 = topa akıllı uçuş
      diveAimed: false, // true = joystick yönüyle bilinçli köşe/yükseklik seçildi
      rawStickX: 0, // ham ekran-uzayı joystick X (-1 sol .. +1 sağ)
      rawStickY: 0, // ham ekran-uzayı joystick Y (-1 yukarı .. +1 aşağı)
      finesseHeld: false,
      finesseJustPressed: false,
      finesseJustReleased: false,
      sprintHeld: false,
    };

    this._keys = new Set();
    this._kbShootHeld = false;
    this._kbPressHeld = false;
    this._kbChipHeld = false;
    this._kbFinesseHeld = false;
    this._kbSprintHeld = false;

    this._mouseShootHeld = false;
    this._mousePressHeld = false;
    this._mouseNdcX = 0;
    this._mouseNdcY = 0;
    this._mouseActive = false;

    // Touch floating stick
    this._stickPointerId = null;
    this._lastStickTapMs = 0;
    this._gkMode = false;
    this._stickOriginX = 0;
    this._stickOriginY = 0;
    this._touchMoveX = 0;
    this._touchMoveZ = 0;

    // Touch PES buttons
    this._shootPointerId = null;
    this._shootStartX = 0;
    this._shootStartY = 0;
    this._shootSwiped = false;
    this._shootWasGkDive = false;
    this._touchShootHeld = false;

    this._passPointerId = null;
    this._passStartY = 0;
    this._passSwipedUp = false;
    this._touchPressHeld = false;

    this._finessePointerId = null;
    this._touchFinesseHeld = false;

    this._throughPointerId = null;
    this._throughStartY = 0;
    this._throughSwiped = false;
    this._throughWasGkLoft = false;
    this._sprintPointerId = null;
    this._touchSprintHeld = false;

    this._lastDirX = 1;
    this._lastDirZ = 0;

    this._dom = this._queryMobileDom();
    this._bindEvents();
    this._syncTouchVisibility();
    this._syncPossessionLabels();
  }

  _queryMobileDom() {
    const root = this.mobileRoot;
    if (!root) return {};
    return {
      leftZone: root.querySelector('#mcLeftZone'),
      stick: root.querySelector('#mcStick'),
      knob: root.querySelector('#mcKnob'),
      btnShoot: root.querySelector('#btnTouchShoot'),
      btnPass: root.querySelector('#btnTouchPass'),
      btnThrough: root.querySelector('#btnTouchThrough'),
      btnSprint: root.querySelector('#btnTouchSprint'),
      btnCam: root.querySelector('#btnTouchCam'),
      btnSettings: root.querySelector('#btnTouchSettings'),
    };
  }

  _detectTouchDevice() {
    if (typeof window === 'undefined') return false;
    const coarse = window.matchMedia && window.matchMedia('(pointer: coarse)').matches;
    const points = typeof navigator !== 'undefined' ? (navigator.maxTouchPoints || 0) : 0;
    return Boolean(coarse || points > 0 || 'ontouchstart' in window);
  }

  setEnabled(enabled) {
    const next = Boolean(enabled);
    if (this.enabled === next) return;
    this.enabled = next;
    if (!next) this.reset();
    this._syncTouchVisibility();
  }

  setFkAimMode(on) {
    this._fkAimMode = Boolean(on);
    this.mobileRoot?.classList.toggle('fk-aiming', this._fkAimMode);
    if (this._fkAimMode) this.reset();
  }

  setGKMode(on) {
    this._gkMode = Boolean(on);
    this.mobileRoot?.classList.toggle('mode-gk', this._gkMode);
    this._syncPossessionLabels();
  }

  setTouchMode(mode) {
    if (mode === 'on' || mode === 'off' || mode === 'auto') {
      this.touchMode = mode;
      this._syncTouchVisibility();
    }
  }

  setPossessionMode(mode) {
    const next = mode === 'defense' ? 'defense' : 'attack';
    if (this.possessionMode === next) return;
    this.possessionMode = next;
    this._syncPossessionLabels();
  }

  setAimProjector(fn) {
    this.aimProjector = typeof fn === 'function' ? fn : null;
  }

  _syncTouchVisibility() {
    if (!this.mobileRoot) return;
    // Oyun yalnızca mobil düzendedir: maçta dokunmatik arayüz her zaman görünür.
    const shouldShow = this.enabled;
    if (this._touchVisible === shouldShow) return;
    this._touchVisible = shouldShow;
    this.mobileRoot.classList.toggle('hidden', !shouldShow);
    this.mobileRoot.setAttribute('aria-hidden', shouldShow ? 'false' : 'true');
    document.body.classList.toggle('touch-active', shouldShow);
  }

  _syncPossessionLabels() {
    const d = this._dom;
    if (!d.btnShoot) return;
    const isDef = this.possessionMode === 'defense';
    this.mobileRoot?.classList.toggle('mode-defense', isDef);

    const setBtn = (btn, icon, lbl) => {
      if (!btn) return;
      const ic = btn.querySelector('.mc-icon');
      const lb = btn.querySelector('.mc-lbl');
      if (ic) ic.textContent = icon;
      if (lb) lb.textContent = lbl;
    };

    if (this._gkMode) {
      if (isDef) {
        // 8 yönlü joystick nişanlı 1. şahıs kaleci kontrolleri: ATLA · TUT · DEPAR
        setBtn(d.btnShoot, '🧤', 'ATLA');
        setBtn(d.btnPass, '🛡️', 'TUT');
        setBtn(d.btnSprint, '🏃', 'DEPAR');
        d.btnShoot?.classList.remove('hidden');
        d.btnPass?.classList.remove('hidden');
        d.btnThrough?.classList.add('hidden');
      } else {
        // Kaleci topu yakaladığında dağıtım tuşları
        setBtn(d.btnShoot, '🚀', 'DEGAJ');
        setBtn(d.btnPass, '🎯', 'PAS');
        setBtn(d.btnThrough, '🎈', 'UZUN PAS');
        setBtn(d.btnSprint, '🏃', 'DEPAR');
        d.btnShoot?.classList.remove('hidden');
        d.btnPass?.classList.remove('hidden');
        d.btnThrough?.classList.remove('hidden');
      }
      return;
    }

    if (isDef) {
      // Defense: BASKI = normal press/müdahale; KAYMA = ayrı düşüren/faullü kayma tuşu.
      setBtn(d.btnShoot, '🦶', 'KAYMA');
      setBtn(d.btnPass, '🛡️', 'BASKI');
      setBtn(d.btnSprint, '🏃', 'DEPAR');
      d.btnShoot?.classList.remove('hidden');
      d.btnThrough?.classList.add('hidden');
    } else {
      // Attack: ŞUT (swipe down=Plase, swipe up=Aşırtma, swipe right=güç), PLASE, PAS (swipe up=Yüksek), ARA PAS, DEPAR
      setBtn(d.btnShoot, '⚽', 'ŞUT');
      setBtn(d.btnPass, '🎯', 'PAS');
      setBtn(d.btnThrough, '⚡', 'ARA PAS');
      setBtn(d.btnSprint, '🏃', 'DEPAR');
      d.btnShoot?.classList.remove('hidden');
      d.btnThrough?.classList.remove('hidden');
    }
  }

  reset() {
    this._keys.clear();
    this._kbShootHeld = false;
    this._kbPressHeld = false;
    this._kbChipHeld = false;
    this._kbFinesseHeld = false;
    this._kbSprintHeld = false;
    this._mouseShootHeld = false;
    this._mousePressHeld = false;

    this._stickPointerId = null;
    this._touchMoveX = 0;
    this._touchMoveZ = 0;
    this._shootPointerId = null;
    this._shootWasGkDive = false;
    this._touchShootHeld = false;
    this._passPointerId = null;
    this._touchPressHeld = false;
    this._finessePointerId = null;
    this._touchFinesseHeld = false;
    this._throughPointerId = null;
    this._throughStartY = 0;
    this._throughSwiped = false;
    this._throughWasGkLoft = false;
    this._sprintPointerId = null;
    this._touchSprintHeld = false;

    this.state.moveX = 0;
    this.state.moveZ = 0;
    this.state.rawStickX = 0;
    this.state.rawStickY = 0;
    this.state.shootHeld = false;
    this.state.shootJustPressed = false;
    this.state.shootJustReleased = false;
    this.state.kickCharge = 0;
    this.state.passPressed = false;
    this.state.pressHeld = false;
    this.state.throughPressed = false;
    this.state.loftPressed = false;
    this.state.chipPressed = false;
    this.state.skillPressed = false;
    this.state.powerPressed = false;
    this.state.loftThroughPressed = false;
    this.state.divePressed = false;
    this.state.diveUp = false;
    this.state.diveDir = 0;
    this.state.diveAimed = false;
    this.state.finesseHeld = false;
    this.state.finesseJustPressed = false;
    this.state.finesseJustReleased = false;
    this.state.sprintHeld = false;

    this._hideStick();
    this._dom.btnShoot?.classList.remove('active');
    this._dom.btnPass?.classList.remove('active');
    this._dom.btnThrough?.classList.remove('active');
    this._dom.btnSprint?.classList.remove('active');
  }

  _bindEvents() {
    this._onKeyDown = (ev) => {
      if (isEditableTarget(ev.target)) return;
      const code = ev.code;

      if (!this.enabled) return;

      if (code === 'Escape') {
        ev.preventDefault();
        this.onSettingsToggle?.();
        return;
      }

      // PC kontrolleri kaldırıldı: oyun yalnızca dokunmatiktir.
      return;

      if (code === 'KeyC' || code === 'KeyV') {
        if (!ev.repeat) this.onCameraToggle?.();
        return;
      }

      if (code === 'Space') ev.preventDefault();

      unlockAudio();
      this._keys.add(code);

      // Ergonomic WASD + Mouse/Keyboard only (no arrows, no player switching)
      if (code === 'Space' && !this._kbShootHeld) {
        this._kbShootHeld = true;
        this.state.shootJustPressed = true;
      }
      if (code === 'KeyK' && !ev.repeat) {
        this._kbPressHeld = true;
        this.state.passPressed = true;
      }
      if (code === 'KeyE' && !ev.repeat) {
        this.state.throughPressed = true;
      }
      if (code === 'KeyF' && !ev.repeat) {
        this._kbChipHeld = true;
        this.state.chipPressed = true;
        this.state.loftPressed = true;
      }
      if (code === 'KeyQ' && !this._kbFinesseHeld) {
        this._kbFinesseHeld = true;
        this.state.finesseHeld = true;
        this.state.finesseJustPressed = true;
      }
    };

    this._onKeyUp = (ev) => {
      const code = ev.code;
      this._keys.delete(code);

      if (code === 'Space' && this._kbShootHeld) {
        if (!this._keys.has('Space')) {
          this._kbShootHeld = false;
          if (!this._mouseShootHeld && !this._touchShootHeld) {
            this.state.shootJustReleased = true;
          }
        }
      }
      if (code === 'KeyK') {
        this._kbPressHeld = false;
      }
      if (code === 'KeyF') {
        this._kbChipHeld = false;
      }
      if (code === 'KeyQ' && this._kbFinesseHeld) {
        this._kbFinesseHeld = false;
        this.state.finesseHeld = false;
        this.state.finesseJustReleased = true;
      }
    };

    this._onPointerMove = (ev) => {
      return; // PC fare nişanı kaldırıldı (nişan = çubuk yönü)
      const rect = this.canvas.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;
      this._mouseNdcX = ((ev.clientX - rect.left) / rect.width) * 2 - 1;
      this._mouseNdcY = -((ev.clientY - rect.top) / rect.height) * 2 + 1;
      this._mouseActive = true;
    };

    this._onCanvasPointerDown = (ev) => {
      return; // PC fare kontrolleri kaldırıldı; giriş yalnızca dokunmatik buton/çubuktan
      unlockAudio();

      if (ev.button === 0) {
        if (!this._mouseShootHeld) {
          this._mouseShootHeld = true;
          this.state.shootJustPressed = true;
        }
      } else if (ev.button === 2) {
        this._mousePressHeld = true;
        this.state.passPressed = true;
      } else if (ev.button === 1) {
        ev.preventDefault();
        this.state.chipPressed = true;
        this.state.loftPressed = true;
      }
    };

    this._onWindowPointerUp = (ev) => {
      this._handleTouchUp(ev);
    };

    this._onContextMenu = (ev) => {
      if (this.enabled) ev.preventDefault();
    };

    this._onBlur = () => this.reset();

    window.addEventListener('keydown', this._onKeyDown, { passive: false });
    window.addEventListener('keyup', this._onKeyUp);
    window.addEventListener('pointermove', this._onPointerMove, { passive: true });
    this.canvas?.addEventListener('pointerdown', this._onCanvasPointerDown);
    window.addEventListener('pointerup', this._onWindowPointerUp);
    window.addEventListener('pointercancel', this._onWindowPointerUp);
    this.canvas?.addEventListener('contextmenu', this._onContextMenu);
    window.addEventListener('blur', this._onBlur);

    this._bindMobileDom();
  }

  _bindMobileDom() {
    const d = this._dom;
    if (!d.leftZone) return;

    d.leftZone.addEventListener('pointerdown', (ev) => {
      if (!this.enabled || this._fkAimMode || this._stickPointerId !== null) return;
      if (ev.pointerType === 'mouse' && ev.button !== 0) return;
      ev.preventDefault();
      // Çubuğa iki kez üst üste dokun = çalım (kaleci savunmasında değil)
      const nowMs = performance.now();
      if (!this._gkMode && nowMs - this._lastStickTapMs < 300) this.state.skillPressed = true;
      this._lastStickTapMs = nowMs;
      unlockAudio();
      this._stickPointerId = ev.pointerId;
      this._stickOriginX = ev.clientX;
      this._stickOriginY = ev.clientY;
      this._showStick(ev.clientX, ev.clientY);
      this._updateStick(ev.clientX, ev.clientY);
    }, { passive: false });

    window.addEventListener('pointermove', (ev) => {
      if (ev.pointerId === this._stickPointerId) {
        this._updateStick(ev.clientX, ev.clientY);
      } else if (ev.pointerId === this._shootPointerId) {
        if (this._shootWasGkDive || this._fkAimMode) return;
        // ŞUT swipe: down = Plase (Finesse), up = Aşırtma (Chip), right = güç şutu
        if (ev.clientY - this._shootStartY > 36 && !this._shootSwiped) {
          this._shootSwiped = 'down';
          this.state.finesseJustPressed = true;
          this.state.finesseHeld = true;
          haptic(18);
        } else if (this._shootStartY - ev.clientY > 36 && !this._shootSwiped) {
          this._shootSwiped = 'up';
          this.state.chipPressed = true;
          haptic(18);
        } else if (ev.clientX - this._shootStartX > 36 && !this._shootSwiped) {
          this._shootSwiped = 'right';
          this.state.powerPressed = true;
          haptic(18);
        }
      } else if (ev.pointerId === this._passPointerId) {
        if (this._gkMode && this.possessionMode === 'defense') return;
        // PAS swipe up = Havadan pas (her zaman loft, aşırtma şutu değil)
        if (!this._passSwipedUp && this._passStartY - ev.clientY > 36) {
          this._passSwipedUp = true;
          this.state.loftPressed = true;
          haptic(18);
        }
      } else if (ev.pointerId === this._throughPointerId) {
        if (this._throughWasGkLoft) return;
        // ARA PAS swipe up = havadan ara pas
        if (!this._throughSwiped && this._throughStartY - ev.clientY > 36) {
          this._throughSwiped = true;
          this.state.loftThroughPressed = true;
          haptic(16);
        }
      }
    }, { passive: true });

    // PES button diamond
    d.btnShoot?.addEventListener('pointerdown', (ev) => {
      if (!this.enabled) return;
      ev.preventDefault();
      unlockAudio();
      if (this._gkMode && !this._fkAimMode && this.possessionMode === 'defense') {
        // Anında 0ms 8 yönlü joystick-nişanlı kaleci atlayışı (🧤 ATLA)
        const sx = this._touchMoveX;
        const sy = this._touchMoveZ;
        const dir = sx < -0.18 ? -1 : sx > 0.18 ? 1 : 0;
        const up = sy < -0.18;
        const aimed = Math.abs(sx) > 0.18 || Math.abs(sy) > 0.18;
        this.state.divePressed = true;
        this.state.diveDir = dir;
        this.state.diveUp = up;
        this.state.diveAimed = aimed;
        this._shootPointerId = ev.pointerId;
        this._shootWasGkDive = true;
        this._touchShootHeld = false;
        d.btnShoot.classList.add('active');
        haptic(18);
        return;
      }
      this._shootPointerId = ev.pointerId;
      this._shootWasGkDive = false;
      this._shootStartY = ev.clientY;
      this._shootStartX = ev.clientX;
      this._shootSwiped = '';
      this._touchShootHeld = true;
      this.state.shootJustPressed = true;
      d.btnShoot.classList.add('active');
      haptic(14);
    }, { passive: false });

    d.btnPass?.addEventListener('pointerdown', (ev) => {
      if (!this.enabled) return;
      ev.preventDefault();
      unlockAudio();
      this._passPointerId = ev.pointerId;
      this._passStartY = ev.clientY;
      this._passSwipedUp = false;
      this._touchPressHeld = true;
      // Savunmada (kaleci TUT dahil): basılı tutma baskı/yakın koruma, bırakış müdahale/pas
      d.btnPass.classList.add('active');
      haptic(10);
    }, { passive: false });

    d.btnThrough?.addEventListener('pointerdown', (ev) => {
      if (!this.enabled) return;
      ev.preventDefault();
      unlockAudio();
      this._throughPointerId = ev.pointerId;
      this._throughStartY = ev.clientY;
      this._throughSwiped = false;
      this._throughWasGkLoft = Boolean(this._gkMode && this.possessionMode === 'attack');
      // Kaleci topa sahipken UZUN PAS doğrudan havadan uzun pas atar
      d.btnThrough.classList.add('active');
      haptic(10);
    }, { passive: false });

    d.btnSprint?.addEventListener('pointerdown', (ev) => {
      if (!this.enabled) return;
      ev.preventDefault();
      unlockAudio();
      this._sprintPointerId = ev.pointerId;
      this._touchSprintHeld = true;
      d.btnSprint.classList.add('active');
      haptic(8);
    }, { passive: false });

    d.btnCam?.addEventListener('pointerdown', (ev) => {
      ev.preventDefault();
      this.onCameraToggle?.();
      unlockAudio();
    }, { passive: false });

    d.btnSettings?.addEventListener('pointerdown', (ev) => {
      ev.preventDefault();
      this.onSettingsToggle?.();
      unlockAudio();
    }, { passive: false });
  }

  _handleTouchUp(ev) {
    const id = ev.pointerId;
    if (id === this._stickPointerId) {
      this._stickPointerId = null;
      this._touchMoveX = 0;
      this._touchMoveZ = 0;
      this._hideStick();
    }
    if (id === this._shootPointerId) {
      this._shootPointerId = null;
      this._touchShootHeld = false;
      this._dom.btnShoot?.classList.remove('active');
      const wasGkDive = this._shootWasGkDive;
      this._shootWasGkDive = false;
      if (wasGkDive) {
        this._shootStartX = 0;
        this._shootStartY = 0;
        return;
      }
      const swiped = this._shootSwiped;
      this._shootSwiped = '';
      this._shootStartX = 0;
      if (swiped === 'down' && this._touchFinesseHeld === false) {
        this.state.finesseHeld = false;
        this.state.finesseJustReleased = true;
      }
      if (!swiped && !this._kbShootHeld && !this._mouseShootHeld) {
        this.state.shootJustReleased = true;
      }
    }

    if (id === this._passPointerId) {
      this._passPointerId = null;
      this._touchPressHeld = false;
      this._dom.btnPass?.classList.remove('active');
      // Yukarı kaydırılmadıysa yerden pası/müdahaleyi şimdi ateşle
      if (!this._passSwipedUp) this.state.passPressed = true;
    }
    if (id === this._throughPointerId) {
      this._throughPointerId = null;
      this._dom.btnThrough?.classList.remove('active');
      const wasGkLoft = this._throughWasGkLoft;
      this._throughWasGkLoft = false;
      if (wasGkLoft) {
        this.state.loftPressed = true;
      } else if (!this._throughSwiped) {
        // Yukarı kaydırılmadıysa yerden ara pası şimdi ateşle
        this.state.throughPressed = true;
      }
      this._throughStartY = 0;
      this._throughSwiped = false;
    }
    if (id === this._sprintPointerId) {
      this._sprintPointerId = null;
      this._touchSprintHeld = false;
      this._dom.btnSprint?.classList.remove('active');
    }
  }

  _showStick(x, y) {
    const stick = this._dom.stick;
    if (!stick) return;
    stick.style.left = `${x}px`;
    stick.style.top = `${y}px`;
    stick.classList.add('visible');
  }

  _hideStick() {
    const stick = this._dom.stick;
    const knob = this._dom.knob;
    if (stick) stick.classList.remove('visible');
    if (knob) knob.style.transform = 'translate3d(-50%, -50%, 0)';
  }

  _updateStick(x, y) {
    const maxR = 34;
    const dx = x - this._stickOriginX;
    const dy = y - this._stickOriginY;
    const dist = Math.hypot(dx, dy);
    const clamped = Math.min(maxR, dist);
    const nx = dist > 1e-3 ? dx / dist : 0;
    const ny = dist > 1e-3 ? dy / dist : 0;

    if (this._dom.knob) {
      this._dom.knob.style.transform = `translate3d(calc(-50% + ${(nx * clamped).toFixed(1)}px), calc(-50% + ${(ny * clamped).toFixed(1)}px), 0)`;
    }

    const mag = dist < 6 ? 0 : clamped / maxR;
    this._touchMoveX = nx * mag;
    this._touchMoveZ = ny * mag;
  }

  update(dt) {
    const st = this.state;
    if (!this.enabled) {
      st.moveX = 0;
      st.moveZ = 0;
      st.rawStickX = 0;
      st.rawStickY = 0;
      return st;
    }

    // Yalnızca dokunmatik çubuk (PC klavye kaldırıldı)
    let mx = this._touchMoveX;
    let mz = this._touchMoveZ;
    const mLen = Math.hypot(mx, mz);
    if (mLen > 1) {
      mx /= mLen;
      mz /= mLen;
    }
    st.moveX = mx;
    st.moveZ = mz;
    st.rawStickX = mx;
    st.rawStickY = mz;

    if (mLen > 0.08) {
      this._lastDirX = mx / mLen;
      this._lastDirZ = mz / mLen;
    }

    // Nişan = çubuk yönü (son hareket yönü); şut köşesi böyle seçilir.
    st.aimX = this._lastDirX;
    st.aimZ = this._lastDirZ;
    st.hasAim = true;

    st.shootHeld = this._touchShootHeld;
    st.pressHeld = this._touchPressHeld;
    st.sprintHeld = this._touchSprintHeld;
    st.finesseHeld = this._touchFinesseHeld || (this._shootPointerId !== null && this._shootSwiped === 'down');

    if (st.shootHeld && this.possessionMode === 'attack') {
      st.kickCharge = Math.min(1, st.kickCharge + dt / PHYSICS.KICK_CHARGE_TIME);
    } else {
      st.kickCharge = 0;
    }

    return st;
  }

  getState() {
    return this.state;
  }

  consumeFrameEvents() {
    this.state.shootJustPressed = false;
    this.state.shootJustReleased = false;
    this.state.passPressed = false;
    this.state.throughPressed = false;
    this.state.loftPressed = false;
    this.state.chipPressed = false;
    this.state.skillPressed = false;
    this.state.powerPressed = false;
    this.state.loftThroughPressed = false;
    this.state.divePressed = false;
    this.state.diveUp = false;
    this.state.diveDir = 0;
    this.state.diveAimed = false;
    this.state.finesseJustPressed = false;
    this.state.finesseJustReleased = false;
  }

  destroy() {
    window.removeEventListener('keydown', this._onKeyDown);
    window.removeEventListener('keyup', this._onKeyUp);
    window.removeEventListener('pointermove', this._onPointerMove);
    this.canvas?.removeEventListener('pointerdown', this._onCanvasPointerDown);
    window.removeEventListener('pointerup', this._onWindowPointerUp);
    window.removeEventListener('pointercancel', this._onWindowPointerUp);
    this.canvas?.removeEventListener('contextmenu', this._onContextMenu);
    window.removeEventListener('blur', this._onBlur);
  }
}
