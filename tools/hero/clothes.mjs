import { Collider, relax, simulate } from './cloth.mjs';
import { V, clip, filter, gauss, lerp, normals, ss, subdivide, weldMap } from './lib.mjs';

/** [主角模型] 衣服的本體：T 恤、連帽外套、工裝褲。都從貼身的網格放大，再用布料模擬 */
const share = (w, re) => Object.entries(w).reduce((a, [b, k]) => (re.test(b) ? a + k : a), 0);

/** 貼身網格：UV 接縫合併，細分 */
export function tights(B, rounds) {
  const raw = B.extract((f) => f.g === 'helper-tights');
  const id = weldMap(raw.pos);
  let m = filter({ pos: raw.pos, uv: null, skin: raw.skin, idx: raw.idx.map((i) => id[i]) }, (a, b, c) => a !== b && b !== c && a !== c);
  for (let i = 0; i < rounds; i++) m = subdivide(m);
  return m;
}

const bonesOf = (B) => Object.fromEntries(B.bones.map((b) => [b.name, b.pos]));

/** 每個頂點布料的長度方向（沿著它跟著的骨頭） */
function grain(mesh, P) {
  const seg = { shoulder: 'elbow', elbow: 'wrist', hip: 'knee', knee: 'ankle' };
  return mesh.skin.map((w) => {
    let d = [0, 0, 0];
    for (const b in w) {
      const m = b.match(/^(shoulder|elbow|hip|knee)([LR])$/);
      const v = m ? V.norm(V.sub(P[seg[m[1]] + m[2]], P[m[1] + m[2]])) : [0, -1, 0];
      d = V.mad(d, v, w[b]);
    }
    return V.norm(d);
  });
}

function inflate(mesh, ease) {
  const n = normals(mesh);
  mesh.pos = mesh.pos.map((p, i) => V.mad(p, n[i], ease(i, p)));
}

/** 沿著手臂、腿量到哪裡：0 關節上端～1 下端（可以超過） */
const along = (P, a, b) => {
  const d = V.sub(P[b], P[a]);
  const l = V.dot(d, d);
  return (p) => V.dot(V.sub(p, P[a]), d) / l;
};

/**
 * 收口的一圈（袖口、褲腳、下襬）：從身體在這個高度的剖面量出每個方向的半徑。
 * at(a, ease)：角度 a（0 正面 -Z、逆時針往 +X）、離身體 ease 的點；angle(p)：這個點在哪個角度
 */
export function ringOf(body, center, axis, { tol = 0.02, near = 0.2, use = () => true } = {}) {
  const front = V.norm(V.mad([0, 0, -1], axis, -V.dot([0, 0, -1], axis)));
  const right = V.cross(front, axis);
  const N = 48;
  const r = new Array(N).fill(0);
  const angle = (p) => {
    const d = V.sub(p, center);
    return Math.atan2(V.dot(d, right), V.dot(d, front));
  };
  body.pos.forEach((p, i) => {
    const d = V.sub(p, center);
    if (Math.abs(V.dot(d, axis)) > tol || V.len(d) > near || !use(i, p)) return;
    const k = ((Math.round((angle(p) / (2 * Math.PI)) * N) % N) + N) % N;
    r[k] = Math.max(r[k], Math.hypot(V.dot(d, right), V.dot(d, front)));
  });
  for (let k = 0; k < N; k++) if (!r[k]) {
    let a = 1;
    while (!r[(k - a + N) % N] && a < N) a++;
    let b = 1;
    while (!r[(k + b) % N] && b < N) b++;
    r[k] = -lerp(r[(k - a + N) % N], r[(k + b) % N], a / (a + b));
  }
  let q = r.map(Math.abs);
  for (let t = 0; t < 4; t++) q = q.map((v, k) => (q[(k + N - 1) % N] + 2 * v + q[(k + 1) % N]) / 4);
  const radius = (a) => {
    const t = ((a / (2 * Math.PI)) * N + N * 4) % N;
    const k = Math.floor(t);
    return lerp(q[k], q[(k + 1) % N], t - k);
  };
  const at = (a, ease = 0, up = 0) => V.mad(V.add(V.mad(center, right, Math.sin(a) * (radius(a) + ease)), V.mul(front, Math.cos(a) * (radius(a) + ease))), axis, up);
  return { angle, radius, at, center, axis };
}

