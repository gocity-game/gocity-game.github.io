import { V, lerp, noise, normals, random } from './lib.mjs';

/**
 * [主角模型] 布料模擬（位置動力學）：衣服從貼身的形狀放大、加長，受重力垂下來，和身體碰撞，
 * 皺褶是布料自己擠出來的。只在做模型的時候跑一次，結果存成固定的形狀。
 */

/** 碰撞用的身體：頂點＋法線的格子，找最近的點當成一小片平面 */
export class Collider {
  constructor(mesh, thickness, cell = 0.022) {
    this.p = mesh.pos;
    this.n = normals(mesh, true);
    this.t = mesh.pos.map((p) => thickness(p));
    this.cell = cell;
    this.map = new Map();
    this.p.forEach((p, i) => {
      const k = this.key(Math.floor(p[0] / cell), Math.floor(p[1] / cell), Math.floor(p[2] / cell));
      const list = this.map.get(k);
      if (list) list.push(i);
      else this.map.set(k, [i]);
    });
  }

  key(x, y, z) {
    return (x + 256) * 262144 + (y + 64) * 512 + (z + 256);
  }

  nearest(x, y, z) {
    const { cell, p, map } = this;
    const cx = Math.floor(x / cell);
    const cy = Math.floor(y / cell);
    const cz = Math.floor(z / cell);
    let best = -1;
    let bd = 1e9;
    for (let r = 1; r <= 4 && best < 0; r++) for (let i = -r; i <= r; i++) for (let j = -r; j <= r; j++) for (let k = -r; k <= r; k++) {
      const list = map.get(this.key(cx + i, cy + j, cz + k));
      if (list) for (const v of list) {
        const q = p[v];
        const d = (q[0] - x) ** 2 + (q[1] - y) ** 2 + (q[2] - z) ** 2;
        if (d < bd) {
          bd = d;
          best = v;
        }
      }
    }
    return best;
  }
}

/**
 * mesh：目前的位置＝設計的形狀（已經放大）。
 * axis(i)：布料的長度方向；long(i)：沿著長度方向多出多少布（1.08 = 多 8%）；girth(i)：圍度的倍數
 * pin(i)：0 自由～1 固定在原位；limit(p, i)：每一步之後的限制（例如左右褲管不要互相穿過）
 */
