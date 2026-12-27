// [北台灣] 引道：國道、快速道路的橋接到地面的地方，地圖資料常常是斜斜下來、一碰到地面就突然變平，開快一點會重重跳一下。
// 真的橋頭外面會填一段緩坡。這裡在橋頭外面、地面的路上再鋪一段路面（最多 45 公尺），坡度就有地方慢慢變平。
// 隧道出來就是陡陡的山坡也一樣：洞口外面用路堤墊高，慢慢降到地面（見 banks）。
// 只多了看到的路面和輪子踩到的高度；車道、導航、地圖還是原來那條地面的路。兩個背景執行緒算出來的要一樣。
import { isSunken } from './tunnelShape.js';

const REACH = 45; // 最長（公尺）
const SHORT = 14; // 不到這麼長就不做
const GAP = 90; // 兩座橋中間的地面路段不到這麼長：整段都鋪
const STEP = 9; // 每隔多遠一個點
const LOW = 1; // 橋的盡頭離地不到這麼高：接到地面的路
const ROOF = 6.5; // 上面有離地不到這麼高的橋：不鋪（橋下的高度要夠）
const CORE = 40; // 信義區裡面、旁邊的不做（那邊的地面道路是另一份地圖）
const MOST = 1.2; // 最多墊高幾公尺
const ROUND = 0.0035; // 盡頭附近墊高多少：離盡頭的距離平方乘這個（盡頭才會是平平的接上去）
const TILT = 15; // 離盡頭這麼遠以後，左右兩邊都要在地面上（公尺）
const SPARE = 0.6; // 旁邊的路疊到這麼多還可以（公尺）
const BESIDE = 1.5; // 高度差不到這麼多：接在旁邊的路，不是下面的路
const ROOM = 5.2; // 橋面比下面的路高不到這麼多：不能再變低
const BANK = 100; // 隧道口外面的路堤最長（公尺）
const GRID = 3; // 路堤的高度每隔多遠算一次
const BY_CORE = 10; // 路堤離信義區至少多遠
const DIG = 60; // 山坡比路堤高的地方，最多挖這麼長
const BEND = 0.006; // 路堤的坡度每公尺最多變這麼多：開快車輪子才不會離開地面
const CELL = 25;
const MAIN = /^(motorway|trunk)(_link)?$/;
const WALK = /^(pedestrian|track)$/;

const keyOf = (x, z) => Math.round(x * 10) * 65536 + Math.round(z * 10);

/**
 * 算出這一格的引道，格式和 tile.roads 裡的橋一樣（多了 approach: true、most 每個點最多可以墊高多少；隧道口外面的路堤還有 bank: true，旁邊的山坡比較高、要挖開的那一段再加 trench: true）。要在橋面修圓（smoothDecks）之前。
 * 回傳 { roads, held, tight }：held 是橋上有地面的路接著的點（高度要和地面一樣，不能墊高）；
 * tight 是橋下有別的路、高度不太夠的那一段的兩頭（不能再變低，公車、貨車才過得去）。
 * 接著引道的橋記下是哪一頭（r.eased：1 頭、2 尾）
 */
