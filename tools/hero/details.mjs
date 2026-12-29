import { Collider, relax, simulate } from './cloth.mjs';
import { Near, V, clip, filter, gauss, lerp, loops, merge, mixSkin, noise, normals, ss } from './lib.mjs';
import { JACKET_HEM, fitting, gap, ribBand } from './clothes.mjs';

/** [主角模型] 衣服上的零件：羅紋收口、帽子、拉鍊、抽繩、口袋、縫線 */

/** 附近衣服的權重（小零件跟著衣服動） */
/** use：只用哪些頂點（手垂下來時袖口貼著腰，下襬不能跟著手動） */
export function skinner(full, use = () => true) {
  const list = full.pos.map((_, i) => i).filter((i) => use(full.skin[i]));
  const mesh = { pos: list.map((i) => full.pos[i]), skin: list.map((i) => full.skin[i]) };
  const near = new Near(mesh.pos, 0.025);
  return (p) => {
    const list = near.find(p, 3);
    const t = list.reduce((a, [, d]) => a + 1 / (d + 0.002), 0);
    return mixSkin(list.map(([i, d]) => [mesh.skin[i], 1 / (d + 0.002) / t]));
  };
}

/** 從外面往 dir 射一條線，打到網格的哪裡（找離起點最近的） */
export function caster(mesh) {
  const n = normals(mesh);
  const { pos, idx } = mesh;
  const ball = new Float64Array((idx.length / 3) * 4); // 每個三角形的包圍球，先快速排除
  for (let i = 0; i < idx.length; i += 3) {
    const c = V.mul(V.add(V.add(pos[idx[i]], pos[idx[i + 1]]), pos[idx[i + 2]]), 1 / 3);
    ball.set([...c, Math.max(V.dist(c, pos[idx[i]]), V.dist(c, pos[idx[i + 1]]), V.dist(c, pos[idx[i + 2]])) ** 2 * 1.02], (i / 3) * 4);
  }
  return (o, d) => {
    let best = null;
    for (let i = 0, k = 0; i < idx.length; i += 3, k += 4) {
      const bx = ball[k] - o[0];
      const by = ball[k + 1] - o[1];
      const bz = ball[k + 2] - o[2];
      const bt = bx * d[0] + by * d[1] + bz * d[2];
      if (bx * bx + by * by + bz * bz - bt * bt > ball[k + 3]) continue;
      const a = pos[idx[i]];
      const e1 = V.sub(pos[idx[i + 1]], a);
      const e2 = V.sub(pos[idx[i + 2]], a);
      const h = V.cross(d, e2);
      const det = V.dot(e1, h);
      if (Math.abs(det) < 1e-12) continue;
      const s = V.sub(o, a);
      const u = V.dot(s, h) / det;
      if (u < 0 || u > 1) continue;
      const q = V.cross(s, e1);
      const v = V.dot(d, q) / det;
      if (v < 0 || u + v > 1) continue;
      const t = V.dot(e2, q) / det;
      if (t < 0 || (best && t >= best.t)) continue;
      best = { t, p: V.mad(o, d, t), n: V.norm(V.add(V.add(V.mul(n[idx[i]], 1 - u - v), V.mul(n[idx[i + 1]], u)), V.mul(n[idx[i + 2]], v))) };
    }
    return best;
  };
}

/** 管子：points 一串點，radius(i) 半徑 */
export function tube(points, radius, skinAt, seg = 8, flat = 1) {
  const m = { pos: [], uv: [], idx: [], skin: [] };
  const n = points.length;
  const r = typeof radius === 'function' ? radius : () => radius;
  let up = [0.13, 0.2, 1];
  let len = 0;
  points.forEach((p, i) => {
    const t = V.norm(V.sub(points[Math.min(n - 1, i + 1)], points[Math.max(0, i - 1)]));
    const side = V.norm(V.cross(t, up));
    up = V.cross(side, t);
    if (i) len += V.dist(p, points[i - 1]);
    for (let j = 0; j <= seg; j++) {
      const a = (j / seg) * Math.PI * 2;
      m.pos.push(V.add(p, V.add(V.mul(side, Math.cos(a) * r(i)), V.mul(up, Math.sin(a) * r(i) * flat))));
      m.uv.push([j / seg, len]);
      m.skin.push(skinAt(p));
      if (i && j) {
        const c = i * (seg + 1) + j;
        const b = c - seg - 1;
        m.idx.push(b - 1, c - 1, c, b - 1, c, b);
      }
    }
  });
  return m;
}

