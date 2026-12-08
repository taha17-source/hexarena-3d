/**
 * HexArena 3D v2 - PES-Style 3v3 Tactical AI (GK | PIVOT | STRIKER)
 * Bots dribble purposefully, pass into space, respond to human pass calls,
 * defend with jockeying & tackles, and rotate around the active human player.
 * Zero per-frame heap allocations.
 */
import { PITCH, PHYSICS, MATCH } from '../core/Constants.js';

const DIFFICULTY_CONFIGS = {
  easy: {
    key: 'easy',
    thinkInterval: 0.16,
    speedScale: 0.78,
    shotCharge: 0.45,
    dribbleHoldMin: 0.42,
    passChance: 0.55,
    sprintStaminaMin: 68,
    aimJitter: 0.18,
    chipChance: 0,
    skillChance: 0,
    slideChance: 0.05,
    diveChance: 0.3,
    gkReact: 0.4, gkReadErr: 1.15,
  },
  normal: {
    key: 'normal',
    thinkInterval: 0.08,
    speedScale: 0.92,
    shotCharge: 0.72,
    dribbleHoldMin: 0.30,
    passChance: 0.78,
    sprintStaminaMin: 35,
    aimJitter: 0.07,
    chipChance: 0,
    skillChance: 0.15,
    slideChance: 0.18,
    diveChance: 0.55,
    gkReact: 0.29, gkReadErr: 0.75,
  },
  legend: {
    key: 'legend',
    thinkInterval: 0.03,
    speedScale: 1.0,
    shotCharge: 0.94,
    dribbleHoldMin: 0.18,
    passChance: 0.92,
    sprintStaminaMin: 16,
    aimJitter: 0.015,
    chipChance: 0.30,
    skillChance: 0.35,
    slideChance: 0.35,
    diveChance: 0.8,
    gkReact: 0.2, gkReadErr: 0.4,
  },
};

function resolveDifficulty(level) {
  const k = String(level || 'normal').toLowerCase();
  if (k === 'easy' || k === 'kolay') return DIFFICULTY_CONFIGS.easy;
  if (k === 'legend' || k === 'efsane' || k === 'hard' || k === 'zor') return DIFFICULTY_CONFIGS.legend;
  return DIFFICULTY_CONFIGS.normal;
}

function createBotState() {
  return {
    role: 'PIVOT',
    thinkTimer: 0,
    dribbleTimer: 0,
    chargingShot: false,
    chargingFinesse: false,
    chargeTimer: 0,
    chargeTarget: 0.5,
    targetX: 0,
    targetZ: 0,
    aimX: 1,
    aimZ: 0,
    sprint: false,
    pressHeld: false,
    restartPlay: null,
    gkShotActive: false,
    gkShotT: 0,
    gkShotTick: 0,
    gkReadErr: 0,
    gkGuess: 0,
    gkDiveDone: false,
    gkDiveRoll: false,
    input: {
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
      sprintHeld: false,
      finesseHeld: false,
      finesseJustPressed: false,
      finesseJustReleased: false,
      chipPressed: false,
      skillPressed: false,
      loftThroughPressed: false,
      divePressed: false,
      diveUp: false,
      slidePressed: false,
    },
  };
}

export class TacticalAI {
  constructor(difficulty = 'normal') {
    this.config = resolveDifficulty(difficulty);
    this.botStates = new Array(6);
    for (let i = 0; i < 6; i++) {
      this.botStates[i] = createBotState();
      this.botStates[i].thinkTimer = i * 0.012;
    }
    this.roleTimer = 0;
  }

  setDifficulty(level) {
    this.config = resolveDifficulty(level);
  }

  reset() {
    this.roleTimer = 0;
    for (let i = 0; i < 6; i++) {
      const bs = this.botStates[i];
      bs.dribbleTimer = 0;
      bs.chargingShot = false;
      bs.chargingFinesse = false;
      bs.chargeTimer = 0;
      bs.thinkTimer = i * 0.01;
      const inp = bs.input;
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
      inp.loftThroughPressed = false;
      inp.divePressed = false;
      inp.diveUp = false;
      inp.slidePressed = false;
      bs.restartPlay = null;
    }
  }

  update(physics, dt) {
    this.roleTimer -= dt;
    if (this.roleTimer <= 0) {
      this.roleTimer = 0.12;
      this._assignTeamRoles(physics, MATCH.TEAM_BLUE, 0);
      this._assignTeamRoles(physics, MATCH.TEAM_RED, 3);
    }

    for (let i = 0; i < 6; i++) {
      const p = physics.players[i];
      if (!p.active) continue;
      if (p.isBot) {
        p.speedScale = this.config.speedScale;
        this._updateBot(physics, p, this.botStates[i], dt);
        physics.setPlayerInput(i, this.botStates[i].input);
      } else {
        p.speedScale = 1.0;
      }
    }
  }

  _assignTeamRoles(physics, team, startIdx) {
    const atkSign = team === MATCH.TEAM_BLUE ? 1 : -1;
    const ownGoalX = -atkSign * PITCH.HALF_W;
    const b = physics.ball;

    // Slot 2 her zaman sabit kalecidir — insan kaleci kaleden açılsa bile bot rolü çalamaz!
    const dedicatedGk = startIdx + 2;
    let gkIdx = physics.players[dedicatedGk]?.active ? dedicatedGk : -1;
    if (gkIdx < 0) {
      let bestGkDist = 1e9;
      for (let k = 0; k < 3; k++) {
        const idx = startIdx + k;
        const p = physics.players[idx];
        if (!p.active) continue;
        const dGoal = Math.hypot(p.x - ownGoalX, p.z) - (p.isGK ? 8.0 : 0);
        if (dGoal < bestGkDist) {
          bestGkDist = dGoal;
          gkIdx = idx;
        }
      }
    }

    let strikerIdx = -1;
    let bestBallDist = 1e9;
    for (let k = 0; k < 3; k++) {
      const idx = startIdx + k;
      const p = physics.players[idx];
      if (!p.active || idx === gkIdx) continue;
      let dBall = Math.hypot(p.x - b.x, p.z - b.z);
      if (b.carrierIndex === idx) dBall -= 12.0;
      if (p.chaseBallTimer > 0) dBall -= 5.0;
      if (dBall < bestBallDist) {
        bestBallDist = dBall;
        strikerIdx = idx;
      }
    }

    for (let k = 0; k < 3; k++) {
      const idx = startIdx + k;
      const p = physics.players[idx];
      if (!p.active) continue;
      let role = 'PIVOT';
      if (idx === gkIdx) role = 'GK';
      else if (idx === strikerIdx) role = 'STRIKER';
      p.aiRole = role;
      p.isGK = (idx === gkIdx);
      this.botStates[idx].role = role;
    }
  }

