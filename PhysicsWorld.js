/**
 * HexArena 3D v2 — PES-Style 120Hz Ball-Possession, Dribbling, Passing & Tackling Physics
 * Zero per-tick heap allocations. 2x swept collision substeps (240Hz effective).
 */
import { PITCH, PHYSICS, MATCH } from '../core/Constants.js';

const CORNER_CX = PITCH.HALF_W - PITCH.CORNER_RADIUS;
const CORNER_CZ = PITCH.HALF_H - PITCH.CORNER_RADIUS;
const GOAL_BACK_X = PITCH.HALF_W + PITCH.GOAL_DEPTH;
const MAX_EVENTS = 32;
// Normalises the speed-scaled Magnus term so a tuned spinY of +-12.5 reads as a
// strong, playable banana curl instead of a physics-breaking loop.
const MAGNUS_SPEED_NORM = PHYSICS.MAGNUS_SPEED_NORM;

const BLUE_NAMES = ['Kaptan', 'Kuzey', 'Atlas'];
const RED_NAMES = ['Vortex', 'Pars', 'Titan'];

function createInputSlot() {
  return {
    moveX: 0,
    moveZ: 0,
    aimX: 1,
    aimZ: 0,
    hasAim: false,
    shootHeld: false,
    shootJustPressed: false,
    shootJustReleased: false,
    passPressed: false,
    pressHeld: false,
    throughPressed: false,
    loftPressed: false,
    sprintHeld: false,
    finesseHeld: false,
    finesseJustPressed: false,
    finesseJustReleased: false,
    chipPressed: false,
    skillPressed: false,
    powerPressed: false,
    loftThroughPressed: false,
    divePressed: false,
    diveUp: false,
    diveDir: 0,
    slidePressed: false,
  };
}

function createPlayer(index) {
  const isBlue = index < 3;
  const slot = index % 3;
  return {
    index,
    id: `p${index}`,
    netId: null,
    name: isBlue ? BLUE_NAMES[slot] : RED_NAMES[slot],
    team: isBlue ? MATCH.TEAM_BLUE : MATCH.TEAM_RED,
    slot,
    isGK: slot === 2,
    isHuman: index === 0,
    isBot: index !== 0,
    active: true,
    x: 0,
    y: 0,
    z: 0,
    prevX: 0,
    prevY: 0,
    prevZ: 0,
    vx: 0,
    vz: 0,
    r: PHYSICS.PLAYER_RADIUS,
    mass: PHYSICS.PLAYER_MASS,
    invMass: 1 / PHYSICS.PLAYER_MASS,
    facingX: isBlue ? 1 : -1,
    facingZ: 0,
    aimX: isBlue ? 1 : -1,
    aimZ: 0,
    stamina: PHYSICS.STAMINA_MAX,
    sprintExhausted: false,
    kickCharge: 0,
    shootHeld: false,
    prevShootHeld: false,
    trapLockTimer: 0,
    stunTimer: 0,
    slideTimer: 0,
    slideCooldown: 0,
    slideDirX: isBlue ? 1 : -1,
    slideDirZ: 0,
    tackleCooldown: 0,
    contestCooldown: 0,
    prevPressHeld: false,
    skillCooldown: 0,
    yellowCards: 0,
    sinBinTimer: 0,
    skillTimer: 0,
    diveTimer: 0,
    diveCooldown: 0,
    diveUpNow: false,
    chaseBallTimer: 0,
    passCallTimer: 0,
    passCallType: '', // Pro-Clubs call: 'pass' | 'through' | 'loft' | 'shoot'
    penaltyEmitted: false,
    speedScale: 1,
    // Pre-input buffer (one-touch pass / shot / loft)
    bufferedAction: '', // '' | 'pass' | 'through' | 'loft' | 'shoot'
    bufferedTimer: 0,
    bufferedCharge: 0,
    // Animation state for articulated 3D footballers
    stridePhase: index * 0.9,
    speedNorm: 0,
    kickAnim: 0,
    hasBall: false,
    aiRole: slot === 2 ? 'GK' : slot === 1 ? 'PIVOT' : 'STRIKER',
    stats: {
      goals: 0,
      assists: 0,
      saves: 0,
      shots: 0,
      passes: 0,
      touches: 0,
      maxShotKmh: 0,
    },
  };
}

function createEventSlot() {
  return {
    type: '',
    x: 0,
    y: 0,
    z: 0,
    power: 0,
    speedKmh: 0,
    team: '',
    playerIndex: -1,
    playerId: '',
    targetIndex: -1,
    isPass: false,
    isLoft: false,
    ownGoal: false,
    callType: '',
  };
}

export class PhysicsWorld {
  constructor(callbacks = {}) {
    this.callbacks = {
      onKick: callbacks.onKick || null,
      onPostHit: callbacks.onPostHit || null,
      onWallHit: callbacks.onWallHit || null,
      onGoal: callbacks.onGoal || null,
      onSave: callbacks.onSave || null,
      onPassCall: callbacks.onPassCall || null,
      onPassConfirmed: callbacks.onPassConfirmed || null,
      onTackle: callbacks.onTackle || null,
      onPenalty: callbacks.onPenalty || null,
      onSetPiece: callbacks.onSetPiece || null,
      onSkill: callbacks.onSkill || null,
      onFreeKick: callbacks.onFreeKick || null,
    };

    this.players = new Array(6);
    this.inputs = new Array(6);
    for (let i = 0; i < 6; i++) {
      this.players[i] = createPlayer(i);
      this.inputs[i] = createInputSlot();
    }

    this.ball = {
      x: 0,
      y: 0,
      z: 0,
      prevX: 0,
      prevY: 0,
      prevZ: 0,
      vx: 0,
      vy: 0,
      vz: 0,
      spinY: 0,
      rotX: 0,
      rotY: 0,
      rotZ: 0,
      r: PHYSICS.BALL_RADIUS,
      mass: PHYSICS.BALL_MASS,
      invMass: 1 / PHYSICS.BALL_MASS,
      carrierIndex: -1,
      lastPassTeam: '',
      dribblePhase: 0,
      shotStyle: '', // 'power' | 'finesse' | 'chip' | ''
    };

    this.posts = [
      { x: -PITCH.HALF_W, z: -PITCH.GOAL_HALF_W },
      { x: -PITCH.HALF_W, z: PITCH.GOAL_HALF_W },
      { x: PITCH.HALF_W, z: -PITCH.GOAL_HALF_W },
      { x: PITCH.HALF_W, z: PITCH.GOAL_HALF_W },
    ];

    this.events = new Array(MAX_EVENTS);
    for (let i = 0; i < MAX_EVENTS; i++) {
      this.events[i] = createEventSlot();
    }
    this.eventCount = 0;

    this.scoreBlue = 0;
    this.scoreRed = 0;
    this.tickCount = 0;
    this.goalLocked = false;
    this.freePlay = false;
    this.setPieceLock = '';
    this.setPieceGraceTimer = 0;

    this.lastTouchIndex = -1;
    this.prevTouchIndex = -1;
    this.lastShotIndex = -1;
    this.lastShotSpeedKmh = 0;
    this.intendedReceiverIndex = -1;
    this.teamPressBlueTimer = 0;
    this.teamPressRedTimer = 0;

    this.bluePossessionTicks = 0;
    this.redPossessionTicks = 0;

    this._kickDir = { x: 1, z: 0 };
    this._passResult = { index: -1, leadX: 0, leadZ: 0, dist: 0 };
  }

  setCallbacks(callbacks = {}) {
    this.callbacks.onKick = callbacks.onKick || null;
    this.callbacks.onPostHit = callbacks.onPostHit || null;
    this.callbacks.onWallHit = callbacks.onWallHit || null;
    this.callbacks.onGoal = callbacks.onGoal || null;
    this.callbacks.onSave = callbacks.onSave || null;
    this.callbacks.onPassCall = callbacks.onPassCall || null;
    this.callbacks.onPassConfirmed = callbacks.onPassConfirmed || null;
    this.callbacks.onTackle = callbacks.onTackle || null;
    this.callbacks.onPenalty = callbacks.onPenalty || null;
    this.callbacks.onSetPiece = callbacks.onSetPiece || null;
    this.callbacks.onSkill = callbacks.onSkill || null;
    this.callbacks.onFreeKick = callbacks.onFreeKick || null;
  }

  setHumanPlayerName(name) {
    const clean = typeof name === 'string' && name.trim() ? name.trim().slice(0, 16) : 'Kaptan';
    this.players[0].name = clean;
  }

  setPlayerInput(index, src) {
    if (index < 0 || index >= 6 || !src) return;
    const dst = this.inputs[index];
    dst.moveX = src.moveX || 0;
    dst.moveZ = src.moveZ || 0;
    dst.aimX = src.aimX !== undefined ? src.aimX : dst.aimX;
    dst.aimZ = src.aimZ !== undefined ? src.aimZ : dst.aimZ;
    dst.hasAim = Boolean(src.hasAim);
    dst.shootHeld = Boolean(src.shootHeld ?? src.kickHeld);
    if (src.shootJustPressed || src.kickJustPressed) dst.shootJustPressed = true;
    if (src.shootJustReleased || src.kickJustReleased) dst.shootJustReleased = true;
    if (src.passPressed) dst.passPressed = true;
    dst.pressHeld = Boolean(src.pressHeld);
    if (src.throughPressed) dst.throughPressed = true;
    if (src.loftPressed) dst.loftPressed = true;
    dst.sprintHeld = Boolean(src.sprintHeld);
    dst.finesseHeld = Boolean(src.finesseHeld);
    dst.finesseJustPressed = !!src.finesseJustPressed;
    dst.finesseJustReleased = !!src.finesseJustReleased;
    dst.chipPressed = !!src.chipPressed;
    if (src.skillPressed) dst.skillPressed = true;
    if (src.powerPressed) dst.powerPressed = true;
    if (src.loftThroughPressed) dst.loftThroughPressed = true;
    if (src.divePressed) dst.divePressed = true;
    if (src.slidePressed) dst.slidePressed = true;
    dst.diveUp = Boolean(src.diveUp);
    dst.diveDir = Number(src.diveDir) || 0;
  }

  resetMatch(freePlay = false) {
    this.freePlay = Boolean(freePlay);
    for (let i = 0; i < 6; i++) {
      this.players[i].yellowCards = 0;
      this.players[i].sinBinTimer = 0;
    }
    this.scoreBlue = 0;
    this.scoreRed = 0;
    this.tickCount = 0;
    this.goalLocked = false;
    this.bluePossessionTicks = 0;
    this.redPossessionTicks = 0;
    this.lastTouchIndex = -1;
    this.prevTouchIndex = -1;
    this.lastShotIndex = -1;
    this.lastShotSpeedKmh = 0;
    this.intendedReceiverIndex = -1;
    this.teamPressBlueTimer = 0;
    this.teamPressRedTimer = 0;

    for (let i = 0; i < 6; i++) {
      const p = this.players[i];
      p.stats.goals = 0;
      p.stats.assists = 0;
      p.stats.saves = 0;
      p.stats.shots = 0;
      p.stats.passes = 0;
      p.stats.touches = 0;
      p.stats.maxShotKmh = 0;
      if (freePlay) {
        p.active = i === 0 || i === 5; // human + red goalkeeper in free practice
      } else {
        p.active = true;
      }
    }

    this.resetKickoff(MATCH.TEAM_BLUE);
  }

