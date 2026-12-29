/**
 * [主角模型] 做角色用的小工具（在 Node 執行，遊戲本身不會用到）：讀人體模型、三角網格處理、輸出 GLB。
 * 人體的基礎資料來自 MakeHuman（CC0），放在 data/raw-hero（不放上 GitHub；清單見 README.md）。
 */
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

export const RAW = path.join(path.dirname(fileURLToPath(import.meta.url)), '../../data/raw-hero');
export const lerp = (a, b, t) => a + (b - a) * t;
export const clamp = (v, a = 0, b = 1) => Math.max(a, Math.min(b, v));
export const ss = (a, b, t) => {
  const k = clamp((t - a) / (b - a));
  return k * k * (3 - 2 * k);
};
export const gauss = (t) => Math.exp(-t * t);
export function random(seed) {
  let s = seed >>> 0;
  const next = () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  next.state = (to) => (to === undefined ? s : (s = to)); // 記住、還原（試算一次再重來）
  return next;
}
/** 3D 平滑雜訊（-1～1） */
const hash = (x, y, z) => {
  let h = Math.imul(x, 374761393) ^ Math.imul(y, 668265263) ^ Math.imul(z, 1274126177);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 2147483648 - 1;
};
export function noise(x, y, z) {
  const X = Math.floor(x);
  const Y = Math.floor(y);
  const Z = Math.floor(z);
  const f = (t) => t * t * (3 - 2 * t);
  const u = f(x - X);
  const v = f(y - Y);
  const w = f(z - Z);
  let r = 0;
  for (let i = 0; i < 8; i++) r += hash(X + (i & 1), Y + ((i >> 1) & 1), Z + (i >> 2)) * (i & 1 ? u : 1 - u) * (i & 2 ? v : 1 - v) * (i & 4 ? w : 1 - w);
  return r;
}

export const V = {
  add: (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]],
  sub: (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]],
  mul: (a, s) => [a[0] * s, a[1] * s, a[2] * s],
  mad: (a, b, s) => [a[0] + b[0] * s, a[1] + b[1] * s, a[2] + b[2] * s],
  dot: (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2],
  cross: (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]],
  len: (a) => Math.hypot(a[0], a[1], a[2]),
  norm: (a) => {
    const l = Math.hypot(a[0], a[1], a[2]) || 1;
    return [a[0] / l, a[1] / l, a[2] / l];
  },
  mix: (a, b, t) => [lerp(a[0], b[0], t), lerp(a[1], b[1], t), lerp(a[2], b[2], t)],
  dist: (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]),
};

/** 四元數 [x, y, z, w] */
export const Q = {
  id: [0, 0, 0, 1],
  axis: (n, a) => {
    const s = Math.sin(a / 2);
    return [n[0] * s, n[1] * s, n[2] * s, Math.cos(a / 2)];
  },
  mul: (a, b) => [
    a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1],
    a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0],
    a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3],
    a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2],
  ],
  inv: (q) => [-q[0], -q[1], -q[2], q[3]],
  rot: (q, v) => {
    const t = V.mul(V.cross(q, v), 2);
    return V.add(V.add(v, V.mul(t, q[3])), V.cross(q, t));
  },
  /** 把方向 a 轉到 b 的最小旋轉 */
  between: (a, b) => {
    const c = V.cross(a, b);
    const q = [c[0], c[1], c[2], 1 + V.dot(a, b)];
    const l = Math.hypot(...q);
    return q.map((v) => v / l);
  },
};

// ---------------------------------------------------------------------------
// MakeHuman 的資料

