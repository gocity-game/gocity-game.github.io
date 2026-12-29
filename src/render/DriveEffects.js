import { BufferAttribute, BufferGeometry, Color, DoubleSide, DynamicDrawUsage, Group, Mesh, MeshBasicMaterial, Points, ShaderMaterial, Vector2 } from 'three';
import { clamp } from '../utils/math.js';

/**
 * [畫面] 開車的視覺回饋：
 * - 輪胎痕：側滑、拉手煞車、急煞、起步空轉時留在地上，過一陣子消失
 * - 白煙：打滑的輪胎冒煙（乾的地面）
 * - 水霧：濕的路面上車輪捲起的水花（玩家的車和附近的車）
 * 粒子和輪胎痕都是固定數量重複使用，不會越開越多。
 */
const PUFFS = 420;
const MARKS = 700;
const MARK_LIFE = 40; // 輪胎痕多久消失（秒）
const MARK_STEP = 0.35; // 每隔幾公尺接一段
const NEAR = 60; // 這麼近的車才有水霧（公尺）

export class DriveEffects {
  constructor(scene) {
    this.group = new Group();
    this.group.name = 'DriveEffects';
    scene.add(this.group);
    this.time = 0;
    this.detail = 1;
    this._next = 0;
    this._owed = new WeakMap();

    // ---- 煙與水霧 ----
    const g = new BufferGeometry();
    this.start = new BufferAttribute(new Float32Array(PUFFS * 4), 4).setUsage(DynamicDrawUsage); // 位置、出現時間
    this.move = new BufferAttribute(new Float32Array(PUFFS * 4), 4).setUsage(DynamicDrawUsage); // 速度、壽命
    this.look = new BufferAttribute(new Float32Array(PUFFS * 3), 3).setUsage(DynamicDrawUsage); // 大小、濃度、1＝水霧
    for (let i = 0; i < PUFFS; i++) this.start.setW(i, -1000);
    g.setAttribute('position', new BufferAttribute(new Float32Array(PUFFS * 3), 3));
    g.setAttribute('start', this.start);
    g.setAttribute('move', this.move);
    g.setAttribute('look', this.look);
    this.uniforms = { time: { value: 0 }, scale: { value: 500 }, tint: { value: new Color() } };
    this.puffs = new Points(g, new ShaderMaterial({
      uniforms: this.uniforms,
      transparent: true,
      depthWrite: false,
      vertexShader: /* glsl */ `
        attribute vec4 start;
        attribute vec4 move;
        attribute vec3 look;
        uniform float time;
        uniform float scale;
        varying float vAlpha;
        void main() {
          float age = time - start.w;
          float t = clamp( age / max( move.w, 0.01 ), 0.0, 1.0 );
          vec3 p = start.xyz + move.xyz * ( 1.0 - exp( - age * 2.2 ) ) / 2.2;
          p.y += mix( 0.5 * age, - 0.8 * age * age, look.z );
          vec4 seen = viewMatrix * vec4( p, 1.0 );
          float far = - seen.z;
          vAlpha = age < move.w ? look.y * ( 1.0 - t ) * smoothstep( 0.0, 0.12, t ) * smoothstep( 0.6, 2.5, far ) : 0.0;
          gl_Position = vAlpha > 0.0 ? projectionMatrix * seen : vec4( 2.0, 2.0, 2.0, 1.0 );
          gl_PointSize = min( 260.0, look.x * ( 0.5 + 2.2 * sqrt( t ) ) * scale / max( far, 0.1 ) );
        }`,
      fragmentShader: /* glsl */ `
        uniform vec3 tint;
        varying float vAlpha;
        void main() {
          vec2 d = gl_PointCoord - 0.5;
          float soft = max( 0.0, 1.0 - dot( d, d ) * 4.0 );
          gl_FragColor = vec4( tint, vAlpha * soft * soft );
        }`,
    }));
    this.puffs.frustumCulled = false;
    this.puffs.renderOrder = 3;

    // ---- 輪胎痕 ----
    const m = new BufferGeometry();
    this.markAt = new BufferAttribute(new Float32Array(MARKS * 12), 3).setUsage(DynamicDrawUsage);
    this.markInk = new BufferAttribute(new Float32Array(MARKS * 16), 4).setUsage(DynamicDrawUsage);
    const index = new Uint16Array(MARKS * 6);
    for (let i = 0; i < MARKS; i++) index.set([0, 1, 2, 2, 1, 3].map((k) => i * 4 + k), i * 6);
    m.setAttribute('position', this.markAt);
    m.setAttribute('color', this.markInk);
    m.setIndex(new BufferAttribute(index, 1));
    this.marks = new Mesh(m, new MeshBasicMaterial({ color: '#050505', vertexColors: true, side: DoubleSide, transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -8, polygonOffsetUnits: -16 }));
    this.marks.frustumCulled = false;
    this.marks.renderOrder = 1;
    this._mark = 0;
    this._born = new Float32Array(MARKS).fill(-1000);
    this._ink = new Float32Array(MARKS);
    this._trail = [null, null]; // 左右後輪上一段的位置
    this._fadeAt = 0;
    this.group.add(this.marks, this.puffs);
  }

  _puff(x, y, z, vx, vy, vz, life, size, alpha, spray) {
    const i = this._next;
    this._next = (i + 1) % PUFFS;
    this.start.setXYZW(i, x, y, z, this.time);
    this.move.setXYZW(i, vx, vy, vz, life);
    this.look.setXYZ(i, size, alpha, spray);
    for (const a of [this.start, this.move, this.look]) a.needsUpdate = true;
  }