  resetKickoff(kickOffTeam = MATCH.TEAM_BLUE) {
    this.goalLocked = false;
    this.setPieceLock = '';
    this.setPieceGraceTimer = 0;
    this.eventCount = 0;
    this.intendedReceiverIndex = -1;

    const b = this.ball;
    b.x = 0;
    b.y = 0;
    b.z = 0;
    b.prevX = 0;
    b.prevY = 0;
    b.prevZ = 0;
    b.vx = 0;
    b.vy = 0;
    b.vz = 0;
    b.spinY = 0;
    b.carrierIndex = -1;
    b.lastPassTeam = '';
    b.shotStyle = '';

    // 3v3 Kickoff formations on 60m x 38m pitch
    const blueSpotsX = kickOffTeam === MATCH.TEAM_BLUE ? [-1.8, -11.5, -26.8] : [-5.5, -13.5, -26.8];
    const blueSpotsZ = [0, 5.8, 0];
    const redSpotsX = kickOffTeam === MATCH.TEAM_RED ? [1.8, 11.5, 26.8] : [5.5, 13.5, 26.8];
    const redSpotsZ = [0, -5.8, 0];

    for (let i = 0; i < 6; i++) {
      const p = this.players[i];
      const isBlue = i < 3;
      const slot = i % 3;
      const sx = isBlue ? blueSpotsX[slot] : redSpotsX[slot];
      const sz = isBlue ? blueSpotsZ[slot] : redSpotsZ[slot];
      p.x = sx;
      p.y = 0;
      p.z = sz;
      p.prevX = sx;
      p.prevY = 0;
      p.prevZ = sz;
      p.vx = 0;
      p.vz = 0;
      p.facingX = isBlue ? 1 : -1;
      p.facingZ = 0;
      p.aimX = isBlue ? 1 : -1;
      p.aimZ = 0;
      p.stamina = PHYSICS.STAMINA_MAX;
      p.sprintExhausted = false;
      p.kickCharge = 0;
      p.shootHeld = false;
      p.prevShootHeld = false;
      p.trapLockTimer = 0;
      p.stunTimer = 0;
      p.slideTimer = 0;
      p.slideCooldown = 0;
      p.skillCooldown = 0;
      p.skillTimer = 0;
      p.diveTimer = 0;
      p.diveCooldown = 0;
      p.diveUpNow = false;
      p.tackleCooldown = 0;
      p.contestCooldown = 0;
      p.prevPressHeld = false;
      p.chaseBallTimer = 0;
      p.passCallTimer = 0;
      p.passCallType = '';
      p.penaltyEmitted = false;
      p.speedScale = 1;
      p.bufferedAction = '';
      p.bufferedTimer = 0;
      p.kickAnim = 0;
      p.hasBall = false;
      p.speedNorm = 0;

      const inp = this.inputs[i];
      inp.moveX = 0;
      inp.moveZ = 0;
      inp.shootHeld = false;
      inp.shootJustPressed = false;
      inp.shootJustReleased = false;
      inp.passPressed = false;
      inp.pressHeld = false;
      inp.throughPressed = false;
      inp.loftPressed = false;
      inp.sprintHeld = false;
      inp.finesseHeld = false;
      inp.finesseJustPressed = false;
      inp.finesseJustReleased = false;
      inp.chipPressed = false;
      inp.skillPressed = false;
      inp.powerPressed = false;
      inp.loftThroughPressed = false;
      inp.divePressed = false;
      inp.diveUp = false;
      inp.slidePressed = false;
    }
  }

  _emit(type, x, y, z, power, speedKmh, team, playerIndex, targetIndex, isPass, isLoft, ownGoal, callType) {
    if (this.eventCount >= MAX_EVENTS) return;
    const ev = this.events[this.eventCount++];
    ev.type = type;
    ev.x = x;
    ev.y = y;
    ev.z = z;
    ev.power = power;
    ev.speedKmh = speedKmh;
    ev.team = team;
    ev.playerIndex = playerIndex;
    ev.playerId = playerIndex >= 0 ? this.players[playerIndex].id : '';
    ev.targetIndex = targetIndex;
    ev.isPass = Boolean(isPass);
    ev.isLoft = Boolean(isLoft);
    ev.ownGoal = Boolean(ownGoal);
    ev.callType = callType || '';
  }

  flushEvents() {
    try {
      for (let i = 0; i < this.eventCount; i++) {
        const ev = this.events[i];
        const cb = this.callbacks[ev.type];
        if (cb) cb(ev);
      }
    } finally {
      this.eventCount = 0;
    }
  }

  step(dt = PHYSICS.FIXED_DT, allowGoalCheck = true) {
    this.tickCount++;
    const b = this.ball;

    for (let i = 0; i < 6; i++) {
      const p = this.players[i];
      p.prevX = p.x;
      p.prevY = p.y;
      p.prevZ = p.z;
    }
    b.prevX = b.x;
    b.prevY = b.y;
    b.prevZ = b.z;

    if (this.teamPressBlueTimer > 0) this.teamPressBlueTimer = Math.max(0, this.teamPressBlueTimer - dt);
    if (this.teamPressRedTimer > 0) this.teamPressRedTimer = Math.max(0, this.teamPressRedTimer - dt);
    if (this.setPieceGraceTimer > 0) this.setPieceGraceTimer = Math.max(0, this.setPieceGraceTimer - dt);
    for (let i = 0; i < 6; i++) {
      const sp = this.players[i];
      if (sp.sinBinTimer > 0) {
        sp.sinBinTimer = Math.max(0, sp.sinBinTimer - dt);
        if (sp.sinBinTimer <= 0) {
          sp.active = true;
          sp.x = 0;
          sp.z = sp.team === MATCH.TEAM_BLUE ? -PITCH.HALF_H + 1.2 : PITCH.HALF_H - 1.2;
          sp.vx = 0; sp.vz = 0;
        }
      }
    }

    // 1. Update players, ball-possession actions, or defensive tackles
    this._updatePlayersAndActions(dt);

    // 2. Sub-stepped swept collision & carrier dribbling integration
    const subDt = dt / PHYSICS.SUBSTEPS;
    const playerDamp = Math.pow(PHYSICS.PLAYER_DAMPING, subDt * 60);
    const ballDamp = Math.pow(PHYSICS.BALL_DAMPING, subDt * 60);

    for (let s = 0; s < PHYSICS.SUBSTEPS; s++) {
      this._integrateSubstep(subDt, playerDamp, ballDamp);
    }

    // 3. Ball visual spin & possession stats
    const bSpeed = Math.hypot(b.vx, b.vz);
    if (bSpeed > 0.05) {
      b.rotZ -= (b.vx * dt) / b.r;
      b.rotX += (b.vz * dt) / b.r;
    }
    b.rotY += b.spinY * dt;

    if (b.carrierIndex >= 0) {
      if (this.players[b.carrierIndex].team === MATCH.TEAM_BLUE) this.bluePossessionTicks++;
      else this.redPossessionTicks++;
    } else if (b.x < -1.0) {
      this.bluePossessionTicks++;
    } else if (b.x > 1.0) {
      this.redPossessionTicks++;
    }

    // 4. Consume edge triggers
    for (let i = 0; i < 6; i++) {
      const inp = this.inputs[i];
      inp.shootJustPressed = false;
      inp.shootJustReleased = false;
      inp.passPressed = false;
      inp.throughPressed = false;
      inp.loftPressed = false;
      inp.finesseJustPressed = false;
      inp.finesseJustReleased = false;
      inp.chipPressed = false;
      inp.skillPressed = false;
      inp.powerPressed = false;
      inp.loftThroughPressed = false;
      inp.divePressed = false;
      inp.diveUp = false;
      inp.slidePressed = false;
    }

    // 5. Goal check & flush queued callbacks (onGoal, onKick, onPassConfirmed, etc.)
    if (allowGoalCheck && !this.goalLocked) {
      this._checkGoal();
    }
    if (allowGoalCheck && !this.goalLocked) {
      this._checkOutOfPlay();
    }
    this.flushEvents();
  }

