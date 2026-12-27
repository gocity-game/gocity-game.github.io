// [北台灣] 高架道路、橋、匝道、隧道的路面：腳底、輪子踩在哪個高度。
// 主執行緒（RegionWorld.js、RegionTunnels.js）、背景執行緒（regionWorker.js）和檢查工具（tools/north/bumps.mjs）用同一套算法。

const CELL = 20; // 格子索引的大小（公尺）
const OTHER = 0.9; // 高度差這麼多：是上面、下面的另一條路，不是同一條
const STEEP = 0.3; // 頭尾的半圓離得遠，同一條路的坡道也會高很多：每公尺多算這麼多
const SAME = 0.3; // 差不到這麼多：兩條路疊在一起，高度混在一起算
const SOFT = 1.5; // 離路邊這麼近的一段，慢慢換成旁邊那條路的高度（公尺）
const SOLID = 4; // 引道（approach.js）：底下是實心的，站在地面上的就是在引道上面
const INSIDE = 1.6; // 引道最多比地面高多少；底下的隧道比這個深
export const BANK = 8; // 隧道口外面的路堤：從地面到路面都是實心的，那裡的「地面」就是它

/** 每一段橋面 10 個數字：ax, az, bx, bz, 兩頭的高度, 半寬, 哪一頭是盡頭（1 頭、2 尾；引道再加 4、路堤加 8）, 兩頭離開地面多少（0 貼著地面、1 橋面自己的高度） */
export const DECK_STRIDE = 10;
const TAIL = 6 * DECK_STRIDE; // 盡頭附近這麼多段的半圓會伸到盡頭外面

/**
 * 一個點踩在哪個高度：每一段經過這裡的路面呼叫一次 add，再看 height。
 *
 * - 每一段的頭尾都多了一塊半圓形的（轉彎的外側才不會有缺口），高度是那一段盡頭的高度。斜坡上，後面那一段的半圓
 *   會比前面這一段的路面高；全部取最高的話，斜坡會變成一階一階的樓梯。所以半圓只用來補沒有路面的缺口，選最近的那一個。
 * - 匝道和主線疊在一起、高度差一點點：靠近路邊時慢慢換成另一條的高度，開過去才不會有一階。
 */
export class SurfacePick {
  constructor() {
    this.h = new Float64Array(16);
    this.w = new Float64Array(16);
    this.reset();
  }

  reset() {
    this.n = 0;
    this.cap = -Infinity; // 頭尾的半圓：最上面那條路的，最近的那一個
    this.far = Infinity;
    return this;
  }

  /** h：高度；inside：離路邊還有多遠（公尺）；踩在頭尾的半圓上時是負的（離那一頭多遠） */
  add(h, inside) {
    if (inside >= 0) {
      if (this.n === this.h.length) return;
      this.h[this.n] = h;
      this.w[this.n++] = Math.min(1, inside / SOFT) + 1e-4;
      return;
    }
    const past = -inside;
    const gap = OTHER + STEEP * (this.far === Infinity ? past : Math.max(past, this.far));
    if (h > this.cap + gap || (h > this.cap - gap && (past < this.far - 1e-3 || (past < this.far + 1e-3 && h > this.cap)))) {
      this.far = past;
      this.cap = h;
    }
  }

  /** 踩到的高度；沒有路面是 -Infinity */
  get height() {
    const { n, h, w } = this;
    if (n === 0) return this.cap;
    let top = h[0];
    for (let k = 1; k < n; k++) if (h[k] > top) top = h[k];
    if (this.cap > top + OTHER + STEEP * this.far) return this.cap; // 上面另一座橋的缺口
    if (n === 1) return top;
    let sum = 0;
    let all = 0;
    for (let k = 0; k < n; k++) {
      const under = top - h[k];
      if (under >= OTHER) continue;
      const t = under <= SAME ? 0 : (under - SAME) / (OTHER - SAME);
      const share = w[k] * (1 - t * t * (3 - 2 * t));
      sum += h[k] * share;
      all += share;
    }
    return sum / all;
  }
}

/** 露天的引道（open）接到有蓋子的隧道（inside）的地方踩哪一個：還在引道上，隧道那一頭的半圓不算，才不會少一階 */
export function tunnelFloor(inside, open) {
  const a = inside.height;
  const b = open.height;
  if (a === -Infinity) return b;
  return inside.n === 0 && open.n > 0 && Math.abs(a - b) < 1.5 ? b : a;
}