export function readObj() {
  const pos = [];
  const uv = [];
  const faces = []; // { g, v: [..], t: [..] }
  const groups = {};
  let g = '';
  for (const line of fs.readFileSync(path.join(RAW, '3dobjs/base.obj'), 'utf8').split('\n')) {
    const p = line.trim().split(/\s+/);
    if (p[0] === 'v') pos.push([+p[1], +p[2], +p[3]]);
    else if (p[0] === 'vt') uv.push([+p[1], +p[2]]);
    else if (p[0] === 'g') g = p[1];
    else if (p[0] === 'f') {
      const v = [];
      const t = [];
      for (const s of p.slice(1)) {
        const [a, b] = s.split('/');
        v.push(+a - 1);
        t.push(+b - 1);
      }
      faces.push({ g, v, t });
      const set = (groups[g] ??= new Set());
      for (const i of v) set.add(i);
    }
  }
  return { pos, uv, faces, groups };
}

export function applyTarget(pos, name, k) {
  if (!k) return;
  for (const line of fs.readFileSync(path.join(RAW, 'targets', `${name}.target`), 'utf8').split('\n')) {
    if (!line || line[0] === '#') continue;
    const p = line.trim().split(/\s+/);
    if (p.length < 4) continue;
    const q = pos[+p[0]];
    q[0] += +p[1] * k;
    q[1] += +p[2] * k;
    q[2] += +p[3] * k;
  }
}

export const readWeights = () => JSON.parse(fs.readFileSync(path.join(RAW, 'rigs/default_weights.mhw'), 'utf8')).weights;

// ---------------------------------------------------------------------------
// 三角網格：{ pos: [[x,y,z]], uv: [[u,v]] | null, idx: [a,b,c, ...], skin: [{ 骨頭: 權重 }] }

export function normals(mesh, weld = false) {
  const n = mesh.pos.map(() => [0, 0, 0]);
  const key = weld ? weldMap(mesh.pos) : null;
  const at = (i) => (key ? key[i] : i);
  for (let i = 0; i < mesh.idx.length; i += 3) {
    const [a, b, c] = [mesh.idx[i], mesh.idx[i + 1], mesh.idx[i + 2]];
    const f = V.cross(V.sub(mesh.pos[b], mesh.pos[a]), V.sub(mesh.pos[c], mesh.pos[a]));
    for (const k of [a, b, c]) {
      const q = n[at(k)];
      q[0] += f[0];
      q[1] += f[1];
      q[2] += f[2];
    }
  }
  return n.map((_, i) => V.norm(n[at(i)]));
}

/** 位置一樣的頂點（UV 接縫）對應到同一個 */
export function weldMap(pos, eps = 1e-5) {
  const map = new Map();
  return pos.map((p, i) => {
    const k = `${Math.round(p[0] / eps)},${Math.round(p[1] / eps)},${Math.round(p[2] / eps)}`;
    if (!map.has(k)) map.set(k, i);
    return map.get(k);
  });
}

