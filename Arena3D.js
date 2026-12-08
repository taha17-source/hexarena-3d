/**
 * HexArena 3D v2 — PES Broadcast 3D Stadium & Articulated 3D Footballers (< 30 Draw Calls)
 * Zero per-frame heap allocations. Supports Broadcast / Follow / Top cameras,
 * Quality tiers, Stadium Themes, Instanced Crowd, Articulated 3D Players, and Pooled VFX.
 */
import * as THREE from 'three';
import { PITCH, PHYSICS, MATCH, QUALITY_PRESETS } from '../core/Constants.js';
import { getViewportSize } from '../systems/Viewport.js';
import { getThemePreset } from './ArenaPresets.js';
import {
  createTurfMaterial,
  createGoalNetMaterial,
  createNeonWallMaterial,
  createPlayerHudMaterial,
  createNameplateMaterial,
} from './StadiumShaders.js';

const TRAIL_POOL_SIZE = 20;
const SHOCK_POOL_SIZE = 8;
const CONFETTI_POOL_SIZE = 84;
const CROWD_COUNT = 320;

const SKIN_TONES = [0xf1c27d, 0xe0ac69, 0xc68642, 0xfad3b0, 0x8d5524, 0xd99b66];
const HAIR_TONES = [0x1e1b18, 0x3b271a, 0x7c5329, 0x111827, 0xca8a04, 0x292524];

function mergeBufferGeometries(geos) {
  let totalVerts = 0;
  let totalIndices = 0;
  for (let i = 0; i < geos.length; i++) {
    const g = geos[i];
    const pos = g.getAttribute('position');
    totalVerts += pos.count;
    totalIndices += g.index ? g.index.count : pos.count;
  }

  const positions = new Float32Array(totalVerts * 3);
  const normals = new Float32Array(totalVerts * 3);
  const uvs = new Float32Array(totalVerts * 2);
  const indices = new Uint32Array(totalIndices);

  let vOffset = 0;
  let iOffset = 0;

  for (let i = 0; i < geos.length; i++) {
    const g = geos[i];
    const pos = g.getAttribute('position');
    const norm = g.getAttribute('normal');
    const uv = g.getAttribute('uv');
    const count = pos.count;

    positions.set(pos.array, vOffset * 3);
    if (norm) normals.set(norm.array, vOffset * 3);
    else for (let k = 0; k < count; k++) normals[(vOffset + k) * 3 + 1] = 1;
    if (uv) uvs.set(uv.array, vOffset * 2);

    if (g.index) {
      const idxArr = g.index.array;
      for (let k = 0; k < idxArr.length; k++) indices[iOffset + k] = idxArr[k] + vOffset;
      iOffset += idxArr.length;
    } else {
      for (let k = 0; k < count; k++) indices[iOffset + k] = vOffset + k;
      iOffset += count;
    }
    vOffset += count;
  }

  const merged = new THREE.BufferGeometry();
  merged.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  merged.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
  merged.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  merged.setIndex(new THREE.BufferAttribute(indices, 1));
  return merged;
}