  _updateBot(physics, p, bs, dt) {
    const inp = bs.input;
    inp.shootJustPressed = false;
    inp.shootJustReleased = false;
    inp.passPressed = false;
    inp.throughPressed = false;
    inp.loftPressed = false;
    inp.finesseJustPressed = false;
    inp.finesseJustReleased = false;
    inp.chipPressed = false;
    inp.skillPressed = false;
    inp.loftThroughPressed = false;
    inp.divePressed = false;
    inp.diveUp = false;
    inp.slidePressed = false;

    const cfg = this.config;
    const b = physics.ball;
    const atkSign = p.team === MATCH.TEAM_BLUE ? 1 : -1;
    const ownGoalX = -atkSign * PITCH.HALF_W;
    const oppGoalX = atkSign * PITCH.HALF_W;

    // Handle active shot charge release
    if (bs.chargingShot) {
      bs.chargeTimer += dt;
      if (bs.chargingFinesse) {
        inp.finesseHeld = true;
        inp.shootHeld = false;
      } else {
        inp.shootHeld = true;
        inp.finesseHeld = false;
      }
      if (!p.hasBall || bs.chargeTimer >= bs.chargeTarget) {
        bs.chargingShot = false;
        if (bs.chargingFinesse) {
          inp.finesseHeld = false;
          inp.finesseJustReleased = true;
        } else {
          inp.shootHeld = false;
          inp.shootJustReleased = true;
        }
        bs.chargingFinesse = false;
      }
    } else {
      inp.shootHeld = false;
      inp.finesseHeld = false;
    }

    if (p.hasBall) {
      bs.dribbleTimer += dt;
    } else {
      bs.dribbleTimer = 0;
    }

    bs.thinkTimer -= dt;
    if (bs.thinkTimer <= 0) {
      bs.thinkTimer = cfg.thinkInterval;

      if (p.hasBall) {
        this._decideWithBall(physics, p, bs, atkSign, ownGoalX, oppGoalX);
      } else {
        this._decideWithoutBall(physics, p, bs, atkSign, ownGoalX, oppGoalX, dt);
      }
    }

    // Smooth steering toward targetX, targetZ
    const dx = bs.targetX - p.x;
    const dz = bs.targetZ - p.z;
    const dist = Math.hypot(dx, dz);

    if (dist > 0.25) {
      const spdScale = bs.sprint ? 1.0 : cfg.speedScale;
      inp.moveX = (dx / dist) * spdScale;
      inp.moveZ = (dz / dist) * spdScale;
    } else {
      inp.moveX = 0;
      inp.moveZ = 0;
    }

    inp.aimX = bs.aimX;
    inp.aimZ = bs.aimZ;
    inp.sprintHeld = bs.sprint && p.stamina > cfg.sprintStaminaMin;
    inp.pressHeld = bs.pressHeld;
  }

