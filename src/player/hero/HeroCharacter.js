import { Color, Group, Mesh, Quaternion, Skeleton, SkinnedMesh, Sphere, Vector3 } from 'three';
import { clamp, lerp } from '../../utils/math.js';
import { HAIR_IDS, HEAD_SIZE, NECK, bake, part } from '../Anatomy.js';
import { CharacterModel } from '../CharacterModel.js';
import { heroAssets, loadHero } from './HeroAssets.js';
import { clothMaterial, emblemMaterial, hairMaterial, plainMaterial, skinMaterial } from './HeroMaterials.js';
import { HeroMotion } from './HeroMotion.js';
import { necklace, ring, watch } from './HeroWear.js';

/**
 * [主角模型] 玩家角色：有骨架、有蒙皮的寫實人物（tools/hero 做的 public/models/hero.glb）。
 *
 * 繼承 CharacterModel：關節（body、torso、shoulder、elbow、hip、knee、head）是同一批物件，直接當成骨頭用，
 * 所以上下車、拿武器、拿手機、跳傘、游泳這些原本就會動關節的程式都不用改；另外多了胸、頸、鎖骨、手腕、
 * 手指、腳踝、腳趾。模型還沒載好之前先顯示原本的角色，載好就換上去（ready）。
 */
const HERO = {
  top: 'hoodie', jacket: '#1b1c20', collar: '#e8e8ea', pants: '#1c1d21', shoes: '#f1f1ef', soles: '#f4f3ef',
  skin: '#e2b48d', hair: '#1d1512', hairStyle: 'short', cargo: true, emblem: true, backpack: null, watch: '#17181b',
};
const SKIN_BASE = new Color('#e2b48d');
const FINGERS = ['thumb', 'index', 'middle', 'ring', 'pinky'];
/** 每根手指三節各彎多少（放鬆的手）；握拳時乘上去 */
const SPREAD = { thumb: 0, index: -0.23, middle: -0.05, ring: 0.16, pinky: 0.36 }; // 手指併攏（原始模型是張開的）
const CURL = { thumb: [0.12, 0.25, 0.3], index: [0.55, 0.85, 0.5], middle: [0.65, 0.95, 0.55], ring: [0.75, 1.0, 0.6], pinky: [0.85, 1.0, 0.6] };
const _c = new Color();
const _q = new Quaternion();
const X = new Vector3(1, 0, 0);
const Z = new Vector3(0, 0, 1);

export class HeroCharacter extends CharacterModel {
  constructor({ colors = null } = {}) {
    super({ colors: { ...HERO, ...(colors ?? {}) } });
    this._look = colors;
    this.hipHeight = 0.92;
    this.motion = null;
    this.breath = 0;
    this._blinkAmount = 0;
    const done = heroAssets();
    if (done) this._install(done);
    this.ready = done ? Promise.resolve(true) : loadHero().then((assets) => {
      if (assets && !this._gone) this._install(assets);
      return Boolean(assets);
    });
  }

  // ---------- 換上模型 ----------