/** 方向不對就整片翻過來：面要朝 out */
function face(m, out) {
  const n = normals(m);
  let s = 0;
  m.pos.forEach((p, i) => (s += V.dot(n[i], out(p))));
  if (s < 0) for (let i = 0; i < m.idx.length; i += 3) [m.idx[i], m.idx[i + 1]] = [m.idx[i + 1], m.idx[i]];
  return m;
}

/**
 * 貼在衣服上的一片（口袋、袋蓋、徽章）：center 附近沿著 out 投影，寬 w 高 h，
 * lift(u, v) 離布面多高（u、v 是 -1～1）；邊緣自動收下去變成有厚度的布片
 */
export function patch(cast, skinAt, { center, out, up, w, h, nu = 10, nv = 12, lift = () => 0.004, edge = true, flatten = 6 }) {
  const n = V.norm(out);
  const y = V.norm(V.mad(up, n, -V.dot(up, n)));
  const x = V.cross(y, n);
  const m = { pos: [], uv: [], idx: [], skin: [] };
  const U = [];
  const W = [];
  const grid = (k) => {
    const r = Array.from({ length: k + 1 }, (_, i) => -1 + (2 * i) / k);
    return edge ? [-1, ...r.map((v) => v * 0.985), 1] : r;
  };
  U.push(...grid(nu));
  W.push(...grid(nv));
  const depth = W.map((v) => U.map((u) => {
    const o = V.add(V.add(V.mad(center, n, 0.12), V.mul(x, (u * w) / 2)), V.mul(y, (v * h) / 2));
    const hit = cast(o, V.mul(n, -1));
    return hit ? hit.t : NaN;
  }));
  // 補洞、壓平（口袋的布比底下的皺褶平）
  const all = depth.flat().filter((v) => !Number.isNaN(v));
  const mean = all.reduce((a, b) => a + b, 0) / all.length;
  for (const r of depth) for (let i = 0; i < r.length; i++) if (Number.isNaN(r[i])) r[i] = mean;
  const base = depth.map((r) => [...r]);
  for (let k = 0; k < flatten; k++) for (let j = 0; j < depth.length; j++) for (let i = 0; i < U.length; i++) {
    const a = depth[Math.max(0, j - 1)][i];
    const b = depth[Math.min(depth.length - 1, j + 1)][i];
    const c = depth[j][Math.max(0, i - 1)];
    const d = depth[j][Math.min(U.length - 1, i + 1)];
    depth[j][i] = Math.min(lerp(depth[j][i], (a + b + c + d) / 4, 0.6), base[j][i]);
  }
  W.forEach((v, j) => U.forEach((u, i) => {
    const rim = edge && (j === 0 || i === 0 || j === W.length - 1 || i === U.length - 1);
    const z = 0.12 - (rim ? base[j][i] + 0.002 : depth[j][i] - lift(u, v));
    const p = V.add(V.add(V.mad(center, n, z), V.mul(x, (u * w) / 2)), V.mul(y, (v * h) / 2));
    m.pos.push(p);
    m.uv.push(edge ? [(u * w) / 2, (v * h) / 2] : [(1 + u) / 2, (1 + v) / 2]);
    m.skin.push(skinAt(p));
    if (i && j) {
      const c = j * U.length + i;
      const b = c - U.length;
      m.idx.push(b - 1, c - 1, c, b - 1, c, b);
    }
  }));
  return face(m, () => n);
}

/** 沿著衣服表面的一條縫線（細細的凸起） */
export function seam(cast, skinAt, points, out, r = 0.0016) {
  const path = [];
  for (const q of points) {
    const hit = cast(V.mad(q, out, 0.12), V.mul(out, -1));
    if (hit) path.push(V.mad(hit.p, hit.n, r * 0.35));
  }
  return tube(path, r, skinAt, 5);
}

