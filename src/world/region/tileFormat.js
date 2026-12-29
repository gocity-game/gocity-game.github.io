// [北台灣] 地圖格子檔（public/data/north/t/{i}_{j}.bin）的下載和解開。
// 兩個背景執行緒都用：regionWorker.js（地形、建築、遠看的路）、streetWorker.js（玩家附近的街道）。
// 格式見 tools/north/build-tiles.mjs。座標：格子左上角是 (0, 0)，x 往東、z 往南，公尺。
import { TUBE } from './tunnelShape.js';

/**
 * 地圖檔（public/data/north）的版本。檔名一樣、內容換過就要改這個字：瀏覽器會把檔案留 10 分鐘，
 * 剛玩過的人重新整理後，新的程式會拿到舊的檔案，讀不懂。
 */
const DATA_VERSION = '20261228';
const WAITS = [400, 1200, 2500, 4000]; // 讀不到：隔多久再試（毫秒）
const SILENT = 10; // 這麼久什麼都沒收到：放棄這一次，重新連線（秒）
const KEEP = 8e6; // 下載過的格子最多留多少在記憶體（位元組；沒解開的檔案，一格平均 5 KB、市區幾十 KB）

/** 下載過的格子：網址 → 沒解開的檔案。開回去同一個地方不用再下載，網路斷了也還在 */
const kept = new Map();
let keptBytes = 0;

/** 等一下；中途說不要了就不等了 */
const pause = (ms, signal) =>
  new Promise((ok) => {
    setTimeout(ok, ms);
    signal?.addEventListener('abort', ok);
  });

/**
 * 下載一個檔案；是 gzip 就解開。網路偶爾會斷一下，讀不到會再試幾次（都不行：error.offline）。
 * keep：留在記憶體，下次直接用；signal：不要了（AbortSignal）
 */
export async function fetchBytes(url, { keep = false, signal = null } = {}) {
  const address = `${url}?v=${DATA_VERSION}`;
  const old = kept.get(address);
  if (old) {
    kept.delete(address); // 重新放到最後面（最近用過的）
    kept.set(address, old);
    return inflate(old);
  }
  for (let k = 0; ; k++) {
    try {
      const raw = await download(address, k > 0, signal);
      const bytes = await inflate(raw);
      if (keep && bytes !== raw) remember(address, raw);
      return bytes;
    } catch (error) {
      if (!signal?.aborted && k < WAITS.length) await pause(WAITS[k], signal);
      if (signal?.aborted) throw error;
      if (k === WAITS.length) throw Object.assign(new Error(`讀不到 ${address}：${error?.message ?? error}`), { offline: true });
    }
  }
}

/** 下載一次。網路斷掉時瀏覽器可能會等好幾分鐘，所以太久沒收到東西就自己放棄 */
async function download(address, again, signal) {
  const stop = new AbortController();
  signal?.addEventListener('abort', () => stop.abort());
  let quiet = 0;
  // 一秒數一次：主執行緒忙著蓋城市的時候不會數，才不會誤以為網路斷了
  const clock = setInterval(() => ++quiet >= SILENT && stop.abort(), 1000);
  try {
    const response = await fetch(address, { signal: stop.signal, cache: again ? 'reload' : 'default' });
    if (!response.ok) throw new Error(`${response.status}`);
    const parts = [];
    let size = 0;
    const reader = response.body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      quiet = 0;
      parts.push(value);
      size += value.length;
    }
    const bytes = new Uint8Array(size);
    let at = 0;
    for (const part of parts) {
      bytes.set(part, at);
      at += part.length;
    }
    return bytes;
  } finally {
    clearInterval(clock);
  }
}

function remember(address, raw) {
  if (kept.has(address)) return;
  kept.set(address, raw);
  keptBytes += raw.length;
  for (const [oldest, bytes] of kept) {
    if (keptBytes <= KEEP) return;
    kept.delete(oldest);
    keptBytes -= bytes.length;
  }
}

