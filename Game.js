/**
 * HexArena 3D — Core Match & Loop Orchestrator
 * Fixed 120Hz Physics + RenderScale (60+ FPS lock) + TacticalAI + Arena3D + Controls + Sfx + HUD + NetClient
 * Zero per-frame heap allocations in the render/physics loop.
 */
import { PITCH, PHYSICS, MATCH, QUALITY_PRESETS } from './Constants.js';
import { RenderScale } from './RenderScale.js';
import { PhysicsWorld } from '../physics/PhysicsWorld.js';
import { TacticalAI } from '../ai/TacticalAI.js';
import { Arena3D } from '../world/Arena3D.js';
import { Controls } from '../systems/Controls.js';
import { Sfx, unlockAudio } from '../systems/Sfx.js';
import { getViewportSize, onViewportChange } from '../systems/Viewport.js';
import { TURKISH_CALLOUTS } from '../world/ArenaPresets.js';

function pickCallout(list) {
  if (!list || !list.length) return '';
  return list[(Math.random() * list.length) | 0];
}

export class Game {
  constructor({
    canvas,
    hud = null,
    controls = null,
    netClient = null,
    initialSettings = null,
    onMatchComplete = null,
  } = {}) {
    this.canvas = canvas || document.getElementById('game');
    this.hud = hud;
    this.netClient = netClient;
    this.onMatchComplete = onMatchComplete;

    const settings = initialSettings || (hud ? hud.getSettings() : {}) || {};
    this.difficulty = settings.difficulty || 'normal';
    this.quality = settings.quality || 'auto';
    this.theme = settings.theme || 'champions';
    this.touchMode = settings.touchMode || 'auto';
    this.cameraMode = settings.cameraMode || 'broadcast';
    this.playerName = settings.playerName || 'Kaptan';

    // Core subsystems
    this.arena = new Arena3D(this.canvas, {
      quality: this.quality,
      theme: this.theme,
      cameraMode: this.cameraMode,
    });

    const qPreset = QUALITY_PRESETS[this.quality] || QUALITY_PRESETS.auto;
    this.renderScale = new RenderScale(this.arena.renderer, {
      min: qPreset.minScale,
      max: qPreset.maxScale,
      start: qPreset.startScale,
      autoLock60: this.quality === 'auto',
      onDowngradeTier: () => {
        if (this.quality === 'auto') {
          this.arena.applyQuality('low');
          this.hud?.showToast?.('⚡ 60+ FPS Kilidi: Kalite otomatik dengelendi', 'info', 2600);
        }
      },
    });

    this.physics = new PhysicsWorld();
    this.ai = new TacticalAI(this.difficulty);

    this.controls = controls || new Controls({
      canvas: this.canvas,
      touchMode: this.touchMode,
      onCameraToggle: () => this.cycleCameraMode(),
      onSettingsToggle: () => this.toggleSettings(),
    });
    // PC fare nişanı kaldırıldı: nişan yalnızca çubuk yönüdür.

    // Match lifecycle state
    this.phase = 'lobby'; // 'lobby' | 'countdown' | 'playing' | 'goal' | 'golden_goal' | 'postmatch'
    this.freePlay = false;
    this.isOnline = false;
    this.isHost = true;
    this.humanIndex = 0;
    this.paused = false;

    this.clockRemaining = MATCH.DURATION_SEC;
    this.countdownTimer = 0;
    this.countdownStep = -1;
    this.goBannerTimer = 0;
    this.goalTimer = 0;
    this.lastScoringTeam = null;
    this._wasGoldenGoalFinish = false;

    // Loop & timing state
    this._running = false;
    this._rafId = 0;
    this._lastTime = 0;
    this._accumulator = 0;
    this._netSendTimer = 0;
    this._hudSyncTimer = 0;
    this._drill = null;
    this.restartTimer = 0;
    this._preRestartPhase = 'playing';
    this._fkAim = null;
    this._fkArcBuf = new Float32Array(33 * 3);

    // Pre-allocated scratch objects (ZERO per-frame GC allocations)
    this._perfObj = { fps: 60, frameMs: 16.6, pingMs: null, renderScale: this.renderScale.current };
    this._metersObj = { stamina: 100, kickCharge: 0 };
    this._clockOpts = { goldenGoal: false, phaseLabel: '3v3 MAÇ' };
    this._goalBannerObj = { team: 'blue', scorerName: '', assistName: '', shotSpeedKmh: 0, isGoldenGoal: false };
    this._snapshotOut = { type: 'snapshot' };
    this._remoteInputs = new Array(6);
    for (let i = 0; i < 6; i++) {
      this._remoteInputs[i] = {
        moveX: 0,
        moveZ: 0,
        aimX: i < 3 ? 1 : -1,
        aimZ: 0,
        hasAim: true,
        shootHeld: false,
        shootJustPressed: false,
        shootJustReleased: false,
        passPressed: false,
        pressHeld: false,
        throughPressed: false,
        loftPressed: false,
        chipPressed: false,
        finesseHeld: false,
        finesseJustPressed: false,
        finesseJustReleased: false,
        sprintHeld: false,
        skillPressed: false,
        powerPressed: false,
        loftThroughPressed: false,
        divePressed: false,
        diveUp: false,
      };
    }
    this._tickInput = {
      moveX: 0,
      moveZ: 0,
      aimX: 1,
      aimZ: 0,
      hasAim: true,
      shootHeld: false,
      shootJustPressed: false,
      shootJustReleased: false,
      passPressed: false,
      pressHeld: false,
      throughPressed: false,
      loftPressed: false,
      chipPressed: false,
      finesseHeld: false,
      finesseJustPressed: false,
      finesseJustReleased: false,
      sprintHeld: false,
      skillPressed: false,
      powerPressed: false,
        loftThroughPressed: false,
        divePressed: false,
        diveUp: false,
    };
    this._netInputOut = {
      moveX: 0,
      moveZ: 0,
      aimX: 1,
      aimZ: 0,
      hasAim: true,
      shootHeld: false,
      shootJustPressed: false,
      shootJustReleased: false,
      passPressed: false,
      pressHeld: false,
      throughPressed: false,
      loftPressed: false,
      chipPressed: false,
      finesseHeld: false,
      finesseJustPressed: false,
      finesseJustReleased: false,
      sprintHeld: false,
      skillPressed: false,
      powerPressed: false,
        loftThroughPressed: false,
        divePressed: false,
        diveUp: false,
    };

    // Wire physics event callbacks -> SFX, Arena VFX & HUD callouts
    this._bindPhysicsCallbacks();

    // Initialize lobby attract mode
    this.physics.setHumanPlayerName(this.playerName);
    this.physics.resetMatch(false);
    this.physics.players[0].isHuman = false;
    this.physics.players[0].isBot = true;
    this.arena.syncPlayerLabels(this.physics.players);

    // Mobil tarayıcıda adres çubuğu kayarken `window.resize` güvenilir
    // değildir; tek güvenilir sinyal visualViewport'tur. Viewport.js her iki
    // olayı da dinler ve gerçek görünür alanı bildirir.
    this._onResize = ({ width, height }) => {
      this.arena.resize(width, height);
    };
    this._disposeViewport = onViewportChange(this._onResize);
    // Frikik/Penaltı nişan çevirme (ekranın herhangi bir yerinden sürükleyerek döndür)
    this._onFkDown = (ev) => this._fkPointerDown(ev);
    this._onFkMove = (ev) => this._fkPointerMove(ev);
    this._onFkUp = (ev) => this._fkPointerUp(ev);
    window.addEventListener('pointerdown', this._onFkDown);
    window.addEventListener('pointermove', this._onFkMove);
    window.addEventListener('pointerup', this._onFkUp);
    window.addEventListener('pointercancel', this._onFkUp);
    const vp = getViewportSize();
    this.arena.resize(vp.width, vp.height);

    // Expose automated verification debug handle
    window.__HEX_DEBUG__ = {
      game: this,
      physics: this.physics,
      arena: this.arena,
      scale: this.renderScale,
      controls: this.controls,
    };

    this.start();
  }

