import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';

/**
 * [主角模型] 載入 public/models/hero.glb（只載一次，所有玩家共用幾何體）。
 * 模型是 tools/hero/build.mjs 做出來的；換成美術做的模型也可以，只要零件和骨頭的名字一樣。
 */
const URL = `${import.meta.env.BASE_URL}models/hero.glb`;
let promise = null;
let assets = null;

/** 已經載好就直接拿；還沒好是 null */
export const heroAssets = () => assets;

export function loadHero() {
  promise ??= new GLTFLoader()
    .loadAsync(URL)
    .then((gltf) => {
      const parts = {};
      let skeleton = null;
      gltf.scene.updateMatrixWorld(true);
      gltf.scene.traverse((o) => {
        if (!o.isSkinnedMesh) return;
        skeleton ??= o.skeleton;
        parts[o.material.name] = { geometry: o.geometry, morphs: o.morphTargetDictionary ?? null };
        if (o.material.name === 'head') parts.head.map = o.material.map;
      });
      if (!skeleton || !parts.head) throw new Error('主角模型的內容不完整');
      const bones = skeleton.bones.map((b) => ({ name: b.name, parent: b.parent?.isBone ? b.parent.name : null, position: b.position.toArray(), quaternion: b.quaternion.toArray(), world: [b.matrixWorld.elements[12], b.matrixWorld.elements[13], b.matrixWorld.elements[14]] }));
      const e = skeleton.boneInverses[0].elements;
      const eye = gltf.scene.userData.eye ?? [-0.031, 1.685, -0.13];
      assets = { parts, bones, inverses: skeleton.boneInverses, scale: Math.hypot(e[0], e[1], e[2]), eye };
      return assets;
    })
    .catch((error) => {
      // 模型載不到（例如斷網）：繼續用原本的角色，遊戲照樣可以玩
      console.warn('[主角模型] 載入失敗，先用原本的角色', error);
      return null;
    });
  return promise;
}