  _install(assets) {
    this.assets = assets;
    for (const { mesh } of this._parts) mesh.visible = false; // 原本一塊一塊的零件收起來
    const at = Object.fromEntries(assets.bones.map((b) => [b.name, b]));
    const nodes = {
      body: this.body, torso: this.torso, head: this.head,
      shoulderL: this.leftArm.shoulder, elbowL: this.leftArm.elbow, shoulderR: this.rightArm.shoulder, elbowR: this.rightArm.elbow,
      hipL: this.leftLeg.hip, kneeL: this.leftLeg.knee, hipR: this.rightLeg.hip, kneeR: this.rightLeg.knee,
    };
    this._rest = {};
    for (const b of assets.bones) {
      const node = (nodes[b.name] ??= new Group());
      if (!node.name) node.name = b.name;
      if (b.parent) nodes[b.parent].add(node);
      node.position.fromArray(b.position);
      if (/^(thumb|index|middle|ring|pinky)/.test(b.name)) {
        node.quaternion.fromArray(b.quaternion);
        const [, finger, joint, S] = b.name.match(/^([a-z]+)(\d)([LR])$/);
        if (joint === '1') node.quaternion.multiply(_q.setFromAxisAngle(Z, SPREAD[finger] * (S === 'L' ? 1 : -1)));
        this._rest[b.name] = node.quaternion.clone();
      }
    }
    // 腿：角度 0 時剛好垂直站在地上
    const len = (name) => Math.hypot(...at[name].position);
    this.thigh = len('kneeL');
    this.shin = len('ankleL');
    this.ankleHeight = at.ankleL.world[1];
    for (const S of ['L', 'R']) {
      nodes[`knee${S}`].position.set(0, -this.thigh, 0);
      nodes[`ankle${S}`].position.set(0, -this.shin, 0);
      nodes[`elbow${S}`].position.set(0, -len(`elbow${S}`), 0);
      nodes[`wrist${S}`].position.set(0, -len(`wrist${S}`), 0);
      nodes[`hip${S}`].position.y = this.thigh + this.shin + this.ankleHeight - this.hipHeight + 0.001;
    }
    this.nodes = nodes;
    this.chest = nodes.chest;
    this.neck = nodes.neck;
    for (const [arm, S] of [[this.leftArm, 'L'], [this.rightArm, 'R']]) {
      arm.clavicle = nodes[`clavicle${S}`];
      arm.wrist = nodes[`wrist${S}`];
      // 手上拿的東西（手機、武器、雨傘）原本以手肘為準、手掌在 -0.3：移到真正的手掌
      arm.grip = new Group();
      arm.grip.name = `Grip${S}`;
      arm.grip.position.set(S === 'L' ? 0.012 : -0.012, 0.3 - 0.078, -0.012);
      arm.wrist.add(arm.grip);
      const parts = new Set(this._parts.map((p) => p.mesh));
      for (const o of [...arm.elbow.children]) if (o !== arm.wrist && !parts.has(o)) arm.grip.add(o); // 已經拿在手上的東西
    }
    for (const [leg, S] of [[this.leftLeg, 'L'], [this.rightLeg, 'R']]) {
      leg.ankle = nodes[`ankle${S}`];
      leg.toe = nodes[`toe${S}`];
    }
    // 肩膀收一點、頭大一點點，比例比較好看
    for (const [n, k] of [['shoulderL', 1], ['shoulderR', -1]]) nodes[n].position.x += 0.012 * k;
    this.head.scale.setScalar(1.05);
    // 原本頭的座標系（安全帽、耳機、其他髮型）對到新的頭：眼睛的高度、頭的大小
    this.headInner.scale.setScalar(1.0);
    this.headInner.position.set(-NECK[0], assets.eye[1] - at.head.world[1] - 0.763 + 0.004, 0.02 - NECK[2]);

    const skeleton = new Skeleton(assets.bones.map((b) => nodes[b.name]), assets.inverses);
    this.skeleton = skeleton;
    const M = (this._mats = {
      head: skinMaterial({ map: assets.parts.head.map }),
      skin: skinMaterial({ vertexColors: true }),
      eyes: plainMaterial({ vertexColors: true, roughness: 0.12 }),
      lashes: plainMaterial({ color: '#0d0a09', roughness: 0.9, side: 2 }),
      hair: hairMaterial(),
      jacket: clothMaterial({ roughness: 0.88 }),
      rib: clothMaterial({ roughness: 0.92, rib: true }),
      pants: clothMaterial({ roughness: 0.9, weave: 300 }),
      tee: clothMaterial({ roughness: 0.94, weave: 520, depth: 0.00007 }),
      cord: plainMaterial({ color: '#24262b', roughness: 0.85 }),
      metal: plainMaterial({ color: '#4a4d53', roughness: 0.4, metalness: 0.8 }),
      emblem: emblemMaterial(),
      shoe: clothMaterial({ roughness: 0.62, weave: 420, depth: 0.00005 }),
      panel: clothMaterial({ roughness: 0.7, weave: 420, depth: 0.00005 }),
      sole: plainMaterial({ roughness: 0.6 }),
    });
    for (const m of Object.values(M)) if (m.userData.bindScale) m.userData.bindScale.value = assets.scale;
    const use = {
      head: 'head', hands: 'skin', arms: 'skin', eyes: 'eyes', lashes: 'lashes', hair: 'hair', tee: 'tee', teeInner: 'tee', jacket: 'jacket', hood: 'jacket', collar: 'jacket', rib: 'rib', cord: 'cord', zip: 'metal',
      emblem: 'emblem', pants: 'pants', cargo: 'pants', snaps: 'metal', shoe: 'shoe', shoePanel: 'panel', sole: 'sole',
    };
    this.skins = {};
    for (const name in use) {
      const mesh = new SkinnedMesh(assets.parts[name].geometry, M[use[name]]);
      mesh.name = `Hero_${name}`;
      mesh.castShadow = !['eyes', 'lashes', 'cord', 'zip', 'emblem', 'snaps', 'teeInner'].includes(name);
      mesh.receiveShadow = !['eyes', 'lashes'].includes(name);
      mesh.boundingSphere = new Sphere(new Vector3(0, 0.95, 0), 1.7); // 固定的範圍，不用每次照骨頭重算
      mesh.bind(skeleton, this.root.matrixWorld);
      this.root.add(mesh);
      this.skins[name] = mesh;
    }
    this._extras = [];
    this.motion = new HeroMotion(this);
    this._dress(this._look);
    if (this._sitting) this._poseSitting();
    else this._pose();
  }

