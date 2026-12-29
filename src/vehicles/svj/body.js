import { CylinderGeometry, ExtrudeGeometry, Matrix4, Quaternion, Shape, SphereGeometry, Vector2, Vector3 } from 'three';
import { curve, evalSection, loftPanel, smooth, cross, normalize, sub } from './geometry.js';
import { SVJ_SPEC } from './spec.js';
import { edgeX, face, foilSweep, recess, warpZ } from './shape.js';

/**
 * 車身外型（原創的 V12 中置引擎超跑造型，自己建模；沒有任何真實廠牌的名稱或標誌）。
 *
 * 座標：x 往右、y 往上、z 往車尾（車頭朝 -Z），原點在車身正中央的地面上。
 * 主體是一個放樣曲面：沿著 z 每隔幾公分一個斷面，斷面形狀由下面這些「側面輪廓曲線」決定。
 * 斷面上的關鍵點（右半邊，從下往上，再往中間）：
 *   0 側裙底　1 側裙外緣　2 側裙頂（稜線）　3～6 車門下半部（導流凹槽、側面大進氣口）
 *   7 肩線（最寬處，稜線）　8～9 肩線上方　10 腰線＝葉子板稜線＝車窗下緣
 *   11 車窗上緣／A 柱外緣（引擎蓋、引擎蓋板上則是一條平行的線）
 *   12 擋風玻璃／車頂邊緣（引擎蓋板上是百葉窗外緣）　13 中間　14 中線
 */

export const FRONT = -2.4715;
export const REAR = 2.4715;
export const FA = SVJ_SPEC.frontAxle;
export const RA = SVJ_SPEC.rearAxle;
export const COWL = -0.985; // 擋風玻璃下緣
export const HEADER = -0.13; // 擋風玻璃上緣（車頂開始）
export const ROOF_END = 0.47; // 車頂結束、後窗開始
export const CABIN_END = 0.66; // 後窗結束、引擎蓋板開始
export const WINDOW_END = 0.6; // 側窗最後面的尖角

// ---- 側面輪廓曲線 ----
export const W = curve([
  [FRONT, 0.905], [-2.4, 0.935], [-2.3, 0.955], [-2.15, 0.975], [-1.95, 0.992], [-1.39, 1.004], [-1.0, 0.996],
  [-0.75, 0.984], [-0.35, 0.966], [0.05, 0.97], [0.4, 0.995], [0.75, 1.03], [1.05, 1.049], [1.5, 1.049],
  [1.88, 1.036], [2.15, 1.005], [2.36, 0.965], [REAR, 0.94],
]);
export const SH = curve([
  [FRONT, 0.475], [-2.34, 0.555], [-2.1, 0.655], [-1.75, 0.722], [-1.39, 0.765], [-1.1, 0.752], [-0.8, 0.728],
  [-0.4, 0.668], [0.0, 0.645], [0.32, 0.65], [0.62, 0.72], [0.95, 0.83], [1.31, 0.878], [1.75, 0.872],
  [2.15, 0.85], [REAR, 0.825],
]);
export const TOP = curve([
  [FRONT, 0.488], [-2.42, 0.522], [-2.3, 0.565], [-2.1, 0.622], [-1.8, 0.67], [-1.5, 0.71], [-1.2, 0.752],
  [COWL, 0.79], [-0.56, 0.944], [HEADER, 1.098], [0.05, 1.128], [0.2, 1.136], [0.36, 1.132], [ROOF_END, 1.12],
  [CABIN_END, 1.085], [0.95, 1.055], [1.35, 1.02], [1.8, 0.978], [2.2, 0.952], [REAR, 0.948],
]);
// 腰線：葉子板稜線（車頭）、車窗下緣（車廂）、後葉子板頂（車尾）
export const BELT_X = curve([
  [FRONT, 0.79], [-2.34, 0.81], [-2.05, 0.825], [-1.4, 0.84], [COWL, 0.812], [-0.5, 0.818], [0.0, 0.816],
  [0.42, 0.806], [WINDOW_END, 0.8], [0.9, 0.87], [1.3, 0.905], [1.8, 0.902], [2.2, 0.88], [REAR, 0.85],
]);
export const BELT_Y = curve([
  [FRONT, 0.522], [-2.34, 0.598], [-2.05, 0.692], [-1.7, 0.78], [-1.4, 0.822], [-1.2, 0.83], [COWL, 0.832], [-0.6, 0.866], [0.0, 0.904],
  [0.42, 0.944], [WINDOW_END, 0.966], [0.9, 0.985], [1.3, 0.982], [1.8, 0.958], [2.2, 0.938], [REAR, 0.93],
]);
// 關鍵點 11：車窗上緣（車廂），前後則是引擎蓋／引擎蓋板上一條平行於葉子板的線
const RAIL_X = curve([
  [FRONT, 0.5], [-2.34, 0.62], [-2.05, 0.68], [-1.4, 0.72], [COWL, 0.745], [-0.6, 0.668], [HEADER, 0.58],
  [0.2, 0.566], [0.34, 0.58], [0.5, 0.7], [WINDOW_END, 0.782], [0.9, 0.8], [1.3, 0.81], [1.8, 0.805],
  [2.2, 0.785], [REAR, 0.76],
]);
const RAIL_Y = curve([
  [FRONT, 0.463], [-2.34, 0.582], [-2.05, 0.66], [-1.4, 0.748], [COWL, 0.838], [-0.6, 0.944], [HEADER, 1.064],
  [0.2, 1.084], [0.34, 1.074], [0.5, 1.008], [WINDOW_END, 0.97], [0.9, 0.99], [1.3, 0.988], [1.8, 0.962],
  [2.2, 0.942], [REAR, 0.938],
]);
// 關鍵點 12：擋風玻璃與車頂的邊緣；引擎蓋板上是百葉窗的外緣
const PIL_X = curve([
  [FRONT, 0.4], [-2.34, 0.52], [-2.05, 0.57], [-1.4, 0.62], [COWL, 0.708], [-0.6, 0.625], [HEADER, 0.54],
  [0.2, 0.524], [0.34, 0.535], [0.5, 0.585], [CABIN_END, 0.6], [1.0, 0.6], [1.5, 0.585], [2.0, 0.565], [REAR, 0.55],
]);
// 這一點比中線低多少（擋風玻璃、車頂、引擎蓋都是往外凸的曲面）
const PIL_DROP = curve([
  [FRONT, 0.002], [-2.34, 0.01], [-2.05, 0.016], [-1.4, 0.014], [COWL, 0.016], [-0.6, 0.024], [HEADER, 0.028],
  [0.2, 0.03], [0.34, 0.03], [ROOF_END, 0.04], [CABIN_END, 0.052], [1.0, 0.05], [1.6, 0.04], [2.2, 0.03], [REAR, 0.008],
]);
// 中間那一點的位置（占邊緣的比例）：車廂以前 0.5，引擎蓋板上 0.3（中間的脊比較窄）
const MID_F = curve([[FRONT, 0.5], [CABIN_END, 0.5], [CABIN_END + 0.15, 0.3], [REAR, 0.3]]);

