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

    // Keep slot 2 as dedicated GK if active, dynamically swap field players
    let gkIdx = -1;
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
        this._decideWithoutBall(physics, p, bs, atkSign, ownGoalX, oppGoalX);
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
      const dx = mate.x - p.x;
      const dz = mate.z - p.z;
      const len = Math.hypot(dx, dz) || 1;
      bs.aimX = dx / len;
      bs.aimZ = dz / len;
      inp.passPressed = true;
      return;
    }

    // Duran top kullanan bot sürerek başlamaz: penaltıda şut, frikikte/autta pas.
    // GK rolünden önce gelir ki kaleci/aut vuruşları GK erken dönüşüyle yutulmasın.
    if (bs.restartPlay) {
      const play = bs.restartPlay;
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

    // GK distribution: hold briefly then pass out to open teammate
    if (bs.role === 'GK') {
      bs.targetX = ownGoalX + atkSign * 5.0;
      bs.targetZ = p.z * 0.5;
      bs.sprint = false;
      bs.pressHeld = false;

      // Dağıtım: baskı varsa hemen, yoksa kısa bekle. Önce güvenli kısa pas (rakibe değil bize).
      let nearestOppD = 1e9;
      for (let i = 0; i < 6; i++) {
        const op = physics.players[i];
        if (!op.active || op.team === p.team) continue;
        const od = Math.hypot(op.x - p.x, op.z - p.z);
        if (od < nearestOppD) nearestOppD = od;
      }
      if (bs.dribbleTimer > 0.35 || nearestOppD < 2.4) {
        // 1) En uygun arkadaş: lane'i temiz ve başı en boş olan (rakibe değil bize)
        let safeIdx = -1;
        let safeScore = -1e9;
        let safeLen = 0;
        for (let i = 0; i < 6; i++) {
          const m = physics.players[i];
          if (!m.active || m.team !== p.team || m.isGK || i === p.index) continue;
          const md = Math.hypot(m.x - p.x, m.z - p.z);
          if (md < 3.0) continue;
          if (!this._isPassLaneClear(physics, { x: p.x, z: p.z }, { x: m.x, z: m.z })) continue;
          let openness = 8;
          for (let j = 0; j < 6; j++) {
            const op = physics.players[j];
            if (!op.active || op.team === p.team) continue;
            const od = Math.hypot(op.x - m.x, op.z - m.z);
            if (od < openness) openness = od;
          }
          const score = openness * 2.0 - md * 0.12 + (m.x - p.x) * atkSign * 0.05;
          if (score > safeScore) { safeScore = score; safeIdx = i; safeLen = md; }
        }
        if (safeIdx >= 0) {
          const mate = physics.players[safeIdx];
          const dx = mate.x - p.x;
          const dz = mate.z - p.z;
          const len = Math.hypot(dx, dz) || safeLen || 1;
          bs.aimX = dx / len;
          bs.aimZ = dz / len;
          if (len > 20) inp.loftPressed = true;
          else inp.passPressed = true;
        } else {
          const mateIdx = this._findBestOpenMate(physics, p, atkSign);
          if (mateIdx >= 0) {
            const mate = physics.players[mateIdx];
            const dx = mate.x - p.x;
            const dz = mate.z - p.z;
            const len = Math.hypot(dx, dz) || 1;
            bs.aimX = dx / len;
            bs.aimZ = dz / len;
            if (len > 20) inp.loftPressed = true;
            else inp.passPressed = true;
          } else {
            // Seçenek yok: ortaya değil kanada havadan (rakip santrforun üstüne değil)
            bs.aimX = atkSign * 0.72;
            bs.aimZ = p.z > 0 ? -0.69 : 0.69;
            inp.loftPressed = true;
          }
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

    // 1. Shoot if within scoring range and angle is clean.
    // Final third'de savunma topu anında dürttüğü için bekleme süresi kısalır;
    // aksi halde taşıyıcı şut fırsatı bulamadan topu kaybedip pas döngüsüne girer.
    const holdNeed = distToOppGoal < 16.0 ? Math.min(cfg.dribbleHoldMin, 0.12) : cfg.dribbleHoldMin;
    if (distToOppGoal < 19.5 && bs.dribbleTimer > holdNeed && !bs.chargingShot) {
      const absZ = Math.abs(p.z);
      const isWide = absZ > 3.2;

      // Chip: lane blocked by an opponent and GK is far off his line (cfg-driven chance)
      if (cfg.chipChance > 0 && distToOppGoal < 16.0) {
        let gkOffLine = false;
        let laneBlocked = false;
        for (let i = 0; i < 6; i++) {
          const op = physics.players[i];
          if (!op.active || op.team === p.team) continue;
          if (op.isGK) {
            const offLine = Math.abs(op.x - oppGoalX);
            gkOffLine = offLine > 2.8;
            continue;
          }
          const opx = op.x - p.x;
          const opz = op.z - p.z;
          const proj = (opx * gx + opz * gz) / gLen;
          if (proj > 0.6 && proj < gLen - 0.5) {
            const cx = p.x + (gx / gLen) * proj;
            const cz = p.z + (gz / gLen) * proj;
            const dSq = (op.x - cx) * (op.x - cx) + (op.z - cz) * (op.z - cz);
            if (dSq < 2.89) {
              laneBlocked = true;
            }
          }
        }
        if (laneBlocked && gkOffLine && Math.random() < cfg.chipChance) {
          bs.aimX = gx / gLen;
          bs.aimZ = gz / gLen;
          inp.chipPressed = true;
          return;
        }
      }

      const jitter = (Math.random() - 0.5) * cfg.aimJitter;
      const aimAng = Math.atan2(bs.aimZ, bs.aimX) + jitter;
      bs.aimX = Math.cos(aimAng);
      bs.aimZ = Math.sin(aimAng);
      bs.chargingShot = true;
      bs.chargingFinesse = isWide;
      bs.chargeTimer = 0;
      // Close range: release fast before a defender pokes the ball away.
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

    // Pas ancak baskı altındayken veya uzun süre sıkışınca düşünülür.
    // (Eski kural: 1.2sn sürünce baskısız bile pas -> geriye pas döngüsü.)
    const pressured = nearestOppDist < 3.4;
    const stuckLong = bs.dribbleTimer > 1.6;
    if ((pressured || stuckLong) && bs.dribbleTimer > cfg.dribbleHoldMin) {
      const mateIdx = this._findBestOpenMate(physics, p, atkSign);
      const mate = mateIdx >= 0 ? physics.players[mateIdx] : null;
      const progress = mate ? (mate.x - p.x) * atkSign : -999;
      const emergency = nearestOppDist < 1.7;
      if (mate && progress < -0.5 && !emergency) {
        // Sıkışınca çalım atma şansı (basan oyuncuyu geçme denemesi)
        if (Math.random() < cfg.skillChance) inp.skillPressed = true;
        // En iyi seçenek geriye pas: topu geri verme, baskıdan kaçıp sür.
        const awayX = p.x - nearestOppX;
        const awayZ = p.z - nearestOppZ;
        const awayLen = Math.hypot(awayX, awayZ) || 1;
        const escX = (awayX / awayLen) * 0.65 + atkSign * 0.75;
        const escZ = (awayZ / awayLen) * 0.65 + (goalTargetZ - p.z) * 0.06;
        const escLen = Math.hypot(escX, escZ) || 1;
        bs.targetX = Math.max(-PITCH.HALF_W + 2, Math.min(PITCH.HALF_W - 2, p.x + (escX / escLen) * 5.0));
        bs.targetZ = Math.max(-PITCH.HALF_H + 2, Math.min(PITCH.HALF_H - 2, p.z + (escZ / escLen) * 5.0));
        bs.sprint = true;
      } else if (mateIdx >= 0 && Math.random() < cfg.passChance) {
        const dx = mate.x - p.x;
        const dz = mate.z - p.z;
        const len = Math.hypot(dx, dz) || 1;

        if (this._isPassLaneClear(physics, {x: p.x, z: p.z}, {x: mate.x, z: mate.z})) {
          bs.aimX = dx / len;
          bs.aimZ = dz / len;
          if ((mate.x - p.x) * atkSign > 3.5) {
            inp.throughPressed = true;
          } else {
            inp.passPressed = true;
          }
        } else {
          // Lane blocked: Loft over or drift +/-42 deg to evade
          const escapeAngle = Math.random() < 0.5 ? 0.733 : -0.733; // 42 deg in rad
          const currentAngle = Math.atan2(dz, dx);
          const escapedAngle = currentAngle + escapeAngle;
          bs.aimX = Math.cos(escapedAngle);
          bs.aimZ = Math.sin(escapedAngle);
          
          if (Math.random() < 0.5) {
            inp.loftPressed = true;
          } else {
            bs.targetX = p.x + bs.aimX * 4.0;
            bs.targetZ = p.z + bs.aimZ * 4.0;
          }
        }
      }
    }
  }

  _decideWithoutBall(physics, p, bs, atkSign, ownGoalX, oppGoalX) {
    const b = physics.ball;
    const teamHasBall = b.carrierIndex >= 0 && physics.players[b.carrierIndex].team === p.team;
    const teamPressActive =
      (p.team === MATCH.TEAM_BLUE && physics.teamPressBlueTimer > 0) ||
      (p.team === MATCH.TEAM_RED && physics.teamPressRedTimer > 0);

    // Predicted ball position
    const predX = Math.max(-PITCH.HALF_W + 1.5, Math.min(PITCH.HALF_W - 1.5, b.x + b.vx * 0.35));
    const predZ = Math.max(-PITCH.HALF_H + 1.5, Math.min(PITCH.HALF_H - 1.5, b.z + b.vz * 0.35));

    if (bs.role === 'GK') {
      // High-IQ Keeper Logic
      const bVelMag = Math.hypot(b.vx, b.vz);
      const towardsOwnGoal = (b.vx * atkSign) < -3.5 && bVelMag > 3.5;
      
      if (towardsOwnGoal) {
        // Predict intersection point (zHit) considering simple Y-curve approximation (via vx/vz ratios)
        // Arrival time estimate: t = dist / speed
        const distToGo = Math.abs(b.x - ownGoalX);
        const tArrival = distToGo / Math.abs(b.vx);
        const predictedZHits = b.z + b.vz * tArrival + (b.spinY * 0.1 * tArrival);
        
        // Sprint laterally to intersect zHit, clamped to goal width
        bs.targetX = ownGoalX + atkSign * 1.5; 
        bs.targetZ = Math.max(-4.0, Math.min(4.0, predictedZHits));
        bs.sprint = true;
        bs.pressHeld = true;
        // Şut yaklaştıkça atla (yüksek şuta yukarı, yere doğru aşağı)
        if (Math.abs(b.x - p.x) < 3.4 && Math.random() < this.config.diveChance) {
          bs.input.divePressed = true;
          bs.input.diveUp = Math.abs(predictedZHits) > 1.6;
        }
      } else if (b.carrierIndex !== -1) {
        const carrier = physics.players[b.carrierIndex];
        const distToCarrier = Math.hypot(carrier.x - p.x, carrier.z - p.z);
        
        // 1v1 Rush: yalnız kaleye çok yakınsa ve çizgiden fazla açılmadan
        if (carrier.team !== p.team && distToCarrier < 5.5 && Math.abs(carrier.x - ownGoalX) < 9.0) {
          bs.targetX = carrier.x;
          bs.targetZ = carrier.z;
          const rushLimitX = ownGoalX + atkSign * 4.5;
          bs.targetX = atkSign > 0 ? Math.max(bs.targetX, rushLimitX) : Math.min(bs.targetX, rushLimitX);
          bs.sprint = true;
          bs.pressHeld = true;
        } else {
          // Angle-bisector Arc Positioning (çizgiden en fazla 5.5-7m açılır)
          const bisectX = (b.x + ownGoalX) * 0.5;
          const bisectZ = b.z * 0.4;
          const maxOff = Math.abs(b.x - ownGoalX) < 16 ? 7.0 : 5.5;
          const limX = ownGoalX + atkSign * maxOff;
          const innerX = ownGoalX + atkSign * 1.2;
          bs.targetX = atkSign > 0
            ? Math.min(Math.max(bisectX, innerX), limX)
            : Math.max(Math.min(bisectX, innerX), limX);
          bs.targetZ = Math.max(-3.1, Math.min(3.1, bisectZ));
          bs.sprint = Math.hypot(bs.targetX - p.x, bs.targetZ - p.z) > 2.2;
          bs.pressHeld = false;
        }
      } else if (b.carrierIndex === -1 && Math.abs(b.x - ownGoalX) < 14.0) {
        // Boş top (kimse sahip değilken): çıkıp al ve uzaklaştır.
        // Takım arkadaşı veya rakip topa daha yakınsa çizgide kal.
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
          bs.targetX = ownGoalX + atkSign * 2.4;
          bs.targetZ = Math.max(-3.1, Math.min(3.1, b.z * 0.35));
          bs.sprint = Math.hypot(bs.targetX - p.x, bs.targetZ - p.z) > 2.2;
          bs.pressHeld = false;
        }
      } else {
        // Default sweep
        bs.targetX = ownGoalX + atkSign * 2.4;
        bs.targetZ = Math.max(-3.1, Math.min(3.1, b.z * 0.35));
        bs.sprint = Math.hypot(bs.targetX - p.x, bs.targetZ - p.z) > 2.2;
        bs.pressHeld = false;
      }
      bs.aimX = atkSign;
      bs.aimZ = 0;
      return;
    }

    if (teamHasBall) {
      // Off-the-ball PES attacking movement with hysteresis wings to prevent zig-zagging
      bs.pressHeld = false;
      const carrier = physics.players[b.carrierIndex];
      
      // Wing Channels defined by Z boundaries to stop micro-oscillations
      const channelWidth = 4.0;
      const preferredZ = bs.role === 'STRIKER' ? (carrier.z > 0 ? -7.5 : 7.5) : (p.z >= 0 ? 8.5 : -8.5);
      
      // Apply Hysteresis: Only shift Z if we deviate significantly from the target channel
      if (Math.abs(p.z - preferredZ) > channelWidth) {
        bs.targetZ = preferredZ;
      } else {
        bs.targetZ = p.z; // Maintain current approximate lateral line
      }

      // Takım hücumdayken herkes ileri geçsin: duruma göre pivot da atağa katılır
      const carrierProg = carrier.x * atkSign; // >0 rakip yarı saha
      const carrierIsGK = carrier.aiRole === 'GK' || carrier.isGK;
      if (bs.role === 'STRIKER') {
        let tx = carrier.x + atkSign * 11.5;
        if (carrierIsGK) tx = atkSign > 0 ? Math.max(tx, atkSign * 6) : Math.min(tx, atkSign * 6);
        bs.targetX = Math.max(-PITCH.HALF_W + 4, Math.min(PITCH.HALF_W - 4, tx));
        bs.sprint = Math.hypot(bs.targetX - p.x, bs.targetZ - p.z) > 4.0;
      } else if (carrierProg > 12.0) {
        // Final third: pivot da ceza sahası çevresine girsin, ters kanalda olsun
        bs.targetX = Math.max(-PITCH.HALF_W + 4, Math.min(PITCH.HALF_W - 4, carrier.x + atkSign * 6.0));
        bs.targetZ = carrier.z > 0 ? -6.5 : 6.5;
        bs.sprint = Math.hypot(bs.targetX - p.x, bs.targetZ - p.z) > 5.0;
      } else if (carrierProg > 2.0 || carrierIsGK) {
        // Rakip yarı saha / kaleciden çıkış: pivot taşıyıcının yanında-ilerisinde
        bs.targetX = Math.max(-PITCH.HALF_W + 4, Math.min(PITCH.HALF_W - 4, carrier.x + atkSign * 2.5));
        bs.sprint = Math.hypot(bs.targetX - p.x, bs.targetZ - p.z) > 6.0;
      } else {
        // Kendi yarı saha: pivot geride destekte
        bs.targetX = Math.max(-PITCH.HALF_W + 6, Math.min(PITCH.HALF_W - 6, carrier.x - atkSign * 4.5));
        bs.sprint = false;
      }
      bs.aimX = atkSign;
      bs.aimZ = 0;
      return;
    }

    // Loose ball or Opponent has ball -> Press / Intercept / Cover
    const distToBall = Math.hypot(b.x - p.x, b.z - p.z);
    if (bs.role === 'STRIKER' || p.chaseBallTimer > 0 || (teamPressActive && distToBall < 14)) {
      bs.targetX = predX;
      bs.targetZ = predZ;
      bs.sprint = distToBall > 3.2;
      bs.pressHeld = distToBall < 3.6;
      // Akıllı kayma: topa yakınken ve şans uygunsa kayarak almaya git (kendi sahanda temkinli)
      if (distToBall < 1.7 && p.slideCooldown <= 0 && p.slideTimer <= 0 && Math.random() < this.config.slideChance) {
        const inOwnBox = Math.abs(p.x) > PITCH.HALF_W - 9.5 && Math.abs(p.z) < 9.5 && (p.x * (p.team === MATCH.TEAM_BLUE ? -1 : 1) > 0);
        if (!inOwnBox || distToBall < 1.1) bs.input.shootJustPressed = true;
      }
      const dx = b.x - p.x;
      const dz = b.z - p.z;
      const len = Math.hypot(dx, dz) || 1;
      bs.aimX = dx / len;
      bs.aimZ = dz / len;
    } else {
      // PIVOT stays goal-side between ball and own goal
      bs.targetX = (b.x + ownGoalX) * 0.5;
      bs.targetZ = b.z * 0.65;
      bs.sprint = Math.hypot(bs.targetX - p.x, bs.targetZ - p.z) > 4.5;
      bs.pressHeld = distToBall < 2.2;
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

  _isPassLaneClear(physics, startPos, endPos, threshold = 1.35) {
    const dx = endPos.x - startPos.x;
    const dz = endPos.z - startPos.z;
    const length = Math.hypot(dx, dz);
    if (length < 0.1) return true;
    const ux = dx / length;
    const uz = dz / length;

    for (let i = 0; i < 6; i++) {
      const p = physics.players[i];
      if (!p.active) continue;
      if (p.x === startPos.x && p.z === startPos.z) continue; // Skip passer
      if (p.x === endPos.x && p.z === endPos.z) continue; // Skip receiver

      // Projection of vector (p - start) onto unit pass vector (u)
      const px = p.x - startPos.x;
      const pz = p.z - startPos.z;
      const projection = px * ux + pz * uz;

      if (projection > 0 && projection < length) {
        const closestX = startPos.x + ux * projection;
        const closestZ = startPos.z + uz * projection;
        const distSq = (p.x - closestX)**2 + (p.z - closestZ)**2;
        if (distSq < threshold * threshold) return false;
      }
    }
    return true;
  }
}
