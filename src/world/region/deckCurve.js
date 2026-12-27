// [北台灣] 橋面的坡度：地圖檔每 15 公尺左右一個高度（只記到 0.1 公尺），直接連起來坡度會突然變，開快一點就會彈一下。
// 兩個背景執行緒讀完格子都先做這一步，路面、車道的高度才會一樣。
import { isSunken, TUBE } from './tunnelShape.js';

const ROUNDS = 120;
const STRAIGHT = 0.8; // 夾角的餘弦大於這個：算是同一條路接下去
const LANDED = 1; // 盡頭離地不到這麼高：接到地面的路（公尺）
const AHEAD = 8; // 地面那一頭的坡度看多遠
const FADE = 12; // 接到地面的那一頭，這麼長的一段慢慢貼到地面（公尺）
const FINE = 0.012; // 坡度變化超過這麼多的地方切細一點
const UP = 0.7; // 每個點最多抬高、降低這麼多（公尺）：離地 3 公尺以上的橋；越靠近地面越少
const DOWN = 0.35;
const RAMP = 1.2; // 離地不高的引道，底下沒有路：可以多挪一點，落地才會順
const TOGETHER = 150; // 從同一個分岔出來、這麼長以內的兩條路才會接平（公尺）
const EASE = 70; // 接平以後，慢慢回到原來的高度要多長
const STEP_DOWN = 2.5; // 高度差這麼多以內才接平
const TIE = 0.05; // 疊在一起的兩條路一樣高有多重要（和坡度平順比）
const LEAST = 0.06; // 至少可以挪這麼多：檔案裡捨入掉的
const SUNK = 0.5; // 隧道、地下道的路面（洞口接著地面的路，不能挪；有蓋子的不能抬高，頂才不會從上面的路凸出來）
const HIGH = 3;
const CLIFF = 0.28; // 比這個陡、又差 CLIFF_DROP 公尺以上：地圖資料的高度記錯了，不是坡道
const CLIFF_DROP = 2.5;
const SLOPE = 0.1; // 改成這麼陡的斜坡
const FAR = 220; // 最長（公尺）
const BORDER = 0.35;

const keyOf = (x, z) => Math.round(x * 10) * 65536 + Math.round(z * 10);
const onDeck = (r) => r.bridge && r.deck && r.p.length >= 4;

/** 格子邊界上的點不動：隔壁那一格也有同一個點（切開的地方有時候離邊界 0.1 公尺） */
const onEdge = (node, size) => node.x < BORDER || node.z < BORDER || node.x > size - BORDER || node.z > size - BORDER;

/** 道路網：位置 → 點，和每一條路的點 */
function network(roads, size) {
  const at = new Map();
  const nodes = [];
  const lines = [];
  for (const r of roads) {
    if (!onDeck(r)) continue;
    const ids = [];
    for (let k = 0; k < r.deck.length; k++) {
      const x = r.p[k * 2];
      const z = r.p[k * 2 + 1];
      const key = keyOf(x, z);
      if (!at.has(key)) at.set(key, []);
      const here = at.get(key);
      let id = here.find((q) => Math.abs(nodes[q].q - r.deck[k]) < 0.35); // 上下兩層的橋剛好有同一個點：不是同一點
      if (id === undefined) {
        here.push((id = nodes.length));
        const node = { x, z, h: r.deck[k], q: r.deck[k], fixed: false, sunken: false, near: [] };
        node.fixed = onEdge(node, size);
        nodes.push(node);
      }
      if (isSunken(r)) nodes[id].sunken = true;
      if (r.layer === TUBE) nodes[id].tube = true;
      if (r.approach) nodes[id].most = Math.min(nodes[id].most ?? Infinity, r.most[k]); // 引道（approach.js）：最多可以墊高多少
      if (ids.length && ids[ids.length - 1] !== id) link(nodes, ids[ids.length - 1], id);
      ids.push(id);
    }
    lines.push({ r, ids });
  }
  return { nodes, lines };
}