  _bindPhysicsCallbacks() {
    this.physics.setCallbacks({
      onKick: (ev) => {
        this.arena.triggerKick(ev.x, ev.z, ev.power, ev.team, ev.isLoft);
        if (this.phase === 'lobby') return;
        if (!ev.isPass && ev.speedKmh >= 110) {
          Sfx.boom();
          this.arena.triggerWallPulse(0.75);
          this.hud?.showToast?.(`🔥 HİPER ŞUT · ${ev.speedKmh} km/s`, 'gold', 1500);
        } else if (!ev.isPass && ev.speedKmh >= 95) {
          Sfx.boom();
          this.arena.triggerWallPulse(0.45);
          this.hud?.showToast?.(`⚡ SONİK ŞUT · ${ev.speedKmh} km/s`, 'info', 1300);
        } else if (!ev.isPass && ev.power > 0.65) {
          Sfx.boom();
        } else {
          Sfx.kick(0.35 + ev.power * 0.6);
        }
      },
      onTackle: (ev) => {
        this.arena.triggerKick(ev.x, ev.z, ev.power * 0.7, ev.team, false);
        if (this.phase === 'lobby') return;
        Sfx.kick(0.65);
      },
      onPostHit: (ev) => {
        this.arena.triggerPostHit(ev.x, ev.z, ev.power);
        if (this.phase === 'lobby') return;
        Sfx.clang();
        Sfx.vibrate?.('postHit');
        if (ev.power > 0.45) Sfx.crowd('near-miss');
      },
      onAerial: (ev) => {
        this.arena.triggerKick(ev.x, ev.z, 0.8, ev.team, true);
        if (this.phase === 'lobby') return;
        Sfx.boom();
        Sfx.vibrate?.('shot');
        const lbl = ev.callType === 'header' ? '💥 KAFA VURUŞU!' : '⚡ VOLE!';
        this.hud?.showToast?.(`${lbl} (${ev.speedKmh} km/s)`, 'gold', 1500);
      },
      onWallHit: (ev) => {
        this.arena.triggerWallPulse(ev.power * 0.45);
        if (this.phase === 'lobby') return;
        Sfx.bounce(ev.power);
      },
      onSave: (ev) => {
        if (this.phase === 'lobby') return;
        Sfx.crowd('near-miss');
        const saver = ev.playerIndex >= 0 ? this.physics.players[ev.playerIndex] : null;
        if (saver) {
          this.hud?.showToast?.(`🧤 ${pickCallout(TURKISH_CALLOUTS.save)} (${saver.name})`, 'success', 2000);
        }
      },
      onPassCall: (ev) => {
        if (this.phase === 'lobby') return;
        Sfx.chime();
        const caller = ev.playerIndex >= 0 ? this.physics.players[ev.playerIndex] : null;
        if (caller && caller.isHuman) {
          this.hud?.showToast?.('🎯 BANA PAS AT!', 'info', 1400);
        }
      },
      onGoal: (ev) => {
        this._handleGoalScored(ev);
      },
      onPenalty: (ev) => {
        if (this.phase === 'lobby' || this.phase === 'goal' || this.phase === 'restart') return;
        Sfx.whistle('goal');
        this.hud?.showToast?.('🚨 PENALTI! Faul yapılan takım topu alıyor', 'error', 2200);
        const b = this.physics.ball;
        const goalSign = ev.team === MATCH.TEAM_BLUE ? 1 : -1;
        const spotX = ev.x || (goalSign * (PITCH.HALF_W - 6.6));
        let best = ev.playerIndex >= 0 ? ev.playerIndex : -1;
        if (best >= 0 && (!this.physics.players[best] || this.physics.players[best].team !== ev.team || !this.physics.players[best].active || this.physics.players[best].isGK)) best = -1;
        if (best < 0) {
          let bestD = 1e9;
          for (let i = 0; i < 6; i++) {
            const p = this.physics.players[i];
            if (!p.active || p.team !== ev.team || p.isGK) continue;
            const d = Math.abs(p.x - spotX) + Math.abs(p.z);
            if (d < bestD) { bestD = d; best = i; }
          }
        }
        for (let i = 0; i < 6; i++) {
          const pl = this.physics.players[i];
          pl.hasBall = false;
          pl.vx = 0; pl.vz = 0;
          pl.slideTimer = 0;
        }
        if (best >= 0) {
          const p = this.physics.players[best];
          b.x = spotX; b.z = 0; b.y = 0;
          b.vx = 0; b.vy = 0; b.vz = 0; b.spinY = 0;
          b.carrierIndex = best;
          b.shotStyle = '';
          b.lastPassTeam = '';
          p.x = spotX - goalSign * 0.9;
          p.z = 0;
          p.facingX = goalSign;
          p.facingZ = 0;
          p.hasBall = true;
          p.trapLockTimer = 0;
          p.stunTimer = 0;
        }
        // Rakip kaleciyi çizgi merkezine, diğer tüm oyuncuları ceza sahası dışına al
        const oppGoalX = goalSign * PITCH.HALF_W;
        const boxLineX = goalSign * (PITCH.HALF_W - 11.2);
        let spreadIdx = 0;
        for (let i = 0; i < 6; i++) {
          const pl = this.physics.players[i];
          if (!pl.active || i === best) continue;
          if (pl.isGK && pl.team !== ev.team) {
            pl.x = oppGoalX - goalSign * 1.2;
            pl.z = 0;
            pl.facingX = -goalSign;
            pl.facingZ = 0;
          } else if (!pl.isGK) {
            const insideBox = (goalSign > 0 && pl.x > boxLineX) || (goalSign < 0 && pl.x < boxLineX);
            if (insideBox) {
              pl.x = boxLineX - goalSign * (0.8 + (spreadIdx % 2) * 1.2);
              pl.z = (spreadIdx % 2 === 0 ? -1 : 1) * (3.2 + spreadIdx * 1.4);
              spreadIdx++;
            }
          }
        }
        this._beginRestartPause('penalty');
      },
      onSkill: (ev) => {
        this.arena.triggerKick(ev.x, ev.z, 0.4, ev.team, false);
        if (this.phase === 'lobby') return;
        Sfx.kick(0.35);
      },
      onSetPiece: (ev) => {
        if (this.phase === 'lobby') return;
        const label = ev.callType === 'corner' ? '🚩 KORNER!' : ev.callType === 'goal-kick' ? '🥅 Kale vuruşu' : 'TAÇ!';
        this.hud?.showToast?.(label, 'info', 1800);
        Sfx.whistle('kickoff');
        this._beginRestartPause(ev.callType || '');
      },
      onFreeKick: (ev) => {
        if (this.phase === 'lobby' || this.phase === 'goal' || this.phase === 'restart') return;
        Sfx.whistle('foul');
        Sfx.vibrate?.('slideTackle');
        this._issueFoulCard(ev.targetIndex, ev.power >= 2);
        this.hud?.showToast?.('🚨 FAUL! Serbest vuruş', 'error', 2000);
        const b = this.physics.ball;
        const goalSign = ev.team === MATCH.TEAM_BLUE ? 1 : -1;
        const oppGoalX = goalSign * PITCH.HALF_W;
        let sx = Math.max(-PITCH.HALF_W + 2.0, Math.min(PITCH.HALF_W - 2.0, ev.x));
        let sz = Math.max(-PITCH.HALF_H + 1.6, Math.min(PITCH.HALF_H - 1.6, ev.z));
        let best = ev.playerIndex >= 0 ? ev.playerIndex : -1;
        if (best >= 0 && (!this.physics.players[best] || this.physics.players[best].team !== ev.team || !this.physics.players[best].active || this.physics.players[best].isGK)) best = -1;
        if (best < 0) {
          let bestD = 1e9;
          for (let i = 0; i < 6; i++) {
            const pp = this.physics.players[i];
            if (!pp.active || pp.team !== ev.team || pp.isGK) continue;
            const dd = Math.hypot(pp.x - sx, pp.z - sz);
            if (dd < bestD) { bestD = dd; best = i; }
          }
        }
        for (let i = 0; i < 6; i++) {
          this.physics.players[i].hasBall = false;
        }
        if (best >= 0) {
          const pp = this.physics.players[best];
          const gx = oppGoalX - sx;
          const gz = -sz;
          const gl = Math.hypot(gx, gz) || 1;
          const fx = gx / gl;
          const fz = gz / gl;
          b.x = sx; b.z = sz; b.y = 0; b.vx = 0; b.vy = 0; b.vz = 0; b.spinY = 0;
          b.carrierIndex = best;
          b.shotStyle = '';
          b.lastPassTeam = '';
          // Vurucu topun hemen gerisinde ve kaleye dönük konumlanır
          pp.x = Math.max(-PITCH.HALF_W + 0.8, Math.min(PITCH.HALF_W - 0.8, sx - fx * 0.85));
          pp.z = Math.max(-PITCH.HALF_H + 0.8, Math.min(PITCH.HALF_H - 0.8, sz - fz * 0.85));
          pp.facingX = fx;
          pp.facingZ = fz;
          pp.vx = 0; pp.vz = 0;
          pp.hasBall = true; pp.trapLockTimer = 0; pp.stunTimer = 0;
        }
        this._beginRestartPause('free-kick');
      },
    });
  }

  start() {
    if (this._running) return;
    this._running = true;
    this._lastTime = performance.now();
    const loop = (now) => {
      if (!this._running) return;
      this._rafId = requestAnimationFrame(loop);
      this._frame(now);
    };
    this._rafId = requestAnimationFrame(loop);
  }

  stop() {
    this._running = false;
    if (this._rafId) {
      cancelAnimationFrame(this._rafId);
      this._rafId = 0;
    }
  }

  startQuickMatch(opts = {}) {
    unlockAudio();
    this._applySettings(opts);
    this.isOnline = false;
    this.isHost = true;
    this.freePlay = false;
    this.humanIndex = 0;

    this._configureMatchSlots(null);
    this.physics.resetMatch(false);
    this.ai.reset();
    this.arena.syncPlayerLabels(this.physics.players);

    this.clockRemaining = MATCH.DURATION_SEC;
    this.lastScoringTeam = null;
    this.paused = false;

    this.hud?.hidePostMatch?.();
    this.hud?.hideGoalBanner?.();
    this.hud?.setRoomCode?.('');
    this.hud?.showLobby?.(false);
    this.hud?.showAuth?.(false);
    this.hud?.showHud?.(true);
    this.hud?.setScore?.(0, 0);
    this._syncClockHud(true);

    this._beginCountdown();
  }

  startPractice(opts = {}) {
    unlockAudio();
    this._applySettings(opts);
    this._drill = null;
    this.hud?.hideDrill?.();
    this._practice = null;
    this.hud?.showPractice?.(false);
    this._endFkAim();
    this.controls.setGKMode?.(false);
    this.arena.setGkCam?.(false);
    const kind = opts.kind === 'pen' || opts.kind === 'gk' ? opts.kind : 'fk';
    this.isOnline = false;
    this.isHost = true;
    this.freePlay = true;
    this.humanIndex = kind === 'gk' ? 2 : 0;
    this._practice = {
      kind,
      spotIdx: 0,
      shots: 0,
      goals: 0,
      saves: 0,
      scored: false,
      state: 'aim',
      timer: 0,
      prevCarrier: -1,
      takerTeam: kind === 'gk' ? MATCH.TEAM_RED : MATCH.TEAM_BLUE,
    };
    for (let i = 0; i < 6; i++) {
      const pl = this.physics.players[i];
      pl.active = true;
      pl.isHuman = i === this.humanIndex;
      pl.isBot = i !== this.humanIndex;
      pl.netId = null;
      pl.stunTimer = 0;
      pl.trapLockTimer = 0;
      pl.slideTimer = 0;
      pl.slideCooldown = 0;
      pl.contestCooldown = 0;
      pl.skillCooldown = 0;
      pl.skillTimer = 0;
      pl.kickCharge = 0;
      pl.hasBall = false;
    }
    this.physics.resetMatch(false);
    this.physics.freePlay = true;
    // resetMatch bayrakları ezip humanIndex'i bozmasın diye yeniden işaretle
    for (let i = 0; i < 6; i++) {
      const pl = this.physics.players[i];
      pl.active = true;
      pl.isHuman = i === this.humanIndex;
      pl.isBot = i !== this.humanIndex;
    }
    this.ai.reset();
    this.paused = false;
    this.clockRemaining = 0;
    this.phase = 'playing';
    this.controls.setEnabled(true);
    this.hud?.hidePostMatch?.();
    this.hud?.hideGoalBanner?.();
    this.hud?.hideCountdown?.();
    this.hud?.setRoomCode?.('');
    this.hud?.showLobby?.(false);
    this.hud?.showAuth?.(false);
    this.hud?.showHud?.(true);
    this.hud?.showPractice?.(true);
    this.hud?.setScore?.(0, 0);
    this.hud?.setClock?.(0, { goldenGoal: false, phaseLabel: 'ANTRENMAN' });
    this.controls.setGKMode?.(kind === 'gk');
    this.arena.setGkCam?.(kind === 'gk');
    this._setupPracticeSpot();
    this.arena.syncPlayerLabels(this.physics.players);
  }

