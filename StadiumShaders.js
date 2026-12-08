/**
 * HexArena 3D v3 — StadiumShaders.js
 * WebGL2 / ANGLE D3D11 / mobile-safe procedural stadium materials.
 *
 * Zero draw-call bloat: this module only creates reusable ShaderMaterials.
 * It never creates geometry, render targets or extra scene passes.
 *
 * Materials:
 *   createTurfMaterial()        — mowed emerald turf, fwidth-AA markings,
 *                                 centre hex-crest, penalty boxes, ball shadow.
 *   createGoalNetMaterial()     — reactive goal net with decaying uGoalImpact ripple.
 *   createNeonWallMaterial()    — neon hex-cell glass perimeter wall.
 *   createPlayerHudMaterial()   — instanced player ground rings.
 *   createNameplateMaterial()   — instanced atlas nameplates.
 */
import * as THREE from 'three';
import { PITCH } from '../core/Constants.js';
import { getThemePreset } from './ArenaPresets.js';

export { getThemePreset };

/* -------------------------------------------------------------------------- */
/*                                  TURF                                      */
/* -------------------------------------------------------------------------- */

const TURF_VERT = /* glsl */ `
  varying vec3 vWorldPos;
  varying vec2 vUv;

  void main() {
    vUv = uv;
    vec4 worldPos = modelMatrix * vec4(position, 1.0);
    vWorldPos = worldPos.xyz;
    gl_Position = projectionMatrix * viewMatrix * worldPos;
  }
`;