function link(nodes, a, b) {
  const d = Math.hypot(nodes[b].x - nodes[a].x, nodes[b].z - nodes[a].z);
  if (d < 0.05) return;
  const dx = (nodes[b].x - nodes[a].x) / d;
  const dz = (nodes[b].z - nodes[a].z) / d;
  if (!nodes[a].near.some((q) => q.id === b)) nodes[a].near.push({ id: b, d, dx, dz });
  if (!nodes[b].near.some((q) => q.id === a)) nodes[b].near.push({ id: a, d, dx: -dx, dz: -dz });
}

/** 橋到這裡就沒有了：只有一條，或是幾條都往同一邊出去（在地面上就分岔） */
const openEnd = ({ near }) => near.length > 0 && near.every((q) => q.dx * near[0].dx + q.dz * near[0].dz > 0.5);

/** 從 node 出去、最接近 (dx, dz) 方向的鄰居；skip：不算這一個 */
function onward(node, dx, dz, skip) {
  let best = null;
  let straight = STRAIGHT;
  for (const q of node.near) {
    if (q.id === skip) continue;
    const cos = q.dx * dx + q.dz * dz;
    if (cos > straight) [straight, best] = [cos, q];
  }
  return best;
}

/**
 * 有幾座橋在十幾公尺裡突然高（低）了好幾公尺（地圖資料記錯了），車子會撞上去或掉下去：
 * 把低的那一邊墊高，變成斜坡。接到地面的路、隧道、格子邊界的點不動；離那裡太近的話就一路斜到那裡。
 */
function easeCliffs(nodes, held) {
  const stays = (node) => node.fixed || node.sunken || node.most !== undefined || openEnd(node) || held.has(keyOf(node.x, node.z));
  const raised = new Map();
  const walk = (top, id, from, d, path) => {
    const node = nodes[id];
    const stop = stays(node);
    if (!stop && node.h < top - SLOPE * d) {
      if (d > FAR) return;
      path.push([id, d]);
      for (const q of node.near) if (q.id !== from && !path.some(([p]) => p === q.id)) walk(top, q.id, id, d + q.d, path);
      path.pop();
      return;
    }
    // 走到這裡：斜坡已經接上原來的橋面，或是不能動的點
    const slope = Math.max(SLOPE, (top - node.h) / d);
    for (const [p, s] of path) raised.set(p, Math.max(raised.get(p) ?? -Infinity, top - slope * s));
  };
  nodes.forEach((node, id) => {
    for (const q of node.near) {
      const drop = node.h - nodes[q.id].h;
      if (drop > CLIFF_DROP && drop > CLIFF * q.d) walk(node.h, q.id, id, q.d, []);
    }
  });
  for (const [id, h] of raised) {
    const node = nodes[id];
    if (h <= node.h) continue;
    node.moved = (node.moved ?? 0) + h - node.h;
    node.h = node.q = h;
  }
}

/**
 * 匝道和主線分開的地方：地圖資料裡匝道常常太早往下（往上），兩條路還疊在一起就差了一兩公尺，開過去會掉一階。
 * 還疊在一起的時候讓窄的那一條和寬的一樣高，分開以後再慢慢回到原來的高度。直接改 nodes 的 h、q。
 * 回傳疊在一起的點：[窄的路的點, 寬的路那一段的兩個點, 在這一段的哪裡 0～1, 疊了多少 0～1]
 */
