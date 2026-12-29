// [北台灣] 從台灣的 OpenStreetMap 檔抽出海岸線（填海的港口、工業區，高度圖還當成海，要靠它填成陸地；見 shore.mjs）
//
//   node --max-old-space-size=1500 tools/north/coast.mjs [taiwan-latest.osm.pbf] [features 資料夾]
//   預設：data/raw-north/osm/taiwan-latest.osm.pbf  data/raw-north/features
//
// 輸出 coast.ndjson：一行一條，{ id, p }，座標是公寸整數（x 往東、z 往南，和 extract.mjs 一樣）。
// 照 OSM 的規定，海岸線往前走的左手邊是陸地。約 20 秒。
// 地圖資料 © OpenStreetMap 貢獻者，以 ODbL 授權。
import { writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { blockKind, parseBlock, readBlocks } from './pbf.mjs';

const input = resolve(process.argv[2] ?? 'data/raw-north/osm/taiwan-latest.osm.pbf');
const outDir = resolve(process.argv[3] ?? 'data/raw-north/features');

const REGION = { south: 24.3, west: 120.85, north: 25.32, east: 122.02 };
const MARGIN = 0.05;
const ORIGIN = { lat: 25.0345, lon: 121.566 }; // 和 extract.mjs 一樣（不要改）
const phi = (ORIGIN.lat * Math.PI) / 180;
const M_LAT = 111132.92 - 559.82 * Math.cos(2 * phi) + 1.175 * Math.cos(4 * phi) - 0.0023 * Math.cos(6 * phi);
const M_LON = 111412.84 * Math.cos(phi) - 93.5 * Math.cos(3 * phi) + 0.118 * Math.cos(5 * phi);

const ways = [];
const need = new Map(); // node id → [x, z]
for (const buf of readBlocks(input)) {
  if (blockKind(buf) !== 'way') continue;
  parseBlock(buf, {
    way(id, tags, refs) {
      if (tags?.natural !== 'coastline') return;
      ways.push({ id, refs });
      for (const ref of refs) need.set(ref, null);
    },
  });
}
for (const buf of readBlocks(input)) {
  if (blockKind(buf) !== 'node') continue;
  parseBlock(buf, {
    node(id, lat, lon) {
      if (!need.has(id)) return;
      if (lat < REGION.south - MARGIN || lat > REGION.north + MARGIN || lon < REGION.west - MARGIN || lon > REGION.east + MARGIN) return;
      need.set(id, [Math.round((lon - ORIGIN.lon) * M_LON * 10), Math.round(-(lat - ORIGIN.lat) * M_LAT * 10)]);
    },
  });
}
const out = [];
for (const { id, refs } of ways) {
  // 走出範圍的地方切開
  let run = [];
  for (const ref of [...refs, null]) {
    const p = ref === null ? null : need.get(ref);
    if (p) {
      run.push(...p);
      continue;
    }
    if (run.length >= 4) out.push(JSON.stringify({ id, p: run }));
    run = [];
  }
}
writeFileSync(join(outDir, 'coast.ndjson'), `${out.join('\n')}\n`);
console.log(`海岸線 ${out.length} 條`);