/** Loop 細分（邊界保持形狀）：一個三角形變四個 */
export function subdivide(mesh, { smooth = true } = {}) {
  const { pos, uv, idx, skin } = mesh;
  const edges = new Map();
  const key = (a, b) => (a < b ? a * 1e6 + b : b * 1e6 + a);
  const out = { pos: pos.map((p) => [...p]), uv: uv ? uv.map((p) => [...p]) : null, idx: [], skin: skin ? [...skin] : null };
  const adj = pos.map(() => new Set());
  for (let i = 0; i < idx.length; i += 3) {
    for (let k = 0; k < 3; k++) {
      const a = idx[i + k];
      const b = idx[i + ((k + 1) % 3)];
      const c = idx[i + ((k + 2) % 3)];
      const e = edges.get(key(a, b)) ?? { a, b, o: [], id: -1 };
      e.o.push(c);
      edges.set(key(a, b), e);
      adj[a].add(b);
      adj[b].add(a);
    }
  }
  const rim = pos.map(() => []);
  for (const e of edges.values()) {
    e.id = out.pos.length;
    const m = V.mix(pos[e.a], pos[e.b], 0.5);
    if (smooth && e.o.length === 2) {
      const o = V.mix(pos[e.o[0]], pos[e.o[1]], 0.5);
      out.pos.push(V.mix(m, o, 0.25));
    } else {
      out.pos.push(m);
      if (e.o.length === 1) {
        rim[e.a].push(e.b);
        rim[e.b].push(e.a);
      }
    }
    if (uv) out.uv.push([(uv[e.a][0] + uv[e.b][0]) / 2, (uv[e.a][1] + uv[e.b][1]) / 2]);
    if (skin) out.skin.push(mixSkin([[skin[e.a], 0.5], [skin[e.b], 0.5]]));
  }
  if (smooth) pos.forEach((p, i) => {
    if (rim[i].length) {
      if (rim[i].length === 2) out.pos[i] = V.add(V.mul(p, 0.75), V.mul(V.add(pos[rim[i][0]], pos[rim[i][1]]), 0.125));
      return;
    }
    const n = adj[i].size;
    if (!n) return;
    const c = 3 / 8 + Math.cos((2 * Math.PI) / n) / 4;
    const beta = (5 / 8 - c * c) / n;
    let s = V.mul(p, 1 - n * beta);
    for (const j of adj[i]) s = V.mad(s, pos[j], beta);
    out.pos[i] = s;
  });
  for (let i = 0; i < idx.length; i += 3) {
    const [a, b, c] = [idx[i], idx[i + 1], idx[i + 2]];
    const x = edges.get(key(a, b)).id;
    const y = edges.get(key(b, c)).id;
    const z = edges.get(key(c, a)).id;
    out.idx.push(a, x, z, x, b, y, z, y, c, x, y, z);
  }
  return out;
}

export function mixSkin(list) {
  const r = {};
  for (const [w, k] of list) for (const b in w) r[b] = (r[b] ?? 0) + w[b] * k;
  return r;
}

/** 只留下 keep(三角形的三個頂點編號) 的面，丟掉沒用到的頂點 */
export function filter(mesh, keep) {
  const map = new Map();
  const out = { pos: [], uv: mesh.uv ? [] : null, idx: [], skin: mesh.skin ? [] : null, src: [] };
  for (let i = 0; i < mesh.idx.length; i += 3) {
    const t = [mesh.idx[i], mesh.idx[i + 1], mesh.idx[i + 2]];
    if (!keep(...t)) continue;
    for (const v of t) {
      if (!map.has(v)) {
        map.set(v, out.pos.length);
        out.pos.push([...mesh.pos[v]]);
        if (out.uv) out.uv.push([...mesh.uv[v]]);
        if (out.skin) out.skin.push(mesh.skin[v]);
        out.src.push(v);
      }
      out.idx.push(map.get(v));
    }
  }
  return out;
}