// 輪拱：多邊形的開口（真車是六角形的輪拱），dz 相對於輪軸
const FRONT_ARCH = curve([[-0.48, 0.2], [-0.41, 0.43], [-0.3, 0.64], [-0.13, 0.715], [0.14, 0.715], [0.32, 0.615], [0.43, 0.42], [0.49, 0.2]]);
const REAR_ARCH = curve([[-0.52, 0.24], [-0.44, 0.48], [-0.31, 0.69], [-0.12, 0.765], [0.16, 0.765], [0.34, 0.66], [0.45, 0.46], [0.53, 0.3]]);
export const FRONT_ARCH_SPAN = [-0.48, 0.49];
export const REAR_ARCH_SPAN = [-0.52, 0.53];

/** 車身側面最下緣的高度（輪拱的地方往上挖空） */
export function bottomY(z) {
  let y = z < FA ? 0.16 : z > RA + 0.5 ? 0.33 : 0.135;
  if (z > RA + 0.5) y += 0.07 * smooth(RA + 0.5, REAR, z); // 車尾下緣往後慢慢翹起來
  const df = z - FA;
  if (df > FRONT_ARCH_SPAN[0] && df < FRONT_ARCH_SPAN[1]) y = Math.max(y, FRONT_ARCH(df));
  const dr = z - RA;
  if (dr > REAR_ARCH_SPAN[0] && dr < REAR_ARCH_SPAN[1]) y = Math.max(y, REAR_ARCH(dr));
  return y;
}
export const inFrontArch = (z) => z - FA > FRONT_ARCH_SPAN[0] && z - FA < FRONT_ARCH_SPAN[1];
export const inRearArch = (z) => z - RA > REAR_ARCH_SPAN[0] && z - RA < REAR_ARCH_SPAN[1];

// 側面大進氣口：前緣是斜的（上面比較前面），從車門後面一路到後輪拱前
export const INTAKE_DEPTH = 0.2;
export const intakeStart = (y) => 0.05 + (y - 0.3) * 0.95; // 前緣是斜的：下面比較前面，往上往後
export const intakeLow = (z) => 0.3 + 0.24 * (z - 0.05); // 下緣：車身色的刀片往後往上升
export const INTAKE_END = RA + REAR_ARCH_SPAN[0] - 0.015;
// 車頭兩側的大進氣口：包住車頭的轉角，到 FRONT_INTAKE_END 為止（後面是一道直的牆）
export const FRONT_INTAKE_END = -2.17;
export const FRONT_INTAKE_DEPTH = 0.11;
// 車門下半部的導流凹槽（越往後越深，接到進氣口）
const scoop = (z) => 0.045 * smooth(-0.85, 0.2, z) * (1 - smooth(0.42, 0.5, z));
// 後葉子板上方的進氣口（側窗後面）
export const UPPER_INTAKE = [0.7, 1.24];
const upperScoop = (z) => 0.07 * smooth(UPPER_INTAKE[0] - 0.04, UPPER_INTAKE[0] + 0.03, z) * (1 - smooth(UPPER_INTAKE[1] - 0.06, UPPER_INTAKE[1], z));

export const CREASE_ROWS = new Set([1, 2, 7, 10, 11, 12]);

