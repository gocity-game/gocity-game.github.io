import { Euler, Quaternion, Vector3 } from 'three';
import { clamp, damp, lerp, wrapAngle } from '../../utils/math.js';

/**
 * [主角模型] 主角的動作：站著、走、跑、衝刺、跳、落下、著地、轉向（上下車的姿勢在 vehicles/Boarding.js）。
 *
 * 腳用反向運動學（IK）：先算腳踩在哪裡，再回推髖關節和膝蓋的角度。踩在地上的那隻腳往後移的速度
 * 剛好等於前進的速度，所以不會滑步；站著、蹲下時腳也會留在原地。
 */
const { PI, sin, cos, max, min, abs } = Math;
const smooth = (a, b, t) => {
  const k = clamp((t - a) / (b - a), 0, 1);
  return k * k * (3 - 2 * k);
};
/** 照速度查表：[公尺/秒, 值, 值…] */
const table = (rows) => (v, out) => {
  let k = 0;
  while (k < rows.length - 2 && v > rows[k + 1][0]) k++;
  const t = clamp((v - rows[k][0]) / (rows[k + 1][0] - rows[k][0]), 0, 1);
  for (let i = 1; i < rows[0].length; i++) out[i - 1] = lerp(rows[k][i], rows[k + 1][i], t);
  return out;
};
//            速度  每秒幾個循環  踩地的比例  腳抬多高  骨盆降低  身體前傾  手擺動  手肘  骨盆起伏
const GAIT = table([
  [0.0, 0.75, 0.66, 0.05, 0.012, 0.0, 0.08, 0.2, 0.004],
  [1.5, 0.95, 0.61, 0.1, 0.03, 0.03, 0.34, 0.28, 0.014],
  [2.6, 1.22, 0.52, 0.16, 0.045, 0.06, 0.46, 0.6, 0.02],
  [4.5, 1.5, 0.345, 0.27, 0.062, 0.12, 0.58, 1.3, 0.032],
  [7.0, 1.78, 0.27, 0.36, 0.07, 0.2, 0.82, 1.5, 0.036],
  [9.5, 2.12, 0.225, 0.44, 0.078, 0.29, 1.02, 1.6, 0.034],
]);

const _v = new Vector3();
const _q = new Quaternion();
const _g = [];
const _e = new Euler();

export class HeroMotion {
  constructor(hero) {
    this.hero = hero;
    this.phase = 0; // 步伐循環 0～1（0 = 左腳剛踩地）
    this.speed = 0;
    this.moving = 0;
    this.air = 0;
    this.airTime = 0;
    this.fall = 0;
    this.land = 0; // 著地時身體往下沉（彈簧）
    this.landV = 0;
    this.hard = 0;
    this.turn = 0; // 轉彎時往內側傾
    this.lean = 0;
    this.yaw = 0;
    this.step = 0; // 站著轉身時踏步
    this.vy = 0;
    this.time = 0;
    this.state = 'Idle';
  }