/** 沿著 f = 0 切開，留下 f > 0 的那一邊（f 對每個頂點算好） */
export function clip(mesh, f) {
  const pos = mesh.pos.map((p) => [...p]);
  const uv = mesh.uv ? mesh.uv.map((p) => [...p]) : null;
  const skin = mesh.skin ? [...mesh.skin] : null;
  const val = pos.map((p, i) => f(p, i));
  // 很靠近切線的頂點先移到線上，才不會切出細長的三角形
  const near = val.map(() => null);
  for (let i = 0; i < mesh.idx.length; i += 3) for (let k = 0; k < 3; k++) {
    const a = mesh.idx[i + k];
    const b = mesh.idx[i + ((k + 1) % 3)];
    if (val[a] * val[b] >= 0) continue;
    const t = val[a] / (val[a] - val[b]);
    if (t < 0.28 && (!near[a] || near[a][1] > t)) near[a] = [b, t];
    if (t > 0.72 && (!near[b] || near[b][1] > 1 - t)) near[b] = [a, 1 - t];
  }
  near.forEach((n, i) => {
    if (!n) return;
    pos[i] = V.mix(mesh.pos[i], mesh.pos[n[0]], n[1]);
    if (uv) uv[i] = [lerp(mesh.uv[i][0], mesh.uv[n[0]][0], n[1]), lerp(mesh.uv[i][1], mesh.uv[n[0]][1], n[1])];
    val[i] = 0;
  });
  const cut = new Map();
  const mid = (a, b) => {
    const k = a < b ? `${a},${b}` : `${b},${a}`;
    if (!cut.has(k)) {
      const t = val[a] / (val[a] - val[b]);
      pos.push(V.mix(pos[a], pos[b], t));
      if (uv) uv.push([lerp(uv[a][0], uv[b][0], t), lerp(uv[a][1], uv[b][1], t)]);
      if (skin) skin.push(mixSkin([[skin[a], 1 - t], [skin[b], t]]));
      cut.set(k, pos.length - 1);
    }
    return cut.get(k);
  };
  const idx = [];
  for (let i = 0; i < mesh.idx.length; i += 3) {
    const t = [mesh.idx[i], mesh.idx[i + 1], mesh.idx[i + 2]];
    if (t.every((v) => val[v] <= 0)) continue;
    const poly = [];
    for (let k = 0; k < 3; k++) {
      const a = t[k];
      const b = t[(k + 1) % 3];
      if (val[a] >= 0) poly.push(a);
      if (val[a] * val[b] < 0) poly.push(mid(a, b));
    }
    for (let k = 1; k + 1 < poly.length; k++) idx.push(poly[0], poly[k], poly[k + 1]);
  }
  return filter({ pos, uv, idx, skin }, () => true);
}

/** 邊界（只屬於一個三角形的邊）串成一圈一圈，方向和面一致 */
export function loops(mesh) {
  const next = new Map();
  const seen = new Set();
  for (let i = 0; i < mesh.idx.length; i += 3) for (let k = 0; k < 3; k++) seen.add(`${mesh.idx[i + k]},${mesh.idx[i + ((k + 1) % 3)]}`);
  for (const e of seen) {
    const [a, b] = e.split(',').map(Number);
    if (!seen.has(`${b},${a}`)) next.set(a, b);
  }
  const out = [];
  while (next.size) {
    const start = next.keys().next().value;
    const loop = [];
    let v = start;
    while (next.has(v)) {
      loop.push(v);
      const n = next.get(v);
      next.delete(v);
      v = n;
    }
    out.push({ v: loop, closed: v === start });
  }
  return out;
}

export function merge(list) {
  const out = { pos: [], uv: [], idx: [], skin: [], nor: list.some((m) => m.nor) ? [] : null };
  for (const m of list) {
    const o = out.pos.length;
    for (const p of m.pos) out.pos.push(p);
    for (let i = 0; i < m.pos.length; i++) out.uv.push(m.uv?.[i] ?? [0, 0]);
    for (const s of m.skin) out.skin.push(s);
    for (const i of m.idx) out.idx.push(i + o);
    if (out.nor) for (const n of m.nor ?? normals(m)) out.nor.push(n);
  }
  return out;
}

/** 空間格子：找最近的頂點 */
export class Near {
  constructor(pos, size = 0.03) {
    this.pos = pos;
    this.size = size;
    this.map = new Map();
    pos.forEach((p, i) => {
      const k = this._k(p.map((v) => Math.floor(v / size)));
      if (!this.map.has(k)) this.map.set(k, []);
      this.map.get(k).push(i);
    });
  }

  _k(c) {
    return (c[0] + 512) * 1048576 + (c[1] + 512) * 1024 + (c[2] + 512);
  }

  /** 最近的 n 個 [編號, 距離] */
  find(p, n = 1, limit = 12) {
    const c = p.map((v) => Math.floor(v / this.size));
    let best = [];
    for (let r = 0; r <= limit; r++) {
      if (best.length >= n && best[n - 1][1] <= (r - 1) * this.size) break;
      for (let x = -r; x <= r; x++) for (let y = -r; y <= r; y++) for (let z = -r; z <= r; z++) {
        if (Math.max(Math.abs(x), Math.abs(y), Math.abs(z)) !== r) continue;
        for (const i of this.map.get(this._k([c[0] + x, c[1] + y, c[2] + z])) ?? []) {
          const d = V.dist(p, this.pos[i]);
          if (best.length < n || d < best[best.length - 1][1]) {
            best.push([i, d]);
            best.sort((a, b) => a[1] - b[1]);
            if (best.length > n) best.length = n;
          }
        }
      }
    }
    return best;
  }
}