/** 斷面的關鍵點（右半邊） */
export function sectionKeys(z) {
  const w = W(z);
  const sh = SH(z);
  const top = TOP(z);
  const by = bottomY(z);
  const bx = BELT_X(z);
  const byl = BELT_Y(z);
  // 輪拱裡（或車尾比較高的下緣）：最下面三點都壓在開口邊緣上，做出輪拱邊緣的厚度
  const lip = by > 0.17;
  const lb = lip ? by : 0.255;
  const lowY = (t) => lb + (sh - lb) * t;
  const sc = scoop(z);
  const us = upperScoop(z);
  // 側面進氣口的上下緣剛好落在格線上（邊緣才不會有鋸齒）
  const lf = smooth(-0.3, 0.05, z) * (1 - smooth(INTAKE_END, INTAKE_END + 0.012, z));
  const yl = lowY(0.2) + (intakeLow(Math.max(0.05, z)) - lowY(0.2)) * lf;
  const yu = lowY(0.87) + (sh - 0.036 - lowY(0.87)) * lf;
  const mixY = (t, k) => lowY(t) + (yl + (yu - yl) * k - lowY(t)) * lf;
  const keys = [
    lip ? [w - 0.085, by] : [w - 0.1, Math.max(0.135, by)],
    lip ? [w - 0.012, by] : [w - 0.058, 0.175],
    lip ? [w - 0.012, by] : [w - 0.046, 0.255],
    [w - 0.034, yl],
    [w - 0.042 - sc, mixY(0.42, 0.33)],
    [w - 0.05 - sc * 1.15, mixY(0.66, 0.68)],
    [w - 0.026 - sc * 0.4, yu],
    [w, sh],
    [w - 0.036 - us * 0.5, sh + (byl - sh) * 0.36 - us * 0.3],
    [w + (bx - w) * 0.72 - us, sh + (byl - sh) * 0.78 - us * 0.5],
    [bx, byl],
  ];
  let rail = [RAIL_X(z), RAIL_Y(z)];
  let pil = [PIL_X(z), top - PIL_DROP(z)];
  const f = MID_F(z);
  let mid = [pil[0] * f, top - (top - pil[1]) * f * f];
  if (z < COWL) {
    // 引擎蓋：從葉子板稜線平順地往中間下降（中間比兩邊低一點），接近擋風玻璃時才轉成 A 柱的形狀
    const hood = (s, drop) => [bx * (1 - s), byl + (top - byl) * drop];
    const w2 = smooth(COWL - 0.32, COWL, z);
    const blend = (a, b) => [a[0] + (b[0] - a[0]) * w2, a[1] + (b[1] - a[1]) * w2];
    const cabinTop = TOP(COWL);
    const atCowl = (xc, yc) => [xc, yc - cabinTop + top];
    rail = blend(hood(0.07, 0.22), atCowl(RAIL_X(COWL), RAIL_Y(COWL)));
    pil = blend([bx * 0.72, byl + (top - byl) * 0.62 + 0.014 * smooth(FRONT, FRONT + 0.3, z)], atCowl(PIL_X(COWL), cabinTop - PIL_DROP(COWL)));
    mid = blend(hood(0.6, 0.97), [pil[0] * 0.5, top - (top - pil[1]) * 0.25]);
  }
  keys.push(rail, pil, mid, [0, top]);
  return keys;
}

/** 側面大進氣口往內凹多深 */
export function intakeDepth(z, y) {
  if (z < 0 || z > INTAKE_END) return 0;
  const low = intakeLow(z);
  const win = smooth(low + 0.001, low + 0.01, y) * (1 - smooth(SH(z) - 0.05, SH(z) - 0.036, y));
  const start = intakeStart(y);
  return INTAKE_DEPTH * win * smooth(start, start + 0.012, z) * (1 - smooth(INTAKE_END - 0.012, INTAKE_END, z));
}

const displaceIntake = (z, x, y) => intakeDepth(z, y);

/** 車身表面上的一點與法線：u＝關鍵點索引（可以有小數） */
export function surfacePoint(z, u, side = 1) {
  const p = evalSection(sectionKeys(z), CREASE_ROWS, u);
  return [p[0] * side, p[1], z];
}
export function surfaceNormal(z, u, side = 1) {
  const d = 0.004;
  const a = surfacePoint(z, u - 0.02);
  const b = surfacePoint(z, u + 0.02);
  const c = surfacePoint(z - d, u);
  const e = surfacePoint(z + d, u);
  const n = normalize(cross(sub(b, a), sub(e, c)));
  return [n[0] * side, n[1], n[2]];
}

/** 斷面所在的 z：平均每 3.5 公分一個，造型變化大的地方更密 */
function makeStations() {
  const z = new Set();
  const range = (a, b, step) => {
    for (let v = a; v <= b + 1e-9; v += step) z.add(+v.toFixed(4));
  };
  range(FRONT, REAR, 0.035);
  range(FRONT, FRONT + 0.14, 0.012); // 車頭圓角
  range(REAR - 0.1, REAR, 0.014);
  range(COWL - 0.03, COWL + 0.04, 0.008);
  range(HEADER - 0.04, HEADER + 0.04, 0.012);
  range(0.03, 0.48, 0.011); // 進氣口斜的前緣
  range(0.42, 0.7, 0.014); // 車窗後端尖角
  range(INTAKE_END - 0.03, INTAKE_END + 0.02, 0.006);
  range(UPPER_INTAKE[0] - 0.05, UPPER_INTAKE[0] + 0.05, 0.01);
  range(UPPER_INTAKE[1] - 0.07, UPPER_INTAKE[1] + 0.01, 0.01);
  for (const [axle, span] of [[FA, FRONT_ARCH_SPAN], [RA, REAR_ARCH_SPAN]]) {
    range(axle + span[0] - 0.012, axle + span[0] + 0.13, 0.01);
    range(axle + span[1] - 0.13, axle + span[1] + 0.012, 0.01);
  }
  const fixed = [COWL, COWL + 0.018, HEADER, ROOF_END, CABIN_END, INTAKE_END, FRONT, REAR];
  for (const v of fixed) z.add(v);
  const list = [...z].filter((v) => v >= FRONT - 1e-9 && v <= REAR + 1e-9).sort((a, b) => a - b);
  // 太近的斷面合併（避免很細的三角形），固定的斷面一定保留
  const out = [];
  for (const v of list) {
    const last = out[out.length - 1];
    if (out.length && v - last < 0.0035) {
      if (fixed.includes(v) && !fixed.includes(last)) out[out.length - 1] = v;
      continue;
    }
    out.push(v);
  }
  return out;
}

