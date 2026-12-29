/**
 * [主角模型] 做出 public/models/hero.glb。
 *   node tools/hero/build.mjs            用暫存的衣服（out/），只重做頭、零件和輸出
 *   node tools/hero/build.mjs jacket …   重新模擬這幾件衣服（jacket、pants、tee）
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildBody } from './body.mjs';
import { tights } from './clothes.mjs';
import * as D from './details.mjs';
import { makeHead } from './head.mjs';
import { merge, normals, writeGlb } from './lib.mjs';
import { cloth } from './part.mjs';
import { makeShoes } from './shoes.mjs';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '../..');
const names = ['jacket', 'pants', 'tee'];
const redo = process.argv.slice(2);
const B = buildBody();
const body = tights(B, 1);
const [fresh, kept] = await Promise.all([cloth(names.filter((n) => redo.includes(n)), true), cloth(names.filter((n) => !redo.includes(n)))]);
const C = { ...fresh, ...kept };
const J = D.jacketDetails(B, C.jacket, body);
const P = D.pantsDetails(B, C.pants, body);
const S = makeShoes(B);
const H = makeHead(B);
D.outside(C.tee, C.pants, (p) => [0, p[1], 0.03], { use: (p) => p[1] < 1.03 });
const foot = (p) => { const a = B.bones.find((b) => b.name === (p[0] < 0 ? 'ankleL' : 'ankleR')).pos; return [a[0], p[1], a[2]]; };
for (const shoe of [S.shoe, S.lace]) D.outside(C.pants, shoe, foot, { use: (p) => p[1] < 0.17, margin: 0.004, most: 0.035 });
const rib = D.neckRib(C.tee);
const faces = Object.fromEntries(Object.entries({
  round: [['head/head-round', 0.7], ['head/head-fat-incr', 0.5]],
  oval: [['head/head-oval', 0.6], ['chin/chin-width-decr', 0.6]],
  square: [['head/head-square', 0.8], ['chin/chin-width-incr', 0.5]],
  long: [['head/head-rectangular', 0.6], ['chin/chin-height-incr', 0.6]],
  soft: [['head/head-age-decr', 0.35], ['nose/nose-scale-depth-decr', 0.3]],
}).map(([k, list]) => {
  const d = B.morph(list);
  return [k, H.src.map((i) => d[i])];
}));
const part = (name, mesh, morphs) => ({ name, material: name, mesh, morphs });
const parts = [
  part('head', H.head, { blink: H.blink, ...faces }), part('hands', H.hands), part('arms', H.arms), part('eyes', H.eyes), part('lashes', H.lashes), part('hair', H.hair),
  part('tee', merge([C.tee, rib])), part('teeInner', merge([D.innerTee(C.tee), rib])),
  part('jacket', merge([C.jacket, J.trim])), part('hood', J.hood), part('collar', D.foldCollar(C.jacket)), part('rib', J.rib), part('cord', J.cord), part('zip', J.metal), part('emblem', J.emblem),
  part('pants', C.pants), part('cargo', P.trim), part('snaps', P.metal),
  part('shoe', merge([S.shoe, S.lace])), part('shoePanel', S.panel), part('sole', S.sole),
];
for (const p of parts) p.mesh.nor ??= normals(p.mesh, p.name === 'sole');
const at = Object.fromEntries(B.bones.map((b) => [b.name, b.pos]));
const out = writeGlb(path.join(root, 'public/models/hero.glb'), { parts, bones: B.bones, images: { skin: H.texture }, materials: { head: { map: 'skin' } }, extras: { eye: B.joints['l-eye'] } });
console.log(`${(out.bytes / 1e6).toFixed(2)} MB`, out.triangles.reduce((a, t) => a + t[1], 0), '面', out.triangles.map((t) => t.join(' ')).join(', '));
console.log('eye', B.joints['l-eye'].map((v) => v.toFixed(3)).join(' '), 'ankle', at.ankleL.map((v) => v.toFixed(3)).join(' '));