  _updatePlayersAndActions(dt) {
    const b = this.ball;

    for (let i = 0; i < 6; i++) {
      const p = this.players[i];
      if (!p.active) continue;
      const inp = this.inputs[i];

      if (p.trapLockTimer > 0) p.trapLockTimer = Math.max(0, p.trapLockTimer - dt);
      if (p.stunTimer > 0) p.stunTimer = Math.max(0, p.stunTimer - dt);
      if (p.slideTimer > 0) p.slideTimer = Math.max(0, p.slideTimer - dt);
      if (p.slideCooldown > 0) p.slideCooldown = Math.max(0, p.slideCooldown - dt);
      if (p.skillCooldown > 0) p.skillCooldown = Math.max(0, p.skillCooldown - dt);
      if (p.skillTimer > 0) p.skillTimer = Math.max(0, p.skillTimer - dt);
      if (p.diveTimer > 0) p.diveTimer = Math.max(0, p.diveTimer - dt);
      if (p.diveCooldown > 0) p.diveCooldown = Math.max(0, p.diveCooldown - dt);
      if (p.tackleCooldown > 0) p.tackleCooldown = Math.max(0, p.tackleCooldown - dt);
      if (p.contestCooldown > 0) p.contestCooldown = Math.max(0, p.contestCooldown - dt);
      if (p.chaseBallTimer > 0) p.chaseBallTimer = Math.max(0, p.chaseBallTimer - dt);
      if (p.passCallTimer > 0) p.passCallTimer = Math.max(0, p.passCallTimer - dt);
      if (p.bufferedTimer > 0) {
        p.bufferedTimer -= dt;
        if (p.bufferedTimer <= 0) {
          p.bufferedAction = '';
          p.bufferedCharge = 0;
        }
      }
      if (p.kickAnim > 0) p.kickAnim = Math.max(0, p.kickAnim - dt * 4.2);

      p.hasBall = b.carrierIndex === i;
      // Timed press: yalnız iyi zamanlanmış basış topu alır (tutmak otomatik çalmaz)
      const pressEdge = inp.passPressed || (inp.pressHeld && !p.prevPressHeld);
      p.prevPressHeld = inp.pressHeld;

      // Turn rates overhauled for snappiness
      const mLen = Math.hypot(inp.moveX, inp.moveZ);
      if (p.slideTimer <= 0 && p.stunTimer <= 0 && mLen > 0.08) {
        const tx = inp.moveX / mLen;
        const tz = inp.moveZ / mLen;
        const turnRate = p.hasBall ? (inp.sprintHeld ? 15.0 : 24.0) : 18.0;
        const blend = Math.min(1, turnRate * dt);
        const fx = p.facingX + (tx - p.facingX) * blend;
        const fz = p.facingZ + (tz - p.facingZ) * blend;
        const fLen = Math.hypot(fx, fz) || 1;
        p.facingX = fx / fLen;
        p.facingZ = fz / fLen;
      }

      const aimLen = Math.hypot(inp.aimX, inp.aimZ);
      if (inp.hasAim && aimLen > 0.01) {
        p.aimX = inp.aimX / aimLen;
        p.aimZ = inp.aimZ / aimLen;
      } else {
        p.aimX = p.facingX;
        p.aimZ = p.facingZ;
      }

      // Stamina
      const isSprinting = inp.sprintHeld && mLen > 0.08 && !p.sprintExhausted && p.stamina > 0.5 && p.stunTimer <= 0;
      if (isSprinting) {
        p.stamina -= PHYSICS.STAMINA_DRAIN_PER_SEC * dt;
        if (p.stamina <= 0) {
          p.stamina = 0;
          p.sprintExhausted = true;
        }
      } else {
        p.stamina = Math.min(PHYSICS.STAMINA_MAX, p.stamina + PHYSICS.STAMINA_REGEN_PER_SEC * dt);
        if (p.sprintExhausted && p.stamina >= 18) p.sprintExhausted = false;
      }

      // Stride animation phase
      const pSpd = Math.hypot(p.vx, p.vz);
      p.speedNorm = Math.min(1.25, pSpd / PHYSICS.PLAYER_BASE_SPEED);
      if (pSpd > 0.25 && p.slideTimer <= 0) {
        p.stridePhase += pSpd * dt * 1.95;
      }

      // --- POSSESSION & ATTACKING / DEFENDING ACTIONS ---
      if (p.stunTimer > 0) {
        p.kickCharge = 0;
        p.shootHeld = false;
        p.prevShootHeld = false;
        continue;
      }

      // Shoot / finesse charge handling (parmak bırakılana kadar patlamaz; swipe çakışmaz)
      const shootHeld = inp.shootHeld;
      const finesseHeld = inp.finesseHeld;
      if ((shootHeld || finesseHeld || (inp.pressHeld && p.hasBall)) && (p.hasBall || this._canOneTouch(p))) {
        p.kickCharge = Math.min(1, p.kickCharge + dt / PHYSICS.KICK_CHARGE_TIME);
      }
      const shootReleased = inp.shootJustReleased || (p.prevShootHeld && !shootHeld);
      // Finesse fires on its own button release, or as a modifier released together with shoot
      const finesseReleased = inp.finesseJustReleased || (finesseHeld && shootReleased);
      p.shootHeld = shootHeld;
      p.prevShootHeld = shootHeld;

      // Kaleci atlayışı: özel 1. şahıs kaleci tuşları (⬅️ SOLA UÇ / ➡️ SAĞA UÇ / 🧤 KURTAR)
      const gkDiveTrigger = p.isGK && !p.hasBall && (inp.divePressed || (p.isHuman && (inp.shootJustPressed || inp.passPressed)));
      if (gkDiveTrigger && p.diveCooldown <= 0 && p.stunTimer <= 0) {
        const b = this.ball;
        const dmLen = Math.hypot(inp.moveX, inp.moveZ);
        let ddx = dmLen > 0.1 ? inp.moveX / dmLen : 0;
        let ddz = dmLen > 0.1 ? inp.moveZ / dmLen : (b.z >= p.z ? 1 : -1);
        let upDive = Boolean(inp.diveUp);
        if (p.isHuman) {
          const toMe = (p.x - b.x) * b.vx > 0;
          let targetZ = b.z;
          let predY = b.y;
          if (toMe && Math.abs(b.vx) > 2.5) {
            const tArr = Math.max(0, Math.min(0.85, (p.x - b.x) / b.vx));
            targetZ = Math.max(-PITCH.GOAL_HALF_W + 0.25, Math.min(PITCH.GOAL_HALF_W - 0.25, b.z + b.vz * tArr));
            predY = Math.max(0, b.y + b.vy * tArr - 0.5 * PHYSICS.BALL_GRAVITY * tArr * tArr);
          }
          // 1. şahıs ekran sağ vektörü: Mavi kaleci (+X'e bakar) için sağ=+Z, Kırmızı (-X'e bakar) için sağ=-Z
          const screenRightZ = p.team === MATCH.TEAM_BLUE ? 1 : -1;
          const explicitDir = Number(inp.diveDir) || 0;
          if (explicitDir !== 0) {
            ddx = 0;
            ddz = explicitDir * screenRightZ;
          } else {
            const dzBall = targetZ - p.z;
            const bSignZ = Math.abs(dzBall) > 0.12 ? Math.sign(dzBall) : ddz;
            ddx = 0;
            ddz = bSignZ;
          }
          if (predY > 1.2 || b.y > 1.3 || b.vy > 2.6) upDive = true;
        }
        const diveBoost = p.isHuman ? 13.5 : (upDive ? 7.5 : 10.5);
        p.vx = ddx * diveBoost;
        p.vz = ddz * diveBoost;
        p.diveTimer = p.isHuman ? 0.44 : 0.36;
        p.diveCooldown = p.isHuman ? 0.48 : 0.85;
        p.diveUpNow = upDive;
        p.kickAnim = 1.0;
        this._emit('onSkill', p.x, 0.6, p.z, 0.5, 0, p.team, p.index, -1, false, false, false);
      }

      if (p.hasBall) {
        // Player HAS the ball -> execute PES attacking actions immediately!
        if (inp.skillPressed && p.skillCooldown <= 0) {
          this._executeSkill(p);
        } else if (inp.passPressed || p.bufferedAction === 'pass') {
          this._executeGroundPass(p);
          p.bufferedAction = '';
          p.kickCharge = 0;
        } else if (inp.throughPressed || p.bufferedAction === 'through') {
          this._executeThroughBall(p);
          p.bufferedAction = '';
          p.kickCharge = 0;
        } else if (inp.loftThroughPressed) {
          // ARA PAS swipe-up = havadan ara pas (koşu yoluna, havada)
          this._executeLoftedThrough(p);
          p.bufferedAction = '';
          p.kickCharge = 0;
        } else if (inp.chipPressed || inp.loftPressed || p.bufferedAction === 'chip' || p.bufferedAction === 'loft') {
          // ŞUT swipe-up (chip only) = deliberate chip shot; PAS swipe-up / both flags = situational chip-or-loft.
          const forceChip = (inp.chipPressed && !inp.loftPressed);
          const forceLoft = (inp.loftPressed && !inp.chipPressed) || p.bufferedAction === 'loft';
          this._executeLoftOrChip(p, p.kickCharge, forceChip, forceLoft);
          p.bufferedAction = '';
          p.kickCharge = 0;
        } else if (inp.powerPressed) {
          // ŞUT swipe-right = max-power shot
          this._executePesShot(p, 1);
          p.bufferedAction = '';
          p.kickCharge = 0;
        } else if (finesseReleased || p.bufferedAction === 'finesse') {
          const chg = p.bufferedAction === 'finesse' ? p.bufferedCharge : p.kickCharge;
          this._executeFinesseShot(p, chg);
          p.bufferedAction = '';
          p.kickCharge = 0;
        } else if (shootReleased || p.bufferedAction === 'shoot') {
          const chg = p.bufferedAction === 'shoot' ? p.bufferedCharge : p.kickCharge;
          this._executePesShot(p, chg);
          p.bufferedAction = '';
          p.kickCharge = 0;
        }
      } else {
        // Player does NOT have the ball
        // Hava topu kafa vuruşu / vole (b.y: 0.65m - 2.30m)
        if (b.carrierIndex === -1 && b.y >= 0.65 && b.y <= 2.30 && !p.isGK && p.trapLockTimer <= 0 && (inp.shootJustPressed || shootReleased || inp.passPressed)) {
          const adx = b.x - p.x;
          const adz = b.z - p.z;
          if (Math.hypot(adx, adz) <= 1.75) {
            const isHeader = b.y > 1.25;
            const oppGoalX = p.team === MATCH.TEAM_BLUE ? PITCH.HALF_W : -PITCH.HALF_W;
            let kx = p.aimX;
            let kz = p.aimZ;
            if (inp.shootJustPressed || shootReleased) {
              const gx = oppGoalX - p.x;
              const gz = (Math.max(-3.3, Math.min(3.3, p.aimZ * 4.2))) - p.z;
              const gl = Math.hypot(gx, gz) || 1;
              kx = kx * 0.55 + (gx / gl) * 0.45;
              kz = kz * 0.55 + (gz / gl) * 0.45;
              const kl = Math.hypot(kx, kz) || 1;
              kx /= kl; kz /= kl;
            }
            const spd = isHeader ? 22.5 : 26.5;
            const vy = isHeader ? Math.max(-1.8, 0.9 - (b.y - 1.25) * 1.4) : 2.6;
            b.vx = kx * spd + p.vx * 0.22;
            b.vz = kz * spd + p.vz * 0.22;
            b.vy = vy;
            b.spinY = 0;
            b.shotStyle = 'power';
            b.lastPassTeam = inp.passPressed ? p.team : '';
            p.facingX = kx; p.facingZ = kz;
            p.kickAnim = 1.0;
            p.trapLockTimer = 0.28;
            p.kickCharge = 0;
            this._recordTouch(p, !inp.passPressed, kx, kz, spd);
            this._emit('onAerial', b.x, b.y, b.z, 0.85, Math.round(spd * 3.6), p.team, p.index, -1, false, false, false, isHeader ? 'header' : 'volley');
            continue;
          }
        }
        const teamHasBall = b.carrierIndex >= 0 && this.players[b.carrierIndex].team === p.team;
        const incomingFriendly = b.carrierIndex === -1 && b.lastPassTeam === p.team && this._canOneTouch(p);
        
        if (incomingFriendly) {
          // Pre-input buffering for silky PES 1-touch passes/shots
          if (inp.passPressed) {
            p.bufferedAction = 'pass';
            p.bufferedTimer = 0.42;
          } else if (inp.throughPressed) {
            p.bufferedAction = 'through';
            p.bufferedTimer = 0.42;
          } else if (inp.chipPressed) {
            p.bufferedAction = 'chip';
            p.bufferedTimer = 0.42;
          } else if (inp.loftPressed) {
            p.bufferedAction = 'loft';
            p.bufferedTimer = 0.42;
          } else if (finesseReleased) {
            p.bufferedAction = 'finesse';
            p.bufferedCharge = Math.max(0.30, p.kickCharge);
            p.bufferedTimer = 0.42;
            p.kickCharge = 0;
          } else if (shootReleased) {
            p.bufferedAction = 'shoot';
            p.bufferedCharge = Math.max(0.22, p.kickCharge);
            p.bufferedTimer = 0.42;
            p.kickCharge = 0;
          }
        } else if (teamHasBall) {
          // Pro-Clubs teammate call: action button asks the bot carrier to do something
          let callType = '';
          if (inp.passPressed) callType = 'pass';
          else if (inp.throughPressed) callType = 'through';
          else if (inp.loftPressed || inp.chipPressed) callType = 'loft';
          else if (inp.shootJustPressed || shootReleased) callType = 'shoot';

          if (callType) {
            p.passCallTimer = 1.6;
            p.passCallType = callType;
            this._emit('onPassCall', p.x, 0.5, p.z, 1, 0, p.team, p.index, b.carrierIndex, false, callType === 'loft', false, callType);
            // Human calls are obeyed by the AI carrier
            if (p.isHuman) {
              const botCarrier = this.players[b.carrierIndex];
              if (botCarrier && botCarrier.isBot) {
                botCarrier.bufferedAction = callType;
                botCarrier.bufferedTimer = 0.6;
                botCarrier.bufferedCharge = 0.62;
              }
            }
          }
          p.kickCharge = 0;
        } else {
          // DEFENDING MODE
          p.kickCharge = 0;
          // Jockey assist: holding press squares the defender up to the carrier
          if (inp.pressHeld && b.carrierIndex >= 0 && p.stunTimer <= 0) {
            const carrier = this.players[b.carrierIndex];
            if (carrier && carrier.team !== p.team) {
              const dX = b.x - p.x;
              const dZ = b.z - p.z;
              const dLen = Math.hypot(dX, dZ);
              if (dLen > 0.05) {
                const blend = Math.min(1, 14 * dt);
                p.facingX += (dX / dLen - p.facingX) * blend;
                p.facingZ += (dZ / dLen - p.facingZ) * blend;
                const fLen = Math.hypot(p.facingX, p.facingZ) || 1;
                p.facingX /= fLen;
                p.facingZ /= fLen;
              }
            }
          }
          // Standing pressure / tackle (timed tap required; holding does not auto-steal)
          if (pressEdge && p.tackleCooldown <= 0) {
            this._tryStandingTackle(p);
          }
          // Sliding tackle (human shoots with the tackle button; AI bots flag slidePressed)
          if ((inp.shootJustPressed || inp.slidePressed) && p.slideCooldown <= 0 && p.slideTimer <= 0) {
            this._startSlideTackle(p);
          }
          // Teammate press call
          if (inp.throughPressed && p.isHuman) {
            if (p.team === MATCH.TEAM_BLUE) this.teamPressBlueTimer = 2.2;
            else this.teamPressRedTimer = 2.2;
          }
        }
      }
    }
  }

  _canOneTouch(p) {
    const b = this.ball;
    const dx = b.x - p.x;
    const dz = b.z - p.z;
    return Math.hypot(dx, dz) < p.r + b.r + 2.6;
  }

  _tryStandingTackle(p) {
    const b = this.ball;
    const dx = b.x - p.x;
    const dz = b.z - p.z;
    const dist = Math.hypot(dx, dz);
    if (dist <= PHYSICS.TACKLE_REACH && b.y < 1.2) {
      // PES-style body shape: can't poke the ball cleanly from directly behind
      if (dist > 1e-4 && (p.facingX * dx + p.facingZ * dz) / dist < -0.25) {
        p.tackleCooldown = 0.3;
        return;
      }
      if (b.carrierIndex >= 0) {
        const carrier = this.players[b.carrierIndex];
        if (carrier.team === p.team) return;
        // Az önce kayarak topu alan oyuncu kısa süre korunur (anında geri çalma yok)
        if (carrier.contestCooldown > 0) {
          p.tackleCooldown = 0.45;
          return;
        }
        // Press ile çalma adamı dondurmaz: yalnızca kısa sendeleme
        carrier.stunTimer = 0.12;
        carrier.trapLockTimer = 0.55;
        carrier.hasBall = false;
      }
      p.tackleCooldown = 0.36;
      p.kickAnim = 1.0;
      b.carrierIndex = p.index;
      p.hasBall = true;
      b.vx = p.vx;
      b.vz = p.vz;
      b.vy = 0;
      b.spinY = 0;
      b.shotStyle = '';
      this._recordTouch(p, false, p.facingX, p.facingZ, Math.hypot(p.vx, p.vz));
      this._emit('onTackle', b.x, 0.25, b.z, 0.7, 0, p.team, p.index, -1, false, false, false);
    }
  }