/** 羅紋收口：一圈往 axis 反方向長 length 的帶子，邊緣往裡面收 */
export function ribBand(ring, { ease, length, thick = 0.006, from = -Math.PI, to = Math.PI, seg = 64, taper = 0, skinAt }) {
  const rows = [[0.012, -0.002], [0.002, thick * 0.7], [-0.12 * length, thick], [-0.5 * length, thick * 1.05], [-0.88 * length, thick], [-length, thick * 0.6], [-length, -0.001], [-0.8 * length, -0.003]];
  const m = { pos: [], uv: [], idx: [], skin: [] };
  let arc = 0;
  for (let i = 0; i <= seg; i++) {
    const a = lerp(from, to, i / seg);
    if (i) arc += V.dist(ring.at(a, ease, 0), ring.at(lerp(from, to, (i - 1) / seg), ease, 0));
    rows.forEach(([y, e], j) => {
      const p = ring.at(a, ease + e + (taper * y) / length, y);
      m.pos.push(p);
      m.uv.push([arc, y]);
      m.skin.push(skinAt(p));
      if (i && j) {
        const c = i * rows.length + j;
        const b = c - rows.length;
        m.idx.push(b - 1, c - 1, c, b - 1, c, b);
      }
    });
  }
  return m;
}

/** 把靠近收口的頂點接到收口那一圈上 */
function gather(m, ring, ease, amount) {
  m.pos.forEach((p, i) => {
    const k = amount(i, p);
    if (k <= 0) return;
    const d = V.dot(V.sub(p, ring.center), ring.axis);
    m.pos[i] = V.mix(p, ring.at(ring.angle(p), ease, d), k);
  });
}

/** 做衣服要量的位置 */
export function fitting(B, body) {
  const P = bonesOf(B);
  const notArm = (i) => share(body.skin[i], /shoulder|elbow|wrist|clavicle/) < 0.3;
  const hem = {};
  for (const y of [0.9, 0.93, 0.96, 0.99]) hem[y] = ringOf(body, [0, y, 0.03], [0, 1, 0], { near: 0.24, use: notArm });
  const wide = (a) => Math.max(...Object.values(hem).map((h) => h.radius(a)));
  const hip = { ...hem[0.96], at: (a, ease = 0, up = 0) => [Math.sin(a) * (wide(a) + ease), 0.96 + up, 0.03 - Math.cos(a) * (wide(a) + ease)], radius: wide };
  const out = { P, hip };
  for (const S of ['L', 'R']) {
    const d = V.norm(V.sub(P[`elbow${S}`], P[`wrist${S}`]));
    out[`cuff${S}`] = ringOf(body, V.mad(P[`wrist${S}`], d, 0.032), d, { tol: 0.014, near: 0.07, use: (i) => share(body.skin[i], /elbow|wrist/) > 0.8 });
    const c = [P[`ankle${S}`][0], 0.075, P[`ankle${S}`][2] - 0.004];
    out[`leg${S}`] = { center: c, axis: [0, 1, 0], angle: (p) => Math.atan2(p[0] - c[0], c[2] - p[2]), at: (a, ease = 0, up = 0) => [c[0] + Math.sin(a) * (0.058 + ease), c[1] + up, c[2] - Math.cos(a) * (0.078 + ease)] };
  }
  return out;
}