export function findApproaches(tile, sample, cfg, i, j) {
  const size = cfg.tile;
  const nameOf = (r) => cfg.roadClasses[r.cls];
  const main = (r) => MAIN.test(nameOf(r));
  const minor = (r) => nameOf(r) === 'service';
  const held = new Set();
  const landings = landingsOf(tile.roads.filter((r) => onDeck(r) && r.p.length >= 4), sample);
  const tight = new Set();
  if (!landings.size && !tile.roads.some((r) => isSunken(r) && !r.ghost && main(r))) return { roads: [], held, tight };

  // 每個點有哪些路經過；每一段路在哪裡
  const at = new Map();
  const grid = new Map();
  for (const r of tile.roads) {
    if (WALK.test(nameOf(r))) continue;
    const n = r.p.length / 2;
    for (let k = 0; k < n; k++) {
      const key = keyOf(r.p[k * 2], r.p[k * 2 + 1]);
      const list = at.get(key);
      if (list) list.push({ r, k, n });
      else at.set(key, [{ r, k, n }]);
      if (!r.bridge) held.add(key);
    }
    const half = r.width / 2;
    for (let k = 0; k + 3 < r.p.length; k += 2) {
      const [ax, az, bx, bz] = [r.p[k], r.p[k + 1], r.p[k + 2], r.p[k + 3]];
      for (let gx = Math.floor((Math.min(ax, bx) - half) / CELL); gx <= (Math.max(ax, bx) + half) / CELL; gx++) {
        for (let gz = Math.floor((Math.min(az, bz) - half) / CELL); gz <= (Math.max(az, bz) + half) / CELL; gz++) {
          const cell = gx * 65536 + gz;
          const list = grid.get(cell);
          if (list) list.push(r, k);
          else grid.set(cell, [r, k]);
        }
      }
    }
  }
  const c = cfg.core;
  const inside = (x, z, away = CORE) => {
    const wx = x + i * size;
    const wz = z + j * size;
    return x > 2 && z > 2 && x < size - 2 && z < size - 2 && Math.hypot(Math.max(c.minX - wx, 0, wx - c.maxX), Math.max(c.minZ - wz, 0, wz - c.maxZ)) > away;
  };

  /** 這個點有沒有別的路疊在上面、旁邊（own：自己這幾條） */
  const crowded = (x, z, half, own) => {
    const list = grid.get(Math.floor(x / CELL) * 65536 + Math.floor(z / CELL)) ?? [];
    for (let q = 0; q < list.length; q += 2) {
      const r = list[q];
      if (own.has(r) || isSunken(r)) continue;
      const k = list[q + 1];
      const dx = r.p[k + 2] - r.p[k];
      const dz = r.p[k + 3] - r.p[k + 1];
      const t = Math.max(0, Math.min(1, ((x - r.p[k]) * dx + (z - r.p[k + 1]) * dz) / (dx * dx + dz * dz || 1)));
      if (Math.hypot(x - r.p[k] - dx * t, z - r.p[k + 1] - dz * t) > half + r.width / 2 - SPARE) continue;
      if (!r.bridge || r.deck[k / 2] + (r.deck[k / 2 + 1] - r.deck[k / 2]) * t - sample(x, z) < ROOF) return true;
    }
    return false;
  };

  /** 從 (ax, az) 到 (bx, bz) 的橋面底下有沒有路，中間的高度不到 ROOM */
  const low = (r, ax, az, ha, bx, bz, hb) => {
    const n = Math.max(1, Math.ceil(Math.hypot(bx - ax, bz - az) / 6));
    for (let q = 0; q <= n; q++) {
      const x = ax + ((bx - ax) * q) / n;
      const z = az + ((bz - az) * q) / n;
      const h = ha + ((hb - ha) * q) / n;
      const list = grid.get(Math.floor(x / CELL) * 65536 + Math.floor(z / CELL)) ?? [];
      for (let m = 0; m < list.length; m += 2) {
        const o = list[m];
        if (o === r) continue;
        const k = list[m + 1];
        const dx = o.p[k + 2] - o.p[k];
        const dz = o.p[k + 3] - o.p[k + 1];
        const t = Math.max(0, Math.min(1, ((x - o.p[k]) * dx + (z - o.p[k + 1]) * dz) / (dx * dx + dz * dz || 1)));
        if (Math.hypot(x - o.p[k] - dx * t, z - o.p[k + 1] - dz * t) > o.width / 2) continue;
        const room = h - (o.bridge ? o.deck[k / 2] + (o.deck[k / 2 + 1] - o.deck[k / 2]) * t : sample(x, z));
        if (room > BESIDE && room < ROOM) return true;
      }
    }
    return false;
  };
  for (const r of tile.roads) {
    if (!onDeck(r)) continue;
    for (let k = 0; k + 3 < r.p.length; k += 2) {
      if (low(r, r.p[k], r.p[k + 1], r.deck[k / 2], r.p[k + 2], r.p[k + 3], r.deck[k / 2 + 1])) tight.add(keyOf(r.p[k], r.p[k + 1])).add(keyOf(r.p[k + 2], r.p[k + 3]));
    }
  }

  /** 從橋頭沿著地面的路 r 往外走：{ parts: [{ r, pts, back }], far 可以鋪多長, whole 是不是一直鋪到另一座橋 } */
  const walk = (r, k, dir, bank = false) => {
    const away = bank ? BY_CORE : CORE;
    const parts = [];
    let part = { r, pts: [[r.p[k * 2], r.p[k * 2 + 1], 0]], back: dir < 0 };
    parts.push(part);
    let s = 0;
    for (;;) {
      const x = r.p[k * 2];
      const z = r.p[k * 2 + 1];
      const nx = r.p[(k + dir) * 2];
      const nz = r.p[(k + dir) * 2 + 1];
      const L = Math.hypot(nx - x, nz - z) || 1;
      if (!inside(nx, nz, away)) {
        const d = leave(x, z, nx, nz, (px, pz) => inside(px, pz, away));
        if (d > 0) part.pts.push([x + ((nx - x) * d) / L, z + ((nz - z) * d) / L, s + d]);
        return { parts, far: s + d };
      }
      s += L;
      k += dir;
      part.pts.push([nx, nz, s]);
      const others = at.get(keyOf(nx, nz)).filter((e) => (e.r !== r || e.k !== k) && !(bank && minor(e.r)));
      const end = k + dir < 0 || k + dir >= r.p.length / 2;
      if (others.length) {
        const room = Math.max(...others.map((e) => e.r.width / 2));
        if (!end) return { parts, far: s - room - 5 };
        if (others.every((e) => onDeck(e.r) && (e.k === 0 || e.k === e.n - 1))) return { parts, far: s - 1, whole: s <= GAP && landings.has(keyOf(nx, nz)), length: s };
        const [e] = others;
        const go = e.k === 0 ? 1 : -1;
        if (others.length > 1 || e.r.bridge || e.r.ghost || !main(e.r) || (e.k !== 0 && e.k !== e.n - 1)) return { parts, far: s - room - 5 };
        const tx = e.r.p[(e.k + go) * 2] - nx;
        const tz = e.r.p[(e.k + go) * 2 + 1] - nz;
        if ((tx * (nx - x) + tz * (nz - z)) / (Math.hypot(tx, tz) * L || 1) < 0.8) return { parts, far: s - room - 5 };
        r = e.r;
        k = e.k;
        dir = go;
        part = { r, pts: [[nx, nz, s]], back: dir < 0 };
        parts.push(part);
      } else if (end) return { parts, far: s - 2 };
      if (s > GAP) return { parts, far: s };
    }
  };

  const roads = [];
  const done = new Set();
  const eased = new Set(); // 接著引道的橋頭
  for (const [key, land] of landings) {
    if (!inside(land.x, land.z)) continue;
    const all = []; // 接在這裡的每一條路：往哪裡去
    for (const { r, k, n } of at.get(key) ?? []) {
      for (const dir of [-1, 1]) {
        if (k + dir < 0 || k + dir >= n) continue;
        const dx = r.p[(k + dir) * 2] - land.x;
        const dz = r.p[(k + dir) * 2 + 1] - land.z;
        const L = Math.hypot(dx, dz) || 1;
        all.push({ r, k, dir, dx: dx / L, dz: dz / L, deck: onDeck(r) });
      }
    }
    // 旁邊還有別的路接在這裡（路口、隧道、信義區的路）：高度要和它一樣，不能墊高
    if (all.some((e) => !e.deck && (e.r.bridge || e.r.ghost || !main(e.r)))) continue;
    // 往外：最寬的那條地面的路；橋要從另一邊過來，也可以有低低的橋和它同方向出去
    let ways = null;
    let stubs = []; // 旁邊另一座橋早一點落地、從地面接過來的一小段：一起鋪
    for (const out of all.filter((e) => !e.deck).sort((a, b) => b.r.width - a.r.width)) {
      const cos = (e) => e.dx * out.dx + e.dz * out.dz;
      if (!all.some((e) => e.deck && cos(e) < -0.8) || all.some((e) => Math.abs(cos(e)) < 0.5 || (cos(e) > 0 && cos(e) < 0.8))) continue;
      stubs = all.filter((e) => !e.deck && cos(e) < 0).map((e) => walk(e.r, e.k, e.dir));
      if (!stubs.every((w) => w.whole)) continue;
      ways = all.filter((e) => !e.deck && cos(e) > 0).map((e) => walk(e.r, e.k, e.dir));
      break;
    }
    if (!ways) continue;
    const whole = ways.length === 1 && ways[0].whole;
    let far = whole ? ways[0].length : Math.min(REACH, ...ways.map((w) => w.far));
    const own = new Set([...land.roads, ...[...ways, ...stubs].flatMap((w) => w.parts.map((q) => q.r))]);
    for (const w of whole ? [ways[0], ...stubs] : stubs) for (const r of landings.get(keyOf(...w.parts.at(-1).pts.at(-1))).roads) own.add(r);
    for (const w of ways) for (const [x, z, s, half] of steps(w.parts, far, 3)) if (crowded(x, z, half, own)) far = Math.min(far, s - 3);
    const reached = whole && far >= ways[0].length - 0.01;
    if (far < SHORT && !reached) continue;
    held.delete(key);
    eased.add(key);
    const tall = new Map(); // 算過的點：兩條路接起來的地方要一樣高
    for (const w of [...ways, ...stubs]) {
      const full = reached || stubs.includes(w);
      if (full) {
        const far = keyOf(...w.parts.at(-1).pts.at(-1));
        held.delete(far);
        eased.add(far);
      }
      if (stubs.includes(w)) far = w.length;
      for (const { r, pts, back } of w.parts) {
        const name = `${tile.roads.indexOf(r)}:${keyOf(pts[0][0], pts[0][1])}`;
        const other = `${tile.roads.indexOf(r)}:${keyOf(pts.at(-1)[0], pts.at(-1)[1])}`;
        if (pts[0][2] >= far - 1 || (full && done.has(other))) continue; // 兩座橋中間的那一段只鋪一次
        done.add(name);
        const line = cut(pts, far);
        const half = r.width / 2;
        const deck = line.map(([x, z, s], q) => {
          if (keyOf(x, z) === key) return land.h;
          if (full && s > far - 0.01) return landings.get(keyOf(x, z)).h;
          const g = sample(x, z);
          if (!full && s > far - 0.01) return g; // 盡頭：剛好是地面
          if (tall.has(keyOf(x, z))) return tall.get(keyOf(x, z));
          const [ax, az] = line[Math.max(0, q - 1)];
          const [bx, bz] = line[Math.min(line.length - 1, q + 1)];
          const L = Math.hypot(bx - ax, bz - az) || 1;
          const sx = ((bz - az) / L) * half;
          const sz = (-(bx - ax) / L) * half;
          const h = g + Math.min(0.5, Math.max(0, sample(x + sx, z + sz) - g, sample(x - sx, z - sz) - g)) * (full ? 1 : Math.min(1, (far - s) / TILT)); // 左右兩邊也要在地面上
          tall.set(keyOf(x, z), h);
          return h;
        });
        const most = line.map(([, , s]) => (full ? MOST : Math.min(MOST, ROUND * (far - s) ** 2)));
        if (back) for (const list of [line, deck, most]) list.reverse();
        roads.push({ cls: r.cls, oneway: r.oneway, bridge: true, link: r.link, ghost: false, lanes: r.lanes, width: r.width, layer: 0, p: line.flatMap(([x, z]) => [x, z]), deck: Float32Array.from(deck), approach: true, most });
      }
    }
  }
  /** 從橋頭 (x, z) 沿著橋面往前走到下一個路口、格子邊界：[{ r, k, s, h }]，s 從 s0 開始算 */
  const ahead = (x, z, s0) => {
    const list = [];
    const seen = new Set();
    for (let s = s0; s < BANK; ) {
      const next = at.get(keyOf(x, z)).filter((e) => !seen.has(e.r) && !minor(e.r) && (seen.size || e.r.bridge));
      if (next.length !== 1 || !onDeck(next[0].r) || (next[0].k !== 0 && next[0].k !== next[0].n - 1)) break;
      const { r, n } = next[0];
      let { k } = next[0];
      const dir = k === 0 ? 1 : -1;
      seen.add(r);
      list.push({ r, k, s, h: r.deck[k] });
      for (;;) {
        const nx = r.p[(k + dir) * 2];
        const nz = r.p[(k + dir) * 2 + 1];
        if (!inside(nx, nz, BY_CORE)) return list;
        s += Math.hypot(nx - x, nz - z);
        [x, z] = [nx, nz];
        k += dir;
        list.push({ r, k, s, h: r.deck[k] });
        if (k === 0 || k === n - 1) break;
        if (s > BANK || at.get(keyOf(x, z)).some((e) => e.r !== r)) return list;
      }
    }
    return list;
  };

  /**
   * 隧道出來的地方，外面的山坡突然往下掉：真的路會墊高或架橋。洞口外面鋪一段路堤，慢慢降到地面；
   * 太近的地方就接到橋的話，橋頭也一起墊高。洞口的高度、坡度和裡面的路一樣，盡頭和原來的路一樣；
   * 多長：坡度變化不超過 BEND 的最短長度，做不到就選變化最小的。工程用的小路（service）會被路堤擋住。
   * 洞口常常在斜斜的山坡上：一邊的山坡比路高，那一段做成露天的引道（挖開地面、兩邊有擋土牆），山坡才不會蓋到車道上。
   */
  const banks = () => {
    for (const tube of tile.roads) {
      if (!isSunken(tube) || tube.ghost || !main(tube)) continue;
      const n = tube.p.length / 2;
      for (const [k, back] of [[0, 1], [n - 1, n - 2]]) {
        const x = tube.p[k * 2];
        const z = tube.p[k * 2 + 1];
        const list = at.get(keyOf(x, z)).filter((e) => !minor(e.r));
        if (list.length !== 2 || !inside(x, z, BY_CORE)) continue;
        const out = list.find((e) => e.r !== tube);
        if (!out || out.r.bridge || out.r.ghost || !main(out.r) || (out.k !== 0 && out.k !== out.n - 1)) continue;
        const dx = x - tube.p[back * 2];
        const dz = z - tube.p[back * 2 + 1];
        const L = Math.hypot(dx, dz) || 1;
        const w = walk(out.r, out.k, out.k === 0 ? 1 : -1, true);
        const [, [nx, nz]] = w.parts[0].pts;
        if (((nx - x) * dx + (nz - z) * dz) / (Math.hypot(nx - x, nz - z) * L || 1) < 0.8) continue;
        const top = tube.deck[k];
        const rise = Math.max(-0.08, Math.min(0.08, (top - tube.deck[back]) / L));
        // 原來的高度，每 GRID 公尺一個：地面，再來是接著的橋；side：左右兩邊的地面比中間高多少
        const edge = w.whole ? w.length : Infinity;
        const deck = w.whole ? ahead(...w.parts.at(-1).pts.at(-1)) : [];
        const own = new Set([tube, ...w.parts.map((q) => q.r), ...deck.map((q) => q.r), ...tile.roads.filter(minor)]);
        const was = [];
        const side = [];
        const hill = []; // 左右兩邊的地面，比較高的那一邊
        for (const { r, pts } of w.parts) {
          for (let q = 0; q + 1 < pts.length; q++) {
            const [ax, az, a] = pts[q];
            const [bx, bz, b] = pts[q + 1];
            const ux = (bx - ax) / (b - a || 1);
            const uz = (bz - az) / (b - a || 1);
            for (let s = was.length * GRID; s <= Math.min(b, w.far, BANK); s = was.length * GRID) {
              const px = ax + ux * (s - a);
              const pz = az + uz * (s - a);
              const half = r.width / 2;
              if (s > 0 && crowded(px, pz, half, own)) w.far = Math.min(w.far, s - GRID);
              const g = sample(px, pz);
              was.push(g);
              const high = Math.max(sample(px + uz * half, pz - ux * half), sample(px - uz * half, pz + ux * half));
              hill.push(high);
              side.push(Math.min(0.5, Math.max(0, high - g)));
            }
          }
        }
        if (w.far > edge - 2) {
          for (let q = 1; q < deck.length; q++) {
            const [a, b] = [deck[q - 1], deck[q]];
            for (let s = was.length * GRID; s <= Math.min(b.s, BANK); s = was.length * GRID) was.push(a.h + ((b.h - a.h) * Math.max(0, s - a.s)) / (b.s - a.s || 1));
          }
        }
        const least = (q, far) => (was[q] ?? -Infinity) + (side[q] ?? 0) * Math.min(1, (q * GRID) / TILT, Math.max(0, far - q * GRID) / TILT);
        const fall = (q) => top + rise * q * GRID - was[q];
        if (was.length < 8 || (fall(3) < 0.6 && fall(5) < 1.1)) continue;
        let best = null;
        for (let m = 8; m < was.length; m++) {
          const far = m * GRID;
          if (far > w.far && far < edge + 1) continue;
          const end = was[m];
          const slope = Math.max(-0.1, Math.min(0.1, (end - was[m - 3]) / (3 * GRID)));
          const curve = (s) => {
            const t = Math.min(1, s / far);
            const u = 1 - t;
            return u * u * (1 + 2 * t) * top + t * u * u * far * rise + t * t * (3 - 2 * t) * end - t * t * u * far * slope;
          };
          const h = (q) => (q < 0 ? top + rise * q * GRID : q >= m ? end + slope * (q - m) * GRID : Math.max(curve(q * GRID), least(q, far)));
          let bend = 0;
          for (let q = 0; q <= m; q++) bend = Math.max(bend, Math.abs(h(q + 2) - 2 * h(q) + h(q - 2)) / (4 * GRID * GRID));
          if (!best || bend < best.bend) best = { bend, far, curve };
          if (bend <= BEND) break;
        }
        if (!best) continue;
        const { far, curve } = best;
        const over = far > edge; // 一直鋪到橋上
        const last = Math.min(far, edge);
        let dig = 0;
        for (let q = 0; q < hill.length && q * GRID < Math.min(last, DIG); q++) if (hill[q] - curve(q * GRID) > 0.6) dig = (q + 1) * GRID;
        if (dig > last - 8) dig = last;
        for (const { r, pts, back } of w.parts) {
          if (pts[0][2] >= far - 1) break;
          const line = cut(pts, last, dig);
          const h = line.map(([px, pz, s]) => (s < 0.01 ? top : s > far - 0.01 ? sample(px, pz) : s > edge - 0.01 ? Math.max(curve(s), deck[0].h) : Math.max(curve(s), least(Math.round(s / GRID), far))));
          const most = line.map(([, , s]) => Math.min(0.5, ROUND * (far - s) ** 2));
          const split = line.findIndex(([, , s]) => s > dig - 0.01); // 挖開的那一段到這裡
          for (const [a, b, trench] of [[0, split < 0 ? line.length - 1 : split, true], [Math.max(0, split), split < 0 ? 0 : line.length - 1, false]]) {
            if (b <= a) continue;
            const [l, d, m] = [line, h, most].map((one) => (back ? one.slice(a, b + 1).reverse() : one.slice(a, b + 1)));
            roads.push({ cls: r.cls, oneway: r.oneway, bridge: true, link: r.link, ghost: false, lanes: r.lanes, width: r.width, layer: 0, p: l.flatMap(([px, pz]) => [px, pz]), deck: Float32Array.from(d), approach: true, bank: true, trench, most: m });
          }
        }
        if (!over) continue;
        const at0 = keyOf(...w.parts.at(-1).pts.at(-1));
        held.delete(at0);
        eased.add(at0);
        for (const e of deck) if (e.s < far) e.r.deck[e.k] = Math.max(e.r.deck[e.k], curve(e.s));
      }
    }
  };
  banks();
  for (const r of tile.roads) {
    if (!r.bridge) continue;
    const n = r.p.length;
    r.eased = (eased.has(keyOf(r.p[0], r.p[1])) ? 1 : 0) | (eased.has(keyOf(r.p[n - 2], r.p[n - 1])) ? 2 : 0);
  }
  return { roads, held, tight };
}

