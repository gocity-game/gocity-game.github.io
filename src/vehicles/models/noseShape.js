import { clamp } from '../../utils/math.js';
import { CH_HEAD, CH_TAIL, COLORS } from './common.js';

/**
 * [畫面] 小客車的車頭、車尾：原本是一整片平的，這裡把它彎成有弧度的（中間往前凸、兩側和上緣往後收），
 * 保險桿、燈、車牌、引擎蓋前緣都跟著同一個形狀彎，所以不會浮在外面。
 */
const FALLOFF = 0.56; // 離車頭這麼遠就不再彎（公尺）
const GRID = 0.13; // 平面切成這麼小的三角形，彎起來才圓滑

/** 大片的三角形切小（只切朝前、朝後的平面） */
export function subdivide(builder) {
  const { positions: P, normals: N, uvs: U, colors: C } = builder;
  const out = [];
  const mids = new Map();
  const middle = (a, b) => {
    const key = a < b ? `${a},${b}` : `${b},${a}`;
    if (mids.has(key)) return mids.get(key);
    const mix = (list, size) => Array.from({ length: size }, (_, k) => (list[a * size + k] + list[b * size + k]) / 2);
    const id = builder.vertex(mix(P, 3), mix(N, 3), mix(U, 2), mix(C, 3));
    mids.set(key, id);
    return id;
  };
  const length = (a, b) => Math.hypot(P[a * 3] - P[b * 3], P[a * 3 + 1] - P[b * 3 + 1]);
  const split = (a, b, c, depth) => {
    const ab = length(a, b);
    const bc = length(b, c);
    const ca = length(c, a);
    const most = Math.max(ab, bc, ca);
    if (most <= GRID || depth > 9 || Math.abs(N[a * 3 + 2]) < 0.99) out.push(a, b, c);
    else if (most === ab) {
      const m = middle(a, b);
      split(a, m, c, depth + 1);
      split(m, b, c, depth + 1);
    } else if (most === bc) {
      const m = middle(b, c);
      split(a, b, m, depth + 1);
      split(a, m, c, depth + 1);
    } else {
      const m = middle(c, a);
      split(a, b, m, depth + 1);
      split(m, b, c, depth + 1);
    }
  };
  const { indices } = builder;
  for (let i = 0; i < indices.length; i += 3) split(indices[i], indices[i + 1], indices[i + 2], 0);
  builder.indices = out;
}

/** 整台車的零件一起彎：車頭（s = 1，往後收）和車尾（s = -1，往前收） */
export function bendEnds(profile, parts) {
  const ends = [
    { z: profile.zF, s: 1, side: 0.15, top: 0.13, low: 0.05, peak: 0.42 },
    { z: profile.zR, s: -1, side: 0.12, top: 0.07, low: 0.07, peak: 0.55 },
  ].map((e) => ({ ...e, w: profile.halfW(e.z), y0: profile.bottomY(e.z), h: profile.topY(e.z) - profile.bottomY(e.z) }));
  const bend = (e, x, y) => {
    const u = Math.min(1.15, Math.abs(x) / e.w);
    const t = clamp((y - e.y0) / e.h, 0, 1);
    const v = t > e.peak ? (t - e.peak) / (1 - e.peak) : (e.peak - t) / e.peak;
    return e.side * u ** 2.6 + (t > e.peak ? e.top : e.low) * v * v;
  };
  for (const builder of Object.values(parts)) {
    const { positions: P, normals: N } = builder;
    for (let i = 0; i < P.length; i += 3) {
      const [x, y, z] = [P[i], P[i + 1], P[i + 2]];
      for (const e of ends) {
        const d = clamp(((z - e.z) * e.s) / FALLOFF, 0, 1);
        if (d >= 1) continue;
        const f = (1 - d) ** 2;
        const slope = d > 0 ? (-2 * (1 - d)) / FALLOFF : 0;
        const b = bend(e, x, y);
        const bx = (bend(e, x + 0.002, y) - bend(e, x - 0.002, y)) / 0.004;
        const by = (bend(e, x, y + 0.002) - bend(e, x, y - 0.002)) / 0.004;
        const nz = N[i + 2] / Math.max(0.2, 1 + b * slope);
        const nx = N[i] - e.s * bx * f * nz;
        const ny = N[i + 1] - e.s * by * f * nz;
        const length = Math.hypot(nx, ny, nz) || 1;
        N[i] = nx / length;
        N[i + 1] = ny / length;
        N[i + 2] = nz / length;
        P[i + 2] = z + e.s * b * f;
        break;
      }
    }
  }
}