  // ---------- 穿著 ----------

  setColors(colors = null) {
    this._look = colors;
    super.setColors({ ...HERO, ...(colors ?? {}) });
    if (this.motion) this._dress(colors);
  }

  /** 依照衣櫃、髮廊、我的東西的設定換上衣服（零件是同一組模型，換顏色和款式） */
  _dress(look) {
    const base = look?.top || look?.jacket ? { ...HERO, collar: '#e8e8ea', cargo: false, emblem: false, watch: null } : HERO;
    const C = { ...base, ...(look ?? {}) };
    const { skins: S, _mats: M } = this;
    const wear = C.wear ?? {};
    const tee = C.sleeves === 'short' || ['tee', 'print', 'polo', 'stripe'].includes(C.top);
    const hood = C.top === 'hoodie';
    const show = (names, on) => names.forEach((n) => (S[n].visible = on));
    show(['jacket', 'teeInner'], !tee);
    show(['tee', 'arms'], tee);
    show(['hood', 'cord'], !tee && hood);
    show(['collar'], !tee && !hood);
    show(['rib'], !tee);
    show(['zip'], !tee && !['suit', 'shirt', 'plaid'].includes(C.top));
    show(['emblem'], !tee && Boolean(C.emblem));
    show(['cargo', 'snaps'], Boolean(C.cargo));
    M.jacket.color.set(C.jacket);
    M.rib.color.set(['suit', 'shirt', 'plaid'].includes(C.top) || hood || !look?.collar ? C.jacket : C.collar);
    M.rib.color.lerp(_c.set(C.jacket), 0.25);
    M.jacket.userData.plaidOn.value = C.top === 'plaid' ? 1 : 0;
    if (C.top === 'plaid') M.jacket.userData.plaid.value.set(C.collar);
    M.tee.color.set(tee ? C.jacket : C.top === 'suit' ? C.collar : '#cdcdcf');
    M.pants.color.set(C.pants);
    M.shoe.color.set(C.shoes);
    M.panel.color.set(C.shoes).lerp(_c.set(luma(M.shoe.color) > 0.3 ? '#6d7076' : '#b9bcc2'), 0.5);
    M.sole.color.set(C.soles ?? HERO.soles);
    M.cord.color.set(luma(M.jacket.color) < 0.05 ? '#33353b' : '#e4e2dc');
    // 膚色：貼圖是「自然」膚色，其他膚色用比例調
    _c.set(C.skin);
    for (const m of [M.head, M.skin]) m.color.setRGB((_c.r / SKIN_BASE.r) * 0.76, (_c.g / SKIN_BASE.g) * 0.69, (_c.b / SKIN_BASE.b) * 0.64); // 遊戲裡的天光很亮，壓一點才不會死白
    M.hair.color.set(C.hair);
    M.hair.color.multiplyScalar(1.5 + 3 * Math.min(0.5, luma(M.hair.color))); // 淺色頭髮：髮束的陰影會壓暗，多補一點

    // 臉型
    const dict = S.head.morphTargetDictionary;
    for (const name in dict) if (name !== 'blink') S.head.morphTargetInfluences[dict[name]] = name === C.faceId ? 1 : 0;

    // 髮型：預設是新的碎髮，其他髮型沿用美髮店原本的
    for (const e of this._extras) {
      e.removeFromParent();
      e.geometry.dispose();
    }
    this._extras = [];
    const modern = !C.hairStyle || C.hairStyle === 'short' || !HAIR_IDS.includes(C.hairStyle);
    S.hair.visible = modern;
    const attach = (geometry, parent, set = null) => {
      const m = new Mesh(geometry, this._material);
      m.castShadow = true;
      m.receiveShadow = true;
      set?.(m);
      parent.add(m);
      this._extras.push(m);
      return m;
    };
    const head = { scale: [HEAD_SIZE * 0.985, HEAD_SIZE * 1.04, HEAD_SIZE * 1.12], pivot: [0, 0.763, 0.0] };
    if (!modern) attach(bake(part(`hair:${C.hairStyle}`), C.hair, C.hair, head), this.headInner);
    for (const n of ['headphones', 'earrings']) if (wear[n]) attach(bake(part(`wear:${n}`), wear[n], wear[n], head), this.headInner);
    if (C.backpack) attach(bake(part('backpack'), C.backpack, C.backpack), this.torso, (m) => m.position.set(0, 0.0, tee ? 0.012 : 0.045));
    if (wear.necklace) attach(necklace(this.assets, wear.necklace), this.chest);
    if (wear.watch ?? C.watch) attach(watch(this.assets, wear.watch ?? C.watch), this.leftArm.wrist);
    if (wear.ring) attach(ring(this.assets, wear.ring), this.nodes.ring1R);
    this.root.updateMatrixWorld(true);
  }

