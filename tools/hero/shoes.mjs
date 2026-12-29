import { V, gauss, lerp, merge, normals, ss } from './lib.mjs';
import { tube } from './details.mjs';

/** [主角模型] 白色運動鞋：鞋底、鞋面、灰色拼片、鞋舌、鞋帶。先做右腳的形狀，左腳鏡射 */
const curve = (keys) => (t) => {
  let k = 0;
  while (k < keys.length - 2 && t > keys[k + 1][0]) k++;
  const [a, b, c, d] = [keys[Math.max(0, k - 1)], keys[k], keys[k + 1], keys[Math.min(keys.length - 1, k + 2)]];
  const h = c[0] - b[0];
  const u = Math.max(0, Math.min(1, (t - b[0]) / h));
  const m0 = ((c[1] - a[1]) / (c[0] - a[0])) * h;
  const m1 = ((d[1] - b[1]) / (d[0] - b[0])) * h;
  return b[1] * (2 * u ** 3 - 3 * u * u + 1) + m0 * (u ** 3 - 2 * u * u + u) + c[1] * (3 * u * u - 2 * u ** 3) + m1 * (u ** 3 - u * u);
};
// t：0 鞋跟～1 鞋尖；長 0.295 公尺
const LEN = 0.296;
const width = curve([[0, 0.012], [0.03, 0.024], [0.1, 0.034], [0.25, 0.0355], [0.45, 0.0375], [0.68, 0.0475], [0.82, 0.045], [0.92, 0.034], [0.975, 0.018], [1, 0.007]]);
const mid = curve([[0, 0], [0.3, 0.001], [0.5, 0.002], [0.7, 0], [0.85, -0.005], [1, -0.011]]); // 往大腳趾那邊彎
const top = curve([[0, 0.085], [0.05, 0.1], [0.16, 0.103], [0.3, 0.104], [0.42, 0.099], [0.55, 0.079], [0.7, 0.062], [0.82, 0.054], [0.92, 0.046], [0.98, 0.037], [1, 0.03]]);
const soleTop = curve([[0, 0.04], [0.15, 0.037], [0.4, 0.031], [0.7, 0.0275], [0.88, 0.029], [1, 0.036]]);
const soleLow = curve([[0, 0.008], [0.08, 0.001], [0.3, 0.001], [0.75, 0.0005], [0.9, 0.004], [1, 0.015]]);

/** 鞋面上的一點：t 前後、a 繞著截面（0 = 內側底、0.5 = 頂、1 = 外側底） */
function upper(t, a, lift = 0) {
  const w = width(t) + lift - 0.0015;
  const y0 = soleTop(t) - 0.006;
  const h = top(t) + lift - y0;
  const ang = Math.PI * a;
  const c = Math.cos(ang);
  const s = Math.sin(ang);
  const p = 2 / lerp(2.9, 2.35, ss(0.45, 0.9, t));
  const narrow = 1 - 0.32 * ss(0.62, 0.05, t) * s ** 3; // 鞋口比較窄
  return [mid(t) - Math.sign(c) * Math.abs(c) ** p * w * narrow, y0 + s ** p * h, (0.5 - t) * LEN];
}

function grid(fn, nu, nv, out) {
  const m = { pos: [], uv: [], idx: [], skin: [] };
  for (let i = 0; i <= nu; i++) for (let j = 0; j <= nv; j++) {
    m.pos.push(fn(i / nu, j / nv));
    m.uv.push([(i / nu) * 0.3, (j / nv) * 0.2]);
    if (i && j) {
      const c = i * (nv + 1) + j;
      const b = c - nv - 1;
      m.idx.push(b - 1, c - 1, c, b - 1, c, b);
    }
  }
  const n = normals(m);
  let s = 0;
  m.pos.forEach((p, i) => (s += V.dot(n[i], out ? out(p) : V.sub(p, [0, 0.03, p[2]]))));
  if (s < 0) for (let i = 0; i < m.idx.length; i += 3) [m.idx[i], m.idx[i + 1]] = [m.idx[i + 1], m.idx[i]];
  return m;
}

