import {
  BufferGeometry,
  CanvasTexture,
  Color,
  ConeGeometry,
  CylinderGeometry,
  DoubleSide,
  Float32BufferAttribute,
  Group,
  IcosahedronGeometry,
  InstancedMesh,
  Matrix4,
  MeshStandardMaterial,
  Quaternion,
  SRGBColorSpace,
  Vector3,
} from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { createRandom } from '../../utils/random.js';

const UP = new Vector3(0, 1, 0);
const _position = new Vector3();
const _rotation = new Quaternion();
const _scale = new Vector3();
const _matrix = new Matrix4();
const _color = new Color();
const _origin = new Vector3(0, 3.6, 0);

let shared = null;

/** 所有樹共用的模型與材質（只建立一次；北台灣的街道 RegionStreets 也用同一個模型） */
export function getShared() {
  if (shared) return shared;

  const trunk = new CylinderGeometry(0.13, 0.2, 3.0, 6);
  trunk.translate(0, 1.0, 0); // 從地下 0.5 公尺開始，斜坡上也不會懸空

  // [畫面] 樹冠：一片一片的葉叢（貼圖鏤空），遠的山林用簡單的球
  const crownLow = solidUv(new IcosahedronGeometry(1.7, 1));
  crownLow.scale(1, 1.1, 1);
  crownLow.translate(0, 3.6, 0);
  const crownHigh = solidUv(new IcosahedronGeometry(1.15, 1));
  crownHigh.translate(0.55, 4.55, 0.25);

  const coneLow = solidUv(new ConeGeometry(1.9, 3.0, 7));
  coneLow.translate(0, 3.0, 0);
  const coneMid = solidUv(new ConeGeometry(1.45, 2.6, 7));
  coneMid.translate(0, 4.4, 0);
  const coneTop = solidUv(new ConeGeometry(0.95, 2.0, 7));
  coneTop.translate(0, 5.7, 0);

  shared = {
    trunk,
    foliage: {
      broadleaf: leafCrown(),
      simple: mergeGeometries([crownLow, crownHigh]),
      conifer: mergeGeometries([coneLow, coneMid, coneTop]),
    },
    trunkMaterial: new MeshStandardMaterial({ color: '#5b4636', roughness: 1 }),
    foliageMaterial: new MeshStandardMaterial({ color: '#ffffff', roughness: 0.75, map: leafTexture(), alphaTest: 0.4, side: DoubleSide }),
  };
  return shared;
}

/** 貼圖最下面一小條是不透明的：不要鏤空的模型都用那裡 */
function solidUv(geometry) {
  const uv = geometry.attributes.uv;
  for (let i = 0; i < uv.count; i++) uv.setXY(i, 0.5, 0.015);
  return geometry;
}

/** 樹冠：葉叢面片散在橢圓球裡，法線朝外（光影才會像一整團樹葉） */
function leafCrown() {
  const rand = createRandom(77);
  const position = [];
  const normal = [];
  const uv = [];
  const color = [];
  const index = [];
  const center = new Vector3();
  const right = new Vector3();
  const up = new Vector3();
  const n = new Vector3();
  const CARDS = 64;
  for (let k = 0; k < CARDS; k++) {
    const y = 1 - (2 * (k + 0.5)) / CARDS;
    const a = k * 2.39996;
    const r = Math.sqrt(1 - y * y);
    const deep = rand.range(0.5, 0.92);
    center.set(Math.cos(a) * r * 1.9 * deep, 4 + y * 1.75 * deep, Math.sin(a) * r * 1.9 * deep);
    right.set(rand.range(-1, 1), rand.range(-0.5, 0.5), rand.range(-1, 1)).normalize();
    up.set(rand.range(-1, 1), rand.range(-1, 1), rand.range(-1, 1)).cross(right).normalize();
    const size = rand.range(0.75, 1.1);
    const base = position.length / 3;
    for (const [u, v] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
      const p = center.clone().addScaledVector(right, u * size).addScaledVector(up, v * size);
      n.copy(p).sub(_origin).normalize();
      position.push(p.x, p.y, p.z);
      normal.push(n.x, n.y, n.z);
      uv.push((u + 1) / 2, 0.03 + ((v + 1) / 2) * 0.97);
    }
    index.push(base, base + 1, base + 2, base, base + 2, base + 3);
  }
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new Float32BufferAttribute(position, 3));
  geometry.setAttribute('normal', new Float32BufferAttribute(normal, 3));
  geometry.setAttribute('uv', new Float32BufferAttribute(uv, 2));
  geometry.setIndex(index);
  return geometry;
}