export async function inflate(bytes) {
  if (bytes[0] !== 0x1f || bytes[1] !== 0x8b) return bytes;
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/** heightOffset：檔案裡的高度加了多少（公尺） */
export function parseTile(bytes, heightOffset) {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let o = 0;
  const u8 = () => dv.getUint8(o++);
  const i8 = () => dv.getInt8(o++);
  const u16 = () => {
    const v = dv.getUint16(o, true);
    o += 2;
    return v;
  };
  const i16 = () => {
    const v = dv.getInt16(o, true);
    o += 2;
    return v;
  };
  const u32 = () => {
    const v = dv.getUint32(o, true);
    o += 4;
    return v;
  };
  const pts = () => {
    const n = u32();
    const a = new Float32Array(n * 2);
    for (let k = 0; k < n * 2; k++) a[k] = i16() / 10;
    return a;
  };
  if (u32() !== 0x33544347) throw new Error('不是北台灣的地圖格子');
  u16();
  const i = i16();
  const j = i16();
  const grid = u16();
  const off = heightOffset;
  const heights = new Float32Array(grid * grid);
  for (let k = 0; k < grid * grid; k++) heights[k] = u16() / 10 - off;
  const roads = [];
  for (let n = u32(); n > 0; n--) {
    const cls = u8();
    const flags = u8();
    const width = u16() / 10;
    const layer = i8();
    const p = pts();
    let deck = null;
    if (flags & 4) {
      deck = new Float32Array(p.length / 2);
      for (let k = 0; k < deck.length; k++) deck[k] = u16() / 10 - off;
    }
    const road = { cls, oneway: flags & 3, bridge: (flags & 4) !== 0, link: (flags & 8) !== 0, ghost: (flags & 16) !== 0, lanes: flags >> 5, width, layer, p, deck };
    if (deck && layer > TUBE) {
      // 橋面兩頭比較寬（接著寬的路）：每邊多幾公尺，往前慢慢變窄（見 roadShape.js 的 flareAt）
      const flare = [u8() / 10, u8() / 10];
      if (flare[0] || flare[1]) road.flare = flare;
    }
    if (layer === TUBE) {
      // 有蓋子的隧道：洞口在哪一頭（1 頭、2 尾）、頂是不是拱形的、裡面多高
      const tube = u8();
      road.mouths = tube & 3;
      road.arch = (tube & 4) !== 0;
      road.clear = 2.8 + (tube >> 3) / 10;
    }
    roads.push(road);
  }
  const buildings = [];
  for (let n = u32(); n > 0; n--) {
    const style = u8();
    const levels = u8();
    const h = u16() / 10;
    const mh = u16() / 10;
    buildings.push({ style, levels, h, mh, p: pts() });
  }
  const areas = [];
  for (let n = u32(); n > 0; n--) {
    const cls = u8();
    const rings = [];
    for (let r = u16(); r > 0; r--) {
      const hole = u8();
      rings.push({ hole, p: pts() });
    }
    areas.push({ cls, rings });
  }
  const lines = [];
  for (let n = u32(); n > 0; n--) {
    const cls = u8();
    const bridge = u8();
    const width = u16() / 10;
    const p = pts();
    let deck = null;
    if (bridge === 1) {
      // 高架鐵路：每點的橋面高度
      deck = new Float32Array(p.length / 2);
      for (let k = 0; k < deck.length; k++) deck[k] = u16() / 10 - off;
    }
    lines.push({ cls, bridge: bridge === 1, width, p, deck });
  }
  // 每棟房子的用途（manifest 的 uses 的編號 + 1，0 = 不能進去）、公家機關的名字
  if (o + buildings.length + 2 <= bytes.byteLength) {
    for (const b of buildings) b.use = u8();
    const text = new TextDecoder();
    for (let n = u16(); n > 0; n--) {
      const b = buildings[u16()];
      const length = u8();
      b.label = text.decode(bytes.subarray(o, o + length));
      o += length;
    }
  }
  return { i, j, grid, heights, roads, buildings, areas, lines };
}