export function jacketDetails(B, jacket, body) {
  const F = fitting(B, body);
  const { P } = F;
  const skinAt = skinner(jacket);
  const arm = (w) => Object.entries(w).reduce((a, [b, k]) => (/shoulder|elbow|wrist|thumb|index|middle|ring|pinky/.test(b) ? a + k : a), 0);
  const trunk = skinner(jacket, (w) => arm(w) < 0.05);
  const bodySkin = skinner(body, (w) => arm(w) > 0.9);
  const cast = caster(jacket);
  const rib = [];
  for (const S of ['L', 'R']) rib.push(face(ribBand(F[`cuff${S}`], { ease: 0.006, length: 0.05, seg: 40, taper: 0.003, skinAt: bodySkin }), (p) => V.sub(p, F[`cuff${S}`].center)));
  const hem = { ...F.hip, at: (a, e, u) => F.hip.at(a, e, u + JACKET_HEM - 0.96) };
  let open = 0;
  while (hem.at(open, 0.03, 0)[0] < gap(JACKET_HEM) - 0.004) open += 0.01;
  rib.push(face(ribBand(hem, { ease: 0.028, length: 0.055, from: open, to: 2 * Math.PI - open, seg: 90, taper: 0.002, skinAt: trunk }), (p) => [p[0], 0, p[2] - 0.03]));

  // 前襟：找出外套前面的邊緣，做成摺起來的布邊＋拉鍊
  const zip = [];
  const trim = [];
  const eyelets = [];
  const rimAll = loops(jacket).flatMap((l) => l.v);
  const front = {};
  for (const s of [-1, 1]) {
    const pts = rimAll.map((i) => jacket.pos[i]).filter((p) => p[2] < 0.01 && p[0] * s > 0.02 && p[0] * s < 0.125 && p[1] > JACKET_HEM + 0.004 && p[1] < 1.468).sort((a, b) => a[1] - b[1]);
    const line = [];
    for (let y = JACKET_HEM - 0.052; y < 1.462; y += 0.006) {
      let sum = [0, 0, 0];
      let k = 0;
      for (const p of pts) {
        const w = Math.exp(-(((p[1] - Math.max(y, JACKET_HEM + 0.01)) / 0.007) ** 2));
        sum = V.mad(sum, p, w);
        k += w;
      }
      if (k > 1e-6) line.push([sum[0] / k, y, sum[2] / k]);
    }
    for (let r = 0; r < 3; r++) for (let i = 1; i < line.length - 1; i++) line[i] = V.mix(line[i], V.mix(line[i - 1], line[i + 1], 0.5), 0.5);
    front[s] = line;
    // 布邊：剖面 [往中間多少, 往外多少]
    const prof = [[-0.026, 0.0005], [-0.024, 0.0032], [-0.004, 0.0036], [0.001, 0.002], [0.002, -0.001], [-0.004, -0.0035], [-0.03, -0.004]];
    const m = { pos: [], uv: [], idx: [], skin: [] };
    line.forEach((p, i) => {
      const out = V.norm([p[0] * 0.55, 0, -0.1]);
      const inward = V.norm([-s, 0, -s * out[0] * s * 0 + (out[0] * s) / out[2] * 1]);
      prof.forEach(([a, b], j) => {
        const q = V.mad(V.mad(p, inward, a), out, b);
        m.pos.push(q);
        m.uv.push([a, p[1]]);
        m.skin.push(skinAt(p));
        if (i && j) {
          const c = i * prof.length + j;
          const d = c - prof.length;
          m.idx.push(d - 1, c - 1, c, d - 1, c, d);
        }
      });
    });
    trim.push(face(m, (p) => [0, 0, -1]));
    zip.push(tube(line.map((p) => V.add(p, [-s * 0.0035, 0, -0.001])), (i) => (i % 2 ? 0.0026 : 0.0015), skinAt, 5));
    if (s < 0) zip.push(tube([0, 0.006, 0.012, 0.018, 0.024].map((d) => V.add(line[2], [0.004, 0.016 - d, -0.004 - d * 0.1])), (i) => [0.004, 0.0045, 0.0022, 0.003, 0.0018][i], skinAt, 6)); // 拉鍊頭
  }

  // 帽子（放下來）：繞著脖子的一圈剖面，再用布料模擬讓它垂下來
  const hood = makeHood(jacket, skinAt, front);

  // 抽繩
  const cord = [];
  const tip = [];
  const castHood = caster(hood);
  for (const s of [-1, 1]) {
    const path = [];
    const x0 = 0.082;
    for (let y = 1.418; y > 1.165 + (s > 0 ? 0.02 : 0); y -= 0.012) {
      const x = s * (x0 - 0.004 * Math.sin((1.418 - y) * 9) + 0.01 * (1.418 - y));
      const o = [x, y, -0.35];
      const hits = [cast(o, [0, 0, 1]), castHood(o, [0, 0, 1])].filter(Boolean);
      if (!hits.length) continue;
      const z = Math.min(...hits.map((h) => h.p[2]));
      path.push([x, y, z - 0.004]);
    }
    for (let r = 0; r < 4; r++) for (let i = 1; i < path.length - 1; i++) path[i] = V.mix(path[i], V.mix(path[i - 1], path[i + 1], 0.5), 0.6);
    cord.push(tube(path, 0.0027, skinAt, 7));
    const e = path[path.length - 1];
    tip.push(tube([e, V.add(e, [0, -0.012, 0]), V.add(e, [0, -0.024, 0])], 0.0031, skinAt, 7));
    const t = path[0];
    eyelets.push(tube(Array.from({ length: 13 }, (_, i) => V.add(t, [Math.cos((i / 12) * 6.2832) * 0.0052, Math.sin((i / 12) * 6.2832) * 0.0052, -0.0005])), 0.0014, skinAt, 5));
  }

  // 口袋：左胸有蓋子的口袋、兩側斜口袋
  const cloth = [];
  const metal = [...tip, ...eyelets];
  const chest = { center: [-0.118, 1.285, -0.1], out: V.norm([-0.32, 0.05, -1]), up: [0, 1, 0] };
  cloth.push(patch(cast, skinAt, { ...chest, w: 0.098, h: 0.115, lift: () => 0.0035 }));
  cloth.push(patch(cast, skinAt, { ...chest, center: V.add(chest.center, [0, 0.053, 0]), w: 0.106, h: 0.034, nv: 5, lift: (u, v) => 0.0068 - 0.001 * v }));
  for (const s of [-1, 1]) {
    const out = V.norm([s * 0.75, 0, -1]);
    cloth.push(patch(cast, trunk, { center: [s * 0.145, 1.075, -0.08], out, up: V.norm([s * -0.35, 1, 0]), w: 0.02, h: 0.135, nu: 4, lift: (u) => 0.0048 - 0.001 * u * u }));
  }
  // 肩線、袖籠的縫線
  for (const s of [-1, 1]) {
    const a = P[s < 0 ? 'shoulderL' : 'shoulderR'];
    const ring = [];
    for (let i = 0; i <= 22; i++) {
      const t = lerp(-2.5, 2.5, i / 22);
      const dir = [s * 0.25, Math.cos(t), -Math.sin(t)];
      const hit = cast(V.mad(V.add(a, [-s * 0.012, -0.03, 0]), V.norm(dir), 0.2), V.mul(V.norm(dir), -1));
      if (hit) ring.push(V.mad(hit.p, hit.n, 0.0004));
    }
    cloth.push(tube(ring, 0.0017, skinAt, 5));
  }
  for (const y of [1.33]) cloth.push(seam(cast, skinAt, Array.from({ length: 24 }, (_, i) => [lerp(-0.155, 0.155, i / 23), y + 0.012 * gauss((i - 11.5) / 9), 0.1]), [0, 0, 1])); // 背後的橫線
  // 袖子上的徽章（圖案是遊戲自己的，貼圖在遊戲裡畫）
  const emblem = [-1, 1].map((s) => {
    const a = P[s < 0 ? 'shoulderL' : 'shoulderR'];
    const b = P[s < 0 ? 'elbowL' : 'elbowR'];
    const m = patch(cast, skinAt, { center: V.add(V.mix(a, b, 0.45), [s * 0.04, 0, 0]), out: V.norm([s, 0.05, -0.12]), up: V.sub(a, b), w: 0.074, h: 0.074, nu: 8, nv: 8, lift: () => 0.0012, edge: false, flatten: 1 });
    return m;
  });
  return { rib: merge(rib), hood, trim: merge([...trim, ...cloth]), cord: merge(cord), metal: merge([...zip, ...metal]), emblem: merge(emblem) };
}