  _setupPracticeSpot() {
    const pr = this._practice;
    if (!pr) return;
    const P = this.physics.players;
    const setP = (i, x, z, fx, fz, bot) => {
      const pl = P[i];
      pl.x = x; pl.z = z; pl.vx = 0; pl.vz = 0;
      pl.facingX = fx; pl.facingZ = fz;
      pl.stunTimer = 0; pl.trapLockTimer = 0; pl.slideTimer = 0; pl.hasBall = false;
      if (bot !== undefined) pl.isBot = bot;
    };
    const FK_SPOTS = [[16, -6], [19, 7], [13, 0], [22, -10], [18, 4]];
    const GK_FK_SPOTS = [[-16, 6], [-19, -7], [-13, 0], [-22, 10], [-18, -4]];
    let spotX = 0;
    let spotZ = 0;
    let takerIdx = 0;
    if (pr.kind === 'pen') {
      spotX = 23.4; spotZ = 0; takerIdx = 0;
      setP(0, spotX - 0.9, 0, 1, 0);
      setP(5, 28.6, 0, -1, 0, true);
      setP(3, 12, -6, -1, 0, true);
      setP(4, 12, 6, -1, 0, true);
      setP(1, 8, 10, 1, 0, true);
      setP(2, -26.8, 0, 1, 0, true);
    } else if (pr.kind === 'gk') {
      const s = GK_FK_SPOTS[pr.spotIdx % GK_FK_SPOTS.length];
      spotX = s[0]; spotZ = s[1]; takerIdx = 3;
      const wallX = Math.max(-PITCH.HALF_W + 5.2, spotX - 7.2);
      setP(3, spotX + 0.9, spotZ, -1, 0, true);
      setP(2, -28.6, 0, 1, 0, false);
      setP(1, wallX, spotZ - 0.85, 1, 0, false);
      setP(0, wallX, spotZ + 0.85, 1, 0, false);
      setP(5, 26.8, 0, -1, 0, true);
      setP(4, 10, -8, -1, 0, true);
    } else {
      const s = FK_SPOTS[pr.spotIdx % FK_SPOTS.length];
      spotX = s[0]; spotZ = s[1]; takerIdx = 0;
      const wallX = Math.min(PITCH.HALF_W - 5.2, spotX + 7.2);
      setP(0, spotX - 0.9, spotZ, 1, 0);
      setP(5, 28.6, 0, -1, 0, true);
      setP(3, wallX, spotZ - 0.85, -1, 0, false);
      setP(4, wallX, spotZ + 0.85, -1, 0, false);
      setP(1, 8, 10, 1, 0, true);
      setP(2, -26.8, 0, 1, 0, true);
    }
    const taker = P[takerIdx];
    const b = this.physics.ball;
    b.x = taker.x + taker.facingX * 0.7;
    b.z = taker.z + taker.facingZ * 0.7;
    b.y = 0; b.vx = 0; b.vy = 0; b.vz = 0; b.spinY = 0;
    b.carrierIndex = takerIdx;
    b.shotStyle = '';
    b.lastPassTeam = '';
    taker.hasBall = true;
    this.physics.lastTouchIndex = takerIdx;
    this.physics.intendedReceiverIndex = -1;
    this.physics.goalLocked = false;
    this.physics.scoreBlue = 0;
    this.physics.scoreRed = 0;
    pr.state = 'aim';
    pr.scored = false;
    pr.prevCarrier = takerIdx;
    this.phase = 'playing';
    this._updatePracticeInfo();
    const pauseKind = pr.kind === 'pen' ? 'penalty' : 'free-kick';
    this._beginRestartPause(pauseKind);
    if (pr.kind === 'gk') {
      const bs = this.ai.botStates[takerIdx];
      if (bs) bs.restartPlay = 'shoot';
    }
  }

  _updatePracticeInfo() {
    const pr = this._practice;
    if (!pr) return;
    const txt = pr.kind === 'gk'
      ? `🧤 Kurtarış ${pr.saves}/${pr.shots}`
      : `⚽ Gol ${pr.goals}/${pr.shots}`;
    this.hud?.setPracticeInfo?.(txt);
  }

  nextPracticeSetup() {
    const pr = this._practice;
    if (!pr) return;
    pr.spotIdx++;
    this._setupPracticeSpot();
  }

  _pollPractice(dt) {
    const pr = this._practice;
    if (!pr) return;
    const b = this.physics.ball;
    if (pr.state === 'aim') {
      if (pr.prevCarrier !== -1 && b.carrierIndex === -1) {
        pr.state = 'flight';
        pr.timer = 2.4;
        pr.shots++;
        this._updatePracticeInfo();
      }
    } else if (pr.state === 'flight') {
      pr.timer -= dt;
      if (pr.timer <= 0 && this.phase === 'playing') {
        if (pr.kind === 'gk' && !pr.scored) pr.saves++;
        this._updatePracticeInfo();
        pr.spotIdx++;
        this._setupPracticeSpot();
      }
    }
    pr.prevCarrier = b.carrierIndex;
  }

  startFreePlay(opts = {}) {
    unlockAudio();
    this._drill = null;
    this.hud?.hideDrill?.();
    this._applySettings(opts);
    this.isOnline = false;
    this.isHost = true;
    this.freePlay = true;
    this.humanIndex = 0;

    this._configureMatchSlots(null);
    this.physics.resetMatch(true);
    this.ai.reset();
    this.arena.syncPlayerLabels(this.physics.players);

    this.clockRemaining = 0;
    this.phase = 'playing';
    if (opts.withDrill) {
      let drillDone = false;
      try { drillDone = localStorage.getItem('hexarena_drill_done') === '1'; } catch { drillDone = false; }
      if (!drillDone) {
        const hp0 = this.physics.players[0];
        this._drill = { move: 0, lx: hp0.x, lz: hp0.z, chip: false };
        this.hud?.showDrill?.();
      }
    }
    this.paused = false;
    this.controls.setEnabled(true);

    this.hud?.hidePostMatch?.();
    this.hud?.hideGoalBanner?.();
    this.hud?.hideCountdown?.();
    this.hud?.setRoomCode?.('');
    this.hud?.showLobby?.(false);
    this.hud?.showAuth?.(false);
    this.hud?.showHud?.(true);
    this.hud?.setScore?.(0, 0);
    this.hud?.setClock?.(0, { goldenGoal: false, phaseLabel: 'SERBEST ANTRENMAN' });
    this.hud?.showToast?.('⚽ Serbest Antrenman: ŞUT tuşunu basılı tutup bırak, köşeyi çubukla seç!', 'info', 2600);
  }

  startOnlineMatch(room, selfId, opts = {}) {
    unlockAudio();
    this._applySettings(opts);
    this.isOnline = true;
    this.isHost = Boolean(room && room.host_id === selfId);
    this._netInterpTime = 0;
    this._netSnapInterval = 1 / 22;
    this._lastNetAlpha = 1;
    this._lastNetSnapAt = performance.now();
    this.freePlay = false;

    this.physics.resetMatch(false);
    this._configureMatchSlots(room, selfId);
    this.ai.reset();
    this.arena.syncPlayerLabels(this.physics.players);
    const isHumanGk = Boolean(this.physics.players[this.humanIndex]?.isGK);
    this.controls.setGKMode?.(isHumanGk);
    this.arena.setGkCam?.(isHumanGk);

    this.clockRemaining = MATCH.DURATION_SEC;
    this.lastScoringTeam = null;
    this.paused = false;

    this.hud?.hidePostMatch?.();
    this.hud?.hideGoalBanner?.();
    this.hud?.setRoomCode?.(room?.code || '');
    this.hud?.showLobby?.(false);
    this.hud?.showAuth?.(false);
    this.hud?.showHud?.(true);
    this.hud?.setScore?.(0, 0);
    this._syncClockHud(true);

    this._beginCountdown();
  }

  rematch() {
    if (this.freePlay) {
      this.startFreePlay();
      return;
    }
    this.physics.resetMatch(false);
    this.ai.reset();
    this.arena.syncPlayerLabels(this.physics.players);
    this.clockRemaining = MATCH.DURATION_SEC;
    this.lastScoringTeam = null;
    this.paused = false;

    this.hud?.hidePostMatch?.();
    this.hud?.hideGoalBanner?.();
    this.hud?.setScore?.(0, 0);
    this._syncClockHud(true);
    this._beginCountdown();
  }

  leaveMatch() {
    this.isOnline = false;
    this.isHost = true;
    this.freePlay = false;
    this.phase = 'lobby';
    this.paused = false;
    this.controls.setEnabled(false);

    // Return pitch to 3v3 AI attract mode behind lobby
    this.humanIndex = 0;
    this.physics.resetMatch(false);
    for (let i = 0; i < 6; i++) {
      this.physics.players[i].isHuman = false;
      this.physics.players[i].isBot = true;
      this.physics.players[i].active = true;
      this.physics.players[i].isGK = (i % 3 === 2);
    }
    this.arena.syncPlayerLabels(this.physics.players);

    this.hud?.hideCountdown?.();
    this.hud?.hideGoalBanner?.();
    this.hud?.hidePostMatch?.();
    this._drill = null;
    this.hud?.hideDrill?.();
    this._practice = null;
    this.hud?.showPractice?.(false);
    this._endFkAim();
    this.controls.setGKMode?.(false);
    this.arena.setGkCam?.(false);
    this.hud?.showHud?.(false);
    this.hud?.showLobby?.(true);
  }

  _configureMatchSlots(room, selfId = null) {
    const defaultBlue = [this.playerName, 'Kuzey', 'Atlas'];
    const defaultRed = ['Vortex', 'Pars', 'Titan'];
    for (let i = 0; i < 6; i++) {
      const p = this.physics.players[i];
      p.isHuman = false;
      p.isBot = true;
      p.netId = null;
      p.active = true;
      p.name = i < 3 ? defaultBlue[i] : defaultRed[i - 3];
    }

    if (!room || !Array.isArray(room.players)) {
      this.humanIndex = 0;
      this.physics.players[0].isHuman = true;
      this.physics.players[0].isBot = false;
      this.physics.players[0].name = this.playerName;
      return;
    }

    for (let i = 0; i < room.players.length; i++) {
      const rp = room.players[i];
      if (rp.slot < 0 || rp.slot > 2) continue;
      const idx = (rp.team === MATCH.TEAM_RED ? 3 : 0) + rp.slot;
      const p = this.physics.players[idx];
      p.netId = rp.id;
      p.name = rp.name || p.name;
      p.isBot = false;
      if (rp.id === selfId) {
        p.isHuman = true;
        this.humanIndex = idx;
      }
    }
  }

  _applySettings(opts = {}) {
    if (opts.playerName) this.setPlayerName(opts.playerName);
    if (opts.difficulty) this.setDifficulty(opts.difficulty);
    if (opts.quality) this.setQuality(opts.quality);
    if (opts.theme) this.setTheme(opts.theme);
    if (opts.touchMode) this.setTouchMode(opts.touchMode);
    if (opts.cameraMode) this.setCameraMode(opts.cameraMode);
  }

  setPlayerName(name) {
    this.playerName = typeof name === 'string' && name.trim() ? name.trim().slice(0, 16) : 'Kaptan';
    if (this.phase !== 'lobby') {
      this.physics.players[this.humanIndex].name = this.playerName;
      this.arena.syncPlayerLabels(this.physics.players);
    }
  }