  /** NPC 用的身材比例不套在主角的骨架上 */
  _applyShape(colors) {
    if (!this.motion) return super._applyShape(colors);
    this._umbrellaColor = colors?.wear?.umbrella ?? null;
    if (this._umbrella) this._umbrella.visible = false;
    return undefined;
  }

  // ---------- 動作 ----------

  /** 手指彎曲：0 張開、0.3 放鬆、1 握拳 */
  curl(side, amount, fist = 0) {
    const S = side < 0 ? 'L' : 'R';
    for (const f of FINGERS) for (let k = 0; k < 3; k++) {
      const name = `${f}${k + 1}${S}`;
      const a = CURL[f][k] * amount * (f === 'thumb' ? 1 + fist * 0.6 : 1 + fist * 0.45);
      this.nodes[name].quaternion.copy(this._rest[name]).multiply(_q.setFromAxisAngle(X, -a));
    }
  }

  _live(dt, moving) {
    super._live(dt, moving);
    if (!this.motion) return;
    this._lids.visible = false;
    this.head.rotation.y *= 0.8;
    this.neck.rotation.set(0, 0, 0);
    const t = this._blink; // 0.16 秒的眨眼：閉上、張開
    this.skins.head.morphTargetInfluences[this.skins.head.morphTargetDictionary.blink] = t < 0.16 ? Math.sin((t / 0.16) * Math.PI) : 0;
    this.skins.lashes.visible = true;
  }

  update(dt, player) {
    if (!this.motion) return super.update(dt, player);
    const steps = this.steps;
    this._dt = dt;
    // 角色轉向在 super.update 裡算；步伐由 HeroMotion 決定
    this._player = player;
    this._fresh = true;
    super.update(dt, player);
    if (!player.swim?.active) this.steps = steps + this._newSteps;
    this._player = null;
    return undefined;
  }

  _pose() {
    const m = this.motion;
    if (!m) return super._pose();
    this._newSteps = 0;
    if (this._fresh) {
      this._fresh = false;
      this._newSteps = m.update(this._dt, this._player, this._facing);
    } else {
      // 站著不動的人（室內、選單）：只有呼吸
      m.time = this._time;
      m.speed = m.moving = m.air = m.turn = m.step = m.land = m.lean = 0;
    }
    m.pose();
    this._poseHands();
    if (this._swim > 0) {
      this._poseSwim();
      this._secondary(this._swim);
    }
    return undefined;
  }

