import { BoxGeometry, BufferAttribute, CatmullRomCurve3, Color, CylinderGeometry, Matrix4, Quaternion, SphereGeometry, TorusGeometry, TubeGeometry, Vector3 } from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

/**
 * [主角模型] 戴在主角身上的小東西：手錶、戒指、項鍊。
 * 大小照模型的手腕、脖子量出來，所以換了身體模型也會貼合。座標都是「綁定姿勢」的世界座標（公尺）。
 */
const _v = new Vector3();
const _c = new Color();

/** 網格的頂點換成綁定姿勢的公尺座標 */
function points(assets, name) {
  const p = assets.parts[name].geometry.attributes.position;
  // 模型檔的座標是壓縮過的整數：乘上比例，再加上位移
  const e = assets.inverses[0].elements;
  const move = new Vector3(e[12], e[13], e[14]).add(_v.fromArray(assets.bones[0].world));
  return Array.from({ length: p.count }, (_, i) => new Vector3(p.getX(i), p.getY(i), p.getZ(i)).multiplyScalar(assets.scale).add(move));
}

/** 整個幾何體塗成一種顏色（和其他零件共用頂點顏色的材質） */
function tint(geometry, color) {
  const g = geometry.index ? geometry.toNonIndexed() : geometry;
  _c.set(color);
  const list = new Float32Array(g.attributes.position.count * 3);
  for (let i = 0; i < list.length; i += 3) list.set([_c.r, _c.g, _c.b], i);
  g.setAttribute('color', new BufferAttribute(list, 3));
  return g;
}

const world = (assets, bone) => new Vector3().fromArray(assets.bones.find((b) => b.name === bone).world);

/** 左手的手錶：戴在袖口下面；short：短袖，戴高一點 */
export function watch(assets, color) {
  const wrist = world(assets, 'wristL');
  const axis = world(assets, 'elbowL').sub(wrist).normalize(); // 往手肘
  const along = (p) => _v.copy(p).sub(wrist).dot(axis);
  const cuff = Math.min(...points(assets, 'rib').filter((p) => p.x < -0.2 && p.y < 1.05).map(along));
  const at = cuff - 0.0125;
  const out = new Vector3(-1, 0, 0).addScaledVector(axis, axis.x).normalize(); // 手背
  const fwd = new Vector3().crossVectors(axis, out).normalize();
  let [a0, a1, b0, b1] = [9, -9, 9, -9];
  for (const p of points(assets, 'hands')) {
    if (p.x > 0 || Math.abs(along(p) - at) > 0.009) continue;
    _v.copy(p).sub(wrist);
    const a = _v.dot(out);
    const b = _v.dot(fwd);
    [a0, a1, b0, b1] = [Math.min(a0, a), Math.max(a1, a), Math.min(b0, b), Math.max(b1, b)];
  }
  const ra = (a1 - a0) / 2 + 0.0015;
  const rb = (b1 - b0) / 2 + 0.0015;
  // 先在 x = 手背、y = 手臂方向、z = 前 的座標做好，再轉過去
  const band = new TorusGeometry(1, 0.05, 6, 40).rotateX(Math.PI / 2).scale(ra, 0.16, rb);
  const face = new CylinderGeometry(0.0195, 0.0205, 0.0085, 32).rotateZ(-Math.PI / 2).translate(ra + 0.0025, 0, 0);
  const glass = new CylinderGeometry(0.0165, 0.0165, 0.0095, 32).rotateZ(-Math.PI / 2).translate(ra + 0.0027, 0, 0);
  const knob = new CylinderGeometry(0.0025, 0.0025, 0.004, 10).rotateX(Math.PI / 2).translate(ra + 0.002, 0, 0.022);
  const hands = [new BoxGeometry(0.0006, 0.011, 0.0012).translate(ra + 0.0077, 0.005, 0), new BoxGeometry(0.0006, 0.0012, 0.008).translate(ra + 0.0077, 0, 0.0035)];
  const edge = _c.set(color).getHSL({}).l < 0.25 ? '#3a3d42' : color;
  const g = mergeGeometries([tint(band, color), tint(face, edge), tint(glass, '#07080a'), tint(knob, edge), ...hands.map((h) => tint(h, '#d9dce0'))]);
  const center = wrist.clone().addScaledVector(axis, at).addScaledVector(out, (a0 + a1) / 2).addScaledVector(fwd, (b0 + b1) / 2);
  g.applyMatrix4(new Matrix4().makeBasis(out, axis, new Vector3().crossVectors(out, axis)).setPosition(center.sub(wrist)));
  return g;
}

/** 項鍊：貼著脖子和衣服的外面繞一圈，前面有墜子（掛在 chest 上） */
export function necklace(assets, color) {
  const chest = world(assets, 'chest');
  const skin = [...points(assets, 'head'), ...points(assets, 'teeInner')].filter((p) => p.y > 1.33 && p.y < 1.53);
  const N = 40;
  const loop = Array.from({ length: N }, (_, i) => {
    const a = (i / N) * Math.PI * 2; // 0 = 正前面
    const f = (1 + Math.cos(a)) / 2;
    const y = 1.505 - 0.105 * f ** 1.4;
    let r = 0.05;
    for (const p of skin) {
      if (Math.abs(p.y - y) > 0.011) continue;
      const q = Math.atan2(p.x, -(p.z - 0.012));
      if (Math.abs(Math.atan2(Math.sin(q - a), Math.cos(q - a))) < 0.14) r = Math.max(r, Math.min(0.15, Math.hypot(p.x, p.z - 0.012)));
    }
    return { a, y, r };
  });
  const list = loop.map(({ a, y }, i) => {
    const r = (loop[(i + N - 1) % N].r + loop[i].r * 2 + loop[(i + 1) % N].r) / 4 + 0.0025;
    return new Vector3(Math.sin(a) * r, y, 0.012 - Math.cos(a) * r).sub(chest);
  });
  const chain = new TubeGeometry(new CatmullRomCurve3(list, true), 140, 0.0016, 5, true);
  const drop = new SphereGeometry(0.0078, 12, 8).scale(1, 1.4, 0.5).translate(list[0].x, list[0].y - 0.011, list[0].z - 0.004);
  return mergeGeometries([tint(chain, color), tint(drop, color)]);
}

/** 右手無名指的戒指（掛在 ring1R 上：手指沿著 -Y） */
export function ring(assets, color) {
  const next = assets.bones.find((b) => b.name === 'ring2R');
  const dir = new Vector3().fromArray(next.position).normalize();
  return tint(new TorusGeometry(0.0102, 0.0017, 6, 20).rotateX(Math.PI / 2).applyQuaternion(new Quaternion().setFromUnitVectors(new Vector3(0, -1, 0), dir)).translate(dir.x * 0.018, dir.y * 0.018, dir.z * 0.018), color);
}