  setDifficulty(level) {
    this.difficulty = level || 'normal';
    this.ai.setDifficulty(this.difficulty);
  }

  setTheme(theme) {
    this.theme = theme || 'neon';
    this.arena.applyTheme(this.theme);
  }

  applyCosmetics(user) {
    if (!user) return;
    this.arena.applyCosmetics?.({
      ball: user.equipped_ball,
      trail: user.equipped_trail,
      goal: user.equipped_goal,
    });
  }

  setQuality(presetKey) {
    this.quality = presetKey || 'auto';
    const preset = QUALITY_PRESETS[this.quality] || QUALITY_PRESETS.auto;
    this.arena.applyQuality(this.quality);
    this.renderScale.configure({
      min: preset.minScale,
      max: preset.maxScale,
      start: preset.startScale,
      autoLock60: this.quality === 'auto',
    });
  }

  setTouchMode(mode) {
    this.touchMode = mode || 'auto';
    this.controls.setTouchMode(this.touchMode);
  }

  setCameraMode(mode) {
    this.cameraMode = this.arena.setCameraMode(mode);
    return this.cameraMode;
  }

  cycleCameraMode() {
    if (this.hud && typeof this.hud.cycleCameraMode === 'function') {
      this.cameraMode = this.arena.setCameraMode(this.hud.cycleCameraMode());
    } else {
      this.cameraMode = this.arena.cycleCameraMode();
    }
    return this.cameraMode;
  }

  toggleSettings() {
    if (!this.hud || typeof this.hud.toggleSettings !== 'function') return;
    const isOpen = this.hud.toggleSettings();
    this.onSettingsOverlayChanged(isOpen);
  }

  onSettingsOverlayChanged(isOpen) {
    // Ayarlar açıkken oyun (ve 10 sn duran top sayacı) durur; kapatınca
    // kontroller yalnızca maç akışında değil, duran top / frikik nişanında da geri gelir.
    if (!this.isOnline && this.phase !== 'lobby' && this.phase !== 'postmatch') {
      this.paused = Boolean(isOpen);
    }
    const canRestore = this.phase === 'playing' || this.phase === 'golden_goal'
      || this.phase === 'restart' || Boolean(this._fkAim);
    this.controls.setEnabled(!isOpen && canRestore);
  }

  setPaused(paused) {
    this.paused = Boolean(paused);
    const canRestore = this.phase === 'playing' || this.phase === 'golden_goal'
      || this.phase === 'restart' || Boolean(this._fkAim);
    if (canRestore) {
      this.controls.setEnabled(!this.paused);
    }
  }

  onOnlineRoomUpdate(room, selfId) {
    if (!this.isOnline || !room) return;
    const wasHost = this.isHost;
    this.isHost = Boolean(room.host_id === selfId);
    const activeIds = new Set((room.players || []).map((pl) => pl.id));
    for (let i = 0; i < 6; i++) {
      const p = this.physics.players[i];
      if (p.netId && !activeIds.has(p.netId)) {
        p.netId = null;
        p.isHuman = false;
        p.isBot = true;
        p.name = `BOT ${p.slot + 1}`;
      }
    }
    this.arena.syncPlayerLabels(this.physics.players);
    if (!wasHost && this.isHost) {
      this.hud?.showToast?.('👑 Yeni oda kurucusu sensin — maç devam ediyor!', 'info', 2400);
    }
  }

  applyRemoteInput(fromId, input) {
    if (!input) return;
    for (let i = 0; i < 6; i++) {
      const p = this.physics.players[i];
      if (p.netId === fromId) {
        const dst = this._remoteInputs[i];
        dst.moveX = input.moveX || 0;
        dst.moveZ = input.moveZ || 0;
        dst.aimX = input.aimX ?? 1;
        dst.aimZ = input.aimZ ?? 0;
        dst.hasAim = Boolean(input.hasAim);
        dst.shootHeld = Boolean(input.shootHeld);
        // Tek-kare aksiyon bayraklarını fizik adımı tüketene kadar koru (|=)
        if (input.shootJustPressed) dst.shootJustPressed = true;
        if (input.shootJustReleased) dst.shootJustReleased = true;
        if (input.passPressed) dst.passPressed = true;
        dst.pressHeld = Boolean(input.pressHeld);
        if (input.throughPressed) dst.throughPressed = true;
        if (input.skillPressed) dst.skillPressed = true;
        if (input.powerPressed) dst.powerPressed = true;
        if (input.loftThroughPressed) dst.loftThroughPressed = true;
        if (input.divePressed) {
          dst.divePressed = true;
          dst.diveUp = Boolean(input.diveUp);
          dst.diveDir = Number(input.diveDir) || 0;
        }
        if (input.chipPressed) dst.chipPressed = true;
        dst.finesseHeld = Boolean(input.finesseHeld);
        if (input.finesseJustPressed) dst.finesseJustPressed = true;
        if (input.finesseJustReleased) dst.finesseJustReleased = true;
        if (input.loftPressed) dst.loftPressed = true;
        dst.sprintHeld = Boolean(input.sprintHeld);
        break;
      }
    }
  }

  applyNetSnapshot(msg) {
    if (!msg || this.isHost) return;
    const now = performance.now();
    if (this._lastNetSnapAt) {
      const dtSnap = (now - this._lastNetSnapAt) / 1000;
      if (dtSnap > 0.012 && dtSnap < 0.25) {
        this._netSnapInterval = this._netSnapInterval * 0.8 + dtSnap * 0.2;
      }
    }
    this._lastNetSnapAt = now;
    const prevAlpha = this._lastNetAlpha ?? 1;
    this._netInterpTime = 0;

    this.physics.applySnapshot(msg, prevAlpha);
    if (typeof msg.clk === 'number') this.clockRemaining = msg.clk;
    const prevPhase = this.phase;
    if (msg.ph && msg.ph !== this.phase) {
      this.phase = msg.ph;
      const playable = this.phase === 'playing' || this.phase === 'golden_goal';
      this.controls.setEnabled(playable);
      if (playable) {
        this.paused = false;
        this.hud?.showCountdown?.(null);
        this.hud?.hideGoalBanner?.();
        this.hud?.showRoomLobby?.(null, null);
      }
    }
    // Host maç sonunu işaret ettiyse istemci de sonuç ekranını kendi istatistiğiyle açsın
    if (msg.ph === 'postmatch' && prevPhase !== 'postmatch') {
      this._finishMatch();
      return;
    }
    this.hud?.setScore?.(this.physics.scoreBlue, this.physics.scoreRed);
    this._syncClockHud(false);
  }

  _endFkAim() {
    if (!this._fkAim) return;
    this._fkAim = null;
    this._spAuto = null;
    this.physics.setPieceLock = '';
    this.arena.setFreeKickCamera(0, 0, 1, false);
    this.arena.setThrowInCamera?.(0, 0, 1, false);
    this.arena.setTargetReticle?.(0, 0, false);
    this.arena.setFkArc(null, 0);
    this.arena.setFkGkLine?.(0, 0, 0, 0, false);
    this.hud?.showFkAim?.(false);
    this.hud?.setSetPieceTimer?.(null);
    this.controls.setFkAimMode?.(false);
  }

  _autoExecuteSetPiece() {
    const sp = this._spAuto;
    this._spAuto = null;
    this.hud?.setSetPieceTimer?.(null);
    const p = this.physics.players[this.humanIndex];
    if (!p || !p.active) return;

    // Frikik/penaltı: süre dolarsa kullanıcının çizdiği hat aynen vurulur
    // (herkes kendi şutunu ister; otomatik, çizgiyi ezmez)
    if (this._fkAim) {
      this.hud?.showToast?.('⏱ Süre doldu — çizdiğin şut kullanıldı', 'info', 1800);
      this._executeFkShot();
      return;
    }

    // Taç / Korner / Aut: en açık takım arkadaşına akıllı pas/orta
    if (this.physics.ball.carrierIndex !== this.humanIndex) return;
    const b = this.physics.ball;
    let bestMate = null;
    let bestDist = Infinity;
    for (let i = 0; i < 6; i++) {
      const m = this.physics.players[i];
      if (!m.active || i === this.humanIndex || m.team !== p.team) continue;
      const d = Math.hypot(m.x - p.x, m.z - p.z);
      if (d < bestDist) { bestDist = d; bestMate = m; }
    }
    const goalX = p.team === MATCH.TEAM_BLUE ? PITCH.HALF_W : -PITCH.HALF_W;
    const tx = bestMate ? bestMate.x : goalX;
    const tz = bestMate ? bestMate.z : 0;
    const dx = tx - b.x;
    const dz = tz - b.z;
    const len = Math.hypot(dx, dz) || 1;
    const isCorner = sp && sp.kind === 'corner';
    const spd = isCorner ? 19 : Math.max(13, Math.min(22, len * 1.05));
    const vy = isCorner ? 6.8 : (len > 15 ? 5.2 : 1.6);
    this.physics.executeFreeKick(p, dx / len, dz / len, spd, vy, isCorner ? (b.z > 0 ? -6 : 6) : 0);
  }

  shootFk() {
    this._executeFkShot();
  }

  setFkPower(power) {
    if (!this._fkAim) return;
    this._fkAim.sliderPower = Math.max(0.05, Math.min(1, power));
    this._updateFkArc();
  }

  _fkPointerDown(ev) {
    const a = this._fkAim;
    if (!a || this.paused || a.dragId !== null) return;
    // Yalnızca gerçek buton/güç çubuğu/panel etkileşimlerini yoksay; ekranın geri kalan her yeri nişanı çizer
    if (ev.target && ev.target.closest && ev.target.closest('button, input, select, .fk-power-wrap, .fk-shoot-btn, .fk-style-bar, .drill-panel, .overlay-card')) {
      return;
    }
    a.dragId = ev.pointerId;
    a.sx = ev.clientX;
    a.sy = ev.clientY;
    a.startYawOff = a.yawOff || 0;
    a.startTargetY = a.targetY !== undefined ? a.targetY : 1.65;
    a.lastX = ev.clientX;
    a.lastT = performance.now();
    a.velX = 0;
  }

  _fkPointerMove(ev) {
    const a = this._fkAim;
    if (!a || this.paused || ev.pointerId !== a.dragId) return;
    const dx = ev.clientX - a.sx;
    const dy = ev.clientY - a.sy;
    // Çizgi kontrolü sertlikten TAMAMEN bağımsız: sağa/sola = yön, yukarı/aşağı = hedef yüksekliği
    const maxYaw = a.mode === 'throw-in' ? 1.25 : 1.35;
    a.yawOff = Math.max(-maxYaw, Math.min(maxYaw, (a.startYawOff || 0) + dx * 0.0052));
    a.targetY = Math.max(0.25, Math.min(3.5, (a.startTargetY ?? 1.65) + (-dy) * 0.012));
    const taker = this.physics.players[this.humanIndex];
    if (taker) {
      const yNow = a.baseYaw + a.yawOff;
      taker.facingX = Math.cos(yNow);
      taker.facingZ = Math.sin(yNow);
    }
    this._updateFkArc();
  }

