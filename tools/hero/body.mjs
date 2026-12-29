import { Q, V, applyTarget, clamp, filter, lerp, readObj, readWeights, ss } from './lib.mjs';

/**
 * [主角模型] 人體：把 MakeHuman 的基礎網格捏成年輕東亞男性，換成遊戲的座標（公尺、面向 -Z、左手在 -X），
 * 手臂放下來當作綁定姿勢，算出遊戲用的骨架。
 */
export const HEIGHT = 1.775; // 光腳的身高
export const SOLE = 0.024; // 鞋底的厚度（整個人墊高）
export const HIP_HEIGHT = 0.92; // 骨盆關節的高度，和 CharacterModel 一樣

const both = (dir, name, k) => [[`${dir}/l-${name}`, k], [`${dir}/r-${name}`, k]];
const TARGETS = [
  ['macrodetails/universal-male-young-averagemuscle-averageweight', 0.75],
  ['macrodetails/universal-male-young-maxmuscle-averageweight', 0.25],
  ['macrodetails/asian-male-young', 0.72],
  ['macrodetails/caucasian-male-young', 0.28],
  ['macrodetails/proportions/male-young-averagemuscle-averageweight-idealproportions', 0.45],
  // 臉：窄一點的下巴、挺的鼻樑、清楚的下顎線
  ['head/head-oval', 0.35],
  ['head/head-invertedtriangular', 0.3],
  ['head/head-fat-decr', 0.35],
  ['chin/chin-width-decr', 0.25],
  ['chin/chin-prominent-incr', 0.2],
  ['nose/nose-width1-decr', 0.35],
  ['nose/nose-width3-decr', 0.4],
  ['nose/nose-point-width-decr', 0.35],
  ['nose/nose-greek-incr', 0.2],
  ['nose/nose-scale-horiz-decr', 0.2],
  ['nose/nose-point-up', 0.12],
  ['mouth/mouth-lowerlip-volume-decr', 0.55],
  ['mouth/mouth-upperlip-volume-decr', 0.35],
  ['mouth/mouth-lowerlip-height-decr', 0.35],
  ['mouth/mouth-scale-horiz-incr', 0.1],
  ['chin/chin-height-decr', 0.35],
  ['chin/chin-jaw-drop-decr', 0.3],
  ['chin/chin-bones-incr', 0.35],
  ['head/head-scale-horiz-decr', 0.12],
  ['neck/neck-scale-horiz-incr', 0.25],
  ...both('eyes', 'eye-height2-incr', 0.22),
  ...both('eyes', 'eye-scale-incr', 0.4),
  ...both('eyes', 'eye-corner2-up', 0.15),
  ...both('eyes', 'eye-epicanthus-out', 0.25),
  ...both('cheek', 'cheek-volume-decr', 0.3),
  ...both('cheek', 'cheek-bones-incr', 0.2),
  ...both('ears', 'ear-wing-decr', 0.4),
];

/** MakeHuman 的骨頭 → 遊戲的骨頭 */
function boneMap(name) {
  const m = name.match(/^(.*)\.([LR])$/);
  const base = m ? m[1] : name;
  const s = m ? m[2] : '';
  const f = base.match(/^finger(\d)-(\d)$/);
  if (f) return [[`${['thumb', 'index', 'middle', 'ring', 'pinky'][f[1] - 1]}${f[2]}${s}`, 1]];
  if (/^toe/.test(base)) return [[`toe${s}`, 1]];
  const one = { root: 'body', pelvis: 'body', spine05: 'body', spine04: 'torso', spine03: 'torso', spine02: 'chest', spine01: 'chest', breast: 'chest', neck01: 'neck', neck02: 'neck', neck03: 'neck' }[base];
  if (one) return base === 'spine05' ? [['body', 0.6], ['torso', 0.4]] : base === 'spine03' ? [['torso', 0.6], ['chest', 0.4]] : [[one, 1]];
  const limb = { clavicle: 'clavicle', upperarm01: 'shoulder', upperarm02: 'shoulder', lowerarm01: 'elbow', lowerarm02: 'elbow', wrist: 'wrist', upperleg01: 'hip', upperleg02: 'hip', lowerleg01: 'knee', lowerleg02: 'knee', foot: 'ankle' }[base];
  if (limb) return [[limb + s, 1]];
  if (base === 'shoulder01') return [[`clavicle${s}`, 0.45], [`shoulder${s}`, 0.55]];
  if (/^metacarpal/.test(base)) return [[`wrist${s}`, 1]];
  return [['head', 1]];
}

