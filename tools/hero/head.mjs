import { caster } from './details.mjs';
import { V, clamp, filter, gauss, lerp, noise, normals, png, random, ss, subdivide, weldMap } from './lib.mjs';

/** [主角模型] 頭和手的皮膚（含貼圖、眨眼）、眼睛、睫毛、頭髮 */
const TAU = Math.PI * 2;

export function makeHead(B) {
  const raw = B.extract((f) => f.g === 'body');
  const blink = B.morph([['expression/units/asian/eye-left-closure', 1], ['expression/units/asian/eye-right-closure', 1]]);
  const lipD = B.morph([['mouth/mouth-lowerlip-volume-incr', 1], ['mouth/mouth-upperlip-volume-incr', 1]]);
  const big = Math.max(...lipD.map(V.len));
  // 把要跟著細分的資料塞進 uv 後面
  raw.uv = raw.uv.map((u, i) => [u[0], u[1], ...blink[raw.src[i]], clamp((V.len(lipD[raw.src[i]]) / big) * 2.2)]);
  const keepHead = filter(raw, (a, b, c) => [a, b, c].every((i) => raw.pos[i][1] > 1.375 && Math.abs(raw.pos[i][0]) < 0.19 - 0.8 * (raw.pos[i][1] < 1.45 ? 0.05 : 0)));
  const head = keepHead;
  const P = Object.fromEntries(B.bones.map((b) => [b.name, b.pos]));
  const J = B.joints;

  // UV：頭的那一塊放大到整張貼圖
  const lo = [9, 9];
  const hi = [-9, -9];
  for (const u of head.uv) for (let k = 0; k < 2; k++) {
    lo[k] = Math.min(lo[k], u[k]);
    hi[k] = Math.max(hi[k], u[k]);
  }
  const scale = [1 / (hi[0] - lo[0]), 1 / (hi[1] - lo[1])];
  const uv = head.uv.map((u) => [0.004 + (u[0] - lo[0]) * scale[0] * 0.992, 0.996 - (u[1] - lo[1]) * scale[1] * 0.992]);
  const nor = normals(head, true);
  const look = skinColor(J, P);
  const texture = bake(head, uv, nor, (p, n, extra) => look.head(p, n, extra), 1024);
  const morph = head.uv.map((u) => [u[2], u[3], u[4]]);
  const skinHead = { pos: head.pos, uv, idx: head.idx, skin: head.skin, nor };

  // 手和前臂：用頂點顏色（指甲、關節的紅潤）
  const part = (test, rounds) => {
    let m = filter(raw, (a, b, c) => [a, b, c].every((i) => test(raw.pos[i], raw.skin[i])));
    for (let i = 0; i < rounds; i++) m = sub(m);
    const n = normals(m, true);
    return { pos: m.pos, uv: m.uv.map((u) => [u[0], u[1]]), idx: m.idx, skin: m.skin, nor: n, col: m.pos.map((p, i) => look.hand(p, n[i], m.skin[i])) };
  };
  const sum = (w, re) => Object.entries(w).reduce((a, [b, k]) => (re.test(b) ? a + k : a), 0);
  const wrist = (p) => {
    const S = p[0] < 0 ? 'L' : 'R';
    return V.dot(V.sub(p, P[`wrist${S}`]), V.norm(V.sub(P[`elbow${S}`], P[`wrist${S}`])));
  };
  const hands = part((p, w) => sum(w, /wrist|thumb|index|middle|ring|pinky|elbow/) > 0.6 && wrist(p) < 0.045, 0);
  const arms = part((p, w) => sum(w, /shoulder|elbow|wrist/) > 0.35 && wrist(p) > 0.03 && p[1] < 1.42, 0);
  return { head: skinHead, blink: morph, texture, hands, arms, eyes: makeEyes(B), lashes: makeLashes(B), hair: makeHair(head, J), src: head.src.map((i) => raw.src[i]) };
}

/** 有額外欄位的細分（uv 的每一欄都平均） */
function sub(m) {
  const wide = m.uv;
  const n = wide[0].length;
  const packs = [];
  let out = null;
  for (let k = 0; k < n; k += 2) {
    const s = subdivide({ ...m, uv: wide.map((u) => [u[k], u[k + 1] ?? 0]) });
    out ??= s;
    packs.push(s.uv);
  }
  out.uv = out.uv.map((_, i) => packs.flatMap((p) => p[i]).slice(0, n));
  return out;
}

