import { BoxGeometry, Color, CylinderGeometry, Group, InstancedMesh, Matrix4, MeshStandardMaterial, Quaternion, SphereGeometry, Vector3 } from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

/**
 * [畫面] 商圈的燈籠：每隔一段路，兩邊立細桿子、中間拉一條線掛一排紅色和米白色的燈籠。
 * 晚上會亮（亮度由日夜系統和窗戶一起調）。全部用實例化畫，每區只有幾次畫圖指令。
 * 掛在離路面 5.6 公尺以上，公車、卡車都過得去；高架道路下面和路口不掛。
 */
const STREETS = /^(市府路|松壽路|松智路|松高路|松仁路|忠孝東路五段|吳興街|虎林街|永吉路)$/;
const SPACING = 34;
const POLE = 6.9;
const SAG = 0.8;
const LANTERN_GAP = 2.1;
const REGION = 400;

export function buildLanterns(graph, { heightAt, footprints, roadArea, collision, low = null }) {
  const lanterns = [];
  const poles = [];
  const wires = [];
  for (const e of graph.edges) {
    if (e.raised || e.length < 60 || !STREETS.test(e.name ?? '')) continue;
    const reach = e.half + 0.75;
    const n = Math.floor((e.length - 36) / SPACING) + 1;
    const first = (e.length - (n - 1) * SPACING) / 2;
    for (let k = 0; k < n; k++) {
      const s = first + k * SPACING;
      if (e.crosswalks.some((c) => Math.abs(c.s - s) < 5)) continue;
      const p = e.line.at(s, { x: 0, z: 0, tx: 1, tz: 0 });
      const nx = -p.tz;
      const nz = p.tx;
      const ends = [-1, 1].map((side) => ({ x: p.x + nx * reach * side, z: p.z + nz * reach * side }));
      // 桿子不能站在別條路上、房子裡
      if (ends.some((q) => footprints.blocked(q.x, q.z, 0.4) || roadArea.depth(q.x, q.z).depth > -0.3)) continue;
      if (low?.covers(p.x, p.z, 9, reach, 30)) continue;
      for (const q of ends) {
        q.y = heightAt(q.x, q.z);
        poles.push(q);
        collision.addBox(q.x - 0.1, q.y, q.z - 0.1, q.x + 0.1, q.y + POLE, q.z + 0.1, 'streetLight');
      }
      const [a, b] = ends;
      const span = reach * 2;
      const point = (t) => new Vector3(a.x + (b.x - a.x) * t, a.y + (b.y - a.y) * t + POLE - 0.1 - SAG * 4 * t * (1 - t), a.z + (b.z - a.z) * t);
      for (let i = 0; i < 6; i++) wires.push([point(i / 6), point((i + 1) / 6)]);
      const count = Math.max(3, Math.round((span - 1.6) / LANTERN_GAP));
      for (let i = 0; i < count; i++) lanterns.push({ ...pick(point((i + 0.5) / count)), warm: (i + k) % 3 === 0 });
    }
  }

  const group = new Group();
  group.name = 'StreetLanterns';
  // 頂點顏色：燈籠本體是白的（乘上每顆自己的顏色），上下兩個蓋子是黑的，不發光
  const paint = (g, c) => {
    const colors = new Float32Array(g.attributes.position.count * 3).fill(c);
    g.setAttribute('color', new (g.attributes.position.constructor)(colors, 3));
    return g;
  };
  const body = paint(new SphereGeometry(0.33, 12, 8).scale(1, 0.86, 1).translate(0, -0.42, 0), 1);
  const caps = [-0.14, -0.7].map((y) => paint(new CylinderGeometry(0.15, 0.15, 0.07, 10).translate(0, y, 0), 0.04));
  const lanternGeometry = mergeGeometries([body, ...caps]);
  const material = new MeshStandardMaterial({ color: '#ffffff', emissive: '#ffffff', emissiveIntensity: 0, roughness: 0.7, vertexColors: true });
  material.userData.glow = 1.7; // 比窗戶亮
  material.onBeforeCompile = (shader) => {
    shader.fragmentShader = shader.fragmentShader.replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\n  totalEmissiveRadiance *= vColor.rgb;');
  };
  material.customProgramCacheKey = () => 'lantern';
  const steel = new MeshStandardMaterial({ color: '#2b2d31', roughness: 0.6, metalness: 0.5 });
  const poleGeometry = new CylinderGeometry(0.05, 0.075, POLE, 6).translate(0, POLE / 2, 0);
  const wireGeometry = new BoxGeometry(0.025, 0.025, 1);

  const matrix = new Matrix4();
  const turn = new Quaternion();
  const one = new Vector3(1, 1, 1);
  const forward = new Vector3(0, 0, 1);
  const red = new Color('#ff2a12');
  const cream = new Color('#ffc987');
  const add = (list, geometry, mat, place, shadow) => {
    for (const [key, items] of byRegion(list)) {
      const mesh = new InstancedMesh(geometry, mat, items.length);
      mesh.name = `Lanterns ${key}`;
      items.forEach((item, i) => place(mesh, item, i));
      mesh.castShadow = shadow;
      mesh.receiveShadow = true;
      mesh.computeBoundingSphere();
      group.add(mesh);
    }
  };
  add(lanterns, lanternGeometry, material, (mesh, o, i) => {
    mesh.setMatrixAt(i, matrix.makeTranslation(o.x, o.y, o.z));
    mesh.setColorAt(i, o.warm ? cream : red);
  }, true);
  add(poles, poleGeometry, steel, (mesh, o, i) => mesh.setMatrixAt(i, matrix.makeTranslation(o.x, o.y, o.z)), true);
  const direction = new Vector3();
  add(wires.map(([a, b]) => ({ x: (a.x + b.x) / 2, z: (a.z + b.z) / 2, a, b })), wireGeometry, steel, (mesh, { a, b }, i) => {
    direction.subVectors(b, a);
    const length = direction.length();
    turn.setFromUnitVectors(forward, direction.normalize());
    mesh.setMatrixAt(i, matrix.compose(new Vector3().addVectors(a, b).multiplyScalar(0.5), turn, one.set(1, 1, length)));
    one.set(1, 1, 1);
  }, false);
  return { group, material, count: lanterns.length };
}

const pick = ({ x, y, z }) => ({ x, y, z });

function byRegion(list) {
  const map = new Map();
  for (const item of list) {
    const key = `${Math.floor(item.x / REGION)},${Math.floor(item.z / REGION)}`;
    if (!map.has(key)) map.set(key, []);
    map.get(key).push(item);
  }
  return map;
}
