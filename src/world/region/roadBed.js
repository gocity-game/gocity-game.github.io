// [北台灣] 國道、快速道路的路基：地形每 25 公尺一個點，直接鋪在上面的話，路每過一條格線坡度就變一次，山邊還會左右歪。
// 真的國道會挖山、填土；這裡把路旁邊的地形點上下挪一點點，讓路順一點、平一點。
// 兩個背景執行緒讀完格子都先做這一步，地形、路面、車道的高度才會一樣。
import { SEA_LEVEL } from './regionHeights.js';
import { isSunken } from './tunnelShape.js';

const STEP = 5; // 沿著路每 5 公尺看一次
const LEVEL = 0.35; // 左右一樣高有多重要（前後順是 1）
const KEEP = 0.12; // 盡量不要動地形
const MOVE = 2.5; // 每個點最多挪幾公尺
const UNDER = 0.25; // 上面有橋的地方最多抬高這麼多（橋下的高度要夠）
const SWEEPS = 60;
const REACH = 30; // 隧道、引道附近的地形不動（公尺）
const SHORE = 1; // 不能低到離海面不到這麼高（公尺）
const CORE = 90; // 信義區附近的不動（要接到信義區的地形）
const FOLLOW = 4; // 離地這麼高以內的橋面跟著地面挪（公尺）
const MAIN = /^(motorway|trunk)(_link)?$/;

/** 直接改 tile.heights；離地面很近的橋面、鐵路跟著挪。要在 blendToCore 之後、settleDecks 之前 */
export function levelRoads(tile, i, j, cfg, makeSampler) {
  const { heights, grid } = tile;
  const size = cfg.tile;
  const cell = size / (grid - 1);
  const main = tile.roads.filter((r) => !r.bridge && !r.ghost && MAIN.test(cfg.roadClasses[r.cls]));
  if (!main.length) return;

  // 每個地形點可以上下挪多少
  const lo = new Float32Array(grid * grid).fill(-MOVE);
  const hi = new Float32Array(grid * grid).fill(MOVE);
  const c = cfg.core;
  for (let gz = 0; gz < grid; gz++) {
    for (let gx = 0; gx < grid; gx++) {
      const x = i * size + gx * cell;
      const z = j * size + gz * cell;
      const edge = gx === 0 || gz === 0 || gx === grid - 1 || gz === grid - 1; // 隔壁那一格也有同一個點
      const dry = heights[gz * grid + gx] - SEA_LEVEL - SHORE;
      lo[gz * grid + gx] = Math.max(-MOVE, Math.min(0, -dry));
      if (edge || dry <= 0 || Math.hypot(Math.max(c.minX - x, 0, x - c.maxX), Math.max(c.minZ - z, 0, z - c.maxZ)) < CORE) lo[gz * grid + gx] = hi[gz * grid + gx] = 0;
    }
  }
  for (const a of tile.areas) if (cfg.areaClasses[a.cls] === 'water') inWater(a.rings, grid, cell, (v) => (lo[v] = hi[v] = 0)); // 河、湖的水面要平平的
  const old = makeSampler(heights.slice(), grid, cell);
  const near = (x, z, reach, fn) => {
    for (let gz = Math.max(0, Math.ceil((z - reach) / cell)); gz <= Math.min(grid - 1, (z + reach) / cell); gz++) {
      for (let gx = Math.max(0, Math.ceil((x - reach) / cell)); gx <= Math.min(grid - 1, (x + reach) / cell); gx++) fn(gz * grid + gx);
    }
  };
  for (const r of tile.roads) {
    if (!r.bridge) continue;
    along(r.p, 10, (x, z, k, t) => {
      if (isSunken(r)) near(x, z, REACH, (v) => (lo[v] = hi[v] = 0));
      else if (r.deck[k] + (r.deck[k + 1] - r.deck[k]) * t - old(x, z) > 1.5) near(x, z, cell, (v) => (hi[v] = Math.min(hi[v], UNDER)));
    });
  }

  // 每一列：幾個地形點各乘多少，加起來越接近 0 越好（前後的坡度變化、左右的高度差）
  const start = [0];
  const index = [];
  const coef = [];
  const row = new Map();
  const add = (x, z, w) => {
    const gx = Math.min(grid - 1 - 1e-6, Math.max(0, x / cell));
    const gz = Math.min(grid - 1 - 1e-6, Math.max(0, z / cell));
    const ix = Math.floor(gx);
    const iz = Math.floor(gz);
    const fx = gx - ix;
    const fz = gz - iz;
    const put = (v, q) => q && row.set(v, (row.get(v) ?? 0) + q * w);
    // 和 makeSampler 一樣的三角形
    const a = iz * grid + ix;
    if (fx + fz <= 1) {
      put(a, 1 - fx - fz);
      put(a + 1, fx);
      put(a + grid, fz);
    } else {
      put(a + grid + 1, fx + fz - 1);
      put(a + grid, 1 - fx);
      put(a + 1, 1 - fz);
    }
  };
  const close = () => {
    for (const [v, w] of row) {
      if (Math.abs(w) < 1e-6) continue;
      index.push(v);
      coef.push(w);
    }
    row.clear();
    if (index.length > start[start.length - 1]) start.push(index.length);
  };
  for (const r of main) {
    const line = [];
    along(r.p, STEP, (x, z, k, t, tx, tz) => line.push([x, z, tx, tz]));
    line.forEach(([x, z, tx, tz], k) => {
      if (k > 0 && k < line.length - 1) {
        const da = Math.hypot(x - line[k - 1][0], z - line[k - 1][1]) || 1;
        const db = Math.hypot(line[k + 1][0] - x, line[k + 1][1] - z) || 1;
        if (da > 1 && db > 1) {
          add(line[k - 1][0], line[k - 1][1], 1 / da);
          add(x, z, -1 / da - 1 / db);
          add(line[k + 1][0], line[k + 1][1], 1 / db);
          close();
        }
      }
      const side = Math.max(3, r.width / 2);
      add(x - tz * side, z + tx * side, LEVEL / (2 * side));
      add(x + tz * side, z - tx * side, -LEVEL / (2 * side));
      close();
    });
  }

  // 一個點一個點輪流挪到最好的位置
  const rows = start.length - 1;
  const left = new Float64Array(rows);
  const uses = new Map();
  for (let q = 0; q < rows; q++) {
    for (let k = start[q]; k < start[q + 1]; k++) {
      left[q] += heights[index[k]] * coef[k];
      if (hi[index[k]] <= lo[index[k]]) continue;
      if (!uses.has(index[k])) uses.set(index[k], []);
      uses.get(index[k]).push(q, coef[k]);
    }
  }
  const move = new Map();
  for (let sweep = 0; sweep < SWEEPS; sweep++) {
    let most = 0;
    for (const [v, list] of uses) {
      const now = move.get(v) ?? 0;
      let pull = KEEP * KEEP * 0.1 * now;
      let stiff = KEEP * KEEP * 0.1;
      for (let k = 0; k < list.length; k += 2) {
        pull += left[list[k]] * list[k + 1];
        stiff += list[k + 1] * list[k + 1];
      }
      const next = Math.min(hi[v], Math.max(lo[v], now - pull / stiff));
      const d = next - now;
      if (!d) continue;
      most = Math.max(most, Math.abs(d));
      move.set(v, next);
      for (let k = 0; k < list.length; k += 2) left[list[k]] += d * list[k + 1];
    }
    if (most < 0.003) break;
  }
  if (!move.size) return;
  for (const [v, d] of move) heights[v] += d;

  // 離地面很近的橋面（引道）、鐵路跟著地面挪
  const now = makeSampler(heights, grid, cell);
  const follow = (p, deck) => {
    for (let k = 0; k < deck.length; k++) {
      const g = old(p[k * 2], p[k * 2 + 1]);
      const d = now(p[k * 2], p[k * 2 + 1]) - g;
      if (d) deck[k] += d * Math.max(0, 1 - Math.abs(deck[k] - g) / FOLLOW);
    }
  };
  for (const r of tile.roads) if (r.bridge && r.deck) follow(r.p, r.deck);
  for (const l of tile.lines) if (l.deck) follow(l.p, l.deck);
}