  _startSlideTackle(p) {
    p.slideTimer = PHYSICS.SLIDE_DURATION;
    p.slideCooldown = PHYSICS.SLIDE_COOLDOWN;
    p.penaltyEmitted = false;
    const dirX = Math.abs(this.inputs[p.index].moveX) > 0.1 || Math.abs(this.inputs[p.index].moveZ) > 0.1
      ? this.inputs[p.index].moveX
      : p.facingX;
    const dirZ = Math.abs(this.inputs[p.index].moveX) > 0.1 || Math.abs(this.inputs[p.index].moveZ) > 0.1
      ? this.inputs[p.index].moveZ
      : p.facingZ;
    const len = Math.hypot(dirX, dirZ) || 1;
    p.slideDirX = dirX / len;
    p.slideDirZ = dirZ / len;
    p.facingX = p.slideDirX;
    p.facingZ = p.slideDirZ;
    p.vx = p.slideDirX * PHYSICS.SLIDE_SPEED;
    p.vz = p.slideDirZ * PHYSICS.SLIDE_SPEED;
  }

  _findPassTarget(p, isThrough) {
    let bestIdx = -1;
    let bestScore = -1e9;
    let bestLeadX = 0;
    let bestLeadZ = 0;
    let bestDist = 0;

    const aimX = p.aimX;
    const aimZ = p.aimZ;
    const oppGoalX = p.team === MATCH.TEAM_BLUE ? PITCH.HALF_W : -PITCH.HALF_W;

    for (let i = 0; i < 6; i++) {
      if (i === p.index) continue;
      const mate = this.players[i];
      if (!mate.active || mate.team !== p.team) continue;
      if (isThrough && mate.isGK) continue; // ara paslar kaleciye olmaz

      const dx = mate.x - p.x;
      const dz = mate.z - p.z;
      const dist = Math.hypot(dx, dz);
      if (dist < 0.8) continue;

      const dirX = dx / dist;
      const dirZ = dz / dist;
      const dot = aimX * dirX + aimZ * dirZ;
      if (dot < -0.15) continue; // within ~100 deg cone of player's aim

      // Prefer teammates in aim direction, forward space, or calling for pass
      let score = dot * 3.0 - dist * 0.04;
      if (mate.passCallTimer > 0) score += 1.4;
      if (isThrough) {
        const atkSign = p.team === MATCH.TEAM_BLUE ? 1 : -1;
        score += (mate.x - p.x) * atkSign * 0.08;
      }

      if (score > bestScore) {
        bestScore = score;
        bestIdx = i;
        bestDist = dist;

        if (isThrough) {
          // Project lead into open space toward opponent goal
          const atkDirX = (oppGoalX - mate.x) * 0.14;
          const leadSec = PHYSICS.THROUGH_LEAD_SEC;
          bestLeadX = mate.x + mate.vx * leadSec + atkDirX;
          bestLeadZ = mate.z + mate.vz * leadSec;
          // Clamp inside pitch safely
          bestLeadX = Math.max(-PITCH.HALF_W + 2.5, Math.min(PITCH.HALF_W - 2.5, bestLeadX));
          bestLeadZ = Math.max(-PITCH.HALF_H + 2.0, Math.min(PITCH.HALF_H - 2.0, bestLeadZ));
        } else {
          const leadT = Math.min(0.40, dist / 24.0);
          bestLeadX = mate.x + mate.vx * leadT;
          bestLeadZ = mate.z + mate.vz * leadT;
        }
      }
    }

    this._passResult.index = bestIdx;
    this._passResult.leadX = bestLeadX;
    this._passResult.leadZ = bestLeadZ;
    this._passResult.dist = bestDist;
    return this._passResult;
  }

  _releaseBall(p, dirX, dirZ, speed, vy, spinY, targetIndex, isPass, isLoft, shotStyle = '') {
    const b = this.ball;
    if (this.setPieceLock) {
      this.setPieceLock = '';
      this.setPieceGraceTimer = Math.max(this.setPieceGraceTimer, 0.45);
    }
    b.carrierIndex = -1;
    p.hasBall = false;
    p.trapLockTimer = 0.22;
    p.kickAnim = 1.0;

    // Place ball cleanly just outside foot radius so it doesn't collide back
    const spawnDist = p.r + b.r + 0.14;
    b.x = p.x + dirX * spawnDist;
    b.z = p.z + dirZ * spawnDist;
    b.y = Math.max(b.y, 0.02);
    b.vx = dirX * speed;
    b.vz = dirZ * speed;
    b.vy = vy;
    b.spinY = spinY;
    b.shotStyle = isPass ? '' : shotStyle;
    b.lastPassTeam = isPass ? p.team : '';

    this.intendedReceiverIndex = targetIndex;
    if (targetIndex >= 0) {
      this.players[targetIndex].chaseBallTimer = 1.6;
    }

    const speedKmh = Math.round(speed * 3.6);
    if (!isPass && speedKmh > p.stats.maxShotKmh) {
      p.stats.maxShotKmh = speedKmh;
    }

    this._recordTouch(p, !isPass, dirX, dirZ, speed);
    this._emit('onKick', b.x, b.y, b.z, Math.min(1, speed / PHYSICS.SHOT_MAX_SPEED), speedKmh, p.team, p.index, targetIndex, isPass, isLoft, false);

    if (isPass && targetIndex >= 0) {
      this._emit('onPassConfirmed', b.x, b.y, b.z, 1, speedKmh, p.team, p.index, targetIndex, true, isLoft, false);
    }
  }

  _executeGroundPass(p) {
    const target = this._findPassTarget(p, false);
    let kx = p.aimX;
    let kz = p.aimZ;
    let speed = PHYSICS.PASS_MIN_SPEED + 2.0;

    if (target.index >= 0) {
      const dx = target.leadX - p.x;
      const dz = target.leadZ - p.z;
      const len = Math.hypot(dx, dz) || 1;
      kx = dx / len;
      kz = dz / len;
      speed = Math.max(PHYSICS.PASS_MIN_SPEED, Math.min(PHYSICS.PASS_MAX_SPEED, 11.0 + len * 0.42));
      // İnsan oyuncu: pas yönü tamamen çubuk yönü (asist sapması yok)
      if (p.isHuman) { const al = Math.hypot(p.aimX, p.aimZ) || 1; kx = p.aimX / al; kz = p.aimZ / al; }
      p.facingX = kx;
      p.facingZ = kz;
    }
    if (p.isHuman) speed *= 0.55 + Math.min(1, p.kickCharge) * 0.85; // PAS basılı tut = sert pas
    this._releaseBall(p, kx, kz, speed, 0.3, 0, target.index, true, false);
  }

  _executeThroughBall(p) {
    const target = this._findPassTarget(p, true);
    let kx = p.aimX;
    let kz = p.aimZ;
    let speed = PHYSICS.PASS_MIN_SPEED + 3.5;

    if (target.index >= 0) {
      const dx = target.leadX - p.x;
      const dz = target.leadZ - p.z;
      const len = Math.hypot(dx, dz) || 1;
      kx = dx / len;
      kz = dz / len;
      speed = Math.max(PHYSICS.PASS_MIN_SPEED + 1.5, Math.min(PHYSICS.PASS_MAX_SPEED + 1.5, 12.0 + len * 0.44));
      if (p.isHuman) { const al = Math.hypot(p.aimX, p.aimZ) || 1; kx = p.aimX / al; kz = p.aimZ / al; }
      p.facingX = kx;
      p.facingZ = kz;
    }
    if (p.isHuman) speed *= 0.55 + Math.min(1, p.kickCharge) * 0.85;
    this._releaseBall(p, kx, kz, speed, 0.45, 0, target.index, true, false);
  }

  _executeLoftedThrough(p) {
    // Havadan ara pas: koşu yoluna, yerden yüksek
    const target = this._findPassTarget(p, true);
    let kx = p.aimX;
    let kz = p.aimZ;
    let speed = 17.0;
    if (target.index >= 0) {
      const dx = target.leadX - p.x;
      const dz = target.leadZ - p.z;
      const len = Math.hypot(dx, dz) || 1;
      kx = dx / len;
      kz = dz / len;
      speed = Math.max(15.0, Math.min(26.0, 12.5 + len * 0.45));
      if (p.isHuman) { const al = Math.hypot(p.aimX, p.aimZ) || 1; kx = p.aimX / al; kz = p.aimZ / al; }
      p.facingX = kx;
      p.facingZ = kz;
    }
    if (p.isHuman) speed *= 0.55 + Math.min(1, p.kickCharge) * 0.85;
    this._releaseBall(p, kx, kz, speed, PHYSICS.LOFT_VY * 1.05, 0, target.index, true, true);
  }

  _executeLoftOrChip(p, charge = 0.25, forceChip = false, forceLoft = false) {
    const oppGoalX = p.team === MATCH.TEAM_BLUE ? PITCH.HALF_W : -PITCH.HALF_W;
    const distToGoal = Math.hypot(oppGoalX - p.x, p.z);
    const facingGoal = (oppGoalX - p.x) * p.aimX > 0;
    const c = Math.max(0, Math.min(1, charge));

    if (!forceLoft && (forceChip || (distToGoal < 24.0 && facingGoal))) {
      // PES chip shot: floats up over a rushing keeper and drops into the net
      const targetZ = Math.max(-3.2, Math.min(3.2, p.aimZ * 4.5));
      const dx = oppGoalX - p.x;
      const dz = targetZ - p.z;
      const len = Math.hypot(dx, dz) || 1;
      const kx = dx / len;
      const kz = dz / len;
      const speed = 15.5 + c * 7.0;               // şut gücüne bağlı: 15.5 .. 22.5 m/s
      const vy = PHYSICS.CHIP_SHOT_VY + c * 2.8;  // 8.8 .. 11.6 m/s lift (hemen düşmez)
      p.facingX = kx;
      p.facingZ = kz;
      this._releaseBall(p, kx, kz, speed, vy, 0, -1, false, true, 'chip');
      return;
    }

    // Lofted long pass over defenders
    const target = this._findPassTarget(p, true);
    let kx = p.aimX;
    let kz = p.aimZ;
    let speed = 16.5;
    if (target.index >= 0) {
      const dx = target.leadX - p.x;
      const dz = target.leadZ - p.z;
      const len = Math.hypot(dx, dz) || 1;
      kx = dx / len;
      kz = dz / len;
      speed = Math.max(14.0, Math.min(24.0, 11.5 + len * 0.42));
      if (p.isHuman) { const al = Math.hypot(p.aimX, p.aimZ) || 1; kx = p.aimX / al; kz = p.aimZ / al; }
      p.facingX = kx;
      p.facingZ = kz;
    }
    if (p.isHuman) speed *= 0.55 + Math.min(1, p.kickCharge) * 0.85;
    this._releaseBall(p, kx, kz, speed, PHYSICS.LOFT_VY, 0, target.index, true, true);
  }

  _executeSkill(p) {
    // Çalım (sharp touch): top ileri dürtülür, oyuncu patlamayla peşinden gider
    const inp = this.inputs[p.index];
    const mLen = Math.hypot(inp.moveX, inp.moveZ);
    let dirX = p.facingX;
    let dirZ = p.facingZ;
    if (mLen > 0.1) { dirX = inp.moveX / mLen; dirZ = inp.moveZ / mLen; }
    const sprinting = Boolean(inp.sprintHeld);
    const b = this.ball;
    // Topu öne sür: rakip araya girerse top onundur (risk hareketin parçası)
    const spawnDist = p.r + b.r + 0.14;
    b.carrierIndex = -1;
    p.hasBall = false;
    b.x = p.x + dirX * spawnDist;
    b.z = p.z + dirZ * spawnDist;
    b.y = 0;
    const knock = sprinting ? 15.5 : 13.0;
    b.vx = dirX * knock + p.vx * 0.2;
    b.vz = dirZ * knock + p.vz * 0.2;
    b.vy = 0;
    b.spinY = 0;
    b.shotStyle = '';
    b.lastPassTeam = p.team; // kendi vuruşun: ilk kontrolde takılma
    this.intendedReceiverIndex = p.index;
    p.chaseBallTimer = 1.2;
    p.trapLockTimer = 0.16; // oyuncu ve top birlikte ileri fırlasın
    // Oyuncu + top birlikte patlama (sadece topu değil kendini de ileri fırlat)
    const burst = sprinting ? 17.5 : 14.5;
    p.vx = dirX * burst;
    p.vz = dirZ * burst;
    p.facingX = dirX;
    p.facingZ = dirZ;
    p.skillTimer = sprinting ? 0.45 : 0.36;
    p.skillCooldown = 1.1;
    p.stamina = Math.max(0, p.stamina - 12);
    if (p.stamina <= 0) p.sprintExhausted = true;
    p.kickAnim = 1.0;
    this._emit('onSkill', p.x, 0.3, p.z, 0.4, 0, p.team, p.index, -1, false, false, false);
  }

