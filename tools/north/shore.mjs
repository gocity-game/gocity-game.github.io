// [北台灣] 海岸：高度圖把填海的港口、工業區（台北港…）當成海，廠房和路會泡在水裡。這裡把它們填成陸地（build-tiles.mjs 用）
//
// 1) 高度圖說是海、OSM 的海岸線（coast.mjs 抽出來的）說是陸地的地形點：填到 0 公尺。河、湖、港裡的水面（OSM 的水）不填
// 2) 地圖上有房子、有路的地方一定是乾的（碼頭邊的倉庫、防波堤上的路）：那幾個地形點也填
import { keyOf, onDeck } from './decks.mjs';

const NEAR = 40; // 離海岸線這麼近的地形點直接看在哪一邊（公尺）；再遠的從旁邊的點一路傳過去
const LOW = -0.3; // 比這低的地形點才算泡在水裡（海面在 -1.5）
const EDGE = 3; // 離海岸線這麼近（公尺）的點慢慢低下去，岸邊才會剛好在海岸線上
const LAND = 1;
const WATER = 2;

/**
 * grid：{ h 高度（直接改）, cols, rows, x0, z0, cell }；coast、waters、buildings、roads：重新讀一次（非同步，座標是公寸）；
 * widthOf(r)：路寬；skip(x, z)：不用管的地方（信義區）。回傳每個地形點有沒有填過
 */
export async function fillShore({ grid, coast, waters, buildings, roads, roadClasses, widthOf, skip, log }) {
  const { h, cols, rows, x0, z0, cell } = grid;
  const filled = new Uint8Array(cols * rows);
  const { side, near, sideAt } = await sides(grid, coast);

  // 從海岸線附近往外傳：高度圖是海的點，跟旁邊的點在同一邊
  const queue = [];
  const flow = () => {
    while (queue.length) {
      const n = queue.pop();
      const gx = n % cols;
      for (const m of [gx > 0 ? n - 1 : -1, gx < cols - 1 ? n + 1 : -1, n - cols, n + cols]) {
        if (m < 0 || m >= h.length || side[m] || h[m] >= LOW) continue;
        side[m] = side[n];
        queue.push(m);
      }
    }
  };
  for (let n = 0; n < h.length; n++) if (side[n] && h[n] < LOW) queue.push(n);
  flow();
  // 碰不到海岸線的（地圖範圍的邊邊、內陸的低地）：看最近的海岸線在哪一邊
  for (let n = 0; n < h.length; n++) {
    if (side[n] || h[n] >= LOW) continue;
    const gx = n % cols;
    side[n] = sideAt(x0 + gx * cell, z0 + ((n - gx) / cols) * cell);
    queue.push(n);
    flow();
  }

  // 河、湖、港裡的水面不填
  const wet = await waterPoints(grid, waters);
  let shore = 0;
  for (let n = 0; n < h.length; n++) {
    if (h[n] >= LOW || side[n] !== LAND || wet[n]) continue;
    const gx = n % cols;
    if (skip(x0 + gx * cell, z0 + ((n - gx) / cols) * cell)) continue;
    const d = near.get(n) ?? Infinity;
    h[n] = d < EDGE ? Math.max(h[n], -1.5 + (d / EDGE) * 1.5) : 0;
    filled[n] = 1;
    shore++;
  }

  // 房子、地面的路底下：碰到的小格四個角都要是乾的
  let under = 0;
  const lift = (x, z) => {
    const gx = Math.floor((x - x0) / cell);
    const gz = Math.floor((z - z0) / cell);
    if (gx < 0 || gz < 0 || gx > cols - 2 || gz > rows - 2 || skip(x, z)) return;
    const k = gz * cols + gx;
    for (const n of [k, k + 1, k + cols, k + cols + 1]) {
      if (h[n] >= LOW) continue;
      h[n] = 0;
      filled[n] = 1;
      under++;
    }
  };
  /** (x, z) 在 OSM 的水面裡（看最近的地形點） */
  const isWet = (x, z) => wet[Math.round((z - z0) / cell) * cols + Math.round((x - x0) / cell)] === 1;
  const low = (x, z) => {
    const n = Math.round((z - z0) / cell) * cols + Math.round((x - x0) / cell);
    return h[n] < 0 || h[n + 1] < 0 || h[n - 1] < 0 || h[n + cols] < 0 || h[n - cols] < 0;
  };
  for await (const b of buildings()) {
    if (b.u || b.p.length < 6) continue;
    let cx = 0;
    let cz = 0;
    for (let k = 0; k < b.p.length; k += 2) {
      cx += (b.p[k] / 10) * (2 / b.p.length);
      cz += (b.p[k + 1] / 10) * (2 / b.p.length);
    }
    // 蓋在河裡、海裡的（橋塔、水上的亭子）維持在水裡
    if (isWet(cx, cz) || (!low(cx, cz) && !b.p.some((v, k) => k % 2 === 0 && low(v / 10, b.p[k + 1] / 10)))) continue;
    eachInside(b.p, 8, lift);
  }
  for await (const r of roads()) {
    if (r.t || r.y < 0 || r.p.length < 4 || !roadClasses.includes(r.k) || onDeck(r)) continue;
    const half = widthOf(r) / 2 + 1;
    for (let k = 0; k + 3 < r.p.length; k += 2) {
      const ax = r.p[k] / 10;
      const az = r.p[k + 1] / 10;
      const dx = r.p[k + 2] / 10 - ax;
      const dz = r.p[k + 3] / 10 - az;
      const length = Math.hypot(dx, dz) || 1;
      const steps = Math.ceil(length / 8);
      for (let q = 0; q <= steps; q++) {
        const x = ax + (dx * q) / steps;
        const z = az + (dz * q) / steps;
        for (const o of [-half, 0, half]) lift(x - (dz / length) * o, z + (dx / length) * o);
      }
    }
  }
  const area = (n) => ((n * cell * cell) / 1e6).toFixed(1);
  log(`海岸：照海岸線填成陸地 ${shore} 個地形點（${area(shore)} 平方公里）、房子和路底下再填 ${under} 個（${area(under)} 平方公里）`);
  return filled;
}