function makeHood(jacket, skinAt, front) {
  const nu = 72;
  const T = 2.52; // 從背後往兩邊各轉多少（弧度），前面接到拉鍊的頂端
  const m = { pos: [], uv: [], idx: [], skin: [] };
  const rows = [];
  for (let i = 0; i <= nu; i++) {
    const t = lerp(-T, T, i / nu); // 0 = 背後
    const back = ss(1.9, 0.2, Math.abs(t));
    const frontK = ss(1.7, T, Math.abs(t));
    const dir = [Math.sin(t), 0, Math.cos(t)];
    const cx = lerp(0.082, 0.076, back);
    const base = [dir[0] * lerp(cx, 0.098, frontK * 0.6), lerp(1.492, 1.505, back) - 0.075 * frontK, 0.014 + dir[2] * lerp(0.082, 0.1, frontK)];
    const h = lerp(0.052, 0.05, back) - 0.024 * frontK;
    const D = 0.028 + 0.155 * back ** 1.4 + 0.03 * frontK;
    const out = 0.03 + 0.036 * back;
    // 剖面：[往外, 往上]，從脖子裡面往上翻、往外、往下垂，再收進去
    const prof = [
      [-0.004, -0.035], [-0.004, -0.01], [0.0, h * 0.45], [0.006, h * 0.85], [0.016, h], [0.028, h * 0.9], [out * 0.95, h * 0.5],
      [out * 1.15, 0.0], [out * 1.28 + 0.008 * back, -D * 0.35], [out * 1.2 + 0.01 * back, -D * 0.68], [out * 0.9 + 0.006 * back, -D * 0.93], [out * 0.45, -D * 1.02], [0.004, -D * 0.92],
    ];
    rows.push(prof.map(([a, b]) => V.add(base, [dir[0] * a * 1.05, b, dir[2] * a])));
  }
  const nv = 34;
  const spline = (P, t) => {
    const k = Math.min(P.length - 2, Math.floor(t));
    const u = t - k;
    const [a, b, c, d] = [P[Math.max(0, k - 1)], P[k], P[k + 1], P[Math.min(P.length - 1, k + 2)]];
    return [0, 1, 2].map((i) => 0.5 * (2 * b[i] + (c[i] - a[i]) * u + (2 * a[i] - 5 * b[i] + 4 * c[i] - d[i]) * u * u + (3 * b[i] - a[i] - 3 * c[i] + d[i]) * u ** 3));
  };
  rows.forEach((r, i) => {
    for (let j = 0; j <= nv; j++) {
      const p = spline(r, (j / nv) * (r.length - 1));
      m.pos.push(p);
      m.uv.push([(i / nu) * 0.62, (j / nv) * 0.4]);
      if (i && j) {
        const c = i * (nv + 1) + j;
        const b = c - nv - 1;
        m.idx.push(b - 1, c - 1, c, b - 1, c, b);
      }
    }
  });
  face(m, (p) => V.sub(p, [0, 1.47, 0.02]));
  const row = (i) => i % (nv + 1);
  const col = (i) => Math.floor(i / (nv + 1));
  const back = m.pos.map((p, i) => ss(1.9, 0.3, Math.abs(lerp(-T, T, col(i) / nu))));
  const inner = m.pos.map((p) => p);
  simulate(m, [new Collider(jacket, () => 0.005)], {
    axis: () => [0, -1, 0],
    long: () => 1.05,
    girth: (i) => 1 + 0.09 * back[i],
    pin: (i) => (Math.abs(lerp(-T, T, col(i) / nu)) > 2.15 ? 1 : row(i) < 8 || row(i) > nv - 1 ? 1 : row(i) < 13 ? 0.12 : row(i) > nv - 4 ? 0.3 : 0.015),
    steps: 90, gravity: 0.7, stir: 0.0011, seed: 21, bend: 0.2,
  });
  void inner;
  m.skin = m.pos.map((p, i) => {
    const w = { ...skinAt(p) };
    // 靠脖子的地方跟著脖子轉一點點，不要跟著手臂
    for (const b of Object.keys(w)) if (/shoulder|elbow|clavicle/.test(b)) {
      w.chest = (w.chest ?? 0) + w[b] * 0.7;
      w[b] *= 0.3;
    }
    const k = 0.35 * ss(1.5, 1.55, p[1]);
    for (const b in w) w[b] *= 1 - k;
    w.neck = (w.neck ?? 0) + k;
    return w;
  });
  return m;
}