  /** 拿手機、手電筒、雨傘：蓋過走路的擺手 */
  _poseHands() {
    const air = this._air;
    const R = this.rightArm;
    const L = this.leftArm;
    const hold = this._phoneHold * (1 - air);
    const blend = (arm, k, x, z, e, grip) => {
      if (k <= 0.001) return;
      const s = arm.shoulder.rotation;
      s.set(lerp(s.x, x, k), lerp(s.y, 0, k), lerp(s.z, z, k));
      arm.elbow.rotation.x = lerp(arm.elbow.rotation.x, e, k);
      if (k > 0.3) this.curl(arm === L ? -1 : 1, grip);
    };
    blend(R, hold, 0.42, -0.1, 1.95, 0.6);
    blend(R, this._torchHold * (1 - air) * (1 - hold), 1.15, 0.12, 0.55, 0.7);
    const umbrella = (this._umbrellaHold ?? 0) * (1 - air) * (1 - this._swim);
    blend(L, umbrella, 0.25, 0.12, 2.1, 1.1);
    if (this._umbrella?.visible) {
      // 傘柄保持直立（往內斜一點）
      this.root.updateWorldMatrix(true, false);
      this.leftArm.grip.updateWorldMatrix(true, false);
      this.leftArm.grip.getWorldQuaternion(_q).invert();
      this._umbrella.quaternion.copy(_q).multiply(this.root.getWorldQuaternion(new Quaternion())).multiply(new Quaternion().setFromAxisAngle(X, 0.18));
    }
  }

  /** 拿武器：上半身不要跟著步伐扭轉，右手握緊 */
  steady(k) {
    if (!this.motion) return super.steady();
    const { body, torso, chest } = this;
    torso.rotation.y = lerp(torso.rotation.y, -body.rotation.y, k);
    torso.rotation.z = lerp(torso.rotation.z, -body.rotation.z, k);
    chest.rotation.y *= 1 - k;
    chest.rotation.z *= 1 - k;
    this.rightArm.clavicle.rotation.set(0, 0, 0);
    this.rightArm.wrist.rotation.set(0, 0, 0);
    this.curl(1, 0.95, 0.4);
    if (k > 0.5) {
      this.leftArm.clavicle.rotation.set(0, 0, 0);
      this.curl(-1, 0.75);
    }
    return body.rotation.x + torso.rotation.x + chest.rotation.x;
  }

  _poseSitting() {
    super._poseSitting();
    if (this.motion) this.settle();
  }

  /**
   * 別的程式（上下車、跳傘、舉手投降…）直接設定主要關節之後呼叫：把多出來的關節擺到合理的位置。
   * p：姿勢（Poses.js），可以不給
   */
  settle(p = null) {
    if (!this.motion) return;
    this.body.position.x = 0;
    this.body.position.z = 0;
    this.body.rotation.set(0, 0, 0);
    this._secondary(1, p);
  }

  _secondary(k, p = null) {
    const zero = (o) => o.rotation.set(o.rotation.x * (1 - k), o.rotation.y * (1 - k), o.rotation.z * (1 - k));
    for (const o of [this.chest, this.neck, this.leftArm.clavicle, this.rightArm.clavicle, this.leftArm.wrist, this.rightArm.wrist]) zero(o);
    const lean = this.torso.rotation.x;
    this.neck.rotation.x = lerp(this.neck.rotation.x, clamp(-lean * 0.45, -0.3, 0.3), k);
    for (const [arm, side] of [[this.leftArm, -1], [this.rightArm, 1]]) {
      const up = arm.shoulder.rotation.x;
      arm.clavicle.rotation.z = side * 0.16 * clamp((up - 1.2) / 1.2, 0, 1) * k; // 手舉高時肩膀跟著抬
      this.curl(side, p && p.armL > 0.9 && p.armL < 1.2 && p.y < 0.55 ? 1.05 : 0.35); // 握方向盤、龍頭
    }
    for (const leg of [this.leftLeg, this.rightLeg]) {
      // 腳掌盡量和地面平行
      const flat = -(leg.hip.rotation.x + leg.knee.rotation.x);
      leg.ankle.rotation.set(lerp(leg.ankle.rotation.x, this._swim > 0 ? -0.6 * this._crawl : clamp(flat, -0.55, 0.5), k), 0, 0);
      leg.toe.rotation.set(0, 0, 0);
    }
  }

  dispose() {
    this._gone = true;
    super.dispose();
    for (const e of this._extras ?? []) e.geometry.dispose();
    for (const m of Object.values(this._mats ?? {})) m.dispose();
    this.skeleton?.dispose();
  }
}

const luma = (c) => c.r * 0.2126 + c.g * 0.7152 + c.b * 0.0722;