const hex = (h) => [1, 3, 5].map((i) => (parseInt(h.slice(i, i + 2), 16) / 255) ** 2.2);
const mix3 = V.mix;

/** 頭髮的邊界：> 0 在頭髮裡面 */
export function scalpMask(J) {
  const c = J['l-eye'];
  const eyeY = c[1];
  return (p) => {
    const a = Math.atan2(Math.abs(p[0]), -(p[2] + 0.03)); // 0 正面～π 後面
    let y;
    if (a < 0.75) y = eyeY + 0.064 + 0.004 * Math.cos(a * 6);
    else if (a < 1.2) y = lerp(eyeY + 0.062, eyeY + 0.02, ss(0.75, 1.2, a));
    else if (a < 1.62) y = lerp(eyeY + 0.02, eyeY - 0.03, ss(1.2, 1.4, a));
    else y = lerp(eyeY + 0.012, eyeY - 0.068, ss(1.7, 2.5, a));
    return p[1] - y;
  };
}

function skinColor(J, P) {
  const eye = J['l-eye'];
  const ex = Math.abs(eye[0]);
  const mouth = J['l-lowerlid'];
  void mouth;
  const base = hex('#e0ae92');
  const pale = hex('#ecc3a8');
  const warm = hex('#cf8a72');
  const lip = hex('#c07c70');
  const lipDark = hex('#96564e');
  const hair = hex('#17110f');
  const mask = scalpMask(J);
  const brow = (p) => {
    // 眉毛：從眉頭到眉尾的弧線，一根一根往外上方長
    const x = Math.abs(p[0]);
    const u = (x - 0.0135) / 0.044;
    if (u < -0.12 || u > 1.1) return 0;
    const y = eye[1] + 0.0215 + 0.0062 * Math.sin(clamp(u) * 2.3) - 0.0062 * ss(0.62, 1.05, u);
    const h = lerp(0.0066, 0.003, ss(0.45, 1, u)) * ss(-0.2, 0.15, u);
    const v = (p[1] - y) / h;
    const dens = gauss(v * 0.95) ** 1.3 * ss(-0.12, 0.08, u) * ss(1.1, 0.86, u);
    const slope = lerp(1.6, 0.25, ss(0, 0.45, u));
    const strand = 0.5 + 0.5 * noise((x * slope - p[1]) * 1150 + 40, x * 420, p[0] > 0 ? 3 : 9);
    return clamp(dens * (0.8 + 0.6 * strand) * 1.2);
  };
  const tone = (p, seed) => {
    let c = mix3(base, pale, 0.45 + 0.3 * noise(p[0] * 45, p[1] * 45, p[2] * 45 + seed));
    c = mix3(c, warm, 0.07 + 0.06 * noise(p[0] * 210, p[1] * 210, p[2] * 210));
    return V.mul(c, 1 + 0.03 * noise(p[0] * 1100, p[1] * 1100, p[2] * 1100));
  };
  const jaw = J.jaw ?? [0, eye[1] - 0.09, 0];
  void jaw;
  return {
    head: (p, n, e) => {
      const x = Math.abs(p[0]);
      let c = tone(p, 1);
      const front = ss(-0.03, -0.09, p[2]);
      const red = 0.3 * gauss((x - 0.044) / 0.02) * gauss((p[1] - eye[1] + 0.036) / 0.018) * front // 臉頰
        + 0.36 * gauss(x / 0.013) * gauss((p[1] - eye[1] + 0.041) / 0.012) * front // 鼻頭
        + 0.42 * ss(0.067, 0.082, x) * gauss((p[1] - eye[1] + 0.01) / 0.035) // 耳朵
        + 0.16 * gauss(x / 0.014) * gauss((p[1] - eye[1] + 0.112) / 0.012); // 下巴
      c = mix3(c, warm, clamp(red));
      // 眼睛周圍：眼窩淡淡的陰影、眼線的根部
      const d = Math.hypot((x - ex) / 0.022, (p[1] - eye[1]) / 0.012);
      c = mix3(c, hex('#a86a58'), 0.42 * gauss(d / 1.05) * front);
      c = mix3(c, hex('#b98f86'), 0.25 * gauss((x - ex + 0.002) / 0.016) * gauss((p[1] - eye[1] + 0.0155) / 0.0055) * front);
      // 下巴、人中很淡的鬍青
      const beard = ss(eye[1] - 0.058, eye[1] - 0.085, p[1]) * ss(eye[1] - 0.16, eye[1] - 0.125, p[1]) * ss(0.01, -0.05, p[2]);
      c = mix3(c, hex('#a98e84'), 0.13 * beard * (0.8 + 0.4 * noise(p[0] * 900, p[1] * 900, p[2] * 900)));
      // 嘴唇
      const k = ss(0.22, 0.62, e[5]) * front;
      if (k > 0) {
        const line = eye[1] - 0.0735;
        void line;
        c = mix3(c, mix3(lip, base, 0.3 + 0.14 * noise(p[0] * 700, p[1] * 90, 2)), k * 0.62);
        c = mix3(c, lipDark, 0.4 * ss(0.35, -0.5, n[2] * -1 - 0.15) * k);
      }
      c = mix3(c, hair, brow(p) * ss(0, 0.5, -n[2]) * 0.93);
      // 頭髮底下的頭皮、鬢角
      const s = mask(p) + 0.006 * noise(p[0] * 260, p[1] * 90, p[2] * 260);
      const isEar = x > 0.0705 && p[2] > -0.06 && p[1] < eye[1] + 0.03 && p[1] > eye[1] - 0.05 ? 1 : 0;
      c = mix3(c, hair, ss(-0.004, 0.012, s) * 0.95 * (1 - isEar));
      return c;
    },
    hand: (p, n, w) => {
      let c = tone(p, 5);
      const tip = Object.entries(w).reduce((a, [b, k]) => (/3[LR]$/.test(b) ? a + k : a), 0);
      const mids = Object.entries(w).reduce((a, [b, k]) => (/[12][LR]$/.test(b) ? a + k : a), 0);
      c = mix3(c, warm, 0.3 * tip + 0.12 * mids);
      return c.map((v) => v);
    },
  };
  void P;
}