function joinDecks(nodes, lines, size, sample) {
  const forks = nodes.map(() => null); // 每個點是從哪幾個分岔出來的
  let any = false;
  nodes.forEach((node, id) => {
    if (node.sunken || node.near.length < 2 || (node.near.length === 2 && !openEnd(node))) return;
    any = true;
    const far = new Map([[id, 0]]);
    const list = [id];
    for (let k = 0; k < list.length; k++) {
      const at = list[k];
      (forks[at] ??= []).push(id);
      for (const q of nodes[at].near) {
        const d = far.get(at) + q.d;
        if (d > TOGETHER || far.has(q.id)) continue;
        far.set(q.id, d);
        list.push(q.id);
      }
    }
  });
  const ties = [];
  if (!any) return ties;
  // 分岔附近的每一段橋面
  const CELL = 20;
  const grid = new Map();
  const wide = new Float32Array(nodes.length); // 經過這個點的路最寬多寬、是第幾條
  const owner = new Int32Array(nodes.length).fill(-1);
  const segs = [];
  lines.forEach(({ r, ids }, n) => {
    if (isSunken(r)) return;
    for (let k = 0; k < ids.length; k++) {
      const id = ids[k];
      if (r.width > wide[id]) {
        wide[id] = r.width;
        owner[id] = n;
      }
      const to = ids[k + 1];
      if (to === undefined || to === id || !forks[id] || !forks[to]) continue;
      const a = nodes[id];
      const b = nodes[to];
      const reach = r.width / 2 + 4;
      for (let gx = Math.floor((Math.min(a.x, b.x) - reach) / CELL); gx <= (Math.max(a.x, b.x) + reach) / CELL; gx++) {
        for (let gz = Math.floor((Math.min(a.z, b.z) - reach) / CELL); gz <= (Math.max(a.z, b.z) + reach) / CELL; gz++) {
          const key = gx * 65536 + gz;
          const list = grid.get(key);
          if (list) list.push(segs.length);
          else grid.set(key, [segs.length]);
        }
      }
      segs.push([id, to, r.width, n]);
    }
  });
  const shift = new Float64Array(nodes.length);
  const state = new Uint8Array(nodes.length); // 1：固定（shift 是多少就是多少）
  const main = new Set();
  const tied = [];
  nodes.forEach((node, id) => {
    if (!forks[id] || node.sunken || node.fixed) return;
    let best = Infinity;
    let tie = null;
    for (const k of grid.get(Math.floor(node.x / CELL) * 65536 + Math.floor(node.z / CELL)) ?? []) {
      const [a, b, width, n] = segs[k];
      if (a === id || b === id || width < wide[id] || (width === wide[id] && n > owner[id])) continue;
      const p = nodes[a];
      const q = nodes[b];
      const dx = q.x - p.x;
      const dz = q.z - p.z;
      const len2 = dx * dx + dz * dz;
      const t = ((node.x - p.x) * dx + (node.z - p.z) * dz) / len2;
      if (t < 0 || t > 1) continue;
      const e = Math.hypot(node.x - p.x - dx * t, node.z - p.z - dz * t);
      const out = Math.min(1, Math.max(0, (e - (width + wide[id]) / 2 + 1) / 2.5)); // 疊在一起多少：0 疊著、1 分開了
      const high = p.h + (q.h - p.h) * t - node.h;
      if (out >= 1 || e >= best || Math.abs(high) > STEP_DOWN) continue;
      if (!node.near.some((w) => Math.abs(w.dx * dx + w.dz * dz) > 0.85 * Math.sqrt(len2))) continue; // 要差不多同方向
      if (!forks[id].some((w) => forks[a].includes(w) || forks[b].includes(w))) continue;
      best = e;
      tie = [id, a, b, t, 1 - out * out * (3 - 2 * out)];
      shift[id] = high * tie[4];
      node.beside = n;
    }
    if (tie) {
      ties.push(tie);
      state[id] = 1;
      tied.push(id);
      main.add(node.beside);
    }
  });
  if (!tied.length) return ties;
  lines.forEach(({ ids }, n) => main.has(n) && ids.forEach((id) => state[id] || (state[id] = 1))); // 寬的那一條不動
  // 接下去的一段：慢慢回到原來的高度；到格子邊界、接到地面的地方要回到原來的高度
  const far = new Map(tied.map((id) => [id, 0]));
  const list = [...tied];
  for (let k = 0; k < list.length; k++) {
    for (const q of nodes[list[k]].near) {
      const d = far.get(list[k]) + q.d;
      if (state[q.id] || nodes[q.id].fixed || nodes[q.id].sunken || d > EASE || nodes[q.id].h - sample(nodes[q.id].x, nodes[q.id].z) < 0.6) continue;
      if (far.has(q.id)) {
        far.set(q.id, Math.min(far.get(q.id), d));
        continue;
      }
      far.set(q.id, d);
      list.push(q.id);
    }
  }
  const loose = list.slice(tied.length);
  for (let round = 0; round < 80; round++) {
    for (const id of loose) {
      let sum = 0;
      let all = 0;
      for (const q of nodes[id].near) {
        sum += shift[q.id] / q.d;
        all += 1 / q.d;
      }
      shift[id] = sum / all;
    }
  }
  for (const id of list) {
    const node = nodes[id];
    let d = shift[id] * Math.min(1, Math.max(0, Math.min(node.x, node.z, size - node.x, size - node.z) / 40));
    if (d < 0) d = Math.max(d, Math.min(0, sample(node.x, node.z) + 0.1 - node.h)); // 不要降到地面下面
    node.h += d;
    node.q += d;
    node.moved = (node.moved ?? 0) + d;
  }
  return ties;
}

