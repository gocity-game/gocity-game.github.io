import { add, cross, normalize, scale, sub } from './geometry.js';
import { HEADLIGHT, REAR, W, surfaceNormal, surfacePoint } from './body.js';

/**
 * 車燈：頭燈（燈殼＋透明燈罩＋Y 字形日行燈＋兩顆投射燈）、尾燈（Y 字形）、方向燈、倒車燈、第三煞車燈。
 * 會亮的部分各自用不同的材質（drl、beam、tail、brake、indicatorL/R、reverse），SvjModel 每格調整亮度。
 */

/** 沿著車身表面畫一條發光的細條：path = [[z, u], ...]（u＝斷面關鍵點索引） */
function surfaceStrip(builder, key, path, width, lift, samples = 24) {
  const pts = [];
  for (let k = 0; k <= samples; k++) {
    const t = (k / samples) * (path.length - 1);
    const i = Math.min(path.length - 2, Math.floor(t));
    const f = t - i;
    const z = path[i][0] + (path[i + 1][0] - path[i][0]) * f;
    const u = path[i][1] + (path[i + 1][1] - path[i][1]) * f;
    const p = surfacePoint(z, u);
    const n = surfaceNormal(z, u);
    pts.push({ p: add(p, scale(n, lift)), n });
  }
  for (let k = 0; k < pts.length - 1; k++) {
    const a = pts[k];
    const b = pts[k + 1];
    const dir = normalize(sub(b.p, a.p));
    const sa = scale(normalize(cross(a.n, dir)), width / 2);
    const sb = scale(normalize(cross(b.n, dir)), width / 2);
    builder.smoothQuad(key, [sub(a.p, sa), sub(b.p, sb), add(b.p, sb), add(a.p, sa)], [a.n, b.n, b.n, a.n], [[0, 0], [1, 0], [1, 1], [0, 1]]);
  }
}

/** 車身表面上一塊曲面（燈罩用）：z 從 z0 到 z1、u 從 u0 到 u1，往外抬高 lift */
function surfacePatch(builder, key, z0, z1, lo, hi, lift, nz = 16, nu = 10) {
  const grid = [];
  for (let a = 0; a <= nz; a++) {
    const row = [];
    const z = z0 + ((z1 - z0) * a) / nz;
    const u0 = lo(z);
    const u1 = hi(z);
    for (let b = 0; b <= nu; b++) {
      const u = u0 + ((u1 - u0) * b) / nu;
      const n = surfaceNormal(z, u);
      row.push({ p: add(surfacePoint(z, u), scale(n, lift)), n });
    }
    grid.push(row);
  }
  for (let a = 0; a < nz; a++) {
    for (let b = 0; b < nu; b++) {
      const q = [grid[a][b], grid[a + 1][b], grid[a + 1][b + 1], grid[a][b + 1]];
      builder.smoothQuad(key, q.map((v) => v.p), q.map((v) => v.n), [[a / nz, b / nu], [(a + 1) / nz, b / nu], [(a + 1) / nz, (b + 1) / nu], [a / nz, (b + 1) / nu]]);
    }
  }
}