  _fkPointerUp(ev) {
    const a = this._fkAim;
    if (!a || ev.pointerId !== a.dragId) return;
    if (this.paused) { a.dragId = null; return; }
    // Bırakınca ateşlenmez: ŞUT tuşuna basınca çizilen hat şuta döner
    a.dragId = null;
  }

  _setFkStyle(style) {
    if (!this._fkAim) return;
    this._fkAim.style = style || 'normal';
    this._updateFkArc();
  }

  _getFkShotParams(a) {
    const power = a.sliderPower !== null && a.sliderPower !== undefined ? a.sliderPower : (a.dragPower || 0.65);
    const style = a.style || 'normal';
    const targetY = a.targetY !== undefined ? a.targetY : 1.65;
    if (a.mode === 'throw-in') {
      // İki elle taç atışı: baş üstünden (1.85m) sahaya temiz parabol
      const speed = 8.5 + power * 10.5;
      const vy = Math.max(1.2, Math.min(7.8, 1.4 + targetY * 1.45 + power * 1.5));
      return { power, speed, vy, curve: 0 };
    }
    if (a.mode === 'corner') {
      // Korner ortası: ceza sahasına kavisli/havadan orta
      let speed = 13.5 + power * 11.5;
      let curve = 0;
      let vy = Math.max(3.2, Math.min(10.5, 4.0 + targetY * 1.35 + power * 1.8));
      if (style === 'curve_l') curve = -12.0;
      else if (style === 'curve_r') curve = 12.0;
      else if (style === 'power') { speed += 4.5; vy *= 0.72; }
      else if (style === 'chip') { speed *= 0.85; vy += 2.2; }
      return { power, speed, vy, curve };
    }
    // Sertlik çubuğu YALNIZCA topun gidiş hızını belirler; çizginin hedef yüksekliği (targetY) sabit kalır!
    let speed = 15 + power * 18;
    let curve = 0;
    let extraArcY = 0;
    if (style === 'power') {
      speed = 19 + power * 16;
      curve = 0;
    } else if (style === 'curve_l') {
      speed = 14 + power * 15;
      curve = -12.5;
    } else if (style === 'curve_r') {
      speed = 14 + power * 15;
      curve = 12.5;
    } else if (style === 'chip') {
      speed = 11 + power * 11;
      extraArcY = 1.6;
    }
    const b = this.physics.ball;
    const hp = this.physics.players[this.humanIndex];
    const goalX = hp && hp.team === MATCH.TEAM_RED ? -PITCH.HALF_W : PITCH.HALF_W;
    const dist = Math.max(6.5, Math.min(34, Math.hypot(goalX - b.x, -b.z)));
    const tFlight = Math.max(0.25, Math.min(1.45, dist / Math.max(10, speed * 0.8)));
    // Balistik denklem: hangi hız seçilirse seçilsin top hedef yüksekliğinden (targetY) geçer
    const desiredY = targetY + extraArcY;
    const vy = Math.max(PHYSICS.FREEKICK_MIN_VY, Math.min(14.5, (desiredY - 0.28) / tFlight + 0.5 * PHYSICS.BALL_GRAVITY * tFlight));
    return { power, speed, vy, curve };
  }

  // Kaleye nişan varsa köşeye yumuşak yardım — önizleme de vuruş da AYNI
  // yardımlı yönü kullanır, böylece çizilen yay gerçek uçuşla çakışır.
  _fkAssistedYaw(a, yaw, curve) {
    const p = this.physics.players[this.humanIndex];
    const b = this.physics.ball;
    if (!p || !b) return yaw;
    const goalX = p.team === MATCH.TEAM_BLUE ? PITCH.HALF_W : -PITCH.HALF_W;
    const dirX = Math.cos(yaw);
    const dirZ = Math.sin(yaw);
    if (Math.abs(dirX) <= 0.05) return yaw;
    const tGoal = (goalX - b.x) / dirX;
    if (tGoal <= 0) return yaw;
    const crossZ = b.z + dirZ * tGoal;
    if (Math.abs(crossZ) >= PITCH.GOAL_HALF_W + 1.2) return yaw;
    const cz = Math.max(-PITCH.GOAL_HALF_W + 0.5, Math.min(PITCH.GOAL_HALF_W - 0.5, crossZ));
    let tx = goalX - b.x;
    let tz = cz - b.z;
    const tl = Math.hypot(tx, tz) || 1;
    tx /= tl; tz /= tl;
    const dot = dirX * tx + dirZ * tz;
    if (dot <= 0.55) return yaw;
    const curveScale = 1 - Math.min(1, Math.abs(curve || 0) / 12.5) * 0.75;
    const w = 0.4 * Math.min(1, (dot - 0.55) / 0.45) * curveScale;
    return Math.atan2(dirZ * (1 - w) + tz * w, dirX * (1 - w) + tx * w);
  }

  _updateFkArc() {
    const a = this._fkAim;
    if (!a) return;
    const b = this.physics.ball;
    const { power, speed, vy: initVy, curve: initSpin } = this._getFkShotParams(a);
    a.effectivePower = power;
    const isThrow = a.mode === 'throw-in';
    const isCorner = a.mode === 'corner';
    const yaw = (isThrow || isCorner)
      ? (a.baseYaw + a.yawOff)
      : this._fkAssistedYaw(a, a.baseYaw + a.yawOff, initSpin);
    const taker = this.physics.players[this.humanIndex];
    const spawnDist = taker ? taker.r + b.r + (isThrow ? 0.18 : 0.14) : 0;
    const startX = taker ? taker.x + Math.cos(yaw) * spawnDist : b.x;
    const startZ = taker ? taker.z + Math.sin(yaw) * spawnDist : b.z;
    const startY = isThrow ? 1.85 : Math.max(b.y, 0.02);
    const n = this.physics.simulateArc(
      startX, startY, startZ,
      Math.cos(yaw) * speed, initVy, Math.sin(yaw) * speed, initSpin,
      this._fkArcBuf
    );
    this.arena.setFkArc(this._fkArcBuf, n);
    this.arena.setFreeKickYaw?.(yaw);
    // Holografik iniş hedef halkasını yayın yere değdiği son noktaya yerleştir
    if (n >= 2) {
      const lx = this._fkArcBuf[(n - 1) * 3];
      const lz = this._fkArcBuf[(n - 1) * 3 + 2];
      this.arena.setTargetReticle?.(lx, lz, true);
    } else {
      this.arena.setTargetReticle?.(0, 0, false);
    }
    if (isThrow || isCorner) {
      this.arena.setFkGkLine?.(0, 0, 0, 0, false);
      return;
    }

    // Kalecinin atlayış çizgisi: gerçek kavisli yayın kale çizgisini kestiği nokta
    const goalX = Math.cos(yaw) >= 0 ? PITCH.HALF_W : -PITCH.HALF_W;
    let crossZ = null;
    for (let k = 1; k < n; k++) {
      const x0 = this._fkArcBuf[(k - 1) * 3];
      const z0 = this._fkArcBuf[(k - 1) * 3 + 2];
      const x1 = this._fkArcBuf[k * 3];
      const z1 = this._fkArcBuf[k * 3 + 2];
      if ((goalX > 0 && x0 <= goalX && x1 >= goalX) || (goalX < 0 && x0 >= goalX && x1 <= goalX)) {
        const frac = Math.abs(x1 - x0) > 1e-5 ? (goalX - x0) / (x1 - x0) : 0;
        crossZ = z0 + (z1 - z0) * frac;
        break;
      }
    }
    if (crossZ !== null) {
      crossZ = Math.max(-PITCH.GOAL_HALF_W + 0.2, Math.min(PITCH.GOAL_HALF_W - 0.2, crossZ));
      const human = this.physics.players[this.humanIndex];
      let gk = null;
      for (let i = 0; human && i < 6; i++) {
        const gp = this.physics.players[i];
        if (gp.active && gp.isGK && gp.team !== human.team) { gk = gp; break; }
      }
      if (gk) this.arena.setFkGkLine(gk.x, gk.z, goalX, crossZ, true);
    } else {
      this.arena.setFkGkLine?.(0, 0, 0, 0, false);
    }
  }

  _executeFkShot() {
    const a = this._fkAim;
    if (!a) return;
    const p = this.physics.players[this.humanIndex];
    if (!p) return;
    const { speed, vy, curve } = this._getFkShotParams(a);
    const isThrow = a.mode === 'throw-in';
    const isCorner = a.mode === 'corner';
    const yaw = (isThrow || isCorner)
      ? (a.baseYaw + a.yawOff)
      : this._fkAssistedYaw(a, a.baseYaw + a.yawOff, curve);
    let ok = false;
    if (isThrow) {
      this.arena.triggerThrowInAnim?.();
      ok = this.physics.executeThrowIn(p, Math.cos(yaw), Math.sin(yaw), speed, vy);
    } else {
      ok = this.physics.executeFreeKick(p, Math.cos(yaw), Math.sin(yaw), speed, vy, curve);
    }
    if (ok) {
      this._endFkAim();
      this.phase = this._preRestartPhase === 'golden_goal' ? 'golden_goal' : 'playing';
      this.controls.setEnabled(true);
      this._syncClockHud(true);
    }
  }