export function pantsDetails(B, pants, body) {
  const F = fitting(B, body);
  const { P } = F;
  const skinAt = skinner(pants);
  const cast = caster(pants);
  const cloth = [];
  const metal = [];
  for (const s of [-1, 1]) {
    const S = s < 0 ? 'L' : 'R';
    const hip = P[`hip${S}`];
    const knee = P[`knee${S}`];
    const up = V.sub(hip, knee);
    const out = V.norm([s, 0, -0.12]);
    const c = V.add(V.mix(hip, knee, 0.6), [s * 0.07, 0, 0]);
    const puff = (u, v) => 0.012 + 0.004 * (1 - u * u) * (0.6 - 0.4 * v) + 0.0012 * noise(u * 3 + s, v * 3, 1);
    cloth.push(patch(cast, skinAt, { center: c, out, up, w: 0.142, h: 0.185, nu: 12, nv: 14, lift: puff, flatten: 10 }));
    cloth.push(patch(cast, skinAt, { center: V.mad(c, V.norm(up), 0.075), out, up, w: 0.152, h: 0.06, nu: 12, nv: 6, lift: (u, v) => 0.0195 + 0.001 * (1 - u * u) - 0.002 * v, flatten: 10 }));
    for (const u of [-0.052, 0.052]) {
      const o = V.add(V.mad(V.mad(c, V.norm(up), 0.058), out, 0.12), [0, 0, u]);
      const hit = cast(o, V.mul(out, -1));
      if (hit) metal.push(disc(V.mad(hit.p, out, 0.0235), out, 0.0058, skinAt));
    }
    // 外側、內側的車縫線
    const line = (z, d) => Array.from({ length: 34 }, (_, i) => {
      const y = lerp(0.99, 0.11, i / 33);
      const k = y > knee[1] ? V.mix(knee, hip, (y - knee[1]) / (hip[1] - knee[1])) : V.mix(P[`ankle${S}`], knee, (y - P[`ankle${S}`][1]) / (knee[1] - P[`ankle${S}`][1]));
      return [k[0], y, k[2] + z];
    }).map((p) => V.mad(p, d, 0.02));
    cloth.push(seam(cast, skinAt, line(0.012, out), out, 0.0018));
    cloth.push(seam(cast, skinAt, line(-0.01, [0, 0, -1]).slice(8, 17), [0, 0, -1], 0.0011)); // 膝蓋前面的褶線
  }
  return { trim: merge(cloth), metal: merge(metal) };
}