const onDeck = (r) => r.bridge && !r.ghost && !isSunken(r);

/** 橋的盡頭離地很近的地方：位置 → { x, z, h, 哪幾座橋 } */
function landingsOf(decks, sample) {
  const ends = new Map();
  for (const r of decks) {
    const n = r.p.length / 2;
    for (const k of [0, n - 1]) {
      const x = r.p[k * 2];
      const z = r.p[k * 2 + 1];
      const key = keyOf(x, z);
      const e = ends.get(key);
      if (!e) ends.set(key, { x, z, h: r.deck[k], roads: [r], ok: r.deck[k] - sample(x, z) < LOW });
      else {
        e.roads.push(r);
        if (Math.abs(e.h - r.deck[k]) > 0.3) e.ok = false;
      }
    }
  }
  for (const [key, e] of ends) if (!e.ok) ends.delete(key);
  return ends;
}

/** 從 (ax, az) 走到 (bx, bz)：還在範圍裡面可以走多遠 */
function leave(ax, az, bx, bz, inside) {
  const L = Math.hypot(bx - ax, bz - az);
  let d = 0;
  while (d + 1 < L && inside(ax + ((bx - ax) * (d + 1)) / L, az + ((bz - az) * (d + 1)) / L)) d++;
  return d;
}

/** 沿著走過的路每 step 公尺一個點：[x, z, 離橋頭多遠, 半寬] */
function* steps(parts, far, step) {
  for (const { r, pts } of parts) {
    for (let k = 0; k + 1 < pts.length; k++) {
      const [ax, az, a] = pts[k];
      const [bx, bz, b] = pts[k + 1];
      const n = Math.max(1, Math.ceil((b - a) / step));
      for (let q = k ? 1 : 0; q <= n; q++) {
        const s = a + ((b - a) * q) / n;
        if (s > far) return;
        yield [ax + ((bx - ax) * q) / n, az + ((bz - az) * q) / n, s, r.width / 2];
      }
    }
  }
}

/** 折線走到 far 公尺為止，每段不超過 STEP 公尺；at 公尺的地方一定有一個點 */
function cut(pts, far, at = 0) {
  const q = pts.findIndex(([, , s]) => s > at + 0.5);
  if (at > 0.5 && at < far - 0.5 && q > 0 && pts[q - 1][2] < at - 0.5) {
    const [[ax, az, a], [bx, bz, b]] = [pts[q - 1], pts[q]];
    const t = (at - a) / (b - a);
    pts = [...pts.slice(0, q), [ax + (bx - ax) * t, az + (bz - az) * t, at], ...pts.slice(q)];
  }
  const out = [pts[0]];
  for (let k = 0; k + 1 < pts.length; k++) {
    const [ax, az, a] = pts[k];
    const [bx, bz, b] = pts[k + 1];
    const stop = Math.min(b, far);
    const n = Math.max(1, Math.ceil((stop - a) / STEP));
    for (let q = 1; q <= n; q++) {
      const s = a + ((stop - a) * q) / n;
      const t = (s - a) / (b - a || 1);
      out.push([ax + (bx - ax) * t, az + (bz - az) * t, s]);
    }
    if (b >= far) break;
  }
  return out;
}
