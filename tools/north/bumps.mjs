// [北台灣] 檢查國道、快速道路、匝道、高架的路面平不平：一台車照著每一條路開過去（和遊戲一樣算四個輪子踩到的高度、車身怎麼跟著地面），
// 量車身上下跳得多厲害：0.1 秒裡上下的速度變了多少（公尺/秒）。0.3 感覺得到、0.6 明顯、1.2 很大一下。
//   node --max-old-space-size=1200 tools/north/bumps.mjs public/data/north [報告.json] [幾個執行緒]
// 每一種路印一行：公里、每公里幾下。報告裡每一下一筆：多大、在哪條路、位置。
import { readFileSync, writeFileSync } from 'node:fs';
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import { makeSampler, xinyiHeight } from '../../src/world/region/regionHeights.js';
import { FloorIndex, isSunken } from '../../src/world/region/tunnelShape.js';
import { DeckIndex, SurfacePick, tunnelFloor } from '../../src/world/region/deckSurface.js';
import { Terrain } from '../../src/world/Terrain.js';
import { MapData } from '../../src/world/xinyi/MapData.js';
import { wallMaker } from './headless.mjs';

const BINS = [0.3, 0.6, 1.2, 2.4];
const BLOCK = 5;
const DT = 1 / 60;
const PART = Number(process.env.NORTH_PART ?? 1); // 只算幾分之一（比較快）
const LEAD = 25; // 頭尾沿著接下去的路多開這麼遠（接頭也要看）
const WHEELBASE = 2.7;
const TRACK = 1.6;
const MAIN = /^(motorway|trunk)(_link)?$/;
const WIDE = /^(motorway|trunk|primary|secondary|tertiary)(_link)?$/;
const TRACE = (process.env.NORTH_TRACE ?? '').split(';').filter(Boolean).map((q) => q.split(',').map(Number)); // 除錯：只看這幾個位置（x,z;x,z），印出經過那裡的路每 2 公尺的高度
const FASTER = Number(process.env.NORTH_FASTER ?? 1); // 開多快：幾倍
const speedOf = (name) => (name === 'motorway' ? 27 : name === 'trunk' ? 22 : 15) * FASTER;

if (isMainThread) await main();
else await work();

async function main() {
  const [, , dir, report, threads = 4] = process.argv;
  const man = JSON.parse(readFileSync(`${dir}/manifest.json`, 'utf8'));
  const blocks = new Map();
  for (let k = 0; k < man.tiles.length; k += 2) {
    const key = `${Math.floor(man.tiles[k] / BLOCK)},${Math.floor(man.tiles[k + 1] / BLOCK)}`;
    if (!blocks.has(key)) blocks.set(key, []);
    blocks.get(key).push([man.tiles[k], man.tiles[k + 1]]);
  }
  const jobs = TRACE.length ? TRACE.map(([x, z]) => [[Math.floor(x / man.tile), Math.floor(z / man.tile)]]) : [...blocks.values()].filter((_, k) => k % PART === 0);
  const xinyi = coreTerrain(`${dir}/../xinyi/core.json`);
  const total = {};
  const list = [];
  await Promise.all(Array.from({ length: Number(threads) }, () => new Promise((done, fail) => {
    const w = new Worker(new URL(import.meta.url), { workerData: { dir, xinyi }, resourceLimits: { maxOldGenerationSizeMb: 700 } });
    const send = () => (jobs.length ? w.postMessage(jobs.shift()) : w.terminate().then(done));
    w.on('error', fail);
    w.on('message', (m) => {
      if (m.error) return fail(new Error(m.error));
      for (const [k, v] of Object.entries(m.total)) (total[k] ??= new Array(BINS.length + 1).fill(0)).forEach((_, q, a) => (a[q] += v[q]));
      list.push(...m.list);
      for (const line of m.trace) console.log(line);
      send();
    });
    send();
  })));
  console.log('公里', ...BINS.map((b) => `>${b}`), '（每公里幾下）');
  for (const [k, v] of Object.entries(total).sort()) console.log(k.padEnd(12, '　'), (v[0] / 1000).toFixed(1).padStart(7), ...v.slice(1).map((x) => ((x * 1000) / v[0]).toFixed(3).padStart(8)), ' 共', ...v.slice(1));
  list.sort((a, b) => b.d - a.d);
  if (report) writeFileSync(report, JSON.stringify(list));
}