/** 小圓釦 */
function disc(c, n, r, skinAt) {
  const x = V.norm(V.cross(n, [0, 1, 0.01]));
  const y = V.cross(n, x);
  const m = { pos: [V.mad(c, n, 0.002)], uv: [[0, 0]], idx: [], skin: [skinAt(c)] };
  for (const [k, h] of [[0.65, 0.002], [1, 0.0008], [1, -0.003]]) for (let i = 0; i < 12; i++) {
    const a = (i / 12) * Math.PI * 2;
    m.pos.push(V.mad(V.add(V.mad(c, x, Math.cos(a) * r * k), V.mul(y, Math.sin(a) * r * k)), n, h));
    m.uv.push([0, 0]);
    m.skin.push(skinAt(c));
  }
  for (let i = 0; i < 12; i++) {
    const j = (i + 1) % 12;
    m.idx.push(0, 1 + i, 1 + j);
    for (const o of [1, 13]) m.idx.push(o + i, o + 12 + i, o + 12 + j, o + i, o + 12 + j, o + j);
  }
  return face(m, () => n);
}

/** 外套底下只看得到前面和下襬的 T 恤 */
export function innerTee(tee) {
  const see = (p) => (p[2] < 0.0 && Math.abs(p[0]) < gap(p[1]) + 0.022) || p[1] < 0.965 || (p[1] > 1.42 && Math.hypot(p[0], p[2]) < 0.105);
  return clip(filter(tee, (a, b, c) => [a, b, c].some((v) => see(tee.pos[v]))), (p) => p[1] - 0.918); // 只比外套長一點點
}

/** 把 mesh 推到 inner 外面（從 center(p) 往外看，最多推 most），兩層衣服才不會互相穿出來 */
export function outside(mesh, inner, center, { use = () => true, margin = 0.005, most = 0.03 } = {}) {
  const cast = caster(inner);
  const push = mesh.pos.map((p) => {
    if (!use(p)) return 0;
    const c = center(p);
    const d = V.sub(p, c);
    const r = V.len(d);
    const dir = V.mul(d, 1 / r);
    let far = 0;
    for (const dy of [-0.006, 0, 0.006]) {
      const from = V.add(V.mad(c, dir, r + most), [0, dy, 0]);
      const hit = cast(from, V.mul(dir, -1));
      if (hit) far = Math.max(far, r + most - hit.t);
    }
    return Math.max(0, Math.min(most, far + margin - r));
  });
  mesh.pos = mesh.pos.map((p, i) => (push[i] ? V.mad(p, V.norm(V.sub(p, center(p))), push[i]) : p));
  delete mesh.nor;
  return mesh;
}