/**
 * 橋面修圓：每個點可以上下挪一點點，整條路的彎曲程度（坡度變化的平方）最小，像一根有彈性的長尺。
 * 接到地面的那一頭、格子邊界不動，隧道、地下道只補捨入掉的；格子邊界的坡度（r.border）是兩邊的平均，隔壁那一格算出來也一樣，才接得順。
 */
export function smoothDecks(roads, size, sample, { held, tight }) {
  const { nodes, lines } = network(roads, size);
  const N = nodes.length;
  if (!N) return;
  easeCliffs(nodes, held);
  const ties = joinDecks(nodes, lines, size, sample);
  const H = Float64Array.from(nodes, (node) => node.h);
  const lo = new Float64Array(N);
  const hi = new Float64Array(N);
  // 每一項是三個點的高度各乘多少、加一個常數，越接近 0 越好
  const terms = [];
  const uses = nodes.map(() => []);
  const put = (p, n, q, cp, cn, cq, plus, w) => {
    const t = terms.length;
    terms.push(p, n, q, cp, cn, cq, plus, w);
    uses[p].push(t, cp);
    uses[n].push(t, cn);
    if (cq) uses[q].push(t, cq);
  };
  // 直直穿過一個點：前一段、後一段的坡度差（ip、iq：長度的倒數）；沒有後一點時後一段的坡度是 slope
  const term = (p, n, q, ip, iq, slope) => put(p, n, Math.max(0, q), ip, -ip - (q < 0 ? 0 : iq), q < 0 ? 0 : iq, slope, 2 / (1 / ip + 1 / iq));
  for (const [id, a, b, t, w] of ties) put(a, id, b, t - 1, 1, -t, 0, TIE * w); // 疊在一起的兩條路一樣高
  nodes.forEach((node, n) => {
    const inside = Math.min(node.x, node.z, size - node.x, size - node.z);
    const lift = Math.max(0, node.q - sample(node.x, node.z) - 0.15);
    const near = Math.min(1, lift / HIGH);
    const some = node.near.length > 1 && inside > 1 ? (node.sunken && !held.has(keyOf(node.x, node.z)) ? SUNK : LEAST) : 0;
    const ramp = (low) => (lift < low ? Math.min(RAMP, lift * 0.45) * Math.min(1, low - lift) : 0);
    lo[n] = node.q - (node.fixed || node.most !== undefined || (!node.sunken && tight.has(keyOf(node.x, node.z))) ? 0 : node.sunken ? some : Math.max(Math.min(some, lift), DOWN * near, ramp(3)));
    hi[n] = node.q + (node.fixed ? 0 : node.sunken ? (node.tube ? Math.min(some, LEAST) : some) : node.most !== undefined && !openEnd(node) ? node.most : Math.max(some, UP * near, openEnd(node) || held.has(keyOf(node.x, node.z)) ? ramp(5) : RAMP * Math.min(1, Math.max(0, 5 - lift))));
    if (openEnd(node)) {
      if (node.fixed || lift > LANDED) return;
      // 接到地面的路：地面往前的坡度
      for (const out of node.near) {
        const slope = (sample(node.x - out.dx * AHEAD, node.z - out.dz * AHEAD) - sample(node.x, node.z)) / AHEAD;
        term(out.id, n, -1, 1 / out.d, 1 / AHEAD, slope);
      }
      return;
    }
    const done = new Set();
    for (const from of node.near) {
      const to = onward(node, -from.dx, -from.dz, from.id);
      if (!to || done.has(to.id * N + from.id)) continue;
      if (onEdge(node, size)) {
        // 前一點在這一格、後一點在隔壁那一格（隔壁登記過來的）
        if (onEdge(nodes[from.id], size) || !onEdge(nodes[to.id], size)) continue;
        node.out = ((node.q - nodes[from.id].q) / from.d + (nodes[to.id].q - node.q) / to.d) / 2;
        term(from.id, n, -1, 1 / from.d, 1 / from.d, node.out);
        continue;
      }
      done.add(from.id * N + to.id);
      term(from.id, n, to.id, 1 / from.d, 1 / to.d, 0);
    }
  });
  const T = Float64Array.from(terms);
  const start = new Uint32Array(N + 1);
  for (let n = 0; n < N; n++) start[n + 1] = start[n] + uses[n].length;
  const U = new Float64Array(start[N]);
  uses.forEach((list, n) => U.set(list, start[n]));
  const free = [];
  for (let n = 0; n < N; n++) if (hi[n] > lo[n] && uses[n].length) free.push(n);
  for (let round = 0; round < ROUNDS; round++) {
    for (let k = 0; k < free.length; k++) {
      const n = free[round % 2 ? k : free.length - 1 - k];
      let pull = 0;
      let stiff = 0;
      for (let q = start[n]; q < start[n + 1]; q += 2) {
        const t = U[q];
        const c = U[q + 1];
        const off = H[T[t]] * T[t + 3] + H[T[t + 1]] * T[t + 4] + H[T[t + 2]] * T[t + 5] + T[t + 6];
        pull += T[t + 7] * off * c;
        stiff += T[t + 7] * c * c;
      }
      H[n] = Math.min(hi[n], Math.max(lo[n], H[n] - pull / stiff));
    }
  }
  for (const { r, ids } of lines) {
    for (let k = 0; k < ids.length; k++) r.deck[k] += H[ids[k]] - nodes[ids[k]].h + (nodes[ids[k]].moved ?? 0);
    const head = nodes[ids[0]].out;
    const tail = nodes[ids[ids.length - 1]].out;
    r.border = [head === undefined ? null : -head, tail ?? null];
  }
}