  /** 一台車的水霧、白煙 */
  _emit(car, dt, wet, slip) {
    const speed = car.speed;
    const spray = wet > 0.25 && speed > 5 ? wet * clamp((speed - 5) / 22, 0, 1) : 0;
    const smoke = wet < 0.3 ? slip : 0;
    const rate = (spray * 46 + smoke * 55) * this.detail;
    if (rate <= 0) return;
    let owed = Math.min(6, (this._owed.get(car) ?? 0) + rate * dt);
    const back = car.spec.wheelbase / 2 + (spray ? 0.35 : 0);
    while (owed >= 1) {
      owed--;
      const side = Math.random() < 0.5 ? -1 : 1;
      const x = car.position.x - car.fx * back + car.rx * side * car.spec.track * 0.5;
      const z = car.position.z - car.fz * back + car.rz * side * car.spec.track * 0.5;
      const r = () => (Math.random() - 0.5) * 1.6;
      if (spray) this._puff(x, car.position.y + 0.15, z, car.vx * 0.45 + r(), 1.2 + speed * 0.05, car.vz * 0.45 + r(), 0.5 + Math.random() * 0.4, 0.55, 0.1 + 0.2 * spray, 1);
      else this._puff(x, car.position.y + 0.12, z, car.vx * 0.25 + r(), 0.5, car.vz * 0.25 + r(), 0.9 + Math.random() * 0.8, 0.6, 0.24 * smoke, 0);
    }
    this._owed.set(car, owed);
  }

  _drawMarks(car, slip) {
    const half = Math.min(0.14, (car.spec.wheelWidth ?? 0.2) * 0.5);
    for (let w = 0; w < 2; w++) {
      const side = w === 0 ? -1 : 1;
      const x = car.position.x - (car.fx * car.spec.wheelbase) / 2 + (car.rx * side * car.spec.track) / 2;
      const z = car.position.z - (car.fz * car.spec.wheelbase) / 2 + (car.rz * side * car.spec.track) / 2;
      const y = car.position.y - (Math.sin(car.groundPitch) * car.spec.wheelbase) / 2 + (Math.sin(car.groundRoll) * side * car.spec.track) / 2 + 0.07; // 比路面和標線高一點
      if (slip < 0.08) {
        this._trail[w] = null;
        continue;
      }
      const last = this._trail[w];
      const dx = last ? x - last.x : 0;
      const dz = last ? z - last.z : 0;
      const d = Math.hypot(dx, dz);
      if (last && d < MARK_STEP) continue;
      const nx = d > 0 ? (-dz / d) * half : car.rx * half;
      const nz = d > 0 ? (dx / d) * half : car.rz * half;
      const now = { x, y, z, l: [x + nx, y, z + nz], r: [x - nx, y, z - nz], ink: slip };
      if (last && d < 4) {
        const i = this._mark;
        this._mark = (i + 1) % MARKS;
        this.markAt.array.set([...(last.joined ? last.l : [last.x + nx, last.y, last.z + nz]), ...(last.joined ? last.r : [last.x - nx, last.y, last.z - nz]), ...now.l, ...now.r], i * 12);
        this.markAt.needsUpdate = true;
        this._born[i] = this.time;
        this._ink[i] = 0.62 * slip;
        for (let k = 0; k < 4; k++) this.markInk.setXYZW(i * 4 + k, 1, 1, 1, this._ink[i]);
        this.markInk.needsUpdate = true;
        now.joined = true;
      }
      this._trail[w] = now;
    }
  }

  /** player：玩家開的車（沒有就 null）；cars：所有的車；wet 路面多濕；night 夜晚程度 */
  update(dt, { player, cars, camera, renderer, wet, night }) {
    if (dt <= 0) return;
    this.time += dt;
    this.uniforms.time.value = this.time;
    this.uniforms.scale.value = renderer.getDrawingBufferSize(_size).y / (2 * Math.tan((camera.fov * Math.PI) / 360));
    this.uniforms.tint.value.setRGB(0.78, 0.82, 0.88).multiplyScalar(1 - night * 0.68);

    let slip = 0;
    if (player && player.spec.kind !== 'scooter') {
      const speed = player.speed;
      const c = player.controls;
      slip = speed > 3 ? clamp((Math.abs(player.sideSpeed) - 1.8) / 4, 0, 1) : 0;
      if (c.handbrake && speed > 4) slip = Math.max(slip, 0.7);
      if ((c.brake > 0.9 || c.autoBrake) && player.longAccel < -8 && speed > 6) slip = Math.max(slip, 0.45);
      const spin = player.drivetrain?.wheelSlip ?? 0;
      if (spin > 1.5) slip = Math.max(slip, clamp(spin / 8, 0.2, 1));
    }
    if (player) {
      this._drawMarks(player, wet < 0.5 ? slip : slip * 0.3);
      this._emit(player, dt, wet, slip);
    } else this._trail.fill(null);
    if (wet > 0.25) {
      const eye = camera.position;
      for (const car of cars) {
        if (car === player || car.sleeping || !car.driven || car.speed < 5) continue;
        if (Math.hypot(car.position.x - eye.x, car.position.z - eye.z) < NEAR) this._emit(car, dt * 0.5, wet, 0);
      }
    }

    // 輪胎痕慢慢變淡（一秒更新幾次就好）
    if (this.time > this._fadeAt) {
      this._fadeAt = this.time + 0.5;
      let changed = false;
      for (let i = 0; i < MARKS; i++) {
        if (this._ink[i] === 0) continue;
        const left = 1 - (this.time - this._born[i]) / MARK_LIFE;
        if (left <= 0) this._ink[i] = 0;
        for (let k = 0; k < 4; k++) this.markInk.setW(i * 4 + k, this._ink[i] * Math.min(1, left * 2));
        changed = true;
      }
      if (changed) this.markInk.needsUpdate = true;
      this.marks.visible = changed;
    }
  }
}

const _size = new Vector2();