  // Frikik önizlemesiyle gerçek uçuşun paylaştığı tek balistik simülasyon
  simulateArc(x, y, z, vx, vy, vz, spinY, out) {
    // Birebir aynı entegrasyon sırası: Magnus -> yatay hareket -> yatay
    // sürtünme -> dikey (yerçekimi + yükselen topa hava sürtünmesi) uçuş.
    // Böylece çizilen neon yay, gerçek topla milimetrik çakışır.
    const cap = Math.floor(out.length / 3);
    let n = 0;
    const dt = 0.0075;
    const damp = Math.pow(PHYSICS.BALL_DAMPING, dt * 60);
    const airDrag = Math.pow(PHYSICS.BALL_AIR_DRAG, dt * 60);
    out[n * 3] = x; out[n * 3 + 1] = y; out[n * 3 + 2] = z;
    n++;
    let spin = spinY;
    for (let i = 0; i < 192; i++) {
      const spd = Math.hypot(vx, vz);
      if (spd > 1.5 && Math.abs(spin) > 0.05) {
        const px = -vz / spd;
        const pz = vx / spd;
        const mag = spin * spd * PHYSICS.MAGNUS_ACCEL * PHYSICS.MAGNUS_SPEED_NORM;
        vx += px * mag * dt;
        vz += pz * mag * dt;
        spin *= Math.pow(0.992, dt * 60);
      }
      x += vx * dt;
      z += vz * dt;
      vx *= damp;
      vz *= damp;
      if (y > 0 || Math.abs(vy) > 0.02) {
        vy -= PHYSICS.BALL_GRAVITY * dt;
        if (vy > 0) vy *= airDrag;
        y += vy * dt;
        if (y <= 0) {
          y = 0;
          if (n < cap) {
            out[n * 3] = x; out[n * 3 + 1] = y; out[n * 3 + 2] = z;
            n++;
          }
          break;
        }
      }
      if (i % 6 === 5 && n < cap) {
        out[n * 3] = x; out[n * 3 + 1] = y; out[n * 3 + 2] = z;
        n++;
      }
      if (Math.abs(x) > PITCH.HALF_W + PITCH.GOAL_DEPTH) break;
    }
    return n;
  }

  executeFreeKick(p, dirX, dirZ, speed, vy, spinY) {
    if (!p || this.ball.carrierIndex !== p.index) return false;
    const lift = Math.max(vy, PHYSICS.FREEKICK_MIN_VY);
    this._releaseBall(p, dirX, dirZ, speed, lift, spinY, -1, false, false, 'power');
    return true;
  }

  executeThrowIn(p, dirX, dirZ, speed, vy) {
    if (!p || this.ball.carrierIndex !== p.index) return false;
    const b = this.ball;
    this.setPieceLock = '';
    this.setPieceGraceTimer = 0.55;
    b.carrierIndex = -1;
    p.hasBall = false;
    p.trapLockTimer = 0.28;
    p.kickAnim = 0.85;
    p.facingX = dirX;
    p.facingZ = dirZ;
    // Baş üstünden iki elle gerçek taç fırlatışı (y = 1.85m)
    const spawnDist = p.r + b.r + 0.18;
    b.x = p.x + dirX * spawnDist;
    b.z = p.z + dirZ * spawnDist;
    b.y = 1.85;
    b.vx = dirX * speed;
    b.vz = dirZ * speed;
    b.vy = Math.max(1.0, vy);
    b.spinY = 0;
    b.shotStyle = '';
    b.lastPassTeam = p.team;
    this.intendedReceiverIndex = -1;
    this._recordTouch(p, false, dirX, dirZ, speed);
    this._emit('onKick', b.x, b.y, b.z, 0.42, Math.round(speed * 3.6), p.team, p.index, -1, true, true, false);
    return true;
  }

  _executePesShot(p, charge) {
    // Power shot: low blast, PES-assisted aim toward the opponent goal
    const oppGoalX = p.team === MATCH.TEAM_BLUE ? PITCH.HALF_W : -PITCH.HALF_W;
    const isAttacking = (oppGoalX - p.x) * p.aimX > -0.25;
    const c = Math.max(0, Math.min(1, charge));

    let kx = p.aimX;
    let kz = p.aimZ;

    if (isAttacking) {
      const cornerZ = Math.max(-3.45, Math.min(3.45, p.aimZ * 4.6));
      const gx = oppGoalX - p.x;
      const gz = cornerZ - p.z;
      const gLen = Math.hypot(gx, gz) || 1;
      const goalDirX = gx / gLen;
      const goalDirZ = gz / gLen;

      if (p.isHuman) {
        // İnsan: çubuk yönü esas; kaleye nişan varsa köşeye ölçülü yardım (abartısız).
        // Çubuk kale merkezinden ~57° dışına bakıyorsa niyet kale değildir: dokunma.
        const al = Math.hypot(p.aimX, p.aimZ) || 1;
        const ax = p.aimX / al;
        const az = p.aimZ / al;
        const cgx = oppGoalX - p.x;
        const cgz = -p.z;
        const cgl = Math.hypot(cgx, cgz) || 1;
        const dot = ax * (cgx / cgl) + az * (cgz / cgl);
        if (dot > 0.55) {
          const w = 0.45 * Math.min(1, (dot - 0.55) / 0.45);
          kx = ax * (1 - w) + goalDirX * w;
          kz = az * (1 - w) + goalDirZ * w;
          const len = Math.hypot(kx, kz) || 1;
          kx /= len;
          kz /= len;
        } else {
          kx = ax;
          kz = az;
        }
      } else {
        kx = p.aimX * 0.72 + goalDirX * 0.28;
        kz = p.aimZ * 0.72 + goalDirZ * 0.28;
        const len = Math.hypot(kx, kz) || 1;
        kx /= len;
        kz /= len;
      }
    }

    if (p.isHuman) {
      // Hızlı giderken şut doğal olarak ileri kayar (koşu yönüne hafif çekim)
      const spd = Math.hypot(p.vx, p.vz);
      if (spd > 6.0) {
        const vw = Math.min(0.35, (spd - 6.0) * 0.05);
        kx = kx * (1 - vw) + (p.vx / spd) * vw;
        kz = kz * (1 - vw) + (p.vz / spd) * vw;
        const l2 = Math.hypot(kx, kz) || 1;
        kx /= l2;
        kz /= l2;
      }
    }

    p.facingX = kx;
    p.facingZ = kz;

    const speed = PHYSICS.SHOT_MIN_SPEED + (PHYSICS.SHOT_MAX_SPEED - PHYSICS.SHOT_MIN_SPEED) * c;
    // Normal şut (g=13.8): kısa basış yerden, %60-82 üst köşeye, %82+ aşırı basınca üst direğin üzerinden aut!
    let vy;
    if (c < 0.22) {
      vy = 0.7 + c * 3.6;
    } else if (c <= 0.82) {
      vy = 1.5 + ((c - 0.22) / 0.60) * 6.8;
    } else {
      vy = 10.5 + ((c - 0.82) / 0.18) * 5.0;
    }
    this._releaseBall(p, kx, kz, speed, vy, 0, -1, false, false, 'power');
  }

  _executeFinesseShot(p, charge) {
    // Finesse banana curl: ~16 degrees outside the far post, curling hard back inside
    const c = Math.max(0, Math.min(1, charge));
    const oppGoalX = p.team === MATCH.TEAM_BLUE ? PITCH.HALF_W : -PITCH.HALF_W;
    const attackSign = p.team === MATCH.TEAM_BLUE ? 1 : -1;

    // Hedef direk: nişan bir yana bakıyorsa o yana, yoksa uzak direk
    const aimSide = Math.abs(p.aimZ) > 0.15 ? Math.sign(p.aimZ) : (p.z >= 0 ? -1 : 1);
    const farPostZ = aimSide * (PITCH.GOAL_HALF_W - 0.45);
    const gx = oppGoalX - p.x;
    const gz = farPostZ - p.z;

    // Rotate the aim line away from goal centre so the shot starts wide of the post
    const outSign = (gz >= 0 ? 1 : -1) * attackSign;
    const angle = Math.atan2(gz, gx) + outSign * (16 * Math.PI / 180);
    let kx = Math.cos(angle);
    let kz = Math.sin(angle);
    if (p.isHuman) {
      // İnsan: başlangıç yönü çubuk yönüyle yarı yarıya harmanlanır, falso köşeyi seçer
      const al = Math.hypot(p.aimX, p.aimZ) || 1;
      kx = kx * 0.5 + (p.aimX / al) * 0.5;
      kz = kz * 0.5 + (p.aimZ / al) * 0.5;
      const bl = Math.hypot(kx, kz) || 1;
      kx /= bl;
      kz /= bl;
    }

    // Magnus spin bends the flight back toward the goal mouth
    const perpX = -kz;
    const perpZ = kx;
    const inwardX = oppGoalX - p.x;
    const inwardZ = -p.z;
    const spinY = (perpX * inwardX + perpZ * inwardZ) >= 0 ? PHYSICS.FINESSE_SPIN : -PHYSICS.FINESSE_SPIN;

    p.facingX = kx;
    p.facingZ = kz;

    const speed = PHYSICS.FINESSE_MIN_SPEED + (PHYSICS.FINESSE_MAX_SPEED - PHYSICS.FINESSE_MIN_SPEED) * c;
    // Plase: yerden hafif kalkıp üst köşeye kavisle iner (g=13.8 ile 1.2m-2.4m zirve)
    const vy = 3.2 + c * 4.6;
    this._releaseBall(p, kx, kz, speed, vy, spinY, -1, false, false, 'finesse');
  }

  _recordTouch(p, isShot, dirX, dirZ, speed) {
    p.stats.touches++;
    if (isShot) {
      p.stats.shots++;
      this.lastShotIndex = p.index;
      this.lastShotSpeedKmh = Math.round(speed * 3.6);
    } else {
      p.stats.passes++;
      this.lastShotSpeedKmh = 0;
    }
    if (this.lastTouchIndex !== p.index) {
      this.prevTouchIndex = this.lastTouchIndex;
      this.lastTouchIndex = p.index;
    }
  }

