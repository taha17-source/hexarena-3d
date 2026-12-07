/**
 * HexArena 3D v2 — WebGL2 / ANGLE D3D11-Safe Procedural Shaders
 * Parameterized for 60m x 38m PES Broadcast Stadium.
 */
import * as THREE from 'three';
import { PITCH } from '../core/Constants.js';
import { getThemePreset } from './ArenaPresets.js';

export { getThemePreset };

const TURF_VERT = /* glsl */ `
  varying vec3 vWorldPos;
  varying vec2 vUv;
  void main() {
    vUv = uv;
    vec4 wp = modelMatrix * vec4(position, 1.0);
    vWorldPos = wp.xyz;
    gl_Position = projectionMatrix * viewMatrix * wp;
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

  float aaStroke(float dist, float halfWidth) {
    float fw = max(fwidth(dist), 0.003);
    return 1.0 - smoothstep(halfWidth - fw, halfWidth + fw, abs(dist));
  }

  float aaDisc(float dist) {
    float fw = max(fwidth(dist), 0.003);
    return 1.0 - smoothstep(-fw, fw, dist);
  }

  void main() {
    vec2 p = vWorldPos.xz;

    // 1. Mowed 3m vertical + subtle cross-cut grass stripes
    float stripeX = mod(floor((p.x + uPitchHalf.x) / 3.0), 2.0);
    float stripeZ = mod(floor((p.y + uPitchHalf.y) / 6.0), 2.0);
    vec3 baseTurf = mix(uTurfA, uTurfB, stripeX);
    baseTurf *= (0.98 + 0.03 * stripeZ);

    // Micro turf grass grain
    float grain = fract(sin(dot(floor(p * 18.0), vec2(12.9898, 78.233))) * 43758.5453);
    baseTurf += vec3((grain - 0.5) * 0.022);

    // Inside pitch & goal boxes vs outer track apron
    float pitchDist = sdRoundBox(p, uPitchHalf, uCornerR);
    float goalFloorDist = sdBox(vec2(abs(p.x) - (uPitchHalf.x + uGoalDepth * 0.5), p.y), vec2(uGoalDepth * 0.52, uGoalHalfW));
    float insideTurf = aaDisc(min(pitchDist, goalFloorDist));

    // Slightly darker turf inside goal mouths
    float inGoalZone = aaDisc(goalFloorDist) * (1.0 - aaDisc(pitchDist));
    baseTurf = mix(baseTurf, baseTurf * 0.78, inGoalZone * 0.7);

    // Outer stadium track apron (dark slate/emerald border)
    vec3 apronCol = mix(uTurfA * 0.30, vec3(0.06, 0.09, 0.14), 0.62);
    vec3 col = mix(apronCol, baseTurf, insideTurf);

    // 2. Crisp fwidth anti-aliased UEFA / PES pitch markings
    float lw = 0.075;
    float lines = 0.0;

    // Touchlines & goal lines
    lines = max(lines, aaStroke(pitchDist, lw));

    // Halfway line & center circle (r = 5.2m) + center spot
    float onMidLine = aaStroke(p.x, lw) * step(abs(p.y), uPitchHalf.y + 0.02);
    lines = max(lines, onMidLine);
    lines = max(lines, aaStroke(length(p) - 5.2, lw));
    lines = max(lines, aaDisc(length(p) - 0.24));

    // 18-yard Penalty Area (9.5m deep x 19m wide -> halfW 9.5) & 6-yard Goal Area (3.6m deep x 11.2m wide -> halfW 5.6)
    vec2 ap = vec2(abs(p.x), p.y);
    float penX = uPitchHalf.x - 4.75;
    float boxX = uPitchHalf.x - 1.8;
    float penSpotX = uPitchHalf.x - 6.6;

    float penBox = aaStroke(sdBox(ap - vec2(penX, 0.0), vec2(4.75, 9.5)), lw);
    float goalBox = aaStroke(sdBox(ap - vec2(boxX, 0.0), vec2(1.8, 5.6)), lw);
    float penSpot = aaDisc(length(ap - vec2(penSpotX, 0.0)) - 0.18);
    float penArc = aaStroke(length(ap - vec2(penSpotX, 0.0)) - 4.2, lw) * step(ap.x, uPitchHalf.x - 9.5);
    lines = max(lines, max(max(penBox, goalBox), max(penSpot, penArc)));

    col = mix(col, uLineColor, lines * 0.92);

    // 3. Stadium floodlight illumination + goal celebration flash
    float spotFalloff = 1.0 - smoothstep(14.0, 40.0, length(p * vec2(0.7, 1.0)));
    col *= (0.86 + 0.22 * spotFalloff);
    col += uWallGlow * (uGoalFlash * 0.18);

    // 4. Dynamic soft ball shadow
    float bDist = length(p - uBallPos.xz);
    float shadowR = 0.34 + max(0.0, uBallPos.y) * 0.18;
    float shadowMask = 1.0 - smoothstep(shadowR * 0.32, shadowR, bDist);
    float shadowAlpha = 0.56 * exp(-max(0.0, uBallPos.y) * 0.62);
    col *= (1.0 - shadowMask * shadowAlpha);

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

const NET_VERT = /* glsl */ `
  uniform float uTime;
  uniform float uGoalImpact;
  uniform vec3 uImpactPoint;
  varying vec3 vLocalPos;
  varying float vRipple;

  void main() {
    vLocalPos = position;
    vec4 wp = modelMatrix * vec4(position, 1.0);
    float dist = length(wp.xyz - uImpactPoint);
    float wave = sin(dist * 5.2 - uTime * 22.0) * exp(-dist * 0.42);
    float amp = uGoalImpact * 0.36;
    vec3 displaced = position + normal * (wave * amp);
    vRipple = abs(wave) * uGoalImpact;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(displaced, 1.0);
  }