function leafTexture() {
  const size = 256;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = size;
  const ctx = canvas.getContext('2d');
  const rand = createRandom(31);
  ctx.fillStyle = 'rgba(150,150,150,0.004)';
  ctx.fillRect(0, 0, size, size);
  for (let i = 0; i < 260; i++) {
    const a = rand.range(0, Math.PI * 2);
    const r = Math.sqrt(rand.next()) * 104;
    const l = Math.round(rand.range(120, 250));
    ctx.save();
    ctx.translate(128 + Math.cos(a) * r, 122 + Math.sin(a) * r);
    ctx.rotate(rand.range(0, Math.PI * 2));
    ctx.fillStyle = `rgb(${l},${l},${Math.round(l * 0.86)})`;
    ctx.beginPath();
    ctx.ellipse(0, 0, 14, 6, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }
  ctx.fillStyle = '#d0d0c4';
  ctx.fillRect(0, size - 8, size, 8);
  const texture = new CanvasTexture(canvas);
  texture.colorSpace = SRGBColorSpace;
  texture.anisotropy = 4;
  return texture;
}

export function foliageColor(kind, rand) {
  if (kind === 'conifer') return _color.setHSL(rand.range(0.3, 0.38), rand.range(0.35, 0.5), rand.range(0.18, 0.26), SRGBColorSpace);
  return _color.setHSL(rand.range(0.23, 0.31), rand.range(0.3, 0.46), rand.range(0.27, 0.38), SRGBColorSpace);
}

/**
 * 用「實例化」（InstancedMesh）一次畫出大量的樹：
 * 一千棵樹也只需要少數幾次繪製呼叫。
 */
export function buildTrees(trees, { rand, collision = null, castShadow = true, name = 'Trees', simple = false }) {
  const { trunk, foliage, trunkMaterial, foliageMaterial } = getShared();
  const group = new Group();
  group.name = name;
  if (trees.length === 0) return group;

  const trunks = new InstancedMesh(trunk, trunkMaterial, trees.length);
  let trunkIndex = 0;

  for (const kind of ['broadleaf', 'conifer']) {
    const list = trees.filter((tree) => tree.kind === kind);
    if (list.length === 0) continue;
    const crowns = new InstancedMesh(foliage[simple && kind === 'broadleaf' ? 'simple' : kind], foliageMaterial, list.length);

    list.forEach((tree, i) => {
      _position.set(tree.x, tree.y, tree.z);
      _rotation.setFromAxisAngle(UP, tree.rotation);
      _scale.setScalar(tree.scale);
      _matrix.compose(_position, _rotation, _scale);
      crowns.setMatrixAt(i, _matrix);
      crowns.setColorAt(i, foliageColor(kind, rand));
      trunks.setMatrixAt(trunkIndex++, _matrix);

      if (collision) {
        const r = 0.3 * tree.scale;
        tree.box = collision.addBox(tree.x - r, tree.y, tree.z - r, tree.x + r, tree.y + 2.6 * tree.scale, tree.z + r, 'tree');
        tree.parts = [[crowns, i], [trunks, trunkIndex - 1]]; // [車流] 擋到車子的話要拿掉（removeProps.js）
      }
    });

    crowns.instanceMatrix.needsUpdate = true;
    crowns.instanceColor.needsUpdate = true;
    crowns.castShadow = castShadow;
    crowns.receiveShadow = true;
    crowns.computeBoundingSphere();
    group.add(crowns);
  }

  trunks.instanceMatrix.needsUpdate = true;
  trunks.castShadow = castShadow;
  trunks.receiveShadow = true;
  trunks.computeBoundingSphere();
  group.add(trunks);
  return group;
}