export function simulate(mesh, colliders, { axis, long, girth = () => 1, pin = () => 0, limit = null, steps = 150, iterations = 9, gravity = 0.9, bend = 0.12, seed = 1, stir = 0.0006 }) {
  const n = mesh.pos.length;
  const x = new Float64Array(n * 3);
  mesh.pos.forEach((p, i) => x.set(p, i * 3));
  const home = x.slice();
  const old = x.slice();
  const w = new Float64Array(n);
  const hold = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    hold[i] = pin(i);
    w[i] = hold[i] >= 1 ? 0 : 1;
  }
  const edge = new Map();
  for (let i = 0; i < mesh.idx.length; i += 3) for (let k = 0; k < 3; k++) {
    const a = mesh.idx[i + k];
    const b = mesh.idx[i + ((k + 1) % 3)];
    const c = mesh.idx[i + ((k + 2) % 3)];
    const key = a < b ? a * n + b : b * n + a;
    const e = edge.get(key);
    if (e) e.push(c);
    else edge.set(key, [Math.min(a, b), Math.max(a, b), c]);
  }
  const rest = (a, b) => {
    const e = [home[b * 3] - home[a * 3], home[b * 3 + 1] - home[a * 3 + 1], home[b * 3 + 2] - home[a * 3 + 2]];
    const u = V.norm(V.add(axis(a), axis(b)));
    const l = V.dot(e, u);
    const kl = (long(a) + long(b)) / 2;
    const kg = (girth(a) + girth(b)) / 2;
    const s = Math.max(0, V.dot(e, e) - l * l);
    return Math.sqrt(l * l * kl * kl + s * kg * kg);
  };
  const A = [];
  const B = [];
  const L = [];
  const K = [];
  for (const e of edge.values()) {
    A.push(e[0]);
    B.push(e[1]);
    L.push(rest(e[0], e[1]));
    K.push(1);
    if (e.length === 4) {
      A.push(e[2]);
      B.push(e[3]);
      L.push(rest(e[2], e[3]));
      K.push(bend);
    }
  }
  // 打亂順序，結果才不會偏一邊
  const m = A.length;
  const order = Uint32Array.from({ length: m }, (_, i) => i);
  const rnd = random(seed);
  for (let i = m - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    [order[i], order[j]] = [order[j], order[i]];
  }
  const near = colliders.map(() => new Int32Array(n).fill(-1));
  const dt = 1 / 60;
  for (let s = 0; s < steps; s++) {
    const damp = s < steps * 0.7 ? 0.97 : 0.86;
    for (let i = 0; i < n; i++) if (w[i]) for (let k = 0; k < 3; k++) {
      const o = i * 3 + k;
      const v = (x[o] - old[o]) * damp;
      old[o] = x[o];
      x[o] += Math.max(-0.01, Math.min(0.01, v));
      if (k === 1) x[o] -= gravity * dt * dt;
      if (s < steps * 0.4) x[o] += stir * noise(home[i * 3] * 28 + k * 9, home[i * 3 + 1] * 28 + s * 0.02, home[i * 3 + 2] * 28 + seed);
    }
    for (let it = 0; it < iterations; it++) {
      for (let q = 0; q < m; q++) {
        const c = order[q];
        const a = A[c];
        const b = B[c];
        const sum = w[a] + w[b];
        if (!sum) continue;
        const dx = x[b * 3] - x[a * 3];
        const dy = x[b * 3 + 1] - x[a * 3 + 1];
        const dz = x[b * 3 + 2] - x[a * 3 + 2];
        const d = Math.sqrt(dx * dx + dy * dy + dz * dz) || 1e-9;
        const f = ((d - L[c]) / d / sum) * K[c];
        const fa = f * w[a];
        const fb = f * w[b];
        x[a * 3] += dx * fa;
        x[a * 3 + 1] += dy * fa;
        x[a * 3 + 2] += dz * fa;
        x[b * 3] -= dx * fb;
        x[b * 3 + 1] -= dy * fb;
        x[b * 3 + 2] -= dz * fb;
      }
    }
    colliders.forEach((col, ci) => {
      const list = near[ci];
      for (let i = 0; i < n; i++) {
        if (!w[i]) continue;
        const o = i * 3;
        if ((s + i) % 6 === 0 || list[i] < 0) list[i] = col.nearest(x[o], x[o + 1], x[o + 2]);
        const v = list[i];
        if (v < 0) continue;
        const q = col.p[v];
        const nn = col.n[v];
        const d = (x[o] - q[0]) * nn[0] + (x[o + 1] - q[1]) * nn[1] + (x[o + 2] - q[2]) * nn[2] - col.t[v];
        if (d < 0) {
          for (let k = 0; k < 3; k++) {
            x[o + k] -= nn[k] * d;
            old[o + k] = lerp(old[o + k], x[o + k], 0.6); // 摩擦
          }
        }
      }
    });
    for (let i = 0; i < n; i++) {
      if (hold[i] > 0 && hold[i] < 1) for (let k = 0; k < 3; k++) x[i * 3 + k] = lerp(x[i * 3 + k], home[i * 3 + k], hold[i]);
    }
    if (limit) for (let i = 0; i < n; i++) limit(x, i);
  }
  for (let i = 0; i < n; i++) mesh.pos[i] = [x[i * 3], x[i * 3 + 1], x[i * 3 + 2]];
  return mesh;
}

/** 平滑：keep(i) 1 = 不動。邊界只沿著邊界平滑 */
export function relax(mesh, rounds, amount = 0.5, keep = () => 0) {
  const n = mesh.pos.length;
  const link = mesh.pos.map(() => new Map());
  for (let i = 0; i < mesh.idx.length; i += 3) for (let k = 0; k < 3; k++) {
    const a = mesh.idx[i + k];
    const b = mesh.idx[i + ((k + 1) % 3)];
    link[a].set(b, (link[a].get(b) ?? 0) + 1);
    link[b].set(a, (link[b].get(a) ?? 0) + 1);
  }
  const nb = link.map((m) => {
    const rim = [...m].filter(([, c]) => c === 1).map(([v]) => v);
    return rim.length ? rim : [...m.keys()];
  });
  for (let r = 0; r < rounds; r++) {
    const next = mesh.pos.map((p, i) => {
      if (!nb[i].length) return p;
      const k = amount * (1 - keep(i));
      let c = [0, 0, 0];
      for (const j of nb[i]) c = V.add(c, mesh.pos[j]);
      return V.mix(p, V.mul(c, 1 / nb[i].length), k);
    });
    for (let i = 0; i < n; i++) mesh.pos[i] = next[i];
  }
  return mesh;
}