/** 信義區自己的地形（和遊戲一樣的算法） */
function coreTerrain(file) {
  const map = new MapData(JSON.parse(readFileSync(file, 'utf8')));
  const t = new Terrain({ seed: 20261212 + 7, size: 6000, segments: 480, flatHalfSize: 0, base: { heightAt: (x, z) => map.terrainHeight(x, z), outside: (x, z) => map.outsideTerrain(x, z) } });
  const row = t.segments + 1;
  for (let iz = 0; iz < row; iz++) for (let ix = 0; ix < row; ix++) t.heights[iz * row + ix] = t.computeHeight(ix * t.cellSize - t.half, iz * t.cellSize - t.half);
  return { heights: t.heights, segments: t.segments, half: t.half, cell: t.cellSize };
}

async function work() {
  const { dir, xinyi } = workerData;
  const man = JSON.parse(readFileSync(`${dir}/manifest.json`, 'utf8'));
  const maker = await wallMaker(dir, man, xinyi);
  const size = man.tile;
  const c = man.core;
  const inCore = (x, z) => x > c.minX && x < c.maxX && z > c.minZ && z < c.maxZ;
  parentPort.on('message', (tiles) => run(tiles).then((m) => parentPort.postMessage(m), (e) => parentPort.postMessage({ error: e.stack })));

  async function run(tiles) {
    const total = {};
    const list = [];
    const trace = [];
    const recs = new Map();
    const get = async (i, j) => {
      const key = `${i},${j}`;
      if (!recs.has(key)) {
        const m = await maker.tile(i, j);
        recs.set(key, m && {
          i, j,
          roads: m.roads.filter((r) => !r.ghost && WIDE.test(man.roadClasses[r.cls])),
          sample: makeSampler(m.heights, man.grid, size / (man.grid - 1)),
          decks: m.decks.length ? new DeckIndex(m.decks, i * size, j * size) : null,
          floors: m.floors.length ? new FloorIndex(m.floors, i * size, j * size) : null,
        });
      }
      return recs.get(key);
    };
    const at = (x, z) => recs.get(`${Math.floor(x / size)},${Math.floor(z / size)}`);
    const terrain = (x, z) => (inCore(x, z) ? xinyiHeight(xinyi, x, z) : at(x, z)?.sample(x - Math.floor(x / size) * size, z - Math.floor(z / size) * size) ?? NaN);
    const around = (x, z, fn) => {
      for (let a = Math.floor((x - 15) / size); a <= Math.floor((x + 15) / size); a++) for (let b = Math.floor((z - 15) / size); b <= Math.floor((z + 15) / size); b++) {
        const t = recs.get(`${a},${b}`);
        if (t) fn(t);
      }
    };
    const pick = new SurfacePick();
    const open = new SurfacePick();
    const tube = new SurfacePick();
    /** 和 RegionWorld.deckAt、RegionTunnels.heightAt、CollisionWorld.topAt 一樣 */
    const height = (x, z, top) => {
      const ground = terrain(x, z);
      let roof = -Infinity;
      open.reset();
      tube.reset();
      pick.reset();
      around(x, z, (t) => t.floors?.each(x, z, (h, clear, k, u, edge, outside) => {
        if (clear === 0) open.add(outside ? Math.min(h, ground) : h, edge);
        else {
          const high = Math.abs(clear);
          if (top >= h - 0.5 && top < h + high + 0.3 && (clear < 0 || top < ground - 0.3)) tube.add(h, edge);
          else if (clear < 0) roof = Math.max(roof, h + high + 0.6);
        }
      }));
      const floor = tunnelFloor(tube, open);
      const base = floor > -Infinity ? floor : roof > -Infinity ? Math.min(ground, roof) : ground;
      around(x, z, (t) => t.decks?.visit(x, z, top, pick, (a, b) => (a === x && b === z ? base : terrain(a, b))));
      return Math.max(base, pick.height);
    };
    // 每一格、旁邊八格都要有；接下去的路用位置找
    const ends = new Map();
    const seen = new Set();
    const keyOf = (x, z) => Math.round(x * 10) * 4e6 + Math.round(z * 10);
    const enlist = (t) => {
      if (!t || seen.has(t)) return;
      seen.add(t);
      for (const r of t.roads) {
        const n = r.p.length / 2;
        for (let k = 0; k < n; k++) {
          const key = keyOf(r.p[k * 2] + t.i * size, r.p[k * 2 + 1] + t.j * size);
          if (!ends.has(key)) ends.set(key, []);
          ends.get(key).push([t, r, k]);
        }
      }
    };
    /** 從 (x, z) 往 (tx, tz) 走 far 公尺：每次選最直的那條路。回傳折線（不含起點） */
    const onward = (x, z, tx, tz, far) => {
      const out = [];
      let left = far;
      for (let hop = 0; hop < 12 && left > 0; hop++) {
        let best = null;
        let straight = 0.7;
        for (const [t, r, k] of ends.get(keyOf(x, z)) ?? []) {
          const n = r.p.length / 2;
          for (const step of [1, -1]) {
            const q = k + step;
            if (q < 0 || q >= n) continue;
            const dx = r.p[q * 2] + t.i * size - x;
            const dz = r.p[q * 2 + 1] + t.j * size - z;
            const d = Math.hypot(dx, dz);
            if (d < 0.05) continue;
            const cos = (dx * tx + dz * tz) / d;
            if (cos > straight) [straight, best] = [cos, [x + dx, z + dz, dx / d, dz / d, d, r.width, r.deck ? r.deck[q] : null]];
          }
        }
        if (!best) break; // 沒有直直接下去的路
        [x, z, tx, tz] = best;
        out.push([x, z, best[5], best[6]]);
        left -= best[4];
      }
      return out;
    };
    for (const [i, j] of tiles) {
      const me = await get(i, j);
      if (!me) continue;
      const mine = me.roads.filter((r) => r.bridge || MAIN.test(man.roadClasses[r.cls]));
      if (!mine.length) continue;
      for (let di = -1; di <= 1; di++) for (let dj = -1; dj <= 1; dj++) enlist(await get(i + di, j + dj));
      for (const r of mine) {
        const name = man.roadClasses[r.cls];
        const kind = `${MAIN.test(name) ? (name.endsWith('_link') ? '匝道' : '國道快速') : '一般'}${!r.bridge ? '地面' : isSunken(r) ? '地下' : '高架'}`;
        const own = [];
        for (let k = 0; k < r.p.length; k += 2) own.push([r.p[k] + i * size, r.p[k + 1] + j * size, r.width, r.deck ? r.deck[k / 2] : null]);
        const dirOf = (a, b) => {
          const d = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
          return [(b[0] - a[0]) / d, (b[1] - a[1]) / d];
        };
        const n = own.length;
        let ahead = onward(own[0][0], own[0][1], ...dirOf(own[1], own[0]), LEAD);
        let after = onward(own[n - 1][0], own[n - 1][1], ...dirOf(own[n - 2], own[n - 1]), LEAD);
        const line = [...ahead.slice().reverse(), ...own, ...after];
        if (r.oneway === 2) {
          line.reverse();
          [ahead, after] = [after, ahead];
        }
        if (TRACE.length && !TRACE.some(([x, z]) => line.some((q, k) => k && near(x, z, line[k - 1], q) < 5))) continue;
        const s = [0];
        for (let k = 1; k < line.length; k++) s.push(s[k - 1] + Math.hypot(line[k][0] - line[k - 1][0], line[k][1] - line[k - 1][1]));
        const all = s[s.length - 1];
        // 前面、後面實際多開了幾公尺（沒有接下去的路就從路的頭開始）
        let lead = 0;
        for (let k = 1; k <= ahead.length; k++) lead = s[k];
        let tail = 0;
        for (let k = 1; k <= after.length; k++) tail = all - s[s.length - 1 - k];
        const length = all - lead - tail;
        const v = speedOf(name);
        // 每個方向開一趟：單行道開中間偏左、偏右；雙向道靠右
        const runs = r.oneway ? (r.width > 6 ? [-0.25, 0.25] : [0]) : [0.25];
        for (const side of runs) {
          const t = (total[kind] ??= new Array(BINS.length + 1).fill(0));
          const car = { y: NaN, pitch: 0, fall: 0 };
          let k = 0;
          let off = null; // 離中線多遠（接到比較窄的路時往中間靠）
          const vy = [];
          let bad = -1e9;
          let px = 0;
          let pz = 0;
          let hx = 0;
          let hz = 0;
          let falls = 0;
          for (let d = 0; d < all; d += v * DT) {
            while (k < line.length - 2 && s[k + 1] <= d) k++;
            const L = s[k + 1] - s[k] || 1;
            const f = (d - s[k]) / L;
            const tx = (line[k + 1][0] - line[k][0]) / L;
            const tz = (line[k + 1][1] - line[k][1]) / L;
            // 車頭的方向慢慢轉過去
            hx += (tx - hx) * (d === 0 ? 1 : 0.15);
            hz += (tz - hz) * (d === 0 ? 1 : 0.15);
            const hl = Math.hypot(hx, hz) || 1;
            const fx = hx / hl;
            const fz = hz / hl;
            // 照現在這一段、前面 15 公尺的路寬：輪子離路邊至少 0.6 公尺
            let room = r.width;
            for (let q = k; q < line.length && s[q] < d + 15; q++) room = Math.min(room, line[q][2], line[Math.min(q + 1, line.length - 1)][2]);
            const want = Math.sign(side) * Math.min(r.width * Math.abs(side), Math.max(0, room / 2 - TRACK / 2 - 0.6));
            off = off === null ? want : off + Math.min(0.06, Math.max(-0.06, want - off));
            const x = line[k][0] + tx * f * L - fz * off;
            const z = line[k][1] + tz * f * L + fx * off;
            if (Number.isNaN(car.y)) {
              // 起點在哪一層：照那條路自己的高度；前面那條路剛好在別的橋下面，就從這條路自己的頭開始
              const from = line[k][3] === null || line[k + 1][3] === null ? null : line[k][3] + (line[k + 1][3] - line[k][3]) * f;
              car.y = height(x, z, (from ?? terrain(x, z)) + 0.6);
              if (from !== null && Math.abs(car.y - from) > 1 && d < lead) {
                car.y = NaN;
                d = Math.max(d, lead - v * DT);
                continue;
              }
            }
            // 和 Vehicle.followGround 一樣
            const start = car.y;
            const climb = car.fall ? 0 : Math.min(0.4, Math.max(-0.4, car.pitch));
            car.y += climb * v * DT;
            const top = car.y + 0.55;
            const nose = (climb * WHEELBASE) / 2;
            const wf = WHEELBASE / 2;
            const wt = TRACK / 2;
            const fl = height(x + fx * wf + fz * wt, z + fz * wf - fx * wt, top + nose);
            const fr = height(x + fx * wf - fz * wt, z + fz * wf + fx * wt, top + nose);
            const rl = height(x - fx * wf + fz * wt, z - fz * wf - fx * wt, top - nose);
            const rr = height(x - fx * wf - fz * wt, z - fz * wf + fx * wt, top - nose);
            const target = (fl + fr + rl + rr) / 4;
            if (Number.isNaN(target)) break;
            if (target < car.y - 0.8) {
              car.fall += 9.8 * DT;
              car.y = Math.max(target, car.y - car.fall * DT);
              falls++;
            } else {
              car.fall = 0;
              const pace = Math.min(1, v / 22);
              const off = Math.min(1, Math.max(0, (Math.abs(target - car.y) - 0.08) / 0.17));
              const soft = 1 - Math.exp(-(16 - 8 * pace) * DT);
              car.y += (target - car.y) * (1 - Math.exp(-(16 - 11 * pace * (1 - off)) * DT));
              car.pitch += ((fl + fr - rl - rr) / (2 * WHEELBASE) - car.pitch) * soft;
            }
            if (TRACE.length && Math.floor(d / 2) !== Math.floor((d - v * DT) / 2) && TRACE.some(([a, b]) => Math.hypot(a - x, b - z) < 45)) trace.push([kind, name, i + ',' + j, 'side' + side, (d - lead).toFixed(0).padStart(5), Math.round(x) + ',' + Math.round(z), 'y' + car.y.toFixed(2), [fl, fr, rl, rr].map((h) => h.toFixed(2)).join(' '), '地', terrain(x, z).toFixed(2), '自己', ownAt(r, d - lead, length)?.toFixed(2) ?? ''].join(' '));
            px = x;
            pz = z;
            vy.push((car.y - start) / DT);
            const m = vy.length;
            if (d < lead - 5 || d > all - tail + 5 || m < 14) continue;
            t[0] += v * DT;
            const jolt = Math.abs(vy[m - 1] - vy[m - 7]);
            if (jolt < BINS[0] || d - bad < 6) continue;
            // 一下一下算：找這一下最大的
            bad = d;
            const probe = jolt;
            BINS.forEach((b, q) => probe > b && t[q + 1]++);
            const o = (q) => ownAt(r, d - lead + q, length);
            const kink = o(4) === null || o(-4) === null || o(0) === null ? null : +((o(4) - 2 * o(0) + o(-4)) / 4).toFixed(3); // 這條路自己的坡度變了多少
            list.push({ kink, d: +jolt.toFixed(2), kind, name, x: Math.round(px), z: Math.round(pz), at: `${Math.round(d - lead)}/${Math.round(length)}`, own: +(ownAt(r, d - lead, length) ?? NaN).toFixed(2), side, y: +car.y.toFixed(2), wheels: [fl, fr, rl, rr].map((h) => +h.toFixed(2)), ground: +terrain(px, pz).toFixed(2), falls });
          }
        }
      }
    }
    maker.forget();
    return { total, list, trace };
  }
}

/** 點離線段多遠 */
function near(x, z, [ax, az], [bx, bz]) {
  const dx = bx - ax;
  const dz = bz - az;
  const t = Math.min(1, Math.max(0, ((x - ax) * dx + (z - az) * dz) / (dx * dx + dz * dz || 1)));
  return Math.hypot(x - ax - dx * t, z - az - dz * t);
}

/** 這條橋自己在 s 公尺的高度（s 照開的方向） */
function ownAt(r, s, total) {
  if (!r.deck || s < 0 || s > total) return null;
  if (r.oneway === 2) s = total - s;
  for (let k = 0; k + 3 < r.p.length; k += 2) {
    const L = Math.hypot(r.p[k + 2] - r.p[k], r.p[k + 3] - r.p[k + 1]);
    if (s <= L) return r.deck[k / 2] + ((r.deck[k / 2 + 1] - r.deck[k / 2]) * s) / (L || 1);
    s -= L;
  }
  return r.deck[r.deck.length - 1];
}