  update(dt, player, facing) {
    const v = Math.hypot(player.velocity.x, player.velocity.z);
    this.time += dt;
    const before = this.speed;
    this.speed = damp(this.speed, v, 12, dt);
    this.moving = damp(this.moving, smooth(0.15, 0.9, v), 10, dt);
    const accel = dt > 0 ? (this.speed - before) / dt : 0;
    this.lean = damp(this.lean, clamp(accel * 0.012, -0.16, 0.16), 6, dt);

    // 轉向
    const yawRate = dt > 0 ? clamp(wrapAngle(facing - this.yaw) / dt, -9, 9) : 0;
    this.yaw = facing;
    this.turn = damp(this.turn, yawRate, 9, dt);
    this.step = damp(this.step, v < 0.4 && abs(this.turn) > 0.9 ? 1 : 0, 8, dt);

    // 空中、著地
    const ground = player.onGround;
    if (!ground) {
      this.airTime += dt;
      this.vy = player.velocity.y ?? 0;
    } else {
      if (this.airTime > 0.12) {
        const hit = clamp(-this.vy / 9, 0.25, 1.35);
        this.landV = -1.9 * hit;
        this.hard = hit;
      }
      this.airTime = 0;
      this.vy = 0;
    }
    this.air = damp(this.air, ground || this.airTime < 0.05 ? 0 : 1, ground ? 16 : 11, dt);
    this.fall = damp(this.fall, this.vy < -1.5 ? 1 : 0, 6, dt);
    const n = max(1, Math.ceil(dt * 120));
    for (let i = 0; i < n; i++) {
      this.landV += (-this.land * 190 - this.landV * 19) * (dt / n);
      this.land = clamp(this.land + this.landV * (dt / n), -0.3, 0.05);
    }

    const [rate] = GAIT(this.speed, _g);
    const wasL = this.phase;
    const pace = max(this.moving * rate, this.step * 1.15);
    this.phase = (this.phase + dt * pace) % 1;
    this.state = !ground && this.airTime >= 0.05 ? (this.vy > 0.5 ? 'Jump' : 'Fall') : this.land < -0.035 ? 'Landing' : v < 0.3 ? (this.step > 0.4 ? 'Turn' : 'Idle') : this.speed < 2.6 ? 'Walk' : this.speed < 7 ? 'Run' : 'Sprint';
    // 這一格有沒有哪一隻腳踩下去（腳步聲）
    let steps = 0;
    if (ground && this.moving > 0.35) for (const mark of [0, 0.5]) if (this.phase >= wasL ? wasL < mark && mark <= this.phase : mark > wasL || mark <= this.phase) steps++;
    return steps;
  }

  /** 腳在循環中的位置：z 往前（公尺）、y 抬高、pitch 腳尖往上為正、toe 腳趾彎 */
  _foot(phase, speed, g, out) {
    const [rate, duty, lift] = g;
    const reach = (speed * duty) / rate / 2; // 踩地的那一段，前後各多遠
    if (phase < duty) {
      const t = phase / duty;
      out.z = reach * (1 - 2 * t);
      const off = smooth(0.55, 1, t);
      const up = off * lerp(0.075, 0.1, smooth(2, 6, speed));
      out.y = up;
      out.pitch = lerp(lerp(0.3, 0.06, smooth(1.5, 5, speed)) * (1 - smooth(0, 0.22, t)), -0.75, off * 0.95) * smooth(0.2, 1.4, speed);
      out.toe = off * 0.55;
    } else {
      const t = (phase - duty) / (1 - duty);
      // 兩頭的速度和踩地時接得上：先繼續往後一點，再快速往前
      const s = t * t * (3 - 2 * t);
      const over = reach * 0.42 * smooth(1, 5, speed);
      out.z = lerp(-reach, reach, s) - over * sin(PI * min(1, t * 2.2)) * (t < 0.4545 ? 1 : 0) + over * 0.55 * sin(PI * clamp((t - 0.55) / 0.45, 0, 1));
      const base = lerp(0.075, 0.1, smooth(2, 6, speed)) * (1 - smooth(0, 0.7, t));
      out.y = base + lift * sin(PI * t ** lerp(0.95, 0.72, smooth(2, 8, speed))) ** 1.25;
      out.pitch = lerp(-0.75, lerp(0.3, 0.06, smooth(1.5, 5, speed)), smooth(0.12, 0.85, t)) * smooth(0.2, 1.4, speed) - 0.35 * smooth(3, 8, speed) * sin(PI * min(1, t * 1.5)) * (t < 0.667 ? 1 : 0);
      out.toe = 0.55 * (1 - smooth(0, 0.35, t));
    }
    return out;
  }