/** 把每個三角形畫到貼圖上：每個像素算出 3D 位置，再問顏色 */
function bake(mesh, uv, nor, color, size) {
  const data = Buffer.alloc(size * size * 3, 0);
  const done = new Uint8Array(size * size);
  for (let i = 0; i < mesh.idx.length; i += 3) {
    const t = [mesh.idx[i], mesh.idx[i + 1], mesh.idx[i + 2]];
    const q = t.map((v) => [uv[v][0] * size - 0.5, uv[v][1] * size - 0.5]);
    const det = (q[1][0] - q[0][0]) * (q[2][1] - q[0][1]) - (q[2][0] - q[0][0]) * (q[1][1] - q[0][1]);
    if (Math.abs(det) < 1e-9) continue;
    const x0 = Math.max(0, Math.floor(Math.min(...q.map((v) => v[0]))));
    const x1 = Math.min(size - 1, Math.ceil(Math.max(...q.map((v) => v[0]))));
    const y0 = Math.max(0, Math.floor(Math.min(...q.map((v) => v[1]))));
    const y1 = Math.min(size - 1, Math.ceil(Math.max(...q.map((v) => v[1]))));
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
      const b = ((x - q[0][0]) * (q[2][1] - q[0][1]) - (q[2][0] - q[0][0]) * (y - q[0][1])) / det;
      const c = ((q[1][0] - q[0][0]) * (y - q[0][1]) - (x - q[0][0]) * (q[1][1] - q[0][1])) / det;
      const a = 1 - b - c;
      if (a < -0.001 || b < -0.001 || c < -0.001) continue;
      const at = (arr, n) => Array.from({ length: n }, (_, k) => arr[t[0]][k] * a + arr[t[1]][k] * b + arr[t[2]][k] * c);
      const rgb = color(at(mesh.pos, 3), V.norm(at(nor, 3)), at(mesh.uv, 6));
      const o = y * size + x;
      done[o] = 1;
      for (let k = 0; k < 3; k++) data[o * 3 + k] = Math.round(clamp(clamp(rgb[k]) ** (1 / 2.2)) * 255);
    }
  }
  // 往外擴幾個像素，接縫才不會露出底色
  for (let r = 0; r < 6; r++) {
    const next = done.slice();
    for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
      const o = y * size + x;
      if (done[o]) continue;
      const s = [0, 0, 0, 0];
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const X = x + dx;
        const Y = y + dy;
        if (X < 0 || Y < 0 || X >= size || Y >= size || !done[Y * size + X]) continue;
        for (let k = 0; k < 3; k++) s[k] += data[(Y * size + X) * 3 + k];
        s[3]++;
      }
      if (!s[3]) continue;
      for (let k = 0; k < 3; k++) data[o * 3 + k] = s[k] / s[3];
      next[o] = 1;
    }
    done.set(next);
  }
  return png(size, size, data);
}