// ---------------------------------------------------------------------------
// 輸出

export function png(width, height, data, channels = 3) {
  const chunk = (type, body) => {
    const b = Buffer.alloc(body.length + 12);
    b.writeUInt32BE(body.length, 0);
    b.write(type, 4, 'latin1');
    body.copy(b, 8);
    b.writeUInt32BE(zlib.crc32(b.subarray(4, body.length + 8)) >>> 0, body.length + 8);
    return b;
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(width, 0);
  head.writeUInt32BE(height, 4);
  head[8] = 8;
  head[9] = { 1: 0, 3: 2, 4: 6 }[channels];
  const row = width * channels;
  const raw = Buffer.alloc((row + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (row + 1)] = 4; // Paeth
    for (let x = 0; x < row; x++) {
      const o = y * row + x;
      const a = x >= channels ? data[o - channels] : 0;
      const b = y ? data[o - row] : 0;
      const c = x >= channels && y ? data[o - row - channels] : 0;
      const p = a + b - c;
      const pa = Math.abs(p - a);
      const pb = Math.abs(p - b);
      const pc = Math.abs(p - c);
      raw[y * (row + 1) + 1 + x] = (data[o] - (pa <= pb && pa <= pc ? a : pb <= pc ? b : c)) & 255;
    }
  }
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', head), chunk('IDAT', zlib.deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0))]);
}

/**
 * GLB：parts = [{ name, material, mesh, morphs: { 名字: [[dx,dy,dz]…] } }]，bones = [{ name, parent, pos, quat }]（世界座標的綁定姿勢）。
 * 位置用 16 位元整數（KHR_mesh_quantization）、法線用 8 位元，檔案小很多，three.js 直接看得懂。
 */
export function writeGlb(file, { parts, bones, images = {}, materials = {}, extras = {} }) {
  const bin = [];
  let size = 0;
  const views = [];
  const accessors = [];
  const push = (buffer, target, stride) => {
    const pad = (4 - (size % 4)) % 4;
    if (pad) {
      bin.push(Buffer.alloc(pad));
      size += pad;
    }
    views.push({ buffer: 0, byteOffset: size, byteLength: buffer.length, ...(target ? { target } : {}), ...(stride ? { byteStride: stride } : {}) });
    bin.push(buffer);
    size += buffer.length;
    return views.length - 1;
  };
  const buf = (typed) => Buffer.from(typed.buffer, typed.byteOffset, typed.byteLength);
  const boneId = new Map(bones.map((b, i) => [b.name, i]));
  const imageIds = {};
  const gltf = {
    asset: { version: '2.0', generator: 'GO CITY tools/hero (base body: MakeHuman, CC0)' },
    extensionsUsed: ['KHR_mesh_quantization'],
    extensionsRequired: ['KHR_mesh_quantization'],
    scene: 0,
    nodes: [],
    meshes: [],
    materials: [],
    skins: [],
    images: [],
    textures: [],
    samplers: [{ magFilter: 9729, minFilter: 9987, wrapS: 10497, wrapT: 10497 }],
  };
  for (const [name, data] of Object.entries(images)) {
    imageIds[name] = gltf.images.length;
    gltf.images.push({ name, mimeType: 'image/png', bufferView: push(data) });
    gltf.textures.push({ name, source: imageIds[name], sampler: 0 });
  }
  const matIds = {};
  const material = (name) => {
    if (matIds[name] === undefined) {
      const m = materials[name] ?? {};
      matIds[name] = gltf.materials.length;
      gltf.materials.push({
        name,
        doubleSided: Boolean(m.doubleSided),
        pbrMetallicRoughness: { baseColorFactor: [...(m.color ?? [1, 1, 1]), 1], metallicFactor: m.metalness ?? 0, roughnessFactor: m.roughness ?? 0.8, ...(m.map ? { baseColorTexture: { index: imageIds[m.map] } } : {}) },
        ...(m.normal ? { normalTexture: { index: imageIds[m.normal] } } : {}),
      });
    }
    return matIds[name];
  };
  const local = (b) => {
    if (b.parent === null) return { p: b.pos, q: b.quat };
    const o = bones[boneId.get(b.parent)];
    const inv = Q.inv(o.quat);
    return { p: Q.rot(inv, V.sub(b.pos, o.pos)), q: Q.mul(inv, b.quat) };
  };
  bones.forEach((b, i) => {
    const l = local(b);
    const children = bones.map((c, k) => (c.parent === b.name ? k : -1)).filter((k) => k >= 0);
    gltf.nodes[i] = { name: b.name, translation: l.p, rotation: l.q, ...(children.length ? { children } : {}) };
  });
  const ibm = new Float32Array(bones.length * 16);
  bones.forEach((b, i) => {
    const q = Q.inv(b.quat);
    const cols = [Q.rot(q, [1, 0, 0]), Q.rot(q, [0, 1, 0]), Q.rot(q, [0, 0, 1]), V.mul(Q.rot(q, b.pos), -1)];
    cols.forEach((c, k) => ibm.set([...c, k === 3 ? 1 : 0], i * 16 + k * 4));
  });
  accessors.push({ bufferView: push(buf(ibm)), componentType: 5126, count: bones.length, type: 'MAT4' });
  gltf.skins.push({ joints: bones.map((_, i) => i), inverseBindMatrices: 0, skeleton: 0 });

  // 所有零件共用同一個位置縮放，貼合的地方才不會有縫
  let extent = 0;
  for (const { mesh } of parts) for (const p of mesh.pos) extent = Math.max(extent, Math.abs(p[0]), Math.abs(p[1] - 0.9), Math.abs(p[2]));
  const scale = extent / 32767;
  const roots = [0];
  for (const part of parts) {
    const { mesh } = part;
    const n = mesh.pos.length;
    const nor = mesh.nor ?? normals(mesh);
    const P = new Int16Array(n * 4);
    const N = new Int8Array(n * 4);
    const J = new Uint8Array(n * 4);
    const W = new Uint8Array(n * 4);
    const T = new Float32Array(n * 2);
    const lo = [1e9, 1e9, 1e9];
    const hi = [-1e9, -1e9, -1e9];
    for (let i = 0; i < n; i++) {
      const p = mesh.pos[i];
      for (let k = 0; k < 3; k++) {
        const v = Math.round((p[k] - (k === 1 ? 0.9 : 0)) / scale);
        P[i * 4 + k] = v;
        lo[k] = Math.min(lo[k], v);
        hi[k] = Math.max(hi[k], v);
        N[i * 4 + k] = Math.round(nor[i][k] * 127);
      }
      const list = Object.entries(mesh.skin[i]).sort((a, b) => b[1] - a[1]).slice(0, 4);
      const sum = list.reduce((a, b) => a + b[1], 0) || 1;
      let left = 255;
      list.forEach(([bone, w], k) => {
        const id = boneId.get(bone);
        if (id === undefined) throw new Error(`沒有這根骨頭：${bone}`);
        J[i * 4 + k] = id;
        W[i * 4 + k] = Math.min(left, Math.round((w / sum) * 255));
        left -= W[i * 4 + k];
      });
      W[i * 4] += left;
      T[i * 2] = mesh.uv?.[i]?.[0] ?? 0;
      T[i * 2 + 1] = mesh.uv?.[i]?.[1] ?? 0;
    }
    const acc = (typed, componentType, type, target, extra = {}, stride) => {
      accessors.push({ bufferView: push(buf(typed), target, stride), componentType, count: type === 'SCALAR' ? typed.length : n, type, ...extra });
      return accessors.length - 1;
    };
    const attributes = {
      POSITION: acc(P, 5122, 'VEC3', 34962, { min: lo, max: hi }, 8),
      NORMAL: acc(N, 5120, 'VEC3', 34962, { normalized: true }, 4),
      TEXCOORD_0: acc(T, 5126, 'VEC2', 34962),
      JOINTS_0: acc(J, 5121, 'VEC4', 34962),
      WEIGHTS_0: acc(W, 5121, 'VEC4', 34962, { normalized: true }),
    };
    if (mesh.col) {
      const C = new Uint8Array(n * 4).fill(255);
      mesh.col.forEach((c, i) => C.set(c.map((v) => Math.round(clamp(v) * 255)), i * 4));
      attributes.COLOR_0 = acc(C, 5121, 'VEC4', 34962, { normalized: true });
    }
    const primitive = { attributes, indices: acc(n < 65536 ? new Uint16Array(mesh.idx) : new Uint32Array(mesh.idx), n < 65536 ? 5123 : 5125, 'SCALAR', 34963), material: material(part.material) };
    const names = Object.keys(part.morphs ?? {});
    if (names.length) primitive.targets = names.map((name) => {
      const D = new Int16Array(n * 4);
      const a = [0, 0, 0];
      const b = [0, 0, 0];
      part.morphs[name].forEach((d, i) => d.forEach((v, k) => {
        const s = Math.round(v / scale);
        D[i * 4 + k] = s;
        a[k] = Math.min(a[k], s);
        b[k] = Math.max(b[k], s);
      }));
      return { POSITION: acc(D, 5122, 'VEC3', 34962, { min: a, max: b }, 8) };
    });
    gltf.meshes.push({ name: part.name, primitives: [primitive], ...(names.length ? { extras: { targetNames: names } } : {}) });
    roots.push(gltf.nodes.length);
    gltf.nodes.push({ name: part.name, mesh: gltf.meshes.length - 1, skin: 0 });
  }
  // 骨頭的矩陣要把整數換回公尺
  for (let i = 0; i < bones.length; i++) {
    const m = ibm.subarray(i * 16, i * 16 + 16);
    for (let k = 0; k < 3; k++) m[12 + k] += m[4 + k] * 0.9;
    for (let c = 0; c < 3; c++) for (let k = 0; k < 3; k++) m[c * 4 + k] *= scale;
  }
  gltf.scenes = [{ nodes: roots, extras }];
  if (!gltf.images.length) for (const k of ['images', 'textures', 'samplers']) delete gltf[k];
  gltf.accessors = accessors;
  gltf.bufferViews = views;
  // ibm 是最先放進去的，內容剛剛改過，直接沿用同一塊記憶體
  const body = Buffer.concat(bin);
  gltf.buffers = [{ byteLength: body.length }];
  let json = Buffer.from(JSON.stringify(gltf));
  json = Buffer.concat([json, Buffer.alloc((4 - (json.length % 4)) % 4, 32)]);
  const tail = Buffer.alloc((4 - (body.length % 4)) % 4);
  const head = Buffer.alloc(12);
  head.write('glTF', 0, 'latin1');
  head.writeUInt32LE(2, 4);
  head.writeUInt32LE(12 + 8 + json.length + 8 + body.length + tail.length, 8);
  const h = (len, type) => {
    const b = Buffer.alloc(8);
    b.writeUInt32LE(len, 0);
    b.writeUInt32LE(type, 4);
    return b;
  };
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, Buffer.concat([head, h(json.length, 0x4e4f534a), json, h(body.length + tail.length, 0x004e4942), body, tail]));
  return { bytes: 28 + json.length + body.length, triangles: parts.map((p) => [p.name, p.mesh.idx.length / 3]) };
}