const TURF_FRAG = /* glsl */ `
  uniform vec3 uTurfA;
  uniform vec3 uTurfB;
  uniform vec3 uLineColor;
  uniform vec3 uAccentBlue;
  uniform vec3 uAccentRed;
  uniform vec3 uWallGlow;
  uniform vec3 uBallPos;
  uniform vec2 uPitchHalf;
  uniform float uCornerR;
  uniform float uGoalHalfW;
  uniform float uGoalDepth;
  uniform float uGoalFlash;
  uniform float uTime;

  varying vec3 vWorldPos;
  varying vec2 vUv;

  float sdRoundBox(vec2 p, vec2 b, float r) {
    vec2 q = abs(p) - b + vec2(r);
    return min(max(q.x, q.y), 0.0) + length(max(q, 0.0)) - r;
  }

  float sdBox(vec2 p, vec2 b) {
    vec2 d = abs(p) - b;
    return length(max(d, 0.0)) + min(max(d.x, d.y), 0.0);
  }

  // Pointy-top regular hexagon, signed distance in metres.
  float sdHexagon(vec2 p, float r) {
    const vec3 k = vec3(-0.866025404, 0.5, 0.577350269);
    p = abs(p);
    p -= 2.0 * min(dot(k.xy, p), 0.0) * k.xy;
    p -= vec2(clamp(p.x, -k.z * r, k.z * r), r);
    return length(p) * sign(p.y);
  }

  // Crisp stroke with derivative-based coverage. Never becomes sub-pixel thin.
  float aaStroke(float dist, float halfWidth) {
    float fw = max(fwidth(dist), 0.0035);
    return 1.0 - smoothstep(halfWidth - fw, halfWidth + fw, abs(dist));
  }

  // Filled region with derivative-based edge anti-aliasing.
  float aaFill(float dist) {
    float fw = max(fwidth(dist), 0.0035);
    return 1.0 - smoothstep(-fw, fw, dist);
  }

  void main() {
    vec2 p = vWorldPos.xz;
    vec2 ap = vec2(abs(p.x), p.y);

    /* ------------------------------------------------------------------ */
    /* 1. Mowed emerald turf: 3 m mower bands + 6 m cross-cut + grain.     */
    /* ------------------------------------------------------------------ */
    float stripeX = mod(floor((p.x + uPitchHalf.x) / 3.0), 2.0);
    float crossCut = mod(floor((p.y + uPitchHalf.y) / 6.0), 2.0);

    vec3 turf = mix(uTurfA, uTurfB, stripeX);
    turf *= 0.968 + 0.052 * crossCut;
    turf *= 0.982 + 0.032 * smoothstep(-uPitchHalf.y, uPitchHalf.y, p.y);

    // Fine grass grain, kept tiny so it never reads as noise.
    float grain = fract(sin(dot(floor(p * 16.0), vec2(12.9898, 78.233))) * 43758.5453);
    turf += vec3((grain - 0.5) * 0.02);

    // Faint diagonal mower brush marks.
    float mow = 0.5 + 0.5 * sin((p.x + p.y) * 2.1);
    turf *= 0.992 + mow * 0.014;

    /* ------------------------------------------------------------------ */
    /* 2. Sharp FIFA rectangular pitch + outer run-off turf apron.         */
    /* ------------------------------------------------------------------ */
    float pitchDist = sdBox(p, uPitchHalf);
    float apronDist = sdBox(p, uPitchHalf + vec2(2.4, 2.4));
    float goalFloorDist = sdBox(
      vec2(abs(p.x) - (uPitchHalf.x + uGoalDepth * 0.5), p.y),
      vec2(uGoalDepth * 0.52, uGoalHalfW)
    );

    float insideTurf = aaFill(min(pitchDist, goalFloorDist));
    float insideApron = aaFill(apronDist);
    float inGoalMouth = aaFill(goalFloorDist) * (1.0 - aaFill(pitchDist));
    turf = mix(turf, turf * 0.74, inGoalMouth * 0.72);

    // Dış koşu alanı (koyu zümrüt-fütüristik kenar bandı) ve stadyum zemini
    vec3 runoffColor = mix(uTurfA * 0.42, vec3(0.035, 0.105, 0.125), 0.52);
    vec3 outerColor = vec3(0.035, 0.055, 0.088);
    vec3 col = mix(outerColor, runoffColor, insideApron);
    col = mix(col, turf, insideTurf);

    /* ------------------------------------------------------------------ */
    /* 3. UEFA / FIFA pitch markings + subtle cyber boundary halo.         */
    /* ------------------------------------------------------------------ */
    float lineHalfWidth = 0.075;
    float mark = 0.0;

    // Taç ve kale çizgileri (keskin dikdörtgen + hafif holografik kenar parıltısı)
    float boundaryMark = aaStroke(pitchDist, 0.135);
    float boundaryGlow = exp(-abs(pitchDist) * 4.2) * 0.18;
    col += mix(uAccentBlue, uLineColor, 0.45) * boundaryGlow;
    mark = max(mark, boundaryMark);

    // Halfway line.
    mark = max(mark, aaStroke(p.x, lineHalfWidth) * step(abs(p.y), uPitchHalf.y + 0.02));

    // Centre circle and centre spot.
    mark = max(mark, aaStroke(length(p) - 5.2, lineHalfWidth));
    mark = max(mark, aaFill(length(p) - 0.24));

    // 18-yard penalty area (9.5 m deep x 19 m wide).
    float penaltyCenterX = uPitchHalf.x - 4.75;
    mark = max(mark, aaStroke(sdBox(ap - vec2(penaltyCenterX, 0.0), vec2(4.75, 9.5)), lineHalfWidth));

    // 6-yard goal area (3.6 m deep x 11.2 m wide).
    float goalAreaCenterX = uPitchHalf.x - 1.8;
    mark = max(mark, aaStroke(sdBox(ap - vec2(goalAreaCenterX, 0.0), vec2(1.8, 5.6)), lineHalfWidth));

    // Penalty spot and the D-arc outside the penalty area.
    float penaltySpotX = uPitchHalf.x - 6.6;
    vec2 penaltySpot = vec2(penaltySpotX, 0.0);
    mark = max(mark, aaFill(length(ap - penaltySpot) - 0.18));
    mark = max(
      mark,
      aaStroke(length(ap - penaltySpot) - 4.2, lineHalfWidth) *
        step(ap.x, uPitchHalf.x - 9.5)
    );

    // Corner arcs (radius 1 m).
    float cornerArc = aaStroke(length(ap - uPitchHalf) - 1.0, lineHalfWidth);
    cornerArc *= step(uPitchHalf.x - 1.6, ap.x) * step(uPitchHalf.y - 1.6, ap.y);
    mark = max(mark, cornerArc);

    col = mix(col, uLineColor, clamp(mark, 0.0, 1.0) * 0.94);
    col = mix(col, uLineColor, clamp(boundaryMark, 0.0, 1.0));

    /* ------------------------------------------------------------------ */
    /* 4. Centre hex-crest (badge, double ring, core and six neon ticks).  */
    /* ------------------------------------------------------------------ */
    float hexOuter = sdHexagon(p, 2.85);
    float badge = aaFill(hexOuter);
    vec3 badgeColor = mix(uTurfA * 0.18, vec3(0.020, 0.070, 0.092), 0.62);
    col = mix(col, badgeColor, badge * 0.72);

    float ringOuter = aaStroke(hexOuter, 0.055);
    float ringInner = aaStroke(sdHexagon(p, 2.18), 0.038);
    float core = aaFill(sdHexagon(p, 0.66));
    float coreRing = aaStroke(sdHexagon(p, 0.98), 0.030);

    col = mix(col, uLineColor, ringOuter * 0.95);
    col = mix(col, mix(uAccentBlue, uLineColor, 0.35), ringInner * 0.90);
    col = mix(col, uLineColor, coreRing * 0.90);
    col = mix(col, uAccentBlue, core * 0.95);

    // Six short radial ticks between the inner ring and the badge edge.
    float angle = atan(p.y, p.x);
    float tickMask = 1.0 - smoothstep(0.015, 0.085, abs(fract(angle * 0.9549297) - 0.5));
    float radius = length(p);
    float tickBand = aaFill(radius - 1.90) * (1.0 - aaFill(radius - 1.55));
    col = mix(col, uAccentBlue, tickMask * tickBand * 0.82);

    /* ------------------------------------------------------------------ */
    /* 5. Floodlight falloff, goal celebration flash, ball contact shadow. */
    /* ------------------------------------------------------------------ */
    float flood = 1.0 - smoothstep(14.0, 44.0, length(p * vec2(0.72, 1.0)));
    col *= 0.850 + 0.240 * flood;
    col += uWallGlow * (uGoalFlash * 0.14) * (0.55 + 0.45 * insideTurf);

    float ballDist = length(p - uBallPos.xz);
    float ballHeight = max(0.0, uBallPos.y);
    float shadowRadius = 0.30 + ballHeight * 0.16;
    float shadowAA = max(fwidth(ballDist) * 1.5, 0.02);
    float shadowMask = 1.0 - smoothstep(
      shadowRadius * 0.28,
      shadowRadius + shadowAA,
      ballDist
    );
    float shadowStrength = 0.52 * exp(-ballHeight * 0.55);
    col *= 1.0 - shadowMask * shadowStrength;

    gl_FragColor = vec4(col, 1.0);
  }
`;