  _decideWithBall(physics, p, bs, atkSign, ownGoalX, oppGoalX) {
    const cfg = this.config;
    const inp = bs.input;
    const distToOppGoal = Math.hypot(oppGoalX - p.x, p.z);

    // Check if human teammate is calling for a pass ("BANA PAS AT!")
    let humanCallingIdx = -1;
    for (let i = 0; i < 6; i++) {
      const m = physics.players[i];
      if (m.active && m.team === p.team && m.isHuman && m.passCallTimer > 0) {
        humanCallingIdx = i;
        break;
      }
    }

    if (humanCallingIdx >= 0) {
      const mate = physics.players[humanCallingIdx];
      const dx = mate.x + (mate.vx || 0) * 0.22 - p.x;
      const dz = mate.z + (mate.vz || 0) * 0.22 - p.z;
      const len = Math.hypot(dx, dz) || 1;
      bs.aimX = dx / len;
      bs.aimZ = dz / len;
      const laneClear = this._isPassLaneClear(physics, p.x, p.z, mate.x, mate.z, p.team, 1.25);
      if (mate.passCallType === 'loft' || (!laneClear && len > 10.5)) {
        inp.loftThroughPressed = true;
      } else if (mate.passCallType === 'through' || ((mate.vx || 0) * atkSign > 1.5 && laneClear)) {
        inp.throughPressed = true;
      } else {
        inp.passPressed = true;
      }
      mate.passCallTimer = 0;
      return;
    }

    // Duran top kullanan bot sürerek başlamaz: penaltıda/uzak frikikte şut, yakın frikikte
    // kavisli/maçalı direkt gol vuruşu, autta pas.
    // GK rolünden önce gelir ki kaleci/aut vuruşları GK erken dönüşüyle yutulmasın.
    if (bs.restartPlay) {
      const play = bs.restartPlay;
      if (play === 'throw-in') {
        const mateIdx = this._findBestOpenMate(physics, p, atkSign);
        const tx = mateIdx >= 0 ? physics.players[mateIdx].x : p.x + atkSign * 6.0;
        const tz = mateIdx >= 0 ? physics.players[mateIdx].z : 0;
        const dx = tx - p.x;
        const dz = tz - p.z;
        const len = Math.hypot(dx, dz) || 1;
        const spd = Math.max(9.5, Math.min(16.5, len * 0.95));
        const vy = Math.max(2.2, Math.min(5.8, len * 0.24));
        physics.executeThrowIn(p, dx / len, dz / len, spd, vy);
        bs.restartPlay = null;
        return;
      }
      if (play === 'corner') {
        const tx = oppGoalX - atkSign * 7.2;
        const tz = (Math.random() - 0.5) * 4.5;
        const dx = tx - p.x;
        const dz = tz - p.z;
        const len = Math.hypot(dx, dz) || 1;
        const spin = p.z > 0 ? -9.5 : 9.5;
        physics.executeFreeKick(p, dx / len, dz / len, 18.5, 6.8, spin);
        bs.restartPlay = null;
        return;
      }
      // Şut bir kez başlatılır; biterken yeniden kurulmaz ki menzile ulaşıp ateşlesin.
      if (play === 'shoot' && bs.chargingShot) {
        bs.restartPlay = null;
      } else if (play === 'shoot') {
        let gkZ = 0;
        for (let i = 0; i < 6; i++) {
          const op = physics.players[i];
          if (op.active && op.team !== p.team && op.isGK) { gkZ = op.z; break; }
        }
        const cornerZ = (gkZ > 0 ? -1 : 1) * (PITCH.GOAL_HALF_W - 0.8);
        const dx = oppGoalX - p.x;
        const dz = cornerZ - p.z;
        const len = Math.hypot(dx, dz) || 1;
        bs.aimX = dx / len;
        bs.aimZ = dz / len;
        bs.chargingShot = true;
        bs.chargingFinesse = false;
        bs.chargeTimer = 0;
        bs.chargeTarget = 0.22;
        inp.shootHeld = true;
        // Charge armed: consume the request now so it is not re-armed next tick.
        bs.restartPlay = null;
      } else if (distToOppGoal <= 26.0 && play === 'pass') {
        // Serbest vuruş menzilde: pas yerine doğrudan kaleye taç/fisto vuruşu.
        // Kaleci hangi yöne kaymışsa diğer üst köşe hedeflenir; uzaktan daha fazla maça.
        let gkZ = 0;
        for (let i = 0; i < 6; i++) {
          const op = physics.players[i];
          if (op.active && op.team !== p.team && op.isGK) { gkZ = op.z; break; }
        }
        const cornerZ = (gkZ > 0 ? -1 : 1) * (PITCH.GOAL_HALF_W - 0.9);
        const fdx = oppGoalX - p.x;
        const fdz = cornerZ - p.z;
        const flen = Math.hypot(fdx, fdz) || 1;
        // Düşük açılı uzak vuruşlarda şutun kaleyi bulması için hafif asistle
        bs.aimX = fdx / flen;
        bs.aimZ = fdz / flen;
        const jitter = (Math.random() - 0.5) * cfg.aimJitter;
        const aimAng = Math.atan2(bs.aimZ, bs.aimX) + jitter;
        bs.aimX = Math.cos(aimAng);
        bs.aimZ = Math.sin(aimAng);
        bs.chargingShot = true;
        // Uzaktan (kavisli) finesse, yakından düz-patlama şut
        bs.chargingFinesse = distToOppGoal > 14.0;
        bs.chargeTimer = 0;
        bs.chargeTarget = distToOppGoal > 20.0 ? 0.40
          : distToOppGoal > 14.0 ? 0.32
          : 0.20;
        if (bs.chargingFinesse) {
          inp.finesseHeld = true;
          inp.shootHeld = false;
        } else {
          inp.shootHeld = true;
          inp.finesseHeld = false;
        }
        bs.restartPlay = null;
        return;
      } else {
        const mateIdx = this._findBestOpenMate(physics, p, atkSign);
        if (mateIdx >= 0) {
          const mate = physics.players[mateIdx];
          const dx = mate.x - p.x;
          const dz = mate.z - p.z;
          const len = Math.hypot(dx, dz) || 1;
          bs.aimX = dx / len;
          bs.aimZ = dz / len;
          if (len > 18) inp.loftPressed = true;
          else inp.passPressed = true;
        } else {
          bs.aimX = atkSign;
          bs.aimZ = 0;
          inp.loftPressed = true;
        }
        // Pass/loft edge flag is set on the frame it is decided: clear it here.
        bs.restartPlay = null;
      }
      return;
    }

    // GK distribution: hold briefly then scan for the most open teammate (wide/forward runs preferred)
    if (bs.role === 'GK') {
      bs.targetX = ownGoalX + atkSign * 4.5;
      bs.targetZ = p.z * 0.45;
      bs.sprint = false;
      bs.pressHeld = false;

      let nearestOppD = 1e9;
      for (let i = 0; i < 6; i++) {
        const op = physics.players[i];
        if (!op.active || op.team === p.team) continue;
        const od = Math.hypot(op.x - p.x, op.z - p.z);
        if (od < nearestOppD) nearestOppD = od;
      }

      if (bs.dribbleTimer > 0.28 || nearestOppD < 3.0) {
        let bestIdx = -1;
        let bestScore = -1e9;
        let bestLen = 0;
        let bestLaneClear = false;

        for (let i = 0; i < 6; i++) {
          const m = physics.players[i];
          if (!m.active || m.team !== p.team || m.isGK || i === p.index) continue;
          const md = Math.hypot(m.x - p.x, m.z - p.z);
          if (md < 3.0) continue;

          const laneClear = this._isPassLaneClear(physics, p.x, p.z, m.x, m.z, p.team, 1.45);
          let openness = 10.0;
          for (let j = 0; j < 6; j++) {
            const op = physics.players[j];
            if (!op.active || op.team === p.team) continue;
            const od = Math.hypot(op.x - m.x, op.z - m.z);
            if (od < openness) openness = od;
          }

          const forwardProg = (m.x - p.x) * atkSign;
          const wideBonus = Math.abs(m.z) > 4.0 ? 2.2 : 0.0;
          const runBonus = ((m.vx || 0) * atkSign) > 1.0 ? 1.8 : 0.0;
          const humanBonus = m.isHuman ? 1.6 : 0.0;
          const laneBonus = laneClear ? 4.5 : -1.5;

          const score = openness * 2.1 + forwardProg * 0.14 + wideBonus + runBonus + humanBonus + laneBonus - md * 0.06;
          if (score > bestScore) {
            bestScore = score;
            bestIdx = i;
            bestLen = md;
            bestLaneClear = laneClear;
          }
        }

        if (bestIdx >= 0) {
          const mate = physics.players[bestIdx];
          const leadT = bestLen > 18.0 ? 0.35 : 0.20;
          const tx = Math.max(-PITCH.HALF_W + 2.0, Math.min(PITCH.HALF_W - 2.0, mate.x + (mate.vx || 0) * leadT));
          const tz = Math.max(-PITCH.HALF_H + 2.0, Math.min(PITCH.HALF_H - 2.0, mate.z + (mate.vz || 0) * leadT));
          const dx = tx - p.x;
          const dz = tz - p.z;
          const len = Math.hypot(dx, dz) || bestLen || 1;
          bs.aimX = dx / len;
          bs.aimZ = dz / len;

          if (bestLaneClear && bestLen <= 18.5) {
            inp.passPressed = true;
          } else if (((mate.vx || 0) * atkSign) > 1.2 && bestLen > 15.0) {
            inp.loftThroughPressed = true;
          } else {
            inp.loftPressed = true;
          }
        } else {
          // No safe teammate: clear to the emptier wide flank, never down the middle into an opponent
          let leftOpp = 0;
          let rightOpp = 0;
          for (let i = 0; i < 6; i++) {
            const op = physics.players[i];
            if (!op.active || op.team === p.team) continue;
            if (op.z < 0) leftOpp++; else rightOpp++;
          }
          const flankSign = leftOpp <= rightOpp ? -1 : 1;
          bs.aimX = atkSign * 0.74;
          bs.aimZ = flankSign * 0.67;
          inp.loftPressed = true;
        }
      }
      return;
    }

    // Korner bölgesi: şut çekme, ceza sahasına havadan ortala
    if (Math.abs(Math.abs(p.x) - PITCH.HALF_W) < 4.5 && Math.abs(Math.abs(p.z) - PITCH.HALF_H) < 4.5 && bs.dribbleTimer > 0.25) {
      const tx2 = oppGoalX - atkSign * 9.5;
      const dx2 = tx2 - p.x;
      const dz2 = -p.z;
      const l2 = Math.hypot(dx2, dz2) || 1;
      bs.aimX = dx2 / l2;
      bs.aimZ = dz2 / l2;
      inp.loftThroughPressed = true;
      return;
    }

    // Taç çizgisi: topu sürme, hemen içeri pas ver
    if (Math.abs(p.z) > PITCH.HALF_H - 2.5 && bs.dribbleTimer > 0.3) {
      const mateIdx2 = this._findBestOpenMate(physics, p, atkSign);
      if (mateIdx2 >= 0) {
        const mate2 = physics.players[mateIdx2];
        const dx3 = mate2.x - p.x;
        const dz3 = mate2.z - p.z;
        const l3 = Math.hypot(dx3, dz3) || 1;
        bs.aimX = dx3 / l3;
        bs.aimZ = dz3 / l3;
        inp.passPressed = true;
        return;
      }
    }

    // Field player with ball: dribble toward goal or open lane
    const goalTargetZ = Math.max(-2.6, Math.min(2.6, -p.z * 0.35));
    bs.targetX = oppGoalX - atkSign * 6.0;
    bs.targetZ = goalTargetZ;
    // Önündeki rakibe yandan kaçış: düz duvara sürme yerine boş kanala yönel
    for (let i = 0; i < 6; i++) {
      const op = physics.players[i];
      if (!op.active || op.team === p.team) continue;
      const odx = op.x - p.x;
      const odz = op.z - p.z;
      if (odx * atkSign > 0.5 && Math.abs(odz) < 2.2 && odx * odx + odz * odz < 10.2) {
        bs.targetZ += odz >= 0 ? -2.8 : 2.8;
        break;
      }
    }
    bs.targetZ = Math.max(-PITCH.HALF_H + 2.0, Math.min(PITCH.HALF_H - 2.0, bs.targetZ));
    bs.sprint = distToOppGoal > 13.0;
    bs.pressHeld = false;

    const gx = oppGoalX - p.x;
    const gz = goalTargetZ - p.z;
    const gLen = Math.hypot(gx, gz) || 1;
    bs.aimX = gx / gLen;
    bs.aimZ = gz / gLen;

    // 0. İnsan takım arkadaşı müsait koşu yapıyorsa bencilce uzaktan vurmak yerine ona gollük pas çıkar!
    if (bs.dribbleTimer > 0.16 && !bs.chargingShot) {
      for (let i = 0; i < 6; i++) {
        const hm = physics.players[i];
        if (!hm.active || hm.team !== p.team || !hm.isHuman || hm.isGK || i === p.index) continue;
        const hDistGoal = Math.hypot(oppGoalX - hm.x, hm.z);
        const hForward = (hm.x - p.x) * atkSign;
        const md = Math.hypot(hm.x - p.x, hm.z - p.z);
        if (md > 3.2 && (hForward > 2.0 || hDistGoal < distToOppGoal - 1.5)
            && this._isPassLaneClear(physics, p.x, p.z, hm.x, hm.z, p.team, 1.3)) {
          const leadX = hm.x + (hm.vx || 0) * 0.25;
          const leadZ = hm.z + (hm.vz || 0) * 0.25;
          const pdx = leadX - p.x;
          const pdz = leadZ - p.z;
          const plen = Math.hypot(pdx, pdz) || 1;
          bs.aimX = pdx / plen;
          bs.aimZ = pdz / plen;
          if ((hm.vx || 0) * atkSign > 1.4 && hForward > 3.0) inp.throughPressed = true;
          else inp.passPressed = true;
          return;
        }
      }
    }

    // 1. Smart shooting: yalnız önü açıkken vur (rakibin bacağına 20m'den kör şut çekme!)
    const holdNeed = distToOppGoal < 15.0 ? Math.min(cfg.dribbleHoldMin, 0.12) : cfg.dribbleHoldMin;
    const shotLaneOpen = distToOppGoal < 10.5 || this._isPassLaneClear(physics, p.x, p.z, oppGoalX, 0, p.team, 1.05);
    if (distToOppGoal < 18.5 && shotLaneOpen && bs.dribbleTimer > holdNeed && !bs.chargingShot) {
      let oppGkX = oppGoalX - atkSign * 1.5;
      let oppGkZ = 0;
      let gkOffLine = 0;
      for (let i = 0; i < 6; i++) {
        const op = physics.players[i];
        if (op.active && op.team !== p.team && op.isGK) {
          oppGkX = op.x;
          oppGkZ = op.z;
          gkOffLine = Math.abs(op.x - oppGoalX);
          break;
        }
      }

      const absZ = Math.abs(p.z);
      const isAngled = absZ > 2.8;

      // Chip when GK rushes off his line
      const chipTrigger = gkOffLine > 3.2 && distToOppGoal < 16.5;
      const chipProb = gkOffLine > 4.8 ? Math.max(cfg.chipChance, 0.45) : cfg.chipChance;
      if (chipTrigger && chipProb > 0 && Math.random() < chipProb) {
        const cdx = oppGoalX - p.x;
        const cdz = -oppGkZ * 0.35 - p.z;
        const cLen = Math.hypot(cdx, cdz) || 1;
        bs.aimX = cdx / cLen;
        bs.aimZ = cdz / cLen;
        inp.chipPressed = true;
        return;
      }

      // Finesse to far post from an angle, or power shot to the corner away from GK
      const farPostZ = isAngled
        ? (p.z >= 0 ? -(PITCH.GOAL_HALF_W - 0.75) : (PITCH.GOAL_HALF_W - 0.75))
        : (oppGkZ >= 0 ? -(PITCH.GOAL_HALF_W - 0.85) : (PITCH.GOAL_HALF_W - 0.85));
      const sdx = oppGoalX - p.x;
      const sdz = farPostZ - p.z;
      const sLen = Math.hypot(sdx, sdz) || 1;
      const jitter = (Math.random() - 0.5) * cfg.aimJitter;
      const aimAng = Math.atan2(sdz / sLen, sdx / sLen) + jitter;
      bs.aimX = Math.cos(aimAng);
      bs.aimZ = Math.sin(aimAng);
      bs.chargingShot = true;
      bs.chargingFinesse = isAngled;
      bs.chargeTimer = 0;
      bs.chargeTarget = distToOppGoal < 10.0 ? 0.16
        : distToOppGoal < 16.0 ? 0.24
        : Math.min(0.42, 0.14 + cfg.shotCharge * 0.28);
      if (bs.chargingFinesse) {
        inp.finesseHeld = true;
        inp.shootHeld = false;
      } else {
        inp.shootHeld = true;
        inp.finesseHeld = false;
      }
      return;
    }

    let nearestOppDist = 1e9;
    let nearestOppX = 0;
    let nearestOppZ = 0;
    for (let i = 0; i < 6; i++) {
      const opp = physics.players[i];
      if (!opp.active || opp.team === p.team) continue;
      const d = Math.hypot(opp.x - p.x, opp.z - p.z);
      if (d < nearestOppDist) { nearestOppDist = d; nearestOppX = opp.x; nearestOppZ = opp.z; }
    }

    // Smart passing: pass under pressure, when stuck, or when a teammate makes a killer forward run
    const pressured = nearestOppDist < 3.8;
    const stuckLong = bs.dribbleTimer > 1.5;
    const mateIdx = this._findBestOpenMate(physics, p, atkSign);
    const mate = mateIdx >= 0 ? physics.players[mateIdx] : null;
    const progress = mate ? (mate.x - p.x) * atkSign : -999;
    const killerRun = mate !== null && progress > 4.5 && bs.dribbleTimer > cfg.dribbleHoldMin
      && this._isPassLaneClear(physics, p.x, p.z, mate.x, mate.z, p.team, 1.35);

    if ((pressured || stuckLong || killerRun) && bs.dribbleTimer > cfg.dribbleHoldMin) {
      const emergency = nearestOppDist < 1.9;
      if (mate && progress < -0.5 && !emergency) {
        if (Math.random() < cfg.skillChance) inp.skillPressed = true;
        const awayX = p.x - nearestOppX;
        const awayZ = p.z - nearestOppZ;
        const awayLen = Math.hypot(awayX, awayZ) || 1;
        const escX = (awayX / awayLen) * 0.65 + atkSign * 0.75;
        const escZ = (awayZ / awayLen) * 0.65 + (goalTargetZ - p.z) * 0.06;
        const escLen = Math.hypot(escX, escZ) || 1;
        bs.targetX = Math.max(-PITCH.HALF_W + 2, Math.min(PITCH.HALF_W - 2, p.x + (escX / escLen) * 5.0));
        bs.targetZ = Math.max(-PITCH.HALF_H + 2, Math.min(PITCH.HALF_H - 2, p.z + (escZ / escLen) * 5.0));
        bs.sprint = true;
      } else if (mate && Math.random() < cfg.passChance) {
        const leadX = Math.max(-PITCH.HALF_W + 2.0, Math.min(PITCH.HALF_W - 2.0, mate.x + (mate.vx || 0) * 0.25));
        const leadZ = Math.max(-PITCH.HALF_H + 2.0, Math.min(PITCH.HALF_H - 2.0, mate.z + (mate.vz || 0) * 0.25));
        const dx = leadX - p.x;
        const dz = leadZ - p.z;
        const len = Math.hypot(dx, dz) || 1;

        if (this._isPassLaneClear(physics, p.x, p.z, leadX, leadZ, p.team, 1.35)) {
          bs.aimX = dx / len;
          bs.aimZ = dz / len;
          if (progress > 3.5) {
            inp.throughPressed = true;
          } else {
            inp.passPressed = true;
          }
        } else if (len > 12.0 && progress > 2.0) {
          bs.aimX = dx / len;
          bs.aimZ = dz / len;
          inp.loftThroughPressed = true;
        } else {
          // Lane blocked: loft over or evade laterally
          const escapeAngle = Math.random() < 0.5 ? 0.733 : -0.733;
          const currentAngle = Math.atan2(dz, dx);
          const escapedAngle = currentAngle + escapeAngle;
          bs.aimX = Math.cos(escapedAngle);
          bs.aimZ = Math.sin(escapedAngle);

          if (Math.random() < 0.5) {
            inp.loftPressed = true;
          } else {
            bs.targetX = Math.max(-PITCH.HALF_W + 2, Math.min(PITCH.HALF_W - 2, p.x + bs.aimX * 4.0));
            bs.targetZ = Math.max(-PITCH.HALF_H + 2, Math.min(PITCH.HALF_H - 2, p.z + bs.aimZ * 4.0));
          }
        }
      }
    }
  }