  _beginRestartPause(kind = '') {
    if (this.phase !== 'playing' && this.phase !== 'golden_goal') return;
    // Yeni duran top: önceki (yoksa) nişan ucunun drag/curve değerleri taşınmasın
    if (this._fkAim) {
      this._fkAim.dragPower = 0;
      this._fkAim.curve = 0;
    }
    this._preRestartPhase = this.phase;
    this.phase = 'restart';
    this.restartTimer = 1.15;
    // İnsan kaleci antrenmanındayken kontrol asla kilitlenmesin!
    if (this._practice?.kind === 'gk') {
      this.controls.setEnabled(true);
    } else {
      this.controls.setEnabled(false);
      this.controls.reset();
    }
    // Duran top: herkes dursun + frikikte gerçek 2 kişilik baraj
    const b = this.physics.ball;
    const carrier = b.carrierIndex >= 0 ? this.physics.players[b.carrierIndex] : null;
    const fkOppHalf = kind === 'free-kick' && carrier && (carrier.team === MATCH.TEAM_BLUE ? b.x > -2 : b.x < 2);
    const wallDefenders = [];
    for (let i = 0; i < 6; i++) {
      const pl = this.physics.players[i];
      pl.slideTimer = 0;
      pl.vx = 0;
      pl.vz = 0;
      if (carrier && i !== b.carrierIndex && pl.team !== carrier.team && !pl.isGK && pl.active) {
        if (fkOppHalf && !this._practice) {
          wallDefenders.push(pl);
        } else {
          const minWallDist = kind === 'free-kick' ? 7.4 : (kind === 'throw-in' ? 4.2 : 5.5);
          const dx = pl.x - b.x;
          const dz = pl.z - b.z;
          const d = Math.hypot(dx, dz);
          if (d < minWallDist && d > 1e-4) {
            pl.x = Math.max(-PITCH.HALF_W + 0.6, Math.min(PITCH.HALF_W - 0.6, b.x + (dx / d) * minWallDist));
            pl.z = Math.max(-PITCH.HALF_H + 0.6, Math.min(PITCH.HALF_H - 0.6, b.z + (dz / d) * minWallDist));
          }
        }
      }
    }
    if (fkOppHalf && wallDefenders.length > 0 && carrier) {
      const oppGoalX = carrier.team === MATCH.TEAM_BLUE ? PITCH.HALF_W : -PITCH.HALF_W;
      const nearPostZ = (b.z >= 0 ? 1 : -1) * (PITCH.GOAL_HALF_W - 0.6);
      const dx = oppGoalX - b.x;
      const dz = nearPostZ - b.z;
      const len = Math.hypot(dx, dz) || 1;
      const ux = dx / len;
      const uz = dz / len;
      const tx = -uz;
      const tz = ux;
      const wallDist = Math.min(7.2, Math.max(4.5, len - 2.2));
      for (let wi = 0; wi < Math.min(2, wallDefenders.length); wi++) {
        const off = (wi - (Math.min(2, wallDefenders.length) - 1) * 0.5) * 0.78;
        const wp = wallDefenders[wi];
        wp.x = Math.max(-PITCH.HALF_W + 1.2, Math.min(PITCH.HALF_W - 1.2, b.x + ux * wallDist + tx * off));
        wp.z = Math.max(-PITCH.HALF_H + 1.0, Math.min(PITCH.HALF_H - 1.0, b.z + uz * wallDist + tz * off));
        wp.facingX = -ux;
        wp.facingZ = -uz;
      }
    }

    // LED saha kenarı fütüristik nabız efekti
    this.arena.triggerWallPulse?.(0.42);

    // İnsan duran top kullanıyorsa:
    // - Taç: 1. şahıs oyuncu gözü + iki elle baş üstü atış
    // - Korner: köşe bayrağı arkası kavisli orta kamerası
    // - Penaltı / rakip yarı saha frikik: balistik nişan kamerası
    const inOppHalf = carrier && (carrier.team === MATCH.TEAM_BLUE ? b.x > -2 : b.x < 2);
    const isThrowIn = kind === 'throw-in' && carrier && carrier.isHuman;
    const isCorner = kind === 'corner' && carrier && carrier.isHuman;
    const isFkOrPen = carrier && carrier.isHuman && (kind === 'penalty' || (kind === 'free-kick' && inOppHalf));

    if (isThrowIn || isCorner || isFkOrPen) {
      const goalSign = carrier.team === MATCH.TEAM_BLUE ? 1 : -1;
      const goalX = goalSign * PITCH.HALF_W;
      let baseYaw;
      if (isThrowIn) {
        // Sahaya dik içe bakış (üst kenardaysa +Z, alt kenardaysa -Z)
        const inSignZ = b.z > 0 ? -1 : 1;
        baseYaw = inSignZ > 0 ? Math.PI * 0.5 : -Math.PI * 0.5;
        this.arena.setThrowInCamera?.(b.x, b.z, inSignZ, true);
      } else if (isCorner) {
        baseYaw = Math.atan2(-b.z, (goalSign * (PITCH.HALF_W - 8.5)) - b.x);
        this.arena.setFreeKickCamera(b.x, b.z, goalSign, true, true);
      } else {
        baseYaw = Math.atan2(-b.z, goalX - b.x);
        this.arena.setFreeKickCamera(b.x, b.z, goalSign, true, false);
      }
      this._fkAim = {
        mode: kind,
        dragId: null, sx: 0, sy: 0, lastX: 0, lastT: 0, velX: 0,
        yawOff: 0, targetY: isThrowIn ? 1.2 : 1.65, curve: 0,
        dragPower: 0.65, sliderPower: 0.65, effectivePower: 0.65,
        style: 'normal',
        baseYaw,
      };
      this.restartTimer = 20.5;
      this._spAuto = { kind, timer: 0, max: 20.0, spotX: b.x, spotZ: b.z };
      this.hud?.setSetPieceTimer?.(0);
      this.controls.setFkAimMode?.(true);
      this.hud?.showFkAim?.(true, kind);
      this.hud?.setFkPower?.(0.65);
      this.controls.setEnabled(true);
      this._updateFkArc();
    } else if (carrier && carrier.isHuman) {
      // Kale vuruşu (aut) veya kendi yarı sahadaki frikikte 20 sn otomatik aksiyon çizgisi
      this._spAuto = { kind: kind || 'set-piece', timer: 0, max: 20.0, spotX: b.x, spotZ: b.z };
      this.hud?.setSetPieceTimer?.(0);
    } else {
      this._spAuto = null;
      this.hud?.setSetPieceTimer?.(null);
    }

    // Bot kullanan topu sürerek başlamaz: penaltıda şut, taçta elle atış, kornerde orta, frikik/autta pas
    if (carrier && carrier.isBot) {
      const bs = this.ai.botStates[b.carrierIndex];
      if (bs) {
        bs.restartPlay = kind === 'penalty' ? 'shoot'
          : kind === 'throw-in' ? 'throw-in'
          : kind === 'corner' ? 'corner'
          : (kind === 'free-kick' || kind === 'goal-kick') ? 'pass' : null;
        if (bs.restartPlay) bs.thinkTimer = 0;
      }
    }
  }

  _beginCountdown() {
    this._endFkAim();
    const isHumanGk = Boolean(this.physics.players[this.humanIndex]?.isGK);
    this.controls.setGKMode?.(isHumanGk);
    this.arena.setGkCam?.(isHumanGk);
    this._drill = null;
    this.hud?.hideDrill?.();
    this.phase = 'countdown';
    this.countdownTimer = MATCH.COUNTDOWN_SEC;
    this.countdownStep = -1;
    this.goBannerTimer = 0;
    this.controls.setEnabled(false);
    this.controls.reset();
  }

  _issueFoulCard(offenderIdx, severe = false) {
    if (offenderIdx === undefined || offenderIdx < 0) return;
    const p = this.physics.players[offenderIdx];
    if (!p || !p.active || p.isGK) return;
    p.yellowCards = (p.yellowCards || 0) + (severe ? 2 : 1);
    if (p.yellowCards >= 2) {
      p.yellowCards = 0;
      p.sinBinTimer = 10.0;
      p.active = false;
      p.hasBall = false;
      p.x = 0;
      p.z = p.team === MATCH.TEAM_BLUE ? -(PITCH.HALF_H + 1.5) : (PITCH.HALF_H + 1.5);
      this.hud?.showToast?.(`🟥 KIRMIZI KART! ${p.name} 10 sn ceza kutusunda`, 'error', 2600);
    } else {
      this.hud?.showToast?.(`🟨 SARI KART! ${p.name}`, 'gold', 2000);
    }
  }

  _handleGoalScored(ev) {
    this.controls.consumeFrameEvents();
    this.arena.triggerGoal(ev.team, ev.x, ev.y, ev.z);
    if (this.phase === 'lobby') {
      // Quick kickoff reset during lobby demo
      this.physics.resetKickoff(ev.team === MATCH.TEAM_BLUE ? MATCH.TEAM_RED : MATCH.TEAM_BLUE);
      return;
    }

    Sfx.swish();
    Sfx.whistle('goal');
    Sfx.crowd('goal');

    if (this._practice) {
      this._practice.scored = ev.team === this._practice.takerTeam;
      if (this._practice.scored) this._practice.goals++;
      this.hud?.showToast?.(this._practice.scored ? `⚽ GOL! ${ev.speedKmh} km/sa` : '🥅 Gol yendi', this._practice.scored ? 'success' : 'error', 1800);
      this._updatePracticeInfo();
      this.phase = 'goal';
      this.goalTimer = 1.4;
      this.lastScoringTeam = ev.team;
      return;
    }

    if (this.freePlay) {
      this.hud?.showToast?.(`⚽ GOL! ${ev.speedKmh} km/sa`, 'success', 1800);
      this.phase = 'goal';
      this.goalTimer = 1.3;
      this.lastScoringTeam = ev.team;
      return;
    }

    const wasGoldenGoal = this.phase === 'golden_goal';
    this.lastScoringTeam = ev.team;
    this.hud?.setScore?.(this.physics.scoreBlue, this.physics.scoreRed);
    if (this.isOnline && this.isHost) {
      this.netClient?.sendScoreUpdate?.(this.physics.scoreBlue, this.physics.scoreRed);
    }

    const scorer = ev.playerIndex >= 0 ? this.physics.players[ev.playerIndex] : null;
    const assist = ev.targetIndex >= 0 ? this.physics.players[ev.targetIndex] : null;

    this._goalBannerObj.team = ev.team;
    this._goalBannerObj.scorerName = scorer ? scorer.name : '';
    this._goalBannerObj.assistName = assist ? assist.name : '';
    this._goalBannerObj.shotSpeedKmh = ev.speedKmh || 0;
    this._goalBannerObj.isGoldenGoal = wasGoldenGoal;
    this.hud?.showGoalBanner?.(this._goalBannerObj);

    if (scorer && scorer.stats.goals === 3) {
      this.hud?.showToast?.(`🔥 ${pickCallout(TURKISH_CALLOUTS.hattrick)} (${scorer.name})`, 'success', 2400);
    }

    this.phase = 'goal';
    this.goalTimer = MATCH.GOAL_CELEBRATION_SEC;
    this._goalHitstop = 0.055;
    this._goalSlowT = 0.72;
    Sfx.vibrate?.('goal');
    this._wasGoldenGoalFinish = wasGoldenGoal;
  }

  _finishMatch() {
    this.phase = 'postmatch';
    this.controls.setEnabled(false);
    this.controls.reset();
    Sfx.whistle('fulltime');

    const sb = this.physics.scoreBlue;
    const sr = this.physics.scoreRed;
    const winner = sb > sr ? 'blue' : sr > sb ? 'red' : 'draw';

    // Pick MVP by weighted impact score
    let bestPlayer = this.physics.players[0];
    let bestScore = -1;
    for (let i = 0; i < 6; i++) {
      const p = this.physics.players[i];
      if (!p.active) continue;
      const st = p.stats;
      const teamBonus = (p.team === winner ? 2 : 0);
      const val = st.goals * 4 + st.assists * 2.5 + st.saves * 2.5 + st.shots * 0.6 + st.passes * 0.25 + teamBonus;
      if (val > bestScore) {
        bestScore = val;
        bestPlayer = p;
      }
    }

    const human = this.physics.players[this.humanIndex];
    const summary = this.physics.getMatchStatsSummary();

    // Kariyer istatistiğine takımın değil, oyuncunun kendi golleri/asistleri
    // yazılır (önceki sürüm tüm takım toplamını kullanıyordu).
    const teamGoals = human.stats.goals;
    const teamAssists = human.stats.assists;

    this.hud?.showPostMatch?.({
      winner,
      blueScore: sb,
      redScore: sr,
      mvp: {
        name: bestPlayer.name,
        goals: bestPlayer.stats.goals,
        assists: bestPlayer.stats.assists,
        shots: bestPlayer.stats.shots,
      },
      stats: {
        goals: human.stats.goals,
        assists: human.stats.assists,
        shots: human.stats.shots,
        saves: human.stats.saves,
        passes: human.stats.passes,
        possessionBlue: summary.possessionBlue,
        possessionRed: summary.possessionRed,
      },
    });

    if (!this.freePlay) {
      this.onMatchComplete?.({
        won: winner === human.team,
        draw: winner === 'draw',
        goals: teamGoals,
        assists: teamAssists,
        is_mvp: bestPlayer === human,
        mode: '3v3',
      });
    }
  }