function buildBallTexture() {
  const size = 512;
  const c = document.createElement('canvas');
  c.width = size;
  c.height = size;
  const ctx = c.getContext('2d');

  ctx.fillStyle = '#f8fafc';
  ctx.fillRect(0, 0, size, size);

  const cols = 8;
  const rows = 4;
  const dx = size / cols;
  const dy = size / rows;

  for (let r = -1; r <= rows + 1; r++) {
    for (let col = -1; col <= cols + 1; col++) {
      const cx = (col + (r % 2) * 0.5) * dx;
      const cy = r * dy;
      const rad = dx * 0.34;
      ctx.beginPath();
      for (let s = 0; s < 6; s++) {
        const ang = (s * Math.PI) / 3 + Math.PI / 6;
        const px = cx + Math.cos(ang) * rad;
        const py = cy + Math.sin(ang) * rad;
        if (s === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.closePath();
      if ((col + r) % 2 === 0) {
        ctx.fillStyle = '#0f172a';
        ctx.fill();
        ctx.strokeStyle = '#38bdf8';
        ctx.lineWidth = 2.5;
        ctx.stroke();
      } else {
        ctx.strokeStyle = '#94a3b8';
        ctx.lineWidth = 2;
        ctx.stroke();
      }
    }
  }

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  return tex;
}

function buildHalfPerimeterPoints(sideSign) {
  const pts = [];
  // LED reklam panoları gerçek saha çizgisinin 2.4m dışında durur (taç çizgisi net belli olur)
  const apron = 2.4;
  const hw = PITCH.HALF_W + apron;
  const hh = PITCH.HALF_H + apron;
  const r = PITCH.CORNER_RADIUS;
  const cx = hw - r;
  const cz = hh - r;
  const segs = 10;

  pts.push({ x: sideSign * 0.0, z: sideSign * (PITCH.GOAL_HALF_W + 0.6) });
  pts.push({ x: sideSign * hw, z: sideSign * (PITCH.GOAL_HALF_W + 0.6) });
  pts.push({ x: sideSign * hw, z: sideSign * cz });

  for (let i = 1; i <= segs; i++) {
    const a = (i / segs) * (Math.PI * 0.5);
    const px = sideSign * (cx + Math.cos(a) * r);
    const pz = sideSign * (cz + Math.sin(a) * r);
    pts.push({ x: px, z: pz });
  }

  pts.push({ x: -sideSign * cx, z: sideSign * hh });
  for (let i = 1; i <= segs; i++) {
    const a = Math.PI * 0.5 + (i / segs) * (Math.PI * 0.5);
    const px = sideSign * (-cx + Math.cos(a) * r);
    const pz = sideSign * (cz + Math.sin(a) * r);
    pts.push({ x: px, z: pz });
  }

  pts.push({ x: -sideSign * hw, z: sideSign * (PITCH.GOAL_HALF_W + 0.6) });
  return pts.slice(1);
}

function buildRibbonWallGeometry(points, height, yBase = 0) {
  const n = points.length;
  const positions = new Float32Array(n * 2 * 3);
  const normals = new Float32Array(n * 2 * 3);
  const uvs = new Float32Array(n * 2 * 2);
  const indices = [];

  for (let i = 0; i < n; i++) {
    const p = points[i];
    const pNext = points[Math.min(n - 1, i + 1)];
    const pPrev = points[Math.max(0, i - 1)];
    const tx = pNext.x - pPrev.x;
    const tz = pNext.z - pPrev.z;
    const len = Math.hypot(tx, tz) || 1;
    const nx = -tz / len;
    const nz = tx / len;
    const u = i / Math.max(1, n - 1);

    const bIdx = i * 2;
    const tIdx = bIdx + 1;

    positions[bIdx * 3] = p.x;
    positions[bIdx * 3 + 1] = yBase;
    positions[bIdx * 3 + 2] = p.z;
    normals[bIdx * 3] = nx;
    normals[bIdx * 3 + 1] = 0;
    normals[bIdx * 3 + 2] = nz;
    uvs[bIdx * 2] = u;
    uvs[bIdx * 2 + 1] = 0;

    positions[tIdx * 3] = p.x;
    positions[tIdx * 3 + 1] = yBase + height;
    positions[tIdx * 3 + 2] = p.z;
    normals[tIdx * 3] = nx;
    normals[tIdx * 3 + 1] = 0;
    normals[tIdx * 3 + 2] = nz;
    uvs[tIdx * 2] = u;
    uvs[tIdx * 2 + 1] = 1;

    if (i < n - 1) {
      const a = bIdx;
      const b = tIdx;
      const c = bIdx + 2;
      const d = bIdx + 3;
      indices.push(a, c, b, b, c, d);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  return geo;
}

function buildGoalFrameGeometry(isLeft) {
  const sign = isLeft ? -1 : 1;
  const xLine = sign * PITCH.HALF_W;
  const xBack = sign * (PITCH.HALF_W + PITCH.GOAL_DEPTH);
  const gh = PITCH.GOAL_HEIGHT;
  const gw = PITCH.GOAL_HALF_W;
  const r = PITCH.POST_RADIUS;
  const geos = [];

  const leftPost = new THREE.CylinderGeometry(r, r, gh, 14);
  leftPost.translate(xLine, gh * 0.5, -gw);
  geos.push(leftPost);

  const rightPost = new THREE.CylinderGeometry(r, r, gh, 14);
  rightPost.translate(xLine, gh * 0.5, gw);
  geos.push(rightPost);

  const crossbar = new THREE.CylinderGeometry(r, r, gw * 2 + r * 2, 14);
  crossbar.rotateX(Math.PI * 0.5);
  crossbar.translate(xLine, gh, 0);
  geos.push(crossbar);

  const backTop = new THREE.CylinderGeometry(r * 0.6, r * 0.6, gw * 2, 10);
  backTop.rotateX(Math.PI * 0.5);
  backTop.translate(xBack, gh * 0.92, 0);
  geos.push(backTop);

  for (let s = -1; s <= 1; s += 2) {
    const backPost = new THREE.CylinderGeometry(r * 0.6, r * 0.6, gh * 0.92, 10);
    backPost.translate(xBack, gh * 0.46, s * gw);
    geos.push(backPost);

    const sideTop = new THREE.CylinderGeometry(r * 0.58, r * 0.58, PITCH.GOAL_DEPTH, 10);
    sideTop.rotateZ(Math.PI * 0.5);
    sideTop.translate((xLine + xBack) * 0.5, gh * 0.96, s * gw);
    geos.push(sideTop);
  }

  return mergeBufferGeometries(geos);
}

function buildGoalNetGeometry(isLeft) {
  const sign = isLeft ? -1 : 1;
  const xLine = sign * PITCH.HALF_W;
  const xBack = sign * (PITCH.HALF_W + PITCH.GOAL_DEPTH);
  const gh = PITCH.GOAL_HEIGHT;
  const gw = PITCH.GOAL_HALF_W;
  const geos = [];

  const back = new THREE.PlaneGeometry(gw * 2, gh * 0.95, 16, 10);
  back.rotateY(isLeft ? Math.PI * 0.5 : -Math.PI * 0.5);
  back.translate(xBack, gh * 0.475, 0);
  geos.push(back);

  const top = new THREE.PlaneGeometry(PITCH.GOAL_DEPTH, gw * 2, 10, 14);
  top.rotateX(Math.PI * 0.5);
  top.translate((xLine + xBack) * 0.5, gh * 0.95, 0);
  geos.push(top);

  const s1 = new THREE.PlaneGeometry(PITCH.GOAL_DEPTH, gh * 0.95, 10, 10);
  s1.translate((xLine + xBack) * 0.5, gh * 0.475, -gw);
  geos.push(s1);

  const s2 = new THREE.PlaneGeometry(PITCH.GOAL_DEPTH, gh * 0.95, 10, 10);
  s2.rotateY(Math.PI);
  s2.translate((xLine + xBack) * 0.5, gh * 0.475, gw);
  geos.push(s2);

  return mergeBufferGeometries(geos);
}

function buildStadiumStandsGeometry() {
  const geos = [];
  const wLong = PITCH.WIDTH + 16;
  const wShort = PITCH.HEIGHT + 16;

  // 3 stepped bleacher tiers around the 60m x 38m stadium
  for (let tier = 0; tier < 3; tier++) {
    const h = 1.45;
    const d = 3.4;
    const y = 0.72 + tier * 1.38;
    const zOff = PITCH.HALF_H + 3.4 + tier * 3.1;
    const xOff = PITCH.HALF_W + 5.0 + tier * 3.1;

    const north = new THREE.BoxGeometry(wLong + tier * 6, h, d);
    north.translate(0, y, -zOff);
    geos.push(north);

    const south = new THREE.BoxGeometry(wLong + tier * 6, h, d);
    south.translate(0, y, zOff);
    geos.push(south);

    const west = new THREE.BoxGeometry(d, h, wShort + tier * 4);
    west.translate(-xOff, y, 0);
    geos.push(west);

    const east = new THREE.BoxGeometry(d, h, wShort + tier * 4);
    east.translate(xOff, y, 0);
    geos.push(east);
  }

  // Two team dugout benches on north touchline
  for (let s = -1; s <= 1; s += 2) {
    const bench = new THREE.BoxGeometry(4.4, 0.9, 1.1);
    bench.translate(s * 9.0, 0.45, -(PITCH.HALF_H + 1.4));
    geos.push(bench);
  }

  return mergeBufferGeometries(geos);
}

export class Arena3D {
  constructor(canvas, { quality = 'auto', theme = 'champions', cameraMode = 'broadcast' } = {}) {
    this.canvas = canvas;
    this.quality = quality;
    this.themeName = theme;
    this.cameraMode = this._normalizeCameraMode(cameraMode);

    const isCoarse = (typeof window.matchMedia === 'function' && window.matchMedia('(pointer: coarse)').matches)
      || (typeof navigator !== 'undefined' && navigator.maxTouchPoints > 2);
    this.renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: !isCoarse,
      powerPreference: 'high-performance',
      stencil: false,
    });
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.14;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    // Görünür alan (mobil URL çubuğu hariç). updateStyle=false: CSS #game
    // kuralları boyutu belirler, Three.js inline width/height yazmasın.
    const viewport = getViewportSize();
    this.renderer.setSize(viewport.width, viewport.height, false);

    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(44, viewport.width / viewport.height, 0.08, 260);
    this.camera.position.set(0, 23.5, 25.5);
    this.camera.lookAt(0, 0, 0);
    this.scene.add(this.camera);
    this._buildGkGloves();

    // Scratch math objects (ZERO per-frame heap allocations)
    this._mat4 = new THREE.Matrix4();
    this._mat4B = new THREE.Matrix4();
    this._quat = new THREE.Quaternion();
    this._euler = new THREE.Euler();
    this._pos = new THREE.Vector3();
    this._scale = new THREE.Vector3();
    this._col = new THREE.Color();
    this._camTarget = new THREE.Vector3(0, 23.5, 25.5);
    this._camLook = new THREE.Vector3(0, 0, 0);
    this._raycaster = new THREE.Raycaster();
    this._ndcVec = new THREE.Vector2();
    this._groundPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
    this._hitPoint = new THREE.Vector3();
    this._aimOut = { x: 1, z: 0 };

    this._time = 0;
    this._goalFlash = 0;
    this._netBlueImpact = 0;
    this._netRedImpact = 0;
    this._wallPulse = 0;
    this._camShake = 0;

    // VFX pools
    this._trails = new Array(TRAIL_POOL_SIZE);
    for (let i = 0; i < TRAIL_POOL_SIZE; i++) {
      this._trails[i] = { active: false, x: 0, y: 0, z: 0, life: 0, maxLife: 0.26, r: 0.28, color: 0x38bdf8 };
    }
    this._trailCursor = 0;
    this._trailEmitTimer = 0;

    this._shocks = new Array(SHOCK_POOL_SIZE);
    for (let i = 0; i < SHOCK_POOL_SIZE; i++) {
      this._shocks[i] = { active: false, x: 0, z: 0, life: 0, maxLife: 0.34, scale: 1, color: 0xffffff };
    }
    this._shockCursor = 0;

    this._confetti = new Array(CONFETTI_POOL_SIZE);
    for (let i = 0; i < CONFETTI_POOL_SIZE; i++) {
      this._confetti[i] = { active: false, x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, rx: 0, ry: 0, life: 0, maxLife: 2.0, color: 0x2563eb };
    }

    this._setupLighting();
    this._buildStadium();
    this._buildFootballersAndBall();
    this._buildVfxPools();

    this.applyTheme(this.themeName);
    this.applyQuality(this.quality);
  }

  _normalizeCameraMode(mode) {
    if (mode === 'follow' || mode === 'action') return 'follow';
    if (mode === 'top' || mode === 'classic') return 'top';
    return 'broadcast';
  }

  setCameraMode(mode) {
    this.cameraMode = this._normalizeCameraMode(mode);
    return this.cameraMode;
  }

  cycleCameraMode() {
    if (this.cameraMode === 'broadcast') this.cameraMode = 'follow';
    else if (this.cameraMode === 'follow') this.cameraMode = 'top';
    else this.cameraMode = 'broadcast';
    return this.cameraMode;
  }

  _setupLighting() {
    this.hemiLight = new THREE.HemisphereLight(0xe2e8f0, 0x0f291e, 0.92);
    this.scene.add(this.hemiLight);

    this.dirLight = new THREE.DirectionalLight(0xfffbeb, 1.5);
    this.dirLight.position.set(16, 38, 20);
    this.dirLight.castShadow = true;
    this.dirLight.shadow.mapSize.set(1024, 1024);
    this.dirLight.shadow.camera.near = 6;
    this.dirLight.shadow.camera.far = 95;
    this.dirLight.shadow.camera.left = -35;
    this.dirLight.shadow.camera.right = 35;
    this.dirLight.shadow.camera.top = 24;
    this.dirLight.shadow.camera.bottom = -24;
    this.dirLight.shadow.bias = -0.0005;
    this.scene.add(this.dirLight);
  }

  _buildStadium() {
    const preset = getThemePreset(this.themeName);

    // 1. Ground Turf & Markings (1 draw call)
    const groundGeo = new THREE.PlaneGeometry(PITCH.WIDTH + 34, PITCH.HEIGHT + 30);
    groundGeo.rotateX(-Math.PI * 0.5);
    this.turfMat = createTurfMaterial(this.themeName);
    this.groundMesh = new THREE.Mesh(groundGeo, this.turfMat);
    this.groundMesh.receiveShadow = true;
    this.scene.add(this.groundMesh);

    // 2. Bleachers + Dugout Benches (1 draw call)
    const standsMat = new THREE.MeshLambertMaterial({ color: 0x162033 });
    this.standsMesh = new THREE.Mesh(buildStadiumStandsGeometry(), standsMat);
    this.scene.add(this.standsMesh);

    // 3 & 4. LED Perimeter Boards (2 draw calls)
    this.wallMat = createNeonWallMaterial(preset.wallGlow, preset.accentBlue, preset.accentRed);
    const northWall = new THREE.Mesh(buildRibbonWallGeometry(buildHalfPerimeterPoints(-1), PITCH.WALL_HEIGHT), this.wallMat);
    const southWall = new THREE.Mesh(buildRibbonWallGeometry(buildHalfPerimeterPoints(1), PITCH.WALL_HEIGHT), this.wallMat);
    this.scene.add(northWall);
    this.scene.add(southWall);

    // 5. 4 Corner Flags (2 draw calls: poles + pennants)
    const poleGeo = new THREE.CylinderGeometry(0.035, 0.04, 1.35, 6);
    poleGeo.translate(0, 0.675, 0);
    const poleMat = new THREE.MeshBasicMaterial({ color: 0xf8fafc });
    this.cornerPoles = new THREE.InstancedMesh(poleGeo, poleMat, 4);

    const flagGeo = new THREE.PlaneGeometry(0.45, 0.28);
    flagGeo.translate(0.22, 1.2, 0);
    const flagMat = new THREE.MeshBasicMaterial({ color: 0xfacc15, side: THREE.DoubleSide });
    this.cornerFlags = new THREE.InstancedMesh(flagGeo, flagMat, 4);

    const cx = PITCH.HALF_W;
    const cz = PITCH.HALF_H;
    const corners = [[-cx, -cz], [cx, -cz], [-cx, cz], [cx, cz]];
    for (let i = 0; i < 4; i++) {
      this._mat4.makeTranslation(corners[i][0], 0, corners[i][1]);
      this.cornerPoles.setMatrixAt(i, this._mat4);
      this.cornerFlags.setMatrixAt(i, this._mat4);
    }
    this.cornerPoles.instanceMatrix.needsUpdate = true;
    this.cornerFlags.instanceMatrix.needsUpdate = true;
    this.scene.add(this.cornerPoles);
    this.scene.add(this.cornerFlags);

    // 6. 4 Floodlight Towers (1 draw call)
    const towerGeo = new THREE.CylinderGeometry(0.32, 0.55, 22, 8);
    towerGeo.translate(0, 11, 0);
    const towerMat = new THREE.MeshLambertMaterial({ color: 0x334155 });
    this.floodTowers = new THREE.InstancedMesh(towerGeo, towerMat, 4);

    const lampGeo = new THREE.BoxGeometry(2.8, 1.1, 0.65);
    const lampMat = new THREE.MeshBasicMaterial({ color: 0xf8fafc });
    this.floodLamps = new THREE.InstancedMesh(lampGeo, lampMat, 4);

    const towerCoords = [
      [-PITCH.HALF_W - 6.5, -PITCH.HALF_H - 5.5],
      [PITCH.HALF_W + 6.5, -PITCH.HALF_H - 5.5],
      [-PITCH.HALF_W - 6.5, PITCH.HALF_H + 5.5],
      [PITCH.HALF_W + 6.5, PITCH.HALF_H + 5.5],
    ];
    for (let i = 0; i < 4; i++) {
      const tx = towerCoords[i][0];
      const tz = towerCoords[i][1];
      this._mat4.makeTranslation(tx, 0, tz);
      this.floodTowers.setMatrixAt(i, this._mat4);

      this._pos.set(tx, 21.8, tz);
      this._euler.set(0, Math.atan2(-tx, -tz), 0);
      this._quat.setFromEuler(this._euler);
      this._scale.set(1, 1, 1);
      this._mat4.compose(this._pos, this._quat, this._scale);
      this.floodLamps.setMatrixAt(i, this._mat4);
    }
    this.floodTowers.instanceMatrix.needsUpdate = true;
    this.floodLamps.instanceMatrix.needsUpdate = true;
    this.scene.add(this.floodTowers);
    this.scene.add(this.floodLamps);

    // 7 & 8. White Metallic Goal Frames (2 draw calls)
    const frameMat = new THREE.MeshStandardMaterial({ color: 0xf8fafc, metalness: 0.4, roughness: 0.25 });
    this.goalFrameBlue = new THREE.Mesh(buildGoalFrameGeometry(true), frameMat);
    this.goalFrameRed = new THREE.Mesh(buildGoalFrameGeometry(false), frameMat);
    this.goalFrameBlue.castShadow = true;
    this.goalFrameRed.castShadow = true;
    this.scene.add(this.goalFrameBlue);
    this.scene.add(this.goalFrameRed);

    // 9 & 10. Reactive 3D Goal Nets (2 draw calls)
    this.goalNetBlueMat = createGoalNetMaterial(preset.accentBlue);
    this.goalNetRedMat = createGoalNetMaterial(preset.accentRed);
    this.goalNetBlue = new THREE.Mesh(buildGoalNetGeometry(true), this.goalNetBlueMat);
    this.goalNetRed = new THREE.Mesh(buildGoalNetGeometry(false), this.goalNetRedMat);
    this.scene.add(this.goalNetBlue);
    this.scene.add(this.goalNetRed);

    // 11. Animated Low-Poly Stadium Crowd (1 draw call)
    const specGeo = new THREE.CylinderGeometry(0.22, 0.28, 0.72, 6);
    specGeo.translate(0, 0.36, 0);
    const specMat = new THREE.MeshLambertMaterial({ color: 0xffffff });
    this.crowdInstanced = new THREE.InstancedMesh(specGeo, specMat, CROWD_COUNT);
    this._crowdData = new Array(CROWD_COUNT);
    const palette = [preset.accentBlue, preset.accentRed, 0xf8fafc, 0xfacc15, 0x94a3b8];

    for (let i = 0; i < CROWD_COUNT; i++) {
      let sx, sy, sz;
      if (i < 220) {
        const isNorth = i % 2 === 0;
        const tier = i % 3;
        sx = (((i * 73) % 100) / 100 - 0.5) * 66;
        sy = 1.45 + tier * 1.38;
        sz = (isNorth ? -1 : 1) * (PITCH.HALF_H + 3.4 + tier * 3.1 + ((i % 5) - 2) * 0.25);
      } else {
        const isWest = i % 2 === 0;
        const tier = i % 3;
        sx = (isWest ? -1 : 1) * (PITCH.HALF_W + 5.0 + tier * 3.1);
        sy = 1.45 + tier * 1.38;
        sz = (((i * 61) % 100) / 100 - 0.5) * 40;
      }
      this._crowdData[i] = { x: sx, y: sy, z: sz, phase: (i * 0.47) % 6.283 };
      this._mat4.makeTranslation(sx, sy, sz);
      this.crowdInstanced.setMatrixAt(i, this._mat4);
      this._col.setHex(palette[i % palette.length]);
      this.crowdInstanced.setColorAt(i, this._col);
    }
    this.crowdInstanced.instanceMatrix.needsUpdate = true;
    if (this.crowdInstanced.instanceColor) this.crowdInstanced.instanceColor.needsUpdate = true;
    this.scene.add(this.crowdInstanced);
  }

  _buildFootballersAndBall() {
    // Articulated 3D PES Footballers (6 players batched into 6 InstancedMesh layers)
    // 12. Jersey Torso
    const torsoGeo = new THREE.BoxGeometry(0.46, 0.54, 0.26);
    torsoGeo.translate(0, 0.88, 0);
    const kitMat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.42, metalness: 0.08 });
    this.playerTorsos = new THREE.InstancedMesh(torsoGeo, kitMat, 6);
    this.playerTorsos.castShadow = true;
    this.playerTorsos.frustumCulled = false;
    this.scene.add(this.playerTorsos);

    // 13. Shorts
    const shortsGeo = new THREE.BoxGeometry(0.42, 0.24, 0.24);
    shortsGeo.translate(0, 0.54, 0);
    this.playerShorts = new THREE.InstancedMesh(shortsGeo, kitMat, 6);
    this.playerShorts.castShadow = true;
    this.playerShorts.frustumCulled = false;
    this.scene.add(this.playerShorts);

    // 14. Head
    const headGeo = new THREE.SphereGeometry(0.175, 12, 10);
    headGeo.translate(0, 1.33, 0);
    const skinMat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.55, metalness: 0.02 });
    this.playerHeads = new THREE.InstancedMesh(headGeo, skinMat, 6);
    this.playerHeads.castShadow = true;
    this.playerHeads.frustumCulled = false;
    this.scene.add(this.playerHeads);

    // 15. Hair Cap
    const hairGeo = new THREE.SphereGeometry(0.185, 10, 8, 0, Math.PI * 2, 0, Math.PI * 0.56);
    hairGeo.translate(0, 1.35, -0.01);
    const hairMat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.72 });
    this.playerHair = new THREE.InstancedMesh(hairGeo, hairMat, 6);
    this.playerHair.frustumCulled = false;
    this.scene.add(this.playerHair);

    // 16. Articulated Legs (12 instances = 2 per player, hip-pivoted at origin!)
    const legGeo = new THREE.BoxGeometry(0.145, 0.48, 0.16);
    legGeo.translate(0, -0.24, 0);
    this.playerLegs = new THREE.InstancedMesh(legGeo, kitMat, 12);
    this.playerLegs.castShadow = true;
    this.playerLegs.frustumCulled = false;
    this.scene.add(this.playerLegs);

    // 17. Articulated Arms (12 instances = 2 per player, shoulder-pivoted!)
    const armGeo = new THREE.BoxGeometry(0.12, 0.42, 0.13);
    armGeo.translate(0, -0.19, 0);
    this.playerArms = new THREE.InstancedMesh(armGeo, skinMat, 12);
    this.playerArms.frustumCulled = false;
    this.scene.add(this.playerArms);

    // 18. Floating PES Active Player Cursor Triangle (▼)
    const cursorGeo = new THREE.ConeGeometry(0.24, 0.36, 3);
    cursorGeo.rotateX(Math.PI);
    const cursorMat = new THREE.MeshBasicMaterial({ color: 0xfacc15 });
    this.activeCursorMesh = new THREE.Mesh(cursorGeo, cursorMat);
    this.activeCursorMesh.scale.setScalar(1.4);
    this.scene.add(this.activeCursorMesh);

    // Self marker disc: oyuncu kimin kendisi olduğunu kalabalıkta da anlasın
    const discGeo = new THREE.CircleGeometry(1.05, 28);
    discGeo.rotateX(-Math.PI * 0.5);
    this.selfDiscMesh = new THREE.Mesh(discGeo, new THREE.MeshBasicMaterial({
      color: 0xfacc15, transparent: true, opacity: 0.26, depthWrite: false,
    }));
    this.selfDiscMesh.position.y = 0.03;
    this.selfDiscMesh.visible = false;
    this.scene.add(this.selfDiscMesh);

    // Frikik nişan yayı (çizilen yörünge önizlemesi)
    this._fkArcPos = new Float32Array(33 * 3);
    const arcGeo = new THREE.BufferGeometry();
    arcGeo.setAttribute('position', new THREE.BufferAttribute(this._fkArcPos, 3));
    arcGeo.setDrawRange(0, 0);
    this.fkArcLine = new THREE.Line(arcGeo, new THREE.LineBasicMaterial({
      color: 0xfacc15, transparent: true, opacity: 0.95, depthWrite: false,
    }));
    this.fkArcLine.frustumCulled = false;
    this.fkArcLine.visible = false;
    this.scene.add(this.fkArcLine);

    // Kaleci atlayış çizgisi (penaltıda/frikikte kalecinin gideceği yön)
    this._fkGkPos = new Float32Array(6);
    const gkGeo = new THREE.BufferGeometry();
    gkGeo.setAttribute('position', new THREE.BufferAttribute(this._fkGkPos, 3));
    gkGeo.setDrawRange(0, 0);
    this.fkGkLine = new THREE.Line(gkGeo, new THREE.LineBasicMaterial({
      color: 0x38bdf8, transparent: true, opacity: 0.9, depthWrite: false,
    }));
    this.fkGkLine.frustumCulled = false;
    this.fkGkLine.visible = false;
    this.scene.add(this.fkGkLine);
    this._fkCamOn = false;
    this._fkBallX = 0;
    this._fkBallZ = 0;
    this._fkGoalSign = 1;

    // 19. Player Ground HUD Rings (1 draw call)
    const hudGeo = new THREE.PlaneGeometry(PHYSICS.PLAYER_RADIUS * 3.1, PHYSICS.PLAYER_RADIUS * 3.1);
    hudGeo.rotateX(-Math.PI * 0.5);
    this._hudAttrData = new Float32Array(6 * 4);
    this._teamColAttrData = new Float32Array(6 * 3);
    this._hudAttr = new THREE.InstancedBufferAttribute(this._hudAttrData, 4);
    this._teamColAttr = new THREE.InstancedBufferAttribute(this._teamColAttrData, 3);
    hudGeo.setAttribute('aHud', this._hudAttr);
    hudGeo.setAttribute('aTeamCol', this._teamColAttr);

    this.playerHudMat = createPlayerHudMaterial();
    this.playerHudInstanced = new THREE.InstancedMesh(hudGeo, this.playerHudMat, 6);
    this.playerHudInstanced.frustumCulled = false;
    this.scene.add(this.playerHudInstanced);

    // 20. Crisp Atlas Nameplates (1 draw call)
    this._nameCanvas = document.createElement('canvas');
    this._nameCanvas.width = 512;
    this._nameCanvas.height = 384;
    this._nameCtx = this._nameCanvas.getContext('2d');
    this._nameTex = new THREE.CanvasTexture(this._nameCanvas);
    this._nameTex.colorSpace = THREE.SRGBColorSpace;
    this._nameTex.minFilter = THREE.LinearFilter;

    const npGeo = new THREE.PlaneGeometry(2.6, 0.38);
    npGeo.setAttribute('aSlot', new THREE.InstancedBufferAttribute(new Float32Array([0, 1, 2, 3, 4, 5]), 1));
    this.nameplateMat = createNameplateMaterial(this._nameTex);
    this.nameplatesInstanced = new THREE.InstancedMesh(npGeo, this.nameplateMat, 6);
    this.nameplatesInstanced.frustumCulled = false;
    this.scene.add(this.nameplatesInstanced);

    // 21. 3D Soccer Ball (r = 0.28m)
    const ballGeo = new THREE.SphereGeometry(PHYSICS.BALL_RADIUS, 24, 18);
    const ballMat = new THREE.MeshStandardMaterial({
      map: buildBallTexture(),
      roughness: 0.34,
      metalness: 0.08,
    });
    this.ballMat = ballMat;
    this.ballMesh = new THREE.Mesh(ballGeo, ballMat);
    this.ballMesh.castShadow = true;
    this.ballMesh.position.set(0, PHYSICS.BALL_RADIUS, 0);
    this.scene.add(this.ballMesh);
    this._cosmetics = { ball: 'ball_classic', trail: 'trail_cyan', goal: 'goal_classic' };

    this._syncTeamColors(getThemePreset(this.themeName));
  }

  _buildVfxPools() {
    const trailGeo = new THREE.SphereGeometry(0.16, 8, 6);
    const trailMat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      transparent: true,
      opacity: 0.22,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    this.trailInstanced = new THREE.InstancedMesh(trailGeo, trailMat, TRAIL_POOL_SIZE);
    this._col.setHex(0xffffff);
    for (let i = 0; i < TRAIL_POOL_SIZE; i++) this.trailInstanced.setColorAt(i, this._col);
    this.trailInstanced.count = 0;
    this.trailInstanced.frustumCulled = false;
    this.scene.add(this.trailInstanced);

    const shockGeo = new THREE.RingGeometry(0.28, 0.44, 24);
    shockGeo.rotateX(-Math.PI * 0.5);
    const shockMat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      transparent: true,
      opacity: 0.26,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    this.shockwaveInstanced = new THREE.InstancedMesh(shockGeo, shockMat, SHOCK_POOL_SIZE);
    for (let i = 0; i < SHOCK_POOL_SIZE; i++) this.shockwaveInstanced.setColorAt(i, this._col);
    this.shockwaveInstanced.count = 0;
    this.shockwaveInstanced.frustumCulled = false;
    this.scene.add(this.shockwaveInstanced);

    const confGeo = new THREE.PlaneGeometry(0.26, 0.14);
    const confMat = new THREE.MeshBasicMaterial({ color: 0xffffff, side: THREE.DoubleSide });
    this.confettiInstanced = new THREE.InstancedMesh(confGeo, confMat, CONFETTI_POOL_SIZE);
    for (let i = 0; i < CONFETTI_POOL_SIZE; i++) this.confettiInstanced.setColorAt(i, this._col);
    this.confettiInstanced.count = 0;
    this.confettiInstanced.frustumCulled = false;
    this.scene.add(this.confettiInstanced);
  }

  _syncTeamColors(preset) {
    for (let i = 0; i < 6; i++) {
      const isBlue = i < 3;
      const isGK = i % 3 === 2;
      const jerseyHex = isGK
        ? (isBlue ? preset.gkBlue : preset.gkRed)
        : (isBlue ? preset.accentBlue : preset.accentRed);
      const shortsHex = isBlue ? 0xf8fafc : 0x0f172a;
      const sockHex = isBlue ? preset.accentBlue : preset.accentRed;

      this._col.setHex(jerseyHex);
      this.playerTorsos.setColorAt(i, this._col);

      this._col.setHex(shortsHex);
      this.playerShorts.setColorAt(i, this._col);

      this._col.setHex(SKIN_TONES[i]);
      this.playerHeads.setColorAt(i, this._col);

      this._col.setHex(HAIR_TONES[i]);
      this.playerHair.setColorAt(i, this._col);

      this._col.setHex(sockHex);
      this.playerLegs.setColorAt(i * 2, this._col);
      this.playerLegs.setColorAt(i * 2 + 1, this._col);

      this._col.setHex(isGK ? jerseyHex : SKIN_TONES[i]);
      this.playerArms.setColorAt(i * 2, this._col);
      this.playerArms.setColorAt(i * 2 + 1, this._col);

      this._col.setHex(isBlue ? preset.accentBlue : preset.accentRed);
      this._teamColAttrData[i * 3] = this._col.r;
      this._teamColAttrData[i * 3 + 1] = this._col.g;
      this._teamColAttrData[i * 3 + 2] = this._col.b;
    }
    if (this.playerTorsos.instanceColor) this.playerTorsos.instanceColor.needsUpdate = true;
    if (this.playerShorts.instanceColor) this.playerShorts.instanceColor.needsUpdate = true;
    if (this.playerHeads.instanceColor) this.playerHeads.instanceColor.needsUpdate = true;
    if (this.playerHair.instanceColor) this.playerHair.instanceColor.needsUpdate = true;
    if (this.playerLegs.instanceColor) this.playerLegs.instanceColor.needsUpdate = true;
    if (this.playerArms.instanceColor) this.playerArms.instanceColor.needsUpdate = true;
    this._teamColAttr.needsUpdate = true;
  }

  syncPlayerLabels(players) {
    const ctx = this._nameCtx;
    ctx.clearRect(0, 0, 512, 384);
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';

    for (let i = 0; i < 6; i++) {
      const p = players[i];
      if (!p) continue;
      const rowY = i * 64;
      const isBlue = p.team === MATCH.TEAM_BLUE;
      const bg = p.isHuman
        ? 'rgba(245, 158, 11, 0.92)'
        : isBlue
        ? 'rgba(37, 99, 235, 0.85)'
        : 'rgba(220, 38, 38, 0.85)';

      const w = 320;
      const h = 42;
      const x0 = (512 - w) * 0.5;
      const y0 = rowY + (64 - h) * 0.5;
      const rad = 18;

      ctx.fillStyle = bg;
      ctx.beginPath();
      ctx.moveTo(x0 + rad, y0);
      ctx.lineTo(x0 + w - rad, y0);
      ctx.quadraticCurveTo(x0 + w, y0, x0 + w, y0 + rad);
      ctx.lineTo(x0 + w, y0 + h - rad);
      ctx.quadraticCurveTo(x0 + w, y0 + h, x0 + w - rad, y0 + h);
      ctx.lineTo(x0 + rad, y0 + h);
      ctx.quadraticCurveTo(x0, y0 + h, x0, y0 + h - rad);
      ctx.lineTo(x0, y0 + rad);
      ctx.quadraticCurveTo(x0, y0, x0 + rad, y0);
      ctx.closePath();
      ctx.fill();

      ctx.strokeStyle = p.isHuman ? '#fef08a' : 'rgba(255,255,255,0.45)';
      ctx.lineWidth = p.isHuman ? 3 : 1.5;
      ctx.stroke();

      ctx.fillStyle = p.isHuman ? '#0f172a' : '#ffffff';
      ctx.font = 'bold 25px system-ui, -apple-system, Segoe UI, sans-serif';
      const label = p.isHuman ? `★ ${p.name}` : p.name;
      ctx.fillText(label, 256, rowY + 33);
    }
    this._nameTex.needsUpdate = true;
  }

  applyTheme(themeName) {
    this.themeName = themeName || 'champions';
    const preset = getThemePreset(this.themeName);
    this.scene.background = new THREE.Color(preset.skyTop);
    this.scene.fog = new THREE.Fog(preset.fogColor, 60, 145);

    this.turfMat.uniforms.uTurfA.value.setHex(preset.turfPrimary);
    this.turfMat.uniforms.uTurfB.value.setHex(preset.turfStripe);
    this.turfMat.uniforms.uLineColor.value.setHex(preset.lineColor);
    this.turfMat.uniforms.uAccentBlue.value.setHex(preset.accentBlue);
    this.turfMat.uniforms.uAccentRed.value.setHex(preset.accentRed);
    this.turfMat.uniforms.uWallGlow.value.setHex(preset.wallGlow);

    this.wallMat.uniforms.uGlowColor.value.setHex(preset.wallGlow);
    this.wallMat.uniforms.uBlueColor.value.setHex(preset.accentBlue);
    this.wallMat.uniforms.uRedColor.value.setHex(preset.accentRed);
    this.goalNetBlueMat.uniforms.uNetColor.value.setHex(preset.accentBlue);
    this.goalNetRedMat.uniforms.uNetColor.value.setHex(preset.accentRed);

    this._syncTeamColors(preset);
  }

  applyQuality(presetKey) {
    this.quality = presetKey || 'auto';
    const preset = QUALITY_PRESETS[this.quality] || QUALITY_PRESETS.auto;
    this.renderer.shadowMap.enabled = Boolean(preset.shadows);
    // Mobilde (auto) gölge kapalı: çözünürlük/adımlar net kalır, kare akıcı olur.
    const isTouch = (typeof window.matchMedia === 'function' && window.matchMedia('(pointer: coarse)').matches)
      || (typeof navigator !== 'undefined' && navigator.maxTouchPoints > 0);
    const touchAuto = isTouch && this.quality === 'auto';
    this.dirLight.castShadow = Boolean(preset.shadows) && !touchAuto;
    this.crowdInstanced.visible = Boolean(preset.crowd);
  }

  resize(width, height) {
    const w = Math.max(1, Math.round(Number(width) || 0));
    const h = Math.max(1, Math.round(Number(height) || 0));
    this._aspect = w / h;
    // Dikey ekranda yatay görüş daralır: FOV'u genişlet, saha sığsın
    this.camera.fov = this._aspect < 1 ? 58 : this._aspect < 1.4 ? 50 : 44;

    // Aynı boyutla art arda çağrı gelirse boşuna GPU/bellek işi yapma.
    if (w === this._viewportW && h === this._viewportH) return;
    this._viewportW = w;
    this._viewportH = h;

    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();

    // CSS (#game: fixed + --app-h) gerçek görünen alanı belirler.
    // updateStyle=false ile Three.js canvas'a inline stil yazmaz; drawing
    // buffer yalnızca w * pixelRatio olarak güncellenir (pixelRatio RenderScale'in).
    this.renderer.setSize(w, h, false);
  }

  projectAimFromNdc(ndcX, ndcY, playerX, playerZ) {
    this._ndcVec.set(ndcX, ndcY);
    this._raycaster.setFromCamera(this._ndcVec, this.camera);
    if (this._raycaster.ray.intersectPlane(this._groundPlane, this._hitPoint)) {
      const dx = this._hitPoint.x - playerX;
      const dz = this._hitPoint.z - playerZ;
      const len = Math.hypot(dx, dz);
      if (len > 0.05) {
        this._aimOut.x = dx / len;
        this._aimOut.z = dz / len;
      }
    }
    return this._aimOut;
  }

  triggerKick(x, z, power, team, isLoft) {
    const preset = getThemePreset(this.themeName);
    const col = isLoft ? 0xfacc15 : team === MATCH.TEAM_BLUE ? preset.accentBlue : preset.accentRed;
    const s = this._shocks[this._shockCursor];
    this._shockCursor = (this._shockCursor + 1) % SHOCK_POOL_SIZE;
    s.active = true;
    s.x = x;
    s.z = z;
    s.life = 0;
    s.maxLife = 0.28 + power * 0.14;
    s.scale = 0.8 + power * 1.4;
    s.color = col;
  }

  triggerPostHit(x, z, power) {
    const s = this._shocks[this._shockCursor];
    this._shockCursor = (this._shockCursor + 1) % SHOCK_POOL_SIZE;
    s.active = true;
    s.x = x;
    s.z = z;
    s.life = 0;
    s.maxLife = 0.36;
    s.scale = 1.1 + power * 1.4;
    s.color = 0xfef08a;
    this._camShake = Math.max(this._camShake, 0.09 * power);
  }

  triggerWallPulse(intensity = 0.3) {
    this._wallPulse = Math.max(this._wallPulse, Math.min(0.45, intensity * 0.45));
  }

  triggerGoal(scoringTeam, x, y, z) {
    const preset = getThemePreset(this.themeName);
    this._goalFlash = 0.45;
    this._camShake = 0.18;
    this._wallPulse = 0.45;
    const gCos = this._cosmetics?.goal;
    if (gCos && gCos !== 'goal_classic') {
      const s = this._shocks[this._shockCursor];
      this._shockCursor = (this._shockCursor + 1) % SHOCK_POOL_SIZE;
      s.active = true; s.x = x; s.z = z; s.life = 0; s.maxLife = 0.65; s.scale = 3.2;
      s.color = gCos === 'goal_gold' ? 0xfacc15 : gCos === 'goal_cyber' ? 0x22d3ee : 0xf97316;
    }

    if (scoringTeam === MATCH.TEAM_RED) {
      this._netBlueImpact = 1.0;
      this.goalNetBlueMat.uniforms.uImpactPoint.value.set(x, Math.max(0.5, y), z);
    } else {
      this._netRedImpact = 1.0;
      this.goalNetRedMat.uniforms.uImpactPoint.value.set(x, Math.max(0.5, y), z);
    }

    const colA = scoringTeam === MATCH.TEAM_BLUE ? preset.accentBlue : preset.accentRed;
    for (let i = 0; i < CONFETTI_POOL_SIZE; i++) {
      const c = this._confetti[i];
      c.active = true;
      c.x = x;
      c.y = 1.0 + Math.random() * 1.4;
      c.z = z;
      const ang = Math.random() * Math.PI * 2;
      const spd = 4.0 + Math.random() * 11.0;
      c.vx = Math.cos(ang) * spd;
      c.vy = 6.5 + Math.random() * 9.5;
      c.vz = Math.sin(ang) * spd;
      c.rx = Math.random() * 6.28;
      c.ry = Math.random() * 6.28;
      c.life = 0;
      c.maxLife = 1.8 + Math.random() * 0.9;
      c.color = i % 3 === 0 ? 0xfacc15 : i % 3 === 1 ? 0xffffff : colA;
    }
  }

  update(physics, alpha, dt, isLobby = false) {
    this._time += dt;
    const b = physics.ball;

    const bx = b.prevX + (b.x - b.prevX) * alpha;
    const by = b.prevY + (b.y - b.prevY) * alpha;
    const bz = b.prevZ + (b.z - b.prevZ) * alpha;
    this.ballMesh.visible = !this._throwInCamOn;
    this.ballMesh.position.set(bx, by + PHYSICS.BALL_RADIUS, bz);
    this.ballMesh.rotation.set(b.rotX, b.rotY, b.rotZ);

    this.turfMat.uniforms.uBallPos.value.set(bx, by, bz);
    this.turfMat.uniforms.uTime.value = this._time;

    if (this._goalFlash > 0) this._goalFlash = Math.max(0, this._goalFlash - dt * 1.15);
    this.turfMat.uniforms.uGoalFlash.value = this._goalFlash;

    if (this._wallPulse > 0) this._wallPulse = Math.max(0, this._wallPulse - dt * 1.8);
    this.wallMat.uniforms.uTime.value = this._time;
    this.wallMat.uniforms.uPulse.value = this._wallPulse;

    if (this._netBlueImpact > 0) this._netBlueImpact = Math.max(0, this._netBlueImpact - dt * 1.1);
    if (this._netRedImpact > 0) this._netRedImpact = Math.max(0, this._netRedImpact - dt * 1.1);
    this.goalNetBlueMat.uniforms.uTime.value = this._time;
    this.goalNetBlueMat.uniforms.uGoalImpact.value = this._netBlueImpact;
    this.goalNetRedMat.uniforms.uTime.value = this._time;
    this.goalNetRedMat.uniforms.uGoalImpact.value = this._netRedImpact;

    // Update Articulated 3D Footballers
    let humanP = null;
    for (let i = 0; i < 6; i++) {
      const p = physics.players[i];
      if (!p.active) {
        this._scale.set(0, 0, 0);
        this._pos.set(0, -10, 0);
        this._quat.identity();
        this._mat4.compose(this._pos, this._quat, this._scale);
        this.playerTorsos.setMatrixAt(i, this._mat4);
        this.playerShorts.setMatrixAt(i, this._mat4);
        this.playerHeads.setMatrixAt(i, this._mat4);
        this.playerHair.setMatrixAt(i, this._mat4);
        this.playerLegs.setMatrixAt(i * 2, this._mat4);
        this.playerLegs.setMatrixAt(i * 2 + 1, this._mat4);
        this.playerArms.setMatrixAt(i * 2, this._mat4);
        this.playerArms.setMatrixAt(i * 2 + 1, this._mat4);
        this.playerHudInstanced.setMatrixAt(i, this._mat4);
        this.nameplatesInstanced.setMatrixAt(i, this._mat4);
        continue;
      }

      if (p.isHuman) humanP = p;

      const isFirstPersonGk = !isLobby && p.isHuman && (this._throwInCamOn || (!this._fkCamOn && (this._gkCamOn || p.isGK)));
      const gkScale = p.isGK ? 1.13 : 1.0;

      const px = p.prevX + (p.x - p.prevX) * alpha;
      const pz = p.prevZ + (p.z - p.prevZ) * alpha;
      // Facing angle around Y: local +Z faces forward
      const yaw = Math.atan2(p.facingX, p.facingZ);
      const isSliding = p.slideTimer > 0;
      const lean = isSliding ? -0.92 : Math.min(0.24, p.speedNorm * 0.16);
      const bobY = isSliding ? -0.34 : Math.abs(Math.sin(p.stridePhase)) * 0.05 * Math.min(1, p.speedNorm);

      // Torso, Shorts, Head, Hair (hide own body in 1st-person GK POV so nothing clips the camera)
      if (isFirstPersonGk) {
        this._scale.set(0, 0, 0);
        this._pos.set(px, -10, pz);
        this._quat.identity();
        this._mat4.compose(this._pos, this._quat, this._scale);
        this.playerTorsos.setMatrixAt(i, this._mat4);
        this.playerShorts.setMatrixAt(i, this._mat4);
        this.playerHeads.setMatrixAt(i, this._mat4);
        this.playerHair.setMatrixAt(i, this._mat4);
        this.playerLegs.setMatrixAt(i * 2, this._mat4);
        this.playerLegs.setMatrixAt(i * 2 + 1, this._mat4);
        this.playerArms.setMatrixAt(i * 2, this._mat4);
        this.playerArms.setMatrixAt(i * 2 + 1, this._mat4);
        this.nameplatesInstanced.setMatrixAt(i, this._mat4);
      } else {
        this._pos.set(px, bobY, pz);
        this._euler.set(lean, yaw, 0, 'YXZ');
        this._quat.setFromEuler(this._euler);
        this._scale.set(gkScale, gkScale, gkScale);
        this._mat4.compose(this._pos, this._quat, this._scale);
        this.playerTorsos.setMatrixAt(i, this._mat4);
        this.playerShorts.setMatrixAt(i, this._mat4);
        this.playerHeads.setMatrixAt(i, this._mat4);
        this.playerHair.setMatrixAt(i, this._mat4);

        // Left & Right Legs (hip height 0.48m, +/-0.12m lateral, scaled for taller GK)
        const cosY = Math.cos(yaw);
        const sinY = Math.sin(yaw);
        const swing = isSliding ? 1.05 : Math.sin(p.stridePhase) * 0.65 * Math.min(1, p.speedNorm);
        const kickSwing = p.kickAnim > 0 ? Math.sin(p.kickAnim * Math.PI) * 1.1 : 0;

        for (let side = 0; side < 2; side++) {
          const lat = (side === 0 ? -0.12 : 0.12) * gkScale;
          const hipX = px + cosY * lat;
          const hipZ = pz - sinY * lat;
          const hipY = (isSliding ? 0.20 : 0.48 + bobY) * gkScale;
          const legAng = side === 0 ? swing : -swing - kickSwing;

          this._pos.set(hipX, hipY, hipZ);
          this._euler.set(legAng, yaw, 0, 'YXZ');
          this._quat.setFromEuler(this._euler);
          this._mat4B.compose(this._pos, this._quat, this._scale);
          this.playerLegs.setMatrixAt(i * 2 + side, this._mat4B);

          // Arms (shoulder height 1.06m, +/-0.29m lateral, scaled for taller GK)
          const armLat = (side === 0 ? -0.29 : 0.29) * gkScale;
          const shX = px + cosY * armLat;
          const shZ = pz - sinY * armLat;
          const shY = (isSliding ? 0.56 : 1.06 + bobY) * gkScale;
          const armAng = side === 0 ? -swing * 0.75 : swing * 0.75;

          this._pos.set(shX, shY, shZ);
          this._euler.set(armAng, yaw, side === 0 ? -0.14 : 0.14, 'YXZ');
          this._quat.setFromEuler(this._euler);
          this._mat4B.compose(this._pos, this._quat, this._scale);
          this.playerArms.setMatrixAt(i * 2 + side, this._mat4B);
        }

        // Floating Nameplate
        this._pos.set(px, 1.92 * gkScale, pz);
        this._quat.copy(this.camera.quaternion);
        this._scale.set(1, 1, 1);
        this._mat4.compose(this._pos, this._quat, this._scale);
        this.nameplatesInstanced.setMatrixAt(i, this._mat4);
      }

      // Ground HUD Ring
      this._pos.set(px, 0.025, pz);
      this._euler.set(0, Math.atan2(p.aimX, p.aimZ), 0);
      this._quat.setFromEuler(this._euler);
      this._scale.set(1, 1, 1);
      this._mat4.compose(this._pos, this._quat, this._scale);
      this.playerHudInstanced.setMatrixAt(i, this._mat4);

      this._hudAttrData[i * 4] = p.kickCharge;
      this._hudAttrData[i * 4 + 1] = p.stamina / PHYSICS.STAMINA_MAX;
      this._hudAttrData[i * 4 + 2] = p.isHuman ? 1.0 : 0.0;
      this._hudAttrData[i * 4 + 3] = p.hasBall ? 1.0 : 0.0;
    }

    // Active Player Floating Cursor Triangle (▼)
    const isHumanGkPov = humanP && (this._gkCamOn || humanP.isGK);
    if (humanP && !isLobby) {
      this.activeCursorMesh.visible = !this._fkCamOn && !isHumanGkPov;
      const hx = humanP.prevX + (humanP.x - humanP.prevX) * alpha;
      const hz = humanP.prevZ + (humanP.z - humanP.prevZ) * alpha;
      this.activeCursorMesh.position.set(hx, 2.38 + Math.sin(this._time * 6.0) * 0.09, hz);
      this.activeCursorMesh.rotation.y = this._time * 2.2;
      this.selfDiscMesh.visible = !isHumanGkPov;
      this.selfDiscMesh.position.set(hx, 0.03, hz);
      this.selfDiscMesh.material.opacity = 0.22 + Math.sin(this._time * 6.0) * 0.07;
    } else {
      this.activeCursorMesh.visible = false;
      this.selfDiscMesh.visible = false;
    }

    this.nameplatesInstanced.visible = !this._fkCamOn && !this._gkCamOn;
    this.playerTorsos.instanceMatrix.needsUpdate = true;
    this.playerShorts.instanceMatrix.needsUpdate = true;
    this.playerHeads.instanceMatrix.needsUpdate = true;
    this.playerHair.instanceMatrix.needsUpdate = true;
    this.playerLegs.instanceMatrix.needsUpdate = true;
    this.playerArms.instanceMatrix.needsUpdate = true;
    this.playerHudInstanced.instanceMatrix.needsUpdate = true;
    this._hudAttr.needsUpdate = true;
    this.nameplatesInstanced.instanceMatrix.needsUpdate = true;

    // Crowd cheer animation (her 3 karede bir: matris yükü 1/3)
    this._frameNo = (this._frameNo || 0) + 1;
    if (this.crowdInstanced.visible && this._frameNo % 3 === 0) {
      const cheer = this._goalFlash > 0.05 ? 3.5 : 1.0;
      for (let i = 0; i < CROWD_COUNT; i++) {
        const cd = this._crowdData[i];
        const hop = Math.max(0, Math.sin(this._time * 4.5 * cheer + cd.phase)) * 0.24 * cheer;
        this._mat4.makeTranslation(cd.x, cd.y + hop, cd.z);
        this.crowdInstanced.setMatrixAt(i, this._mat4);
      }
      this.crowdInstanced.instanceMatrix.needsUpdate = true;
    }

    this._lastBallVx = b.vx || 0;
    this._lastBallVz = b.vz || 0;
    this._updateVfx(physics, bx, by, bz, dt);
    this._updateCamera(bx, bz, humanP, dt, isLobby);
  }

  applyCosmetics({ ball, trail, goal } = {}) {
    if (ball) this._cosmetics.ball = ball;
    if (trail) this._cosmetics.trail = trail;
    if (goal) this._cosmetics.goal = goal;
    if (this.ballMat) {
      if (this._cosmetics.ball === 'ball_cyber') {
        this.ballMat.color.setHex(0x67e8f9);
        this.ballMat.emissive.setHex(0x06b6d4);
        this.ballMat.emissiveIntensity = 0.45;
        this.ballMat.metalness = 0.25;
      } else if (this._cosmetics.ball === 'ball_gold') {
        this.ballMat.color.setHex(0xfde047);
        this.ballMat.emissive.setHex(0xca8a04);
        this.ballMat.emissiveIntensity = 0.28;
        this.ballMat.metalness = 0.72;
      } else if (this._cosmetics.ball === 'ball_plasma') {
        this.ballMat.color.setHex(0xfda4af);
        this.ballMat.emissive.setHex(0xe11d48);
        this.ballMat.emissiveIntensity = 0.65;
        this.ballMat.metalness = 0.35;
      } else {
        this.ballMat.color.setHex(0xffffff);
        this.ballMat.emissive.setHex(0x000000);
        this.ballMat.emissiveIntensity = 0.0;
        this.ballMat.metalness = 0.08;
      }
      this.ballMat.needsUpdate = true;
    }
  }

  _trailColorForShot(b) {
    const tr = this._cosmetics?.trail;
    if (tr === 'trail_gold') return 0xfacc15;
    if (tr === 'trail_crimson') return 0xef4444;
    if (tr === 'trail_prism') return (Math.floor(this._time * 8) % 2 === 0) ? 0xc084fc : 0x22d3ee;
    const style = b.shotStyle;
    if (style === 'finesse') return 0xf59e0b;
    if (style === 'chip') return 0x10b981;
    if (style === 'power') return 0x38bdf8;
    if (b.spinY !== 0) return 0xf59e0b;
    if (b.y > 0.45 && b.vy > 0) return 0x10b981;
    return 0x38bdf8;
  }

  _updateVfx(physics, bx, by, bz, dt) {
    const b = physics.ball;
    const bSpd = Math.hypot(b.vx, b.vz);
    if (bSpd > 17.5 && b.carrierIndex === -1) {
      this._trailEmitTimer += dt;
      if (this._trailEmitTimer >= 0.045) {
        this._trailEmitTimer = 0;
        const t = this._trails[this._trailCursor];
        this._trailCursor = (this._trailCursor + 1) % TRAIL_POOL_SIZE;
        t.active = true;
        t.x = bx;
        t.y = by + PHYSICS.BALL_RADIUS;
        t.z = bz;
        t.life = 0;
        t.maxLife = 0.22;
        t.r = 0.3 + Math.min(0.28, (bSpd - 17.5) * 0.025);
        t.color = this._trailColorForShot(b);
      }
    }

    let trailCount = 0;
    this._quat.identity();
    for (let i = 0; i < TRAIL_POOL_SIZE; i++) {
      const t = this._trails[i];
      if (!t.active) continue;
      t.life += dt;
      if (t.life >= t.maxLife) { t.active = false; continue; }
      const u = 1 - t.life / t.maxLife;
      this._pos.set(t.x, t.y, t.z);
      this._scale.setScalar(t.r * u);
      this._mat4.compose(this._pos, this._quat, this._scale);
      this.trailInstanced.setMatrixAt(trailCount, this._mat4);
      this._col.setHex(t.color).multiplyScalar(u);
      this.trailInstanced.setColorAt(trailCount, this._col);
      trailCount++;
    }
    this.trailInstanced.count = trailCount;
    if (trailCount > 0) {
      this.trailInstanced.instanceMatrix.needsUpdate = true;
      if (this.trailInstanced.instanceColor) this.trailInstanced.instanceColor.needsUpdate = true;
    }

    let shockCount = 0;
    for (let i = 0; i < SHOCK_POOL_SIZE; i++) {
      const s = this._shocks[i];
      if (!s.active) continue;
      s.life += dt;
      if (s.life >= s.maxLife) { s.active = false; continue; }
      const u = s.life / s.maxLife;
      this._pos.set(s.x, 0.05, s.z);
      this._scale.setScalar(s.scale * (0.45 + u * 2.2));
      this._mat4.compose(this._pos, this._quat, this._scale);
      this.shockwaveInstanced.setMatrixAt(shockCount, this._mat4);
      this._col.setHex(s.color).multiplyScalar(1 - u);
      this.shockwaveInstanced.setColorAt(shockCount, this._col);
      shockCount++;
    }
    this.shockwaveInstanced.count = shockCount;
    if (shockCount > 0) {
      this.shockwaveInstanced.instanceMatrix.needsUpdate = true;
      if (this.shockwaveInstanced.instanceColor) this.shockwaveInstanced.instanceColor.needsUpdate = true;
    }

    let confCount = 0;
    for (let i = 0; i < CONFETTI_POOL_SIZE; i++) {
      const c = this._confetti[i];
      if (!c.active) continue;
      c.life += dt;
      if (c.life >= c.maxLife) { c.active = false; continue; }
      c.vy -= 14.0 * dt;
      c.x += c.vx * dt;
      c.y = Math.max(0.05, c.y + c.vy * dt);
      c.z += c.vz * dt;
      c.rx += 6.5 * dt;
      c.ry += 5.0 * dt;
      this._pos.set(c.x, c.y, c.z);
      this._euler.set(c.rx, c.ry, 0);
      this._quat.setFromEuler(this._euler);
      this._scale.setScalar(1);
      this._mat4.compose(this._pos, this._quat, this._scale);
      this.confettiInstanced.setMatrixAt(confCount, this._mat4);
      this._col.setHex(c.color);
      this.confettiInstanced.setColorAt(confCount, this._col);
      confCount++;
    }
    this.confettiInstanced.count = confCount;
    if (confCount > 0) {
      this.confettiInstanced.instanceMatrix.needsUpdate = true;
      if (this.confettiInstanced.instanceColor) this.confettiInstanced.instanceColor.needsUpdate = true;
    }
  }

  _buildGkGloves() {
    // 1. şahıs kaleci gözünden görünen 3D eldiven + önkol modeli (kamera çocuğu, sıfır ek allocation)
    const root = new THREE.Group();
    root.visible = false;

    const palmMat = new THREE.MeshStandardMaterial({ color: 0xf8fafc, roughness: 0.42, metalness: 0.05 });
    const backMat = new THREE.MeshStandardMaterial({ color: 0x06b6d4, roughness: 0.35, metalness: 0.18, emissive: 0x083344, emissiveIntensity: 0.35 });
    const cuffMat = new THREE.MeshStandardMaterial({ color: 0x0f172a, roughness: 0.55, metalness: 0.1 });
    const sleeveMat = new THREE.MeshStandardMaterial({ color: 0xfacc15, roughness: 0.6 });

    const makeHand = (sign) => {
      const hand = new THREE.Group();
      // Önkol / forma kolu
      const arm = new THREE.Mesh(new THREE.CylinderGeometry(0.044, 0.052, 0.36, 10), sleeveMat);
      arm.rotation.x = Math.PI * 0.48;
      arm.position.set(sign * 0.02, -0.05, 0.22);
      hand.add(arm);
      // Bilek bandı
      const cuff = new THREE.Mesh(new THREE.CylinderGeometry(0.048, 0.048, 0.07, 10), cuffMat);
      cuff.rotation.x = Math.PI * 0.48;
      cuff.position.set(0, -0.01, 0.05);
      hand.add(cuff);
      // Avuç içi (beyaz lateks)
      const palm = new THREE.Mesh(new THREE.BoxGeometry(0.115, 0.135, 0.045), palmMat);
      palm.position.set(0, 0.03, -0.04);
      hand.add(palm);
      // Eldiven sırtı (neon camgöbeği)
      const back = new THREE.Mesh(new THREE.BoxGeometry(0.11, 0.125, 0.024), backMat);
      back.position.set(0, 0.03, -0.068);
      hand.add(back);
      // Parmak uçları bloğu (hafif öne kıvrık)
      const fingers = new THREE.Mesh(new THREE.BoxGeometry(0.108, 0.09, 0.038), palmMat);
      fingers.position.set(0, 0.125, -0.052);
      fingers.rotation.x = 0.24;
      hand.add(fingers);
      // Başparmak (içe doğru)
      const thumb = new THREE.Mesh(new THREE.BoxGeometry(0.038, 0.075, 0.038), palmMat);
      thumb.position.set(-sign * 0.072, 0.035, -0.038);
      thumb.rotation.z = sign * 0.55;
      hand.add(thumb);

      hand.position.set(sign * 0.32, -0.27, -0.58);
      hand.rotation.set(0.28, -sign * 0.32, -sign * 0.14);
      return hand;
    };

    this._gkLeftHand = makeHand(-1);
    this._gkRightHand = makeHand(1);
    root.add(this._gkLeftHand, this._gkRightHand);
    this.camera.add(root);
    this._gkGlovesGroup = root;

    this._buildThrowInHands();
    this._buildHologramReticle();
  }

  _buildThrowInHands() {
    // 1. şahıs taç atışı: iki kol baş üstünde topu tutar, atışta öne savrulur
    const root = new THREE.Group();
    root.visible = false;
    const skinMat = new THREE.MeshStandardMaterial({ color: 0xf1c29b, roughness: 0.6 });
    const sleeveMat = new THREE.MeshStandardMaterial({ color: 0x0ea5e9, roughness: 0.45 });
    const bandMat = new THREE.MeshStandardMaterial({ color: 0x22d3ee, emissive: 0x0891b2, emissiveIntensity: 0.55 });

    const makeArm = (sign) => {
      const armGrp = new THREE.Group();
      const forearm = new THREE.Mesh(new THREE.CylinderGeometry(0.042, 0.048, 0.36, 10), skinMat);
      forearm.rotation.x = Math.PI * 0.44;
      forearm.position.set(sign * 0.03, -0.05, 0.16);
      armGrp.add(forearm);

      const sleeve = new THREE.Mesh(new THREE.CylinderGeometry(0.052, 0.056, 0.14, 10), sleeveMat);
      sleeve.rotation.x = Math.PI * 0.44;
      sleeve.position.set(sign * 0.05, -0.09, 0.32);
      armGrp.add(sleeve);

      const band = new THREE.Mesh(new THREE.CylinderGeometry(0.046, 0.046, 0.04, 10), bandMat);
      band.rotation.x = Math.PI * 0.44;
      band.position.set(sign * 0.01, -0.01, 0.02);
      armGrp.add(band);

      const palm = new THREE.Mesh(new THREE.BoxGeometry(0.095, 0.12, 0.045), skinMat);
      palm.position.set(-sign * 0.02, 0.03, -0.05);
      palm.rotation.y = sign * 0.45;
      armGrp.add(palm);

      armGrp.position.set(sign * 0.25, 0.24, -0.52);
      return armGrp;
    };

    const heldBall = new THREE.Mesh(
      new THREE.SphereGeometry(0.19, 18, 14),
      new THREE.MeshStandardMaterial({ map: buildBallTexture(), roughness: 0.35, metalness: 0.08 })
    );
    heldBall.position.set(0, 0.28, -0.56);

    this._throwLeftArm = makeArm(-1);
    this._throwRightArm = makeArm(1);
    this._throwHeldBall = heldBall;
    this._throwAnimTimer = 0;
    this._throwInSleeveMat = sleeveMat;
    root.add(this._throwLeftArm, this._throwRightArm, heldBall);
    this.camera.add(root);
    this._throwInHandsGroup = root;
  }

  _buildHologramReticle() {
    // Fütüristik holografik iniş hedef halkası (frikik, korner ve taç iniş noktası)
    const grp = new THREE.Group();
    grp.visible = false;
    const outerGeo = new THREE.RingGeometry(0.62, 0.78, 32);
    outerGeo.rotateX(-Math.PI * 0.5);
    const outerMat = new THREE.MeshBasicMaterial({
      color: 0x22d3ee, transparent: true, opacity: 0.85,
      blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide,
    });
    const innerGeo = new THREE.RingGeometry(0.22, 0.34, 24);
    innerGeo.rotateX(-Math.PI * 0.5);
    const innerMat = new THREE.MeshBasicMaterial({
      color: 0xfacc15, transparent: true, opacity: 0.9,
      blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide,
    });
    this._holoOuter = new THREE.Mesh(outerGeo, outerMat);
    this._holoInner = new THREE.Mesh(innerGeo, innerMat);
    grp.add(this._holoOuter, this._holoInner);
    grp.position.set(0, 0.06, 0);
    this.scene.add(grp);
    this._holoReticle = grp;
  }

  _updateCamera(bx, bz, humanP, dt, isLobby) {
    if (isLobby) {
      this._throwInCamOn = false;
      this._fkCamOn = false;
      this._cornerCamOn = false;
      if (this._gkGlovesGroup) this._gkGlovesGroup.visible = false;
      if (this._throwInHandsGroup) this._throwInHandsGroup.visible = false;
      if (this._holoReticle) this._holoReticle.visible = false;
      if (Math.abs(this.camera.fov - 44) > 0.2) {
        this.camera.fov = 44;
        this.camera.updateProjectionMatrix();
      }
      const ang = this._time * 0.14;
      this._camTarget.set(Math.sin(ang) * 14.0, 22.0, Math.cos(ang) * 28.0);
      this._camLook.set(bx * 0.35, 0.4, bz * 0.35);
      this.camera.position.lerp(this._camTarget, Math.min(1, dt * 2.5));
      this.camera.lookAt(this._camLook);
      return;
    }

    const focusX = humanP ? bx * 0.68 + humanP.x * 0.32 : bx;
    const focusZ = humanP ? bz * 0.68 + humanP.z * 0.32 : bz;

    if (this._throwInCamOn) {
      // 1. şahıs oyuncu gözünden taç kamerası: taç çizgisinden sahaya doğru göz hizası
      const yaw = this._fkYaw ?? (this._throwInSignZ < 0 ? Math.PI * 0.5 : -Math.PI * 0.5);
      const dx = Math.cos(yaw);
      const dz = Math.sin(yaw);
      this._camTarget.set(this._fkBallX - dx * 0.25, 1.78, this._fkBallZ - dz * 0.25);
      this._camLook.set(this._fkBallX + dx * 12.0, 1.15, this._fkBallZ + dz * 12.0);
    } else if (this._fkCamOn) {
      // Frikik / Penaltı / Korner: kamera topun arkasında; bakış nişan yönünü izler
      let dx;
      let dz;
      if (this._fkYaw !== undefined && this._fkYaw !== null) {
        dx = Math.cos(this._fkYaw);
        dz = Math.sin(this._fkYaw);
      } else {
        const gx = this._fkGoalSign * PITCH.HALF_W;
        dx = gx - this._fkBallX;
        dz = -this._fkBallZ;
        const dl = Math.hypot(dx, dz) || 1;
        dx /= dl;
        dz /= dl;
      }
      const distBack = this._cornerCamOn ? 6.2 : 7.5;
      const camH = this._cornerCamOn ? 3.2 : 2.7;
      this._camTarget.set(this._fkBallX - dx * distBack, camH, this._fkBallZ - dz * distBack);
      this._camLook.set(this._fkBallX + dx * 11, 1.1, this._fkBallZ + dz * 11);
    } else if ((this._gkCamOn || (humanP && humanP.isGK)) && humanP) {
      // Gerçek Birinci Şahıs Kaleci Gözü (1st-person GK POV): göz hizasında doğrudan sahaya ve topa bakış
      let toBallX = bx - humanP.x;
      let toBallZ = bz - humanP.z;
      const dl = Math.hypot(toBallX, toBallZ) || 1;
      toBallX /= dl;
      toBallZ /= dl;
      const eyeY = humanP.slideTimer > 0 ? 1.15 : 1.84;
      this._camTarget.set(humanP.x + toBallX * 0.22, eyeY, humanP.z + toBallZ * 0.22);
      this._camLook.set(bx, Math.max(0.75, 1.05), bz);
    } else if (this.cameraMode === 'top') {
      this._camTarget.set(focusX * 0.45, 36.0, focusZ * 0.35 + 10.5);
      this._camLook.set(focusX * 0.45, 0, focusZ * 0.35);
    } else if (this.cameraMode === 'follow') {
      this._camTarget.set(focusX * 0.85, 14.5, focusZ * 0.72 + 16.5);
      this._camLook.set(focusX * 0.92, 0.5, focusZ * 0.85);
    } else {
      const leadDamp = 1 - Math.exp(-dt * 4.0);
      const rawLeadX = Math.max(-4.2, Math.min(4.2, (this._lastBallVx || 0) * 0.22));
      const rawLeadZ = Math.max(-2.6, Math.min(2.6, (this._lastBallVz || 0) * 0.18));
      this._camLeadX = (this._camLeadX || 0) + (rawLeadX - (this._camLeadX || 0)) * leadDamp;
      this._camLeadZ = (this._camLeadZ || 0) + (rawLeadZ - (this._camLeadZ || 0)) * leadDamp;
      this._camTarget.set((focusX + this._camLeadX * 0.55) * 0.65, 22.5, (focusZ + this._camLeadZ * 0.4) * 0.45 + 24.5);
      this._camLook.set((focusX + this._camLeadX) * 0.78, 0.35, (focusZ + this._camLeadZ * 0.7) * 0.62);
    }

    // Dikey ekranda kamerayı geri çek (kenarlar+arkadaşlar görünsün)
    const isGkPov = (this._gkCamOn || (humanP && humanP.isGK)) && humanP;
    const aspect = this._aspect || (this.camera.aspect || 1.6);
    if (aspect < 1.25 && !this._fkCamOn && !isGkPov) {
      const pull = Math.min(1.85, 1.25 / Math.max(0.45, aspect));
      this._camTarget.x = this._camLook.x + (this._camTarget.x - this._camLook.x) * pull;
      this._camTarget.y = this._camLook.y + (this._camTarget.y - this._camLook.y) * pull;
      this._camTarget.z = this._camLook.z + (this._camTarget.z - this._camLook.z) * pull;
    }

    const smooth = 1 - Math.exp(-(isGkPov ? 14.0 : 6.5) * dt);
    this.camera.position.lerp(this._camTarget, smooth);

    if (this._camShake > 0.005) {
      this.camera.position.x += (Math.random() - 0.5) * this._camShake;
      this.camera.position.y += (Math.random() - 0.5) * this._camShake * 0.6;
      this._camShake = Math.max(0, this._camShake - dt * 1.8);
    }

    // 1. şahıs kaleci (62°) ve 1. şahıs taç (58°) geniş açı FOV + el/eldiven animasyonu
    const targetFov = this._throwInCamOn ? 58 : (isGkPov && !this._fkCamOn ? 62 : 44);
    if (Math.abs(this.camera.fov - targetFov) > 0.15) {
      this.camera.fov += (targetFov - this.camera.fov) * Math.min(1, dt * 8.0);
      this.camera.updateProjectionMatrix();
    }
    if (this._throwInHandsGroup) {
      const showThrow = Boolean(this._throwInCamOn || this._throwAnimTimer > 0);
      this._throwInHandsGroup.visible = showThrow;
      if (showThrow) {
        if (this._throwInSleeveMat && humanP) {
          this._throwInSleeveMat.color.setHex(humanP.team === MATCH.TEAM_BLUE ? 0x0ea5e9 : 0xef4444);
        }
        if (this._throwAnimTimer > 0) {
          this._throwAnimTimer = Math.max(0, this._throwAnimTimer - dt);
          const u = 1 - this._throwAnimTimer / 0.28;
          this._throwInHandsGroup.position.set(0, -u * 0.22, -u * 0.28);
          this._throwInHandsGroup.rotation.x = -u * 0.85;
          if (this._throwHeldBall) this._throwHeldBall.visible = u < 0.35;
        } else {
          const sway = Math.sin(this._time * 3.0) * 0.012;
          this._throwInHandsGroup.position.set(0, sway, 0);
          this._throwInHandsGroup.rotation.x = 0.06;
          if (this._throwHeldBall) this._throwHeldBall.visible = true;
        }
      }
    }
    if (this._holoReticle && this._holoReticle.visible) {
      const pulse = 1.0 + Math.sin(this._time * 6.5) * 0.10;
      this._holoOuter.scale.setScalar(pulse);
      this._holoInner.scale.setScalar(1.0 / pulse);
      this._holoOuter.rotation.z = this._time * 1.4;
      this._holoInner.rotation.z = -this._time * 2.2;
    }

    if (this._gkGlovesGroup) {
      const showGloves = Boolean(isGkPov && !this._fkCamOn && !this._throwInCamOn);
      this._gkGlovesGroup.visible = showGloves;
      if (showGloves && humanP) {
        const diving = humanP.diveTimer > 0;
        const holding = humanP.hasBall;
        const breathe = Math.sin(this._time * 3.4) * 0.014;
        const reachZ = diving ? -0.84 : (holding ? -0.52 : -0.58);
        const reachY = diving ? (humanP.diveUpNow ? -0.08 : -0.22) : (holding ? -0.22 : -0.27 + breathe);
        const spreadX = diving ? 0.24 : (holding ? 0.18 : 0.32);
        // Eldivenler atlama yönüne yatar: ekran sağına uçuşta iki el de sağa uzanır
        const screenRightZ = humanP.team === MATCH.TEAM_BLUE ? 1 : -1;
        const diveScreenDir = diving ? Math.sign((humanP.vz || 0) * screenRightZ) : 0;
        const leanX = diveScreenDir * 0.4;
        const lerpF = Math.min(1, dt * 14.0);
        this._gkLeftHand.position.x += (-spreadX + leanX - this._gkLeftHand.position.x) * lerpF;
        this._gkLeftHand.position.y += (reachY - this._gkLeftHand.position.y) * lerpF;
        this._gkLeftHand.position.z += (reachZ - this._gkLeftHand.position.z) * lerpF;
        this._gkRightHand.position.x += (spreadX + leanX - this._gkRightHand.position.x) * lerpF;
        this._gkRightHand.position.y += (reachY - this._gkRightHand.position.y) * lerpF;
        this._gkRightHand.position.z += (reachZ - this._gkRightHand.position.z) * lerpF;
        const pitch = diving ? -0.18 : (holding ? 0.12 : 0.28);
        this._gkLeftHand.rotation.x += (pitch - this._gkLeftHand.rotation.x) * lerpF;
        this._gkRightHand.rotation.x += (pitch - this._gkRightHand.rotation.x) * lerpF;
      }
    }

    this.camera.lookAt(this._camLook);
  }

  setFreeKickCamera(x, z, goalSign, on, isCorner = false) {
    this._fkCamOn = on;
    this._cornerCamOn = Boolean(on && isCorner);
    if (on) {
      this._throwInCamOn = false;
      this._fkBallX = x;
      this._fkBallZ = z;
      this._fkGoalSign = goalSign >= 0 ? 1 : -1;
    } else {
      this.fkArcLine.visible = false;
      this.fkGkLine.visible = false;
      if (this._holoReticle) this._holoReticle.visible = false;
    }
  }

  setThrowInCamera(x, z, inSignZ, on) {
    this._throwInCamOn = Boolean(on);
    if (on) {
      this._fkCamOn = false;
      this._cornerCamOn = false;
      this._fkBallX = x;
      this._fkBallZ = z;
      this._throwInSignZ = inSignZ;
      this._throwAnimTimer = 0;
    } else {
      this.fkArcLine.visible = false;
      this.fkGkLine.visible = false;
      if (this._holoReticle) this._holoReticle.visible = false;
    }
  }

  triggerThrowInAnim() {
    this._throwAnimTimer = 0.28;
  }

  setTargetReticle(x, z, on) {
    if (!this._holoReticle) return;
    this._holoReticle.visible = Boolean(on);
    if (on) {
      this._holoReticle.position.set(x, 0.06, z);
    }
  }

  setFkGkLine(x1, z1, x2, z2, on) {
    if (!on) {
      this.fkGkLine.visible = false;
      return;
    }
    this._fkGkPos[0] = x1; this._fkGkPos[1] = 1.0; this._fkGkPos[2] = z1;
    this._fkGkPos[3] = x2; this._fkGkPos[4] = 1.2; this._fkGkPos[5] = z2;
    this.fkGkLine.geometry.getAttribute('position').needsUpdate = true;
    this.fkGkLine.geometry.setDrawRange(0, 2);
    this.fkGkLine.visible = true;
  }

  setGkCam(on) {
    this._gkCamOn = on;
  }

  setFreeKickYaw(yaw) {
    this._fkYaw = yaw;
  }

  setFkArc(points, count) {
    if (!points || count < 2) {
      this.fkArcLine.visible = false;
      return;
    }
    const n = Math.min(count, 33);
    this._fkArcPos.set(points.subarray(0, n * 3));
    this.fkArcLine.geometry.getAttribute('position').needsUpdate = true;
    this.fkArcLine.geometry.setDrawRange(0, n);
    this.fkArcLine.visible = true;
  }

  render() {
    this.renderer.render(this.scene, this.camera);
  }

  destroy() {
    this.renderer.dispose();
  }
}