  _decideWithoutBall(physics, p, bs, atkSign, ownGoalX, oppGoalX, dt = 1 / 120) {
    const b = physics.ball;
    const teamHasBall = b.carrierIndex >= 0 && physics.players[b.carrierIndex].team === p.team;
    const teamPressActive =
      (p.team === MATCH.TEAM_BLUE && physics.teamPressBlueTimer > 0) ||
      (p.team === MATCH.TEAM_RED && physics.teamPressRedTimer > 0);

    // Predicted ball position
    const predX = Math.max(-PITCH.HALF_W + 1.5, Math.min(PITCH.HALF_W - 1.5, b.x + b.vx * 0.35));
    const predZ = Math.max(-PITCH.HALF_H + 1.5, Math.min(PITCH.HALF_H - 1.5, b.z + b.vz * 0.35));

    if (physics.setPieceLock === 'throw-in' && b.carrierIndex >= 0 && bs.role !== 'GK') {
      const taker = physics.players[b.carrierIndex];
      if (taker && taker.team === p.team && taker.index !== p.index) {
        const inSignZ = taker.z > 0 ? -1 : 1;
        const spreadX = (p.slot === 0 ? 5.5 : -3.5) * atkSign;
        bs.targetX = Math.max(-PITCH.HALF_W + 3, Math.min(PITCH.HALF_W - 3, taker.x + spreadX));
        bs.targetZ = Math.max(-PITCH.HALF_H + 3, Math.min(PITCH.HALF_H - 3, taker.z + inSignZ * (p.slot === 0 ? 7.5 : 11.0)));
        bs.sprint = true;
        bs.pressHeld = false;
        return;
      }
    }

    if (bs.role === 'GK') {
      // High-IQ Pro-Clubs Goalkeeper: predictive shot diving, bisector angle-narrowing, safe sweeping
      const bVelMag = Math.hypot(b.vx, b.vz);
      const towardsOwnGoal = (b.vx * atkSign) < -3.0 && bVelMag > 4.0;
      const goalHalfW = PITCH.GOAL_HALF_W;

      if (towardsOwnGoal) {
        // İnsan kaleci gibi: şut anında BİLMEZ — tepki süresi + okuma hatası var,
        // ortada giden şutta köşe tahmini yapar, bazen yanlış tarafa yatar.
        const tArrival = (ownGoalX - b.x) / b.vx;
        if (tArrival > 0 && tArrival < 2.2) {
          const spin = b.spinY || 0;
          const predictedZ = b.z + b.vz * tArrival + 0.5 * spin * 0.22 * tArrival * tArrival;
          const predictedY = Math.max(0, (b.y || 0) + (b.vy || 0) * tArrival - 0.5 * PHYSICS.BALL_GRAVITY * tArrival * tArrival);
          const aimedOnTarget = Math.abs(predictedZ) <= goalHalfW + 1.25;
          const clampGoalZ = (z) => Math.max(-(goalHalfW - 0.35), Math.min(goalHalfW - 0.35, z));

          // Yeni şutun ilk görüldüğü kare: bir kereye mahsus okuma + tahmin yap
          if (!bs.gkShotActive) {
            bs.gkShotActive = true;
            bs.gkShotT = 0;
            bs.gkShotTick = physics.tickCount || 0;
            bs.gkDiveDone = false;
            bs.gkDiveRoll = Math.random() < Math.min(0.96, this.config.diveChance + (bVelMag > 16.0 ? 0.15 : 0));
            const errMag = this.config.gkReadErr * (0.35 + Math.random() * 0.95) * (Math.abs(spin) > 3 ? 1.6 : 1);
            bs.gkReadErr = (Math.random() < 0.5 ? -1 : 1) * errMag;
            if (Math.abs(predictedZ) < 0.85) {
              // Ortaya şut: kaleci ya olduğu yerde bekler ya bir köşeye tahmin eder
              bs.gkGuess = Math.random() < 0.55 ? (Math.random() < 0.5 ? -1 : 1) : 0;
            } else {
              // Köşe şutu: küçük ihtimalle aldatılır, yanlış tarafa yatar
              bs.gkGuess = Math.random() < 0.14 ? -Math.sign(predictedZ) : Math.sign(predictedZ);
            }
          }
          // Tepki süresi fizik saatiyle ölçülür (AI düşünme aralığından bağımsız)
          bs.gkShotT = ((physics.tickCount || 0) - (bs.gkShotTick || 0)) / 120;
          const reacted = bs.gkShotT >= (this.config.gkReact || 0.28);

          bs.targetX = ownGoalX + atkSign * 1.15;
          if (!reacted) {
            // Tepki anı gelmedi: topun pozisyonuna yarım yarım kay, çizgiyi bilme
            bs.targetZ = clampGoalZ(p.z * 0.62 + Math.max(-goalHalfW, Math.min(goalHalfW, b.z)) * 0.34);
          } else if (bs.gkGuess === 0) {
            // Ortada beklemeyi seçti: merkeze yakın durur, tam üstüne gideni tutar
            bs.targetZ = clampGoalZ(predictedZ * 0.55 + bs.gkReadErr * 0.35);
          } else {
            // Tahmin ettiği köşeye okuma-hatalı hedef; köşe tahmini en az 1.4m
            // olmalı ki kaleci ortadan gerçekten ayrılıp o tarafa yatsın
            let readZ = predictedZ + bs.gkReadErr;
            if (Math.sign(readZ) !== bs.gkGuess) readZ = bs.gkGuess * Math.max(1.3, Math.abs(predictedZ) * 0.85);
            readZ = bs.gkGuess * Math.max(1.4, Math.abs(readZ));
            bs.targetZ = clampGoalZ(readZ);
          }
          bs.sprint = true;
          bs.pressHeld = true;

          // Atlama kararı şut başına BİR kez verilir (her kare yeniden zar atılmaz)
          const lateralReach = Math.abs(bs.targetZ - p.z);
          const commitZ = bs.targetZ;
          if (reacted && aimedOnTarget && !bs.gkDiveDone && (tArrival < 0.42 || Math.abs(b.x - p.x) < 4.0) && lateralReach > 0.65) {
            bs.gkDiveDone = true;
            if (bs.gkDiveRoll && bs.gkGuess !== 0) {
              bs.input.divePressed = true;
              bs.input.diveUp = predictedY > 1.05 || Math.abs(commitZ) > 1.75;
            }
          }
          bs.aimX = atkSign;
          bs.aimZ = 0;
          return;
        }
      } else {
        bs.gkShotActive = false;
      }

      if (b.carrierIndex !== -1) {
        const carrier = physics.players[b.carrierIndex];
        const cx = carrier.x;
        const cz = carrier.z;
        const dxGoal = cx - ownGoalX;
        const distGoalToCarrier = Math.hypot(dxGoal, cz) || 1;

        if (carrier.team !== p.team) {
          // Check if attacker broke through 1v1 (no defender goal-side of carrier)
          let defenderBetween = false;
          for (let i = 0; i < 6; i++) {
            const tm = physics.players[i];
            if (!tm.active || tm.team !== p.team || tm.isGK || i === p.index) continue;
            const tmDistGoal = Math.abs(tm.x - ownGoalX);
            if (tmDistGoal < Math.abs(dxGoal) + 1.2 && Math.abs(tm.z - cz) < 5.0) {
              defenderBetween = true;
              break;
            }
          }

          const is1v1 = !defenderBetween && Math.abs(dxGoal) < 16.0;
          const distToCarrier = Math.hypot(cx - p.x, cz - p.z);

          if (is1v1 && distToCarrier < 5.2 && Math.abs(dxGoal) < 8.5) {
            // Smothering 1v1 rush along bisector, never leaving far post wide open
            const stepOut = Math.min(5.8, Math.max(1.8, distGoalToCarrier * 0.55));
            const dirX = dxGoal / distGoalToCarrier;
            const dirZ = cz / distGoalToCarrier;
            bs.targetX = ownGoalX + dirX * stepOut;
            bs.targetZ = Math.max(-(goalHalfW - 0.85), Math.min(goalHalfW - 0.85, dirZ * stepOut));
            bs.sprint = true;
            bs.pressHeld = true;
          } else {
            // Bisector angle-narrowing arc: step out further on 1v1s, protect far post
            const frac = is1v1 ? 0.34 : (Math.abs(dxGoal) < 16.0 ? 0.28 : 0.18);
            const maxOff = is1v1 ? 6.2 : (Math.abs(dxGoal) < 16.0 ? 5.2 : 3.8);
            const stepOut = Math.min(maxOff, Math.max(1.2, distGoalToCarrier * frac));
            const dirX = dxGoal / distGoalToCarrier;
            const dirZ = cz / distGoalToCarrier;
            bs.targetX = ownGoalX + dirX * stepOut;
            bs.targetZ = Math.max(-(goalHalfW - 0.9), Math.min(goalHalfW - 0.9, dirZ * stepOut));
            bs.sprint = Math.hypot(bs.targetX - p.x, bs.targetZ - p.z) > 2.0;
            bs.pressHeld = false;
          }
        } else {
          // Own team has ball: stay available as a safe sweeper-keeper outlet
          bs.targetX = ownGoalX + atkSign * 3.2;
          bs.targetZ = Math.max(-2.6, Math.min(2.6, cz * 0.25));
          bs.sprint = false;
          bs.pressHeld = false;
        }
      } else if (Math.abs(b.x - ownGoalX) < 14.0) {
        // Loose ball near box: claim only if GK arrives clearly first
        const myD = Math.hypot(predX - p.x, predZ - p.z);
        let canClaim = true;
        for (let i = 0; i < 6; i++) {
          const op = physics.players[i];
          if (!op.active || i === p.index) continue;
          const od = Math.hypot(predX - op.x, predZ - op.z);
          if (op.team === p.team && od < myD - 1.0) { canClaim = false; break; }
          if (op.team !== p.team && od < myD - 2.0) { canClaim = false; break; }
        }
        if (canClaim) {
          bs.targetX = predX;
          bs.targetZ = predZ;
          bs.sprint = true;
          bs.pressHeld = false;
        } else {
          bs.targetX = ownGoalX + atkSign * 2.2;
          bs.targetZ = Math.max(-(goalHalfW - 0.9), Math.min(goalHalfW - 0.9, b.z * 0.35));
          bs.sprint = Math.hypot(bs.targetX - p.x, bs.targetZ - p.z) > 2.0;
          bs.pressHeld = false;
        }
      } else {
        bs.targetX = ownGoalX + atkSign * 2.4;
        bs.targetZ = Math.max(-(goalHalfW - 0.9), Math.min(goalHalfW - 0.9, b.z * 0.35));
        bs.sprint = Math.hypot(bs.targetX - p.x, bs.targetZ - p.z) > 2.2;
        bs.pressHeld = false;
      }
      bs.aimX = atkSign;
      bs.aimZ = 0;
      return;
    }

    if (teamHasBall) {
      // Real 3v3 spacing & intelligent diagonal/back-post off-ball runs
      bs.pressHeld = false;
      const carrier = physics.players[b.carrierIndex];
      const carrierProg = carrier.x * atkSign;
      const carrierIsGK = carrier.aiRole === 'GK' || carrier.isGK;

      // Determine open flank (fewer/further opponents) when carrier is central
      let negOppCount = 0;
      let posOppCount = 0;
      for (let i = 0; i < 6; i++) {
        const op = physics.players[i];
        if (!op.active || op.team === p.team || op.isGK) continue;
        if (op.z < 0) negOppCount++; else posOppCount++;
      }
      const openSide = negOppCount <= posOppCount ? -1 : 1;
      const oppCarrierSide = Math.abs(carrier.z) > 2.5 ? (carrier.z > 0 ? -1 : 1) : openSide;

      if (bs.role === 'STRIKER') {
        // Diagonal / back-post run into space ahead of carrier for through-balls or crosses
        let tx = carrier.x + atkSign * 11.0;
        if (carrierIsGK) tx = atkSign > 0 ? Math.max(tx, 5.5) : Math.min(tx, -5.5);
        // Cap near back-post / box edge so we don't run off the pitch
        const maxAtkX = oppGoalX - atkSign * 4.5;
        tx = atkSign > 0 ? Math.min(tx, maxAtkX) : Math.max(tx, maxAtkX);
        bs.targetX = Math.max(-PITCH.HALF_W + 3.5, Math.min(PITCH.HALF_W - 3.5, tx));

        // Back-post / opposite-channel run when carrier is wide or in final third
        const runZ = carrierProg > 8.0
          ? oppCarrierSide * (PITCH.GOAL_HALF_W + 1.4)
          : oppCarrierSide * 7.2;
        if (Math.abs(p.z - runZ) > 3.2) {
          bs.targetZ = runZ;
        } else {
          bs.targetZ = p.z * 0.7 + runZ * 0.3;
        }
        bs.sprint = Math.hypot(bs.targetX - p.x, bs.targetZ - p.z) > 3.8;
      } else {
        // PIVOT: build-up triangle in own half, late cutback / opposite-channel support in final third
        const pivotSide = -oppCarrierSide;
        if (carrierProg > 11.0) {
          // Edge-of-box cutback / far-post trailer
          const tx = carrier.x + atkSign * 4.5;
          bs.targetX = Math.max(-PITCH.HALF_W + 4.0, Math.min(PITCH.HALF_W - 4.0, tx));
          bs.targetZ = oppCarrierSide * 5.8;
          bs.sprint = Math.hypot(bs.targetX - p.x, bs.targetZ - p.z) > 4.5;
        } else if (carrierProg > 1.0 || carrierIsGK) {
          // Midfield support triangle opposite to striker
          const tx = carrier.x + atkSign * 3.5;
          bs.targetX = Math.max(-PITCH.HALF_W + 4.0, Math.min(PITCH.HALF_W - 4.0, tx));
          bs.targetZ = pivotSide * 7.0;
          bs.sprint = Math.hypot(bs.targetX - p.x, bs.targetZ - p.z) > 5.5;
        } else {
          // Own half: safe wide outlet
          const tx = carrier.x - atkSign * 3.0;
          bs.targetX = Math.max(-PITCH.HALF_W + 5.5, Math.min(PITCH.HALF_W - 5.5, tx));
          bs.targetZ = pivotSide * 7.5;
          bs.sprint = false;
        }
      }

      // Anti-clump separation from carrier
      const cdx = bs.targetX - carrier.x;
      const cdz = bs.targetZ - carrier.z;
      const cDist = Math.hypot(cdx, cdz);
      if (cDist < 4.8) {
        bs.targetZ = Math.max(-PITCH.HALF_H + 2.5, Math.min(PITCH.HALF_H - 2.5, bs.targetZ + oppCarrierSide * 3.5));
      }

      bs.aimX = atkSign;
      bs.aimZ = 0;
      return;
    }

    // Loose ball or Opponent has ball -> Coordinated Pressing (STRIKER) + Lane/Goal-Side Cover (PIVOT)
    const distToBall = Math.hypot(b.x - p.x, b.z - p.z);
    const oppCarrier = b.carrierIndex >= 0 && physics.players[b.carrierIndex].team !== p.team
      ? physics.players[b.carrierIndex]
      : null;
    const distToOppCarrier = oppCarrier ? Math.hypot(oppCarrier.x - p.x, oppCarrier.z - p.z) : 1e9;

    const isPresser = bs.role === 'STRIKER' || p.chaseBallTimer > 0 || (teamPressActive && distToBall < 13.0);

    // Akıllı, ölçülü kayma: sadece net fırsat varsa (ceza sahasında ekstra temkinli), spam yapmaz
    if (bs.slideGuard > 0) bs.slideGuard = Math.max(0, bs.slideGuard - this.config.thinkRate);
    if (isPresser && oppCarrier && distToOppCarrier < 2.55 && distToOppCarrier > 1.25
        && p.slideCooldown <= 0 && p.slideTimer <= 0 && p.stunTimer <= 0 && !(bs.slideGuard > 0)) {
      const inOwnBox = Math.abs(p.x) > PITCH.HALF_W - 9.5 && Math.abs(p.z) < 9.5 && (p.x * (p.team === MATCH.TEAM_BLUE ? -1 : 1) > 0);
      const slideP = inOwnBox ? 0.012 : this.config.slideChance * 0.16;
      if (Math.random() < slideP) {
        bs.input.slidePressed = true;
        bs.slideGuard = inOwnBox ? 6.5 : 4.2;
      }
    }

    if (isPresser) {
      // Close down on goal-side angle so the attacker cannot easily cut inside
      const goalSideX = oppCarrier ? oppCarrier.x - atkSign * 0.7 : predX;
      const goalSideZ = oppCarrier ? oppCarrier.z * 0.94 : predZ;
      bs.targetX = Math.max(-PITCH.HALF_W + 1.5, Math.min(PITCH.HALF_W - 1.5, goalSideX));
      bs.targetZ = Math.max(-PITCH.HALF_H + 1.5, Math.min(PITCH.HALF_H - 1.5, goalSideZ));
      bs.sprint = distToBall > 2.8;
      // Ayaktan temiz top çalma (standing tackle edge): 1.65m içinde zamanlı baskı vurur
      bs.pressHeld = distToBall < 1.65 ? !bs.pressHeld : false;
      const dx = b.x - p.x;
      const dz = b.z - p.z;
      const len = Math.hypot(dx, dz) || 1;
      bs.aimX = dx / len;
      bs.aimZ = dz / len;
    } else {
      // PIVOT: cover the most dangerous opponent passing lane + stay goal-side
      let dangerX = (b.x + ownGoalX) * 0.5;
      let dangerZ = b.z * 0.55;
      if (oppCarrier) {
        let bestThreat = -1e9;
        let threatOpp = null;
        for (let i = 0; i < 6; i++) {
          const op = physics.players[i];
          if (!op.active || op.team === p.team || op.isGK || i === oppCarrier.index) continue;
          const threat = -Math.abs(op.x - ownGoalX) + (Math.hypot(op.x - oppCarrier.x, op.z - oppCarrier.z) < 22 ? 4.0 : 0);
          if (threat > bestThreat) {
            bestThreat = threat;
            threatOpp = op;
          }
        }
        if (threatOpp) {
          // Sit in the passing lane between carrier and dangerous runner, shaded toward own goal
          const laneX = oppCarrier.x * 0.35 + threatOpp.x * 0.45 + ownGoalX * 0.20;
          const laneZ = oppCarrier.z * 0.35 + threatOpp.z * 0.55;
          dangerX = Math.max(-PITCH.HALF_W + 3.0, Math.min(PITCH.HALF_W - 3.0, laneX));
          dangerZ = Math.max(-PITCH.HALF_H + 2.0, Math.min(PITCH.HALF_H - 2.0, laneZ));
        }
      }
      bs.targetX = dangerX;
      bs.targetZ = dangerZ;
      bs.sprint = Math.hypot(bs.targetX - p.x, bs.targetZ - p.z) > 4.0;
      bs.pressHeld = distToBall < 2.4;
      bs.aimX = atkSign;
      bs.aimZ = 0;
    }
  }