export function makePants(B, base, body) {
  const F = fitting(B, body);
  const { P } = F;
  const knee = { L: along(P, 'kneeL', 'ankleL'), R: along(P, 'kneeR', 'ankleR') };
  const hip = { L: along(P, 'hipL', 'kneeL'), R: along(P, 'hipR', 'kneeR') };
  const m = clip(clip(base, (p, i) => 1.035 - p[1] - 3 * share(base.skin[i] ?? {}, /shoulder|elbow|wrist/)), (p) => p[1] - 0.075);
  const side = m.pos.map((p) => (p[0] < 0 ? 'L' : 'R'));
  const shin = m.pos.map((p, i) => knee[side[i]](p));
  const thigh = m.pos.map((p, i) => hip[side[i]](p));
  relax(m, 5, 0.5, (i) => (m.pos[i][1] > 1.0 ? 1 : 0));
  inflate(m, (i, p) => {
    const waist = ss(0.94, 1.03, p[1]);
    let e = lerp(0.015, 0.005, waist);
    e = lerp(e, 0.02, ss(0.1, 0.5, thigh[i]));
    return lerp(e, 0.026, ss(0.1, 0.6, shin[i]));
  });
  for (const S of ['L', 'R']) gather(m, F[`leg${S}`], 0.004, (i, p) => (side[i] === S ? ss(0.17, 0.09, p[1]) : 0));
  const low = m.pos.map((p) => p[1] < 0.86);
  m.pos.forEach((p, i) => {
    if (low[i]) p[0] = side[i] === 'L' ? Math.min(p[0], -0.004) : Math.max(p[0], 0.004);
  });
  const g = grain(m, P);
  simulate(m, [new Collider(body, (p) => (p[1] > 0.98 ? 0.003 : 0.006))], {
    axis: (i) => g[i],
    long: (i) => 1.03 + 0.06 * gauss((shin[i] - 0.05) / 0.22) + 0.17 * ss(0.5, 0.9, shin[i]) + 0.03 * gauss((thigh[i] - 0.1) / 0.2),
    girth: (i) => 1 + 0.06 * ss(0.6, 0.85, shin[i]) * ss(1.0, 0.92, shin[i]),
    pin: (i) => (m.pos[i][1] > 1.012 || m.pos[i][1] < 0.088 ? 1 : 0),
    limit: (x, i) => {
      if (low[i]) x[i * 3] = side[i] === 'L' ? Math.min(x[i * 3], -0.002) : Math.max(x[i * 3], 0.002);
      x[i * 3 + 1] = Math.max(x[i * 3 + 1], 0.07);
    },
    seed: 5,
  });
  return m;
}

export function makeTee(B, base, body, { sleeve = 0.62 } = {}) {
  const F = fitting(B, body);
  const { P } = F;
  const arm = { L: along(P, 'shoulderL', 'elbowL'), R: along(P, 'shoulderR', 'elbowR') };
  const S = (p) => (p[0] < 0 ? 'L' : 'R');
  let m = clip(base, (p, i) => p[1] - 0.892 + 5 * share(base.skin[i] ?? {}, /elbow|wrist/));
  m = clip(m, (p, i) => (share(m.skin[i] ?? {}, /shoulder|elbow|wrist/) > 0.5 ? sleeve - arm[S(p)](p) : 1));
  m = clip(m, (p) => neckCut(p, 0.074 + 0.024 * ss(0.04, -0.06, p[2]), 1.485, 0.085));
  relax(m, 4, 0.5, (i) => (m.pos[i][1] > 1.44 ? 1 : 0));
  const sl = m.pos.map((p, i) => share(m.skin[i], /shoulder/) * ss(0.1, 0.5, arm[S(p)](p)));
  inflate(m, (i, p) => lerp(lerp(0.012, 0.004, ss(1.36, 1.46, p[1])), 0.02, sl[i]));
  gather(m, F.hip, 0.023, (i, p) => (share(m.skin[i], /shoulder|elbow/) < 0.1 ? ss(1.03, 0.97, p[1]) : 0));
  const g = grain(m, P);
  simulate(m, [new Collider(body, (p) => lerp(0.003, 0.021, ss(1.06, 1.0, p[1])))], {
    axis: (i) => g[i], long: () => 1.03, girth: (i) => 1 + 0.03 * ss(1.1, 0.95, m.pos[i][1]), pin: (i) => (neckCut(m.pos[i], 0.074 + 0.024 * ss(0.04, -0.06, m.pos[i][2]), 1.485, 0.085) < 0.012 ? 1 : 0), steps: 110, seed: 9,
  });
  return m;
}

/** 領口：離脖子中心 r 以外才留著；前面往下挖 dip */
function neckCut(p, r, top, dip) {
  if (p[1] < 1.4) return 1;
  const t = ss(0.05, -0.09, p[2] - 0.0);
  const y = top - dip * t;
  const d = Math.hypot(p[0], (p[2] - 0.012) * 0.85);
  return Math.max(y - p[1], p[1] > 1.55 ? -1 : d - r - 0.03 * ss(1.47, 1.53, p[1]) * 0);
}

/** 外套前面打開的半寬 */
export const gap = (y) => 0.05 + 0.02 * ss(1.38, 1.5, y) + 0.012 * ss(1.15, 0.93, y);
export const JACKET_HEM = 0.985;

