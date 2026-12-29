import { BatchedMesh, Mesh } from 'three';

/**
 * [畫面] 把不會動、同材質的網格合成一個 BatchedMesh：原本一塊一個畫圖指令，合併後一種材質一個。
 * 每一塊還是各自判斷在不在畫面裡、要不要畫（遠的小東西由 DetailCuller 藏起來）。
 *
 * 只合併名字符合 names 的群組裡面的一般網格；culler 裡登記的物件會改成控制合併後的那一塊。
 */
const MIN_COUNT = 3;

export function batchStatic(root, { names, skip = null, culler = null }) {
  root.updateMatrixWorld(true);
  // 先記下每個網格屬於哪個「遠處隱藏」的項目
  for (const { object } of culler?.items ?? []) object.traverse((o) => (o.userData.cullOwner = object));
  const sets = new Map();
  const visit = (object, group) => {
    if (skip?.test(object.name)) return;
    for (const child of object.children) visit(child, group);
    if (!canBatch(object)) return;
    const g = object.geometry;
    const shape = Object.entries(g.attributes).map(([name, a]) => `${name}${a.itemSize}${a.array.constructor.name}${a.normalized}`).sort().join();
    // 名字保留原本的群組（水面倒影用 Roads、Doors… 判斷哪些不用畫）
    const prefix = `${group} ${object.name.split(' ')[0]}`;
    const key = [prefix, object.material.uuid, object.castShadow, object.receiveShadow, object.renderOrder, shape].join('|');
    if (!sets.has(key)) sets.set(key, { prefix, list: [] });
    sets.get(key).list.push(object);
  };
  for (const child of root.children) if (names.test(child.name)) visit(child, child.name);

  const moved = new Map(); // 原本的網格 → { batch, id }
  let before = 0;
  let after = 0;
  for (const { prefix, list } of sets.values()) {
    if (list.length < MIN_COUNT) continue;
    let vertices = 0;
    let indices = 0;
    for (const { geometry: g } of list) {
      vertices += g.attributes.position.count;
      indices += g.index.count;
    }
    const first = list[0];
    const batch = new BatchedMesh(list.length, vertices, indices, first.material);
    batch.name = `${prefix} batch`;
    batch.castShadow = first.castShadow;
    batch.receiveShadow = first.receiveShadow;
    batch.renderOrder = first.renderOrder;
    batch.sortObjects = false;
    batch.matrixAutoUpdate = false;
    for (const mesh of list) {
      const id = batch.addInstance(batch.addGeometry(mesh.geometry));
      batch.setMatrixAt(id, mesh.matrixWorld);
      if (!mesh.visible) batch.setVisibleAt(id, false);
      moved.set(mesh, { batch, id });
      mesh.removeFromParent();
      mesh.geometry.dispose();
    }
    batch.computeBoundingSphere(); // 順便把每一塊的範圍算好
    // 送到顯示卡以後，主記憶體裡的那一份就不用留（顯示卡重設時本來就要重新整理頁面）
    for (const attribute of [...Object.values(batch.geometry.attributes), batch.geometry.index]) attribute.onUpload(release);
    root.add(batch);
    before += list.length;
    after++;
  }

  // 遠處隱藏的規則：本來藏的是網格，現在藏合併後的那一塊
  for (const item of culler?.items ?? []) {
    const parts = [];
    if (moved.has(item.object)) parts.push(moved.get(item.object));
    for (const [mesh, part] of moved) if (mesh !== item.object && mesh.userData.cullOwner === item.object) parts.push(part);
    if (!parts.length) continue;
    const original = item.object;
    item.object = {
      set visible(on) {
        original.visible = on;
        for (const { batch, id } of parts) batch.setVisibleAt(id, on);
      },
    };
  }
  return { before, after };
}

function release() {
  this.array = new this.array.constructor(0);
}

function canBatch(o) {
  return (
    o.isMesh && !o.isInstancedMesh && !o.isBatchedMesh && !o.isSkinnedMesh && !o.children.length && o.name !== '' &&
    !Array.isArray(o.material) && !o.material.transparent && o.geometry.index !== null && !o.geometry.groups.length &&
    o.onBeforeRender === Mesh.prototype.onBeforeRender && !Object.keys(o.geometry.morphAttributes).length && o.matrixWorld.determinant() > 0
  );
}