/** 投射燈：一圈鍍鉻反射杯＋會亮的鏡片，貼在燈殼表面上 */
function projector(builder, z, u, radius) {
  const c = surfacePoint(z, u);
  const n = surfaceNormal(z, u);
  const helper = Math.abs(n[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0];
  const e1 = normalize(cross(n, helper));
  const e2 = normalize(cross(n, e1));
  const ring = [];
  const lens = [];
  const segs = 20;
  for (let k = 0; k < segs; k++) {
    const a = (k / segs) * Math.PI * 2;
    const d = add(scale(e1, Math.cos(a)), scale(e2, Math.sin(a)));
    ring.push(add(add(c, scale(d, radius)), scale(n, 0.002)));
    lens.push(add(add(c, scale(d, radius * 0.66)), scale(n, 0.004)));
  }
  for (let k = 0; k < segs; k++) {
    const a = ring[k];
    const b = ring[(k + 1) % segs];
    const cc = lens[(k + 1) % segs];
    const d = lens[k];
    builder.polygon('reflector', [a, b, cc, d], n);
  }
  builder.polygon('beam', lens, n);
}

export function buildLights(builder) {
  // ======== 頭燈（右邊做好再鏡射到左邊） ========
  const m0 = builder.mark();
  const [z0, z1] = HEADLIGHT;
  // 燈的形狀：前端高、往後往內收成一個角（燈殼和燈罩同一個形狀）
  const t = (z) => (z - z0) / (z1 - z0);
  const lo = (z) => 10.5 - 2.7 * Math.min(1, t(z) * 1.25);
  const hi = (z) => 12.35 - 2.2 * t(z) ** 1.5;
  surfacePatch(builder, 'lampHousing', z0, z1, lo, hi, 0.002, 18, 12);
  surfacePatch(builder, 'lens', z0 + 0.002, z1 - 0.002, lo, hi, 0.007, 18, 12);
  // 日行燈：側躺的 Y 字（前端合在一起，往後分成上下兩條）＋往前的一小段
  surfaceStrip(builder, 'drl', [[z0 + 0.025, 11.7], [z0 + 0.15, 10.9]], 0.011, 0.0045, 6);
  surfaceStrip(builder, 'drl', [[z0 + 0.15, 10.9], [z0 + 0.25, 10.95], [z0 + 0.4, 10.1]], 0.011, 0.0045, 18);
  surfaceStrip(builder, 'drl', [[z0 + 0.15, 10.9], [z0 + 0.23, 9.7], [z0 + 0.38, 8.6]], 0.011, 0.0045, 18);
  projector(builder, z0 + 0.1, 10.7, 0.026);
  projector(builder, z0 + 0.3, 9.8, 0.026);
  builder.mirrorSince(m0);
  // 方向燈（琥珀色，左右分開）：日行燈下緣旁邊的一條
  const mi = builder.group('indicatorR').count;
  surfaceStrip(builder, 'indicatorR', [[z0 + 0.06, 10.15], [z0 + 0.18, 9.1], [z0 + 0.3, 8.1]], 0.007, 0.0045, 14);

  // ======== 尾燈 ========
  const m1 = builder.mark();
  const wr = W(REAR);
  const zf = REAR - 0.04; // 燈槽的底
  const bar = (key, a, b, thick = 0.012, height = 0.008) => builder.beam(key, [a[0], a[1], zf + height / 2], [b[0], b[1], zf + height / 2], thick, height, [0, 0, 1]);
  // Y 字形：上面一條橫的、下面一條斜的、中間一條把兩條連起來
  // 每邊三個側躺的 Y 字
  for (const x of [0.42, 0.575, 0.73]) {
    bar('tail', [x, 0.768], [x + 0.055, 0.768], 0.013);
    bar('tail', [x + 0.055, 0.768], [x + 0.13, 0.805], 0.013);
    bar('tail', [x + 0.055, 0.768], [x + 0.13, 0.734], 0.013);
  }
  bar('brake', [0.4, 0.728], [wr - 0.09, 0.732], 0.008, 0.006);
  // 倒車燈（白）：碳纖維條上
  bar('reverse', [0.35, 0.8], [0.41, 0.8], 0.014, 0.006);
  builder.mirrorSince(m1);
  // 後方向燈：外側直的一條
  builder.beam('indicatorR', [wr - 0.055, 0.74, zf + 0.004], [wr - 0.055, 0.81, zf + 0.004], 0.014, 0.008, [0, 0, 1]);
  builder.mirrorInto('indicatorR', 'indicatorL', mi);
  // 第三煞車燈：車尾上方中間
  builder.beam('brake', [-0.2, 0.855, REAR + 0.006], [0.2, 0.855, REAR + 0.006], 0.01, 0.006, [0, 0, 1]);
}