/** 一塊水（rings：外圈和裡面的島）裡面的每個地形點：fn(第幾個) */
function inWater(rings, grid, cell, fn) {
  for (let gz = 0; gz < grid; gz++) {
    const z = gz * cell + 0.01;
    const cross = [];
    for (const { p } of rings) {
      for (let k = 0, q = p.length - 2; k < p.length; q = k, k += 2) {
        if (p[k + 1] > z !== p[q + 1] > z) cross.push(((p[q] - p[k]) * (z - p[k + 1])) / (p[q + 1] - p[k + 1]) + p[k]);
      }
    }
    cross.sort((a, b) => a - b);
    for (let k = 0; k + 1 < cross.length; k += 2) {
      for (let gx = Math.max(0, Math.ceil(cross[k] / cell)); gx <= Math.min(grid - 1, cross[k + 1] / cell); gx++) fn(gz * grid + gx);
    }
  }
}

/** 沿著折線每 step 公尺走一步：fn(x, z, 第幾段, 這一段的哪裡, 方向 x, z) */
function along(p, step, fn) {
  let next = 0;
  let s = 0;
  for (let k = 0; k + 3 < p.length; k += 2) {
    const dx = p[k + 2] - p[k];
    const dz = p[k + 3] - p[k + 1];
    const L = Math.hypot(dx, dz);
    if (L < 1e-3) continue;
    while (next <= s + L) {
      const t = (next - s) / L;
      fn(p[k] + dx * t, p[k + 1] + dz * t, k / 2, t, dx / L, dz / L);
      next += step;
    }
    s += L;
  }
}
