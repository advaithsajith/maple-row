// Somewhere You Remember — a walkable dreamcore neighbourhood.
// Geometry is procedural; surfaces, sky and props are CC0 assets from Poly Haven (see tools/fetch_assets.py).
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { RGBELoader } from 'three/addons/loaders/RGBELoader.js';
import { Water } from 'three/addons/objects/Water.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { GTAOPass } from 'three/addons/postprocessing/GTAOPass.js';
import { MeshBVH } from 'https://unpkg.com/three-mesh-bvh@0.7.8/build/index.module.js';

// ───────────────────────── basics ─────────────────────────
const PX = 320, PZ = 256;                      // the world is a torus: walk far enough and you are home again
let seed = 1998;
const rnd = () => { seed |= 0; seed = seed + 0x6D2B79F5 | 0; let t = Math.imul(seed ^ seed >>> 15, 1 | seed); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; };
const pick = a => a[Math.floor(rnd() * a.length)];
const wrap = (b, p, P) => b + Math.round((p - b) / P) * P;
const $ = id => document.getElementById(id);

const canvas = $('c');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: false, powerPreference: 'high-performance' });
const PR = Math.min(devicePixelRatio, 1.5);
renderer.setPixelRatio(PR);
renderer.setSize(innerWidth, innerHeight);
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 0.85;

const scene = new THREE.Scene();
scene.fog = new THREE.FogExp2(0xd8e4f4, 0.0055);
const camera = new THREE.PerspectiveCamera(70, innerWidth / innerHeight, 0.08, 2500);
camera.rotation.order = 'YXZ';
scene.add(camera);

const sun = new THREE.DirectionalLight(0xffdcb4, 4.2);
sun.castShadow = true;
sun.shadow.mapSize.set(4096, 4096);
Object.assign(sun.shadow.camera, { left: -80, right: 80, top: 80, bottom: -80, near: 1, far: 420 });
sun.shadow.bias = -0.0004; sun.shadow.normalBias = 0.06;
scene.add(sun, sun.target);
const sunDir = new THREE.Vector3(-0.4, 0.75, -0.5).normalize();

// ───────────────────────── baked bounce light ─────────────────────────
// At load, each interior is ray-traced: a grid of probes gathers sunlight, skylight and lamp light after it has
// bounced off the walls and floor (three bounces), stored as an ambient cube per probe in a 3D texture.
// Every standard material then reads its indirect light from that texture instead of the open-sky environment.
const GI = { vols: [], gain: { value: 1.3 }, view: { value: camera.matrixWorld }, sky: null, stats: null };
const giBlank = new THREE.Data3DTexture(new Uint16Array(4), 1, 1, 1); giBlank.type = THREE.HalfFloatType; giBlank.needsUpdate = true;
const giU = [0, 1].map(() => ({ tex: { value: giBlank }, min: { value: new THREE.Vector3(1e6, 1e6, 1e6) }, size: { value: new THREE.Vector3(1, 1, 1) }, nx: { value: 1 } }));
function giAlbedo(m) {
  if (m.userData.giAlb) return m.userData.giAlb;
  let r = .6, g = .6, b = .6; const img = m.map && m.map.image;
  if (img && (img.width || img.videoWidth)) try {
    const c = document.createElement('canvas'); c.width = c.height = 8; const x = c.getContext('2d', { willReadFrequently: true }); x.drawImage(img, 0, 0, 8, 8);
    const d = x.getImageData(0, 0, 8, 8).data; r = g = b = 0; for (let i = 0; i < 256; i += 4) { r += d[i]; g += d[i + 1]; b += d[i + 2]; }
    r = Math.pow(r / 16320, 2.2); g = Math.pow(g / 16320, 2.2); b = Math.pow(b / 16320, 2.2);
  } catch (e) { r = g = b = .5; } else if (!m.map) r = g = b = 1;
  const k = 1 - (m.metalness || 0) * .7, em = m.emissive ? m.emissiveIntensity * (m.emissiveMap ? .35 : 1) : 0;
  return m.userData.giAlb = { a: [Math.min(.85, r * m.color.r * k), Math.min(.85, g * m.color.g * k), Math.min(.85, b * m.color.b * k)], e: em ? [Math.min(6, m.emissive.r * em), Math.min(6, m.emissive.g * em), Math.min(6, m.emissive.b * em)] : null };
}
function giSky(d, out) {
  if (!GI.sky) { out[0] = .5; out[1] = .6; out[2] = .8; return; }
  const { data, w, h } = GI.sky, x = Math.min(w - 1, Math.floor((Math.atan2(d.z, d.x) / (Math.PI * 2) + .5) * w)), y = Math.min(h - 1, Math.max(0, Math.floor((.5 - Math.asin(Math.max(-1, Math.min(1, d.y))) / Math.PI) * h))), i = (y * w + x) * 4;
  out[0] = Math.min(data[i], 2.5); out[1] = Math.min(data[i + 1], 2.5); out[2] = Math.min(data[i + 2], 2.5);
}
function bakeGI() {
  const t0 = performance.now(), K = 64, dirs = [], sunC = [sun.color.r * sun.intensity, sun.color.g * sun.intensity, sun.color.b * sun.intensity];
  for (let i = 0; i < K; i++) { const y = 1 - (i + .5) / K * 2, r = Math.sqrt(1 - y * y), a = i * 2.39996323; dirs.push(new THREE.Vector3(Math.cos(a) * r, y, Math.sin(a) * r)); }
  const AX = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]];
  const ray = new THREE.Ray(), sray = new THREE.Ray(), inv = new THREE.Matrix4(), mm = new THREE.Matrix4(), v = new THREE.Vector3(), sk = [0, 0, 0];
  const skyUp = [0, 0, 0]; for (const d of dirs) if (d.y > 0) { giSky(d, sk); skyUp[0] += sk[0] * d.y; skyUp[1] += sk[1] * d.y; skyUp[2] += sk[2] * d.y; }
  for (let c = 0; c < 3; c++) skyUp[c] *= 4 * Math.PI / K;                       // sky irradiance on open ground
  const groundA = [.1, .13, .05], sy = Math.max(0, sunDir.y);
  let rays = 0;
  GI.vols.forEach((vol, vi) => {
    const g = vol.g; g.updateMatrixWorld(true); inv.copy(g.matrixWorld).invert();
    // gather the static, opaque geometry into one triangle soup with a material id per triangle
    const P = [], mats = [], triMat = [], lights = [];
    g.traverse(o => {
      if (o.isPointLight) { v.setFromMatrixPosition(o.matrixWorld).applyMatrix4(inv); lights.push({ p: v.clone(), c: [o.color.r * o.intensity, o.color.g * o.intensity, o.color.b * o.intensity], dist: o.distance, decay: o.decay }); return; }
      if (!o.isMesh || o.isInstancedMesh || !o.material || !o.material.isMeshStandardMaterial) return;
      const m = o.material; if (m.transparent || m.alphaTest > 0 || m.blending !== THREE.NormalBlending || o.userData.noAO) return;
      const pa = o.geometry.attributes.position, ix = o.geometry.index; if (!pa) return;
      let id = mats.indexOf(m); if (id < 0) { id = mats.length; mats.push(m); }
      mm.multiplyMatrices(inv, o.matrixWorld);
      const n = ix ? ix.count : pa.count;
      for (let i = 0; i < n; i++) { v.fromBufferAttribute(pa, ix ? ix.getX(i) : i).applyMatrix4(mm); P.push(v.x, v.y, v.z); if (i % 3 === 0) triMat.push(id); }
    });
    const geo = new THREE.BufferGeometry(); geo.setAttribute('position', new THREE.Float32BufferAttribute(P, 3));
    const bvh = new MeshBVH(geo, { indirect: true }), alb = mats.map(giAlbedo);
    const [nx, ny, nz] = vol.n, NP = nx * ny * nz, cell = new THREE.Vector3().subVectors(vol.max, vol.min).divide(new THREE.Vector3(nx, ny, nz));
    const Ld = new Float32Array(NP * K * 3), Al = new Float32Array(NP * K * 3), Nr = new Int8Array(NP * K * 3), Pi = new Int32Array(NP * K).fill(-1), bad = new Uint8Array(NP);
    const probeAt = p => { const i = Math.floor((p.x - vol.min.x) / cell.x), j = Math.floor((p.y - vol.min.y) / cell.y), k = Math.floor((p.z - vol.min.z) / cell.z); return (i < 0 || j < 0 || k < 0 || i >= nx || j >= ny || k >= nz) ? -1 : (k * ny + j) * nx + i; };
    const hp = new THREE.Vector3(), hn = new THREE.Vector3();
    for (let k = 0; k < nz; k++) for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
      const pi = (k * ny + j) * nx + i; let back = 0;
      ray.origin.set(vol.min.x + (i + .5) * cell.x, vol.min.y + (j + .5) * cell.y, vol.min.z + (k + .5) * cell.z);
      for (let r = 0; r < K; r++) {
        const o = (pi * K + r) * 3, d = dirs[r]; ray.direction.copy(d); rays++;
        const hit = bvh.raycastFirst(ray, THREE.DoubleSide);
        let a, e = null, E0 = 0, E1 = 0, E2 = 0;
        if (!hit) {
          if (d.y >= -.02 || ray.origin.y < .05) { giSky(d, sk); Ld[o] = sk[0]; Ld[o + 1] = sk[1]; Ld[o + 2] = sk[2]; continue; }
          a = groundA; E0 = sunC[0] * sy + skyUp[0]; E1 = sunC[1] * sy + skyUp[1]; E2 = sunC[2] * sy + skyUp[2];   // open ground outside
        } else {
          hn.copy(hit.face.normal); if (hn.dot(d) > 0) { back++; continue; }
          hp.copy(hit.point).addScaledVector(hn, .02);
          const ma = alb[triMat[hit.faceIndex]]; a = ma.a; e = ma.e;
          const nl = hn.dot(sunDir);
          if (nl > 0) { sray.origin.copy(hp); sray.direction.copy(sunDir); rays++; if (!bvh.raycastFirst(sray, THREE.DoubleSide)) { E0 = sunC[0] * nl; E1 = sunC[1] * nl; E2 = sunC[2] * nl; } }
          for (const L of lights) { v.subVectors(L.p, hp); const dl = v.length(), c = hn.dot(v) / dl; if (c <= 0 || (L.dist && dl > L.dist)) continue;
            let at = 1 / Math.max(Math.pow(dl, L.decay), .01); if (L.dist) { const q = dl / L.dist, w = Math.max(0, 1 - q * q * q * q); at *= w * w; }
            E0 += L.c[0] * at * c; E1 += L.c[1] * at * c; E2 += L.c[2] * at * c; }
          Nr[o] = Math.round(hn.x * 127); Nr[o + 1] = Math.round(hn.y * 127); Nr[o + 2] = Math.round(hn.z * 127);
          Pi[pi * K + r] = probeAt(hp.addScaledVector(hn, .4));
        }
        Al[o] = a[0] / Math.PI; Al[o + 1] = a[1] / Math.PI; Al[o + 2] = a[2] / Math.PI;
        Ld[o] = Al[o] * E0 + (e ? e[0] : 0); Ld[o + 1] = Al[o + 1] * E1 + (e ? e[1] : 0); Ld[o + 2] = Al[o + 2] * E2 + (e ? e[2] : 0);
      }
      if (back > K * .3) bad[pi] = 1;
    }
    // gather: bounce 0 is direct light seen by the probe; each later pass re-lights the hit points from the previous cube
    let cube = new Float32Array(NP * 18), prev = null; const wgt = 4 * Math.PI / K;
    for (let pass = 0; pass < 3; pass++) {
      const next = new Float32Array(NP * 18);
      for (let pi = 0; pi < NP; pi++) for (let r = 0; r < K; r++) {
        const o = (pi * K + r) * 3, d = dirs[r]; let l0 = Ld[o], l1 = Ld[o + 1], l2 = Ld[o + 2];
        const q = Pi[pi * K + r];
        if (prev && q >= 0) { const nx_ = Nr[o] / 127, ny_ = Nr[o + 1] / 127, nz_ = Nr[o + 2] / 127, b = q * 18;
          for (let c = 0; c < 3; c++) { const E = nx_ * nx_ * prev[b + (nx_ > 0 ? 0 : 3) + c] + ny_ * ny_ * prev[b + (ny_ > 0 ? 6 : 9) + c] + nz_ * nz_ * prev[b + (nz_ > 0 ? 12 : 15) + c]; if (c === 0) l0 += Al[o] * E; else if (c === 1) l1 += Al[o + 1] * E; else l2 += Al[o + 2] * E; } }
        for (let f = 0; f < 6; f++) { const w = d.x * AX[f][0] + d.y * AX[f][1] + d.z * AX[f][2]; if (w > 0) { const b = pi * 18 + f * 3; next[b] += l0 * w * wgt; next[b + 1] += l1 * w * wgt; next[b + 2] += l2 * w * wgt; } }
      }
      prev = cube = next;
    }
    // probes buried in solid geometry borrow from the nearest good probe above, then beside
    for (let pass = 0; pass < 4; pass++) for (let k = 0; k < nz; k++) for (let j = ny - 1; j >= 0; j--) for (let i = 0; i < nx; i++) {
      const pi = (k * ny + j) * nx + i; if (!bad[pi]) continue;
      for (const [di, dj, dk] of [[0, 1, 0], [1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1], [0, -1, 0]]) { const a = i + di, b = j + dj, c = k + dk; if (a < 0 || b < 0 || c < 0 || a >= nx || b >= ny || c >= nz) continue; const q = (c * ny + b) * nx + a; if (bad[q]) continue; cube.copyWithin(pi * 18, q * 18, q * 18 + 18); bad[pi] = 0; break; }
    }
    const tw = nx * 6, px = new Uint16Array(tw * ny * nz * 4);
    for (let k = 0; k < nz; k++) for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) for (let f = 0; f < 6; f++) {
      const b = ((k * ny + j) * nx + i) * 18 + f * 3, o = ((k * ny + j) * tw + f * nx + i) * 4;
      px[o] = THREE.DataUtils.toHalfFloat(Math.min(cube[b], 60)); px[o + 1] = THREE.DataUtils.toHalfFloat(Math.min(cube[b + 1], 60)); px[o + 2] = THREE.DataUtils.toHalfFloat(Math.min(cube[b + 2], 60)); px[o + 3] = 15360;
    }
    const tex = new THREE.Data3DTexture(px, tw, ny, nz); tex.type = THREE.HalfFloatType; tex.format = THREE.RGBAFormat; tex.minFilter = tex.magFilter = THREE.LinearFilter; tex.wrapS = tex.wrapT = tex.wrapR = THREE.ClampToEdgeWrapping; tex.needsUpdate = true;
    const u = giU[vi]; u.tex.value = tex; u.size.value.subVectors(vol.max, vol.min); u.nx.value = nx; vol.u = u; vol.cube = cube;
  });
  // every lit material reads the bake
  const seen = new Set();
  scene.traverse(o => { for (const m of [].concat(o.material || [])) {
    if (!m.isMeshStandardMaterial || seen.has(m)) continue; seen.add(m);
    m.onBeforeCompile = sh => {
      Object.assign(sh.uniforms, { uGIView: GI.view, uGIGain: GI.gain, uGITexA: giU[0].tex, uGIMinA: giU[0].min, uGISizeA: giU[0].size, uGINxA: giU[0].nx, uGITexB: giU[1].tex, uGIMinB: giU[1].min, uGISizeB: giU[1].size, uGINxB: giU[1].nx });
      sh.fragmentShader = sh.fragmentShader.replace('void main() {', `
uniform mat4 uGIView; uniform float uGIGain; uniform highp sampler3D uGITexA; uniform vec3 uGIMinA; uniform vec3 uGISizeA; uniform float uGINxA; uniform highp sampler3D uGITexB; uniform vec3 uGIMinB; uniform vec3 uGISizeB; uniform float uGINxB;
vec4 giSample(highp sampler3D t, vec3 mn, vec3 sz, float nx, vec3 p, vec3 n) {
  vec3 q = (p + n * .4 - mn) / sz; vec3 e = min(q, 1. - q) * sz;
  float w = clamp(min(e.x, min(e.y, e.z)) / .3, 0., 1.); if (w <= 0.) return vec4(0.);
  float u = clamp(q.x, .5 / nx, 1. - .5 / nx) / 6.; vec3 n2 = n * n;
  vec3 c = n2.x * texture(t, vec3(u + (n.x > 0. ? 0. : 1.) / 6., q.y, q.z)).rgb + n2.y * texture(t, vec3(u + (n.y > 0. ? 2. : 3.) / 6., q.y, q.z)).rgb + n2.z * texture(t, vec3(u + (n.z > 0. ? 4. : 5.) / 6., q.y, q.z)).rgb;
  return vec4(c, w);
}
void main() {`).replace('#include <lights_fragment_maps>', `#include <lights_fragment_maps>
  { vec3 gwp = (uGIView * vec4(-vViewPosition, 1.)).xyz; vec3 gnw = normalize((uGIView * vec4(geometryNormal, 0.)).xyz);
    vec4 ga = giSample(uGITexA, uGIMinA, uGISizeA, uGINxA, gwp, gnw); iblIrradiance = mix(iblIrradiance, ga.rgb * uGIGain, ga.a);
    vec4 gb = giSample(uGITexB, uGIMinB, uGISizeB, uGINxB, gwp, gnw); iblIrradiance = mix(iblIrradiance, gb.rgb * uGIGain, gb.a); }`);
    };
    m.customProgramCacheKey = () => 'gi'; m.needsUpdate = true;
  } });
  scene.onBeforeRender = () => { for (const vol of GI.vols) if (vol.u) vol.u.min.value.copy(vol.g.position).add(vol.min); };
  GI.stats = { ms: Math.round(performance.now() - t0), rays, mats: seen.size };
}

const flashlight = new THREE.SpotLight(0xfff4e0, 0, 40, 0.5, 0.6, 1.4);
flashlight.position.set(0.25, -0.2, 0); camera.add(flashlight); flashlight.target.position.set(0, 0, -6); camera.add(flashlight.target);

// ───────────────────────── loading ─────────────────────────
const manager = THREE.DefaultLoadingManager;
manager.onProgress = (_u, n, total) => { $('bar').firstElementChild.style.width = Math.round(n / total * 100) + '%'; };
const texLoader = new THREE.TextureLoader(), gltfLoader = new GLTFLoader();
const texCache = {};
const HI = new Set(['asphalt_02', 'leafy_grass', 'white_rough_plaster', 'clay_roof_tiles_02', 'grey_roof_tiles_02', 'long_white_tiles', 'concrete_pavement', 'painted_plaster_wall']);
function T(file, srgb) {
  if (texCache[file]) return texCache[file];
  const t = texLoader.load(`assets/${HI.has(file.replace(/_(diff|nor|arm)$/, '')) ? 'tex2k' : 'tex'}/${file}.jpg`);
  t.wrapS = t.wrapT = THREE.RepeatWrapping; t.anisotropy = 16;
  if (srgb) t.colorSpace = THREE.SRGBColorSpace;
  return texCache[file] = t;
}
const matCache = {};
// PBR material from a Poly Haven texture set. ts = metres per texture tile, env = sky-light strength (low indoors).
function M(name, o = {}) {
  const key = name + JSON.stringify(o);
  if (matCache[key]) return matCache[key];
  const arm = T(name + '_arm');
  const m = new THREE.MeshStandardMaterial({
    map: T(name + '_diff', true), normalMap: T(name + '_nor'), roughnessMap: arm, aoMap: arm,
    color: o.color ?? 0xffffff, roughness: o.rough ?? 1, metalness: o.metal ?? 0, envMapIntensity: o.env ?? 1,
  });
  if (o.metal) m.metalnessMap = arm;
  if (o.offset) { m.polygonOffset = true; m.polygonOffsetFactor = -o.offset; m.polygonOffsetUnits = -o.offset; }
  m.userData.ts = o.ts ?? 2;
  return matCache[key] = m;
}
const flat = (color, o = {}) => { const m = new THREE.MeshStandardMaterial({ color, roughness: o.rough ?? .7, metalness: o.metal ?? 0, envMapIntensity: o.env ?? 1, ...o.x }); m.userData.ts = 1; return m; };
const glowM = (color, i = 2, map) => { const m = new THREE.MeshStandardMaterial({ color: 0x000000, emissive: color, emissiveIntensity: i, emissiveMap: map || null }); m.userData.ts = 1; m.userData.noShadow = true; return m; };
function canvasTex(w, h, draw) {
  const c = document.createElement('canvas'); c.width = w; c.height = h; draw(c.getContext('2d'), w, h);
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 4; return t;
}

// ───────────────────────── geometry helpers ─────────────────────────
function mk(geo, mat, x = 0, y = 0, z = 0) { const m = new THREE.Mesh(geo, mat); m.position.set(x, y, z); m.userData.b = 1; return m; }
// box with world-scaled UVs so textures keep a constant physical size
function tbox(w, h, d, mat, x = 0, y = 0, z = 0) {
  const g = new THREE.BoxGeometry(w, h, d), uv = g.attributes.uv, ts = mat.userData.ts || 1;
  const dims = [[d, h], [d, h], [w, d], [w, d], [w, h], [w, h]];
  for (let f = 0; f < 6; f++) for (let i = 0; i < 4; i++) { const k = f * 4 + i; uv.setXY(k, uv.getX(k) * dims[f][0] / ts, uv.getY(k) * dims[f][1] / ts); }
  return mk(g, mat, x, y, z);
}
function tplane(w, d, mat, x = 0, y = 0, z = 0) {
  const g = new THREE.PlaneGeometry(w, d); g.rotateX(-Math.PI / 2);
  const uv = g.attributes.uv, ts = mat.userData.ts || 1;
  for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) * w / ts, uv.getY(i) * d / ts);
  return mk(g, mat, x, y, z);
}
const ball = (r, mat, x, y, z, seg = 20) => mk(new THREE.SphereGeometry(r, seg, Math.max(8, seg * .7 | 0)), mat, x, y, z);
const cyl = (rt, rb, h, mat, x, y, z, seg = 12) => mk(new THREE.CylinderGeometry(rt, rb, h, seg), mat, x, y, z);
// merge every helper-made mesh under root into one mesh per material (root must still be at the origin)
function bake(root) {
  root.updateMatrixWorld(true);
  const by = new Map(), rm = [];
  root.traverse(o => {
    if (!o.isMesh || !o.userData.b || o.isInstancedMesh) return;
    const g = o.geometry.index ? o.geometry.toNonIndexed() : o.geometry.clone();
    g.applyMatrix4(o.matrixWorld);
    for (const n of Object.keys(g.attributes)) if (!['position', 'normal', 'uv'].includes(n)) g.deleteAttribute(n);
    if (!by.has(o.material)) by.set(o.material, []);
    by.get(o.material).push(g); rm.push(o);
  });
  rm.forEach(o => o.parent.remove(o));
  for (const [mat, gs] of by) {
    const m = new THREE.Mesh(mergeGeometries(gs), mat);
    m.castShadow = !mat.userData.noShadow && !mat.transparent; m.receiveShadow = true; root.add(m);
  }
  return root;
}
function shadows(o) { o.traverse(c => { if (c.isMesh && !c.userData.keep) { if (c.castShadow === false && !c.userData.noCast && !(c.material.userData && c.material.userData.noShadow) && !c.material.transparent) c.castShadow = true; c.receiveShadow = true; } }); }