export function buildBody(targets = TARGETS) {
  const obj = readObj();
  for (const [name, k] of targets) applyTarget(obj.pos, name, k);
  let lo = 1e9;
  let hi = -1e9;
  for (const i of obj.groups.body) {
    lo = Math.min(lo, obj.pos[i][1]);
    hi = Math.max(hi, obj.pos[i][1]);
  }
  const s = HEIGHT / (hi - lo);
  const toGame = (p) => [-p[0] * s, (p[1] - lo) * s + SOLE, -p[2] * s];
  const scaled = (d) => [-d[0] * s, d[1] * s, -d[2] * s];
  let pos = obj.pos.map(toGame);

  const joint = {};
  for (const g in obj.groups) if (g.startsWith('joint-')) {
    const list = [...obj.groups[g]];
    joint[g.slice(6)] = V.mul(list.reduce((a, i) => V.add(a, pos[i]), [0, 0, 0]), 1 / list.length);
  }

  // 權重
  const skin = pos.map(() => ({}));
  const raw = readWeights();
  for (const name in raw) for (const [bone, k] of boneMap(name)) for (const [i, w] of raw[name]) skin[i][bone] = (skin[i][bone] ?? 0) + w * k;
  for (const w of skin) {
    const sum = Object.values(w).reduce((a, b) => a + b, 0);
    if (sum > 0) for (const b in w) w[b] /= sum;
    else w.head = 1;
  }

  // ---- 骨架（MakeHuman 的姿勢）→ 手放下、腳併攏一點的綁定姿勢
  const j = (n) => joint[n];
  const chain = [];
  const bone = (name, parent, at) => chain.push({ name, parent, at });
  bone('body', null, [0, HIP_HEIGHT, 0]);
  bone('torso', 'body', [0, HIP_HEIGHT, 0]);
  bone('chest', 'torso', j('spine-2'));
  bone('neck', 'chest', V.mix(j('neck'), j('spine-1'), 0.25));
  bone('head', 'neck', j('head'));
  for (const [S, l] of [['L', 'l'], ['R', 'r']]) {
    bone(`clavicle${S}`, 'chest', j(`${l}-clavicle`));
    bone(`shoulder${S}`, `clavicle${S}`, j(`${l}-shoulder`));
    bone(`elbow${S}`, `shoulder${S}`, j(`${l}-elbow`));
    bone(`wrist${S}`, `elbow${S}`, j(`${l}-hand`));
    ['thumb', 'index', 'middle', 'ring', 'pinky'].forEach((f, i) => {
      for (let k = 1; k <= 3; k++) bone(`${f}${k}${S}`, k === 1 ? `wrist${S}` : `${f}${k - 1}${S}`, j(`${l}-finger-${i + 1}-${k}`));
    });
    bone(`hip${S}`, 'body', j(`${l}-upper-leg`));
    bone(`knee${S}`, `hip${S}`, j(`${l}-knee`));
    bone(`ankle${S}`, `knee${S}`, j(`${l}-ankle`));
    bone(`toe${S}`, `ankle${S}`, V.mix(j(`${l}-foot-1`), j(`${l}-ankle`), 0.12));
  }
  const at = Object.fromEntries(chain.map((b) => [b.name, b]));
  const turn = {}; // 每根骨頭在世界座標轉了多少
  for (const [S, side] of [['L', -1], ['R', 1]]) {
    const out = 0.2;
    const dirs = {
      shoulder: [at[`shoulder${S}`].at, at[`elbow${S}`].at, V.norm([side * Math.sin(out), -Math.cos(out), 0.03])],
      elbow: [at[`elbow${S}`].at, at[`wrist${S}`].at, V.norm([side * 0.1, -0.96, -0.25])],
      hip: [at[`hip${S}`].at, at[`knee${S}`].at, V.norm([side * 0.035, -1, -0.02])],
      knee: [at[`knee${S}`].at, at[`ankle${S}`].at, V.norm([side * 0.03, -1, 0.045])],
    };
    for (const k in dirs) {
      const [a, b, d] = dirs[k];
      turn[k + S] = Q.between(V.norm(V.sub(b, a)), d);
    }
    // 手腕：手掌朝大腿、稍微往前轉
    turn[`wrist${S}`] = turn[`elbow${S}`];
    turn[`ankle${S}`] = Q.id;
  }
  const newAt = {};
  for (const b of chain) {
    if (turn[b.name] === undefined) turn[b.name] = b.parent && /[LR]$/.test(b.name) && !/^(clavicle|hip)/.test(b.name) ? turn[b.parent] : Q.id;
    newAt[b.name] = b.parent ? V.add(newAt[b.parent], Q.rot(turn[b.parent], V.sub(b.at, at[b.parent].at))) : b.at;
  }
  const move = (p, w) => {
    let r = [0, 0, 0];
    for (const b in w) r = V.mad(r, V.add(newAt[b], Q.rot(turn[b], V.sub(p, at[b].at))), w[b]);
    return r;
  };
  pos = pos.map((p, i) => move(p, skin[i]));
  // 腳底貼回地面
  let sole = 1e9;
  for (const i of obj.groups.body) sole = Math.min(sole, pos[i][1]);
  const drop = SOLE - sole;
  for (const p of pos) p[1] += drop;
  for (const b in newAt) if (b !== 'body' && b !== 'torso') newAt[b][1] += drop;

  // ---- 骨頭的方向：四肢的 -Y 朝下一個關節，這樣「角度 0」就是直直垂下
  const DOWN = [0, -1, 0];
  const quat = {};
  for (const b of chain) quat[b.name] = Q.id;
  for (const S of ['L', 'R']) {
    const dir = (a, b) => V.norm(V.sub(newAt[b + S], newAt[a + S]));
    quat[`shoulder${S}`] = Q.between(DOWN, dir('shoulder', 'elbow'));
    const fore = dir('elbow', 'wrist');
    quat[`elbow${S}`] = Q.mul(Q.between(Q.rot(quat[`shoulder${S}`], DOWN), fore), quat[`shoulder${S}`]);
    quat[`wrist${S}`] = quat[`elbow${S}`];
    quat[`hip${S}`] = Q.between(DOWN, dir('hip', 'knee'));
    quat[`knee${S}`] = Q.mul(Q.between(Q.rot(quat[`hip${S}`], DOWN), dir('knee', 'ankle')), quat[`hip${S}`]);
    // 手指：-Z 是手心那一邊，繞 X 轉就是彎起來
    const side = S === 'L' ? -1 : 1;
    const across = V.sub(newAt[`index1${S}`], newAt[`pinky1${S}`]);
    const along = V.sub(newAt[`middle1${S}`], newAt[`wrist${S}`]);
    const palm = V.mul(V.norm(V.cross(along, across)), side); // 手心朝的方向
    for (const f of ['thumb', 'index', 'middle', 'ring', 'pinky']) for (let k = 1; k <= 3; k++) {
      const name = `${f}${k}${S}`;
      const next = k < 3 ? newAt[`${f}${k + 1}${S}`] : V.add(newAt[name], V.sub(newAt[name], newAt[`${f}${k - 1}${S}`]));
      const y = V.norm(V.sub(newAt[name], next));
      const p = f === 'thumb' ? V.norm(V.add(palm, V.mul(V.norm(across), -0.9))) : palm;
      const z = V.norm(V.mul(V.mad(p, y, -V.dot(p, y)), -1));
      const x = V.cross(y, z);
      quat[name] = fromAxes(x, y, z);
    }
  }
  const bones = chain.map((b) => ({ name: b.name, parent: b.parent, pos: newAt[b.name], quat: quat[b.name] }));

  /** 某一組面 → 三角網格（UV 接縫分開） */
  const extract = (test) => {
    const m = { pos: [], uv: [], idx: [], skin: [], src: [] };
    const ids = new Map();
    for (const f of obj.faces) {
      if (!test(f)) continue;
      const c = f.v.map((v, k) => {
        const key = `${v}/${f.t[k]}`;
        if (!ids.has(key)) {
          ids.set(key, m.pos.length);
          m.pos.push([...pos[v]]);
          m.uv.push([...obj.uv[f.t[k]]]);
          m.skin.push(skin[v]);
          m.src.push(v);
        }
        return ids.get(key);
      });
      m.idx.push(c[0], c[1], c[2]);
      if (c.length > 3) m.idx.push(c[0], c[2], c[3]);
    }
    return m;
  };
  /** 臉部動作的位移（綁定姿勢的座標；頭沒有轉，所以直接換單位） */
  const morph = (names) => {
    const d = obj.pos.map(() => [0, 0, 0]);
    for (const [name, k] of names) applyTarget(d, name, k);
    return d.map(scaled);
  };
  const joints = Object.fromEntries(Object.entries(joint).map(([k, p]) => [k, [p[0], p[1] + drop, p[2]]]));
  return { obj, pos, skin, bones, extract, morph, joints, at: newAt };
}

function fromAxes(x, y, z) {
  const m = [x[0], y[0], z[0], x[1], y[1], z[1], x[2], y[2], z[2]];
  const t = m[0] + m[4] + m[8];
  let q;
  if (t > 0) {
    const s = Math.sqrt(t + 1) * 2;
    q = [(m[7] - m[5]) / s, (m[2] - m[6]) / s, (m[3] - m[1]) / s, s / 4];
  } else if (m[0] > m[4] && m[0] > m[8]) {
    const s = Math.sqrt(1 + m[0] - m[4] - m[8]) * 2;
    q = [s / 4, (m[1] + m[3]) / s, (m[2] + m[6]) / s, (m[7] - m[5]) / s];
  } else if (m[4] > m[8]) {
    const s = Math.sqrt(1 + m[4] - m[0] - m[8]) * 2;
    q = [(m[1] + m[3]) / s, s / 4, (m[5] + m[7]) / s, (m[2] - m[6]) / s];
  } else {
    const s = Math.sqrt(1 + m[8] - m[0] - m[4]) * 2;
    q = [(m[2] + m[6]) / s, (m[5] + m[7]) / s, s / 4, (m[3] - m[1]) / s];
  }
  return q;
}