export function createTurfMaterial(themeName = 'champions') {
  const preset = getThemePreset(themeName);
  return new THREE.ShaderMaterial({
    uniforms: {
      uTurfA: { value: new THREE.Color(preset.turfPrimary) },
      uTurfB: { value: new THREE.Color(preset.turfStripe) },
      uLineColor: { value: new THREE.Color(preset.lineColor) },
      uAccentBlue: { value: new THREE.Color(preset.accentBlue) },
      uAccentRed: { value: new THREE.Color(preset.accentRed) },
      uWallGlow: { value: new THREE.Color(preset.wallGlow) },
      uBallPos: { value: new THREE.Vector3(0, 0, 0) },
      uPitchHalf: { value: new THREE.Vector2(PITCH.HALF_W, PITCH.HALF_H) },
      uCornerR: { value: PITCH.CORNER_RADIUS },
      uGoalHalfW: { value: PITCH.GOAL_HALF_W },
      uGoalDepth: { value: PITCH.GOAL_DEPTH },
      uGoalFlash: { value: 0.0 },
      uTime: { value: 0.0 },
    },
    vertexShader: TURF_VERT,
    fragmentShader: TURF_FRAG,
    extensions: { derivatives: true },
  });
}

/* -------------------------------------------------------------------------- */
/*                                 GOAL NET                                   */
/* -------------------------------------------------------------------------- */