/** 領口的滾邊 */
export function neckRib(tee) {
  const loop = loops(tee).filter((l) => l.v.length > 12).sort((a, b) => avg(tee, b) - avg(tee, a))[0].v.map((i) => tee.pos[i]);
  const c = V.mul(loop.reduce((a, p) => V.add(a, p), [0, 0, 0]), 1 / loop.length);
  const list = loop.map((p) => [Math.atan2(p[0] - c[0], p[2] - c[2]), p]).sort((a, b) => a[0] - b[0]).map((v) => v[1]);
  const path = Array.from({ length: 41 }, (_, i) => {
    const t = (i / 40) * list.length;
    return V.mix(list[Math.floor(t) % list.length], list[(Math.floor(t) + 1) % list.length], t % 1);
  });
  for (let r = 0; r < 4; r++) for (let i = 0; i < 40; i++) path[i] = V.mix(path[i], V.mix(path[(i + 39) % 40], path[(i + 1) % 40], 0.5), 0.5);
  path[40] = path[0];
  const skinAt = skinner(tee);
  const rows = [[0.012, -0.002, 0.0008], [0.01, 0, 0.0028], [0.002, 0.006, 0.0032], [-0.002, 0.009, 0.001], [-0.0015, 0.007, -0.0015]];
  const m = { pos: [], uv: [], idx: [], skin: [] };
  let arc = 0;
  path.forEach((p, i) => {
    if (i) arc += V.dist(p, path[i - 1]);
    const o = V.norm([p[0] - c[0], 0.0, p[2] - c[2]]);
    rows.forEach(([out, y, lift], j) => {
      m.pos.push(V.add(V.mad(p, o, out * 0.8 + lift * 0.3), [0, y * 0.9 - out * 0.35 + lift, 0]));
      m.uv.push([arc, y + out]);
      m.skin.push(skinAt(p));
      if (i && j) {
        const k = i * rows.length + j;
        const b = k - rows.length;
        m.idx.push(b - 1, k - 1, k, b - 1, k, b);
      }
    });
  });
  return face(m, () => [0, 1, 0]);
}
const avg = (m, l) => l.v.reduce((a, i) => a + m.pos[i][1], 0) / l.v.length;
void relax;

/** 沒有帽子的外套：翻下來的領子 */
export function foldCollar(jacket) {
  const skinAt = skinner(jacket);
  const T = 2.5;
  const m = { pos: [], uv: [], idx: [], skin: [] };
  const nu = 56;
  const prof = [[-0.002, -0.03], [0.0, 0.0], [0.002, 0.022], [0.008, 0.034], [0.015, 0.036], [0.021, 0.028], [0.029, 0.006], [0.036, -0.016], [0.034, -0.0185], [0.026, 0.002]];
  for (let i = 0; i <= nu; i++) {
    const t = lerp(-T, T, i / nu);
    const back = ss(1.9, 0.2, Math.abs(t));
    const frontK = ss(1.6, T, Math.abs(t));
    const c = [Math.sin(t) * lerp(0.082, 0.09, frontK * 0.6), lerp(1.492, 1.5, back) - 0.06 * frontK, 0.014 + Math.cos(t) * lerp(0.082, 0.096, frontK)];
    prof.forEach(([a, b], j) => {
      const k = lerp(1, 1.5, frontK * ss(6, 8, j)); // 前面的領尖比較長
      m.pos.push(V.add(c, [Math.sin(t) * a * 1.1, b * (b < 0 ? k : 1 - 0.35 * frontK), Math.cos(t) * a]));
      m.uv.push([i * 0.01, j * 0.008]);
      m.skin.push(skinAt(c));
      if (i && j) {
        const q = i * prof.length + j;
        const e = q - prof.length;
        m.idx.push(e - 1, q - 1, q, e - 1, q, e);
      }
    });
  }
  return face(m, (p) => V.sub(p, [0, 1.47, 0.02]));
}