  pose() {
    const h = this.hero;
    const { time, moving, land, turn } = this;
    const speed = this.speed;
    const g = GAIT(speed, _g);
    const [, , , crouch, tilt, swing, elbow, bounce] = g;
    const idle = (1 - moving) * (1 - this.step);
    const run = smooth(2.2, 4, speed);
    const sprint = smooth(5.5, 9, speed);
    const air = this.air;
    const ph = this.phase * PI * 2;
    const breath = sin(time * 1.55);
    // 站著：重心慢慢在兩腳之間換
    const sway = (sin(time * 0.42) * 0.75 + sin(time * 0.23 + 1) * 0.45) * idle;

    // ---- 骨盆
    const legDown = -crouch * moving - 0.003 * idle * (1 + abs(sway)) - 0.02 * this.step;
    const wave = lerp(-cos(ph * 2 - 0.55), sin(ph * 2 - 1.1) * 1.0, run); // 走路：單腳站時最高；跑步：騰空時最高
    const crash = land * lerp(1, 0.55, moving);
    const { body, torso, chest, neck, head } = h;
    const drop = legDown + wave * bounce * moving + crash;
    body.position.set(sway * 0.02 + sin(ph - 0.7) * 0.014 * moving * (1 - run * 0.5), h.hipHeight + drop * (1 - air), 0);
    const roll = clamp(-turn * speed * 0.0065, -0.3, 0.3);
    const hipYaw = -cos(ph - 0.35) * lerp(0.1, 0.17, sprint) * moving;
    body.rotation.set(-0.03 * run * moving, hipYaw, sway * 0.022 + roll * 0.7 + sin(ph - 0.7) * lerp(0.035, 0.05, run) * moving);

    // ---- 上半身：往前傾、和骨盆反方向扭轉，頭保持看前面
    const pitch = -(tilt * moving + this.lean) + crash * 1.35 + breath * 0.006 * idle - air * lerp(0.1, -0.02, this.fall);
    const twist = -hipYaw * 1.6;
    torso.rotation.set(pitch, twist * 0.55 + clamp(turn * 0.03, -0.18, 0.18), -sway * 0.03 - roll * 0.25);
    chest.rotation.set(pitch * 0.25 + breath * 0.012 * lerp(1, 1.6, moving), twist * 0.75, -sway * 0.012);
    h.breath = 0.5 + 0.5 * breath;
    const look = clamp(turn * 0.045, -0.3, 0.3); // 轉彎時頭先看過去
    neck.rotation.set(-pitch * 0.6, -twist * 0.3 + look * 0.5, 0);
    head.rotation.x += -pitch * 0.5 - 0.02 * idle + crash * 0.4;
    head.rotation.y += -twist * 0.35 + look * 0.5;
    head.rotation.z = -roll * 0.5 + sway * 0.012;

    // ---- 手：和對側的腳一起往前
    const s = cos(ph);
    const armA = swing * moving;
    const free = idle * sin(time * 0.9 + 0.5) * 0.012;
    const arm = (part, side, k) => {
      const fwd = k * armA + lerp(0.02, 0.12, run) * moving - 0.02 * idle + free * side;
      const bend = lerp(0.2 + idle * 0.06, elbow, moving) + max(0, k) * 0.35 * moving - max(0, -k) * lerp(0.1, 0.35, sprint) * moving;
      let sx = fwd;
      let sz = side * (lerp(0.085, 0.09, run) + 0.05 * run * max(0, -k) * moving + breath * 0.008 * idle);
      let sy = side * lerp(0.0, -0.32, run * moving) * (0.4 + 0.6 * max(0, k)); // 跑步時手往身體中間擺
      let el = bend;
      if (air > 0.01) {
        const flap = sin(time * 9 + side) * 0.12 * this.fall;
        sx = lerp(sx, lerp(side < 0 ? 0.75 : -0.35, 0.35, this.fall), air);
        sz = lerp(sz, side * (lerp(0.4, 0.95, this.fall) + flap), air);
        sy = lerp(sy, 0, air);
        el = lerp(el, lerp(0.95, 0.6, this.fall), air);
      }
      sx += -crash * 1.6;
      sz += side * -crash * 1.1;
      el += -crash * 1.8;
      part.shoulder.rotation.set(sx, sy, sz);
      part.elbow.rotation.set(el, 0, 0);
      part.clavicle.rotation.set(0, side * k * -0.12 * armA, side * (0.03 * run * moving + 0.12 * air * this.fall));
      part.wrist.rotation.set(lerp(0.06, -0.05, run), 0, side * 0.04);
      h.curl(side, lerp(0.3 + 0.03 * sin(time * 0.7 + side), 1.0, max(run * moving, 0) * 0.85) * (1 - air * 0.55), run * moving);
    };
    arm(h.leftArm, -1, -s);
    arm(h.rightArm, 1, s);

    // ---- 腳
    body.updateMatrix();
    const f = (this._f ??= { z: 0, y: 0, pitch: 0, toe: 0 });
    const leg = (part, side, offset) => {
      const p = (this.phase + offset) % 1;
      this._foot(p, max(speed, 0.001), g, f);
      const w = moving;
      const stand = side * lerp(0.108, 0.112, idle);
      let x = lerp(stand, side * lerp(0.082, 0.045, run), w);
      let z = f.z * w + (side < 0 ? 0.03 : -0.02) * idle; // 往前為正
      let y = f.y * w;
      let foot = f.pitch * w;
      let toe = f.toe * w;
      // 原地轉身：腳輪流抬起來
      const lift = max(0, sin(p * PI * 2)) * this.step;
      y += lift * 0.07;
      foot -= lift * 0.25;
      z += turn * 0.0; // 腳留在身體下面
      const splay = -side * lerp(0.13, 0.05, w) * (1 - air);
      this._reach(part, x, y, -z, foot, toe, splay, 1 - air);
      if (air > 0.01) {
        const jump = 1 - this.fall;
        const hip = lerp(side < 0 ? 0.32 : 0.12, side < 0 ? 0.95 : -0.18, jump);
        const knee = lerp(side < 0 ? -0.6 : -0.38, side < 0 ? -1.35 : -0.75, jump);
        part.hip.rotation.x = lerp(part.hip.rotation.x, hip, air);
        part.hip.rotation.z = lerp(part.hip.rotation.z, side * 0.07, air);
        part.knee.rotation.x = lerp(part.knee.rotation.x, knee, air);
        part.ankle.rotation.set(lerp(part.ankle.rotation.x, -0.45, air), 0, 0);
        part.toe.rotation.x = 0;
      }
    };
    leg(h.leftLeg, -1, 0);
    leg(h.rightLeg, 1, 0.5);
  }