export const HEADLIGHT = [FRONT + 0.05, -1.98];

/**
 * 建立車身外殼。
 * 材質群組：paint 車身漆、carbon 碳纖維、gloss 亮黑、satin 霧黑、void 進氣口深處、
 *           glass/glassSide/glassDark 玻璃、lining 車內頂篷、innerDark 外殼內側（從開口看進去是黑的）、lampHousing 頭燈底座
 */
export function buildShell(builder) {
  const all = makeStations();
  // 分三段放樣（共用交界的斷面）：引擎蓋上只有葉子板稜線是銳利的，車廂才有 A 柱、車頂邊的稜線
  const parts = [
    { from: FRONT, to: COWL, normals: new Set([1, 2, 7, 10, 12]) },
    { from: COWL, to: CABIN_END, normals: CREASE_ROWS },
    { from: CABIN_END, to: REAR, normals: new Set([1, 2, 7, 10, 12]) },
  ];
  const ringsOut = [];
  for (const part of parts) {
    const stations = all.filter((v) => v >= part.from - 1e-9 && v <= part.to + 1e-9);
    const creaseStations = new Set([COWL + 0.018, HEADER, ROOF_END].map((v) => stations.indexOf(v)).filter((i) => i > 0));
    const shell = loftShellPart(builder, stations, creaseStations, part.normals);
    ringsOut.push(shell.rings);
  }
  return { rings: [ringsOut[0][0], ringsOut[2][ringsOut[2].length - 1]] };
}

function loftShellPart(builder, stations, creaseStations, normalCreaseRows) {
  return loftPanel(builder, {
    stations,
    creaseStations,
    section: sectionKeys,
    creaseRows: CREASE_ROWS,
    normalCreaseRows,
    sub: 4,
    uvScale: 1,
    displace: displaceIntake,
    classify(cell) {
      const { band, z, y } = cell;
      const arch = (inFrontArch(z) || inRearArch(z)) && y <= bottomY(z) + 0.004;
      const cabin = z > COWL - 0.03 && z < CABIN_END + 0.05;
      let key = 'paint';
      if (band <= 1) key = arch ? 'satin' : 'carbon';
      else if (band <= 6) {
        if (cell.dmax > 0.01) key = cell.dmin > 0.06 ? 'void' : 'satin'; // 進氣口：深處黑色、四周的牆霧黑
        else if (arch) key = 'satin';
          } else if (band <= 9) {
        if (band >= 8 && z > UPPER_INTAKE[0] + 0.02 && z < UPPER_INTAKE[1] - 0.03) key = 'void';
      } else if (band === 10) {
        if (z > COWL + 0.03 && z < WINDOW_END) key = 'glassSide';
      } else if (band === 11) {
        if (z > COWL && z < COWL + 0.018) key = 'satin'; // A 柱、車頂側邊、C 柱都是車身色
      } else {
        if (z > COWL && z < COWL + 0.018) key = 'satin'; // 擋風玻璃下面的黑色飾條
        else if (z > COWL + 0.018 && z < HEADER) key = 'glass';
        else if (z > ROOF_END && z < CABIN_END) key = 'glassDark';
        else if (z > CABIN_END + 0.1 && z < 2.0) key = band === 12 ? 'void' : 'paint'; // 引擎蓋板：百葉窗底下是黑的，中間的脊是車身色
      }
      if (key === 'glass' || key === 'glassSide' || key === 'glassDark') return key;
      return [key, cabin && band >= 9 ? 'lining' : 'innerDark'];
    },
  });
}

// ---------------------------------------------------------------------------

const _m = new Matrix4();
const _q = new Quaternion();
const X_AXIS = new Vector3(1, 0, 0);

/** 擠出一個 2D 形狀（在 x-y 平面上），厚度往 +z 方向 depth，從 z0 開始 */
export function extrudeXY(builder, key, outline, z0, depth, bevel = 0.004) {
  const shape = new Shape(outline.map(([x, y]) => new Vector2(x, y)));
  const geometry = new ExtrudeGeometry(shape, { depth, bevelEnabled: bevel > 0, bevelThickness: bevel, bevelSize: bevel, bevelSegments: 2, curveSegments: 6 });
  _m.makeTranslation(0, 0, z0);
  builder.geometry(key, geometry, _m);
  geometry.dispose();
}