// ───────────────────────── world bookkeeping ─────────────────────────
const wrappables = [], colliders = [], zones = [], talkers = [], updaters = [], doors = [], lookers = [];
function addW(obj, x, z) {
  obj.userData.base = { x, z }; obj.position.x = x; obj.position.z = z; shadows(obj);
  for (const c of obj.userData.cols || []) colliders.push({ w: obj, hx: c[0], hz: c[1], ox: c[2], oz: c[3], top: c[4] ?? 99 });
  wrappables.push(obj); scene.add(obj); return obj;
}
const collide = (w, hx, hz, ox = 0, oz = 0, top = 99) => colliders.push({ w, hx, hz, ox, oz, top });
const talk = (obj, line, r = 7) => talkers.push({ obj, line, r });
// walkable height regions, local to a wrapped object. Later entries win. ax: 'x'|'z' makes a ramp from h0 (at the low coordinate) to h1.
const zone = (w, x0, x1, z0, z1, h0, h1 = h0, ax = null) => zones.push({ w, x0, x1, z0, z1, h0, h1, ax });
function groundHeight(x, z) {
  let h = 0;
  for (const q of zones) {
    const lx = x - q.w.position.x, lz = z - q.w.position.z;
    if (lx < q.x0 || lx > q.x1 || lz < q.z0 || lz > q.z1) continue;
    h = q.ax === 'x' ? q.h0 + (q.h1 - q.h0) * (lx - q.x0) / (q.x1 - q.x0) : q.ax === 'z' ? q.h0 + (q.h1 - q.h0) * (lz - q.z0) / (q.z1 - q.z0) : q.h0;
  }
  return h;
}
// a wall along 'x' or 'z' with rectangular openings; records colliders on g
function wall(g, axis, c, a0, a1, y0, y1, t, mat, ops = [], low = null) {
  const cols = g.userData.cols || (g.userData.cols = []);
  const add = (s0, s1, b, tp, m) => {
    if (s1 - s0 < .01 || tp - b < .01) return;
    const len = s1 - s0, mid = (s0 + s1) / 2;
    g.add(axis === 'x' ? tbox(len, tp - b, t, m, mid, (b + tp) / 2, c) : tbox(t, tp - b, len, m, c, (b + tp) / 2, mid));
    if (b < y0 + 1.9) cols.push(axis === 'x' ? [len / 2, t / 2, mid, c, tp] : [t / 2, len / 2, c, mid, tp]);
  };
  let cur = a0;
  for (const o of [...ops].sort((p, q) => p.c - q.c)) {
    const s0 = o.c - o.w / 2, s1 = o.c + o.w / 2;
    add(cur, s0, y0, y1, mat); add(s0, s1, y0, o.y0, low || mat); add(s0, s1, o.y1, y1, mat); cur = s1;
  }
  add(cur, a1, y0, y1, mat);
}

// ───────────────────────── models ─────────────────────────
const models = {};
const MODEL_NAMES = ['Television_01', 'street_lamp_01', 'Sofa_01', 'plastic_monobloc_chair_01', 'SchoolChair_01', 'vintage_grandfather_clock_01', 'marble_bust_01',
  'horse_statue_01', 'rubber_duck_toy', 'potted_plant_01', 'korean_public_payphone_01', 'painted_wooden_bench', 'WetFloorSign_01', 'concrete_cat_statue',
  'fire_hydrant', 'ornate_mirror_01', 'GothicBed_01', 'ceiling_fan', 'covered_car', 'bronze_whale_statue', 'side_table_01', 'ArmChair_01', 'grass_medium_02', 'flower_empodium', 'fern_02', 'cardboard_box_01', 'dry_branches_medium_01', 'wall_clock'];
const loadModel = name => new Promise(res => gltfLoader.load(`assets/models/${name}/${name}.gltf`, g => { models[name] = g.scene; res(); }, undefined, () => { console.warn('model missing', name); res(); }));
// an instance scaled so its height (or longest side, with by='max') equals size, origin at its base centre
function inst(name, size, by = 'h', env = 1) {
  const wrapG = new THREE.Group(); const src = models[name]; if (!src) return wrapG;
  const c = src.clone(true); const bb = new THREE.Box3().setFromObject(c), s = bb.getSize(new THREE.Vector3());
  const k = size / (by === 'h' ? s.y : Math.max(s.x, s.y, s.z)); c.scale.multiplyScalar(k);
  const ctr = bb.getCenter(new THREE.Vector3());
  c.position.set(-ctr.x * k, -bb.min.y * k, -ctr.z * k);
  if (env !== 1) c.traverse(o => { if (o.isMesh) { o.material = o.material.clone(); o.material.envMapIntensity = env; } });
  c.traverse(o => { if (o.isMesh) o.castShadow = true; });
  wrapG.add(c); wrapG.userData.dim = s.multiplyScalar(k); return wrapG;
}
const put = (o, x, y, z, ry = 0) => { o.position.set(x, y, z); o.rotation.y = ry; return o; };

// ───────────────────────── shared looks ─────────────────────────
const pastel = [0xf4e9da, 0xead2c8, 0xd2dde6, 0xece4bc, 0xd6e2d0, 0xffffff, 0xe6d8e6, 0xf0dcc0];
const roofTint = [0xffffff, 0xf0e0d8, 0xd8d8e0, 0xffffff];
const windowTex = [0, 1, 2, 3].map(v => canvasTex(128, 144, (g, w, h) => {
  const gr = g.createLinearGradient(0, 0, 0, h); gr.addColorStop(0, '#fff6c8'); gr.addColorStop(1, '#ffc98a'); g.fillStyle = gr; g.fillRect(0, 0, w, h);
  g.fillStyle = 'rgba(255,255,255,.55)'; g.beginPath(); g.moveTo(0, 0); g.quadraticCurveTo(46, 60, 8, h); g.lineTo(0, h); g.fill();
  g.beginPath(); g.moveTo(w, 0); g.quadraticCurveTo(w - 46, 60, w - 8, h); g.lineTo(w, h); g.fill();
  if (v === 1) { g.fillStyle = 'rgba(60,20,80,.75)'; g.beginPath(); g.arc(64, 66, 13, 0, 7); g.fill(); g.fillRect(46, 80, 36, 70); }   // someone is home
  if (v === 2) { g.fillStyle = 'rgba(60,20,80,.6)'; g.beginPath(); g.arc(64, 96, 20, Math.PI, 0); g.fill(); g.fillRect(60, 60, 8, 40); }   // a lamp
  if (v === 3) { g.fillStyle = 'rgba(120,200,255,.8)'; g.fillRect(40, 84, 48, 34); }                                                    // a tv left on
}));
const windowMat = windowTex.map(t => { const m = new THREE.MeshStandardMaterial({ color: 0x0c1014, roughness: .05, envMapIntensity: 1.6, emissive: 0xffffff, emissiveMap: t, emissiveIntensity: .75 }); m.userData.ts = 1; m.userData.noShadow = true; return m; });
const brass = flat(0xd8b060, { rough: .25, metal: 1 });
const lacquer = new THREE.MeshPhysicalMaterial({ color: 0x0c0716, roughness: .22, clearcoat: 1, clearcoatRoughness: .1 });
const eyeWhite = new THREE.MeshPhysicalMaterial({ color: 0xffffff, roughness: .08, clearcoat: 1 });
const pupilM = flat(0x05020a, { rough: .1 });
function eyeball(r, iris = 0x6fc4ff) {
  const g = new THREE.Group();
  g.add(new THREE.Mesh(new THREE.SphereGeometry(r, 24, 16), eyeWhite));
  const i = new THREE.Mesh(new THREE.SphereGeometry(r * .5, 20, 12), flat(iris, { rough: .15 })); i.position.z = r * .62; i.scale.z = .5; g.add(i);
  const p = new THREE.Mesh(new THREE.SphereGeometry(r * .26, 16, 10), pupilM); p.position.z = r * .86; p.scale.z = .4; g.add(p);
  g.traverse(o => { if (o.isMesh) o.castShadow = true; });
  return g;
}

// ───────────────────────── grime ─────────────────────────
// Alpha-mapped dirt layers: 'streak' hangs from a top edge, 'splash' rises from the ground, 'blotch' is a floor/ceiling stain.
const grimeTexCache = {}, grimeMatCache = {};
function grimeTex(kind, v) {
  const key = kind + v; if (grimeTexCache[key]) return grimeTexCache[key];
  return grimeTexCache[key] = canvasTex(256, 256, (g, w, h) => {
    g.fillStyle = '#000'; g.fillRect(0, 0, w, h);
    if (kind === 'streak') {
      for (let i = 0; i < 46; i++) { const len = 40 + rnd() * 216, gr = g.createLinearGradient(0, 0, 0, len); gr.addColorStop(0, `rgba(255,255,255,${.12 + rnd() * .4})`); gr.addColorStop(1, 'rgba(255,255,255,0)'); g.fillStyle = gr; g.fillRect(rnd() * w, 0, 2 + rnd() * 12, len); }
      const tb = g.createLinearGradient(0, 0, 0, 44); tb.addColorStop(0, 'rgba(255,255,255,.55)'); tb.addColorStop(1, 'rgba(255,255,255,0)'); g.fillStyle = tb; g.fillRect(0, 0, w, 44);
    } else if (kind === 'splash') {
      const gr = g.createLinearGradient(0, h, 0, h * .2); gr.addColorStop(0, 'rgba(255,255,255,.9)'); gr.addColorStop(.45, 'rgba(255,255,255,.3)'); gr.addColorStop(1, 'rgba(255,255,255,0)'); g.fillStyle = gr; g.fillRect(0, 0, w, h);
      for (let i = 0; i < 40; i++) { const len = 30 + rnd() * 130, sp = g.createLinearGradient(0, h, 0, h - len); sp.addColorStop(0, `rgba(255,255,255,${.2 + rnd() * .4})`); sp.addColorStop(1, 'rgba(255,255,255,0)'); g.fillStyle = sp; g.fillRect(rnd() * w, h - len, 3 + rnd() * 14, len); }
      for (let i = 0; i < 500; i++) { g.fillStyle = `rgba(0,0,0,${rnd() * .45})`; g.fillRect(rnd() * w, h * .3 + rnd() * h * .7, 2 + rnd() * 9, 2 + rnd() * 7); }
    } else {
      g.filter = 'blur(9px)';
      for (let i = 0; i < 10; i++) { g.fillStyle = `rgba(255,255,255,${.3 + rnd() * .6})`; g.beginPath(); g.ellipse(76 + rnd() * 104, 76 + rnd() * 104, 14 + rnd() * 36, 10 + rnd() * 30, rnd() * 3, 0, 7); g.fill(); }
      g.filter = 'none';
      for (let i = 0; i < 260; i++) { g.fillStyle = `rgba(0,0,0,${rnd() * .5})`; g.fillRect(rnd() * w, rnd() * h, 1 + rnd() * 5, 1 + rnd() * 5); }
    }
    if (kind !== 'blotch') for (const [x0, x1] of [[0, 26], [w, w - 26]]) { const e = g.createLinearGradient(x0, 0, x1, 0); e.addColorStop(0, '#000'); e.addColorStop(1, 'rgba(0,0,0,0)'); g.fillStyle = e; g.fillRect(Math.min(x0, x1), 0, 26, h); }
  });
}
function grimeMat(kind, color = 0x241c12, op = .7, env = .3) {
  const v = Math.floor(rnd() * 3), key = kind + v + color + op + env; if (grimeMatCache[key]) return grimeMatCache[key];
  const m = new THREE.MeshStandardMaterial({ color, roughness: 1, transparent: true, opacity: op, alphaMap: grimeTex(kind, v), depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2, envMapIntensity: env });
  m.userData.ts = 1; m.userData.noShadow = true; return grimeMatCache[key] = m;
}
const decal = (w, h, mat, x, y, z, ry = 0) => { const m = mk(new THREE.PlaneGeometry(w, h), mat, x, y, z); m.rotation.y = ry; return m; };
function fdecal(w, d, mat, x, y, z, rot = 0, up = true) { const geo = new THREE.PlaneGeometry(w, d); geo.rotateX(up ? -Math.PI / 2 : Math.PI / 2); geo.rotateY(rot); return mk(geo, mat, x, y, z); }
const signM = (text, w = 256, h = 96, bg = '#e9e4d2', fg = '#7a1a14') => { const m = new THREE.MeshStandardMaterial({ roughness: .6, envMapIntensity: .3, map: canvasTex(w, h, (c) => { c.fillStyle = bg; c.fillRect(0, 0, w, h); c.strokeStyle = fg; c.lineWidth = 5; c.strokeRect(6, 6, w - 12, h - 12); c.fillStyle = fg; c.font = `bold ${Math.round(h * .36)}px Helvetica, Arial`; c.textAlign = 'center'; c.textBaseline = 'middle'; c.fillText(text, w / 2, h / 2 + 2); for (let i = 0; i < 400; i++) { c.fillStyle = `rgba(60,40,20,${rnd() * .25})`; c.fillRect(rnd() * w, rnd() * h, 1 + rnd() * 4, 1 + rnd() * 3); } }) }); m.userData.ts = 1; m.userData.noShadow = true; return m; };

// ───────────────────────── cottages ─────────────────────────
let picketGeo, picketMat;
function makeCottage(lot = true) {
  const g = new THREE.Group(), w = 8, d = 7, h = 3.2, rh = 2.7;
  const wallM = M(pick(['white_rough_plaster', 'white_rough_plaster', 'worn_plaster_wall', 'plastered_wall_04', 'painted_brick']), { color: pick(pastel), ts: 2.6 }), trim = M('white_planks_clean', { ts: 1.6 });
  const roofM = M(pick(['clay_roof_tiles_02', 'grey_roof_tiles_02']), { color: pick(roofTint), ts: 2.4 });
  const brick = M('red_brick_03', { ts: 1.6 }), conc = M('concrete_pavement', { ts: 3 });
  g.add(tbox(w + .2, .5, d + .2, brick, 0, .25, 0));
  g.add(tbox(w, h, d, wallM, 0, h / 2 + .3, 0));
  const H = h + .3;
  for (const s of [-1, 1]) {                                   // gable ends
    const geo = new THREE.BufferGeometry(), x = s * w / 2, ts = 2.6;
    const P = [[x, H, -d / 2], [x, H, d / 2], [x, H + rh, 0]], order = s > 0 ? [0, 2, 1] : [0, 1, 2];
    geo.setAttribute('position', new THREE.Float32BufferAttribute(order.flatMap(i => P[i]), 3));
    geo.setAttribute('normal', new THREE.Float32BufferAttribute([s, 0, 0, s, 0, 0, s, 0, 0], 3));
    geo.setAttribute('uv', new THREE.Float32BufferAttribute(order.flatMap(i => [P[i][2] / ts, P[i][1] / ts]), 2));
    g.add(mk(geo, wallM));
  }
  const run = d / 2 + .7, rise = rh * run / (d / 2), sl = Math.hypot(run, rise), a = Math.atan2(rh, d / 2);
  for (const s of [-1, 1]) { const r = tbox(w + 1.2, .18, sl, roofM, 0, H + rh - rise / 2 + .1, s * run / 2); r.rotation.x = s * a; g.add(r); }
  g.add(tbox(w + 1.2, .22, .3, trim, 0, H + rh + .16, 0));
  g.add(tbox(.9, 2.4, .9, brick, 2.3, H + rh - .5, -1.3)); g.add(tbox(1.1, .15, 1.1, conc, 2.3, H + rh + .75, -1.3));
  // door + porch
  const fz = d / 2;
  g.add(tbox(1.5, 2.5, .14, trim, 0, 1.55, fz + .03));
  g.add(tbox(1.15, 2.25, .1, M('rough_pine_door', { color: pick([0xc8b0d8, 0xe0a8b0, 0xa8c8e0, 0xffffff, 0xe8d0a0]), ts: 2.3 }), 0, 1.45, fz + .1));
  g.add(ball(.07, brass, .42, 1.4, fz + .2, 10));
  g.add(tbox(2.6, .3, 1.3, conc, 0, .15, fz + .65));
  const aw = tbox(3, .14, 1.7, roofM, 0, 3.05, fz + .8); aw.rotation.x = .28; g.add(aw);
  for (const x of [-1.25, 1.25]) g.add(tbox(.12, 2.55, .12, trim, x, 1.55, fz + 1.45));
  // windows
  const win = (x, y, z, ry, ww, hh) => {
    const q = new THREE.Group();
    q.add(mk(new THREE.PlaneGeometry(ww, hh), pick(windowMat), 0, 0, .02));
    q.add(tbox(ww + .24, .12, .16, trim, 0, hh / 2 + .06, .04)); q.add(tbox(ww + .36, .14, .26, trim, 0, -hh / 2 - .07, .08));
    q.add(tbox(.12, hh, .16, trim, -ww / 2 - .06, 0, .04)); q.add(tbox(.12, hh, .16, trim, ww / 2 + .06, 0, .04));
    q.add(tbox(.06, hh, .1, trim, 0, 0, .06)); q.add(tbox(ww, .06, .1, trim, 0, .1, .06));
    q.position.set(x, y, z); q.rotation.y = ry; g.add(q); return q;
  };
  const shut = flat(pick([0x6f8fa8, 0xa86f7f, 0x7f74a0, 0x6f9080, 0x3f4a50]), { rough: .6 });
  for (const x of [-2.5, 2.5]) {
    const q = win(x, 2.05, fz, 0, 1.4, 1.5);
    q.add(tbox(.5, 1.5, .06, shut, -1.05, 0, .05)); q.add(tbox(.5, 1.5, .06, shut, 1.05, 0, .05));
    q.add(tbox(1.5, .22, .3, trim, 0, -.98, .2));
    for (let i = 0; i < 6; i++) q.add(ball(.12 + rnd() * .05, flat(pick([0xff7fb0, 0xffe070, 0xffffff, 0xc090ff]), { rough: .9 }), -.6 + i * .24, -.8, .2, 8));
  }
  win(w / 2, 2.05, 0, Math.PI / 2, 1.2, 1.3); win(-w / 2, 2.05, 0, -Math.PI / 2, 1.2, 1.3);
  // weathering: damp rising from the ground, rain streaks under the eaves and sills
  const gs = grimeMat('splash', 0x2a2218, .75), gk = grimeMat('streak', 0x2a2218, .6);
  g.add(decal(w, 1.2, gs, 0, .9, fz + .012)); g.add(decal(w, 1.2, gs, 0, .9, -fz - .012, Math.PI));
  g.add(decal(d, 1.2, gs, w / 2 + .012, .9, 0, Math.PI / 2)); g.add(decal(d, 1.2, gs, -w / 2 - .012, .9, 0, -Math.PI / 2));
  g.add(decal(w, 1.3, gk, 0, H - .65, fz + .013)); g.add(decal(w, 1.3, gk, 0, H - .65, -fz - .013, Math.PI));
  for (const sx of [-1, 1]) g.add(decal(1.5, 1.1, gk, sx * (w / 2 + .014), .8, 0, sx * Math.PI / 2));
  g.add(fdecal(2.2, 1.6, grimeMat('blotch', 0x1c1610, .5), 0, .31, fz + .7));
  // gutters, downpipe, doormat, porch light
  const gut = flat(0x4c5054, { rough: .45, metal: .7 }), eaveY = H + rh - rise;
  for (const sz of [-1, 1]) g.add(tbox(w + 1.3, .1, .13, gut, 0, eaveY - .03, sz * (run + .06)));
  g.add(cyl(.045, .045, eaveY - .25, gut, w / 2 - .25, (eaveY + .25) / 2, fz + .07, 8)); g.add(tbox(.1, .1, .75, gut, w / 2 - .25, eaveY - .1, fz + .4));
  g.add(tplane(.95, .55, M('fabric_pattern_07', { ts: .5, color: 0x6a5a48 }), 0, .306, fz + .62));
  g.add(ball(.07, glowM(0xffd9a0, 5), .98, 2.35, fz + .13, 8)); g.add(tbox(.1, .14, .1, gut, .98, 2.46, fz + .1));
  if (lot) {
    g.add(tplane(1.5, 3.6, M('concrete_pavement', { ts: 3, offset: 2 }), 0, .03, fz + 3.1));
    const fzn = fz + 5;
    for (const [x0, x1] of [[-8, -.9], [.9, 8]]) for (const y of [.3, .75]) g.add(tbox(x1 - x0, .07, .05, trim, (x0 + x1) / 2, y, fzn));
    for (const x of [-.95, .95]) g.add(tbox(.13, 1.15, .13, trim, x, .57, fzn));
    // mailbox
    g.add(tbox(.09, 1.05, .09, trim, 1.6, .52, fzn + .5)); g.add(tbox(.24, .22, .46, flat(pick([0xff6f9f, 0x6fb0ff, 0xffffff]), { rough: .4, metal: .3 }), 1.6, 1.12, fzn + .5));
    bake(g);
    if (!picketGeo) { picketGeo = new THREE.BoxGeometry(.09, .95, .03); picketMat = flat(0xffffff, { rough: .8 }); }
    const xs = []; for (let x = -7.85; x <= 7.9; x += .22) if (Math.abs(x) > 1.05) xs.push(x);
    const im = new THREE.InstancedMesh(picketGeo, picketMat, xs.length), mtx = new THREE.Matrix4();
    xs.forEach((x, i) => im.setMatrixAt(i, mtx.makeTranslation(x, .5, fzn + .04)));
    im.castShadow = im.receiveShadow = true; g.add(im);
    g.add(put(scatter('grass_medium_02', 3, 6.5, .5, .42), 0, 0, fzn - .35));
    for (const x of [-2.5, 2.5]) g.add(put(scatter('flower_empodium', 3, 1.6, .5, .3), x, 0, fz + .45));
    g.add(put(scatter('fern_02', 1, .3, .3, .5), pick([-3.7, 3.7]), 0, fz + .6));
  } else bake(g);
  return g;
}

