import { ShapeUtils, Vector2 } from 'three';
import { normalize, ringXAt } from './geometry.js';

/**
 * 超跑外型工具：
 *   warpZ       把整台車的零件一起往後（往前）掃，做出尖的車頭、圓的車尾（俯視的弧度）
 *   face        車頭、車尾平面上任意形狀的一塊（邊緣加密，掃過之後是平順的曲面）
 *   recess      往內凹的開口（四周的牆＋深處的網或黑色）
 *   foilSweep   沿著路徑掃出翼片（尾翼）
 */

/** d(x, y, z)：這一點的 z 要移動多少。法線跟著轉（只移動 z，所以只要三個偏微分） */
export function warpZ(builder, d, origin = [0, 0, 0]) {
  const e = 1e-3;
  for (const g of builder.groups.values()) {
    const { positions: p, normals: n } = g;
    for (let i = 0; i < p.length; i += 3) {
      const x = p[i] + origin[0];
      const y = p[i + 1] + origin[1];
      const z = p[i + 2] + origin[2];
      const dx = (d(x + e, y, z) - d(x - e, y, z)) / (2 * e);
      const dy = (d(x, y + e, z) - d(x, y - e, z)) / (2 * e);
      const dz = (d(x, y, z + e) - d(x, y, z - e)) / (2 * e);
      p[i + 2] += d(x, y, z);
      if (!dx && !dy && !dz) continue;
      const nz = n[i + 2] / Math.max(0.05, 1 + dz);
      const m = normalize([n[i] - dx * nz, n[i + 1] - dy * nz, nz]);
      n[i] = m[0];
      n[i + 1] = m[1];
      n[i + 2] = m[2];
    }
  }
}

/** 邊緣每 step 公尺加一個點 */
export function dense(loop, step = 0.04, closed = true) {
  const out = [];
  const n = loop.length;
  for (let k = 0; k < (closed ? n : n - 1); k++) {
    const a = loop[k];
    const b = loop[(k + 1) % n];
    const parts = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / step));
    for (let s = 0; s < parts; s++) out.push([a[0] + ((b[0] - a[0]) * s) / parts, a[1] + ((b[1] - a[1]) * s) / parts]);
  }
  if (!closed) out.push(loop[n - 1]);
  return out;
}

/** 平面上的一塊（z 固定），dir：朝向 -1（車頭）或 1（車尾） */
export function face(builder, key, loop, z, dir, uvScale = 1) {
  const pts = dense(loop);
  const g = builder.group(key);
  const base = g.count;
  for (const [x, y] of pts) g.vertex([x, y, z], [0, 0, dir], [x / uvScale, y / uvScale]);
  for (const [a, b, c] of ShapeUtils.triangulateShape(pts.map(([x, y]) => new Vector2(x, y)), [])) {
    const [A, B, C] = [pts[a], pts[b], pts[c]];
    const area = (B[0] - A[0]) * (C[1] - A[1]) - (B[1] - A[1]) * (C[0] - A[0]);
    if (area * dir > 0) g.indices.push(base + a, base + b, base + c);
    else g.indices.push(base + a, base + c, base + b);
  }
}

/** 往內凹的開口：表面在 z，往車內 depth；wall 四周、back 深處。skipX0：中線上的邊不做牆 */
export function recess(builder, loop, z, dir, depth, { wall = 'satin', back = 'mesh', uvScale = 0.12, behind = 'void' } = {}) {
  const zb = z - dir * depth;
  const pts = dense(loop);
  let area = 0;
  for (let k = 0; k < pts.length; k++) {
    const a = pts[k];
    const b = pts[(k + 1) % pts.length];
    area += a[0] * b[1] - b[0] * a[1];
  }
  const s = Math.sign(area) || 1;
  for (let k = 0; k < pts.length; k++) {
    const a = pts[k];
    const b = pts[(k + 1) % pts.length];
    if (a[0] < 1e-6 && b[0] < 1e-6) continue;
    const nx = -(b[1] - a[1]) * s;
    const ny = (b[0] - a[0]) * s;
    builder.polygon(wall, [[a[0], a[1], z], [b[0], b[1], z], [b[0], b[1], zb], [a[0], a[1], zb]], [nx, ny, 0]);
  }
  face(builder, back, loop, zb, dir, uvScale);
  if (behind) face(builder, behind, loop, zb - dir * 0.03, dir);
}

/** 斷面外框（右半邊）上，高度 y 的 x */
export const edgeX = (ring) => (y) => ringXAt(ring, y) ?? 0;

/** 右半邊外框從高度 y0 往上到中線的點列 */
export function halfFrom(ring, y0) {
  const x = ringXAt(ring, y0);
  const out = [[x, y0]];
  let started = false;
  for (const [px, py] of ring) {
    if (!started && py > y0 + 1e-4) started = true;
    if (started) out.push([px, py]);
  }
  return out.filter((p, k) => k === 0 || Math.hypot(p[0] - out[k - 1][0], p[1] - out[k - 1][1]) > 1e-4);
}

/** 開放的點列往內縮 d（往車身中心那一側） */
export function insetPath(path, d) {
  return path.map((p, k) => {
    const a = path[Math.max(0, k - 1)];
    const b = path[Math.min(path.length - 1, k + 1)];
    const l = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
    const q = [p[0] - ((b[1] - a[1]) / l) * d, p[1] + ((b[0] - a[0]) / l) * d];
    if (k === path.length - 1) q[0] = 0;
    return q;
  });
}

/** 兩條點列之間的帶子（z 固定） */
export function band(builder, key, a, b, za, zb, dir) {
  for (let k = 0; k < a.length - 1; k++) {
    builder.polygon(key, [[...a[k], za], [...a[k + 1], za], [...b[k + 1], zb], [...b[k], zb]], [0, 0, dir]);
  }
}

/** 翼片：path = [{ p: [x, y, z], up: [ux, uy], chord, tilt }]，foil = [[弦向, 厚度], ...]（封閉） */
export function foilSweep(builder, key, path, foil) {
  const rings = path.map(({ p, up = [0, 1], chord = 1, tilt = 0 }) => foil.map(([c, t]) => {
    const cz = c * chord * Math.cos(tilt) + t * Math.sin(tilt);
    const cy = t * Math.cos(tilt) - c * chord * Math.sin(tilt);
    return [p[0] + up[0] * cy, p[1] + up[1] * cy, p[2] + cz];
  }));
  const n = foil.length;
  const mid = rings.map((r) => r.reduce((s, q) => [s[0] + q[0] / n, s[1] + q[1] / n, s[2] + q[2] / n], [0, 0, 0]));
  for (let i = 0; i < rings.length - 1; i++) {
    for (let k = 0; k < n; k++) {
      const j = (k + 1) % n;
      const q = [rings[i][k], rings[i][j], rings[i + 1][j], rings[i + 1][k]];
      const c = [0, 1, 2].map((a) => (q[0][a] + q[1][a] + q[2][a] + q[3][a]) / 4 - (mid[i][a] + mid[i + 1][a]) / 2);
      builder.polygon(key, q, c);
    }
  }
  const dir = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
  builder.polygon(key, rings[0], dir(mid[0], mid[1]));
  builder.polygon(key, rings[rings.length - 1], dir(mid[mid.length - 1], mid[mid.length - 2]));
}