/** 擠出 2D 形狀（側面看的形狀：[z, y]），往 +x 方向厚度 depth，從 x0 開始 */
export function extrudeZY(builder, key, outline, x0, depth, bevel = 0.003) {
  const shape = new Shape(outline.map(([z, y]) => new Vector2(z, y)));
  const geometry = new ExtrudeGeometry(shape, { depth, bevelEnabled: bevel > 0, bevelThickness: bevel, bevelSize: bevel, bevelSegments: 2, curveSegments: 6 });
  // 形狀座標 (sx, sy, sz) → 車的 (x0 + sz, sy, sx)；這個變換會鏡射，所以三角形要反過來
  _m.set(0, 0, 1, x0, 0, 1, 0, 0, 1, 0, 0, 0, 0, 0, 0, 1);
  builder.geometry(key, geometry, _m);
  geometry.dispose();
}

/** 凸多邊形切出 y0～y1 之間的部分 */
export function clipY(polygon, y0, y1) {
  const clip = (points, inside, yLine) => {
    const out = [];
    for (let k = 0; k < points.length; k++) {
      const a = points[k];
      const b = points[(k + 1) % points.length];
      const inA = inside(a);
      const inB = inside(b);
      if (inA) out.push(a);
      if (inA !== inB) {
        const t = (yLine - a[1]) / (b[1] - a[1]);
        out.push([a[0] + (b[0] - a[0]) * t, yLine]);
      }
    }
    return out;
  };
  const lower = clip(polygon, (p) => p[1] >= y0, y0);
  return lower.length < 3 ? [] : clip(lower, (p) => p[1] <= y1, y1);
}

export function circle(c, r, n, start = 0) {
  const out = [];
  for (let k = 0; k < n; k++) {
    const a = start + (k / n) * Math.PI * 2;
    out.push([c[0] + Math.cos(a) * r, c[1] + Math.sin(a) * r]);
  }
  return out;
}

/** 斷面外框（左右兩邊）當成一個多邊形 */
function outlineOf(ring) {
  return [...ring.map(([x, y]) => [x, y]), ...ring.slice(1, -1).reverse().map(([x, y]) => [-x, y])];
}

/** 俯視的弧度：車頭中間最尖、兩側往後掃；車尾兩側往前收 */
export function sweep(x, y, z) {
  const a = Math.abs(x) / 0.95;
  if (z < -1.87) return 0.37 * a ** 1.4 * Math.min(1.15, (-1.87 - z) / (-1.87 - FRONT)) ** 1.2;
  if (z > 1.86) return -0.2 * a * a * Math.min(1.15, (z - 1.86) / (REAR - 1.86)) ** 1.3;
  return 0;
}
/** 全部零件做好之後呼叫一次 */
export const sweepBody = (builder) => warpZ(builder, sweep);

/** 車頭：尖的車鼻、橫跨整個車頭的大進氣口、車身色的下唇、碳纖維前擾流與兩側的小翼 */
export function buildFront(builder, rings) {
  const ex = edgeX(rings[0]);
  const z = FRONT;
  const cap = clipY([[0, 0], ...rings[0]], 0.42, 1);
  const m0 = builder.mark();
  face(builder, 'paint', cap, z, -1);
  // 車鼻：中間往下收尖
  face(builder, 'paint', [[0, 0.42], [0.36, 0.42], [0.2, 0.345], [0, 0.325]], z, -1);
  // 大進氣口
  const e = ex(0.4);
  recess(builder, [[0, 0.325], [0.2, 0.345], [0.36, 0.42], [e - 0.1, 0.42], [e - 0.15, 0.3], [0.6, 0.222], [0, 0.205]], z, -1, 0.13);
  // 下唇＋外側的尖角（車身色）
  face(builder, 'gloss', [[0, 0.205], [0.6, 0.222], [e - 0.15, 0.3], [e - 0.1, 0.165], [0, 0.155]], z, -1);
  face(builder, 'paint', [[e - 0.15, 0.3], [e - 0.1, 0.42], [ex(0.42), 0.42], [ex(0.32), 0.32], [ex(0.2), 0.2], [ex(0.165), 0.165], [e - 0.1, 0.165]], z, -1);
  // 外側轉角的直立黑色開縫
  face(builder, 'void', [[e - 0.055, 0.385], [e - 0.035, 0.385], [e - 0.045, 0.2], [e - 0.075, 0.2]], z - 0.002, -1);
  // 進氣口裡：斜的支柱、橫的導流片
  extrudeXY(builder, 'gloss', [[0.42, 0.42], [0.46, 0.42], [0.53, 0.215], [0.49, 0.215]], z + 0.012, 0.09, 0.002);
  for (const [xa, xb, yy] of [[0.02, 0.47, 0.268], [0.5, e - 0.14, 0.33]]) {
    for (let k = 0; k < 6; k++) {
      const xs = xa + ((xb - xa) * k) / 6;
      builder.beam('gloss', [xs, yy, z + 0.045], [xs + (xb - xa) / 6, yy, z + 0.045], 0.07, 0.012, [0, 1, -0.2]);
    }
  }
  // 車鼻下緣一道黑色飾條（往兩側變成鬍鬚形）
  for (const [a, b] of [[[0, 0.322], [0.2, 0.342]], [[0.2, 0.342], [0.36, 0.417]]]) builder.beam('gloss', [...a, z - 0.004], [...b, z - 0.004], 0.012, 0.012, [0, 0, -1]);
  // 前擾流（碳纖維）
  const lip = (x0, x1, y0, y1, z0, z1) => {
    const n = 14;
    for (let k = 0; k < n; k++) {
      const a = x0 + ((x1 - x0) * k) / n;
      const b = x0 + ((x1 - x0) * (k + 1)) / n;
      builder.box('carbon', a, y0, z0, b, y1, z1, { skip: k ? ['left'] : null });
    }
  };
  lip(0, 0.9, 0.115, 0.15, z - 0.045, z + 0.3);
  extrudeZY(builder, 'carbon', [[z - 0.03, 0.12], [z + 0.3, 0.12], [z + 0.3, 0.26], [z + 0.14, 0.2]], 0.9, 0.012, 0.002);
  builder.mirrorSince(m0);
  // 車鼻上緣兩道細長的進氣縫
  const m1 = builder.mark();
  for (let k = 0; k < 8; k++) {
    const u = (q) => 12.05 + 1.25 * q;
    const at = (q, dz) => { const p = surfacePoint(FRONT + 0.085 + 0.035 * q + dz, u(q)); return [p[0], p[1] + 0.003, p[2]]; };
    builder.polygon('void', [at(k / 8, 0), at((k + 1) / 8, 0), at((k + 1) / 8, 0.022), at(k / 8, 0.022)], [0, 1, -0.3]);
  }
  builder.mirrorSince(m1);
}