// ───────────────────────── trees ─────────────────────────
let leafMats = [], trunkMat;
const UPV = new THREE.Vector3(0, 1, 0);
async function prepTrees() {
  const img = await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = 'assets/trees/jacaranda_tree/jacaranda_tree_leaves_diff_1k.jpg'; });
  const mkTex = fn => {
    const c = document.createElement('canvas'); c.width = c.height = 1024; const g = c.getContext('2d'); g.drawImage(img, 0, 0);
    const id = g.getImageData(0, 0, 1024, 1024), d = id.data;
    for (let i = 0; i < d.length; i += 4) { const l = Math.max(d[i], d[i + 1], d[i + 2]); if (l > 30) { d[i + 3] = 255; fn(d, i, l); } else { d[i + 3] = 0; fn(d, i, 110); if (!fn.tint) { d[i] = 70; d[i + 1] = 92; d[i + 2] = 44; } } }
    g.putImageData(id, 0, 0);
    const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 4; return t;
  };
  const violet = (d, i, l) => { d[i] = Math.min(255, l * 1.05); d[i + 1] = Math.min(255, l * .8); d[i + 2] = Math.min(255, l * 1.5); }; violet.tint = 1;
  const pink = (d, i, l) => { d[i] = Math.min(255, l * 1.6); d[i + 1] = Math.min(255, l * 1.1); d[i + 2] = Math.min(255, l * 1.25); }; pink.tint = 1;
  leafMats = [mkTex(() => {}), mkTex(violet), mkTex(pink)].map(map => {
    const m = new THREE.MeshStandardMaterial({ map, alphaTest: .45, side: THREE.DoubleSide, roughness: .75, envMapIntensity: .7, vertexColors: true });
    m.userData.depth = new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking, map, alphaTest: .4 }); return m;
  });
  const ld = n => { const t = texLoader.load(`assets/trees/jacaranda_tree/jacaranda_tree_trunk_${n}_1k.jpg`); t.wrapS = t.wrapT = THREE.RepeatWrapping; return t; };
  const diff = ld('diff'); diff.colorSpace = THREE.SRGBColorSpace;
  trunkMat = new THREE.MeshStandardMaterial({ map: diff, normalMap: ld('nor_gl'), roughness: 1 }); trunkMat.userData.ts = 1;
}
function barkUV(geo) { const uv = geo.attributes.uv; for (let i = 0; i < uv.count; i++) uv.setXY(i, .06 + uv.getX(i) * .28, .64 + uv.getY(i) * .1); return geo; }
function makeTree(kind) {
  const g = new THREE.Group(), h = 3.4 + rnd() * 2.8, sc = .85 + rnd() * .5;
  const tg = barkUV(new THREE.CylinderGeometry(.11, .3, h, 10, 5)), tp = tg.attributes.position, lean = (rnd() - .5) * .5, ph = rnd() * 6;
  for (let i = 0; i < tp.count; i++) { const y = tp.getY(i) / h + .5; tp.setX(i, tp.getX(i) + Math.sin(y * 2.2 + ph) * .12 + lean * y * y); }
  tg.computeVertexNormals(); g.add(mk(tg, trunkMat, 0, h / 2, 0));
  const tips = [];
  for (let i = 0; i < 6; i++) {
    const len = 1.4 + rnd() * 1.6, b = mk(barkUV(new THREE.CylinderGeometry(.035, .1, len, 6)), trunkMat, lean * .8, h * (.62 + rnd() * .36), 0);
    b.rotation.set(0, rnd() * 6.28, .5 + rnd() * .8, 'YZX'); b.translateY(len / 2); g.add(b);
    b.updateMatrix(); tips.push(new THREE.Vector3(0, len / 2, 0).applyMatrix4(b.matrix));
  }
  bake(g);
  // canopy: clumps of frond cards around the branch tips, facing outward, darker towards the inside
  const N = 420, pos = [], nor = [], uv = [], col = [], C = new THREE.Vector3(lean, h + .7 * sc, 0), q = new THREE.Quaternion(), q2 = new THREE.Quaternion(), v = new THREE.Vector3(), Z = new THREE.Vector3(0, 0, 1);
  const clumps = tips.map(t => ({ c: t.clone().add(new THREE.Vector3(0, .35, 0)), r: (.9 + rnd() * .5) * sc }));
  for (let i = 0; i < 4; i++) clumps.push({ c: new THREE.Vector3((rnd() - .5) * 2.2 * sc + lean, h + (.6 + rnd() * 1.1) * sc, (rnd() - .5) * 2.2 * sc), r: (1 + rnd() * .5) * sc });
  const R = 3.2 * sc;
  const corners = [[-1, -1, 0, 0], [1, -1, 1, 0], [1, 1, 1, 1], [-1, -1, 0, 0], [1, 1, 1, 1], [-1, 1, 0, 1]];
  for (let i = 0; i < N; i++) {
    const cl = clumps[i % clumps.length], dir = new THREE.Vector3().randomDirection(); if (dir.y < -.35) dir.y *= -.5;
    const c = dir.clone().multiplyScalar(cl.r * (.55 + rnd() * .5)); c.y *= .75; c.add(cl.c);
    const out = c.clone().sub(C).normalize(), n = dir.clone().lerp(out, .5).lerp(UPV, .3).normalize(), size = (.42 + rnd() * .34) * sc;
    q.setFromUnitVectors(Z, dir.clone().lerp(new THREE.Vector3().randomDirection(), .45).normalize()); q.multiply(q2.setFromAxisAngle(Z, rnd() * 6.28));
    const u0 = rnd() < .5 ? 0 : .5, v0 = rnd() < .5 ? 0 : .5;
    const shade = Math.min(1, (.38 + .62 * Math.min(1, c.distanceTo(C) / R)) * (.78 + .22 * Math.max(0, out.y + .5)) * (.88 + rnd() * .24));
    for (const [x, y, u, w] of corners) { v.set(x * size, y * size, 0).applyQuaternion(q).add(c); pos.push(v.x, v.y, v.z); nor.push(n.x, n.y, n.z); uv.push(u0 + u * .5, v0 + w * .5); col.push(shade, shade, shade); }
  }
  const cg = new THREE.BufferGeometry();
  cg.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); cg.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3)); cg.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2)); cg.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  const lm = leafMats[kind ?? (rnd() < .5 ? 1 : rnd() < .6 ? 0 : 2)], canopy = new THREE.Mesh(cg, lm);
  canopy.castShadow = true; canopy.customDepthMaterial = lm.userData.depth; g.add(canopy);
  return g;
}
// instanced planting from a plant model: n copies scattered over a w × d patch
const scatterMats = new Map(), UP = new THREE.Vector3(0, 1, 0);
function scatter(name, n, w, d, size) {
  const g = new THREE.Group(), src = models[name]; if (!src) return g;
  src.updateMatrixWorld(true); const bb = new THREE.Box3().setFromObject(src), k = size / (bb.max.y - bb.min.y);
  const Ts = []; for (let i = 0; i < n; i++) Ts.push(new THREE.Matrix4().compose(new THREE.Vector3((rnd() - .5) * w, -bb.min.y * k, (rnd() - .5) * d), new THREE.Quaternion().setFromAxisAngle(UP, rnd() * 6.28), new THREE.Vector3().setScalar(k * (.7 + rnd() * .6))));
  src.traverse(o => {
    if (!o.isMesh) return;
    let mat = scatterMats.get(o.material); if (!mat) { mat = o.material.clone(); mat.alphaTest = .4; mat.transparent = false; mat.depthWrite = true; mat.side = THREE.DoubleSide; scatterMats.set(o.material, mat); }
    const im = new THREE.InstancedMesh(o.geometry, mat, n), m = new THREE.Matrix4();
    Ts.forEach((t, i) => im.setMatrixAt(i, m.multiplyMatrices(t, o.matrixWorld)));
    im.castShadow = false; im.receiveShadow = true; im.userData.noCast = true; g.add(im);
  });
  return g;
}

// ───────────────────────── doors ─────────────────────────
const doorGlow = new THREE.MeshBasicMaterial({ color: 0xfff4e0, transparent: true, opacity: .96, side: THREE.DoubleSide, toneMapped: false });
function makeDoor(x, z, color, quiet) {
  const g = new THREE.Group(), fm = M('white_planks_clean', { ts: 1.6 });
  g.add(tbox(.16, 2.5, .2, fm, -.68, 1.25, 0)); g.add(tbox(.16, 2.5, .2, fm, .68, 1.25, 0)); g.add(tbox(1.52, .16, .2, fm, 0, 2.5, 0));
  const gl = new THREE.Mesh(new THREE.PlaneGeometry(1.2, 2.4), doorGlow); gl.position.y = 1.2; gl.userData.noCast = true; g.add(gl);
  const hinge = new THREE.Group(); hinge.position.set(-.6, 0, .1); hinge.rotation.y = -1.9;
  hinge.add(tbox(1.2, 2.4, .08, M('rough_pine_door', { color, ts: 2.3 }), .6, 1.2, 0)); hinge.add(ball(.06, brass, 1.05, 1.1, .08, 10)); g.add(hinge);
  addW(g, x, z); collide(g, .1, .12, -.68, 0); collide(g, .1, .12, .68, 0);
  doors.push(g); if (!quiet) talk(g, 'it only opens from the other side.', 3.5);
  return g;
}

// ───────────────────────── grass + petals (wrap around the camera on the GPU) ─────────────────────────
const grassRects = [];
let grassMat, petalMat, litterMat;
function buildGrass() {
  const N = 300000, S = 60;
  const geo = new THREE.InstancedBufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute([-.5, 0, 0, .5, 0, 0, 0, 1, 0], 3));
  const off = new Float32Array(N * 2), rd = new Float32Array(N * 3);
  for (let i = 0; i < N; i++) { off[i * 2] = Math.random() * S; off[i * 2 + 1] = Math.random() * S; rd[i * 3] = Math.random(); rd[i * 3 + 1] = Math.random(); rd[i * 3 + 2] = Math.random(); }
  geo.setAttribute('aOff', new THREE.InstancedBufferAttribute(off, 2)); geo.setAttribute('aRnd', new THREE.InstancedBufferAttribute(rd, 3));
  geo.instanceCount = N;
  const rects = grassRects.slice(0, 10); while (rects.length < 10) rects.push(new THREE.Vector4(0, 0, -1, -1));
  grassMat = new THREE.ShaderMaterial({
    side: THREE.DoubleSide, fog: true,
    uniforms: THREE.UniformsUtils.merge([THREE.UniformsLib.fog, { uCam: { value: new THREE.Vector3() }, uTime: { value: 0 }, uRects: { value: rects }, uTint: { value: new THREE.Color(1, 1, 1) } }]),
    vertexShader: `
      attribute vec2 aOff; attribute vec3 aRnd; uniform vec3 uCam; uniform float uTime; uniform vec4 uRects[10];
      varying float vY; varying float vR;
      #include <fog_pars_vertex>
      void main(){
        const float S = ${S.toFixed(1)};
        vec2 w = mod(aOff - uCam.xz + S*.5, S) - S*.5 + uCam.xz;
        float dist = length(w - uCam.xz);
        float k = smoothstep(S*.5, S*.32, dist);
        for(int i=0;i<10;i++){ vec4 r = uRects[i];
          vec2 dlt = vec2(mod(w.x - r.x + ${(PX / 2).toFixed(1)}, ${PX.toFixed(1)}) - ${(PX / 2).toFixed(1)}, mod(w.y - r.y + ${(PZ / 2).toFixed(1)}, ${PZ.toFixed(1)}) - ${(PZ / 2).toFixed(1)});
          if(abs(dlt.x) < r.z && abs(dlt.y) < r.w) k = 0.; }
        float a = aRnd.x * 6.283; float hgt = (.10 + aRnd.y * .20) * k; float wid = .022 + aRnd.z * .03;
        vec3 p = vec3(position.x * wid, position.y * hgt, 0.);
        p.xz = vec2(p.x * cos(a), p.x * sin(a));
        float sway = sin(uTime * 1.3 + w.x * .35 + w.y * .27) * .5 + sin(uTime * 2.9 + w.x * 1.7) * .15;
        p.xz += vec2(.16, .09) * sway * position.y * position.y * (.6 + aRnd.y);
        vec4 mvPosition = modelViewMatrix * vec4(p + vec3(w.x, 0., w.y), 1.);
        gl_Position = projectionMatrix * mvPosition; vY = position.y; vR = aRnd.z;
        #include <fog_vertex>
      }`,
    fragmentShader: `
      uniform vec3 uTint; varying float vY; varying float vR;
      #include <fog_pars_fragment>
      void main(){
        vec3 base = mix(vec3(.035,.075,.02), vec3(.06,.10,.025), vR);
        vec3 tip = mix(vec3(.16,.27,.07), vec3(.30,.36,.12), vR);
        gl_FragColor = vec4(mix(base, tip, vY) * uTint, 1.);
        #include <fog_fragment>
      }`,
  });
  const m = new THREE.Mesh(geo, grassMat); m.frustumCulled = false; m.userData.keep = true; m.userData.noAO = true; scene.add(m);

  // drifting blossom petals
  const PN = 260, pg = new THREE.BufferGeometry(), pp = new Float32Array(PN * 3);
  for (let i = 0; i < PN * 3; i++) pp[i] = Math.random();
  pg.setAttribute('position', new THREE.BufferAttribute(pp, 3));
  petalMat = new THREE.ShaderMaterial({
    transparent: true, depthWrite: false,
    uniforms: { uCam: { value: new THREE.Vector3() }, uTime: { value: 0 } },
    vertexShader: `uniform vec3 uCam; uniform float uTime; varying float vA;
      void main(){ vec3 r = position; vec3 box = vec3(44., 16., 44.);
        vec3 p = r * box; p.y -= uTime * (.35 + r.x * .5); p.x += sin(uTime * .7 + r.z * 30.) * .8 + uTime * .5; p.z += cos(uTime * .5 + r.x * 30.) * .8;
        p = mod(p - uCam + box * .5, box) - box * .5 + uCam; p.y = mod(p.y, box.y);
        vec4 mv = modelViewMatrix * vec4(p, 1.); gl_Position = projectionMatrix * mv;
        gl_PointSize = min((2.5 + r.y * 3.) * (9. / -mv.z), 9.); vA = smoothstep(22., 14., length(p.xz - uCam.xz)); }`,
    fragmentShader: `varying float vA; void main(){ vec2 c = gl_PointCoord - .5; float d = length(c * vec2(1., 1.6)); if(d > .5) discard; gl_FragColor = vec4(.78, .62, .95, vA * .85); }`,
  });
  const pts = new THREE.Points(pg, petalMat); pts.frustumCulled = false; scene.add(pts);

  // leaf litter and fallen jacaranda petals, everywhere outdoors
  const LN = 30000, LS = 56, lg = new THREE.InstancedBufferGeometry();
  lg.setAttribute('position', new THREE.Float32BufferAttribute([-.5, 0, -.5, .5, 0, -.5, .5, 0, .5, -.5, 0, -.5, .5, 0, .5, -.5, 0, .5], 3));
  lg.setAttribute('uv', new THREE.Float32BufferAttribute([0, 0, 1, 0, 1, 1, 0, 0, 1, 1, 0, 1], 2));
  const lo = new Float32Array(LN * 2), lr = new Float32Array(LN * 3), lq = new Float32Array(LN * 4);
  const AT = [[20, 20, 130, 400], [170, 20, 180, 385], [370, 30, 125, 340], [530, 50, 135, 320], [710, 20, 125, 400], [15, 640, 170, 340], [220, 590, 145, 410], [430, 615, 145, 390]];
  for (let i = 0; i < LN; i++) { lo[i * 2] = Math.random() * LS; lo[i * 2 + 1] = Math.random() * LS; lr[i * 3] = Math.random(); lr[i * 3 + 1] = Math.random(); lr[i * 3 + 2] = Math.random(); const a = AT[i % 8]; lq.set([a[0] / 1024, 1 - (a[1] + a[3]) / 1024, a[2] / 1024, a[3] / 1024], i * 4); }
  lg.setAttribute('aOff', new THREE.InstancedBufferAttribute(lo, 2)); lg.setAttribute('aRnd', new THREE.InstancedBufferAttribute(lr, 3)); lg.setAttribute('aRect', new THREE.InstancedBufferAttribute(lq, 4));
  lg.instanceCount = LN;
  const leafTex = texLoader.load('assets/trees/island_tree_02/island_tree_02_leaves_diff_1k.jpg'); leafTex.colorSpace = THREE.SRGBColorSpace;
  litterMat = new THREE.ShaderMaterial({
    side: THREE.DoubleSide, fog: true,
    uniforms: THREE.UniformsUtils.merge([THREE.UniformsLib.fog, { uCam: { value: new THREE.Vector3() }, uRects: { value: rects }, uTint: { value: new THREE.Color(.62, .55, .46) }, map: { value: null } }]),
    vertexShader: `
      attribute vec2 aOff; attribute vec3 aRnd; attribute vec4 aRect; uniform vec3 uCam; uniform vec4 uRects[10];
      varying vec2 vUv; varying vec2 vQ; varying vec3 vR;
      #include <fog_pars_vertex>
      void main(){
        const float S = ${LS.toFixed(1)};
        vec2 w = mod(aOff - uCam.xz + S*.5, S) - S*.5 + uCam.xz;
        float k = smoothstep(S*.5, S*.38, length(w - uCam.xz));
        for(int i=1;i<10;i++){ vec4 r = uRects[i];
          vec2 dlt = vec2(mod(w.x - r.x + ${(PX / 2).toFixed(1)}, ${PX.toFixed(1)}) - ${(PX / 2).toFixed(1)}, mod(w.y - r.y + ${(PZ / 2).toFixed(1)}, ${PZ.toFixed(1)}) - ${(PZ / 2).toFixed(1)});
          if(abs(dlt.x) < r.z && abs(dlt.y) < r.w) k = 0.; }
        float petal = step(.55, aRnd.z);
        float sz = mix(mix(.10, .18, aRnd.y), .05, petal) * k;
        float a = aRnd.x * 6.283;
        vec2 q = position.xz * sz * vec2(mix(aRect.z / aRect.w, .7, petal), 1.);
        q = vec2(q.x * cos(a) - q.y * sin(a), q.x * sin(a) + q.y * cos(a));
        float xr = abs(mod(w.x + ${(PX / 2).toFixed(1)}, ${PX.toFixed(1)}) - ${(PX / 2).toFixed(1)});
        float y = .034 + aRnd.y * .012 + ((xr > 3.52 && xr < 6.28) ? .14 : 0.);
        vec4 mvPosition = modelViewMatrix * vec4(w.x + q.x, y, w.y + q.y, 1.);
        gl_Position = projectionMatrix * mvPosition; vQ = uv; vUv = aRect.xy + uv * aRect.zw; vR = vec3(aRnd.xy, petal);
        #include <fog_vertex>
      }`,
    fragmentShader: `
      uniform sampler2D map; uniform vec3 uTint; varying vec2 vUv; varying vec2 vQ; varying vec3 vR;
      #include <fog_pars_fragment>
      void main(){
        vec3 col;
        if(vR.z > .5){ vec2 c = vQ - .5; if(dot(c, c) > .25) discard; col = mix(vec3(.26, .15, .50), vec3(.48, .32, .76), vR.x); }
        else { vec4 t = texture2D(map, vUv); if(max(t.r, max(t.g, t.b)) < .1) discard; col = t.rgb * mix(vec3(1.), vec3(1.8, .85, .3), smoothstep(.25, .9, vR.y)); }
        gl_FragColor = vec4(col * uTint, 1.);
        #include <fog_fragment>
      }`,
  });
  litterMat.uniforms.map.value = leafTex;
  const litter = new THREE.Mesh(lg, litterMat); litter.frustumCulled = false; litter.userData.keep = true; litter.userData.noAO = true; scene.add(litter);
}