/** 斜的四邊形：u 由內側（0）到外側（1），越外側越高、越往上翹 */
function slant(cx, cy, w, h, side, rise) {
  return (u, v) => [cx + side * (u - 0.5) * w, cy + (v - 0.5) * h * (0.5 + 0.6 * u) + (u - 0.5) * rise];
}
const patch = (at, u0, u1, v0, v1, z) => [at(u0, v0), at(u1, v0), at(u1, v1), at(u0, v1)].map(([x, y]) => [x, y, z]);

/** 細長的頭燈：亮黑色燈殼、三顆投射燈、下緣一條日行燈 */
export function slimHeadlight(parts, side, cx, cy, w, h, z) {
  const at = slant(cx, cy, w, h, side, 0.05);
  const out = [0, 0, -1];
  parts.trim.face(patch(at, -0.03, 1.03, -0.12, 1.12, z), out, COLORS.gloss);
  parts.glass.face(patch(at, 0, 1, 0.24, 1, z - 0.002), out, COLORS.glass);
  parts.trim.face(patch(at, 0, 1, 0, 0.2, z - 0.004), out, COLORS.drl);
  parts.trim.face(patch(at, 0.95, 1, 0, 1, z - 0.004), out, COLORS.drl);
  for (const u of [0.24, 0.5, 0.76]) {
    const [x, y] = at(u, 0.62);
    const r = h * 0.2;
    parts.glass.face(Array.from({ length: 10 }, (_, k) => [x + Math.cos((k / 5) * Math.PI) * r, y + Math.sin((k / 5) * Math.PI) * r, z - 0.005]), out, COLORS.lens);
  }
  parts.lights.face(patch(at, -0.01, 1.02, -0.06, 1.06, z - 0.009), out, CH_HEAD);
}

/** 貫穿式尾燈：兩側大、中間一條細光條 */
export function tailBar(parts, half, cy, h, z) {
  const out = [0, 0, 1];
  const rect = (x0, x1, y0, y1, dz) => [[x0, y0, z + dz], [x1, y0, z + dz], [x1, y1, z + dz], [x0, y1, z + dz]];
  parts.trim.face(rect(-half, half, cy - h * 0.28, cy + h * 0.28, 0), out, COLORS.gloss);
  parts.trim.face(rect(-half, half, cy - h * 0.09, cy + h * 0.09, 0.003), out, COLORS.lampTailBright);
  parts.lights.face(rect(-half, half, cy - h * 0.11, cy + h * 0.11, 0.008), out, CH_TAIL);
  for (const side of [1, -1]) {
    const at = slant(side * (half - 0.15), cy, 0.3, h, side, 0.02);
    parts.trim.face(patch(at, -0.05, 1.03, -0.06, 1.06, z + 0.001), out, COLORS.lampTail);
    parts.trim.face(patch(at, 0, 1, 0.66, 0.94, z + 0.004), out, COLORS.lampTailBright);
    parts.trim.face(patch(at, 0.84, 1, 0.06, 0.94, z + 0.004), out, COLORS.lampTailBright);
    parts.trim.face(patch(at, 0.05, 0.42, 0.12, 0.44, z + 0.004), out, COLORS.reverse);
    parts.trim.face(patch(at, 0.46, 0.8, 0.12, 0.44, z + 0.004), out, COLORS.amber);
    parts.lights.face(patch(at, 0, 1, 0.62, 0.98, z + 0.009), out, CH_TAIL);
    parts.lights.face(patch(at, 0.82, 1.01, 0.02, 0.62, z + 0.009), out, CH_TAIL);
  }
}
