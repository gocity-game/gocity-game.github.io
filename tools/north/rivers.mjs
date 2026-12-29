// [北台灣] 只有中線、沒寫多寬的河（猜 18 公尺）：旁邊有房子、有路的地方畫窄一點、往空的那一邊挪一點，
// 房子才不會站在水裡（build-tiles.mjs 用）
import { onDeck } from './decks.mjs';

const STEP = 4; // 沿著河每 4 公尺看一次
const AHEAD = 7; // 前後這麼遠的房子都要讓開（畫的時候頭尾是圓的）
const GAP = 0.8; // 水面離牆多遠（公尺）
const LEAST = 5; // 再窄就不像河了（比 5 公尺窄的，遊戲當成水溝）
const SIZES = [15, 12, 9, 7, LEAST]; // 縮窄以後的寬度分這幾種，才不會一直變
const SHIFT = 3; // 為了畫寬一點，最多挪這麼遠；連 5 公尺都放不下才挪更多
const FAR = 9; // 最多挪這麼遠；還是放不下：河蓋在房子底下，不畫
const CELL = 40;
const ALONG = 0.8; // 和河差不多同方向的路（cos）；橫越過去的不管

const key = (i, j) => i * 100003 + j;

/**
 * lines、buildings、roads：重新讀一次（非同步，座標是公寸）；guessOf(l)：沒寫寬度的河猜多寬（不用縮的回傳 0）；widthOf(r)：路寬
 * 回傳 Map：河的 id → [{ p（公尺）, width }]，照順序；沒有列出來的就是整條一樣寬
 */