function eyeOf(B, s) {
  // 眼球：用 MakeHuman 眼睛的位置和大小
  const m = B.extract((f) => f.g === (s < 0 ? 'helper-l-eye' : 'helper-r-eye'));
  const lo = [9, 9, 9];
  const hi = [-9, -9, -9];
  for (const p of m.pos) for (let k = 0; k < 3; k++) {
    lo[k] = Math.min(lo[k], p[k]);
    hi[k] = Math.max(hi[k], p[k]);
  }
  const r = (hi[0] - lo[0]) / 2;
  return { c: [(lo[0] + hi[0]) / 2, (lo[1] + hi[1]) / 2, lo[2] + r], r };
}

function makeEyes(B) {
  const m = { pos: [], uv: [], idx: [], skin: [], nor: [], col: [] };
  const iris = hex('#3a2418');
  const irisIn = hex('#553723');
  const white = hex('#eee6de');
  for (const s of [-1, 1]) {
    const { c, r } = eyeOf(B, s);
    const R = r * 0.995;
    const rim = 0.505; // 虹膜邊緣的角度
    const rings = [0, 0.08, 0.15, 0.17, 0.2, 0.26, 0.33, 0.4, 0.45, 0.49, 0.515, 0.55, 0.62, 0.72, 0.85, 1.0, 1.2, 1.5, 1.8];
    const seg = 40;
    const o = m.pos.length;
    const aim = V.norm([s * 0.035, -0.02, -1]); // 眼睛看前面，兩眼稍微分開
    const x = V.norm(V.cross([0, 1, 0], aim));
    const y = V.cross(aim, x);
    rings.forEach((t, i) => {
      for (let j = 0; j <= seg; j++) {
        const a = (j / seg) * TAU;
        const d = V.add(V.add(V.mul(aim, Math.cos(t)), V.mul(x, Math.sin(t) * Math.cos(a))), V.mul(y, Math.sin(t) * Math.sin(a)));
        m.pos.push(V.mad(c, d, R * (1 + 0.035 * ss(0.56, 0.1, t))));
        m.nor.push(d);
        m.uv.push([0, 0]);
        m.skin.push({ head: 1 });
        const fib = 0.75 + 0.4 * noise(Math.cos(a) * 9, Math.sin(a) * 9, t * 5) + 0.2 * noise(Math.cos(a) * 24, Math.sin(a) * 24, 7);
        let k;
        if (t < 0.16) k = [0.004, 0.003, 0.003];
        else if (t < rim) k = V.mul(mix3(irisIn, iris, ss(0.18, 0.42, t)), fib * lerp(1, 0.3, ss(0.43, rim, t)));
        else k = mix3(V.mul(white, 0.92 - 0.3 * ss(0.6, 1.5, t)), hex('#c99a8c'), 0.35 * ss(0.9, 1.4, t));
        if (t >= rim && t < 0.56) k = V.mul(k, 0.45);
        k = V.mul(k, lerp(1, 0.42, ss(0.1, 0.62, d[1] + 0.12))); // 上眼皮的影子
        m.col.push(k);
        if (i && j) {
          const q = o + i * (seg + 1) + j;
          const b = q - seg - 1;
          m.idx.push(b - 1, q, q - 1, b - 1, b, q);
        }
      }
    });
    const n = V.cross(V.sub(m.pos[m.idx[m.idx.length - 2]], m.pos[m.idx[m.idx.length - 3]]), V.sub(m.pos[m.idx[m.idx.length - 1]], m.pos[m.idx[m.idx.length - 3]]));
    if (V.dot(n, m.nor[m.idx[m.idx.length - 1]]) < 0) for (let i = 0; i < m.idx.length; i += 3) if (m.idx[i] >= o) [m.idx[i], m.idx[i + 1]] = [m.idx[i + 1], m.idx[i]];
  }
  return m;
}