// ───────────────────────── the street ─────────────────────────
const strips = [];
let pudM;
function buildStreet() {
  const strip = (w, mat, bx, y) => { const m = tplane(w, 420, mat, 0, y, 0); m.receiveShadow = true; m.userData.keep = true; scene.add(m); strips.push({ m, bx }); };
  strip(7, M('asphalt_02', { ts: 4, offset: 1 }), 0, .02);
  const paveM = M('concrete_pavement', { ts: 3 });
  for (const sx of [-1, 1]) { const sw = tbox(2.76, .14, 420, paveM, 0, .07, 0); sw.receiveShadow = true; sw.userData.keep = true; scene.add(sw); strips.push({ m: sw, bx: sx * 4.9 }); }
  const kerb = new THREE.Object3D(); addW(kerb, 0, 0); zone(kerb, 3.52, 6.28, -1e7, 1e7, .14); zone(kerb, -6.28, -3.52, -1e7, 1e7, .14);
  const dash = canvasTex(8, 64, (g) => { g.fillStyle = '#fff'; g.fillRect(0, 0, 8, 34); }); dash.wrapT = THREE.RepeatWrapping;
  const dm = new THREE.MeshStandardMaterial({ map: dash, transparent: true, roughness: .8, polygonOffset: true, polygonOffsetFactor: -3, polygonOffsetUnits: -3 }); dm.userData.ts = 6;
  const dl = tplane(.16, 420, dm, 0, .025, 0); dl.geometry.attributes.uv.array.forEach((v, i, a) => { if (!(i % 2)) a[i] = v > 0 ? 1 : 0; }); dl.userData.keep = true; dl.receiveShadow = true; scene.add(dl); strips.push({ m: dl, bx: 0 });
  grassRects.push(new THREE.Vector4(0, 0, 6.3, 1e5));
  // standing water on the road
  const pudTex = canvasTex(256, 256, (g) => { g.fillStyle = '#000'; g.fillRect(0, 0, 256, 256); g.filter = 'blur(7px)'; g.fillStyle = '#fff'; for (let i = 0; i < 9; i++) { g.beginPath(); g.ellipse(70 + rnd() * 116, 70 + rnd() * 116, 20 + rnd() * 40, 14 + rnd() * 30, rnd() * 3, 0, 7); g.fill(); } });
  pudM = new THREE.MeshStandardMaterial({ color: 0x06080a, roughness: .02, transparent: true, opacity: .82, alphaMap: pudTex, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4, envMapIntensity: 1.3 }); pudM.userData.ts = 1;
  for (let i = 0; i < 14; i++) { const sz = 2 + rnd() * 3, p = new THREE.Mesh(new THREE.PlaneGeometry(sz, sz * (1 + rnd())), pudM); p.rotation.x = -Math.PI / 2; p.rotation.z = rnd() * 3; p.position.y = .03; p.userData.noCast = true; addW(p, (rnd() - .5) * 5, -PZ / 2 + i * (PZ / 14) + rnd() * 8); }

  let ci = 0;
  for (const [x, n, off] of [[-15, 16, 8], [15, 16, 8], [-41, 8, 16], [41, 8, 16]]) {
    for (let i = 0; i < n; i++) {
      const c = makeCottage(Math.abs(x) < 20), z = -PZ / 2 + off + i * (PZ / n);
      c.rotation.y = x < 0 ? Math.PI / 2 : -Math.PI / 2; ci++;
      if (ci % 7 === 3) c.scale.y = 1.9;                                                           // too tall
      if (ci % 11 === 5) { const ph = rnd() * 6; updaters.push(t => { c.position.y = 2.4 + Math.sin(t * .5 + ph) * .7; c.rotation.z = Math.sin(t * .3 + ph) * .04; }); } // not quite landed
      addW(c, x, z); collide(c, 3.7, 4.2);
      if (Math.abs(x) < 20) for (const oz of [-4.45, 4.45]) collide(c, .1, 3.55, -Math.sign(x) * 8.54, oz, 1.0);   // picket fence, gate left open
    }
  }
  // the same street again, overhead, the wrong way up
  for (let i = 0; i < 9; i++) {
    const c = makeCottage(false); c.rotation.set(Math.PI, i, 0); c.traverse(o => { o.castShadow = false; o.userData.keep = true; });
    const ph = rnd() * 6; addW(c, (i % 2 ? 1 : -1) * (22 + rnd() * 30), -PZ / 2 + i * 28 + 10);
    updaters.push(t => { c.position.y = 64 + Math.sin(t * .2 + ph) * 3 + (i % 3) * 9; });
  }
  // street lamps (lit, in the afternoon), hydrants, benches, a car nobody has uncovered
  for (let i = 0; i < 8; i++) {
    const side = i % 2 ? 1 : -1, g = new THREE.Group();
    g.add(put(inst('street_lamp_01', 4.6), 0, 0, 0, side > 0 ? -Math.PI / 2 : Math.PI / 2));
    const orb = new THREE.Mesh(new THREE.SphereGeometry(.16, 12, 8), glowM(0xffd9a0, 7)); orb.position.set(-side * .0, 4.2, 0); orb.userData.noCast = true; g.add(orb);
    g.position.y = .14; addW(g, side * 3.9, -PZ / 2 + i * 32 + 16); collide(g, .15, .15);
  }
  addW(put(inst('fire_hydrant', .8), 0, .14, 0), 4.1, -20); addW(put(inst('fire_hydrant', .8), 0, .14, 0), -4.1, 76);
  const bench = new THREE.Group(); bench.add(put(inst('painted_wooden_bench', .95), 0, 0, 0, -Math.PI / 2)); bench.position.y = .14; addW(bench, 5.3, 12); collide(bench, .3, .7);
  const car = new THREE.Group(); car.add(inst('covered_car', 4.5, 'max')); addW(car, -2.1, 58); collide(car, 1, 2.3, 0, 0, 1.8); talk(car, 'it is still warm under the sheet.', 4.5);
  // utility poles and sagging wires down the east pavement
  const poleM = M('worn_planks', { ts: 1.2, color: 0x8a7a6c }), wireM = flat(0x0c0c0c, { rough: .6 }), insM = flat(0xe6e6dc, { rough: .2 });
  for (let i = 0; i < 8; i++) {
    const g = new THREE.Group();
    g.add(cyl(.1, .14, 9.2, poleM, 0, 4.6, 0, 10)); g.add(tbox(2.3, .12, .12, poleM, 0, 8.4, 0)); g.add(tbox(1.5, .1, .1, poleM, 0, 7.6, 0));
    g.add(tbox(.4, .55, .3, flat(0x5a5e60, { rough: .5, metal: .6 }), .28, 6.6, 0));
    for (const [x, y] of [[-1.05, 8.52], [0, 8.52], [1.05, 8.52], [-.65, 7.7], [.65, 7.7]]) {
      g.add(cyl(.035, .05, .14, insM, x, y, 0, 8));
      const pts = []; for (let k = 0; k <= 18; k++) { const u = k / 18; pts.push(new THREE.Vector3(x, y + .06 - Math.sin(u * Math.PI) * (.8 + Math.abs(x) * .25), u * 32)); }
      g.add(mk(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts), 18, .011, 4), wireM));
    }
    bake(g); g.position.y = .14; addW(g, 5.95, -PZ / 2 + i * 32 + 4); collide(g, .16, .16);
  }
  // oil, tyre and water stains on the road and pavements; a few manholes
  const oilM = [0, 1, 2].map(() => grimeMat('blotch', 0x050505, .6, .6));
  for (let i = 0; i < 26; i++) { const p = fdecal(1.5 + rnd() * 3.5, 2 + rnd() * 5, pick(oilM), 0, .032, 0, rnd() * 3); addW(p, (rnd() - .5) * 6, (rnd() - .5) * PZ); }
  const paveStain = [0, 1].map(() => grimeMat('blotch', 0x1a140e, .5, .4));
  for (let i = 0; i < 26; i++) { const p = fdecal(1 + rnd() * 1.6, 1 + rnd() * 2.5, pick(paveStain), 0, .147, 0, rnd() * 3); addW(p, (rnd() < .5 ? -1 : 1) * (3.9 + rnd() * 2), (rnd() - .5) * PZ); }
  const mhM = new THREE.MeshStandardMaterial({ roughness: .55, metalness: .8, polygonOffset: true, polygonOffsetFactor: -5, polygonOffsetUnits: -5, map: canvasTex(128, 128, (c) => { c.fillStyle = '#3a3836'; c.beginPath(); c.arc(64, 64, 63, 0, 7); c.fill(); c.strokeStyle = '#1c1a18'; c.lineWidth = 3; for (let r = 12; r < 60; r += 11) { c.beginPath(); c.arc(64, 64, r, 0, 7); c.stroke(); } for (let a = 0; a < 12; a++) { c.beginPath(); c.moveTo(64, 64); c.lineTo(64 + Math.cos(a * .5236) * 60, 64 + Math.sin(a * .5236) * 60); c.stroke(); } c.lineWidth = 5; c.beginPath(); c.arc(64, 64, 60, 0, 7); c.stroke(); }) });
  for (let i = 0; i < 5; i++) { const mh = new THREE.Mesh(new THREE.CircleGeometry(.4, 28), mhM); mh.rotation.x = -Math.PI / 2; mh.position.y = .028; mh.userData.noCast = true; addW(mh, i % 2 ? 1.6 : -1.3, -PZ / 2 + 22 + i * 51); }
  const phone = new THREE.Group(); phone.add(put(inst('korean_public_payphone_01', 2.1), 0, 0, 0, -Math.PI / 2)); phone.position.y = .14; addW(phone, 5.6, -44); collide(phone, .4, .4);
  talk(phone, 'it is ringing. it is for you. it has always been for you.', 4);
}

// ───────────────────────── the natatorium ─────────────────────────
let water;
function buildNatatorium(bx, bz) {
  const g = new THREE.Group(), W = 44, D = 70, H = 11, DK = 1.2;
  GI.vols.push({ g, min: new THREE.Vector3(-22, 0, -35), max: new THREE.Vector3(22, 11, 35), n: [22, 8, 35] });
  const tile = M('long_white_tiles', { ts: 2.2, env: .28 }), blue = M('blue_floor_tiles_01', { ts: 2, env: .35 });
  const plaster = M('peeling_painted_wall', { ts: 3.2, env: .26 }), conc = M('concrete_pavement', { ts: 3 });
  const steel = M('rusty_painted_metal', { ts: 2, env: .5, metal: .5 });
  g.add(tbox(12, DK, D, tile, -16, DK / 2, 0)); g.add(tbox(12, DK, D, tile, 16, DK / 2, 0));
  g.add(tbox(20, DK, 10, tile, 0, DK / 2, 30)); g.add(tbox(20, DK, 10, tile, 0, DK / 2, -30));
  g.add(tplane(20, 50, blue, 0, .06, 0));
  [.95, .7, .45, .2].forEach((hh, i) => g.add(tbox(6, hh, 1, tile, 0, hh / 2, -24.5 + i)));
  [.9, .6, .3].forEach((hh, i) => g.add(tbox(1.2, hh, 9, conc, 22.9 + i * 1.2, hh / 2, 0)));
  const wins = []; for (let i = 0; i < 9; i++) wins.push({ c: -28 + 7 * i, w: 4, y0: 2.9, y1: 9.4 });
  wall(g, 'z', -21.7, -35, 35, 0, H, .6, plaster, wins, tile);
  wall(g, 'z', 21.7, -35, 35, 0, H, .6, plaster, wins.map(o => o.c === 0 ? { c: 0, w: 8, y0: 0, y1: 5.6 } : o), tile);
  wall(g, 'x', -34.7, -22, 22, 0, H, .6, plaster); wall(g, 'x', 34.7, -22, 22, 0, H, .6, plaster);
  for (const s of [-1, 1]) g.add(tbox(42.8, 2.9, .12, tile, 0, 1.45, s * 34.35));
  // window mullions
  for (const sx of [-21.7, 21.7]) for (const o of wins) { if (sx > 0 && o.c === 0) continue; g.add(tbox(.1, 6.5, .1, steel, sx, 6.15, o.c)); for (const y of [4.5, 6.2, 7.9]) g.add(tbox(.1, .1, 4, steel, sx, y, o.c)); }
  // roof with four skylights
  const roofM = M('damaged_plaster', { ts: 4, env: .2 });
  g.add(tbox(18, .5, D + 1, roofM, -13.2, H + .25, 0)); g.add(tbox(18, .5, D + 1, roofM, 13.2, H + .25, 0));
  for (const [z0, z1] of [[-35.5, -21.5], [-14.5, -9.5], [-2.5, 2.5], [9.5, 14.5], [21.5, 35.5]]) g.add(tbox(8.4, .5, z1 - z0, roofM, 0, H + .25, (z0 + z1) / 2));
  for (let z = -31.5; z <= 32; z += 7) { g.add(tbox(W - 1.4, .45, .28, steel, 0, H - .5, z)); g.add(tbox(.2, 1.1, .2, steel, -9, H - .2, z)); g.add(tbox(.2, 1.1, .2, steel, 9, H - .2, z)); }
  // ladders, lane ropes, starting blocks
  const chrome = flat(0xffffff, { rough: .12, metal: 1 });
  for (const [x, z] of [[-10, 12], [10, 12], [-10, -12], [10, -12]]) for (const dz of [-.3, .3]) {
    const t = mk(new THREE.TorusGeometry(.45, .035, 8, 20, Math.PI), chrome, x + Math.sign(x) * .25, DK + .45, z + dz); t.rotation.y = 0; g.add(t);
    g.add(cyl(.035, .035, 1.5, chrome, x - Math.sign(x) * .2, DK - .3, z + dz, 8));
  }
  const floatM = [flat(0xff5f8f, { rough: .4 }), flat(0xffffff, { rough: .4 })];
  for (const x of [-5, 0, 5]) for (let z = -24; z <= 24; z += .5) g.add(ball(.09, floatM[(z * 2 & 3) ? 1 : 0], x, .97, z, 6));
  for (let i = 0; i < 4; i++) g.add(tbox(.7, .5, .8, tile, -7.5 + i * 5, DK + .25, 25.6));
  // decades of damp
  const nk = () => grimeMat('streak', 0x2c2414, .8, .15), nb = () => grimeMat('blotch', 0x2a2012, .55, .15), nsp = () => grimeMat('splash', 0x2a2416, .75, .15);
  for (const sx of [-1, 1]) for (const o of wins) {
    const ry = sx < 0 ? Math.PI / 2 : -Math.PI / 2, x = sx * 21.37;
    if (!(sx > 0 && o.c === 0)) g.add(decal(5.2, 1.7, nk(), x, 2.05, o.c, ry));
    g.add(decal(6.6, 1.7, nk(), x, 10.15, o.c + 3.5, ry)); g.add(decal(3, 3.2, nsp(), x, 2.8, o.c + 3.5, ry));
  }
  for (const s of [-1, 1]) { const ry = s > 0 ? Math.PI : 0, z = s * 34.26;
    g.add(decal(42, 1.7, nsp(), 0, 2.05, z, ry)); for (const x of [-14, -3, 9, 17]) g.add(decal(7 + rnd() * 4, 5 + rnd() * 3, nk(), x, 8.4 - rnd(), s * 34.37, ry)); }
  for (let i = 0; i < 22; i++) { const onSide = rnd() < .7, x = onSide ? (rnd() < .5 ? -1 : 1) * (11.5 + rnd() * 9) : (rnd() - .5) * 18, z = onSide ? (rnd() - .5) * 66 : (rnd() < .5 ? -1 : 1) * (26.5 + rnd() * 7); g.add(fdecal(2 + rnd() * 4, 2 + rnd() * 4, nb(), x, DK + .012, z, rnd() * 3)); }
  for (let i = 0; i < 9; i++) g.add(fdecal(3 + rnd() * 5, 3 + rnd() * 5, nb(), (rnd() < .5 ? -1 : 1) * (5 + rnd() * 14), H - .012, (rnd() - .5) * 64, rnd() * 3, false));
  for (let i = 0; i < 10; i++) g.add(fdecal(3 + rnd() * 4, 3 + rnd() * 5, grimeMat('blotch', 0x10221c, .5, .2), (rnd() - .5) * 17, .075, (rnd() - .5) * 46, rnd() * 3));
  for (const [x, z] of [[-10, 12], [10, 12], [-10, -12], [10, -12]]) g.add(decal(1.2, 1.1, grimeMat('streak', 0x6a2c10, .7, .2), x - Math.sign(x) * .012, DK - .56, z, x < 0 ? Math.PI / 2 : -Math.PI / 2));
  // pipes, signs, bunting left up from the last gala
  for (const y of [9.5, 9.85]) { const p = cyl(.085, .085, 42.6, steel, 0, y, 34.1, 10); p.rotation.z = Math.PI / 2; g.add(p); }
  for (let x = -18; x <= 18; x += 6) g.add(tbox(.06, .7, .3, steel, x, 9.7, 34.22));
  const sign = (txt, x, y, z, ry, sw = 2.2) => { const m = mk(new THREE.PlaneGeometry(sw, sw * .375), signM(txt), x, y, z); m.rotation.y = ry; g.add(m); };
  sign('NO RUNNING', 21.36, 4.4, 10.5, -Math.PI / 2); sign('DEEP END  3.2 m', 0, 4.6, -34.2, 0, 3); sign('NO DIVING', -21.36, 4.4, -10.5, Math.PI / 2);
  sign('FREE SWIM  4:00 – 4:00', 21.36, 4.4, -10.5, -Math.PI / 2, 2.8); sign('SHALLOW  1.2 m', 0, 4.6, 34.2, Math.PI, 3);
  const flagM = [0xb04038, 0xd8c060, 0x3a6a90, 0xe8e0d0, 0x4a7a50].map(c => flat(c, { rough: .9, env: 1, x: { side: THREE.DoubleSide, emissive: c, emissiveIntensity: .22 } }));
  for (const bz2 of [-13, 11]) {
    const pts = []; for (let k = 0; k <= 30; k++) { const u = k / 30; pts.push(new THREE.Vector3(-21.3 + u * 42.6, 9 - Math.sin(u * Math.PI) * 2.1, bz2 + Math.sin(u * 9) * .15)); }
    g.add(mk(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts), 40, .012, 4), flat(0x2a2a2a)));
    for (let k = 1; k < 30; k++) { const a = pts[k], fg = new THREE.BufferGeometry(), sw2 = .24, tw = (rnd() - .5) * .25;
      fg.setAttribute('position', new THREE.Float32BufferAttribute([a.x - sw2, a.y, a.z, a.x + sw2, a.y, a.z, a.x + tw, a.y - .62, a.z + tw], 3));
      fg.setAttribute('normal', new THREE.Float32BufferAttribute([0, .3, 1, 0, .3, 1, 0, .3, 1], 3)); fg.setAttribute('uv', new THREE.Float32BufferAttribute([0, 1, 1, 1, .5, 0], 2));
      g.add(mk(fg, flagM[k % 5])); }
  }
  bake(g);
  g.add(put(inst('wall_clock', 1.1, 'h', .4), 0, 6.6, -34.3));
  for (const [x, z, r, sz] of [[-18.5, 24, .3, .5], [-18.9, 24.7, 1.2, .4], [-18.2, 25.2, 2, .36], [17.5, -27, .8, .5]]) g.add(put(inst('cardboard_box_01', sz, 'h', .4), x, DK, z, r));
  g.add(put(inst('dry_branches_medium_01', 1.6, 'max', .4), -18.5, DK, -1.5, .7)); g.add(put(inst('dry_branches_medium_01', 1.3, 'max', .4), -19, DK, 13, 2.1));
  for (const [x, z, sz] of [[-14, 5, 2.2], [15, -9, 1.6], [-13, -20, 2.8], [16, 14, 2], [3, 29, 2.4]]) { const p = new THREE.Mesh(new THREE.PlaneGeometry(sz, sz * 1.4), pudM); p.rotation.x = -Math.PI / 2; p.rotation.z = rnd() * 3; p.position.set(x, DK + .02, z); p.userData.noCast = true; g.add(p); }

  // light shafts through the skylights + drifting dust
  const shaftM = new THREE.MeshBasicMaterial({ color: 0xfff0d0, transparent: true, opacity: .034, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide, fog: false });
  for (const z of [-18, -6, 6, 18]) {
    for (const k of [1, .6, .3]) {
      const sg = new THREE.BoxGeometry(8 * k, H, 7 * k, 1, 1, 1); sg.translate(0, H / 2, 0);
      const p = sg.attributes.position;
      for (let i = 0; i < p.count; i++) { const dy = p.getY(i) - H; p.setX(i, p.getX(i) + dy * sunDir.x / sunDir.y); p.setZ(i, p.getZ(i) + dy * sunDir.z / sunDir.y); }
      const s = new THREE.Mesh(sg, shaftM); s.position.z = z; s.userData.keep = true; s.renderOrder = 5; g.add(s);
    }
  }
  // and through the windows on the sunny side
  { const xw = sunDir.x < 0 ? -21.4 : 21.4, P = [], quad = (a, b, c2, d2) => P.push(...a, ...b, ...c2, ...a, ...c2, ...d2);
    for (const o of wins) { if (xw > 0 && o.c === 0) continue;
      const A = [[xw, 2.9, o.c - 2], [xw, 2.9, o.c + 2], [xw, 9.4, o.c + 2], [xw, 9.4, o.c - 2]];
      const B = A.map(([x, y, z]) => { const L = (y - 1.25) / sunDir.y; return [x - sunDir.x * L, 1.25, z - sunDir.z * L]; });
      for (let i = 0; i < 4; i++) quad(A[i], A[(i + 1) % 4], B[(i + 1) % 4], B[i]); }
    const wg = new THREE.BufferGeometry(); wg.setAttribute('position', new THREE.Float32BufferAttribute(P, 3));
    const ws = new THREE.Mesh(wg, shaftM); ws.userData.keep = true; ws.renderOrder = 5; ws.frustumCulled = false; g.add(ws); }
  const dn = 500, dp = new Float32Array(dn * 3); for (let i = 0; i < dn; i++) { dp[i * 3] = (Math.random() - .5) * 40; dp[i * 3 + 1] = 1 + Math.random() * 9; dp[i * 3 + 2] = (Math.random() - .5) * 66; }
  const dg = new THREE.BufferGeometry(); dg.setAttribute('position', new THREE.BufferAttribute(dp, 3));
  const dust = new THREE.Points(dg, new THREE.PointsMaterial({ color: 0xfff4dc, size: .05, transparent: true, opacity: .7, depthWrite: false, blending: THREE.AdditiveBlending }));
  g.add(dust); updaters.push(t => { dust.position.y = Math.sin(t * .15) * .4; dust.rotation.y = Math.sin(t * .05) * .02; });

  water = new Water(new THREE.PlaneGeometry(20, 50), {
    textureWidth: 512, textureHeight: 512, waterNormals: T('waternormals'), sunDirection: sunDir.clone(), sunColor: 0xfff0dc,
    waterColor: 0x1f8f9c, distortionScale: .7, fog: true, alpha: .82,
  });
  water.material.transparent = true; water.material.uniforms.size.value = 3.2;
  water.rotation.x = -Math.PI / 2; water.position.y = .95; water.userData.keep = true; g.add(water);

  // things left by the pool
  g.add(put(inst('WetFloorSign_01', .65, 'h', .5), -13.5, DK, -22, .4));
  for (const [x, z, r] of [[-17, 8, 1.2], [-17.4, 9.4, 1.5], [-16.8, -14, 2], [15, -22, -2.2], [17, 20, -1.6]]) g.add(put(inst('plastic_monobloc_chair_01', .88, 'h', .5), x, DK, z, r));
  g.add(put(inst('potted_plant_01', 1.5, 'h', .5), 18.5, DK, -5.5)); g.add(put(inst('painted_wooden_bench', .95, 'h', .5), -19.5, DK, -4, Math.PI / 2));
  const ducks = [];
  for (const [x, z, s] of [[2, 6, .5], [-4, -8, .5], [6, -15, .5], [-1, 17, .5], [-3, 2, 4.2]]) { const dk = put(inst('rubber_duck_toy', s, 'h', .7), x, .9, z, rnd() * 6); g.add(dk); ducks.push(dk); }
  updaters.push(t => ducks.forEach((dk, i) => { dk.position.y = .88 + Math.sin(t * 1.1 + i * 2) * .04; dk.rotation.y += .0015 * (i % 2 ? 1 : -1); dk.rotation.z = Math.sin(t * .9 + i) * .05; }));

  addW(g, bx, bz);
  zone(g, -22, 22, -35, 35, DK); zone(g, -10, 10, -25, 25, .06); zone(g, -3, 3, -25, -21, DK, .06, 'z'); zone(g, 22, 26.6, -4.5, 4.5, DK, 0, 'x');
  const mark = new THREE.Object3D(); mark.position.set(0, 1, 0); g.add(mark); talk(mark, 'the water is exactly as warm as you are.', 9);
  talk(ducks[4], 'it has seen every one of your swimming lessons.', 5);
  grassRects.push(new THREE.Vector4(bx + 1.5, bz, 25.5, 36), new THREE.Vector4((bx + 22 - 6) / 2, bz, (-6 - (bx + 22)) / 2, 1.3));
  const path = tplane(-6 - (bx + 25.5), 2.2, M('concrete_pavement', { ts: 3, offset: 2 }), 0, .04, 0); addW(path, (bx + 25.5 - 6) / 2, bz);
}