/** 每個點的坡度（r.rise）、哪一頭接到地面（r.landed：1 頭、2 尾；r.over：那一頭比地面高多少）：橋面照這個畫成彎的（見 curveDeck） */
export function shapeDecks(roads, size, sample) {
  const { nodes, lines } = network(roads, size);
  for (const { r, ids } of lines) {
    if (isSunken(r)) continue;
    const n = ids.length;
    r.rise = new Float32Array(n);
    r.landed = 0;
    r.over = [0, 0];
    for (let k = 0; k < n; k++) {
      const node = nodes[ids[k]];
      const here = r.deck[k];
      const border = k === 0 ? r.border?.[0] : k === n - 1 ? r.border?.[1] : null;
      if (border != null) {
        r.rise[k] = border;
        continue;
      }
      const side = (q) => {
        const d = Math.hypot(r.p[q * 2] - node.x, r.p[q * 2 + 1] - node.z);
        return d < 0.05 ? null : { m: ((r.deck[q] - here) / d) * (q > k ? 1 : -1), d };
      };
      let back = k > 0 ? side(k - 1) : null;
      let next = k < n - 1 ? side(k + 1) : null;
      if (k === 0 || k === n - 1) {
        // 接到別條橋，或是接到地面
        const inner = k === 0 ? 1 : n - 2;
        const L = Math.hypot(node.x - r.p[inner * 2], node.z - r.p[inner * 2 + 1]) || 1;
        const dx = (node.x - r.p[inner * 2]) / L;
        const dz = (node.z - r.p[inner * 2 + 1]) / L;
        const out = onward(node, dx, dz, ids[inner]);
        const sign = k === 0 ? -1 : 1;
        let more = null;
        if (out) more = { m: ((nodes[out.id].h - node.h) / out.d) * sign, d: out.d };
        else if (openEnd(node) && !onEdge(node, size)) {
          const ground = sample(node.x, node.z);
          if (here - ground < LANDED) {
            r.landed |= k === 0 ? 1 : 2;
            r.over[k === 0 ? 0 : 1] = here - ground;
            more = { m: ((sample(node.x + dx * AHEAD, node.z + dz * AHEAD) - ground) / AHEAD) * sign, d: AHEAD };
          }
        }
        if (k === 0) back = more;
        else next = more;
      }
      if (!back || !next) {
        r.rise[k] = (back ?? next)?.m ?? 0;
        continue;
      }
      // 兩邊坡度的平均（近的那一邊算多一點）；一邊往上、一邊往下，或一邊是平的：這一點是平的，不會凸出去
      const m = (back.m * next.d + next.m * back.d) / (back.d + next.d);
      const most = 3 * Math.min(Math.abs(back.m), Math.abs(next.m));
      r.rise[k] = back.m * next.m <= 0 ? 0 : Math.max(-most, Math.min(most, m));
    }
  }
}