/** 一格地圖的橋面 */
export class DeckIndex {
  /** decks：每段 DECK_STRIDE 個數字（格子座標）；ox、oz：這一格的左上角 */
  constructor(decks, ox, oz) {
    const segs = new Float32Array(decks);
    const grid = new Map();
    const ends = new Map(); // 哪些小格附近有盡頭
    for (let k = 0; k < segs.length; k += DECK_STRIDE) {
      segs[k] += ox;
      segs[k + 1] += oz;
      segs[k + 2] += ox;
      segs[k + 3] += oz;
      const half = segs[k + 6];
      const x0 = Math.floor((Math.min(segs[k], segs[k + 2]) - half) / CELL);
      const x1 = Math.floor((Math.max(segs[k], segs[k + 2]) + half) / CELL);
      const z0 = Math.floor((Math.min(segs[k + 1], segs[k + 3]) - half) / CELL);
      const z1 = Math.floor((Math.max(segs[k + 1], segs[k + 3]) + half) / CELL);
      for (let gx = x0; gx <= x1; gx++) {
        for (let gz = z0; gz <= z1; gz++) {
          const key = gx * 100000 + gz;
          const list = grid.get(key);
          if (list) list.push(k);
          else grid.set(key, [k]);
          if (!(segs[k + 7] & 3)) continue;
          const some = ends.get(key);
          if (some) some.push(k);
          else ends.set(key, [k]);
        }
      }
    }
    this.segs = segs;
    this.grid = grid;
    this.ends = ends;
  }

  /** (x, z) 在哪一段的盡頭外面（那裡是地面的路）；不在是 -1 */
  _beyond(x, z, list) {
    const s = this.segs;
    for (const k of list) {
      const dx = s[k + 2] - s[k];
      const dz = s[k + 3] - s[k + 1];
      const raw = (x - s[k]) * dx + (z - s[k + 1]) * dz;
      const tail = raw > dx * dx + dz * dz;
      if (!(s[k + 7] & (tail ? 2 : raw < 0 ? 1 : 0))) continue;
      const q = tail ? k + 2 : k;
      if (Math.hypot(x - s[q], z - s[q + 1]) <= s[k + 6]) return k;
    }
    return -1;
  }

  /** (x, z) 不高於 maxTop 的每一段橋面加進 pick；ground(x, z)：地面多高。maxTop 是 -Infinity：只看路堤 */
  visit(x, z, maxTop, pick, ground) {
    const key = Math.floor(x / CELL) * 100000 + Math.floor(z / CELL);
    const list = this.grid.get(key);
    if (!list) return;
    const s = this.segs;
    const ends = this.ends.get(key);
    const end = ends ? this._beyond(x, z, ends) : -1;
    for (const k of list) {
      const ax = s[k];
      const az = s[k + 1];
      const dx = s[k + 2] - ax;
      const dz = s[k + 3] - az;
      const len2 = dx * dx + dz * dz;
      const raw = len2 > 0 ? ((x - ax) * dx + (z - az) * dz) / len2 : -1;
      const u = raw < 0 ? 0 : raw > 1 ? 1 : raw;
      const ex = x - (ax + dx * u);
      const ez = z - (az + dz * u);
      const half = s[k + 6];
      const e2 = ex * ex + ez * ez;
      if (e2 > half * half) continue;
      const past = raw !== u;
      if (past && s[k + 7] & (raw < 0 ? 1 : 2)) continue; // 盡頭接到地面：外面是地面的路
      let h = s[k + 4] + (s[k + 5] - s[k + 4]) * u;
      if (past && end >= 0 && Math.abs(k - end) <= TAIL && Math.abs(h - s[end + 4]) < 1.5) continue; // 同一條路前面幾段的半圓：伸到盡頭外面了
      const lift = s[k + 8] + (s[k + 9] - s[k + 8]) * u;
      if (lift < 1) h += (ground(x, z) - ground(ax + dx * u, az + dz * u)) * (1 - lift); // 左右兩邊跟著地面的傾斜
      if (h > maxTop + (s[k + 7] & SOLID ? INSIDE : 0) && !(s[k + 7] & BANK && (maxTop === -Infinity || maxTop > ground(x, z) - INSIDE))) continue;
      const d = Math.sqrt(e2);
      pick.add(h, past ? -d - 1e-6 : half - d);
    }
  }
}