// ───────────────────────── corridor b ─────────────────────────
function buildCorridor(bx, bz) {
  const g = new THREE.Group(), H = 3, E = .1;
  GI.vols.push({ g, min: new THREE.Vector3(-34, 0, -6), max: new THREE.Vector3(34, 3.2, 6), n: [68, 4, 15] });
  const wallM = M('decrepit_wallpaper', { ts: 2.4, env: E, color: 0xf0dca0 }), carpet = M('dirty_carpet', { ts: 2.4, env: E, color: 0xffc8c0 });
  const ceil = M('white_rough_plaster', { ts: 3, env: E }), trim = M('white_planks_clean', { ts: 1.6, env: E }), pine = M('rough_pine_door', { ts: 2.3, env: E, color: 0xe8c8a0 });
  g.add(tplane(54, 4, carpet, -6, .04, 0)); g.add(tplane(12, 10, carpet, 27, .04, 0));
  g.add(tbox(54.6, .4, 4.6, ceil, -6, H + .2, 0)); g.add(tbox(12.6, .4, 10.6, ceil, 27, H + .2, 0));
  wall(g, 'x', -2.15, -33, 21, 0, H, .3, wallM); wall(g, 'x', 2.15, -33, 21, 0, H, .3, wallM);
  wall(g, 'z', -33.15, -2.3, 2.3, 0, H, .3, wallM, [{ c: 0, w: 1.5, y0: 0, y1: 2.3 }]);
  wall(g, 'z', 21, -5.3, -2, 0, H, .3, wallM); wall(g, 'z', 21, 2, 5.3, 0, H, .3, wallM);
  wall(g, 'x', -5.15, 21, 33.3, 0, H, .3, wallM); wall(g, 'x', 5.15, 21, 33.3, 0, H, .3, wallM); wall(g, 'z', 33.15, -5.3, 5.3, 0, H, .3, wallM);
  for (const s of [-1, 1]) { g.add(tbox(54, .14, .04, trim, -6, .1, s * 1.98)); g.add(tbox(54, .06, .05, trim, -6, 1.0, s * 1.98)); }
  const nums = ['204', '204', '117', '204', '∞', '203½', '204', '000', '204', 'HOME', '204', '205', '204', '204', '4', '204', '204', '204'];
  for (let i = 0; i < 9; i++) for (const s of [-1, 1]) {
    const x = -30 + i * 6 + (s > 0 ? 3 : 0); if (x > 19) continue;
    g.add(tbox(1.25, 2.3, .06, trim, x, 1.15, s * 1.985)); g.add(tbox(1.02, 2.15, .08, pine, x, 1.1, s * 1.97)); g.add(ball(.045, brass, x + .38, 1.05, s * 1.9, 8));
    const label = nums[(i * 2 + (s > 0 ? 1 : 0)) % nums.length];
    const plate = new THREE.Mesh(new THREE.PlaneGeometry(.3, .13), new THREE.MeshStandardMaterial({ envMapIntensity: E, roughness: .4, map: canvasTex(128, 56, (c) => { c.fillStyle = '#d8c08a'; c.fillRect(0, 0, 128, 56); c.fillStyle = '#3a2a1a'; c.font = 'bold 34px Georgia'; c.textAlign = 'center'; c.fillText(label, 64, 40); }) }));
    plate.position.set(x, 1.75, s * 1.92); plate.rotation.y = s > 0 ? Math.PI : 0; g.add(plate);
    g.add(tbox(.12, .2, .1, glowM(0xffd9a0, 3), x - 1.5, 1.9, s * 1.95));
  }
  const panel = glowM(0xfff6dc, 4);
  for (let i = 0; i < 9; i++) if (i !== 6) g.add(tbox(1.3, .04, .5, panel, -30 + i * 6, H - .01, 0));
  for (const [x, z] of [[24, -2.5], [24, 2.5], [30, -2.5], [30, 2.5]]) g.add(tbox(1.1, .04, .5, panel, x, H - .01, z));
  // stains: carpet, ceiling, scuffed skirting
  for (let i = 0; i < 16; i++) g.add(fdecal(1 + rnd() * 2, 1 + rnd() * 2.2, grimeMat('blotch', 0x120c08, .55, E), i < 12 ? -32 + rnd() * 52 : 22 + rnd() * 10, .05, i < 12 ? (rnd() - .5) * 3 : (rnd() - .5) * 8, rnd() * 3));
  for (let i = 0; i < 10; i++) g.add(fdecal(1.2 + rnd() * 2.2, 1.2 + rnd() * 2, grimeMat('blotch', 0x5a4018, .6, E), i < 7 ? -32 + rnd() * 52 : 22 + rnd() * 10, H - .008, i < 7 ? (rnd() - .5) * 3 : (rnd() - .5) * 8, rnd() * 3, false));
  for (const s2 of [-1, 1]) { g.add(decal(54, .8, grimeMat('splash', 0x20180e, .6, E), -6, .45, s2 * 1.955, s2 > 0 ? Math.PI : 0)); for (let i = 0; i < 6; i++) g.add(decal(2 + rnd() * 2, 1.4, grimeMat('streak', 0x4a3414, .55, E), -30 + rnd() * 48, H - .7, s2 * 1.99, s2 > 0 ? Math.PI : 0)); }
  g.add(tbox(.55, .22, .06, glowM(0x38e070, 3), 20.4, 2.72, 0)); g.add(tbox(.04, .12, .04, flat(0x222222), 20.4, 2.9, 0));
  for (const x of [-24, -12, 0, 12]) g.add(tbox(.6, .03, .6, flat(0x1a1a1a, { rough: .6, env: E }), x, H - .005, 1.2));
  bake(g);
  g.add(put(inst('cardboard_box_01', .45, 'h', .25), -19, 0, 1.45, .4)); g.add(put(inst('cardboard_box_01', .36, 'h', .25), -18.6, .45, 1.5, 1.1)); g.add(put(inst('wall_clock', .45, 'h', .25), 27, 2.1, 4.96, Math.PI));
  const fl = new THREE.Mesh(new THREE.BoxGeometry(1.3, .04, .5), glowM(0xfff6dc, 4)); fl.position.set(6, H - .01, 0); fl.userData.noCast = true; g.add(fl);
  const lights = [];
  for (const x of [-27, -15, -3, 9, 27]) { const l = new THREE.PointLight(0xfff0c8, 11, 16, 1.6); l.position.set(x, 2.1, 0); g.add(l); lights.push(l); }
  updaters.push(t => { const on = Math.sin(t * 31) + Math.sin(t * 7.3) > -1.1; fl.visible = on; lights[3].intensity = on ? 11 : 2; });
  // the lounge at the end
  const E2 = .25;
  const rug = tplane(4.2, 3, M('fabric_pattern_07', { ts: 1.4, env: E, color: 0xffc0d0, offset: 2 }), 27, .06, 0); g.add(rug);
  g.add(put(inst('Sofa_01', 1.9, 'max', E2), 27, 0, 3.6, Math.PI)); g.add(put(inst('ArmChair_01', 1.05, 'h', E2), 23.6, 0, 1.2, Math.PI / 2 + .3));
  g.add(put(inst('side_table_01', .55, 'h', E2), 27, 0, -3.9));
  const tv = put(inst('Television_01', .5, 'h', E2), 27, .55, -3.9); g.add(tv);
  const scr = new THREE.Mesh(new THREE.PlaneGeometry(.36, .29), new THREE.MeshBasicMaterial({ map: tvTex, toneMapped: false })); scr.position.set(-.05, .26, .245); tv.add(scr);
  const tvl = new THREE.PointLight(0xa8c8ff, 3, 8, 1.6); tvl.position.set(27, 1, -3); g.add(tvl); updaters.push(t => { tvl.intensity = 2.5 + Math.sin(t * 23) * .8 + Math.sin(t * 5.1) * .6; });
  g.add(put(inst('vintage_grandfather_clock_01', 2.3, 'h', E2), 32.3, 0, 3.4, -Math.PI / 2)); g.add(put(inst('potted_plant_01', 1.4, 'h', E2), 31.8, 0, -4));
  g.add(put(inst('SchoolChair_01', .95, 'h', E2), -8, 0, -1.3, .6));
  addW(g, bx, bz);
  talk(tv, 'PLEASE STAND BY. your childhood is buffering.', 4.5);
  const chair = new THREE.Object3D(); chair.position.set(-8, 1, -1.3); g.add(chair); talk(chair, 'this hallway was shorter yesterday.', 4);
  const clock = new THREE.Object3D(); clock.position.set(32, 1, 3.4); g.add(clock); talk(clock, 'it is four o\'clock. it was four o\'clock.', 3);
  makeDoor(bx + 30.5, bz, 0xb86fd6, true);
  grassRects.push(new THREE.Vector4(bx, bz, 34, 5.8), new THREE.Vector4((6 + bx - 33) / 2, bz, (bx - 33 - 6) / 2, 1.2));
  const path = tplane(bx - 33.4 - 6, 2, M('concrete_pavement', { ts: 3, offset: 2 }), 0, .04, 0); addW(path, (6 + bx - 33.4) / 2, bz);
}

// tv static, shared by every screen
const tvC = document.createElement('canvas'); tvC.width = 64; tvC.height = 48; const tvG = tvC.getContext('2d');
const tvTex = new THREE.CanvasTexture(tvC); tvTex.colorSpace = THREE.SRGBColorSpace; tvTex.magFilter = THREE.NearestFilter;
let tvT = 0;
updaters.push((t, dt) => {
  if ((tvT += dt) < .08) return; tvT = 0;
  const id = tvG.createImageData(64, 48);
  for (let i = 0; i < id.data.length; i += 4) { const v = 110 + Math.random() * 145; id.data[i] = v; id.data[i + 1] = v * .92; id.data[i + 2] = v; id.data[i + 3] = 255; }
  tvG.putImageData(id, 0, 0);
  tvG.fillStyle = '#201040'; tvG.fillRect(18, 14, 6, 10); tvG.fillRect(40, 14, 6, 10); tvG.fillRect(20, 32, 24, 4);
  tvTex.needsUpdate = true;
});

// ───────────────────────── smaller places ─────────────────────────
function buildBedroom(bx, bz) {
  const g = new THREE.Group();
  g.add(tbox(6.6, .1, 5.3, M('worn_planks', { ts: 1.4 }), 0, 0, 0));
  g.add(tplane(5.2, 3.9, M('fabric_pattern_07', { ts: 1.6, offset: 2 }), 0, .062, 0));
  for (let i = 0; i < 7; i++) g.add(fdecal(1 + rnd() * 1.6, 1 + rnd() * 1.4, grimeMat('blotch', 0x1c140e, .55), (rnd() - .5) * 5.4, .07, (rnd() - .5) * 4.2, rnd() * 3));
  // what is left of the walls: a brick stub, lengths of skirting, a strip of wallpaper that would not come down
  const brick = M('painted_brick', { ts: 1.6 }), sk = M('white_planks_clean', { ts: 1.6 }), paper = M('decrepit_wallpaper', { ts: 2 });
  g.add(tbox(3, .5, .22, brick, -1.7, .3, -2.54)); g.add(tbox(.9, .32, .22, brick, .25, .21, -2.54)); g.add(tbox(.22, .42, 1.6, brick, -3.19, .26, -1.85));
  g.add(tbox(.5, 2.5, .2, brick, -3.0, 1.3, -2.54)); g.add(tbox(.6, 2.1, .03, paper, -3.0, 1.3, -2.425));
  g.add(decal(3, .5, grimeMat('splash', 0x26301a, .8), -1.7, .3, -2.425)); g.add(decal(.6, 1.4, grimeMat('streak', 0x2a2218, .7), -3.0, 1.8, -2.405));
  g.add(tbox(1.8, .12, .03, sk, 2.2, .11, -2.63)); g.add(tbox(.03, .12, 2.2, sk, 3.28, .11, 1.4)); g.add(tbox(1.4, .12, .03, sk, -1.2, .11, 2.63));
  g.add(put(inst('GothicBed_01', 2.2, 'max'), 0, 0, -.6)); g.add(put(inst('side_table_01', .6), 1.5, 0, -1.3));
  g.add(put(inst('vintage_grandfather_clock_01', 2.3), -2.6, 0, -1.6, .3)); g.add(put(inst('ornate_mirror_01', 1.9), 2.9, 0, .8, -1.1));
  g.add(put(inst('ArmChair_01', 1.05), -2.2, 0, 1.6, 2.3));
  const lamp = new THREE.Mesh(new THREE.SphereGeometry(.13, 12, 8), glowM(0xffd9a0, 6)); lamp.position.set(1.5, .78, -1.3); lamp.userData.noCast = true; g.add(lamp);
  const fan = inst('ceiling_fan', 1.6, 'max'); fan.position.set(0, 3.4, 0); g.add(fan); updaters.push((t, dt) => { fan.rotation.y += dt * 1.6; });
  // a window with nothing to hang on
  const wn = new THREE.Group(), trim = M('white_planks_clean', { ts: 1.6 });
  wn.add(tbox(1.6, .1, .12, trim, 0, .85, 0), tbox(1.6, .1, .12, trim, 0, -.85, 0), tbox(.1, 1.7, .12, trim, -.8, 0, 0), tbox(.1, 1.7, .12, trim, .8, 0, 0), tbox(.05, 1.7, .08, trim, 0, 0, 0), tbox(1.6, .05, .08, trim, 0, 0, 0));
  wn.position.set(-.4, 2.3, -3); g.add(wn); updaters.push(t => { wn.position.y = 2.3 + Math.sin(t * .6) * .12; wn.rotation.y = Math.sin(t * .25) * .15; });
  g.add(put(inst('cardboard_box_01', .45, 'h'), 2.5, .05, -1.9, .3)); g.add(put(inst('cardboard_box_01', .34, 'h'), 2.45, .5, -1.85, 1)); g.add(put(inst('wall_clock', .4, 'h'), -1.2, .07, 2.2, 0));
  g.add(put(inst('dry_branches_medium_01', 1.1, 'max'), -2.6, .05, .3, 2)); g.add(put(scatter('grass_medium_02', 10, 6.8, .5, .45), 0, 0, 2.9)); g.add(put(scatter('fern_02', 3, 1.5, .5, .5), -3.6, 0, -.6));
  addW(g, bx, bz); collide(g, 1, 1.2, 0, -.6, 1.2); collide(g, 1.6, .2, -1.7, -2.54, .6); collide(g, .3, .2, -3.0, -2.54);
  const m = new THREE.Object3D(); m.position.set(0, 1, 0); g.add(m); talk(m, 'we kept your room the same. we could not keep the walls.', 5);
  makeDoor(bx + 5.5, bz + 2.5, 0xff6fa8);
}
function buildPlayground(bx, bz) {
  const g = new THREE.Group(), m = flat(0xc86880, { rough: .6, metal: .35 }), m2 = flat(0x6a98c0, { rough: .6, metal: .35 }), y = flat(0xd8c890, { rough: .7 });
  g.add(tplane(17, 12, M('concrete_pavement', { ts: 2.4, offset: 2, color: 0xb07264 }), 2, .05, 0));
  const edge = M('concrete_pavement', { ts: 2 });
  g.add(tbox(17.3, .12, .16, edge, 2, .06, 6.05)); g.add(tbox(17.3, .12, .16, edge, 2, .06, -6.05)); g.add(tbox(.16, .12, 12, edge, -6.57, .06, 0)); g.add(tbox(.16, .12, 12, edge, 10.57, .06, 0));
  const hop = new THREE.MeshStandardMaterial({ transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -3, polygonOffsetUnits: -3, roughness: 1, map: canvasTex(128, 512, (c) => { c.clearRect(0, 0, 128, 512); c.strokeStyle = 'rgba(240,235,220,.75)'; c.fillStyle = 'rgba(240,235,220,.75)'; c.lineWidth = 5; c.font = 'bold 34px Helvetica, Arial'; c.textAlign = 'center'; c.textBaseline = 'middle'; for (let i = 0; i < 8; i++) { c.strokeRect(24, 8 + i * 62, 80, 58); c.fillText(i === 0 ? '∞' : String(9 - i), 64, 38 + i * 62); } c.globalCompositeOperation = 'destination-out'; for (let i = 0; i < 900; i++) { c.fillStyle = `rgba(0,0,0,${rnd() * .7})`; c.fillRect(rnd() * 128, rnd() * 512, 2 + rnd() * 7, 2 + rnd() * 5); } }) });
  hop.userData.ts = 1; hop.userData.noShadow = true; g.add(fdecal(1.1, 4.4, hop, 3.6, .064, -3.2, .25));
  for (const [x, z, sz] of [[-1, .3, 1.5], [1, .2, 1.3], [5.5, 3.6, 2]]) { const p = new THREE.Mesh(new THREE.PlaneGeometry(sz, sz * .7), pudM); p.rotation.x = -Math.PI / 2; p.position.set(x, .066, z); p.userData.noCast = true; g.add(p); }
  for (let i = 0; i < 14; i++) g.add(fdecal(2 + rnd() * 4, 2 + rnd() * 4, grimeMat('blotch', 0x30241c, .6, .5), 2 + (rnd() - .5) * 15, .06, (rnd() - .5) * 10, rnd() * 3));
  g.add(fdecal(3, 2, grimeMat('blotch', 0x6a5a44, .7, .5), .2, .062, .6)); g.add(fdecal(3, 2, grimeMat('blotch', 0x6a5a44, .7, .5), 3.2, .062, .6));
  for (const x of [-2.4, 2.4]) { const a = cyl(.06, .06, 3.7, m, x, 1.7, .72, 10); a.rotation.x = -.4; const b = cyl(.06, .06, 3.7, m, x, 1.7, -.72, 10); b.rotation.x = .4; g.add(a, b); }
  const bar = cyl(.06, .06, 5, m, 0, 3.38, 0, 10); bar.rotation.z = Math.PI / 2; g.add(bar);
  // slide
  g.add(tbox(1.2, .1, 1.2, y, 7, 2.2, -2)); for (const [a, b] of [[-.55, -.55], [.55, -.55], [-.55, .55], [.55, .55]]) g.add(cyl(.05, .05, 2.2, m2, 7 + a, 1.1, -2 + b, 8));
  const sl = tbox(1, .06, 4.6, flat(0xe8f4ff, { rough: .1, metal: .9 }), 7, 1.15, 1); sl.rotation.x = .5; g.add(sl);
  for (let i = 0; i < 6; i++) g.add(tbox(.8, .05, .08, m2, 7, .35 + i * .33, -2.75 - (5 - i) * .08));
  bake(g);
  [-1, 1].forEach((x, i) => {
    const sw = new THREE.Group(); sw.position.set(x, 3.38, 0);
    const c1 = new THREE.Mesh(new THREE.CylinderGeometry(.012, .012, 2.6, 6), flat(0xdddddd, { metal: 1, rough: .3 })); c1.position.set(-.3, -1.3, 0); const c2 = c1.clone(); c2.position.x = .3;
    const seat = new THREE.Mesh(new THREE.BoxGeometry(.8, .05, .3), m2); seat.position.y = -2.6; sw.add(c1, c2, seat);
    g.add(sw); updaters.push(t => { sw.rotation.x = Math.sin(t * 1.5 + i * 2.2) * (i ? .6 : .18); });
  });
  const mg = new THREE.Group(); mg.position.set(-6.5, 0, 1.5);
  const disc = new THREE.Mesh(new THREE.CylinderGeometry(1.9, 1.9, .14, 28), y); disc.position.y = .42; mg.add(disc);
  const post = new THREE.Mesh(new THREE.CylinderGeometry(.07, .07, 1.3, 10), m2); post.position.y = .95; mg.add(post);
  for (let i = 0; i < 3; i++) { const hs = inst('horse_statue_01', 1.15); const a = i * Math.PI * 2 / 3; hs.position.set(Math.cos(a) * 1.25, .49, Math.sin(a) * 1.25); hs.rotation.y = -a; mg.add(hs); }
  g.add(mg); updaters.push((t, dt) => { mg.rotation.y += dt * .45; });
  g.add(put(inst('painted_wooden_bench', .95), 2, 0, -5.2));
  for (const z of [6.3, -6.3]) g.add(put(scatter('grass_medium_02', 16, 17, .5, .45), 2, 0, z)); g.add(put(scatter('fern_02', 3, 2, .5, .5), -6.9, 0, -4));
  addW(g, bx, bz); collide(g, .3, .9, -2.4, 0); collide(g, .3, .9, 2.4, 0); collide(g, .7, .7, 7, -2); collide(g, 1.9, 1.9, -6.5, 1.5, 1.2);
  const mm = new THREE.Object3D(); mm.position.set(0, 1, 0); g.add(mm); talk(mm, 'the swings were still warm.', 5);
  grassRects.push(new THREE.Vector4(bx + 2, bz, 8.5, 6));
  makeDoor(bx - 9, bz - 5, 0xfff1a8);
}
function buildStairs(bx, bz) {
  const g = new THREE.Group(), N = 30, SD = .7, SH = .34, mat = M('terrazzo_tiles', { ts: 2 });
  for (let i = 0; i < N; i++) g.add(tbox(SD, (i + 1) * SH, 3, mat, i * SD + SD / 2, (i + 1) * SH / 2, 0));
  g.add(tbox(3.4, .3, 3, mat, N * SD + 1.7, N * SH - .15, 0));
  const nose = flat(0x3a3a3c, { rough: .5, metal: .7 }), rail = flat(0x5a5048, { rough: .6, metal: .6 });
  for (let i = 0; i < N; i++) {
    g.add(tbox(.05, .012, 3, nose, i * SD + .03, (i + 1) * SH + .006, 0));
    if (rnd() < .75) g.add(decal(3, SH, grimeMat('streak', 0x2a2218, .7), i * SD - .008, (i + .5) * SH, 0, -Math.PI / 2));
    if (rnd() < .6) g.add(fdecal(.66, 1.2 + rnd() * 1.6, grimeMat('blotch', 0x241c14, .55), i * SD + SD / 2, (i + 1) * SH + .008, (rnd() - .5) * 1.2, 0));
    if (i % 3 === 0 && i < 20) g.add(cyl(.022, .022, .95, rail, i * SD + SD / 2, (i + 1) * SH + .47, 1.42, 6));   // the handrail gives up two thirds of the way
  }
  const rl = cyl(.028, .028, Math.hypot(19 * SD, 19 * SH), rail, 9.5 * SD + SD / 2, 10.5 * SH + .95, 1.42, 8); rl.rotation.z = Math.atan2(SH, SD) - Math.PI / 2; g.add(rl);
  for (const sz of [-1, 1]) { g.add(decal(N * SD - 2.5, 1.3, grimeMat('splash', 0x26301a, .8), N * SD / 2 + 1.25, .65, sz * 1.512, sz > 0 ? 0 : Math.PI));
    for (let i = 5; i < N; i += 2) g.add(decal(1.4, Math.min(2.6, i * SH), grimeMat('streak', 0x2a2218, .6), i * SD + .7, (i + 1) * SH - Math.min(2.6, i * SH) / 2 - SH, sz * 1.513, sz > 0 ? 0 : Math.PI)); }
  g.add(fdecal(2.4, 2, grimeMat('blotch', 0x201810, .6), N * SD + 1.6, N * SH + .008, 0));
  bake(g);
  g.add(put(scatter('grass_medium_02', 14, 22, .7, .5), N * SD / 2, 0, 1.75)); g.add(put(scatter('grass_medium_02', 14, 22, .7, .5), N * SD / 2, 0, -1.75));
  g.add(put(scatter('fern_02', 4, 5, .5, .55), 3, 0, 1.8)); g.add(put(scatter('fern_02', 3, 2.4, .4, .5), -.3, 0, 0));
  g.add(put(inst('dry_branches_medium_01', 1.3, 'max'), N * SD + 1, N * SH, -.8, 1.3)); g.add(put(inst('cardboard_box_01', .4, 'h'), N * SD + 2.9, N * SH, -1, .5));
  addW(g, bx, bz);
  zone(g, 0, N * SD, -1.5, 1.5, 0, N * SH, 'x'); zone(g, N * SD, N * SD + 3.4, -1.5, 1.5, N * SH);
  const top = new THREE.Object3D(); top.position.set(N * SD + 1.5, N * SH + 1, 0); g.add(top); talk(top, 'there used to be a second floor to the sky.', 3.5);
  const chair = put(inst('plastic_monobloc_chair_01', .88), N * SD + 2.4, N * SH, .4, -1.2); g.add(chair);
}