  _integrateSubstep(dt, playerDamp, ballDamp) {
    const b = this.ball;

    // 1. Move players
    for (let i = 0; i < 6; i++) {
      const p = this.players[i];
      if (!p.active) continue;
      const inp = this.inputs[i];

      if (p.slideTimer > 0) {
        p.vx *= 0.98;
        p.vz *= 0.98;
      } else if (p.stunTimer > 0) {
        p.vx *= playerDamp;
        p.vz *= playerDamp;
      } else {
        let mx = inp.moveX;
        let mz = inp.moveZ;
        const mLen = Math.hypot(mx, mz);
        if (mLen > 1) {
          mx /= mLen;
          mz /= mLen;
        }

        const speedScale = p.speedScale || 1;
        let accel = PHYSICS.PLAYER_ACCEL * speedScale;
        if (p.hasBall) accel *= PHYSICS.DRIBBLE_SPEED_MULT;
        if (inp.sprintHeld && !p.sprintExhausted && p.stamina > 0.5 && mLen > 0.08) {
          accel *= PHYSICS.PLAYER_SPRINT_MULT;
        }
        if (p.kickCharge > 0) accel *= 0.90;
        // Jockey assist: pressing without the ball keeps the defender balanced and controlled
        const jockeying = inp.pressHeld && !p.hasBall && b.carrierIndex >= 0 &&
          this.players[b.carrierIndex].team !== p.team;
        if (jockeying) accel *= 0.90;

        const effDamp = (p.skillTimer > 0 || p.diveTimer > 0) ? Math.pow(0.95, dt * 60) : playerDamp;
        p.vx = p.vx * effDamp + mx * accel * dt;
        p.vz = p.vz * effDamp + mz * accel * dt;

        let maxSpd = PHYSICS.PLAYER_BASE_SPEED * speedScale;
        if (p.isGK && p.isHuman) maxSpd *= 1.18; // insan kaleci çizgide daha çevik
        if (p.hasBall) maxSpd *= PHYSICS.DRIBBLE_SPEED_MULT;
        if (inp.sprintHeld && !p.sprintExhausted && p.stamina > 0.5) {
          maxSpd *= PHYSICS.PLAYER_SPRINT_MULT;
        }
        if (jockeying) maxSpd *= 0.84;
        if (p.skillTimer > 0) maxSpd += 8.5; // çalım patlaması oyuncu + topu birlikte ileri fırlatır
        if (p.diveTimer > 0) maxSpd += 6.5; // kaleci uçuş hızı tavanı aşar
        const spd = Math.hypot(p.vx, p.vz);
        if (spd > maxSpd) {
          const s = maxSpd / spd;
          p.vx *= s;
          p.vz *= s;
        }
      }

      p.x += p.vx * dt;
      p.z += p.vz * dt;
      this._collideCircleStadium(p, true, 0.2);
    }

    // 2. Player vs Player collision & sliding tackle steal check
    for (let i = 0; i < 6; i++) {
      const a = this.players[i];
      if (!a.active) continue;
      for (let j = i + 1; j < 6; j++) {
        const c = this.players[j];
        if (!c.active) continue;
        this._resolvePlayerPair(a, c);
      }
    }

    // Foul check: Sliding player knocks down opponent (skip after goal)
    for (let i = 0; !this.goalLocked && i < 6; i++) {
      const p = this.players[i];
      if (!p.active || p.slideTimer <= 0) continue;
      for (let j = 0; j < 6; j++) {
        if (i === j) continue;
        const opp = this.players[j];
        if (!opp.active || opp.team === p.team) continue;
        if (opp.stunTimer > 0) continue;
        const dist = Math.hypot(p.x - opp.x, p.z - opp.z);
        if (dist < p.r + opp.r + 0.12) {
          // Arkadan kayma (ceza sahası dışı) topu alsa bile fauldür; frikik sıklığını artırır.
          const inOwnBoxNow = Math.abs(p.x) > PITCH.HALF_W - 9.5 && Math.abs(p.z) < 9.5 && (p.x * (p.team === MATCH.TEAM_BLUE ? -1 : 1) > 0);
          let behindFoul = false;
          if (b.carrierIndex === j && !inOwnBoxNow) {
            const c = this.players[j];
            const tsx = p.x - c.x;
            const tsz = p.z - c.z;
            const tsl = Math.hypot(tsx, tsz) || 1;
            behindFoul = (c.facingX * tsx + c.facingZ * tsz) / tsl < -0.3;
          }
          // Temiz müdahale yalnız topa rakibin gövdesinden belirgin biçimde daha yakınsan ve önden kayıyorsan geçerlidir.
          const distBall = Math.hypot(b.x - p.x, b.z - p.z);
          if (distBall < dist - 0.18 && distBall <= 0.95 && !behindFoul) continue;
          // Sert müdahale (adama kaydı): kurban 2 saniye yerde kalır; ceza sahasındaysa penaltı, dışındaysa frikik!
          opp.stunTimer = 2.0;
          opp.contestCooldown = Math.max(opp.contestCooldown, 1.5);
          if (!p.penaltyEmitted) {
            p.penaltyEmitted = true;
            p.slideTimer = 0; // faul: kayma burada biter, top tekrar çalınamaz
            const inOwnBox = Math.abs(p.x) > PITCH.HALF_W - 9.5 && Math.abs(p.z) < 9.5 && (p.x * (p.team === MATCH.TEAM_BLUE ? -1 : 1) > 0);
            if (inOwnBox) {
              const penSpotX = (p.team === MATCH.TEAM_BLUE ? -1 : 1) * (PITCH.HALF_W - 6.6);
              this._emit('onPenalty', penSpotX, 0, 0, behindFoul ? 2 : 1, 0, opp.team, opp.index, p.index, false, false, false);
            } else {
              const fkX = Math.max(-PITCH.HALF_W + 2, Math.min(PITCH.HALF_W - 2, opp.x));
              const fkZ = Math.max(-PITCH.HALF_H + 2, Math.min(PITCH.HALF_H - 2, opp.z));
              this._emit('onFreeKick', fkX, 0, fkZ, behindFoul ? 2 : 1, 0, opp.team, opp.index, p.index, false, false, false, 'free-kick');
            }
          }
        }
      }
    }

    // 3. Ball motion: Carried Dribbling OR Free Flight
    if (b.carrierIndex >= 0) {
      const carrier = this.players[b.carrierIndex];
      if (!carrier || !carrier.active || carrier.stunTimer > 0) {
        b.carrierIndex = -1;
      } else if (this.setPieceLock === 'throw-in') {
        carrier.vx = 0;
        carrier.vz = 0;
        b.x = carrier.x;
        b.z = carrier.z;
        b.y = 1.75;
        b.vx = 0;
        b.vy = 0;
        b.vz = 0;
        b.spinY = 0;
      } else {
        const inp = this.inputs[carrier.index];
        const sprinting = inp.sprintHeld && !carrier.sprintExhausted && carrier.stamina > 0.5;
        const baseOff = sprinting ? PHYSICS.SPRINT_DRIBBLE_OFFSET : PHYSICS.DRIBBLE_OFFSET;
        const spd = Math.hypot(carrier.vx, carrier.vz);
        b.dribblePhase += spd * dt * 2.2;
        const bob = Math.sin(b.dribblePhase) * (spd > 1.0 ? 0.06 : 0.0);

        const targetX = carrier.x + carrier.facingX * (baseOff + bob);
        const targetZ = carrier.z + carrier.facingZ * (baseOff + bob);
        b.x += (targetX - b.x) * Math.min(1, 32 * dt);
        b.z += (targetZ - b.z) * Math.min(1, 32 * dt);
        b.vx = carrier.vx;
        b.vz = carrier.vz;
        b.y = 0;
        b.vy = 0;
        b.spinY = 0;
        this._collideCircleStadium(b, false, 0.2);
        for (let pi = 0; pi < 4; pi++) {
          this._collideCirclePost(b, this.posts[pi], 0.4, false);
        }
      }
    }

    if (b.carrierIndex === -1) {
      // Magnus curve: spinY bends the horizontal path, while a lofted ball's
      // topspin/backspin (vy inverted) adds gentle float/hang for chips and free kicks.
      if (Math.abs(b.spinY) > 0.05) {
        const spd = Math.hypot(b.vx, b.vz);
        if (spd > 1.5) {
          const perpX = -b.vz / spd;
          const perpZ = b.vx / spd;
          const mag = b.spinY * spd * PHYSICS.MAGNUS_ACCEL * MAGNUS_SPEED_NORM;
          b.vx += perpX * mag * dt;
          b.vz += perpZ * mag * dt;
          b.spinY *= Math.pow(0.992, dt * 60);
        }
      }

      b.x += b.vx * dt;
      b.z += b.vz * dt;
      b.vx *= ballDamp;
      b.vz *= ballDamp;

      // Vertical flight + gravity. Air drag is far gentler than grass roll
      // friction so lofted balls carry a crisp 2.5-5.5m arc instead of sinking.
      if (b.y > 0 || Math.abs(b.vy) > 0.02) {
        b.vy -= PHYSICS.BALL_GRAVITY * dt;
        if (b.vy > 0) b.vy *= Math.pow(PHYSICS.BALL_AIR_DRAG, dt * 60);
        b.y += b.vy * dt;
        if (b.y <= 0) {
          b.y = 0;
          // A genuine hop lands with a small bounce; a lofted pass/shot just skims.
          if (b.vy < -3.0) {
            b.vy = -b.vy * 0.34;
            if (b.vy > 4.5) b.vy = 4.5;
          } else {
            b.vy = 0;
          }
          b.spinY *= 0.6;
        }
      }

      const bSpd = Math.hypot(b.vx, b.vz);
      if (bSpd > PHYSICS.BALL_MAX_SPEED) {
        const s = PHYSICS.BALL_MAX_SPEED / bSpd;
        b.vx *= s;
        b.vz *= s;
      }

      this._collideCircleStadium(b, false, PHYSICS.BALL_WALL_RESTITUTION);

      for (let i = 0; i < 4; i++) {
        this._collideCirclePost(b, this.posts[i], PHYSICS.BALL_POST_RESTITUTION, true);
      }

      // Check players trapping or deflecting loose ball, or sliding tackle poke
      for (let i = 0; i < 6; i++) {
        const p = this.players[i];
        if (!p.active) continue;
        this._resolvePlayerBall(p);
      }
      if (!Number.isFinite(b.x + b.y + b.z + b.vx + b.vy + b.vz)) {
        b.x = Number.isFinite(b.prevX) ? b.prevX : 0;
        b.y = 0;
        b.z = Number.isFinite(b.prevZ) ? b.prevZ : 0;
        b.vx = 0; b.vy = 0; b.vz = 0; b.spinY = 0;
      }
    } else {
      // Sliding tackle steals + physical front-foot contests against the carrier
      const carrier = this.players[b.carrierIndex];
      for (let i = 0; i < 6; i++) {
        const p = this.players[i];
        if (!p.active || p.index === b.carrierIndex || !carrier) continue;
        if (p.team === carrier.team) continue;

        const dx = b.x - p.x;
        const dz = b.z - p.z;
        const dist = Math.hypot(dx, dz);

        if (p.slideTimer > 0 && dist <= PHYSICS.SLIDE_REACH) {
          // Temiz kayma: top doğrudan kayan oyuncuda kalır; eski taşıyıcı 1sn yerde kalır.
          carrier.stunTimer = 1.0;
          carrier.trapLockTimer = 0.55;
          // Eski taşıyıcı geriye savrulur ve kısa süre geri dürtemez; alan açılır.
          carrier.vx += p.slideDirX * 3.2;
          carrier.vz += p.slideDirZ * 3.2;
          carrier.contestCooldown = Math.max(carrier.contestCooldown, 0.85);
          // Kazanan da kısa süre korunur: ayakta müdahale / dürtme hemen geri alamaz
          p.contestCooldown = Math.max(p.contestCooldown, 0.85);
          carrier.hasBall = false;
          p.hasBall = true;
          p.trapLockTimer = 0;
          b.carrierIndex = p.index;
          b.vx = p.vx * 0.4;
          b.vz = p.vz * 0.4;
          b.vy = 0;
          b.spinY = 0;
          b.shotStyle = '';
          this._recordTouch(p, false, p.slideDirX, p.slideDirZ, Math.hypot(p.vx, p.vz));
          this._emit('onTackle', b.x, 0.25, b.z, 0.9, 0, p.team, p.index, -1, false, false, false);
          break;
        }

        // Front-foot contest: actual body-to-ball contact pokes it loose
        if (dist < p.r + b.r + 0.08 && p.stunTimer <= 0 && p.contestCooldown <= 0 && carrier.contestCooldown <= 0) {
          const inv = dist > 1e-5 ? 1 / dist : 0;
          const nx = dx * inv;
          const nz = dz * inv;
          const facingBall = p.facingX * nx + p.facingZ * nz;
          if (facingBall > 0.15) {
            const pin = this.inputs[p.index];
            const closing = (p.vx * nx + p.vz * nz) - (carrier.vx * nx + carrier.vz * nz);
            if (pin.pressHeld || closing > 2.0) {
              carrier.trapLockTimer = 0.35;
              carrier.stunTimer = Math.max(carrier.stunTimer, 0.14);
              carrier.hasBall = false;
              b.carrierIndex = -1;
              p.trapLockTimer = 0.10;
              p.tackleCooldown = 0.40;
              p.contestCooldown = 0.45;
              p.kickAnim = 1.0;

              const poke = 4.6 + Math.min(4.5, Math.max(0, closing) * 0.6);
              b.vx = nx * poke + p.vx * 0.35;
              b.vz = nz * poke + p.vz * 0.35;
              b.y = 0;
              b.vy = 0;
              b.spinY = 0;
              b.shotStyle = '';
              this._recordTouch(p, false, nx, nz, poke);
              this._emit('onTackle', b.x, 0.25, b.z, 0.55, 0, p.team, p.index, -1, false, false, false);
              break;
            }
          }
        }
      }
    }
  }