/** 拼片：在 (t, a) 平面上由上下兩條線圍起來的區域，浮在鞋面上，邊緣收下去 */
function panel(t0, t1, lo, hi, lift, nu = 18, nv = 8) {
  return grid((u, v) => {
    const t = lerp(t0, t1, u);
    const edge = Math.min(u, 1 - u) < 0.01 || Math.min(v, 1 - v) < 0.01 ? 0 : 1;
    return upper(t, lerp(lo(t), hi(t), v), edge ? lift : -0.0005);
  }, nu, nv);
}

export function makeShoes(B) {
  const none = () => ({});
  // 鞋底：側面有兩條凹槽，後跟有一段透明氣墊一樣的凹窗
  const rowsY = [0, 0.04, 0.16, 0.3, 0.36, 0.42, 0.6, 0.72, 0.78, 0.84, 0.95, 1, 1];
  const ring = (u) => {
    // 繞鞋底一圈：u 0～1，從鞋跟外側到鞋尖再回來
    const a = u * Math.PI * 2;
    const t = 0.5 - 0.5 * Math.cos(a);
    return { t, s: Math.sin(a) >= 0 ? 1 : -1 };
  };
  const sole = grid((u, v) => {
    const { t, s } = ring(u);
    const j = Math.round(v * (rowsY.length - 1));
    const k = rowsY[j];
    let out = 0.0045 + 0.0035 * ss(0.55, 0.0, t) - 0.004 * ss(0.5, 0, k) * (k < 0.05 ? 1.6 : 0.4);
    if (j === 4 || j === 8) out -= 0.0022;
    if (j === rowsY.length - 1) out -= 0.007;
    const w = width(t) + out;
    const end = (t < 0.5 ? 1 : -1) * out * (1 - Math.sin(Math.PI * t) ** 0.5);
    return [mid(t) + s * w * Math.min(1, Math.sin(Math.PI * t) * 9), lerp(soleLow(t), soleTop(t) + 0.002, k), (0.5 - t) * LEN + end];
  }, 84, rowsY.length - 1, (p) => [p[0], 0, p[2] * 0.4]);
  const bottom = grid((u, v) => [mid(u) + lerp(-1, 1, v) * (width(u) + 0.001), soleLow(u) + 0.0005, (0.5 - u) * LEN], 28, 4, () => [0, -1, 0]);

  // 鞋面：鞋口的地方挖開
  const body = grid((t, a) => {
    const p = upper(t, a);
    const mouth = ss(0.45, 0.36, t) * ss(0.02, 0.07, t) * gauss((a - 0.5) / 0.23);
    p[1] -= 0.034 * mouth ** 2 * (Math.abs(a - 0.5) < 0.2 ? 1 : 0.4);
    // 彎折的皺褶
    p[1] -= 0.0014 * gauss((t - 0.71) / 0.012) * Math.sin(Math.PI * a) + 0.0011 * gauss((t - 0.76) / 0.01) * Math.sin(Math.PI * a);
    return p;
  }, 64, 30);
  const both = (fn) => [fn(false), fn(true)];
  const P = (t0, t1, lo, hi, lift, nu, nv) => both((flip) => panel(t0, t1, (t) => (flip ? 1 - hi(t) : lo(t)), (t) => (flip ? 1 - lo(t) : hi(t)), lift, nu, nv));
  const white = [
    ...P(0.38, 0.66, () => 0.3, (t) => 0.405 + 0.02 * ss(0.4, 0.66, t), 0.003, 20, 5), // 鞋帶兩側的護片
    panel(0.86, 0.985, () => 0.03, () => 0.97, 0.0022, 10, 26), // 鞋頭
  ];
  const grey = [
    ...P(0.02, 0.3, () => 0.02, (t) => lerp(0.34, 0.1, ss(0.02, 0.3, t)), 0.0026, 16, 6), // 後跟
    ...P(0.3, 0.66, (t) => lerp(0.03, 0.12, ss(0.3, 0.66, t)), (t) => lerp(0.12, 0.2, ss(0.3, 0.66, t)), 0.0022, 20, 4), // 側面的斜條
    ...P(0.52, 0.86, () => 0.02, (t) => lerp(0.05, 0.13, ss(0.52, 0.86, t)), 0.0018, 18, 4), // 前掌的包邊
  ];
  // 鞋口的襯墊、鞋舌
  const collar = tube(Array.from({ length: 33 }, (_, i) => {
    const a = lerp(-2.45, 2.45, i / 32);
    const t = 0.21 - 0.175 * Math.cos(a);
    return [mid(t) + Math.sin(a) * 0.0275, lerp(0.107, 0.099, ss(0.05, 0.4, t)) + 0.004 * ss(0.12, 0.04, t), (0.5 - t) * LEN];
  }), 0.0068, none, 9);
  const tongue = grid((u, v) => {
    const t = lerp(0.3, 0.66, u);
    const x = lerp(-1, 1, v) * lerp(0.024, 0.017, u);
    const y = upper(t, 0.5)[1] + lerp(0.024, 0.001, u ** 0.6) - 0.012 * (lerp(-1, 1, v) ** 2) * (0.6 + 0.4 * u);
    return [mid(t) + x, y, (0.5 - t) * LEN + 0.012 * (1 - u)];
  }, 14, 8, () => [0, 1, -0.4]);
  // 鞋帶
  const lace = [];
  const hole = (t, side, h = 0.0052) => upper(t, 0.5 + side * lerp(0.115, 0.098, ss(0.4, 0.64, t)), h);
  const over = (a, b, k) => {
    const m = V.mix(a, b, 0.5);
    m[1] = Math.max(m[1], upper(0.5 - m[2] / LEN, 0.5, 0.0085)[1] + k);
    return tube([a, V.mix(a, m, 0.5).map((v, i) => (i === 1 ? v + 0.0022 : v)), m, V.mix(m, b, 0.5).map((v, i) => (i === 1 ? v + 0.0022 : v)), b], 0.0031, none, 6, 0.5);
  };
  for (let i = 0; i < 5; i++) {
    const t = lerp(0.63, 0.43, i / 5);
    const n = lerp(0.63, 0.43, (i + 1) / 5);
    lace.push(over(hole(t, -1), hole(n, 1), 0), over(hole(t, 1), hole(n, -1), 0.0014));
  }
  const at = Object.fromEntries(B.bones.map((b) => [b.name, b.pos]));
  const place = (list, col) => {
    const out = [];
    for (const [S, s] of [['L', -1], ['R', 1]]) for (const src of list) {
      const m = { pos: [], uv: src.uv, idx: [...src.idx], skin: [], col: [] };
      const ank = at[`ankle${S}`];
      const yaw = -s * 0.1;
      for (const p of src.pos) {
        const x = p[0] * s;
        const z = p[2] - 0.076; // 腳踝在鞋子後面
        m.pos.push([ank[0] + x * Math.cos(yaw) + z * Math.sin(yaw), p[1], ank[2] - x * Math.sin(yaw) + z * Math.cos(yaw)]);
        const k = ss(0.02, -0.02, p[2] + 0.055); // 腳趾彎的地方
        m.skin.push({ [`ankle${S}`]: 1 - k, [`toe${S}`]: k });
      }
      if (s < 0) for (let i = 0; i < m.idx.length; i += 3) [m.idx[i], m.idx[i + 1]] = [m.idx[i + 1], m.idx[i]];
      delete m.col;
      void col;
      out.push(m);
    }
    return merge(out);
  };
  return { shoe: place([body, collar, tongue, ...white]), panel: place(grey), sole: place([sole, bottom]), lace: place(lace) };
}