/** 車尾：上方封口、整片蜂巢網（後面有黑色深處）、尾燈框、排氣管、擴散器、車牌 */
export function buildRear(builder, rings) {
  const ex = edgeX(rings[1]);
  const z = REAR;
  const m0 = builder.mark();
  // 上緣（車身色，像小鴨尾一樣蓋住尾燈）
  face(builder, 'paint', clipY([[0, 0], ...rings[1]], 0.82, 2), z, 1);
  // 尾燈：上緣下面一條往內凹的黑色燈槽
  const e = ex(0.8);
  recess(builder, [[0.3, 0.82], [e - 0.012, 0.82], [e - 0.03, 0.722], [0.37, 0.715]], z, 1, 0.045, { wall: 'gloss', back: 'lampHousing', behind: null });
  face(builder, 'paint', [[0.37, 0.715], [e - 0.03, 0.722], [e - 0.1, 0.675], [0.42, 0.67]], z, 1);
  // 尾燈下面的大開口
  recess(builder, [[0.42, 0.67], [e - 0.1, 0.675], [e - 0.15, 0.48], [0.57, 0.435]], z, 1, 0.14);
  // 中間往排氣管收的 V 字形面、外側往下的尖角（車身色）
  face(builder, 'paint', [[0.3, 0.82], [0.37, 0.715], [0.42, 0.67], [0.57, 0.435], [0.55, 0.36], [0.42, 0.36], [0.31, 0.56]], z, 1);
  face(builder, 'paint', [[0.57, 0.435], [e - 0.15, 0.48], [e - 0.1, 0.675], [e - 0.03, 0.722], [e - 0.012, 0.82], [ex(0.82), 0.82], [ex(0.7), 0.7], [ex(0.55), 0.55], [ex(0.41), 0.41], [0.8, 0.36], [0.55, 0.36]], z, 1);
  // 中間的六角網（排氣管在這裡）
  recess(builder, [[0, 0.82], [0.3, 0.82], [0.31, 0.56], [0.42, 0.36], [0, 0.36]], z, 1, 0.07);
  // 後擴散器（碳纖維）：從底盤往後往上翹，四片直立的導流鰭
  const dz0 = 1.72;
  // 分成小段，才會跟著車尾的弧度
  for (let k = 0; k < 12; k++) {
    const [a, b] = [k / 12, (k + 1) / 12];
    builder.polygon('carbon', [[a * 0.84, 0.13, dz0], [b * 0.84, 0.13, dz0], [b * 0.88, 0.33, REAR + 0.02], [a * 0.88, 0.33, REAR + 0.02]], [0, -1, -0.5]);
    builder.polygon('carbon', [[a * 0.88, 0.33, REAR + 0.02], [b * 0.88, 0.33, REAR + 0.02], [b * 0.88, 0.375, REAR - 0.01], [a * 0.88, 0.375, REAR - 0.01]], [0, 0, 1]);
  }
  // 側面封板：擴散器到車身下緣
  for (let k = 0; k < 6; k++) {
    const at = (q, top) => [0.84 + (0.88 - 0.84) * q + 0.002, top ? 0.34 + 0.07 * q : 0.13 + (0.33 - 0.13) * q, dz0 + (REAR + 0.02 - dz0) * q];
    builder.polygon('carbon', [at(k / 6, 0), at((k + 1) / 6, 0), at((k + 1) / 6, 1), at(k / 6, 1)], [1, 0, 0.1]);
  }
  for (const x of [0.17, 0.39, 0.61, 0.8]) {
    extrudeZY(builder, 'carbon', [[dz0 + 0.1, 0.13], [REAR + 0.03, 0.335], [REAR + 0.03, 0.24], [dz0 + 0.32, 0.09]], x - 0.004, 0.008, 0.002);
  }
  builder.mirrorSince(m0);

  // 排氣管：兩支大口徑的管子在車尾中間偏上
  const pipe = new CylinderGeometry(0.068, 0.068, 0.16, 32, 1, true);
  const inner = new CylinderGeometry(0.057, 0.057, 0.16, 32, 1, true);
  const lip = new CylinderGeometry(0.074, 0.074, 0.014, 32, 1, true);
  _q.setFromAxisAngle(X_AXIS, Math.PI / 2);
  for (const x of [-0.165, 0.165]) {
    builder.place('titanium', pipe, [x, 0.633, REAR - 0.035], _q);
    builder.place('exhaustInner', inner, [x, 0.633, REAR - 0.035], _q, null, { flip: true });
    builder.place('titanium', lip, [x, 0.633, REAR + 0.038], _q);
    // 管口：外圈鈦金屬環＋中間黑色
    const ring = circle([x, 0.633], 0.074, 32);
    const hole = circle([x, 0.633], 0.057, 32);
    for (let k = 0; k < 32; k++) {
      const a = ring[k];
      const b = ring[(k + 1) % 32];
      const c = hole[(k + 1) % 32];
      const d = hole[k];
      builder.polygon('titanium', [[a[0], a[1], REAR + 0.045], [b[0], b[1], REAR + 0.045], [c[0], c[1], REAR + 0.045], [d[0], d[1], REAR + 0.045]], [0, 0, 1]);
    }
    builder.polygon('void', hole.map(([px, py]) => [px, py, REAR - 0.06]), [0, 0, 1]);
  }
  pipe.dispose();
  inner.dispose();
  lip.dispose();

  // 車牌（虛構號碼）：後擴散器上方
  // 中間網子上的橫向支撐
  for (const s of [-1, 1]) builder.beam('gloss', [s * 0.02, 0.76, REAR - 0.055], [s * 0.29, 0.76, REAR - 0.055], 0.02, 0.014, [0, 0, 1]);
  const pw = 0.32;
  const ph = 0.14;
  const py = 0.385;
  builder.box('satin', -pw / 2 - 0.012, py - 0.012, REAR - 0.03, pw / 2 + 0.012, py + ph + 0.012, REAR + 0.008);
  builder.polygon('plate', [[-pw / 2, py, REAR + 0.009], [pw / 2, py, REAR + 0.009], [pw / 2, py + ph, REAR + 0.009], [-pw / 2, py + ph, REAR + 0.009]], [0, 0, 1], {
    uvs: [[0, 0], [1, 0], [1, 1], [0, 1]],
  });
}