export function makeJacket(B, base, body) {
  const F = fitting(B, body);
  const { P } = F;
  const S = (p) => (p[0] < 0 ? 'L' : 'R');
  const up = { L: along(P, 'shoulderL', 'elbowL'), R: along(P, 'shoulderR', 'elbowR') };
  const cuff = (p) => {
    const c = F[`cuff${S(p)}`];
    return V.dot(V.sub(p, c.center), c.axis); // 離袖口還有多遠
  };
  const armW = (w) => share(w ?? {}, /shoulder|elbow|wrist/);
  let m = clip(base, (p, i) => p[1] - JACKET_HEM + 6 * armW(base.skin[i]));
  m = clip(m, (p, i) => (armW(m.skin[i]) > 0.6 ? cuff(p) : 1));
  m = clip(m, (p) => neckCut(p, 0.07, 1.505, 0.05));
  m = clip(m, (p) => (p[2] < 0.0 && p[1] > 0.9 ? Math.abs(p[0]) - gap(p[1]) : 1));
  relax(m, 8, 0.5);
  const arm = m.skin.map(armW);
  const f = m.pos.map(cuff);
  const u = m.pos.map((p) => up[S(p)](p));
  inflate(m, (i, p) => {
    const torso = lerp(0.032, 0.012, ss(1.34, 1.49, p[1]));
    const sleeve = lerp(0.015, 0.026, ss(0.1, 0.7, u[i]));
    return lerp(torso, sleeve, ss(0.35, 0.85, arm[i]));
  });
  gather(m, F.hip, 0.031, (i, p) => (arm[i] < 0.3 ? ss(1.06, 0.995, p[1]) : 0));
  for (const s of ['L', 'R']) gather(m, F[`cuff${s}`], 0.009, (i, p) => (arm[i] > 0.6 && S(p) === s ? ss(0.05, 0.008, f[i]) : 0));
  const g = grain(m, P);
  const edge = m.pos.map((p, i) => (p[2] < 0 && arm[i] < 0.3 && Math.abs(Math.abs(p[0]) - gap(p[1])) < 0.006 ? Math.sign(p[0]) : 0));
  const isArm = (i) => ss(0.4, 0.8, arm[i]);
  simulate(m, [new Collider(body, (p) => lerp(lerp(0.01, 0.019, ss(1.4, 1.25, p[1]) * ss(0.2, 0.15, Math.abs(p[0]))), 0.028, ss(1.1, 1.0, p[1])))], {
    axis: (i) => g[i],
    long: (i) => lerp(1.025 + 0.03 * ss(1.16, 1.02, m.pos[i][1]), 1.05 + 0.05 * ss(0.12, 0.03, f[i]) + 0.08 * gauss((u[i] - 1) / 0.25), isArm(i)),
    girth: (i) => lerp(1 + 0.04 * ss(1.15, 1.02, m.pos[i][1]), 1 + 0.05 * gauss((f[i] - 0.05) / 0.03), isArm(i)),
    pin: (i) => (neckCut(m.pos[i], 0.07, 1.505, 0.05) < 0.012 ? 1 : (arm[i] > 0.6 && f[i] < 0.012) || (arm[i] < 0.3 && m.pos[i][1] < JACKET_HEM + 0.012) ? 1 : m.pos[i][2] < 0 && Math.abs(Math.abs(m.pos[i][0]) - gap(m.pos[i][1])) < 0.014 && arm[i] < 0.3 ? 0.03 : 0),
    limit: (x, i) => {
      if (arm[i] < 0.3) x[i * 3 + 1] = Math.max(x[i * 3 + 1], JACKET_HEM - 0.004);
      if (edge[i]) x[i * 3] = edge[i] * Math.max(gap(x[i * 3 + 1]) - 0.004, Math.min(gap(x[i * 3 + 1]) + 0.012, x[i * 3] * edge[i]));
      else if (arm[i] > 0.6 && f[i] < 0.2) {
        const c = F[`cuff${x[i * 3] < 0 ? 'L' : 'R'}`];
        const d = (x[i * 3] - c.center[0]) * c.axis[0] + (x[i * 3 + 1] - c.center[1]) * c.axis[1] + (x[i * 3 + 2] - c.center[2]) * c.axis[2];
        if (d < -0.004) for (let k = 0; k < 3; k++) x[i * 3 + k] -= c.axis[k] * (d + 0.004);
      }
    },
    seed: 3,
  });
  return m;
}