`;

const NET_FRAG = /* glsl */ `
  uniform vec3 uNetColor;
  uniform float uGoalImpact;
  varying vec3 vLocalPos;
  varying float vRipple;

  void main() {
    float g1 = abs(fract((vLocalPos.x + vLocalPos.z) * 4.5) - 0.5);
    float g2 = abs(fract(vLocalPos.y * 4.5) - 0.5);
    float wire = 1.0 - smoothstep(0.05, 0.14, min(g1, g2));
    if (wire < 0.08) discard;

    vec3 col = mix(vec3(0.92, 0.96, 1.0), uNetColor, 0.25 + uGoalImpact * 0.75);
    col += uNetColor * (vRipple * 1.1);
    gl_FragColor = vec4(col, wire * (0.48 + uGoalImpact * 0.38));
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

const WALL_VERT = /* glsl */ `
  varying vec3 vWorldPos;
  varying vec2 vUv;
  void main() {
    vUv = uv;
    vec4 wp = modelMatrix * vec4(position, 1.0);
    vWorldPos = wp.xyz;
    gl_Position = projectionMatrix * viewMatrix * wp;
  }
`;

const WALL_FRAG = /* glsl */ `
  uniform vec3 uGlowColor;
  uniform vec3 uBlueColor;
  uniform vec3 uRedColor;
  uniform float uTime;
  uniform float uPulse;
  varying vec3 vWorldPos;
  varying vec2 vUv;

  void main() {
    // Sleek LED stadium perimeter ad-boards
    float sideBlend = smoothstep(-28.0, 28.0, vWorldPos.x);
    vec3 teamGlow = mix(uBlueColor, uRedColor, sideBlend);

    float panel = step(0.12, fract(vWorldPos.x * 0.25 + vWorldPos.z * 0.25 - uTime * 0.12));
    float topTrim = smoothstep(0.86, 0.99, vUv.y);
    float botTrim = 1.0 - smoothstep(0.0, 0.12, vUv.y);
    float trim = max(topTrim, botTrim);

    vec3 baseCol = mix(vec3(0.05, 0.08, 0.14), teamGlow * 0.35, panel * 0.45);
    vec3 col = mix(baseCol, uGlowColor, trim * 0.85) + uGlowColor * (uPulse * 0.55);
    float alpha = clamp(0.62 + trim * 0.32 + uPulse * 0.12, 0.0, 0.95);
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

    float ang = atan(p.y, p.x);
    float normAng = fract((ang + 1.5707963) / 6.2831853);

    // Subtle PES base selection ring
    float ringDist = abs(r - 0.72);
    float baseRing = 1.0 - smoothstep(0.03, 0.065, ringDist);
    vec3 ringCol = hasBall > 0.5 ? vec3(0.22, 0.95, 0.55) : (isHuman > 0.5 ? vec3(1.0, 0.85, 0.25) : vTeamCol);
    col = mix(col, ringCol, baseRing);
    alpha = max(alpha, baseRing * (isHuman > 0.5 || hasBall > 0.5 ? 0.88 : 0.42));

    // Shot charge arc (outer ring)
    if (charge > 0.01) {
      float arcBand = 1.0 - smoothstep(0.04, 0.075, abs(r - 0.88));
      float fillMask = step(normAng, charge);
      vec3 chgCol = mix(vec3(0.2, 0.95, 0.45), vec3(1.0, 0.28, 0.2), charge);
      col = mix(col, chgCol, arcBand * fillMask);
      alpha = max(alpha, arcBand * fillMask * 0.95);
    }

    // Stamina arc for human player
    if (isHuman > 0.5) {
      float stamBand = 1.0 - smoothstep(0.025, 0.05, abs(r - 0.58));
      float stamFill = step(normAng, stamina);
      vec3 stamCol = stamina < 0.25 ? vec3(1.0, 0.3, 0.25) : vec3(0.22, 0.88, 1.0);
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