const NET_VERT = /* glsl */ `
  uniform float uTime;
  uniform float uGoalImpact;
  uniform vec3 uImpactPoint;

  varying vec3 vLocalPos;
  varying float vRipple;

  void main() {
    vLocalPos = position;

    vec4 worldPos = modelMatrix * vec4(position, 1.0);
    float dist = length(worldPos.xyz - uImpactPoint);
    float envelope = exp(-dist * 0.55);

    // Outward ring wave. uGoalImpact is 1 at impact and decays to 0.
    float wave = sin(dist * 6.0 - uTime * 20.0) * envelope;
    float snap = uGoalImpact * (0.35 + 0.65 * uGoalImpact);

    vec3 displaced = position + normal * (wave * snap * 0.34);
    displaced.y -= envelope * snap * 0.04;

    vRipple = abs(wave) * snap;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(displaced, 1.0);
  }
`;

const NET_FRAG = /* glsl */ `
  uniform vec3 uNetColor;
  uniform float uGoalImpact;

  varying vec3 vLocalPos;
  varying float vRipple;

  void main() {
    // Two crossing sets of net cords, anti-aliased with screen derivatives.
    float cordA = abs(fract((vLocalPos.x + vLocalPos.z) * 4.0) - 0.5);
    float cordB = abs(fract(vLocalPos.y * 4.0) - 0.5);
    float cordDist = min(cordA, cordB);

    float fw = max(fwidth(cordDist), 0.0025);
    float wire = 1.0 - smoothstep(0.060 - fw, 0.060 + fw, cordDist);
    if (wire < 0.02) discard;

    float glow = uGoalImpact * uGoalImpact;
    vec3 baseColor = mix(vec3(0.90, 0.96, 1.0), uNetColor, 0.28);
    vec3 col = baseColor + uNetColor * (0.38 + 0.90 * glow + vRipple * 1.40);
    float alpha = wire * (0.42 + glow * 0.42);

    gl_FragColor = vec4(col, alpha);
  }
`;

