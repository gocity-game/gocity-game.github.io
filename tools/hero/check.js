/**
 * [主角模型] 開發用：在遊戲裡檢查主角的動作（測試分頁 ?save=memory 的主控台）。
 *   const c = await import('/tools/hero/check.js'); await c.setup();
 *   await c.film([() => c.v.step(20), …], 4);   // 每一格先做事再拍，拼成一張圖蓋在畫面上
 */
import * as v from '../visual-harness.js';

export { v };
export let g = null;
export let car = null;
export const wait = (ms) => new Promise((r) => setTimeout(r, ms));

export async function setup(options = { hour: 15 }) {
  g = await v.setup(options);
  await settle();
  return g;
}

export async function settle(n = 10) {
  for (let i = 0; i < n; i++) {
    v.step(3, { render: true });
    await wait(15);
  }
}

export async function film(shots, cols) {
  const rows = Math.ceil(shots.length / cols);
  const W = Math.floor(1500 / cols);
  const H = Math.floor(900 / rows);
  const canvas = document.getElementById('film') ?? Object.assign(document.createElement('canvas'), { id: 'film' });
  canvas.width = 1500;
  canvas.height = 900;
  Object.assign(canvas.style, { position: 'fixed', inset: 0, zIndex: 99999, width: '100vw', height: '100vh' });
  document.body.append(canvas);
  const x = canvas.getContext('2d');
  for (let i = 0; i < shots.length; i++) {
    await shots[i]();
    v.step(1, { render: true });
    const s = g.renderer.domElement;
    const w = Math.min(s.width, (s.height * W) / H);
    const h = (w * H) / W;
    x.drawImage(s, (s.width - w) / 2, (s.height - h) / 2, w, h, (i % cols) * W, Math.floor(i / cols) * H, W - 2, H - 2);
  }
}

/** 鏡頭放在主角旁邊：yaw 0 = 正面 */
export function near(yaw, h, d, fov = 38) {
  const c = g.character.root.position;
  const a = g.character._facing + yaw;
  v.free({ x: c.x - Math.sin(a) * d, y: c.y + h, z: c.z - Math.cos(a) * d, yaw: a + Math.PI, pitch: 0, fov });
}

export async function board(type) {
  car = g.vehicles.cars.find((c) => (c.type === type || c.spec.kind === type) && !c.ai);
  const { yaw: y, position: p } = car;
  g.player.teleport({ x: p.x - Math.cos(y) * 2, y: p.y, z: p.z + Math.sin(y) * 2, yaw: y });
  await settle();
  const dx = -Math.cos(y) * 5 - Math.sin(y) * 2.2;
  const dz = Math.sin(y) * 5 - Math.cos(y) * 2.2;
  v.free({ x: p.x + dx, y: p.y + 1.5, z: p.z + dz, yaw: Math.atan2(dx, dz), pitch: -0.08, fov: 38 });
  g._boardSeat(car, 'driver');
}