  _resolvePlayerPair(a, c) {
    const dx = c.x - a.x;
    const dz = c.z - a.z;
    const minDist = a.r + c.r;
    const distSq = dx * dx + dz * dz;
    if (distSq >= minDist * minDist || distSq < 1e-9) return;

    const dist = Math.sqrt(distSq);
    const nx = dx / dist;
    const nz = dz / dist;
    const overlap = minDist - dist;

    a.x -= nx * overlap * 0.5;
    a.z -= nz * overlap * 0.5;
    c.x += nx * overlap * 0.5;
    c.z += nz * overlap * 0.5;

    const rvx = c.vx - a.vx;
    const rvz = c.vz - a.vz;
    const velAlongNormal = rvx * nx + rvz * nz;
    if (velAlongNormal > 0) return;

    const j = -(1 + 0.25) * velAlongNormal * 0.5;
    a.vx -= j * nx;
    a.vz -= j * nz;
    c.vx += j * nx;
    c.vz += j * nz;
  }

  _resolvePlayerBall(p) {
    const b = this.ball;
    const dx = b.x - p.x;
    const dz = b.z - p.z;
    const dist = Math.hypot(dx, dz);

    // 3D vertical reach: GK on his line claws high balls, a rushing GK is beatable
    // by a chip (only 1.52m reach), field players top out at 1.45m.
    let reachY = 1.45;
    if (p.isGK) {
      const ownGoalX = p.team === MATCH.TEAM_BLUE ? -PITCH.HALF_W : PITCH.HALF_W;
      const offLine = Math.abs(p.x - ownGoalX);
      reachY = offLine <= 2.4 ? 2.40 : 1.52;
    }

    // Sliding tackle on loose ball: slow ball -> take possession, fast ball -> poke away
    if (p.slideTimer > 0 && dist <= PHYSICS.SLIDE_REACH && b.y < 1.2) {
      const looseSpd = Math.hypot(b.vx, b.vz);
      if (looseSpd <= 15.0 && p.stunTimer <= 0) {
        b.carrierIndex = p.index;
        p.hasBall = true;
        b.y = 0;
        b.vy = 0;
        b.spinY = 0;
        b.shotStyle = '';
        b.lastPassTeam = '';
        this.intendedReceiverIndex = -1;
        this._recordTouch(p, false, p.facingX, p.facingZ, looseSpd);
      } else {
        b.vx = p.slideDirX * 11.5;
        b.vz = p.slideDirZ * 11.5;
        b.shotStyle = '';
        this._recordTouch(p, false, p.slideDirX, p.slideDirZ, 11.5);
      }
      this._emit('onTackle', b.x, 0.25, b.z, 0.8, 0, p.team, p.index, -1, false, false, false);
      return;
    }

    if (p.diveTimer > 0) reachY = p.isHuman ? 3.15 : (p.diveUpNow ? 3.05 : 2.15);
    else if (p.isGK && p.isHuman) reachY = Math.max(reachY, 2.55);
    const humanGkBonus = p.isGK && p.isHuman ? (p.diveTimer > 0 ? 0.65 : 0.28) : 0;
    const trapDist = p.r + b.r + PHYSICS.CONTROL_REACH + (p.diveTimer > 0 && !p.diveUpNow ? 0.3 : 0) + humanGkBonus;
    const blockDist = p.isGK ? p.r + b.r + 0.18 + humanGkBonus : p.r + b.r;
    if (dist > Math.max(trapDist, blockDist) || b.y > reachY) return;
    
    const bSpd = Math.hypot(b.vx, b.vz);
    const isFriendlyPass = b.lastPassTeam === p.team;
    if (
      p.stunTimer <= 0 &&
      p.trapLockTimer <= 0 &&
      b.carrierIndex === -1 &&
      dist <= trapDist &&
      (isFriendlyPass || bSpd <= PHYSICS.MAX_TRAP_SPEED)
    ) {
      // Clean PES First-Touch Trap!
      b.carrierIndex = p.index;
      p.hasBall = true;
      b.y = 0;
      b.vy = 0;
      b.spinY = 0;
      b.shotStyle = '';
      b.lastPassTeam = '';
      this.intendedReceiverIndex = -1;
      this._recordTouch(p, false, p.facingX, p.facingZ, bSpd);
      return;
    }
    
    // Physical deflection (fast shot hitting body / GK parry)
    if (dist >= blockDist || dist < 1e-6) return;
    
    const nx = dx / dist;
    const nz = dz / dist;
    b.x = p.x + nx * blockDist;
    b.z = p.z + nz * blockDist;
    
    const rvx = b.vx - p.vx;
    const rvz = b.vz - p.vz;
    const vn = rvx * nx + rvz * nz;
    if (vn < 0) {
      const bSpdBefore = Math.hypot(b.vx, b.vz);
      const j = -(1 + PHYSICS.BALL_PLAYER_RESTITUTION) * vn;
      b.vx += j * nx;
      b.vz += j * nz;
      if (bSpdBefore > 14.0 && Math.abs(p.x) > PITCH.HALF_W - 8.5 && Math.abs(p.z) < 5.5) {
        p.stats.saves++;
        this._emit('onSave', b.x, b.y, b.z, Math.min(1, bSpdBefore / 28), Math.round(bSpdBefore * 3.6), p.team, p.index, -1, false, false, false);
      }
      this._recordTouch(p, false, nx, nz, bSpdBefore);
    }
  }

  _collideCirclePost(ent, post, restitution, emitEvent) {
    // Posts and crossbar only exist up to the goal frame height
    if (ent.y > PITCH.GOAL_HEIGHT + PITCH.POST_RADIUS) return;
    const dx = ent.x - post.x;
    const dz = ent.z - post.z;
    const minDist = ent.r + PITCH.POST_RADIUS;
    const distSq = dx * dx + dz * dz;
    if (distSq >= minDist * minDist || distSq < 1e-9) return;

    const dist = Math.sqrt(distSq);
    const nx = dx / dist;
    const nz = dz / dist;
    ent.x = post.x + nx * minDist;
    ent.z = post.z + nz * minDist;

    const vn = ent.vx * nx + ent.vz * nz;
    if (vn < 0) {
      const impact = -vn;
      ent.vx -= (1 + restitution) * vn * nx;
      ent.vz -= (1 + restitution) * vn * nz;
      if (emitEvent && impact > 2.2) {
        this._emit('onPostHit', post.x, 0.4, post.z, Math.min(1, impact / 20), Math.round(impact * 3.6), '', -1, -1, false, false, false);
      }
    }
  }

  _collideCircleStadium(ent, isPlayer, restitution) {
    const r = ent.r;
    // Oyuncular beyaz taç/aut çizgisinin dışındaki 2.4m koşu alanına basabilir,
    // ancak LED reklam panolarından (apron=2.4m) ve kale ağlarından geçemez.
    const apron = 1.85;
    const maxZ = PITCH.HALF_H + apron - r;
    const maxX = PITCH.HALF_W + apron - r;

    if (isPlayer) {
      if (ent.z < -maxZ) {
        ent.z = -maxZ;
        if (ent.vz < 0) ent.vz = -ent.vz * restitution;
      } else if (ent.z > maxZ) {
        ent.z = maxZ;
        if (ent.vz > 0) ent.vz = -ent.vz * restitution;
      }
      // Kale ağzı içinde kaleye girmeyi engelle
      if (Math.abs(ent.z) < PITCH.GOAL_HALF_W + r) {
        const goalLineMaxX = PITCH.HALF_W - r * 0.5;
        if (ent.x < -goalLineMaxX) {
          ent.x = -goalLineMaxX;
          if (ent.vx < 0) ent.vx = 0;
        } else if (ent.x > goalLineMaxX) {
          ent.x = goalLineMaxX;
          if (ent.vx > 0) ent.vx = 0;
        }
      } else {
        if (ent.x < -maxX) {
          ent.x = -maxX;
          if (ent.vx < 0) ent.vx = -ent.vx * restitution;
        } else if (ent.x > maxX) {
          ent.x = maxX;
          if (ent.vx > 0) ent.vx = -ent.vx * restitution;
        }
      }
      return;
    }

    // TOP: Taç, korner ve aut (üstten aut dahil) çizgilerini serbestçe aşabilmeli;
    // yalnız kale ağının içine (çerçeve yüksekliğinde) girdiğinde arka/yan ağlara çarpıp durur.
    const insideGoalFrame = Math.abs(ent.z) < PITCH.GOAL_HALF_W && ent.y <= PITCH.GOAL_HEIGHT + 0.15;
    if (insideGoalFrame && Math.abs(ent.x) > PITCH.HALF_W) {
      const backLimit = GOAL_BACK_X - r;
      if (ent.x < -backLimit) {
        ent.x = -backLimit;
        if (ent.vx < 0) ent.vx = -ent.vx * 0.25;
      } else if (ent.x > backLimit) {
        ent.x = backLimit;
        if (ent.vx > 0) ent.vx = -ent.vx * 0.25;
      }
      const netSideLimit = PITCH.GOAL_HALF_W - r;
      if (ent.z < -netSideLimit) {
        ent.z = -netSideLimit;
        if (ent.vz < 0) ent.vz = -ent.vz * 0.25;
      } else if (ent.z > netSideLimit) {
        ent.z = netSideLimit;
        if (ent.vz > 0) ent.vz = -ent.vz * 0.25;
      }
    }
  }

  _restartWithBall(team, x, z, preferredIdx, faceX = null, faceZ = null) {
    const b = this.ball;
    let idx = -1;
    if (preferredIdx >= 0 && this.players[preferredIdx] && this.players[preferredIdx].active && this.players[preferredIdx].team === team) {
      idx = preferredIdx;
    } else {
      // İnsan yakınsa restartı o kullansın (taç/korner kontrolü oyuncuda)
      for (let i = 0; i < 6; i++) {
        const hp = this.players[i];
        if (hp.active && hp.isHuman && hp.team === team && Math.hypot(hp.x - x, hp.z - z) < 16.0) {
          idx = i;
          break;
        }
      }
      let bestNonGk = -1;
      let bestNonGkDist = 1e9;
      let bestAny = -1;
      let bestAnyDist = 1e9;
      for (let i = 0; i < 6; i++) {
        const p = this.players[i];
        if (!p.active || p.team !== team) continue;
        const d = Math.hypot(p.x - x, p.z - z);
        if (d < bestAnyDist) {
          bestAnyDist = d;
          bestAny = i;
        }
        if (!p.isGK && d < bestNonGkDist) {
          bestNonGkDist = d;
          bestNonGk = i;
        }
      }
      if (idx < 0) idx = bestNonGk >= 0 ? bestNonGk : bestAny;
    }

    b.vx = 0;
    b.vy = 0;
    b.vz = 0;
    b.spinY = 0;
    b.shotStyle = '';
    b.lastPassTeam = '';
    b.x = x;
    b.z = z;
    b.y = 0;
    b.carrierIndex = idx;
    this.intendedReceiverIndex = -1;

    for (let i = 0; i < 6; i++) {
      this.players[i].hasBall = false;
    }
    if (idx >= 0) {
      const carrier = this.players[idx];
      carrier.hasBall = true;
      carrier.trapLockTimer = 0;
      carrier.stunTimer = 0;
      const tx = faceX !== null ? faceX : 0;
      const tz = faceZ !== null ? faceZ : 0;
      const dx = tx - x;
      const dz = tz - z;
      const len = Math.hypot(dx, dz);
      if (len > 1e-4) {
        const fx = dx / len;
        const fz = dz / len;
        // Oyuncu topun gerisinde (saha içinde kalarak) hedefe bakar
        carrier.x = Math.max(-PITCH.HALF_W + 0.7, Math.min(PITCH.HALF_W - 0.7, x - fx * 0.85));
        carrier.z = Math.max(-PITCH.HALF_H + 0.7, Math.min(PITCH.HALF_H - 0.7, z - fz * 0.85));
        carrier.facingX = fx;
        carrier.facingZ = fz;
        carrier.vx = 0;
        carrier.vz = 0;
      }
    }
  }