// ───────────────────────── odd characters ─────────────────────────
let rabbit, cat, whale;
function buildCharacters() {
  // watchers: very tall, very still
  [[-8.6, -22, 'it has been afternoon here for a very long time.'], [8.8, 46, 'we kept your room the same.'], [-27, 70, 'have you tried the door? not that one.'],
   [52, -8, 'you left the light on. thank you.'], [-58, -60, 'do not drink it. do not not drink it.'], [118, 14, 'i am waiting for the bus. there is no bus.'],
   [-8.6, 104, 'wave back.'], [26, -92, 'you are almost where you were.']].forEach(([x, z, line], i) => {
    const g = new THREE.Group(), h = 3.6 + (i % 3) * 1.2;
    const body = new THREE.Mesh(new THREE.CylinderGeometry(.09, .27, h, 16), lacquer); body.position.y = h / 2; g.add(body);
    for (const s of [-.3, .3]) { const arm = new THREE.Mesh(new THREE.CylinderGeometry(.03, .04, h * .58, 8), lacquer); arm.position.set(s, h * .62, 0); g.add(arm); }
    const e = eyeball(.55, pick([0x6fc4ff, 0xff8fc8, 0x9fe08a])); e.position.y = h + .45; g.add(e); lookers.push(e);
    addW(g, x, z); collide(g, .3, .3); talk(g, line);
  });
  // balloons that are pleased with you
  const faceTex = canvasTex(128, 128, (g) => {
    g.fillStyle = '#2a1040'; g.beginPath(); g.ellipse(44, 50, 7, 13, 0, 0, 7); g.fill(); g.beginPath(); g.ellipse(84, 50, 7, 13, 0, 0, 7); g.fill();
    g.strokeStyle = '#2a1040'; g.lineWidth = 7; g.lineCap = 'round'; g.beginPath(); g.arc(64, 60, 38, .35, Math.PI - .35); g.stroke();
  });
  const balloonM = new THREE.MeshPhysicalMaterial({ color: 0xffd83a, roughness: .12, clearcoat: 1 });
  [[2.5, 26], [-60, 12], [84, -34], [-22, -74], [30, 84], [-3, -58]].forEach(([x, z], i) => {
    const g = new THREE.Group(), r = .7 + (i % 2) * .5, head = new THREE.Group();
    head.add(new THREE.Mesh(new THREE.SphereGeometry(r, 28, 20), balloonM));
    const f = new THREE.Mesh(new THREE.PlaneGeometry(r * 1.5, r * 1.5), new THREE.MeshBasicMaterial({ map: faceTex, transparent: true })); f.position.z = r * .93; f.userData.noCast = true; head.add(f);
    const str = new THREE.Mesh(new THREE.CylinderGeometry(.008, .008, 3, 4), flat(0xffffff)); str.position.y = -r - 1.5; head.add(str);
    g.add(head); addW(g, x, z); lookers.push(head);
    updaters.push(t => { head.position.y = 3.4 + (i % 3) + Math.sin(t * .8 + i) * .5; });
    talk(head, pick(['you are doing great :)', 'everyone is so proud of you :)', 'do you remember us :)']), 7);
  });
  // tv-heads in their good suits
  [[7.3, -6, 0x9fc8f0], [-46, 28, 0xf0a8c8], [78, 14, 0xf0e090], [-7.4, 88, 0xc0a8f0]].forEach(([x, z, col]) => {
    const g = new THREE.Group(), suit = M('fabric_pattern_07', { ts: .8, color: col }), dark = flat(0x2a2040, { rough: .8 });
    g.add(tbox(.62, 1.0, .34, suit, 0, 1.33, 0)); g.add(tbox(.2, .84, .22, dark, -.16, .42, 0)); g.add(tbox(.2, .84, .22, dark, .16, .42, 0));
    g.add(tbox(.15, .9, .18, suit, -.4, 1.36, 0)); g.add(tbox(.15, .9, .18, suit, .4, 1.36, 0)); g.add(tbox(.12, .1, .12, flat(0xf0d0c0), 0, 1.87, 0));
    const tv = inst('Television_01', .5); tv.position.y = 1.9; g.add(tv);
    const scr = new THREE.Mesh(new THREE.PlaneGeometry(.36, .29), new THREE.MeshBasicMaterial({ map: tvTex, toneMapped: false })); scr.position.set(-.05, .26, .245); scr.userData.noCast = true; tv.add(scr);
    addW(g, x, z); collide(g, .35, .35);
    updaters.push(() => { g.rotation.y = Math.atan2(player.x - g.position.x, player.z - g.position.z); });
    talk(g, 'PLEASE STAND BY. your childhood is buffering.', 5);
  });
  // the neighbours
  [[-9.5, 10, 1.3], [9.5, -38, 1.3], [-9.5, -86, 1.3], [44, 62, 7]].forEach(([x, z, s], i) => {
    const g = new THREE.Group(), b = inst('marble_bust_01', s); g.add(b); addW(g, x, z); if (s < 3) collide(g, .3, .3);
    updaters.push(t => { b.position.y = s < 3 ? 1 + Math.sin(t * .7 + i) * .15 : -1.5; g.rotation.y += (Math.atan2(player.x - g.position.x, player.z - g.position.z) - g.rotation.y) * .01; });
    talk(g, s < 3 ? pick(['lovely afternoon. lovely afternoon. lovely afternoon.', 'we don\'t get many of you any more.']) : 'it is listening to the ground.', s < 3 ? 5 : 9);
  });
  // houses that got up and left
  [[0, 64, 0, -3], [-120, -24, 2.3, 0], [44, 30, -1.7, 0]].forEach(([x, z, vx, vz], i) => {
    const g = new THREE.Group(), H = 9.5;
    const c = makeCottage(false); c.scale.setScalar(.36); c.position.y = H; g.add(c);
    const legs = [];
    for (const [a, b] of [[-1.1, -.9], [1.1, -.9], [-1.1, .9], [1.1, .9]]) {
      const hip = new THREE.Group(); hip.position.set(a, H + .1, b);
      const l = new THREE.Mesh(new THREE.CylinderGeometry(.04, .05, H, 8), lacquer); l.position.y = -H / 2; hip.add(l);
      const f = new THREE.Mesh(new THREE.SphereGeometry(.14, 10, 8), lacquer); f.position.y = -H; hip.add(f);
      g.add(hip); legs.push(hip);
    }
    if (!vz) g.rotation.y = Math.PI / 2;
    addW(g, x, z);
    updaters.push((t, dt) => {
      g.userData.base.x += vx * dt; g.userData.base.z += vz * dt;
      g.visible = !(tape && Math.hypot(g.position.x - player.x, g.position.z - player.z) < 22);   // keep the lens clear during a tape
      legs.forEach((l, k) => { l.rotation.x = Math.sin(t * 2.2 + (k % 3 ? 0 : Math.PI) + i) * .22; });
      c.position.y = H + Math.abs(Math.sin(t * 2.2 + i)) * .16;
    });
    talk(g, '(it does not notice you.)', 9);
  });
  // eye flowers
  [[58, 4], [-9, 52], [70, -52], [22, -34], [-60, 44], [9.2, -70]].forEach(([x, z]) => {
    const g = new THREE.Group(), stem = flat(0x3fbf5a, { rough: .8 });
    for (let i = 0; i < 7; i++) {
      const h = .6 + rnd() * 1.4, a = rnd() * 7, r = .2 + rnd() * 1.1, sx = Math.cos(a) * r, sz = Math.sin(a) * r;
      const st = new THREE.Mesh(new THREE.CylinderGeometry(.02, .03, h, 6), stem); st.position.set(sx, h / 2, sz); g.add(st);
      const e = eyeball(.15 + rnd() * .1, pick([0x6fc4ff, 0xff8fc8, 0xffd060])); e.position.set(sx, h + .1, sz); g.add(e); lookers.push(e);
    }
    addW(g, x, z); talk(g, 'blink. blink.', 3.5);
  });
  // the rabbit: you will not reach it
  rabbit = new THREE.Group();
  const fur = flat(0xffffff, { rough: 1 });
  const body = new THREE.Mesh(new THREE.CapsuleGeometry(.42, 1, 8, 16), fur); body.position.y = .95; rabbit.add(body);
  const hd = new THREE.Mesh(new THREE.SphereGeometry(.4, 20, 14), fur); hd.position.y = 2; rabbit.add(hd);
  for (const x of [-.17, .17]) {
    const e = new THREE.Mesh(new THREE.CapsuleGeometry(.09, .9, 4, 10), fur); e.position.set(x, 2.8, 0); e.rotation.z = -x; rabbit.add(e);
    const p = new THREE.Mesh(new THREE.SphereGeometry(.05, 8, 6), pupilM); p.position.set(x, 2.05, .37); rabbit.add(p);
  }
  addW(rabbit, 0, -34);
  // the cat only moves when you are not looking
  cat = new THREE.Group(); cat.add(inst('concrete_cat_statue', .62)); addW(cat, 7, 18); talk(cat, 'it was further away a moment ago.', 3.5);
  // something large and slow, overhead
  whale = inst('bronze_whale_statue', 90, 'max');
  whale.traverse(o => { if (o.isMesh) { o.material = o.material.clone(); o.material.fog = false; o.material.envMapIntensity = 1.4; o.castShadow = false; o.userData.keep = true; } });
  scene.add(whale);
}

// ───────────────────────── assemble ─────────────────────────
async function build() {
  const hdr = await new RGBELoader().setDataType(THREE.FloatType).loadAsync(`assets/hdr/${new URLSearchParams(location.search).get('sky') || 'qwantani_late_afternoon_puresky'}.hdr`);
  hdr.mapping = THREE.EquirectangularReflectionMapping;
  // find the sun in the sky photo so the light, the shadows and the shafts all agree with it
  { const d = hdr.image.data, W = hdr.image.width, Hh = hdr.image.height; let best = 0, bi = 0;
    for (let i = 0; i < W * Hh; i += 2) { const l = d[i * 4] + d[i * 4 + 1] + d[i * 4 + 2]; if (l > best) { best = l; bi = i; } }
    const row = Math.floor(bi / W), col = bi % W;
    // roll the panorama so the sun sits low in the west-south-west: through the pool windows, across the street
    const uT = Math.atan2(-.5, -.86) / (Math.PI * 2) + .5, shift = ((Math.round(uT * W) - col) % W + W) % W, rl = W * 4, tmpRow = new Float32Array(rl);
    if (shift) for (let r = 0; r < Hh; r++) { const o = r * rl; tmpRow.set(d.subarray(o, o + rl)); d.set(tmpRow.subarray(0, (W - shift) * 4), o + shift * 4); d.set(tmpRow.subarray((W - shift) * 4), o); }
    hdr.needsUpdate = true;
    const cands = [1 - (row + .5) / Hh, (row + .5) / Hh].map(v => Math.sin((v - .5) * Math.PI)); const sy = Math.max(.2, cands.find(y => y > 0.05) ?? .4);
    const phi = (uT - .5) * Math.PI * 2, c = Math.sqrt(1 - sy * sy); sunDir.set(Math.cos(phi) * c, sy, Math.sin(phi) * c);
    // horizon haze colour → fog
    let r = 0, g = 0, b = 0, n = 0; const hr = Math.floor(Hh * .485);
    for (let x = 0; x < W; x += 4) { const du = Math.abs(x / W - uT); if (Math.min(du, 1 - du) < .2) continue; const i = (hr * W + x) * 4; r += Math.min(d[i], 3); g += Math.min(d[i + 1], 3); b += Math.min(d[i + 2], 3); n++; }
    scene.fog.color.setRGB(r / n, g / n, b / n); }
  GI.sky = { data: hdr.image.data, w: hdr.image.width, h: hdr.image.height };
  scene.background = hdr; scene.backgroundIntensity = 1;
  const pm = new THREE.PMREMGenerator(renderer); scene.environment = pm.fromEquirectangular(hdr).texture; pm.dispose();

  $('loadmsg').textContent = 'Furnishing the afternoon';
  await Promise.all([...MODEL_NAMES.map(loadModel), prepTrees()]);

  const ground = tplane(640, 640, M('leafy_grass', { ts: 3.5 })); ground.userData.keep = true; ground.receiveShadow = true; scene.add(ground);
  updaters.push(() => { ground.position.set(Math.round(player.x / 4) * 4, 0, Math.round(player.z / 4) * 4); });

  buildStreet();
  buildNatatorium(-95, 0);
  buildCorridor(95, 40);
  buildBedroom(75, -60);
  buildPlayground(72, 100);
  buildStairs(58, -104);
  buildCharacters();
  makeDoor(0, 127, 0xb86fd6); makeDoor(58, 0, 0xff6fa8); makeDoor(-112, 28, 0xffffff); makeDoor(-48, -78, 0xff9d6f); makeDoor(128, -40, 0x6fb8ff);

  const keepOut = [[0, 0, 46, 1e5], [-95, 0, 30, 40], [95, 40, 37, 9], [75, -60, 6, 6], [72, 100, 12, 9], [70, -104, 16, 4]];
  for (let i = 0; i < 95; i++) {
    let x, z, tries = 0;
    do { x = (rnd() - .5) * PX; z = (rnd() - .5) * PZ; tries++; }
    while (tries < 40 && keepOut.some(([cx, cz, hx, hz]) => Math.abs(wrap(cx, x, PX) - x) < hx && Math.abs(wrap(cz, z, PZ) - z) < hz));
    const t = makeTree(); addW(t, x, z); collide(t, .3, .3);
  }
  // a few trees in the front gardens too
  for (let i = 0; i < 10; i++) { const t = makeTree(); t.scale.setScalar(.75); const s = i % 2 ? 1 : -1; addW(t, s * (8.6 + rnd()), -PZ / 2 + 16 + i * 25.6); collide(t, .25, .25); }
  buildGrass();
  await new Promise(res => { const chk = () => (Object.values(texCache).every(t => t.image) ? res() : setTimeout(chk, 100)); chk(); });
  buildCaretaker();
  $('loadmsg').textContent = 'Letting the light settle';
  await new Promise(r => setTimeout(r, 30));
  bakeGI();
}

// ───────────────────────── post ─────────────────────────
const rt = new THREE.WebGLRenderTarget(innerWidth * PR, innerHeight * PR, { type: THREE.HalfFloatType, samples: 4 });
const composer = new EffectComposer(renderer, rt);
composer.addPass(new RenderPass(scene, camera));
const gtao = new GTAOPass(scene, camera, innerWidth, innerHeight);
gtao.updateGtaoMaterial({ radius: .7, distanceExponent: 1.2, thickness: 1.2, scale: 1.25, samples: 12 });
gtao.blendIntensity = 1;
// keep see-through things (light shafts, water, glow, foliage cards) out of the occlusion buffer
{ const ov = gtao.overrideVisibility.bind(gtao);
  gtao.overrideVisibility = function () { ov(); scene.traverse(o => { if (o.userData.noAO || (o.material && (o.material.transparent || o.material.blending === THREE.AdditiveBlending))) o.visible = false; }); }; }
composer.addPass(gtao);
composer.addPass(new UnrealBloomPass(new THREE.Vector2(innerWidth, innerHeight), 0.2, 0.7, 0.95));
composer.addPass(new OutputPass());
// lens: faint fringing, halation, vignette, grain. No colour cast.
const dream = new ShaderPass({
  uniforms: { tDiffuse: { value: null }, time: { value: 0 }, res: { value: new THREE.Vector2(innerWidth, innerHeight) }, uHue: { value: 0 }, uSat: { value: 1 }, uCon: { value: 1 }, uLift: { value: 0 }, uTint: { value: new THREE.Vector3(1, 1, 1) }, uVHS: { value: 0 }, uTrack: { value: 0 } },
  vertexShader: `varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.); }`,
  fragmentShader: `uniform sampler2D tDiffuse; uniform float time; uniform vec2 res; varying vec2 vUv; uniform float uHue, uSat, uCon, uLift, uVHS, uTrack; uniform vec3 uTint;
    float hash(vec2 p){ return fract(sin(dot(p, vec2(12.9898, 78.233)) + time) * 43758.5453); }
    void main(){
      vec2 uv = vUv; float ln = floor(vUv.y * 240.);
      float jit = fract(sin(ln * 91.7 + floor(time * 30.) * 7.3) * 43758.5) - .5;
      float bd = smoothstep(.05, 0., abs(vUv.y - fract(time * .11)));
      uv.x += uVHS * jit * .0012 + (uVHS * .004 + uTrack * .05) * bd * (jit + .5) + uTrack * .02 * sin(vUv.y * 30. + time * 20.) * jit;
      if (vUv.y < .03 * uVHS) uv.x += .03 * sin(vUv.y * 400. + time * 40.) + jit * .02;
      vec2 c = vUv - .5; float r2 = dot(c, c);
      vec2 off = c * r2 * .006;
      vec3 col = vec3(texture2D(tDiffuse, uv + off).r, texture2D(tDiffuse, uv).g, texture2D(tDiffuse, uv - off).b);
      vec3 bl = vec3(0.); for(int i = 0; i < 8; i++){ float a = float(i) * .7854; bl += texture2D(tDiffuse, uv + vec2(cos(a), sin(a) * res.x / res.y) * .0035).rgb; } bl /= 8.;
      col = max(col, bl * .97);
      float l = dot(col, vec3(.299, .587, .114));
      col = mix(vec3(l), col, 1.05);
      col = mix(col, col * col * (3. - 2. * col), .22);            // gentle s-curve
      col *= mix(vec3(.97, 1., 1.04), vec3(1.03, 1., .96), l);     // cool shadows, warm highlights
      // tape: chroma smear, hue / saturation / contrast preset, scanlines, dropout noise
      const vec3 LW = vec3(.299, .587, .114);
      vec3 sm = (texture2D(tDiffuse, uv + vec2(.004, 0.)).rgb + texture2D(tDiffuse, uv - vec2(.004, 0.)).rgb + texture2D(tDiffuse, uv + vec2(.009, 0.)).rgb) / 3.;
      col = mix(col, sm - dot(sm, LW) + dot(col, LW), uVHS * .8);
      vec3 kk = vec3(.57735); col = col * cos(uHue) + cross(kk, col) * sin(uHue) + kk * dot(kk, col) * (1. - cos(uHue));
      col = mix(vec3(dot(col, LW)), col, uSat); col = (col - .5) * uCon + .5 + uLift; col *= uTint;
      col *= 1. - uVHS * .1 * (.5 + .5 * sin(vUv.y * 480. * 3.14159));
      col += uVHS * (hash(vec2(ln, floor(vUv.x * res.x / 3.))) - .5) * .05 + (uTrack + uVHS * .15) * bd * hash(vUv * res) * .5;
      col *= 1. - smoothstep(.18, .95, r2) * .42;
      col += (hash(vUv * res) - .5) * .028;
      gl_FragColor = vec4(col, 1.);
    }`,
});
composer.addPass(dream);
addEventListener('resize', () => {
  camera.aspect = innerWidth / innerHeight; camera.updateProjectionMatrix();
  renderer.setSize(innerWidth, innerHeight); composer.setSize(innerWidth, innerHeight); gtao.setSize(innerWidth, innerHeight); dream.uniforms.res.value.set(innerWidth, innerHeight);
});

// ───────────────────────── player ─────────────────────────
const PLACES = [
  { n: 'Maple Row', k: 'where the lights are always on', x: 0, z: 0, yaw: 0, rect: [0, 0, 22, 1e5] },
  { n: 'The Natatorium', k: 'free swim · no lifeguard on duty', x: -64, z: 0, yaw: Math.PI / 2, rect: [-95, 0, 23, 36] },
  { n: 'Corridor B', k: 'rooms 204 – 204', x: 57, z: 40, yaw: -Math.PI / 2, rect: [95, 40, 34, 5.5] },
  { n: 'Your Room', k: 'kept exactly as it was', x: 75, z: -51, yaw: 0, rect: [75, -60, 7, 7] },
  { n: 'Recess', k: 'the bell never rang', x: 72, z: 89, yaw: Math.PI, rect: [72, 100, 11, 8] },
  { n: 'The Second Floor', k: 'stairs, continuing', x: 53, z: -104, yaw: -Math.PI / 2, rect: [68, -104, 14, 3] },
];
const player = { x: 0, y: 0, z: 0, vy: 0, yaw: 0, pitch: -.02, onGround: true };
const keys = {};
let started = false, paused = true, doorCool = 0, bob = 0, capHold = 0, lastStep = 0, curPlace = PLACES[0], placeT = 0;
const tmp = new THREE.Vector3(), fwd = new THREE.Vector3();

function updateWrap() { for (const o of wrappables) { const b = o.userData.base; o.position.x = wrap(b.x, player.x, PX); o.position.z = wrap(b.z, player.z, PZ); } }
function goTo(p) { player.x = p.x; player.z = p.z; player.yaw = p.yaw; player.pitch = -.02; player.vy = 0; updateWrap(); player.y = groundHeight(p.x, p.z); curPlace = p; $('placeBtn').textContent = p.n.toUpperCase() + ' ⌄'; }
function announce(p) { const el = $('place'); el.querySelector('.n').textContent = p.n; el.querySelector('.k').textContent = p.k.toUpperCase(); el.style.opacity = 1; placeT = 4; }
let capLine = '';
function setCaption(line) { if (line === capLine) return; capLine = line; const el = $('caption'); if (line) { el.textContent = line; el.style.opacity = 1; } else el.style.opacity = 0; }
function flash() { const f = $('flash'); f.style.transition = 'none'; f.style.opacity = 1; requestAnimationFrame(() => requestAnimationFrame(() => { f.style.transition = 'opacity 1.5s'; f.style.opacity = 0; })); }

function lock() { try { const p = canvas.requestPointerLock(); if (p && p.catch) p.catch(() => {}); } catch (_) {} }
function resume() { if (!started) { started = true; announce(curPlace); } paused = false; $('menu').style.opacity = 0; $('menu').style.pointerEvents = 'none'; $('dot').style.opacity = .5; $('places').classList.remove('open'); startAudio(); lock(); }
function pause() { paused = true; $('menu').style.opacity = 1; $('menu').style.pointerEvents = 'auto'; $('dot').style.opacity = 0; if (document.pointerLockElement) document.exitPointerLock(); }
$('go').addEventListener('click', resume);
$('placeBtn').addEventListener('click', () => $('places').classList.toggle('open'));
PLACES.forEach(p => { const b = document.createElement('button'); b.textContent = p.n; b.onclick = () => { goTo(p); $('places').classList.remove('open'); if (started) announce(p); }; $('places').appendChild(b); });
document.addEventListener('pointerlockchange', () => { if (!document.pointerLockElement && started && !paused) pause(); });
canvas.addEventListener('click', () => { if (started && !paused && document.pointerLockElement !== canvas) lock(); });
addEventListener('keydown', e => {
  keys[e.code] = true;
  if (e.code === 'Space') e.preventDefault();
  if (e.code === 'KeyF' && started) flashlight.intensity = flashlight.intensity ? 0 : 60;
  if (e.code === 'Escape' && tape) { endTape(); return; }
  if (e.code === 'Escape' && started) paused ? resume() : pause();
  if (/^Digit[1-5]$/.test(e.code)) playTape(+e.code[5] - 1);
  if (e.code === 'KeyV' && !tape) { const L = setLook(lookI + 1); setCaption('tape look · ' + L.n.toLowerCase()); capHold = 2; }
});
addEventListener('keyup', e => { keys[e.code] = false; });
let dragging = false;
canvas.addEventListener('mousedown', () => dragging = true); addEventListener('mouseup', () => dragging = false);
addEventListener('mousemove', e => {
  if (paused) return;
  if (document.pointerLockElement === canvas || dragging) { player.yaw -= e.movementX * .0022; player.pitch = Math.max(-1.45, Math.min(1.45, player.pitch - e.movementY * .0022)); }
});

