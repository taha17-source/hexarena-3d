/**
 * HexArena 3D v2 — PES-Style 60m x 38m Stadium & Agile Player Physics Constants
 */
export const PITCH = {
  WIDTH: 60,            // X: -30 .. +30
  HEIGHT: 38,           // Z: -19 .. +19
  HALF_W: 30,
  HALF_H: 19,
  CORNER_RADIUS: 4.0,
  GOAL_WIDTH: 8.6,      // Z: -4.3 .. +4.3 (bir tık büyütüldü)
  GOAL_HALF_W: 4.3,
  GOAL_DEPTH: 2.6,
  GOAL_HEIGHT: 2.75,
  POST_RADIUS: 0.14,
  WALL_HEIGHT: 1.10,
};

export const PHYSICS = {
  FIXED_DT: 1 / 120,
  MAX_FRAME_DT: 0.05,
  SUBSTEPS: 2,

  // Smaller, agile PES footballer & ball scale
  PLAYER_RADIUS: 0.46,
  PLAYER_MASS: 1.0,
  PLAYER_BASE_SPEED: 8.2,
  PLAYER_SPRINT_MULT: 1.28,   // ~10.5 m/s sprint
  DRIBBLE_SPEED_MULT: 0.97,
  PLAYER_ACCEL: 72.0,
  PLAYER_DAMPING: 0.83,       // per 60Hz-equivalent step
  PLAYER_MAX_SPEED: 10.6,

  BALL_RADIUS: 0.28,
  BALL_MASS: 0.42,
  BALL_DAMPING: 0.986,        // natural grass roll friction
  BALL_AIR_DRAG: 0.9992,      // per 60Hz-equivalent step, applied to a rising ball only
  BALL_WALL_RESTITUTION: 0.56,// damped stadium board cushion (not pinball!)
  BALL_POST_RESTITUTION: 0.86,
  BALL_PLAYER_RESTITUTION: 0.48,
  BALL_MAX_SPEED: 33.0,
  BALL_GRAVITY: 13.8,

  // PES Close-Control Dribbling, Passing & Tackling
  CONTROL_REACH: 0.38,        // trap reach beyond p.r + b.r
  MAX_TRAP_SPEED: 13.5,       // opponent shots faster than this deflect rather than stick
  DRIBBLE_OFFSET: 0.56,       // ball distance in front of feet
  SPRINT_DRIBBLE_OFFSET: 0.78,

  PASS_MIN_SPEED: 13.5,
  PASS_MAX_SPEED: 22.0,
  THROUGH_LEAD_SEC: 0.68,
  SHOT_MIN_SPEED: 20.0,
  SHOT_MAX_SPEED: 33.0,
  KICK_CHARGE_TIME: 0.55,
  LOFT_VY: 9.4,
  CHIP_SHOT_VY: 10.2,
  FREEKICK_MIN_VY: 6.2,       // set-piece shots cleanly lift over wall/grass
  FINESSE_MIN_SPEED: 18.0,
  FINESSE_MAX_SPEED: 25.5,
  FINESSE_SPIN: 12.5,
  MAGNUS_ACCEL: 0.44,
  MAGNUS_SPEED_NORM: 0.2,
  FREEKICK_MIN_VY: 2.5,

  TACKLE_REACH: 1.18,
  SLIDE_REACH: 1.34,
  SLIDE_SPEED: 13.2,
  SLIDE_DURATION: 0.30,
  SLIDE_COOLDOWN: 0.85,
  STEAL_STUN_SEC: 0.46,

  STAMINA_MAX: 100,
  STAMINA_DRAIN_PER_SEC: 24,
  STAMINA_REGEN_PER_SEC: 24,
};

export const MATCH = {
  DURATION_SEC: 180,          // 3:00
  GOAL_CELEBRATION_SEC: 1.8,
  COUNTDOWN_SEC: 1.8,
  TEAM_BLUE: 'blue',
  TEAM_RED: 'red',
};

export const QUALITY_PRESETS = {
  auto: { label: 'Otomatik (60+ FPS Kilidi)', minScale: 0.68, maxScale: 2.0, startScale: 1.15, shadows: true, crowd: true, aa: true },
  low: { label: 'Düşük (Maksimum Hız)', minScale: 0.65, maxScale: 0.95, startScale: 0.85, shadows: false, crowd: false, aa: false },
  medium: { label: 'Orta (Dengeli 60 FPS)', minScale: 0.75, maxScale: 1.15, startScale: 1.0, shadows: true, crowd: true, aa: false },
  ultra: { label: 'Ultra (Yüksek Kalite)', minScale: 0.85, maxScale: 2.5, startScale: 1.35, shadows: true, crowd: true, aa: true },
};