export function createGoalNetMaterial(colorHex = 0x38bdf8) {
  return new THREE.ShaderMaterial({
    uniforms: {
      uNetColor: { value: new THREE.Color(colorHex) },
      uTime: { value: 0.0 },
      uGoalImpact: { value: 0.0 },
      uImpactPoint: { value: new THREE.Vector3(0, 1, 0) },
    },
    vertexShader: NET_VERT,
    fragmentShader: NET_FRAG,
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
}

/* -------------------------------------------------------------------------- */
/*                         NEON HEX GLASS WALL                                */
/* -------------------------------------------------------------------------- */

const WALL_VERT = /* glsl */ `
  varying vec2 vUv;
  varying vec3 vWorldPos;
  varying vec3 vViewNormal;
  varying vec3 vViewDir;
  varying float vWallCoord;
  varying float vWallY;

  void main() {
    vUv = uv;

    vec4 worldPos = modelMatrix * vec4(position, 1.0);
    vWorldPos = worldPos.xyz;
    vWallY = worldPos.y;

    vec3 worldNormal = normalize(mat3(modelMatrix) * normal);
    vec2 tangentRaw = vec2(-worldNormal.z, worldNormal.x);
    vec2 tangent = tangentRaw / max(length(tangentRaw), 0.0001);
    vWallCoord = dot(worldPos.xz, tangent);

    vec4 viewPos = viewMatrix * worldPos;
    vViewNormal = normalize(normalMatrix * normal);
    vViewDir = normalize(-viewPos.xyz);

    gl_Position = projectionMatrix * viewPos;
  }
`;

const WALL_FRAG = /* glsl */ `
  uniform vec3 uGlowColor;
  uniform vec3 uBlueColor;
  uniform vec3 uRedColor;
  uniform float uTime;
  uniform float uPulse;

  varying vec2 vUv;
  varying vec3 vWorldPos;
  varying vec3 vViewNormal;
  varying vec3 vViewDir;
  varying float vWallCoord;
  varying float vWallY;

  // Nearest hexagon centre in a regular hex lattice.
  vec4 hexCoords(vec2 p) {
    vec2 r = vec2(1.0, 1.7320508);
    vec2 h = r * 0.5;
    vec2 a = mod(p, r) - h;
    vec2 b = mod(p - h, r) - h;
    vec2 gv = dot(a, a) < dot(b, b) ? a : b;
    return vec4(gv, p - gv);
  }

  // Distance to the hexagon boundary in lattice units (0 at centre, 0.5 at edge).
  float hexEdge(vec2 gv) {
    vec2 q = abs(gv);
    return max(dot(q, vec2(0.5, 0.8660254)), q.x);
  }

  void main() {
    const float cellSize = 0.62;
    vec2 hexPos = vec2(vWallCoord, vWallY) / cellSize;

    vec4 cell = hexCoords(hexPos);
    float edgeDist = hexEdge(cell.xy);
    vec2 cellId = cell.zw;

    float edgeAA = max(fwidth(edgeDist), 0.004);

    // Thin neon rim just inside every glass cell.
    float rimIn = smoothstep(0.452 - edgeAA, 0.452 + edgeAA, edgeDist);
    float rimOut = smoothstep(0.493 - edgeAA, 0.493 + edgeAA, edgeDist);
    float rim = clamp(rimIn - rimOut, 0.0, 1.0);

    // Soft tinted glass fill.
    float fill = 1.0 - smoothstep(0.445 - edgeAA, 0.445 + edgeAA, edgeDist);

    // Per-cell random shimmer, deterministic and loop-free.
    float rnd = fract(sin(dot(cellId, vec2(127.1, 311.7))) * 43758.5453);
    float shimmer = 0.62 + 0.38 * sin(uTime * 1.7 + rnd * 6.2831853);

    // View-dependent glass reflection.
    vec3 n = normalize(vViewNormal + vec3(0.0001));
    vec3 v = normalize(vViewDir + vec3(0.0001));
    float ndv = clamp(dot(n, v), 0.0, 1.0);
    float fresnel = pow(1.0 - ndv, 2.4);

    // Blue / red team energy travels along the arena.
    float sideBlend = smoothstep(-28.0, 28.0, vWorldPos.x);
    vec3 teamGlow = mix(uBlueColor, uRedColor, sideBlend);
    vec3 neon = mix(uGlowColor, teamGlow, 0.34);

    vec3 glassBase = mix(vec3(0.012, 0.026, 0.045), teamGlow * 0.36, fresnel * 0.85);
    vec3 col = glassBase;
    col += neon * (rim * (0.72 + fresnel * 1.15));
    col += neon * (fill * (0.045 + shimmer * 0.11));
    col += neon * (fresnel * 0.34);

    // Bright top and bottom glass trim.
    float topTrim = smoothstep(0.880, 0.990, vUv.y);
    float bottomTrim = 1.0 - smoothstep(0.010, 0.100, vUv.y);
    float trim = max(topTrim, bottomTrim);
    col += mix(uGlowColor, vec3(1.0), 0.22) * trim * (1.10 + uPulse * 1.60);

    // Celebration / perimeter pulse.
    col += neon * uPulse * (0.48 + rim * 1.45 + fresnel * 0.70);

    float alpha = 0.085 + fresnel * 0.280 + rim * 0.580 + trim * 0.820 + uPulse * 0.160;
    alpha = clamp(alpha, 0.0, 0.940);

    gl_FragColor = vec4(col, alpha);
  }
`;

export function createNeonWallMaterial(glowHex = 0x38bdf8, blueHex = 0x2563eb, redHex = 0xdc2626) {
  return new THREE.ShaderMaterial({
    uniforms: {
      uGlowColor: { value: new THREE.Color(glowHex) },
      uBlueColor: { value: new THREE.Color(blueHex) },
      uRedColor: { value: new THREE.Color(redHex) },
      uTime: { value: 0.0 },
      uPulse: { value: 0.0 },
    },
    vertexShader: WALL_VERT,
    fragmentShader: WALL_FRAG,
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
}

/* -------------------------------------------------------------------------- */
/*                         INSTANCED PLAYER HUD                               */
/* -------------------------------------------------------------------------- */

const PLAYER_HUD_VERT = /* glsl */ `
  attribute vec4 aHud;
  attribute vec3 aTeamCol;
  varying vec2 vUv;
  varying vec4 vHud;
  varying vec3 vTeamCol;

  void main() {
    vUv = uv;
    vHud = aHud;
    vTeamCol = aTeamCol;
    vec4 mvPos = modelViewMatrix * instanceMatrix * vec4(position, 1.0);
    gl_Position = projectionMatrix * mvPos;
  }
`;

const PLAYER_HUD_FRAG = /* glsl */ `
  varying vec2 vUv;
  varying vec4 vHud;
  varying vec3 vTeamCol;

  void main() {
    vec2 p = vUv * 2.0 - 1.0;
    float r = length(p);
    if (r > 1.0) discard;

    float charge = vHud.x;
    float stamina = vHud.y;
    float isHuman = vHud.z;
    float hasBall = vHud.w;

    float shadow = (1.0 - smoothstep(0.18, 0.62, r)) * 0.44;
    vec3 col = vec3(0.0);
    float alpha = shadow;

    float ang = atan(p.y, p.x + 0.00001);
    float normAng = fract((ang + 1.5707963) / 6.2831853);

    // PES-style base selection ring.
    float ringDist = abs(r - 0.72);
    float baseRing = 1.0 - smoothstep(0.03, 0.065, ringDist);
    vec3 ringCol = hasBall > 0.5
      ? vec3(0.22, 0.95, 0.55)
      : (isHuman > 0.5 ? vec3(1.0, 0.85, 0.25) : vTeamCol);
    col = mix(col, ringCol, baseRing);
    alpha = max(alpha, baseRing * (isHuman > 0.5 || hasBall > 0.5 ? 0.88 : 0.42));

    // Shot charge arc (outer ring).
    if (charge > 0.01) {
      float arcBand = 1.0 - smoothstep(0.04, 0.075, abs(r - 0.88));
      float fillMask = step(normAng, charge);
      vec3 chargeCol = mix(vec3(0.2, 0.95, 0.45), vec3(1.0, 0.28, 0.2), charge);
      col = mix(col, chargeCol, arcBand * fillMask);
      alpha = max(alpha, arcBand * fillMask * 0.95);
    }

    // Stamina arc for the human-controlled player.
    if (isHuman > 0.5) {
      float stamBand = 1.0 - smoothstep(0.025, 0.05, abs(r - 0.58));
      float stamFill = step(normAng, stamina);
      vec3 stamCol = stamina < 0.25 ? vec3(1.0, 0.30, 0.25) : vec3(0.22, 0.88, 1.0);
      col = mix(col, stamCol, stamBand * stamFill * 0.75);
      alpha = max(alpha, stamBand * stamFill * 0.52);
    }

    gl_FragColor = vec4(col, alpha);
  }
`;

export function createPlayerHudMaterial() {
  return new THREE.ShaderMaterial({
    vertexShader: PLAYER_HUD_VERT,
    fragmentShader: PLAYER_HUD_FRAG,
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
}

/* -------------------------------------------------------------------------- */
/*                            INSTANCED NAMEPLATES                            */
/* -------------------------------------------------------------------------- */

const NAMEPLATE_VERT = /* glsl */ `
  attribute float aSlot;
  varying vec2 vUv;
  varying float vSlot;

  void main() {
    vUv = uv;
    vSlot = aSlot;
    vec4 mvPos = modelViewMatrix * instanceMatrix * vec4(position, 1.0);
    gl_Position = projectionMatrix * mvPos;
  }
`;

const NAMEPLATE_FRAG = /* glsl */ `
  uniform sampler2D uAtlas;
  varying vec2 vUv;
  varying float vSlot;

  void main() {
    float row = floor(vSlot + 0.5);
    float vMin = (5.0 - row) / 6.0;
    float vMax = (6.0 - row) / 6.0;
    vec2 atlasUv = vec2(vUv.x, mix(vMin, vMax, vUv.y));
    vec4 tex = texture2D(uAtlas, atlasUv);
    if (tex.a < 0.06) discard;
    gl_FragColor = tex;
  }
`;

export function createNameplateMaterial(atlasTexture) {
  return new THREE.ShaderMaterial({
    uniforms: {
      uAtlas: { value: atlasTexture },
    },
    vertexShader: NAMEPLATE_VERT,
    fragmentShader: NAMEPLATE_FRAG,
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
}