  _findBestOpenMate(physics, p, atkSign) {
    let bestIdx = -1;
    let bestScore = -1e9;
    for (let i = 0; i < 6; i++) {
      if (i === p.index) continue;
      const m = physics.players[i];
      if (!m.active || m.team !== p.team) continue;
      const dist = Math.hypot(m.x - p.x, m.z - p.z);
      if (dist < 2.5) continue;

      const progress = (m.x - p.x) * atkSign;
      // Gerçek açıklık: arkadaşın etrafındaki en yakın rakibe uzaklık
      let openness = 8;
      for (let j = 0; j < 6; j++) {
        const op = physics.players[j];
        if (!op.active || op.team === p.team) continue;
        const od = Math.hypot(op.x - m.x, op.z - m.z);
        if (od < openness) openness = od;
      }
      let score = progress * 0.35 - dist * 0.03 + openness * 0.22;
      if (progress < -2.0) score -= 1.4; // geriye pası caydır (döngü önleme)
      if (m.isHuman) score += 2.2; // prioritize passing to human captain
      if (m.aiRole === 'GK') score -= 3.0;
      if (score > bestScore) {
        bestScore = score;
        bestIdx = i;
      }
    }
    return bestIdx;
  }

  _isPassLaneClear(physics, sx, sz, ex, ez, passerTeam, threshold = 1.35) {
    const dx = ex - sx;
    const dz = ez - sz;
    const length = Math.hypot(dx, dz);
    if (length < 0.1) return true;
    const ux = dx / length;
    const uz = dz / length;
    const threshSq = threshold * threshold;

    for (let i = 0; i < 6; i++) {
      const p = physics.players[i];
      if (!p.active || p.team === passerTeam) continue;

      const px = p.x - sx;
      const pz = p.z - sz;
      const projection = px * ux + pz * uz;

      if (projection > 0.3 && projection < length - 0.3) {
        const closestX = sx + ux * projection;
        const closestZ = sz + uz * projection;
        const distSq = (p.x - closestX) * (p.x - closestX) + (p.z - closestZ) * (p.z - closestZ);
        if (distSq < threshSq) return false;
      }
    }
    return true;
  }
}