/** 睫毛：MakeHuman 的睫毛片只用來找眼皮邊緣的線，一根一根自己長 */
function makeLashes(B) {
  const m = { pos: [], uv: [], idx: [], skin: [], nor: [] };
  const rnd = random(77);
  for (const [s, side] of [[-1, 'l'], [1, 'r']]) {
    const { c, r } = eyeOf(B, s);
    for (const [set, upper] of [[1, true], [2, false]]) {
      const src = B.extract((f) => f.g === `helper-${side}-eyelashes-${set}`);
      const meanY = src.pos.reduce((a, p) => a + p[1], 0) / src.pos.length;
      const isUp = meanY > c[1];
      void upper;
      // 每一段 x 取最靠近眼球的點
      const N = 15;
      const x0 = Math.min(...src.pos.map((p) => p[0]));
      const x1 = Math.max(...src.pos.map((p) => p[0]));
      const line = [];
      for (let i = 0; i <= N; i++) {
        const x = lerp(x0 + 0.0008, x1 - 0.0008, i / N);
        let best = null;
        for (const p of src.pos) {
          const d = V.dist(p, c) + Math.abs(p[0] - x) * 6;
          if (!best || d < best.d) best = { d, p };
        }
        line.push(best.p);
      }
      for (let k = 0; k < 3; k++) for (let i = 1; i < N; i++) line[i] = mix3(line[i], mix3(line[i - 1], line[i + 1], 0.5), 0.5);
      const at = (t) => {
        const q = clamp(t) * N;
        const i = Math.min(N - 1, Math.floor(q));
        return mix3(line[i], line[i + 1], q - i);
      };
      const outer = s < 0 ? 0 : 1; // 眼尾在哪一頭
      const add = (a, b, tip, w) => {
        const o = m.pos.length;
        const side2 = V.norm(V.sub(at(0.6), at(0.4)));
        for (const p of [V.mad(a, side2, -w), V.mad(a, side2, w), V.mad(b, side2, -w * 0.7), V.mad(b, side2, w * 0.7), tip]) {
          m.pos.push(p);
          m.uv.push([0, 0]);
          m.skin.push({ head: 1 });
          m.nor.push([0, 0.35, -0.94]);
        }
        m.idx.push(o, o + 1, o + 3, o, o + 3, o + 2, o + 2, o + 3, o + 4);
      };
      const n = isUp ? 62 : 26;
      for (let i = 0; i < n; i++) {
        const t = (i + rnd() * 0.8) / n;
        const p = at(t);
        const toEnd = Math.abs(t - (1 - outer)); // 0 眼頭～1 眼尾
        const len = (isUp ? lerp(0.0036, 0.0068, toEnd ** 0.8) : 0.0026) * (0.75 + 0.5 * rnd());
        const d = V.norm([s * lerp(-0.15, 0.62, toEnd) + (rnd() - 0.5) * 0.25, isUp ? 0.3 : -0.55, -1]);
        const b = V.mad(p, d, len * 0.55);
        const tip = V.add(V.mad(p, d, len), [0, isUp ? len * 0.42 : -len * 0.1, 0]);
        add(p, b, tip, isUp ? 0.00026 : 0.00016);
      }
      // 眼線（睫毛的根部）
      if (isUp) for (let i = 0; i < 20; i++) {
        const a = at(i / 20);
        const b = at((i + 1) / 20);
        const o = m.pos.length;
        const h = 0.0011 * Math.sin(Math.PI * clamp((i + 0.5) / 20)) ** 0.5;
        for (const p of [a, b, V.add(b, [0, h, 0.0002]), V.add(a, [0, h, 0.0002])]) {
          m.pos.push(V.mad(p, V.norm(V.sub(p, c)), 0.0004));
          m.uv.push([0, 0]);
          m.skin.push({ head: 1 });
          m.nor.push([0, 0.2, -0.98]);
        }
        m.idx.push(o, o + 1, o + 2, o, o + 2, o + 3);
      }
      void r;
    }
  }
  return m;
}