/** 輪拱內襯、底盤、後尾翼、後照鏡、引擎蓋板百葉窗、雨刷 */
export function buildDetails(builder) {
  // ---- 輪拱裡面的隔板：不會從輪子旁邊看穿到另一側 ----
  for (const s of [1, -1]) {
    for (const [z0, z1, y1, y2] of [[FRONT + 0.4, -1, 0.44, 0.56], [0.95, REAR - 0.3, 0.8, 0.8]]) {
      builder.polygon('wellLiner', [[s * 0.5, 0.14, z0], [s * 0.5, 0.14, z1], [s * 0.5, y2, z1], [s * 0.5, y1, z0]], [s, 0, 0]);
    }
  }
  // ---- 輪拱內襯：圍著輪胎上半部的黑色曲面（從輪胎那一側看）＋內側的牆 ----
  for (const [axle, cy, radius, inner, span] of [
    [FA, 0.33, 0.37, 0.56, FRONT_ARCH_SPAN],
    [RA, 0.355, 0.43, 0.6, REAR_ARCH_SPAN],
  ]) {
    const outer = W(axle) - 0.015;
    const n = 28;
    const a0 = -0.12;
    const a1 = Math.PI + 0.12;
    const pts = [];
    for (let k = 0; k <= n; k++) {
      const a = a0 + ((a1 - a0) * k) / n; // 0 = 車頭方向（-z），π = 車尾方向
      pts.push([cy + Math.sin(a) * radius, axle - Math.cos(a) * radius, a]);
    }
    for (const side of [1, -1]) {
      for (let k = 0; k < n; k++) {
        const [y0, z0, a] = pts[k];
        const [y1, z1, b] = pts[k + 1];
        const nA = [0, -Math.sin(a), Math.cos(a)];
        const nB = [0, -Math.sin(b), Math.cos(b)];
        builder.smoothQuad(
          'wellLiner',
          [[inner * side, y0, z0], [outer * side, y0, z0], [outer * side, y1, z1], [inner * side, y1, z1]],
          [nA, nA, nB, nB],
          [[0, 0], [1, 0], [1, 1], [0, 1]],
        );
      }
      // 內側的牆
      const wall = pts.map(([y, z]) => [inner * side, y, z]);
      wall.push([inner * side, 0.14, axle + span[1]], [inner * side, 0.14, axle + span[0]]);
      builder.polygon('wellLiner', wall, [-side, 0, 0]);
    }
  }
  // ---- 底盤 ----
  builder.box('satin', -0.86, 0.12, FRONT + 0.14, 0.86, 0.135, 1.72, { skip: ['top'] });

  // ---- 後尾翼（主動空力造型）：中間兩支支柱、翼片、端板 ----
  const m0 = builder.mark();
  // 翼片中間平、兩端往下彎成小翼；兩支車身色的支柱從車尾往上往後斜
  const foil = [[0, 0], [0.06, 0.013], [0.3, 0.022], [0.62, 0.02], [1, 0.004], [1, -0.003], [0.55, -0.004], [0.12, -0.008]];
  const wingPath = [
    [0, 1.165, 2.19, 0, 0.27], [0.3, 1.165, 2.19, 0, 0.27], [0.52, 1.172, 2.18, 0.06, 0.265], [0.66, 1.184, 2.215, 0.05, 0.255],
    [0.75, 1.182, 2.225, -0.35, 0.25], [0.805, 1.152, 2.23, -0.95, 0.25], [0.83, 1.097, 2.23, -1.35, 0.245], [0.838, 1.03, 2.235, -1.5, 0.22],
  ].map(([x, y, wz, a, chord]) => ({ p: [x, y, wz], up: [-Math.sin(a), Math.cos(a)], chord, tilt: 0.12 }));
  foilSweep(builder, 'carbon', wingPath, foil);
  extrudeZY(builder, 'paint', [[1.93, TOP(1.93) - 0.03], [2.2, TOP(2.2) - 0.03], [2.39, 1.152], [2.22, 1.168]], 0.2, 0.03, 0.006);
  // ---- 側面大進氣口的邊框：前緣、下緣的亮黑飾條 ----
  const trim = (pts) => {
    for (let k = 0; k < pts.length - 1; k++) builder.beam('gloss', pts[k], pts[k + 1], 0.034, 0.012, [1, 0, 0]);
  };
  const skin = (z, y) => { // 車身側面（還沒往內凹）高度 y 的那一點
    const keys = sectionKeys(z);
    let u = 2;
    while (u < 7 && evalSection(keys, CREASE_ROWS, u)[1] < y) u += 0.03;
    return [evalSection(keys, CREASE_ROWS, u)[0] - 0.001, y, z];
  };
  const front = [];
  for (let y = 0.31; y < SH(0.4) - 0.03; y += 0.03) front.push(skin(intakeStart(y), y));
  trim(front);
  const low = [];
  for (let z = 0.06; z <= INTAKE_END; z += 0.05) low.push(skin(z, intakeLow(z)));
  trim(low);
  // ---- 引擎蓋板上的百葉窗（每邊一排斜的葉片） ----
  for (let k = 0; k < 12; k++) {
    const z = CABIN_END + 0.16 + k * 0.1;
    if (z > 1.95) break;
    const a = surfacePoint(z, 12.2);
    const b = surfacePoint(z, 12.8);
    builder.beam('paint', [a[0], a[1] + 0.002, z], [b[0], b[1] + 0.002, z], 0.052, 0.008, [0, 1, 0.22]);
  }
  // ---- 後照鏡：車門前端，鏡臂＋車身色的半個橢圓球外殼（前面圓、後面平的是鏡面）----
  const [hx, hy, hz] = MIRROR_HEAD;
  const base = surfacePoint(-0.8, 10.25);
  builder.beam('gloss', [base[0] - 0.02, base[1] - 0.012, -0.8], [hx - 0.07, hy - 0.012, hz - 0.03], 0.03, 0.014, [0, 1, 0]);
  const shell = new SphereGeometry(1, 24, 14, Math.PI, Math.PI);
  _m.compose(new Vector3(hx, hy, hz), _q.setFromAxisAngle(new Vector3(0, 1, 0), MIRROR_YAW), new Vector3(MIRROR_SIZE[0] / 2 + 0.008, MIRROR_SIZE[1] / 2 + 0.008, 0.06));
  builder.geometry('paint', shell, _m);
  shell.dispose();
  const glass = [];
  const rim = [];
  const cy = Math.cos(MIRROR_YAW);
  const sy = Math.sin(MIRROR_YAW);
  for (let k = 0; k < 24; k++) {
    const a = (k / 24) * Math.PI * 2;
    const px = Math.cos(a) * (MIRROR_SIZE[0] / 2 + 0.008);
    const py = Math.sin(a) * (MIRROR_SIZE[1] / 2 + 0.008);
    rim.push([hx + px * cy, hy + py, hz - px * sy]);
    const gx = Math.cos(a) * (MIRROR_SIZE[0] / 2);
    const gy = Math.sin(a) * (MIRROR_SIZE[1] / 2);
    glass.push([hx + gx * cy + 0.002 * sy, hy + gy, hz - gx * sy + 0.002 * cy]);
  }
  for (let k = 0; k < 24; k++) builder.polygon('gloss', [rim[k], rim[(k + 1) % 24], glass[(k + 1) % 24], glass[k]], [sy, 0, cy]);
  builder.polygon('mirrorGlass', glass, [sy, 0, cy]);
  builder.mirrorSince(m0);
  // ---- 雨刷（一支，停在擋風玻璃下緣）----
  const w0 = surfacePoint(COWL + 0.03, 13.6, -1);
  const w1 = surfacePoint(COWL + 0.05, 13.2, 1);
  builder.beam('satin', [w0[0], w0[1] + 0.012, w0[2]], [w1[0] * 0.6, w1[1] + 0.012, w1[2]], 0.012, 0.01, [0, 1, 0.3]);
}

/** 後照鏡鏡面的中心（右邊）、大小（寬、高）、朝向（繞 y 轉的角度） */
export const MIRROR_SIZE = [0.2, 0.085];
export const MIRROR_YAW = -0.08;
export const MIRROR_HEAD = (() => {
  const base = surfacePoint(-0.8, 10.25);
  return [base[0] + 0.19, base[1] + 0.07, -0.7];
})();