function step(dt, t) {
  const live = started && !paused;
  if (!started) player.yaw += dt * .025;
  if (live) {
    if (keys.ArrowLeft) player.yaw += dt * 1.8; if (keys.ArrowRight) player.yaw -= dt * 1.8;
    if (keys.ArrowUp) player.pitch = Math.min(1.45, player.pitch + dt); if (keys.ArrowDown) player.pitch = Math.max(-1.45, player.pitch - dt);
  }
  const f = live ? (keys.KeyW ? 1 : 0) - (keys.KeyS ? 1 : 0) : 0, s = live ? (keys.KeyD ? 1 : 0) - (keys.KeyA ? 1 : 0) : 0;
  const wading = groundHeight(player.x, player.z) < .1 && water && Math.abs(player.x - water.parent.position.x) < 10 && Math.abs(player.z - water.parent.position.z) < 25;
  const len = Math.hypot(f, s) || 1, sp = (keys.ShiftLeft || keys.ShiftRight ? 7.5 : 3.6) * (wading ? .55 : 1);
  const sin = Math.sin(player.yaw), cos = Math.cos(player.yaw), ox = player.x, oz = player.z;
  player.x += (-sin * f + cos * s) / len * sp * dt; player.z += (-cos * f - sin * s) / len * sp * dt;
  const moving = (f || s);

  updateWrap();
  const R = .4;
  for (let pass = 0; pass < 2; pass++) for (const c of colliders) {
    if (player.y > c.top - .15) continue;
    const dx = player.x - (c.w.position.x + c.ox), dz = player.z - (c.w.position.z + c.oz);
    const px = c.hx + R - Math.abs(dx), pz = c.hz + R - Math.abs(dz);
    if (px > 0 && pz > 0) { if (px < pz) player.x += Math.sign(dx || 1) * px; else player.z += Math.sign(dz || 1) * pz; }
  }
  let gh = groundHeight(player.x, player.z);
  if (gh - player.y > .75) { player.x = ox; player.z = oz; gh = groundHeight(ox, oz); }
  if (player.onGround && keys.Space && live) { player.vy = 5.6; player.onGround = false; }
  player.vy -= 15 * dt; player.y += player.vy * dt;
  if (player.y <= gh) { player.y += (gh - player.y) * Math.min(1, dt * 16); if (gh - player.y < .02) player.y = gh; player.vy = 0; player.onGround = true; }
  else if (player.y - gh > .06) player.onGround = false;

  // doors
  doorCool -= dt;
  if (doorCool <= 0 && live) for (const d of doors) {
    if (Math.hypot(player.x - d.position.x, player.z - d.position.z) < .7 && Math.abs(player.y - groundHeight(d.position.x, d.position.z)) < 1.5) {
      let o; do { o = doors[Math.floor(Math.random() * doors.length)]; } while (o === d);
      const side = Math.sign(player.z - oz) || 1;
      player.x = o.userData.base.x; player.z = o.userData.base.z + side * 1.3; player.vy = 0; updateWrap(); player.y = groundHeight(player.x, player.z);
      doorCool = 1.5; flash(); chime(true); break;
    }
  }
  // the rabbit keeps its distance
  if (rabbit) {
    const rd = Math.hypot(player.x - rabbit.position.x, player.z - rabbit.position.z);
    rabbit.rotation.y = Math.atan2(player.x - rabbit.position.x, player.z - rabbit.position.z);
    if (rd < 6) { const a = player.yaw + (Math.random() - .5) * 1.2; rabbit.userData.base.x = player.x - Math.sin(a) * 38; rabbit.userData.base.z = player.z - Math.cos(a) * 38; setCaption('follow? no. don\'t.'); capHold = 3; }
  }
  // the cat only moves while unobserved
  if (cat && live) {
    camera.getWorldDirection(fwd); const dx = cat.position.x - player.x, dz = cat.position.z - player.z, d = Math.hypot(dx, dz);
    const seen = (dx * fwd.x + dz * fwd.z) / (d || 1) > .25 && d < 70;
    if (!seen && d > 2.4) { const v = Math.min(4.5, d) * dt; cat.userData.base.x = cat.position.x - dx / d * v; cat.userData.base.z = cat.position.z - dz / d * v; cat.rotation.y = Math.atan2(-dx, -dz); }
  }
  if (whale) { const a = t * .012; whale.position.set(player.x + Math.cos(a) * 260, 120 + Math.sin(t * .1) * 8, player.z + Math.sin(a) * 260); whale.rotation.set(Math.sin(t * .2) * .08, -a + Math.PI, 0); }

  for (const u of updaters) u(t, dt);

  // camera
  if (moving && player.onGround) bob += dt * (sp > 5 ? 12 : 8);
  const stepN = Math.floor(bob / Math.PI);
  if (stepN !== lastStep) { lastStep = stepN; footstep(wading); }
  camera.position.set(player.x, player.y + 1.68 + Math.sin(bob * 2) * .028, player.z);
  camera.rotation.set(player.pitch, player.yaw, Math.sin(bob) * .004);
  for (const e of lookers) e.lookAt(camera.position);

  // light + gpu wrappers follow you
  const sx = Math.round(player.x), sz = Math.round(player.z);
  sun.target.position.set(sx, 0, sz); sun.position.set(sx + sunDir.x * 200, sunDir.y * 200, sz + sunDir.z * 200);
  for (const st of strips) { st.m.position.x = wrap(st.bx, player.x, PX); st.m.position.z = Math.round(player.z / 12) * 12; }
  if (grassMat) { grassMat.uniforms.uCam.value.copy(camera.position); grassMat.uniforms.uTime.value = t; petalMat.uniforms.uCam.value.copy(camera.position); petalMat.uniforms.uTime.value = t; litterMat.uniforms.uCam.value.copy(camera.position); }
  if (water) water.material.uniforms.time.value = t * .35;
  dream.uniforms.time.value = t;

  // captions + place names
  if (capHold > 0) capHold -= dt;
  else {
    let best = null, bd = 1e9;
    for (const k of talkers) { k.obj.getWorldPosition(tmp); const d = Math.hypot(tmp.x - player.x, tmp.z - player.z, (tmp.y - 1 - player.y) * .5); if (d < k.r && d < bd) { bd = d; best = k; } }
    setCaption(live && best ? best.line : '');
  }
  if (live) for (const p of PLACES) {
    const [cx, cz, hx, hz] = p.rect;
    if (Math.abs(wrap(cx, player.x, PX) - player.x) < hx && Math.abs(wrap(cz, player.z, PZ) - player.z) < hz) { if (p !== curPlace) { curPlace = p; $('placeBtn').textContent = p.n.toUpperCase() + ' ⌄'; announce(p); } break; }
  }
  if (placeT > 0 && (placeT -= dt) <= 0) $('place').style.opacity = 0;
}

// ───────────────────────── sound: a warm, slightly wrong hum ─────────────────────────
let actx, master, noiseBuf;
function startAudio() {
  if (actx) { actx.resume(); return; }
  try {
    actx = new (window.AudioContext || window.webkitAudioContext)();
    master = actx.createGain(); master.gain.value = .0001; master.gain.exponentialRampToValueAtTime(.5, actx.currentTime + 4);
    const delay = actx.createDelay(1.5); delay.delayTime.value = .47; const fb = actx.createGain(); fb.gain.value = .5;
    delay.connect(fb); fb.connect(delay); delay.connect(actx.destination); master.connect(actx.destination); master.connect(delay);
    const lp = actx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 700; lp.connect(master);
    for (const [fq, det] of [[110, 0], [164.8, 6], [220, -7], [277.2, 4], [329.6, -5]]) {
      const o = actx.createOscillator(); o.type = 'triangle'; o.frequency.value = fq; o.detune.value = det;
      const g = actx.createGain(); g.gain.value = .045;
      const l = actx.createOscillator(); l.frequency.value = .05 + Math.random() * .12; const lg = actx.createGain(); lg.gain.value = .035; l.connect(lg); lg.connect(g.gain); l.start();
      o.connect(g); g.connect(lp); o.start();
    }
    noiseBuf = actx.createBuffer(1, actx.sampleRate * .3, actx.sampleRate); const nd = noiseBuf.getChannelData(0); for (let i = 0; i < nd.length; i++) nd[i] = Math.random() * 2 - 1;
    (function loop() { if (!paused) chime(false); setTimeout(loop, 3000 + Math.random() * 7000); })();
  } catch (_) {}
}
function chime(big) {
  if (!actx) return;
  const notes = [440, 554.4, 659.3, 880, 1108.7, 1318.5], n = big ? 4 : 1;
  for (let i = 0; i < n; i++) {
    const o = actx.createOscillator(), g = actx.createGain(), t0 = actx.currentTime + i * .13;
    o.type = 'sine'; o.frequency.value = notes[Math.floor(Math.random() * notes.length)] * (Math.random() < .15 ? .985 : 1);
    g.gain.setValueAtTime(.0001, t0); g.gain.exponentialRampToValueAtTime(big ? .12 : .05, t0 + .02); g.gain.exponentialRampToValueAtTime(.0001, t0 + 2.4);
    o.connect(g); g.connect(master); o.start(t0); o.stop(t0 + 2.5);
  }
}
function footstep(wet) {
  if (!actx || !noiseBuf) return;
  const s = actx.createBufferSource(); s.buffer = noiseBuf; s.playbackRate.value = .7 + Math.random() * .5;
  const f = actx.createBiquadFilter(); f.type = wet ? 'bandpass' : 'lowpass'; f.frequency.value = wet ? 900 : 380 + Math.random() * 200;
  const g = actx.createGain(), t0 = actx.currentTime; g.gain.setValueAtTime(wet ? .16 : .11, t0); g.gain.exponentialRampToValueAtTime(.0001, t0 + (wet ? .28 : .13));
  s.connect(f); f.connect(g); g.connect(actx.destination); s.start();
}

// ───────────────────────── go ─────────────────────────
const clock = new THREE.Clock();

// ───────────────────────── tapes: colour presets ─────────────────────────
// hue in degrees, then saturation, contrast, black lift, RGB tint, tape wear (0 = clean digital, 1 = worn VHS)
const TAPE_LOOKS = [
  { n: 'Clean', hue: 0, sat: 1, con: 1, lift: 0, tint: [1, 1, 1], vhs: 0 },
  { n: 'Home Video ’94', hue: 5, sat: .8, con: .92, lift: .035, tint: [1.04, 1, .93], vhs: .7 },
  { n: 'Training Tape', hue: -9, sat: .62, con: .95, lift: .05, tint: [.95, 1.03, 1], vhs: .85 },
  { n: 'Pool Light', hue: -16, sat: .7, con: 1, lift: .02, tint: [.91, 1.04, 1.02], vhs: .6 },
  { n: 'Sodium', hue: 12, sat: .55, con: 1.08, lift: 0, tint: [1.1, .98, .8], vhs: .8 },
  { n: 'Dead Air', hue: 0, sat: .18, con: 1.15, lift: .04, tint: [.95, 1, 1.06], vhs: 1 },
];
let lookI = 0;
function setLook(i) { lookI = ((i % TAPE_LOOKS.length) + TAPE_LOOKS.length) % TAPE_LOOKS.length; const L = TAPE_LOOKS[lookI], u = dream.uniforms;
  u.uHue.value = L.hue * Math.PI / 180; u.uSat.value = L.sat; u.uCon.value = L.con; u.uLift.value = L.lift; u.uTint.value.fromArray(L.tint); u.uVHS.value = L.vhs; return L; }

// ───────────────────────── voice synthesiser ─────────────────────────
// No recordings: a sawtooth "larynx" through three vowel formant filters, hiss for consonants, then a telephone
// band, a little overdrive and tape wow. Each letter of the line picks the next mouth shape.
const VOICES = {
  announcer: { f0: 124, rate: .078, form: 1.06, drive: 1.4, wow: .0008, sub: 0, gain: .5 },   // the Residents' Association
  caretaker: { f0: 64, rate: .112, form: .84, drive: 3.2, wow: .0035, sub: .7, gain: .6 },    // slow, doubled an octave down
  resident: { f0: 236, rate: .095, form: 1.28, drive: 1.2, wow: .002, sub: 0, gain: .32 },    // small, far away
  elder: { f0: 92, rate: .13, form: 1.16, drive: 1.6, wow: .006, sub: 0, gain: .42 },         // a child's phrasing in an old, unsteady voice
};
const VOW = { a: [730, 1090, 2440], e: [530, 1840, 2480], i: [270, 2290, 3010], o: [570, 840, 2410], u: [300, 870, 2240], y: [290, 2100, 2900] };
function speak(text, vn = 'caretaker', ctx = null, at = null) {
  const V = VOICES[vn] || VOICES.caretaker; let est = 0;
  for (const ch of text) est += /[.?!]/.test(ch) ? V.rate + .38 : ch === ',' ? V.rate + .22 : /[aeiouy]/i.test(ch) ? V.rate : V.rate * .62;
  const cx = ctx || actx; if (!cx || (!ctx && cx.state !== 'running')) return est;
  const t0 = at ?? cx.currentTime + .06, o1 = cx.createOscillator(), o2 = cx.createOscillator(), vg = cx.createGain(), sg = cx.createGain(), ng = cx.createGain(), sum = cx.createGain();
  o1.type = o2.type = 'sawtooth'; vg.gain.value = 0; ng.gain.value = 0; sg.gain.value = V.sub;
  o1.connect(vg); o2.connect(sg); sg.connect(vg);
  const ns = cx.createBufferSource(); ns.buffer = ctx ? capNoise(cx) : noiseBuf; ns.loop = true; const nh = cx.createBiquadFilter(); nh.type = 'highpass'; nh.frequency.value = 2600; ns.connect(nh); nh.connect(ng); ng.connect(sum);
  const F = [9, 11, 13].map((q, i) => { const f = cx.createBiquadFilter(); f.type = 'bandpass'; f.Q.value = q; f.frequency.value = 500 + i * 900; const g = cx.createGain(); g.gain.value = [1, .55, .28][i]; vg.connect(f); f.connect(g); g.connect(sum); return f; });
  const ws = cx.createWaveShaper(), cv = new Float32Array(257); for (let i = 0; i < 257; i++) cv[i] = Math.tanh((i / 128 - 1) * V.drive); ws.curve = cv;
  const hp = cx.createBiquadFilter(); hp.type = 'highpass'; hp.frequency.value = 230; const lp = cx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 3300;
  const dl = cx.createDelay(.1); dl.delayTime.value = .02; const wl = cx.createOscillator(), wg = cx.createGain(); wl.frequency.value = .8; wg.gain.value = V.wow; wl.connect(wg); wg.connect(dl.delayTime);
  const fl = cx.createOscillator(), fg = cx.createGain(); fl.frequency.value = 6.3; fg.gain.value = V.wow * .12; fl.connect(fg); fg.connect(dl.delayTime);
  const out = cx.createGain(); out.gain.value = V.gain;
  sum.connect(ws); ws.connect(hp); hp.connect(lp); lp.connect(dl); dl.connect(out); out.connect(cx.destination);
  let t = t0, sent = 0, idx = 0;
  const pitch = (at) => { const f = V.f0 * (1 - .1 * Math.min(1, sent / 26)) * (1 + .035 * Math.sin(idx * 1.7)); o1.frequency.setValueAtTime(f, at); o2.frequency.setValueAtTime(f * .5 * 1.006, at); };
  pitch(t);
  for (const raw of text) {
    const ch = raw.toLowerCase(); idx++; sent++;
    if (VOW[ch]) { VOW[ch].forEach((fq, i) => F[i].frequency.linearRampToValueAtTime(fq * V.form, t + .035)); pitch(t); vg.gain.setTargetAtTime(1, t, .014); t += V.rate; }
    else if ('mnlrwvzbdgj'.includes(ch)) { [260, 1250, 2300].forEach((fq, i) => F[i].frequency.linearRampToValueAtTime(fq * V.form, t + .03)); vg.gain.setTargetAtTime(.42, t, .01); t += V.rate * .62; }
    else if ('sfhtkpcxq'.includes(ch)) { const d = V.rate * (ch === 's' || ch === 'f' || ch === 'h' ? .8 : .45); vg.gain.setTargetAtTime(0, t, .008); ng.gain.setValueAtTime(0, t); ng.gain.linearRampToValueAtTime(ch === 'h' ? .12 : .34, t + .012); ng.gain.linearRampToValueAtTime(0, t + d); t += V.rate * .62; }
    else if (ch === ',') { vg.gain.setTargetAtTime(0, t, .02); t += V.rate + .22; }
    else if ('.?!'.includes(ch)) { o1.frequency.linearRampToValueAtTime(V.f0 * (ch === '?' ? 1.12 : .78), t + .1); vg.gain.setTargetAtTime(0, t + .04, .03); t += V.rate + .38; sent = 0; }
    else { vg.gain.setTargetAtTime(.0, t, .02); t += V.rate * .62; }
  }
  vg.gain.setTargetAtTime(0, t, .03); out.gain.setValueAtTime(V.gain, t + .3); out.gain.linearRampToValueAtTime(0, t + .5);
  for (const n of [o1, o2, ns, wl, fl]) { n.start(t0 - .05); n.stop(t + .6); }
  return t - t0;
}
const CAPTURE = new URLSearchParams(location.search).has('capture'), capLines = [], capBells = [];
function capNoise(cx) { if (!cx._nb) { cx._nb = cx.createBuffer(1, cx.sampleRate, cx.sampleRate); const d = cx._nb.getChannelData(0); let z = 12345; for (let i = 0; i < d.length; i++) { z = (z * 1664525 + 1013904223) >>> 0; d[i] = z / 2147483648 - 1; } } return cx._nb; }
// offline soundtrack for a captured tape: room hum, tape hiss, every spoken line at its time → 16-bit WAV (base64)
async function renderAudio(dur, lines, bells = []) {
  const sr = 48000, cx = new OfflineAudioContext(2, Math.ceil(dur * sr), sr);
  for (const [fq, g] of [[55, .05], [82.6, .03], [110.4, .018]]) { const o = cx.createOscillator(); o.type = 'triangle'; o.frequency.value = fq; const gg = cx.createGain(); gg.gain.value = g; const l = cx.createOscillator(); l.frequency.value = .07 + fq * .0004; const lg = cx.createGain(); lg.gain.value = g * .6; l.connect(lg); lg.connect(gg.gain); o.connect(gg); gg.connect(cx.destination); o.start(); l.start(); }
  const hs = cx.createBufferSource(); hs.buffer = capNoise(cx); hs.loop = true; const hf = cx.createBiquadFilter(); hf.type = 'bandpass'; hf.frequency.value = 5200; hf.Q.value = .5; const hg = cx.createGain(); hg.gain.value = .012; hs.connect(hf); hf.connect(hg); hg.connect(cx.destination); hs.start();
  for (const b of bells) for (const [k, fq] of [[0, 523.25], [1, 659.25], [2, 783.99]]) { const o = cx.createOscillator(); o.type = 'sine'; o.frequency.value = fq; const g = cx.createGain(); g.gain.setValueAtTime(0, b + k * .13); g.gain.linearRampToValueAtTime(.2, b + k * .13 + .01); g.gain.exponentialRampToValueAtTime(.0001, b + k * .13 + 2.4); o.connect(g); g.connect(cx.destination); o.start(b); o.stop(b + 3.2); }
  for (const L of lines) speak(L.line, L.v, cx, L.t + .06);
  const buf = await cx.startRendering(), n = buf.length, a = buf.getChannelData(0), b2 = buf.getChannelData(1), wav = new DataView(new ArrayBuffer(44 + n * 4));
  const w = (o, str) => { for (let i = 0; i < str.length; i++) wav.setUint8(o + i, str.charCodeAt(i)); };
  w(0, 'RIFF'); wav.setUint32(4, 36 + n * 4, true); w(8, 'WAVEfmt '); wav.setUint32(16, 16, true); wav.setUint16(20, 1, true); wav.setUint16(22, 2, true); wav.setUint32(24, sr, true); wav.setUint32(28, sr * 4, true); wav.setUint16(32, 4, true); wav.setUint16(34, 16, true); w(36, 'data'); wav.setUint32(40, n * 4, true);
  for (let i = 0; i < n; i++) { wav.setInt16(44 + i * 4, Math.max(-1, Math.min(1, a[i])) * 32767, true); wav.setInt16(46 + i * 4, Math.max(-1, Math.min(1, b2[i])) * 32767, true); }
  let bin = ''; const u8 = new Uint8Array(wav.buffer); for (let i = 0; i < u8.length; i += 32768) bin += String.fromCharCode.apply(null, u8.subarray(i, i + 32768)); return btoa(bin);
}
function capFrame(dt, T) { step(dt, T); if (tape) tapeFrame(dt, T); composer.render(); return tape ? tape.si : -1; }
function say(line, vn) { if (CAPTURE && tape) capLines.push({ t: tape.clock, v: vn, line }); const d = speak(line, vn); setCaption(line); capHold = d + 1.2; return d; }