/**
 * 頭髮：一束一束的髮片。從頭皮長出來，順著髮流走（髮旋在頭頂偏後），被頭的形狀撐開，尾端變尖。
 * uv.x 是四種髮束貼圖的哪一種，uv.y 0 髮根～1 髮尾
 */
export function makeHair(head, J) {
  const cast = caster(head);
  const eye = J['l-eye'];
  const top = Math.max(...head.pos.map((p) => p[1]));
  const C = [0, eye[1] + 0.022, 0.012 + (eye[2] + 0.045) * 0.0 - 0.02];
  const NU = 64;
  const NV = 40;
  const R = [];
  for (let j = 0; j <= NV; j++) {
    R.push([]);
    for (let i = 0; i <= NU; i++) {
      const t = (j / NV) * Math.PI * 0.86;
      const a = (i / NU) * TAU;
      const d = [Math.sin(t) * Math.sin(a), Math.cos(t), -Math.sin(t) * Math.cos(a)];
      // 從外面往裡面射，才會打到最外面（耳朵不算）
      const hit = cast(V.mad(C, d, 0.3), V.mul(d, -1));
      R[j].push(hit ? Math.min(0.3 - hit.t, 0.142) : 0.09);
    }
  }
  const radius = (d) => {
    const t = (Math.acos(clamp(d[1], -1, 1)) / (Math.PI * 0.86)) * NV;
    const a = ((Math.atan2(d[0], -d[2]) / TAU + 1) % 1) * NU;
    const j = Math.min(NV - 1, Math.floor(t));
    const i = Math.floor(a) % NU;
    const u = a - Math.floor(a);
    const v = clamp(t - j);
    let r = lerp(lerp(R[j][i], R[j][i + 1], u), lerp(R[j + 1][i], R[j + 1][i + 1], u), v);
    const side = Math.abs(d[0]);
    if (side > 0.8 && d[1] < 0.25) r = Math.min(r, 0.088); // 不要被耳朵撐開
    return r;
  };
  const mask = scalpMask(J);
  const surf = (d, h = 0) => V.mad(C, d, radius(d) + h);
  const whorl = V.norm([0.018, 0.9, 0.42]);
  const rnd = random(4242);
  const m = { pos: [], uv: [], idx: [], skin: [], nor: [], col: [] };
  let locks = 0;

  /** 一束頭髮 */
  const lock = (d0, options) => {
    // 太長會垂到脖子上：剪短一點再試
    const low = eye[1] - lerp(0.05, 0.095, ss(-0.2, 0.5, d0[2]));
    for (let k = 0, o = options; k < 6; k++, o = { ...o, len: o.len * 0.8 }) if (d0[2] < -0.45 || k === 5 || strand(d0, o, true) > low) return strand(d0, o);
    return 0;
  };
  const strand = (d0, { len, lift, width, steps = 9, part = 0, flick = 0.2, dark = 1, droop = 0.4, curl = 0.3, bow = 0.24 }, test = false) => {
    const state = rnd.state?.();
    let d = d0;
    const flow0 = V.norm(V.add(V.mad(d0, whorl, -1), V.mul([rnd() - 0.5, 0, rnd() - 0.5], 0.5 * ss(0.4, 0.05, V.dist(d0, whorl)))));
    const front = ss(0.1, 0.75, -d0[2]);
    const sideK = ss(0.45, 0.85, Math.abs(d0[0]));
    let dir = V.norm(V.add(V.add(V.mul(flow0, 1), [part * front * 0.42, -0.15 - 0.75 * sideK - 0.35 * front, -0.75 * front - 0.16 * sideK]), [(rnd() - 0.5) * 0.42, (rnd() - 0.5) * 0.25, (rnd() - 0.5) * 0.42]));
    const twist = (rnd() - 0.5) * curl * 2;
    const pts = [];
    let p = surf(d0, 0.002);
    const step = len / steps;
    for (let k = 0; k <= steps; k++) {
      const s = k / steps;
      pts.push({ p, d });
      const n = d;
      dir = V.mad(dir, [0, -1, 0], droop * step * 14 * (0.4 + s));
      const sideways = V.cross(n, dir);
      dir = V.norm(V.mad(dir, sideways, twist * (0.4 + s) * 0.55));
      dir = V.norm(V.mad(dir, n, -V.dot(dir, n) * 0.85));
      let q = V.mad(p, dir, step);
      const e = V.norm(V.sub(q, C));
      const h = lift * Math.sin(Math.PI * Math.min(1, 0.12 + (s + 1 / steps) * 0.62)) ** 0.8 + 0.002 + flick * lift * ss(0.6, 1, s + 1 / steps);
      const now = V.dist(q, C);
      const want = radius(e) + h;
      q = V.mad(C, e, e[1] < -0.35 ? Math.max(want, now * 0.98) : lerp(now, want, 0.75));
      if (q[1] < eye[1] - 0.06 && d0[2] > 0) q = V.mad(C, e, Math.min(V.dist(q, C), radius(e) + 0.014));
      p = q;
      d = e;
    }
    if (test) {
      rnd.state(state);
      return Math.min(...pts.map((q) => q.p[1]));
    }
    const kind = Math.floor(rnd() * 4);
    const o = m.pos.length;
    const across = 3;
    const shade = dark * (0.82 + 0.36 * rnd());
    const tiltR = (rnd() - 0.5) * 0.7;
    pts.forEach(({ p: c, d: n0 }, k) => {
      const s = k / steps;
      const t = V.norm(V.sub(pts[Math.min(steps, k + 1)].p, pts[Math.max(0, k - 1)].p));
      const n1 = V.norm(V.mad(n0, t, -V.dot(n0, t)));
      const s1 = V.cross(t, n1);
      const n = V.norm(V.mad(n1, s1, tiltR));
      const side = V.cross(t, n);
      const w = width * (0.62 + 0.55 * Math.sin(Math.PI * Math.min(1, s * 0.85 + 0.12))) * (1 - ss(0.72, 1.0, s) * 0.72);
      for (let j = 0; j <= across; j++) {
        const u = (j / across) * 2 - 1;
        m.pos.push(V.mad(V.mad(c, side, (u * w) / 2), n, -u * u * w * bow));
        m.nor.push(V.norm(V.add(V.add(V.mul(n0, 0.75), V.mul(n, 0.5)), V.mul(side, u * 0.55))));
        m.uv.push([(kind + 0.03 + ((u + 1) / 2) * 0.94) / 4, s]);
        const g = shade * lerp(0.5, 1.05, ss(0, 0.55, s));
        m.col.push([g, g, g]);
        m.skin.push({ head: 1 });
        if (k && j) {
          const q = o + k * (across + 1) + j;
          const b = q - across - 1;
          m.idx.push(b - 1, q - 1, q, b - 1, q, b);
        }
      }
    });
    locks++;
  };

  /** 在頭皮上平均灑點 */
  const scatter = (n, fn) => {
    let made = 0;
    for (let i = 0; i < n * 3 && made < n; i++) {
      const y = 1 - ((i + 0.5) / (n * 3)) * 1.62;
      const r = Math.sqrt(Math.max(0, 1 - y * y));
      const a = i * 2.399963 + rnd() * 0.5;
      const d = V.norm([r * Math.sin(a), y, -r * Math.cos(a)]);
      const p = surf(d);
      const k = mask(p);
      if (k < 0.0035) continue;
      if (rnd() > 0.62) continue;
      made++;
      fn(d, p, k);
    }
  };
  const zone = (d) => {
    const front = ss(0.35, 0.8, -d[2]) * ss(-0.2, 0.3, d[1]);
    const side = ss(0.55, 0.9, Math.abs(d[0]));
    const back = ss(0.3, 0.8, d[2]);
    return { front, side, back, crown: ss(0.55, 0.95, d[1]) };
  };
  const partOf = (d) => (d[0] < 0.018 ? -1 : 1) * (0.25 + 0.5 * rnd()); // 瀏海從中間偏一點分開
  // 底層：把頭皮蓋住
  scatter(250, (d) => {
    const z = zone(d);
    lock(d, { len: 0.055 + 0.02 * z.crown - 0.012 * z.side, lift: 0.009 + 0.008 * z.crown, width: 0.026, steps: 5, part: partOf(d), dark: 0.55, flick: 0, droop: 0.25, curl: 0.2 });
  });
  // 中層：蓬度
  scatter(230, (d) => {
    const z = zone(d);
    lock(d, { len: (0.085 + 0.016 * z.crown - 0.022 * z.side - 0.02 * z.back * ss(0.2, -0.3, d[1])) * (0.8 + 0.4 * rnd()), lift: 0.017 + 0.013 * z.crown + 0.006 * z.back - 0.005 * z.side, width: 0.021 + 0.007 * rnd(), steps: 8, part: partOf(d), dark: 0.8, flick: 0.35, curl: 0.35 });
  });
  // 上層：看得到的一束一束
  scatter(210, (d) => {
    const z = zone(d);
    lock(d, { len: (0.092 + 0.012 * z.crown - 0.022 * z.side - 0.02 * z.back * ss(0.2, -0.3, d[1])) * (0.75 + 0.5 * rnd()), lift: 0.024 + 0.014 * z.crown + 0.007 * z.back - 0.007 * z.side, width: 0.012 + 0.009 * rnd(), steps: 9, part: partOf(d), dark: 1.05, flick: 0.6 * rnd(), curl: 0.5, bow: 0.3 });
  });
  // 瀏海：從前面的髮際線往下，蓋到眉毛附近
  for (let i = 0; i < 46; i++) {
    const x = lerp(-0.062, 0.062, (i + 0.5) / 46) + (rnd() - 0.5) * 0.006;
    const d = V.norm([x / 0.1, 0.62 + 0.22 * rnd(), -0.78]);
    const s = x < 0.012 ? -1 : 1;
    lock(d, { len: 0.072 + 0.034 * rnd() + 0.012 * ss(0.02, 0.055, Math.abs(x)), lift: 0.02 + 0.012 * rnd(), width: 0.009 + 0.009 * rnd(), steps: 10, part: s * (0.1 + 0.6 * rnd()), dark: 1, flick: 0.15 * rnd(), droop: 1.15, curl: 0.55, bow: 0.34 });
  }
  // 額頭兩邊到太陽穴
  for (const s of [-1, 1]) for (let i = 0; i < 16; i++) {
    const d = V.norm([s * lerp(0.5, 0.82, i / 15), 0.5 + 0.2 * rnd(), lerp(-0.72, -0.42, i / 15)]);
    lock(d, { len: 0.066 + 0.026 * rnd(), lift: 0.016 + 0.009 * rnd(), width: 0.012 + 0.008 * rnd(), steps: 8, part: s * 0.35, dark: 0.95, flick: 0.2 * rnd(), droop: 1.1, curl: 0.4, bow: 0.3 });
  }
  // 鬢角、蓋住耳朵上緣
  for (const s of [-1, 1]) for (let i = 0; i < 26; i++) {
    const d = V.norm([s * 0.85, 0.34 + 0.24 * rnd(), lerp(-0.42, 0.42, i / 25)]);
    lock(d, { len: 0.07 + 0.03 * rnd(), lift: 0.017 + 0.006 * rnd(), width: 0.013 + 0.007 * rnd(), steps: 8, dark: 0.95, flick: 0.25 * rnd(), droop: 0.85, curl: 0.5 });
  }
  // 後頸
  for (let i = 0; i < 34; i++) {
    const a = lerp(-1.15, 1.15, i / 33);
    const d = V.norm([Math.sin(a), 0.12 - 0.34 * rnd(), Math.cos(a)]);
    lock(d, { len: 0.065 + 0.03 * rnd(), lift: 0.012 + 0.006 * rnd(), width: 0.014 + 0.006 * rnd(), steps: 7, dark: 0.85, flick: 0.3 * rnd(), droop: 0.9, curl: 0.4 });
  }
  m.locks = locks;
  m.top = top;
  return m;
}
void weldMap;