export async function fitRivers({ lines, buildings, roads, guessOf, widthOf, log }) {
  const rivers = [];
  const cells = new Map(); // 河經過的格子 → [房子的外框、路的兩邊（四個點）…]
  for await (const l of lines()) {
    const guess = l.t ? 0 : guessOf(l);
    if (!guess || l.p.length < 4) continue;
    const p = [l.p[0] / 10, l.p[1] / 10];
    for (let k = 2; k < l.p.length; k += 2) {
      const ax = l.p[k - 2] / 10;
      const az = l.p[k - 1] / 10;
      const dx = l.p[k] / 10 - ax;
      const dz = l.p[k + 1] / 10 - az;
      const n = Math.max(1, Math.ceil(Math.hypot(dx, dz) / STEP));
      for (let s = 1; s <= n; s++) p.push(ax + (dx * s) / n, az + (dz * s) / n);
    }
    rivers.push({ id: l.id, p, guess });
    for (let k = 0; k < p.length; k += 2) {
      const c = key(Math.floor(p[k] / CELL), Math.floor(p[k + 1] / CELL));
      if (!cells.has(c)) cells.set(c, []);
    }
  }
  const REACH = Math.hypot(18, AHEAD);
  const add = (shape) => {
    for (let i = Math.floor((shape.x0 - REACH) / CELL); i <= Math.floor((shape.x1 + REACH) / CELL); i++) {
      for (let j = Math.floor((shape.z0 - REACH) / CELL); j <= Math.floor((shape.z1 + REACH) / CELL); j++) cells.get(key(i, j))?.push(shape);
    }
  };
  const boxed = (p, extra) => {
    const s = { p, x0: Infinity, z0: Infinity, x1: -Infinity, z1: -Infinity, ...extra };
    for (let k = 0; k < p.length; k += 2) {
      s.x0 = Math.min(s.x0, p[k]);
      s.x1 = Math.max(s.x1, p[k]);
      s.z0 = Math.min(s.z0, p[k + 1]);
      s.z1 = Math.max(s.z1, p[k + 1]);
    }
    return s;
  };
  for await (const b of buildings()) if (!b.u && b.p.length >= 6) add(boxed(b.p.map((v) => v / 10)));
  for await (const r of roads()) {
    if (r.t || r.y < 0 || onDeck(r)) continue;
    const half = widthOf(r) / 2;
    for (let k = 0; k + 3 < r.p.length; k += 2) {
      const ax = r.p[k] / 10;
      const az = r.p[k + 1] / 10;
      const dx = r.p[k + 2] / 10 - ax;
      const dz = r.p[k + 3] / 10 - az;
      const length = Math.hypot(dx, dz);
      if (length < 0.1) continue;
      const nx = (-dz / length) * half;
      const nz = (dx / length) * half;
      add(boxed([ax + nx, az + nz, ax + dx + nx, az + dz + nz, ax + dx - nx, az + dz - nz, ax - nx, az - nz], { dir: [dx / length, dz / length] }));
    }
  }

  /** 這個形狀在河的前後 AHEAD 公尺裡面，從中線往旁邊佔了哪一段 [最左, 最右]；沒有就是 null */
  const span = (p, x, z, tx, tz) => {
    let lo = Infinity;
    let hi = -Infinity;
    for (let k = 0, q = p.length - 2; k < p.length; q = k, k += 2) {
      const a = [(p[q] - x) * tx + (p[q + 1] - z) * tz, (p[q + 1] - z) * tx - (p[q] - x) * tz];
      const b = [(p[k] - x) * tx + (p[k + 1] - z) * tz, (p[k + 1] - z) * tx - (p[k] - x) * tz];
      if (Math.min(a[0], b[0]) > AHEAD || Math.max(a[0], b[0]) < -AHEAD) continue;
      for (const edge of [-Infinity, -AHEAD, AHEAD, Infinity]) {
        // 線段的兩頭，和切在前後 AHEAD 的地方
        const o = edge === -Infinity ? (Math.abs(a[0]) <= AHEAD ? a[1] : null) : edge === Infinity ? (Math.abs(b[0]) <= AHEAD ? b[1] : null) : (a[0] - edge) * (b[0] - edge) < 0 ? a[1] + ((b[1] - a[1]) * (edge - a[0])) / (b[0] - a[0]) : null;
        if (o === null) continue;
        lo = Math.min(lo, o);
        hi = Math.max(hi, o);
      }
    }
    return lo <= hi ? [lo, hi] : null;
  };

  const out = new Map();
  const stats = { narrow: 0, hidden: 0, all: 0 };
  for (const { id, p, guess } of rivers) {
    const n = p.length / 2;
    const wide = new Float32Array(n); // 可以畫多寬（0：放不下）
    const move = new Float32Array(n); // 往右邊挪多少
    const normal = [];
    const s = new Float32Array(n);
    for (let k = 0; k < n; k++) {
      const x = p[k * 2];
      const z = p[k * 2 + 1];
      const a = Math.max(0, k - 1) * 2;
      const b = Math.min(n - 1, k + 1) * 2;
      const length = Math.hypot(p[b] - p[a], p[b + 1] - p[a + 1]) || 1;
      const tx = (p[b] - p[a]) / length;
      const tz = (p[b + 1] - p[a + 1]) / length;
      normal.push(-tz, tx);
      if (k) s[k] = s[k - 1] + Math.hypot(x - p[k * 2 - 2], z - p[k * 2 - 1]);
      const side = [-Infinity, Infinity, -Infinity, Infinity]; // 房子的左、右，路的左、右
      for (const q of cells.get(key(Math.floor(x / CELL), Math.floor(z / CELL)))) {
        if (q.x0 > x + REACH || q.x1 < x - REACH || q.z0 > z + REACH || q.z1 < z - REACH) continue;
        if (q.dir && Math.abs(q.dir[0] * tx + q.dir[1] * tz) < ALONG) continue;
        const range = span(q.p, x, z, tx, tz);
        if (!range) continue;
        const o = q.dir ? 2 : 0;
        if (range[0] + range[1] >= 0) side[o + 1] = Math.min(side[o + 1], range[0] - GAP);
        else side[o] = Math.max(side[o], range[1] + GAP);
      }
      let left = Math.max(side[0], side[2]);
      let right = Math.min(side[1], side[3]);
      let most = guess;
      if (right - left < LEAST) {
        // 夾在兩條路中間（路的位置、寬度不一定準）：只讓開房子，畫最窄的
        [left, right] = side;
        most = LEAST;
        if (right - left < LEAST) continue; // 兩邊的房子中間放不下
      }
      let best = -Infinity;
      for (let c = -FAR; c <= FAR; c += 0.5) {
        const w = Math.min(most, 2 * Math.min(right - c, c - left));
        if (w < LEAST) continue;
        const score = w - Math.abs(c) * 1.2 - Math.max(0, Math.abs(c) - SHIFT) * 6;
        if (score > best) (best = score), (wide[k] = w), (move[k] = c);
      }
    }
    // 挪的距離前後平均一下，才不會歪來歪去；頭尾接著別條河，不挪
    for (let round = 0; round < 3; round++) {
      const old = move.slice();
      for (let k = 1; k + 1 < n; k++) if (wide[k]) move[k] = (old[k] * 2 + (wide[k - 1] ? old[k - 1] : old[k]) + (wide[k + 1] ? old[k + 1] : old[k])) / 4;
    }
    for (let k = 0; k < n; k++) move[k] *= Math.min(1, s[k] / 12, (s[n - 1] - s[k]) / 12);
    const width = [];
    for (let k = 0; k + 1 < n; k++) {
      const w = Math.min(wide[k], wide[k + 1]);
      width.push(!w ? 0 : w >= guess ? guess : (SIZES.find((v) => v < guess && v <= w) ?? LEAST));
      stats.all += s[k + 1] - s[k];
    }
    if (width.every((w) => w === guess) && !move.some((v) => Math.abs(v) > 0.05)) continue;
    const pieces = [];
    const at = (k) => [p[k * 2] + normal[k * 2] * move[k], p[k * 2 + 1] + normal[k * 2 + 1] * move[k]];
    for (let k = 0; k < width.length; ) {
      let e = k + 1;
      while (e < width.length && width[e] === width[k]) e++;
      const length = s[e] - s[k];
      if (width[k] === 0) stats.hidden += length;
      else {
        if (width[k] < guess) stats.narrow += length;
        const q = [];
        for (let i = k; i <= e; i++) q.push(...at(i));
        pieces.push({ p: q, width: width[k] });
      }
      k = e;
    }
    out.set(id, pieces);
  }
  log(`河道：沒寫多寬的 ${(stats.all / 1000).toFixed(0)} 公里，旁邊有房子或路、畫窄一點的 ${(stats.narrow / 1000).toFixed(1)} 公里，蓋在房子底下不畫的 ${(stats.hidden / 1000).toFixed(1)} 公里`);
  return out;
}