// ───────────────────────── the caretaker ─────────────────────────
let caretaker, ctCool = 6, ctLine = 0;
const CT_POSTS = [[-4.9, -34], [-110, -12], [107, 40], [70.4, -63.3], [62.4, 104.6], [80.6, -104]];   // one per place, same order as PLACES
const CT_LINES = ['are you happy? say it.', 'nobody was looking for you. i looked.', 'ask for anything. it will be there in the morning.', 'do not knock on the dark houses.', 'i heard that. i hear everything said on this street.', 'you were cold out there. remember that.'];
function buildCaretaker() {
  const g = new THREE.Group(), body = new THREE.Group();
  const weave = canvasTex(256, 256, (c, w, h) => { c.fillStyle = '#8a8a8a'; c.fillRect(0, 0, w, h); for (let i = 0; i < w; i += 2) { c.fillStyle = `rgba(0,0,0,${.10 + Math.random() * .12})`; c.fillRect(i, 0, 1, h); c.fillRect(0, i, w, 1); } for (let i = 0; i < 900; i++) { c.fillStyle = `rgba(${Math.random() < .5 ? 255 : 0},${Math.random() < .5 ? 255 : 0},0,.05)`; c.fillRect(Math.random() * w, Math.random() * h, 2, 2); } });
  weave.wrapS = weave.wrapT = THREE.RepeatWrapping; weave.repeat.set(10, 10); weave.colorSpace = THREE.NoColorSpace;
  const stain = canvasTex(256, 256, (c, w, h) => { c.fillStyle = '#fff'; c.fillRect(0, 0, w, h); for (let i = 0; i < 60; i++) { const x = Math.random() * w, y = Math.random() * h, r = 8 + Math.random() * 40, gr = c.createRadialGradient(x, y, 0, x, y, r); gr.addColorStop(0, `rgba(40,34,24,${.10 + Math.random() * .22})`); gr.addColorStop(1, 'rgba(40,34,24,0)'); c.fillStyle = gr; c.fillRect(x - r, y - r, r * 2, r * 2); } for (let i = 0; i < 40; i++) { c.fillStyle = `rgba(20,18,14,${.05 + Math.random() * .1})`; c.fillRect(Math.random() * w, 0, 1 + Math.random() * 3, h); } });
  stain.wrapS = stain.wrapT = THREE.RepeatWrapping;
  const cloth = flat(0x3d4844, { rough: .96, env: .35, x: { map: stain, bumpMap: weave, bumpScale: .8 } }), dark = flat(0x171716, { rough: .62, env: .5 }), skin = flat(0xcfc8b8, { rough: .5, env: .5, x: { map: stain } }), brass = flat(0xb89a4a, { rough: .35, metal: .9 }), iron = flat(0x2a2b2a, { rough: .55, metal: .7 });
  const HIP = 1.06, LEAN = .11, cs = Math.cos(LEAN), sn = Math.sin(LEAN), UP = new THREE.Vector3(0, 1, 0);
  const P = (x, y, z) => new THREE.Vector3(x, HIP + y * cs - z * sn, y * sn + z * cs);      // upper-body space → world, leaning forward from the hips
  const limb = (a, b, ra, rb, mat, seg = 16) => {                                              // tapered segment with a rounded joint at each end
    const d = b.clone().sub(a), m = mk(new THREE.CylinderGeometry(rb, ra, d.length(), seg, 1, true), mat); m.position.copy(a).addScaledVector(d, .5); m.quaternion.setFromUnitVectors(UP, d.clone().normalize()); body.add(m);
    body.add(ball(ra, mat, a.x, a.y, a.z, seg)); body.add(ball(rb, mat, b.x, b.y, b.z, seg));
  };
  const lathe = (pts, mat, sx, sz, seg = 28) => { const ge = new THREE.LatheGeometry(pts.map(p => new THREE.Vector2(p[0], p[1])), seg); ge.scale(sx, 1, sz); return mk(ge, mat); };
  // legs and boots
  for (const s of [-1, 1]) {
    const hip = new THREE.Vector3(s * .105, HIP + .02, 0), knee = new THREE.Vector3(s * .115, .56, .035), ank = new THREE.Vector3(s * .12, .13, -.01);
    limb(hip, knee, .1, .08, cloth); limb(knee, ank, .08, .07, cloth);
    const cuff = mk(new THREE.TorusGeometry(.072, .016, 8, 18), cloth, ank.x, .15, ank.z); cuff.rotation.x = Math.PI / 2; body.add(cuff);
    const toe = ball(.075, dark, s * .12, .062, .13, 16); toe.scale.set(.95, .72, 1.5); body.add(toe);
    const heel = ball(.07, dark, s * .12, .075, -.02, 14); heel.scale.set(1, 1, 1.15); body.add(heel);
    body.add(tbox(.15, .026, .34, iron, s * .12, .013, .06));
  }
  // coverall torso: one smooth turned shape, flattened front to back, leaning from the hips
  const torso = lathe([[0, -.06], [.15, -.05], [.185, .04], [.19, .14], [.18, .28], [.178, .42], [.2, .58], [.225, .72], [.235, .8], [.2, .87], [.12, .92], [.075, .945], [.07, .99]], cloth, 1, .66);
  torso.position.set(0, HIP, 0); torso.rotation.x = LEAN; body.add(torso);
  const belt = lathe([[.186, .1], [.196, .105], [.196, .15], [.186, .155]], dark, 1, .68); belt.position.set(0, HIP, 0); belt.rotation.x = LEAN; body.add(belt);
  const front = (w, h, d, mat, x, y, z) => { const m = tbox(w, h, d, mat); m.position.copy(P(x, y, z)); m.rotation.x = LEAN; body.add(m); return m; };
  front(.05, .04, .012, brass, 0, .128, .128);                                                  // buckle
  front(.012, .66, .008, iron, 0, .5, .136);                                                    // zip
  for (const s of [-1, 1]) { front(.1, .11, .008, cloth, s * .1, .6, .128); front(.104, .03, .012, cloth, s * .1, .665, .13); }   // chest pockets and flaps
  front(.085, .03, .006, flat(0xe4decb, { rough: .8 }), .1, .715, .128);                        // name tape, left blank
  const collar = mk(new THREE.TorusGeometry(.082, .022, 8, 20), cloth); collar.position.copy(P(0, .955, .01)); collar.rotation.x = Math.PI / 2 + LEAN; collar.scale.set(1, 1, 1.6); body.add(collar);
  // arms: too long. The right hangs past the knee with the keys, the left holds the lamp out in front
  const shR = P(.245, .82, 0), elR = P(.285, .4, -.03), wrR = P(.3, -.04, .05), shL = P(-.245, .82, 0), elL = P(-.3, .46, .03), wrL = P(-.29, .26, .33);
  limb(shR, elR, .078, .06, cloth); limb(elR, wrR, .06, .046, cloth); limb(shL, elL, .078, .06, cloth); limb(elL, wrL, .06, .046, cloth);
  const hand = (w, dir, curl) => {                                                              // palm, four long fingers, thumb
    const hg = new THREE.Group(); hg.position.copy(w); hg.quaternion.setFromUnitVectors(new THREE.Vector3(0, -1, 0), dir.clone().normalize()); body.add(hg);
    const palm = ball(.042, skin, 0, -.05, 0, 14); palm.scale.set(1, 1.25, .5); hg.add(palm);
    for (let i = 0; i < 4; i++) { const fx = (i - 1.5) * .021, f1 = mk(new THREE.CapsuleGeometry(.0095, .06, 4, 8), skin, fx, -.125, curl * .012), f2 = mk(new THREE.CapsuleGeometry(.0085, .05 - Math.abs(i - 1.5) * .008, 4, 8), skin, fx, -.185, curl * .045); f1.rotation.x = -curl * .35; f2.rotation.x = -curl * .9; hg.add(f1, f2); }
    const th = mk(new THREE.CapsuleGeometry(.011, .05, 4, 8), skin, .045, -.07, .012); th.rotation.z = .6; hg.add(th);
    const wc = mk(new THREE.TorusGeometry(.046, .013, 8, 16), cloth, 0, -.005, 0); wc.rotation.x = Math.PI / 2; hg.add(wc);
  };
  hand(wrR, new THREE.Vector3(.02, -1, .08), .35); hand(wrL, new THREE.Vector3(0, -1, .25), 1);
  // neck, blank head, ears, cap
  limb(P(0, .93, .015), P(0, 1.08, .05), .058, .05, skin);
  const hc = P(0, 1.2, .075), head = lathe([[0, -.19], [.05, -.185], [.092, -.15], [.118, -.09], [.132, -.01], [.136, .06], [.128, .12], [.105, .165], [.06, .19], [0, .198]], skin, .9, 1.04, 36);
  head.position.copy(hc); head.rotation.x = LEAN * .6; body.add(head);                         // no face
  for (const s of [-1, 1]) { const ear = ball(.03, skin, hc.x + s * .12, hc.y - .01, hc.z - .01, 12); ear.scale.set(.35, 1, .7); body.add(ear); }
  const cap = lathe([[.128, 0], [.131, .03], [.127, .075], [.1, .098], [0, .104]], dark, .93, 1.06, 28); cap.position.set(hc.x, hc.y + .095, hc.z + .005); cap.rotation.x = LEAN * .6 - .06; body.add(cap);
  const brim = mk(new THREE.CylinderGeometry(.118, .118, .012, 24, 1, false, -Math.PI / 2, Math.PI), dark, hc.x, hc.y + .098, hc.z + .09); brim.rotation.x = .16; brim.rotation.y = Math.PI / 2; brim.scale.set(1.05, 1, .95); body.add(brim);
  // keys at the right hip
  const kx = .2, ky = HIP + .02, kz = .06, ring = mk(new THREE.TorusGeometry(.05, .005, 6, 20), brass, kx, ky - .05, kz); ring.rotation.y = Math.PI / 2; body.add(ring);
  for (let i = 0; i < 7; i++) { const k = tbox(.004, .075 + (i % 3) * .012, .016, brass, kx + (i - 3) * .006, ky - .13 - (i % 2) * .012, kz + (i - 3) * .012); k.rotation.x = (i - 3) * .09; body.add(k); body.add(ball(.011, brass, kx + (i - 3) * .006, ky - .095, kz + (i - 3) * .012, 8)); }
  // hurricane lamp in the left hand
  const lx = wrL.x, lz = wrL.z + .05, ly = wrL.y - .5;
  const bail = mk(new THREE.TorusGeometry(.075, .004, 6, 20, Math.PI), iron, lx, ly + .21, lz); body.add(bail);
  body.add(cyl(.05, .062, .05, iron, lx, ly, lz, 16)); body.add(cyl(.03, .05, .03, iron, lx, ly + .04, lz, 16));
  body.add(cyl(.05, .034, .03, iron, lx, ly + .205, lz, 16)); body.add(cyl(.02, .028, .03, iron, lx, ly + .235, lz, 12));
  for (let i = 0; i < 4; i++) { const a = i * Math.PI / 2 + .78; body.add(cyl(.003, .003, .16, iron, lx + Math.cos(a) * .058, ly + .125, lz + Math.sin(a) * .058, 4)); }
  bake(body); g.add(body);
  const lamp = new THREE.Mesh(new THREE.SphereGeometry(.043, 14, 10), glowM(0xffc070, 5)); lamp.scale.y = 1.5; lamp.position.set(lx, ly + .125, lz); lamp.userData.noCast = true; g.add(lamp);
  const pl = new THREE.PointLight(0xffb060, 5, 9, 1.8); pl.position.set(lx - .05, ly + .15, lz + .3); g.add(pl);
  addW(g, CT_POSTS[0][0], CT_POSTS[0][1]); caretaker = g; g.userData.body = body;
  updaters.push((t, dt) => {
    const b = g.userData.base, dx = wrap(b.x, player.x, PX) - player.x, dz = wrap(b.z, player.z, PZ) - player.z, d = Math.hypot(dx, dz);
    g.position.y = groundHeight(b.x, b.z); g.rotation.y = Math.atan2(-dx, -dz); body.scale.y = 1 + Math.sin(t * .9) * .006; pl.intensity = 5 + Math.sin(t * 13) * .5;
    if (tape) return;
    g.visible = true;
    const fx = -Math.sin(player.yaw), fz = -Math.cos(player.yaw), seen = d < 70 && (dx * fx + dz * fz) / (d || 1) > .45;
    const post = CT_POSTS[Math.max(0, PLACES.indexOf(curPlace))];
    if ((b.x !== post[0] || b.z !== post[1]) && !seen) { b.x = post[0]; b.z = post[1]; }          // he only relocates while you are not looking
    ctCool -= dt;
    if (started && !paused && d < 5.5 && ctCool <= 0) { say(CT_LINES[ctLine++ % CT_LINES.length], 'caretaker'); ctCool = 16; }
  });
}
const ctPlace = (x, z) => { caretaker.visible = x != null; if (x != null) { caretaker.userData.base.x = x; caretaker.userData.base.z = z; } };

// ───────────────────────── the five tapes ─────────────────────────
// Each shot: cam from → to (x, eye height above ground, z), look target (x, y, z), seconds, optional caretaker position,
// lines [second, voice, text], look preset, card text, tracking glitch amount, on-screen clock.
const A = 'announcer', C = 'caretaker', K = 'resident', O = 'elder';
const TAPES = [
  { title: 'TAPE 01\nWELCOME TO MAPLE ROW', look: 1, shots: [
    { card: 'MAPLE ROW\n\nARRIVALS TAPE 1 OF 5\n“WELCOME HOME”', dur: 4 },
    { card: 'FOR NEW ARRIVALS AGED 4 – 12\n\nIF YOU ARE WATCHING THIS\nYOU HAVE ALREADY BEEN CHOSEN', dur: 4.5 },
    { from: [1.2, 1.6, 22], to: [1.2, 1.6, 9], at: [0, 1.6, -40], dur: 14, ct: [-4.9, -26], say: [[.6, A, 'welcome to maple row. you were cold. you were hungry. somebody was shouting.'], [7.4, A, 'none of that is here. the caretaker chose you because nobody was looking.']] },
    { from: [-2.2, 1.5, 7], to: [2.2, 1.5, 7], at: [9, 1.8, 0], dur: 11, say: [[.5, A, 'this house is yours. ask for anything. it will be there in the morning.'], [5.8, A, 'it is always the afternoon. the lights are always on.']] },
    { from: [0, 1.6, -2], to: [0, 1.6, -7], at: [0, 1.7, -40], dur: 11, ct: [0, -27], glitch: .25, say: [[.5, A, 'there is one rule. be happy.'], [3.6, A, 'if you are not happy, do not say so where the caretaker can hear.'], [8, K, 'where is my mum?']] },
    { card: 'RULE 1   BE HAPPY\nRULE 2   ASK FOR ANYTHING\nRULE 3   DO NOT ASK TO LEAVE\n\nTHERE IS NO RULE 4', dur: 5.5 },
    { card: 'A HOUSE WITH ITS LIGHT OFF\nIS NOT EMPTY\n\nDO NOT KNOCK', dur: 4.5 } ] },
  { title: 'TAPE 02\nEVERYTHING YOU WANT', look: 3, shots: [
    { card: 'ARRIVALS TAPE 2 OF 5\n“EVERYTHING YOU WANT”', dur: 3.5 },
    { card: 'COUNTY CHILD SERVICES · FILE 94-117\nMALE, AGE 8 · LAST SEEN 14 OCT, 4:00 PM\nHOME VISITS MISSED: 6\n\nNO REPORT FILED BY FAMILY', dur: 6, look: 5 },
    { from: [-79, 1.6, 22], to: [-79, 1.6, 6], at: [-97, 2, -12], dur: 13, ct: [-110, -16], look: 3, say: [[.6, A, 'the water is always warm. nobody here has ever been hurt.'], [5.8, A, 'one resident asked for the sea. so there is a whale.']] },
    { from: [-84, .9, 4], to: [-84, .9, -3], at: [-98, 2.6, 2], dur: 11, say: [[.5, K, 'is it real?'], [2.6, A, 'it is better than real. real is where your arm was broken.'], [7.6, A, 'you may have this instead. for ever.']] },
    { from: [-79, 1.6, -30], to: [-79, 1.6, -27], at: [-79, 1.7, 0], dur: 10, ct: [-79, -15], glitch: .5, look: 2, say: [[.6, A, 'some residents say the cake tastes of nothing. they are mistaken. they are no longer'], [6.4, K, 'i can’t feel the water.']] },
    { card: 'YOU ARE HAPPY HERE\n\nSAY IT', dur: 4 } ] },
  { title: 'TAPE 03\nCOMPLAINTS', look: 4, shots: [
    { card: 'ARRIVALS TAPE 3 OF 5\n“COMPLAINTS”\n\nCORRIDOR B · ROOMS 204 – 204', dur: 4 },
    { from: [67, 1.5, 40], to: [79, 1.5, 40], at: [115, 1.4, 40], dur: 12, ct: [108, 40], say: [[.6, A, 'complaints are heard in room two oh four. every room is two oh four.'], [6.2, A, 'the caretaker hears every complaint in person. afterwards the']] },
    { from: [85, 1.5, 40], to: [85, 1.5, 40], at: [115, 1.4, 40], dur: 12, ct: [96, 40], glitch: .6, say: [[1, C, 'she said she missed her mother. her mother hit her.'], [5.4, C, 'he said none of it was real. i gave him everything he asked for.'], [10, C, 'i listened.']] },
    { card: 'COMPLAINT FORM 204\n\nNAME  ____________\nI AM NOT HAPPY BECAUSE  ____________\n\nRECEIVED BY: THE CARETAKER\nOUTCOME: LIGHT OFF', dur: 6 },
    { from: [85, 1.5, 40], to: [85, 1.5, 40], at: [115, 1.5, 40], dur: 8, ct: [88, 40], glitch: .9, look: 5, say: [[.6, C, 'one shoe. one towel. one name inside a collar.'], [5, C, 'then i turned their lights off.']] },
    { card: 'COMPLAINTS RECEIVED THIS AFTERNOON\n\n0', dur: 4 } ] },
  { title: 'TAPE 04\nLONG-TERM RESIDENTS', look: 5, shots: [
    { card: 'ARRIVALS TAPE 4 OF\n\n“LONG-TERM RESIDENTS”', dur: 3.5 },
    { card: 'RESIDENT RECORD · No. 3 MAPLE ROW\n\nARRIVED: AGE 7\nAFTERNOONS SERVED: 40,177\nREQUESTS GRANTED: ALL\nCOMPLAINTS: 0', dur: 6 },
    { from: [69.2, 1.6, -58.6], to: [70.8, 1.5, -59.2], at: [75, .9, -60.6], dur: 13, glitch: .3, say: [[.8, O, 'i was seven when he brought me. the bed still fits a boy of seven.'], [6.6, O, 'i have had forty thousand afternoons. every one of them was perfect.']] },
    { from: [74.2, 1.35, -55.6], to: [73.6, 1.35, -56.6], at: [71.6, 1.5, -62.4], dur: 12, ct: [70.4, -63.3], glitch: .4, say: [[.6, O, 'my hands are old. nobody told my hands it was pretend.'], [5.6, O, 'i am not complaining.'], [8, C, 'outside, nobody came for him. i counted the days. then i stopped counting.']] },
    { from: [53, 1.6, -104], to: [56.5, 1.6, -104], at: [79, 10.6, -104], dur: 12, ct: [80.6, -104], look: 2, glitch: .5, say: [[.6, O, 'there is a way back. up the stairs. it is cold there and it hurts.'], [6.4, O, 'i have never climbed it. is that the same as choosing to stay?']] },
    { card: 'HE WAS HAPPY\n\nWAS HE WRONG?', dur: 4 } ] },
  { title: 'TAPE 05\nRECESS', look: 1, shots: [
    { card: 'ARRIVALS TAPE 5 OF 5\n“RECESS”', dur: 3.5 },
    { from: [72, 1.5, 91], to: [72, 1.5, 95], at: [72, 1.7, 100], dur: 13, say: [[.6, C, 'out there you were hungry. in here you have everything.'], [5.6, C, 'tell me which one is real. then tell me why that matters more than being warm.']] },
    { from: [77, 1.4, 96], to: [76, 1.4, 96.5], at: [65.5, 1.3, 101.5], dur: 11, ct: [62.4, 104.6], glitch: .7, look: 5, bell: 7.5, say: [[.6, K, 'i want to go home.'], [3.4, C, 'home is where they hurt you.'], [6, K, 'it was mine.']] },
    { card: 'QUESTION FOR THE VIEWER\n\nA  WARM, FED, LOVED, AND NONE OF IT REAL\nB  COLD, HUNGRY, HURT, AND YOURS\n\nYOU HAVE UNTIL THE BELL', dur: 6.5, look: 5 },
    { from: [0, 1.6, 2], to: [0, 1.6, 0], at: [0, 1.7, -30], dur: 10, ct: [0, -14], look: 0, clock: '', say: [[.8, C, 'that is a complaint.'], [3.6, C, 'i only wanted a full street. i only wanted them to be looked after.']] },
    { from: [0, 1.6, 0], to: [0, 1.6, 0], at: [0, 2.1, -30], dur: 6, ct: [.15, -1.9], look: 0, clock: '', say: [[.5, C, 'i am sorry.'], [2.6, C, 'lights off.']] },
    { card: 'VACANCY AT No. 9 MAPLE ROW\n\nWOULD YOU HAVE STAYED?', dur: 6 } ] },
];
let tape = null;
const tp = new THREE.Vector3(), tl = new THREE.Vector3();
function playTape(i) {
  if (!TAPES[i]) return; startAudio(); paused = true; flashlight.intensity = 0;
  $('menu').style.opacity = 0; $('menu').style.pointerEvents = 'none'; $('dot').style.opacity = 0; if (document.pointerLockElement) document.exitPointerLock();
  tape = { def: TAPES[i], n: i, si: -1, t: 0, clock: 0, said: 0 }; setLook(TAPES[i].look); $('tapehud').style.display = 'block'; nextShot();
}
function nextShot() {
  tape.si++; const s = tape.def.shots[tape.si]; if (!s) return endTape();
  tape.t = 0; tape.said = 0; if (s.look != null) setLook(s.look); dream.uniforms.uTrack.value = 1;
  const card = $('tapecard'); card.style.display = s.card ? 'flex' : 'none'; card.textContent = s.card || '';
  $('tapehud').style.opacity = s.clock === '' ? 0 : 1; $('tapeclock').textContent = s.clock || '4:00 PM';
  setCaption(null); capHold = 0; ctPlace(...(s.ct || [null]));
  if (s.from) { player.x = s.from[0]; player.z = s.from[2]; updateWrap(); }
}
function endTape() { tape = null; $('tapecard').style.display = 'none'; $('tapehud').style.display = 'none'; dream.uniforms.uTrack.value = 0; setLook(0); setCaption(null); caretaker.visible = true; goTo(curPlace); started ? pause() : ($('menu').style.opacity = 1, $('menu').style.pointerEvents = 'auto'); }
function tapeFrame(dt, t) {
  const s = tape.def.shots[tape.si]; tape.t += dt; tape.clock += dt;
  const u = dream.uniforms.uTrack; u.value = Math.max(s.glitch ? s.glitch * (.25 + .75 * Math.max(0, Math.sin(t * 1.7) * Math.sin(t * .63))) : 0, u.value - dt * 2.2);
  const m = Math.floor(tape.clock / 60), sec = Math.floor(tape.clock % 60); $('tapecount').textContent = `SP  0:${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}`;
  if (s.from) {
    const k = Math.min(1, tape.t / s.dur), e = k * k * (3 - 2 * k);
    player.x = s.from[0] + (s.to[0] - s.from[0]) * e; player.z = s.from[2] + (s.to[2] - s.from[2]) * e; player.y = groundHeight(player.x, player.z); player.vy = 0;
    const h = s.from[1] + (s.to[1] - s.from[1]) * e;
    camera.position.set(player.x + Math.sin(t * .9) * .012, player.y + h + Math.sin(t * 1.3) * .01, player.z);
    camera.lookAt(tl.set(s.at[0] + Math.sin(t * .7) * .15, groundHeight(s.from[0], s.from[2]) + s.at[1] + Math.sin(t * 1.1) * .08, s.at[2]));
    camera.rotation.z += Math.sin(t * .5) * .006;
    if (s.bell && tape.t > s.bell && !tape.rang) { tape.rang = 1; capBells.push(tape.clock); try { chime(); } catch (e2) {} }
  }
  while (s.say && tape.said < s.say.length && tape.t >= s.say[tape.said][0]) { const [, v, line] = s.say[tape.said++]; say(line, v); }
  if (tape.t >= s.dur) nextShot();
}
document.querySelectorAll('[data-tape]').forEach(b => b.addEventListener('click', e => { e.stopPropagation(); playTape(+b.dataset.tape); }));
function frame() {
  if (CAPTURE) return;
  const dt = Math.min(clock.getDelta(), .05);
  step(dt, clock.elapsedTime);
  if (tape) tapeFrame(dt, clock.elapsedTime);
  composer.render();
  requestAnimationFrame(frame);
}
window.__dream = { step, player, doors, scene, camera, renderer, PLACES, goTo, resume, pause, get state() { return { started, paused }; }, models, sunDir, colliders, zones, groundHeight, GI, playTape, endTape, setLook, speak, say, TAPES, TAPE_LOOKS, VOICES, tapeFrame, capFrame, capLines, capBells, renderAudio, get tape() { return tape; }, get caretaker() { return caretaker; }, get audio() { return actx; } };
build().then(() => {
  goTo(PLACES[0]);
  renderer.compile(scene, camera);
  frame();
  setTimeout(() => { $('loader').style.opacity = 0; setTimeout(() => $('loader').remove(), 1300); }, 300);
}).catch(e => { console.error(e); $('loadmsg').textContent = 'Something went wrong: ' + e.message; });