  _syncClockHud(force = false) {
    if (!this.hud || !this.hud.setClock || this.freePlay) return;
    const isGolden = this.phase === 'golden_goal' || (this.phase === 'goal' && this._wasGoldenGoalFinish);
    this._clockOpts.goldenGoal = isGolden;
    this._clockOpts.phaseLabel = isGolden ? '⚡ ALTIN GOL' : '3v3 MAÇ';
    if (force || this.phase === 'playing' || this.phase === 'golden_goal' || this.phase === 'countdown') {
      this.hud.setClock(this.clockRemaining, this._clockOpts);
    }
  }

  _frame(now) {
    const rawDt = (now - this._lastTime) * 0.001;
    this._lastTime = now;
    const dt = Math.min(Math.max(rawDt, 0.0001), PHYSICS.MAX_FRAME_DT);

    // Update controls once per render frame
    this.controls.update(dt);

    // Frikik nişanında ŞUT tuşu çizilen hattı şuta çevirir
    if (this._fkAim && this.controls.state.shootJustReleased) {
      this._executeFkShot();
    }

    // Update lifecycle timers (gerçek süreyle: düşük FPS'de geri sayım takılı kalmasın)
    if (!this.paused) {
      this._updatePhaseTimers(Math.min(rawDt, 0.25));
    }

    // Physics fixed-step accumulator (120Hz)
    let didPhysicsStep = false;
    let sentNetInput = false;
    if (!this.paused && (this.isHost || !this.isOnline)) {
      const canStepPhysics =
        this.phase === 'lobby' ||
        this.phase === 'playing' ||
        this.phase === 'golden_goal' ||
        this.phase === 'goal' ||
        this.phase === 'restart';

      if (canStepPhysics) {
        let simScale = 1.0;
        if (this._goalHitstop > 0) {
          this._goalHitstop = Math.max(0, this._goalHitstop - dt);
          simScale = 0.0;
        } else if (this._goalSlowT > 0) {
          this._goalSlowT = Math.max(0, this._goalSlowT - dt);
          const u = 1 - this._goalSlowT / 0.72;
          simScale = 0.26 + 0.74 * (u * u);
        }
        this._accumulator = Math.min(this._accumulator + dt * simScale, PHYSICS.FIXED_DT * 4);
        let firstTick = true;

        while (this._accumulator >= PHYSICS.FIXED_DT) {
          this._accumulator -= PHYSICS.FIXED_DT;

          if (this.phase !== 'lobby') {
            this._applyTickInputs(firstTick);
          }
          firstTick = false;

        if (this.phase !== 'goal' && this.phase !== 'restart') {
          if (this._botKickoffDelay > 0) {
            this._botKickoffDelay = Math.max(0, this._botKickoffDelay - PHYSICS.FIXED_DT);
            // İnsan oyuncu hareket ettiği anda veya 0.65 sn dolunca botlar devreye girer
            const st = this.controls.getState();
            if (Math.hypot(st.moveX, st.moveZ) > 0.2 || this.physics.ball.carrierIndex === this.humanIndex) {
              this._botKickoffDelay = 0;
            }
          }
          if (this._botKickoffDelay > 0) {
            for (let i = 0; i < 6; i++) {
              if (!this.physics.players[i].isBot) continue;
              const inp = this.physics.inputs[i];
              inp.moveX = 0;
              inp.moveZ = 0;
              inp.sprintHeld = false;
              inp.pressHeld = false;
            }
          } else {
            this.ai.update(this.physics, PHYSICS.FIXED_DT);
          }
        } else {
            // Let players coast softly during goal celebration
            for (let i = 0; i < 6; i++) {
              const inp = this.physics.inputs[i];
              inp.moveX = 0;
              inp.moveZ = 0;
              inp.shootHeld = false;
              inp.pressHeld = false;
              inp.sprintHeld = false;
            }
          }

          this.physics.step(PHYSICS.FIXED_DT, this.phase === 'playing' || this.phase === 'golden_goal');
          didPhysicsStep = true;
        }
      }
    }

    // Online istemcide koşu animasyonu + hücum/savunma arayüzü + akıcı enterpolasyon saati
    if (this.isOnline && !this.isHost && !this.paused) {
      this._netInterpTime = (this._netInterpTime || 0) + dt;
      for (let i = 0; i < 6; i++) {
        const pl = this.physics.players[i];
        if (!pl.active) continue;
        const spd = Math.hypot(pl.vx, pl.vz);
        pl.speedNorm = Math.min(1.25, spd / PHYSICS.PLAYER_BASE_SPEED);
        if (spd > 0.25 && pl.slideTimer <= 0) {
          pl.stridePhase += spd * dt * 1.95;
        }
      }
      const hp = this.physics.players[this.humanIndex];
      if (hp) {
        const b = this.physics.ball;
        const atk = hp.isGK
          ? hp.hasBall
          : (hp.hasBall
            || (b.carrierIndex >= 0 && this.physics.players[b.carrierIndex]?.team === hp.team)
            || (b.carrierIndex === -1 && b.lastPassTeam === hp.team));
        this.controls.setPossessionMode(atk ? 'attack' : 'defense');
      }
    }

    // Duran top otomatik aksiyon zamanlayıcısı (skorbord altı çizgi)
    if (this._spAuto && !this.paused && (this.isHost || !this.isOnline)) {
      const hp = this.physics.players[this.humanIndex];
      const movedAway = !this._fkAim && hp && this._spAuto.spotX !== undefined
        && Math.hypot(hp.x - this._spAuto.spotX, hp.z - this._spAuto.spotZ) > 2.2;
      const stillHolding = (this._fkAim || this.physics.ball.carrierIndex === this.humanIndex) && !movedAway;
      if (!stillHolding) {
        this._spAuto = null;
        this.hud?.setSetPieceTimer?.(null);
      } else if (this._fkAim || this.phase !== 'restart') {
        this._spAuto.timer += dt;
        this.hud?.setSetPieceTimer?.(this._spAuto.timer / this._spAuto.max);
        if (this._spAuto.timer >= this._spAuto.max) {
          this._autoExecuteSetPiece();
        }
      }
    }

    // Online networking sync: Host 22Hz sabit snapshot, Guest 25Hz + tek-kare aksiyonlarda ANINDA gönderim (0ms gecikme!)
    if (this.isOnline && this.netClient && this.netClient.connected) {
      this._netSendTimer += dt;
      if (this.isHost) {
        const hostInterval = 1 / 22;
        if (this._netSendTimer >= hostInterval) {
          this._netSendTimer = Math.min(hostInterval, this._netSendTimer - hostInterval);
          this.physics.writeSnapshot(this._snapshotOut);
          this._snapshotOut.clk = Math.round(this.clockRemaining * 100) / 100;
          this._snapshotOut.ph = this.phase;
          this.netClient.sendSnapshot(this._snapshotOut);
        }
      } else {
        const st = this.controls.getState();
        const hasUrgentEdge = st.shootJustPressed || st.shootJustReleased || st.passPressed
          || st.throughPressed || st.loftPressed || st.chipPressed || st.skillPressed
          || st.powerPressed || st.loftThroughPressed || st.divePressed
          || st.finesseJustPressed || st.finesseJustReleased;
        const guestInterval = 1 / 25;
        if (hasUrgentEdge || this._netSendTimer >= guestInterval) {
          this._netSendTimer = hasUrgentEdge ? 0 : Math.min(guestInterval, this._netSendTimer - guestInterval);
          this._netInputOut.moveX = st.moveX;
          this._netInputOut.moveZ = st.moveZ;
          this._netInputOut.aimX = st.aimX;
          this._netInputOut.aimZ = st.aimZ;
          this._netInputOut.hasAim = st.hasAim;
          this._mapGkPovInput(this.physics.players[this.humanIndex], st, this._netInputOut);
          this._netInputOut.shootHeld = st.shootHeld;
          this._netInputOut.shootJustPressed = st.shootJustPressed;
          this._netInputOut.shootJustReleased = st.shootJustReleased;
          this._netInputOut.passPressed = st.passPressed;
          this._netInputOut.pressHeld = st.pressHeld;
          this._netInputOut.throughPressed = st.throughPressed;
          this._netInputOut.loftPressed = st.loftPressed;
          this._netInputOut.chipPressed = st.chipPressed;
          this._netInputOut.skillPressed = st.skillPressed;
          this._netInputOut.powerPressed = st.powerPressed;
          this._netInputOut.loftThroughPressed = st.loftThroughPressed;
          this._netInputOut.divePressed = st.divePressed;
          this._netInputOut.diveUp = st.diveUp;
          this._netInputOut.diveDir = st.diveDir || 0;
          this._netInputOut.finesseHeld = st.finesseHeld;
          this._netInputOut.finesseJustPressed = st.finesseJustPressed;
          this._netInputOut.finesseJustReleased = st.finesseJustReleased;
          this._netInputOut.sprintHeld = st.sprintHeld;
          this.netClient.sendInput(this._netInputOut);
          sentNetInput = true;
        }
      }
    }

    // Clear one-frame edge triggers AFTER physics and net input copied them.
    // 120/144Hz ekranda bazı karelerde fizik adımı çalışmaz; bayrakları o
    // karede silmek F/pas/şut basışlarını yutuyordu. Yalnız adım atıldıysa sil.
    if (didPhysicsStep || sentNetInput) {
      this.controls.consumeFrameEvents();
    }

    // Update 3D Scene & Render with GPU timing governor
    let alpha;
    if (this.paused) {
      alpha = 1;
    } else if (this.isOnline && !this.isHost) {
      const snapDt = Math.max(1 / 45, Math.min(0.14, this._netSnapInterval || (1 / 22)));
      alpha = Math.min(1, (this._netInterpTime || 0) / snapDt);
      this._lastNetAlpha = alpha;
    } else {
      alpha = this._accumulator / PHYSICS.FIXED_DT;
    }
    this.arena.update(this.physics, alpha, dt, this.phase === 'lobby');

    this.renderScale.begin();
    this.arena.render();
    this.renderScale.end(dt);

    // Throttled HUD & Telemetry updates
    this._syncHud(dt);
  }