/** 海岸線附近的地形點在哪一邊（side：LAND、WATER，其他的是 0）、離海岸線多遠（near）；sideAt(x, z)：任何地方在哪一邊（很慢） */
async function sides(grid, coast) {
  const { cols, rows, x0, z0, cell } = grid;
  const side = new Uint8Array(cols * rows);
  const near = new Map(); // 地形點 → 離海岸線多遠
  const segments = [];
  const ways = [];
  const before = new Map(); // 位置 → 接到這裡的那一段的方向
  const after = new Map(); // 位置 → 從這裡出去的那一段的方向
  const unit = (p, k) => {
    const dx = p[k + 2] - p[k];
    const dz = p[k + 3] - p[k + 1];
    const length = Math.hypot(dx, dz) || 1;
    return [dx / length, dz / length];
  };
  for await (const { p } of coast()) {
    const q = [p[0], p[1]];
    for (let k = 2; k < p.length; k += 2) if (p[k] !== q[q.length - 2] || p[k + 1] !== q[q.length - 1]) q.push(p[k], p[k + 1]);
    if (q.length < 4) continue;
    ways.push(q);
    after.set(keyOf(q[0], q[1]), unit(q, 0));
    before.set(keyOf(q[q.length - 2], q[q.length - 1]), unit(q, q.length - 4));
  }
  for (const p of ways) {
    const last = p.length - 4;
    for (let k = 0; k <= last; k += 2) {
      const ax = p[k] / 10;
      const az = p[k + 1] / 10;
      const bx = p[k + 2] / 10;
      const bz = p[k + 3] / 10;
      const here = unit(p, k);
      const prev = k > 0 ? unit(p, k - 2) : before.get(keyOf(p[0], p[1]));
      const next = k < last ? unit(p, k + 2) : after.get(keyOf(p[p.length - 2], p[p.length - 1]));
      const len2 = (bx - ax) ** 2 + (bz - az) ** 2;
      segments.push([ax, az, bx - ax, bz - az, len2, here, prev, next]);
      for (let gz = Math.max(0, Math.ceil((Math.min(az, bz) - NEAR - z0) / cell)); gz <= Math.min(rows - 1, Math.floor((Math.max(az, bz) + NEAR - z0) / cell)); gz++) {
        const z = z0 + gz * cell;
        for (let gx = Math.max(0, Math.ceil((Math.min(ax, bx) - NEAR - x0) / cell)); gx <= Math.min(cols - 1, Math.floor((Math.max(ax, bx) + NEAR - x0) / cell)); gx++) {
          const x = x0 + gx * cell;
          const u = Math.min(1, Math.max(0, ((x - ax) * (bx - ax) + (z - az) * (bz - az)) / len2));
          const px = x - ax - (bx - ax) * u;
          const pz = z - az - (bz - az) * u;
          const d = Math.hypot(px, pz);
          const n = gz * cols + gx;
          if (d > NEAR || d >= (near.get(n) ?? Infinity)) continue;
          // 最近的是轉角：看兩段合起來的方向
          const other = u === 0 ? prev : u === 1 ? next : null;
          const dx = here[0] + (other?.[0] ?? 0);
          const dz = here[1] + (other?.[1] ?? 0);
          near.set(n, d);
          side[n] = px * dz - pz * dx > 0 ? LAND : WATER; // 往前走的左手邊是陸地（z 往南）
        }
      }
    }
  }
  const sideAt = (x, z) => {
    let best = Infinity;
    let land = WATER;
    for (const s of segments) {
      const u = Math.min(1, Math.max(0, ((x - s[0]) * s[2] + (z - s[1]) * s[3]) / s[4]));
      const px = x - s[0] - s[2] * u;
      const pz = z - s[1] - s[3] * u;
      const d = px * px + pz * pz;
      if (d >= best) continue;
      best = d;
      const other = u === 0 ? s[6] : u === 1 ? s[7] : null;
      land = px * (s[5][1] + (other?.[1] ?? 0)) - pz * (s[5][0] + (other?.[0] ?? 0)) > 0 ? LAND : WATER;
    }
    return land;
  };
  return { side, near, sideAt };
}