  _checkOutOfPlay() {
    if (this.setPieceLock || this.setPieceGraceTimer > 0) return;
    const b = this.ball;
    // Topla birlikte saha dışına çıkılırsa da gerçek futbol kuralı: son dokunan taşıyıcıdır!
    const touchIdx = b.carrierIndex >= 0 ? b.carrierIndex : this.lastTouchIndex;

    // Yan çizgi: TAÇ (top çizgiyi tamamen geçince)
    if (Math.abs(b.z) > PITCH.HALF_H + b.r) {
      let recvTeam = b.x > 0 ? MATCH.TEAM_RED : MATCH.TEAM_BLUE;
      if (touchIdx >= 0 && this.players[touchIdx]) {
        const lastTeam = this.players[touchIdx].team;
        recvTeam = lastTeam === MATCH.TEAM_BLUE ? MATCH.TEAM_RED : MATCH.TEAM_BLUE;
      }
      const sideSign = b.z > 0 ? 1 : -1;
      const spotX = Math.max(-PITCH.HALF_W + 2.0, Math.min(PITCH.HALF_W - 2.0, b.x));
      // Taç atıcısı çizginin hemen dışında durur, sahaya doğru bakar
      const spotZ = sideSign * (PITCH.HALF_H + 0.35);
      this._restartWithBall(recvTeam, spotX, spotZ, -1, spotX, 0);
      const taker = b.carrierIndex >= 0 ? this.players[b.carrierIndex] : null;
      if (taker) {
        taker.x = spotX;
        taker.z = sideSign * (PITCH.HALF_H + 0.55);
        taker.facingX = 0;
        taker.facingZ = -sideSign;
      }
      b.x = spotX;
      b.z = sideSign * (PITCH.HALF_H + 0.35);
      b.y = 1.75;
      this.setPieceLock = 'throw-in';
      this._emit('onSetPiece', spotX, 0, spotZ, 1, 0, recvTeam, b.carrierIndex, -1, false, false, false, 'throw-in');
      return;
    }

    // Kale çizgisi (kale ağzı dışı veya üst direk üstü): AUT veya KORNER
    const inBand = Math.abs(b.z) < PITCH.GOAL_HALF_W - 0.05;
    const overCrossbar = b.y > PITCH.GOAL_HEIGHT;
    if ((!inBand || overCrossbar) && Math.abs(b.x) > PITCH.HALF_W + b.r) {
      const gx = b.x > 0 ? 1 : -1;
      const attacking = gx > 0 ? MATCH.TEAM_BLUE : MATCH.TEAM_RED;
      const defending = gx > 0 ? MATCH.TEAM_RED : MATCH.TEAM_BLUE;
      const lastTeam = (touchIdx >= 0 && this.players[touchIdx]) ? this.players[touchIdx].team : '';
      if (lastTeam === attacking) {
        // Kale vuruşu (AUT): 6 pas çizgisi içinden
        let stopperIdx = -1;
        for (let i = 0; i < 6; i++) {
          const p = this.players[i];
          if (p.active && p.team === defending && p.slot === 1) {
            stopperIdx = i;
            break;
          }
        }
        const spotX = gx * (PITCH.HALF_W - 3.4);
        this._restartWithBall(defending, spotX, 0, stopperIdx, 0, 0);
        this._emit('onSetPiece', spotX, 0, 0, 1, 0, defending, stopperIdx, -1, false, false, false, 'goal-kick');
      } else {
        // KORNER: köşe yayının tam üstünden ceza sahasına bakarak
        let zRef = b.z;
        if (zRef === 0) {
          zRef = (touchIdx >= 0 && this.players[touchIdx] ? this.players[touchIdx].z : 1);
        }
        const spotX = gx * (PITCH.HALF_W - 0.45);
        const spotZ = (zRef > 0 ? 1 : -1) * (PITCH.HALF_H - 0.45);
        this._restartWithBall(attacking, spotX, spotZ, -1, gx * (PITCH.HALF_W - 8.5), 0);
        this._emit('onSetPiece', spotX, 0, spotZ, 1, 0, attacking, b.carrierIndex, -1, false, false, false, 'corner');
      }
    }
  }

  _checkGoal() {
    const b = this.ball;
    if (Math.abs(b.z) >= PITCH.GOAL_HALF_W - 0.05) return;

    // Only judge the frame where the ball actually crosses the goal line
    const rightLine = PITCH.HALF_W + b.r;
    const leftLine = -PITCH.HALF_W - b.r;
    let scoringTeam = '';
    let lineX = 0;
    if (b.x > rightLine && b.prevX <= rightLine) {
      scoringTeam = MATCH.TEAM_BLUE;
      lineX = PITCH.HALF_W;
    } else if (b.x < leftLine && b.prevX >= leftLine) {
      scoringTeam = MATCH.TEAM_RED;
      lineX = -PITCH.HALF_W;
    } else {
      return;
    }

    // Height of the ball at the instant it crossed the line
    let yCross = b.y;
    const dxStep = b.x - b.prevX;
    if (Math.abs(dxStep) > 1e-6) {
      const t = (lineX - b.prevX) / dxStep;
      if (t >= 0 && t <= 1) yCross = b.prevY + (b.y - b.prevY) * t;
    }

    // Crossbar: 2.75m < y <= 3.05m rattles the frame and bounces out
    if (yCross > PITCH.GOAL_HEIGHT && yCross <= PITCH.GOAL_HEIGHT + 0.30) {
      const side = lineX > 0 ? 1 : -1;
      b.x = side * (PITCH.HALF_W - b.r - 0.02);
      b.vx = -side * Math.abs(b.vx) * 0.55;
      b.vy = -Math.abs(b.vy) * 0.35 - 1.2;
      this._emit('onPostHit', side * PITCH.HALF_W, PITCH.GOAL_HEIGHT, b.z, 0.85, Math.round(Math.abs(b.vx) * 3.6), '', -1, -1, false, false, false);
      return;
    }

    // Over the bar: never a goal
    if (yCross > PITCH.GOAL_HEIGHT) return;

    this.goalLocked = true;
    b.carrierIndex = -1;
    for (let i = 0; i < 6; i++) this.players[i].hasBall = false;

    if (scoringTeam === MATCH.TEAM_BLUE) this.scoreBlue++;
    else this.scoreRed++;

    let scorerIdx = -1;
    let assistIdx = -1;
    let ownGoal = false;

    if (this.lastTouchIndex >= 0) {
      const lastP = this.players[this.lastTouchIndex];
      if (lastP.team === scoringTeam) {
        scorerIdx = lastP.index;
        lastP.stats.goals++;
        if (this.prevTouchIndex >= 0 && this.prevTouchIndex !== scorerIdx) {
          const prevP = this.players[this.prevTouchIndex];
          if (prevP.team === scoringTeam) {
            assistIdx = prevP.index;
            prevP.stats.assists++;
          }
        }
      } else {
        ownGoal = true;
        if (this.prevTouchIndex >= 0 && this.players[this.prevTouchIndex].team === scoringTeam) {
          scorerIdx = this.prevTouchIndex;
          this.players[scorerIdx].stats.goals++;
        }
      }
    }

    const spd = Math.round(Math.hypot(b.vx, b.vz) * 3.6);
    const speedKmh = Math.max(spd, this.lastShotSpeedKmh || 0);
    this._emit('onGoal', b.x, b.y, b.z, 1, speedKmh, scoringTeam, scorerIdx, assistIdx, false, false, ownGoal);
  }

  getMatchStatsSummary() {
    const totalPoss = Math.max(1, this.bluePossessionTicks + this.redPossessionTicks);
    const possessionBlue = Math.round((this.bluePossessionTicks / totalPoss) * 100);
    const possessionRed = 100 - possessionBlue;

    let goals = 0;
    let assists = 0;
    let shots = 0;
    let saves = 0;
    let passes = 0;
    let mvpIdx = 0;
    let bestScore = -1;

    for (let i = 0; i < 6; i++) {
      const p = this.players[i];
      if (!p.active) continue;
      goals += p.stats.goals;
      assists += p.stats.assists;
      shots += p.stats.shots;
      saves += p.stats.saves;
      passes += p.stats.passes;

      const rating = p.stats.goals * 5 + p.stats.assists * 3 + p.stats.saves * 2 + p.stats.passes * 0.2;
      if (rating > bestScore) {
        bestScore = rating;
        mvpIdx = i;
      }
    }

    const mvpP = this.players[mvpIdx];
    return {
      goals,
      assists,
      shots,
      saves,
      passes,
      possessionBlue,
      possessionRed,
      mvp: {
        index: mvpP.index,
        name: mvpP.name,
        team: mvpP.team,
        goals: mvpP.stats.goals,
        assists: mvpP.stats.assists,
        shots: mvpP.stats.shots,
      },
    };
  }

  writeSnapshot(out) {
    const b = this.ball;
    out.t = this.tickCount;
    out.sb = this.scoreBlue;
    out.sr = this.scoreRed;
    out.ci = b.carrierIndex;
    out.bx = Math.round(b.x * 1000) / 1000;
    out.by = Math.round(b.y * 1000) / 1000;
    out.bz = Math.round(b.z * 1000) / 1000;
    out.bvx = Math.round(b.vx * 100) / 100;
    out.bvz = Math.round(b.vz * 100) / 100;
    out.lpt = b.lastPassTeam || '';
    if (!out.p) out.p = new Array(6);
    for (let i = 0; i < 6; i++) {
      const p = this.players[i];
      if (!out.p[i]) out.p[i] = [0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0];
      const slot = out.p[i];
      slot[0] = Math.round(p.x * 1000) / 1000;
      slot[1] = Math.round(p.z * 1000) / 1000;
      slot[2] = Math.round(p.vx * 100) / 100;
      slot[3] = Math.round(p.vz * 100) / 100;
      slot[4] = Math.round(p.facingX * 100) / 100;
      slot[5] = Math.round(p.facingZ * 100) / 100;
      slot[6] = Math.round(p.stamina);
      slot[7] = p.stats.goals;
      slot[8] = p.stats.assists;
      slot[9] = p.stats.shots;
      slot[10] = p.stats.saves;
      slot[11] = p.stats.passes;
    }
    return out;
  }

  applySnapshot(snap, prevAlpha = 1) {
    if (!snap) return;
    const a = Math.max(0, Math.min(1, Number.isFinite(prevAlpha) ? prevAlpha : 1));
    this.scoreBlue = snap.sb ?? this.scoreBlue;
    this.scoreRed = snap.sr ?? this.scoreRed;
    const b = this.ball;
    const curBx = b.prevX + (b.x - b.prevX) * a;
    const curBy = b.prevY + (b.y - b.prevY) * a;
    const curBz = b.prevZ + (b.z - b.prevZ) * a;
    const nextBx = snap.bx ?? b.x;
    const nextBy = snap.by ?? b.y;
    const nextBz = snap.bz ?? b.z;
    // Büyük ışınlanmalarda (santraya dönüş vb.) geriden çizgi çekmeden doğrudan oturt
    const ballJump = Math.hypot(nextBx - curBx, nextBz - curBz) > 7.5;
    b.prevX = ballJump ? nextBx : curBx;
    b.prevY = ballJump ? nextBy : curBy;
    b.prevZ = ballJump ? nextBz : curBz;
    b.carrierIndex = snap.ci ?? -1;
    b.x = nextBx;
    b.y = nextBy;
    b.z = nextBz;
    b.vx = snap.bvx ?? b.vx;
    b.vz = snap.bvz ?? b.vz;
    b.lastPassTeam = snap.lpt ?? b.lastPassTeam;
    if (Array.isArray(snap.p)) {
      for (let i = 0; i < 6 && i < snap.p.length; i++) {
        const s = snap.p[i];
        const p = this.players[i];
        const curPx = p.prevX + (p.x - p.prevX) * a;
        const curPz = p.prevZ + (p.z - p.prevZ) * a;
        const nextPx = s[0];
        const nextPz = s[1];
        const pJump = Math.hypot(nextPx - curPx, nextPz - curPz) > 6.5;
        p.prevX = pJump ? nextPx : curPx;
        p.prevY = p.y;
        p.prevZ = pJump ? nextPz : curPz;
        p.x = nextPx;
        p.z = nextPz;
        p.vx = s[2];
        p.vz = s[3];
        p.facingX = s[4];
        p.facingZ = s[5];
        p.stamina = s[6];
        p.speedNorm = Math.min(1.25, Math.hypot(p.vx, p.vz) / PHYSICS.PLAYER_BASE_SPEED);
        if (s.length > 7) {
          p.stats.goals = s[7] | 0;
          p.stats.assists = s[8] | 0;
          p.stats.shots = s[9] | 0;
          p.stats.saves = s[10] | 0;
          p.stats.passes = s[11] | 0;
        }
        p.hasBall = b.carrierIndex === i;
      }
    }
  }
}