/** 橋面兩點之間的高度：h0、h1 兩頭的高度，m0、m1 兩頭的坡度，L 多長，t 0～1 */
export const curveAt = (h0, h1, m0, m1, L, t) => {
  const u = 1 - t;
  return h0 * u * u * (1 + 2 * t) + h1 * t * t * (3 - 2 * t) + L * t * u * (m0 * u - m1 * t);
};

/**
 * 橋面切成每段不超過 step 公尺，高度照兩頭的坡度彎過去。
 * 接到地面的那一頭：最後一段慢慢降到剛好是地面的高度。
 * 回傳 { p, deck, lift }：lift 每個點離開地面多少（接到地面的那一頭從 0 慢慢變成 1）
 */
export function curveDeck(r, step) {
  const { p, deck, rise, landed = 0, over } = r;
  const out = [p[0], p[1]];
  const high = [deck[0]];
  const s = [0];
  for (let k = 0; k + 1 < deck.length; k++) {
    const ax = p[k * 2];
    const az = p[k * 2 + 1];
    const bx = p[k * 2 + 2];
    const bz = p[k * 2 + 3];
    const L = Math.hypot(bx - ax, bz - az);
    const m = L > 0.05 ? (deck[k + 1] - deck[k]) / L : 0;
    const m0 = rise ? rise[k] : m;
    const m1 = rise ? rise[k + 1] : m;
    const bend = Math.max(Math.abs(m0 - m), Math.abs(m1 - m));
    const landing = (landed & 1 && s[s.length - 1] < FADE) || (landed & 2 && k > deck.length - 4);
    const n = Math.max(1, Math.ceil(L / (bend > FINE || landing ? step / 2 : step)));
    for (let q = 1; q <= n; q++) {
      const t = q / n;
      out.push(ax + (bx - ax) * t, az + (bz - az) * t);
      high.push(q === n ? deck[k + 1] : curveAt(deck[k], deck[k + 1], m0, m1, L, t));
      s.push(s[s.length - 1] + L / n);
    }
  }
  const all = s[s.length - 1];
  const reach = Math.min(FADE, all * 0.45) || 1;
  const smooth = (d) => {
    const t = Math.min(1, Math.max(0, d / reach));
    return t * t * (3 - 2 * t);
  };
  const lift = s.map((d, k) => {
    const head = landed & 1 ? smooth(d) : 1;
    const tail = landed & 2 ? smooth(all - d) : 1;
    if (over) high[k] -= over[0] * (1 - head) + over[1] * (1 - tail);
    return Math.min(head, tail);
  });
  return { p: out, deck: high, lift };
}