  /** 讓腳踝到 (x, y, z)（角色座標，y 是腳離地多高），腳掌的仰角 pitch */
  _reach(part, x, y, z, pitch, toe, splay) {
    const { hero: h } = this;
    const { body } = h;
    // 腳掌往前翻時腳踝繞著腳趾轉，位置也要跟著補
    _v.set(x, h.ankleHeight + y, z);
    _v.sub(body.position);
    _q.copy(body.quaternion).invert();
    _v.applyQuaternion(_q).sub(part.hip.position);
    const a = h.thigh;
    const b = h.shin;
    const r = clamp(_v.length(), 0.35, (a + b) * 0.9985);
    _v.setLength(r);
    const side = Math.asin(clamp(_v.x / r, -0.6, 0.6));
    const front = Math.atan2(-_v.z, -_v.y);
    const k1 = Math.acos(clamp((a * a + r * r - b * b) / (2 * a * r), -1, 1));
    const k2 = Math.acos(clamp((b * b + r * r - a * a) / (2 * b * r), -1, 1));
    part.hip.rotation.set(front + k1, 0, side);
    part.knee.rotation.set(-(k1 + k2), 0, 0);
    // 腳掌：抵消整條腿和骨盆的角度，再加上想要的仰角、外八
    _q.copy(body.quaternion).multiply(part.hip.quaternion).multiply(part.knee.quaternion).invert();
    _e.set(pitch, splay, 0, 'YXZ');
    part.ankle.quaternion.copy(_q).multiply(_q2.setFromEuler(_e));
    part.toe.rotation.set(toe, 0, 0);
  }
}
const _q2 = new Quaternion();