  _mapGkPovInput(hp, src, dst) {
    // 1. şahıs kaleci gözündeyken joystick sağ/sol/ileri/geri bakış yönüne göre sahaya döner
    if (!hp || !(hp.isGK || this.arena?._gkCamOn) || this._fkAim) return;
    const b = this.physics.ball;
    let fwdX = b.x - hp.x;
    let fwdZ = b.z - hp.z;
    const fl = Math.hypot(fwdX, fwdZ);
    if (fl > 0.25) {
      fwdX /= fl;
      fwdZ /= fl;
    } else {
      fwdX = hp.team === MATCH.TEAM_BLUE ? 1 : -1;
      fwdZ = 0;
    }
    const rightX = -fwdZ;
    const rightZ = fwdX;
    dst.moveX = rightX * src.moveX - fwdX * src.moveZ;
    dst.moveZ = rightZ * src.moveX - fwdZ * src.moveZ;
    if (src.hasAim) {
      dst.aimX = rightX * src.aimX - fwdX * src.aimZ;
      dst.aimZ = rightZ * src.aimX - fwdZ * src.aimZ;
    }
  }

  _applyTickInputs(isFirstTick) {
    const src = this.controls.getState();
    const ti = this._tickInput;
    ti.moveX = src.moveX;
    ti.moveZ = src.moveZ;
    ti.aimX = src.aimX;
    ti.aimZ = src.aimZ;
    ti.hasAim = src.hasAim;
    ti.shootHeld = src.shootHeld;
    ti.pressHeld = src.pressHeld;
    ti.sprintHeld = src.sprintHeld;
    ti.shootJustPressed = isFirstTick ? src.shootJustPressed : false;
    ti.shootJustReleased = isFirstTick ? src.shootJustReleased : false;
    ti.passPressed = isFirstTick ? src.passPressed : false;
    ti.throughPressed = isFirstTick ? src.throughPressed : false;
    ti.loftPressed = isFirstTick ? src.loftPressed : false;
    ti.chipPressed = isFirstTick ? src.chipPressed : false;
    ti.skillPressed = isFirstTick ? Boolean(src.skillPressed) : false;
    ti.powerPressed = isFirstTick ? Boolean(src.powerPressed) : false;
    ti.loftThroughPressed = isFirstTick ? Boolean(src.loftThroughPressed) : false;
    ti.divePressed = isFirstTick ? Boolean(src.divePressed) : false;
    ti.diveUp = Boolean(src.diveUp);
    ti.diveDir = Number(src.diveDir) || 0;
    ti.finesseHeld = src.finesseHeld;
    ti.finesseJustPressed = isFirstTick ? src.finesseJustPressed : false;
    ti.finesseJustReleased = isFirstTick ? src.finesseJustReleased : false;

    const hp = this.physics.players[this.humanIndex];
    if (hp && hp.isHuman && this.phase !== 'goal') {
      this._mapGkPovInput(hp, src, ti);
      if (this._fkAim) {
        // Nişan sırasında oyuncu olduğu yerde dursun; vuruş ŞUT tuşuyla ayrıca yapılır
        ti.moveX = 0; ti.moveZ = 0;
        ti.shootHeld = false; ti.shootJustPressed = false; ti.shootJustReleased = false;
        ti.passPressed = false; ti.throughPressed = false; ti.loftPressed = false;
        ti.chipPressed = false; ti.powerPressed = false; ti.loftThroughPressed = false;
        ti.skillPressed = false; ti.finesseHeld = false; ti.finesseJustPressed = false;
        ti.finesseJustReleased = false; ti.pressHeld = false; ti.sprintHeld = false;
      }
      this.physics.setPlayerInput(this.humanIndex, ti);
      const b = this.physics.ball;
      const teamAttacking = hp.isGK
        ? hp.hasBall
        : (hp.hasBall ||
          (b.carrierIndex >= 0 && this.physics.players[b.carrierIndex]?.team === hp.team) ||
          (b.carrierIndex === -1 && b.lastPassTeam === hp.team));
      this.controls.setPossessionMode(teamAttacking ? 'attack' : 'defense');
    }

    // Apply any remote online human inputs
    if (this.isOnline && this.isHost) {
      for (let i = 0; i < 6; i++) {
        if (i === this.humanIndex) continue;
        const p = this.physics.players[i];
        if (!p.isBot && p.netId) {
          const ri = this._remoteInputs[i];
          this.physics.setPlayerInput(i, ri);
          ri.shootJustPressed = false;
          ri.shootJustReleased = false;
          ri.passPressed = false;
          ri.throughPressed = false;
          ri.loftPressed = false;
          ri.chipPressed = false;
          ri.finesseJustPressed = false;
          ri.finesseJustReleased = false;
          ri.skillPressed = false;
          ri.powerPressed = false;
          ri.loftThroughPressed = false;
          ri.divePressed = false;
        }
      }
    }
  }

  _updatePhaseTimers(dt) {
    if (this.phase === 'restart') {
      this.restartTimer -= dt;
      if (this.restartTimer <= 0) {
        if (this._fkAim) {
          this._autoExecuteSetPiece();
          return;
        }
        this._endFkAim();
        this.phase = this._preRestartPhase === 'golden_goal' ? 'golden_goal' : 'playing';
        this.controls.setEnabled(!this.paused);
        this._syncClockHud(true);
      }
      return;
    }

    if (this.phase === 'countdown') {
      this.countdownTimer -= dt;
      const beat = Math.ceil((this.countdownTimer / MATCH.COUNTDOWN_SEC) * 3);
      if (beat >= 1 && beat <= 3 && beat !== this.countdownStep) {
        this.countdownStep = beat;
        this.hud?.showCountdown?.(String(beat));
        Sfx.countdown(false);
      }
      if (this.countdownTimer <= 0) {
        this.phase = 'playing';
        this.goBannerTimer = 0.65;
        this._botKickoffDelay = 0.65;
        this.controls.setEnabled(true);
        this.hud?.showCountdown?.('BAŞLA!');
        Sfx.countdown(true);
        Sfx.whistle('kickoff');
      }
      return;
    }

    if (this.goBannerTimer > 0) {
      this.goBannerTimer -= dt;
      if (this.goBannerTimer <= 0) {
        this.goBannerTimer = 0;
        this.hud?.hideCountdown?.();
      }
    }

    if (this.phase === 'goal') {
      this.goalTimer -= dt;
      if (this.goalTimer <= 0) {
        this.hud?.hideGoalBanner?.();
        if (this._wasGoldenGoalFinish) {
          this._wasGoldenGoalFinish = false;
          this._finishMatch();
          return;
        }
        const kickOffTeam = this.lastScoringTeam === MATCH.TEAM_BLUE ? MATCH.TEAM_RED : MATCH.TEAM_BLUE;
        this.physics.resetKickoff(kickOffTeam);
        if (!this.isOnline && !this.freePlay) {
          this.humanIndex = 0;
          for (let i = 0; i < 6; i++) {
            this.physics.players[i].isHuman = i === 0;
            this.physics.players[i].isBot = i !== 0;
          }
          this.arena.syncPlayerLabels(this.physics.players);
        }
        this.ai.reset();
        this.phase = 'playing';
        if (!this.freePlay) {
          this._beginCountdown();
        }
      }
      return;
    }

    if (this.phase === 'playing' && !this.freePlay) {
      this.clockRemaining = Math.max(0, this.clockRemaining - dt);
      if (this.clockRemaining <= 0) {
        if (this.physics.scoreBlue === this.physics.scoreRed) {
          this.phase = 'golden_goal';
          this.hud?.showToast?.('⚡ ALTIN GOL! İlk gol atan kazanır!', 'gold', 3200);
          Sfx.whistle('kickoff');
          this._syncClockHud(true);
        } else {
          this._finishMatch();
        }
      }
    }
  }

  _syncHud(dt) {
    if (!this.hud) return;

    if (this.phase === 'playing' || this.phase === 'golden_goal' || this.phase === 'restart') {
      this.hud.updateMiniRadar?.(dt, this.physics.players, this.physics.ball, this.humanIndex);
    }
    if (this._practice) this._pollPractice(dt);

    // Antrenman görevi ilerlemesi (serbest oyunda ilk sefer)
    if (this._drill) {
      const hp = this.physics.players[this.humanIndex];
      if (hp) {
        this._drill.move += Math.hypot(hp.x - this._drill.lx, hp.z - this._drill.lz);
        this._drill.lx = hp.x;
        this._drill.lz = hp.z;
      }
      if (this.physics.ball.shotStyle === 'chip') this._drill.chip = true;
    }

    // Meters (dirty-checked inside HUD)
    if (this.phase !== 'lobby') {
      const hp = this.physics.players[this.humanIndex];
      this._metersObj.stamina = hp ? hp.stamina : 100;
      this._metersObj.kickCharge = hp ? hp.kickCharge : 0;
      this.hud.updateMeters?.(this._metersObj);
    }

    this._hudSyncTimer += dt;
    if (this._hudSyncTimer >= 0.12) {
      this._hudSyncTimer = 0;
      this._perfObj.fps = this.renderScale.fps;
      this._perfObj.frameMs = this.renderScale.avgMs;
      this._perfObj.pingMs = this.netClient && this.netClient.connected ? this.netClient.pingMs : null;
      this._perfObj.renderScale = this.renderScale.current;
      this.hud.updatePerf?.(this._perfObj);

      this._syncClockHud(false);

      if (this._drill) {
        const hp2 = this.physics.players[this.humanIndex];
        const steps = [
          { label: '🏃 Hareket et (3m)', done: this._drill.move >= 3 },
          { label: '⚽ Şut çek ×2', done: hp2 ? hp2.stats.shots >= 2 : false },
          { label: '🎯 Pas ver', done: hp2 ? hp2.stats.passes >= 1 : false },
          { label: '🪂 Aşırtma dene (kaleye yakın)', done: this._drill.chip },
        ];
        this.hud?.updateDrill?.(steps);
        if (steps.every((s) => s.done)) {
          this._drill = null;
          this.hud?.hideDrill?.();
          this.hud?.showToast?.('✅ Antrenman görevi bitti! Artık her şeyi biliyorsun.', 'success', 3200);
          try { localStorage.setItem('hexarena_drill_done', '1'); } catch { /* yoksay */ }
        }
      }
    }
  }

  destroy() {
    this.stop();
    this._disposeViewport?.();
    window.removeEventListener('pointerdown', this._onFkDown);
    window.removeEventListener('pointermove', this._onFkMove);
    window.removeEventListener('pointerup', this._onFkUp);
    window.removeEventListener('pointercancel', this._onFkUp);
    this.controls.destroy();
    this.arena.destroy();
  }
}