/** 落在 OSM 的水面（河、湖、港）裡的地形點 */
async function waterPoints(grid, waters) {
  const { cols, rows, x0, z0, cell } = grid;
  const wet = new Uint8Array(cols * rows);
  const cross = [];
  for await (const a of waters()) {
    const rings = a.rings.concat(a.holes ?? []);
    let top = Infinity;
    let bottom = -Infinity;
    for (const p of rings) {
      for (let k = 1; k < p.length; k += 2) {
        top = Math.min(top, p[k]);
        bottom = Math.max(bottom, p[k]);
      }
    }
    for (let gz = Math.max(0, Math.ceil((top / 10 - z0) / cell)); gz <= Math.min(rows - 1, Math.floor((bottom / 10 - z0) / cell)); gz++) {
      const z = (z0 + gz * cell) * 10;
      cross.length = 0;
      for (const p of rings) {
        for (let k = 0, q = p.length - 2; k < p.length; q = k, k += 2) {
          if (p[k + 1] > z !== p[q + 1] > z) cross.push(((p[q] - p[k]) * (z - p[k + 1])) / (p[q + 1] - p[k + 1]) + p[k]);
        }
      }
      cross.sort((m, n) => m - n);
      for (let k = 0; k + 1 < cross.length; k += 2) {
        for (let gx = Math.max(0, Math.ceil((cross[k] / 10 - x0) / cell)); gx < cols && x0 + gx * cell <= cross[k + 1] / 10; gx++) wet[gz * cols + gx] = 1;
      }
    }
  }
  return wet;
}

/** 多邊形（公寸）裡面每 step 公尺一個點，加上每一邊 */
function eachInside(p, step, fn) {
  let top = Infinity;
  let bottom = -Infinity;
  for (let k = 0, q = p.length - 2; k < p.length; q = k, k += 2) {
    top = Math.min(top, p[k + 1] / 10);
    bottom = Math.max(bottom, p[k + 1] / 10);
    const steps = Math.max(1, Math.ceil(Math.hypot(p[k] - p[q], p[k + 1] - p[q + 1]) / 10 / step));
    for (let s = 0; s < steps; s++) fn((p[q] + ((p[k] - p[q]) * s) / steps) / 10, (p[q + 1] + ((p[k + 1] - p[q + 1]) * s) / steps) / 10);
  }
  for (let z = top + step / 2; z < bottom; z += step) {
    const cross = [];
    for (let k = 0, q = p.length - 2; k < p.length; q = k, k += 2) {
      if (p[k + 1] / 10 > z !== p[q + 1] / 10 > z) cross.push((((p[q] - p[k]) * (z * 10 - p[k + 1])) / (p[q + 1] - p[k + 1]) + p[k]) / 10);
    }
    cross.sort((m, n) => m - n);
    for (let k = 0; k + 1 < cross.length; k += 2) for (let x = cross[k] + step / 2; x < cross[k + 1]; x += step) fn(x, z);
  }
}
