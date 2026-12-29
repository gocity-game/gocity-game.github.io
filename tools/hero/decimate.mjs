import { V } from './lib.mjs';

/**
 * [主角模型] 減面（二次誤差）：把平坦的地方合併，皺褶和邊緣留著。
 * protect(i) = true 的頂點不動。直接把一個頂點併到另一個頂點（位置、UV、權重都沿用），所以不會產生新的權重。
 */
export function decimate(mesh, target, protect = () => false) {
  const { pos } = mesh;
  const n = pos.length;
  const tri = [];
  for (let i = 0; i < mesh.idx.length; i += 3) tri.push([mesh.idx[i], mesh.idx[i + 1], mesh.idx[i + 2]]);
  const alive = tri.map(() => true);
  const own = pos.map(() => new Set());
  tri.forEach((t, k) => t.forEach((v) => own[v].add(k)));
  const quad = pos.map(() => new Float64Array(10));
  const plane = (t) => {
    const c = V.cross(V.sub(pos[t[1]], pos[t[0]]), V.sub(pos[t[2]], pos[t[0]]));
    const l = V.len(c);
    return { n: l ? V.mul(c, 1 / l) : [0, 0, 0], area: l / 2 };
  };
  const addPlane = (v, nn, d, w) => {
    const [a, b, c] = nn;
    const q = quad[v];
    [a * a, a * b, a * c, a * d, b * b, b * c, b * d, c * c, c * d, d * d].forEach((s, i) => (q[i] += s * w));
  };
  const count = new Map();
  const ek = (a, b) => (a < b ? a * n + b : b * n + a);
  tri.forEach((t) => {
    const { n: nn, area } = plane(t);
    const d = -V.dot(nn, pos[t[0]]);
    for (const v of t) addPlane(v, nn, d, area);
    for (let k = 0; k < 3; k++) count.set(ek(t[k], t[(k + 1) % 3]), (count.get(ek(t[k], t[(k + 1) % 3])) ?? 0) + 1);
  });
  const rim = new Uint8Array(n);
  tri.forEach((t) => {
    const { n: nn } = plane(t);
    for (let k = 0; k < 3; k++) {
      const a = t[k];
      const b = t[(k + 1) % 3];
      if (count.get(ek(a, b)) !== 1) continue;
      rim[a] = rim[b] = 1;
      const e = V.sub(pos[b], pos[a]);
      const p = V.norm(V.cross(e, nn));
      const w = V.dot(e, e) * 8;
      addPlane(a, p, -V.dot(p, pos[a]), w);
      addPlane(b, p, -V.dot(p, pos[a]), w);
    }
  });
  const err = (q, p) => {
    const [x, y, z] = p;
    return q[0] * x * x + 2 * q[1] * x * y + 2 * q[2] * x * z + 2 * q[3] * x + q[4] * y * y + 2 * q[5] * y * z + 2 * q[6] * y + q[7] * z * z + 2 * q[8] * z + q[9];
  };
  const stamp = new Uint32Array(n);
  // 最小堆
  const heap = [];
  const push = (e) => {
    let i = heap.push(e) - 1;
    while (i) {
      const p = (i - 1) >> 1;
      if (heap[p].c <= heap[i].c) break;
      [heap[p], heap[i]] = [heap[i], heap[p]];
      i = p;
    }
  };
  const pop = () => {
    const top = heap[0];
    const last = heap.pop();
    if (heap.length) {
      heap[0] = last;
      for (let i = 0; ;) {
        let c = i * 2 + 1;
        if (c >= heap.length) break;
        if (c + 1 < heap.length && heap[c + 1].c < heap[c].c) c++;
        if (heap[i].c <= heap[c].c) break;
        [heap[c], heap[i]] = [heap[i], heap[c]];
        i = c;
      }
    }
    return top;
  };
  const offer = (a, b) => {
    for (const [from, to] of [[a, b], [b, a]]) {
      if (protect(from) || (rim[from] && !rim[to])) continue;
      const q = quad[from].map((v, i) => v + quad[to][i]);
      push({ c: Math.abs(err(q, pos[to])) + 1e-9 * V.dist(pos[a], pos[b]), from, to, s: stamp[from], t: stamp[to] });
    }
  };
  for (const k of count.keys()) offer(Math.floor(k / n), k % n);
  let left = tri.length;
  while (left > target && heap.length) {
    const { from, to, s, t } = pop();
    if (stamp[from] !== s || stamp[to] !== t || !own[from].size) continue;
    // 翻面、變成非流形就不要合併
    const share = [...own[from]].filter((k) => tri[k].includes(to));
    if (!share.length || (rim[from] && share.length !== 1)) continue;
    const nf = new Set([...own[from]].flatMap((k) => tri[k]));
    const nt = new Set([...own[to]].flatMap((k) => tri[k]));
    let common = 0;
    for (const v of nf) if (nt.has(v) && v !== from && v !== to) common++;
    if (common !== share.length) continue;
    let bad = false;
    for (const k of own[from]) {
      if (tri[k].includes(to)) continue;
      const before = plane(tri[k]);
      const next = tri[k].map((v) => (v === from ? to : v));
      const after = plane(next);
      const [p, q, r] = next.map((v) => pos[v]);
      const longest = Math.max(V.dist(p, q), V.dist(q, r), V.dist(r, p));
      if (V.dot(before.n, after.n) < 0.55 || after.area < longest * longest * 0.045) {
        bad = true;
        break;
      }
    }
    if (bad) continue;
    for (const k of share) {
      alive[k] = false;
      left--;
      for (const v of tri[k]) own[v].delete(k);
    }
    for (const k of own[from]) {
      tri[k] = tri[k].map((v) => (v === from ? to : v));
      own[to].add(k);
    }
    own[from].clear();
    for (let i = 0; i < 10; i++) quad[to][i] += quad[from][i];
    stamp[from]++;
    stamp[to]++;
    const ring = new Set([...own[to]].flatMap((k) => tri[k]));
    ring.delete(to);
    for (const v of ring) offer(to, v);
  }
  const map = new Map();
  const out = { pos: [], uv: mesh.uv ? [] : null, idx: [], skin: [], nor: mesh.nor ? [] : null, col: mesh.col ? [] : null };
  tri.forEach((t, k) => {
    if (!alive[k]) return;
    for (const v of t) {
      if (!map.has(v)) {
        map.set(v, out.pos.length);
        out.pos.push(pos[v]);
        out.skin.push(mesh.skin[v]);
        for (const a of ['uv', 'nor', 'col']) if (out[a]) out[a].push(mesh[a][v]);
      }
      out.idx.push(map.get(v));
    }
  });
  return out;
}
