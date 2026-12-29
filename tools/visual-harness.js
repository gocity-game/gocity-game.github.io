/**
 * 開發用測試小工具（不會被打包進遊戲）：固定的鏡頭位置拍畫面、量效能，拿來比較「改之前／改之後」。
 *
 * 用法（開發伺服器開著時，在測試分頁 `?save=memory` 的主控台）：
 *   const v = await import('/tools/visual-harness.js');
 *   await v.setup();                        // 等載入、停掉自動迴圈、固定時間和天氣
 *   await v.look('street');                 // 移到固定的鏡頭位置（見 VIEWS）、等地圖載好、畫幾格
 *   v.hour(21); v.weather('rain');          // 換時間、天氣（馬上變）
 *   v.measure();                            // 量：每格 CPU／GPU 毫秒、畫圖指令、三角形
 *   v.free(null);                           // 鏡頭還給遊戲
 */
import * as svj from './svj-harness.js';

export const game = () => window.__GO_CITY__;
export const { step, tap, hold } = svj;
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** 固定的鏡頭：x、z、離地高度 h、看的方向（yaw 0 = 北、往西轉為正；弧度）、pitch */
export const VIEWS = {
  street: { x: -23.5, z: 306.6, h: 1.7, yaw: 0, pitch: 0.02 },
  tower: { x: -60, z: 330, h: 2.2, yaw: 0.25, pitch: 0.32 },
  aerial: { x: 180, z: 620, h: 210, yaw: 0.35, pitch: -0.42 },
  roofs: { x: -520, z: 760, h: 62, yaw: -0.75, pitch: -0.2 },
  alley: { x: 460, z: 420, h: 1.8, yaw: 1.2, pitch: 0.05 },
};

let pinned = null;

export async function setup({ hour: h = 15, quality = null } = {}) {
  const g = await svj.setup();
  g.quality.adaptive = false;
  g.sync.time = false;
  g.sync.weather = false;
  if (g.weather.isLive) g.weather.clearLive();
  if (quality !== null) g.quality.setLevel(quality);
  if (!g.__visual) {
    g.__visual = true;
    const original = g._updateCamera.bind(g);
    g._updateCamera = (dt) => {
      original(dt);
      if (!pinned) return;
      const cam = g.camera;
      cam.position.set(pinned.x, pinned.y, pinned.z);
      cam.rotation.set(pinned.pitch ?? 0, pinned.yaw ?? 0, 0, 'YXZ');
      if (cam.fov !== (pinned.fov ?? 60)) {
        cam.fov = pinned.fov ?? 60;
        cam.updateProjectionMatrix();
      }
      cam.updateMatrixWorld();
    };
  }
  hour(h);
  weather('clear');
  return g;
}

/** 鏡頭釘在一個地方（null：還給遊戲） */
export function free(view) {
  pinned = view;
}

export function hour(h) {
  game().dayNight.setHour(h);
}

/** 天氣馬上變好，不用等雲慢慢來 */
export function weather(state) {
  const w = game().weather;
  w.set(state);
  for (let i = 0; i < 4000 && (Math.abs(w.overcast - ({ clear: 0, cloudy: 0.85, rain: 1, storm: 1 })[state]) > 0.001 || w._quick); i++) {
    w.update(0.1, { camera: game().camera, lights: game().dayNight.lights, running: false });
  }
  w.wetness = state === 'rain' || state === 'storm' ? 1 : 0;
}

/** 移到固定的鏡頭位置；玩家放在鏡頭附近（地圖才會載入、路人和車才會出現） */
export async function look(view, { ms = 1500, frames = 30 } = {}) {
  const g = game();
  const v = typeof view === 'string' ? VIEWS[view] : view;
  const ground = g.world.groundHeightAt(v.x, v.z);
  const ahead = v.player ?? 6;
  const px = v.x - Math.sin(v.yaw) * ahead;
  const pz = v.z - Math.cos(v.yaw) * ahead;
  g.player.teleport({ x: px, y: g.world.groundHeightAt(px, pz), z: pz, yaw: v.yaw, pitch: v.pitch });
  g.thirdPersonRig.reset();
  pinned = { x: v.x, y: ground + v.h, z: v.z, yaw: v.yaw, pitch: v.pitch, fov: v.fov };
  const start = performance.now();
  do {
    step(4, { render: true });
    await wait(20);
  } while (performance.now() - start < ms || (g.world.region && !g.world.region.settledAt(v.x, v.z, 60) && performance.now() - start < 12000));
  step(frames, { render: true });
  return { x: v.x, y: +(ground + v.h).toFixed(1), z: v.z };
}

const median = (list) => [...list].sort((a, b) => a - b)[list.length >> 1];

/** 量 n 格：cpu 整格、render 主畫面、gpu 等顯示卡做完（毫秒，取中位數） */
export function measure(n = 40) {
  const g = game();
  const gl = g.renderer.getContext();
  const px = new Uint8Array(4);
  const cpu = [];
  const gpu = [];
  g.renderer.info.autoReset = false;
  let calls = 0;
  let tris = 0;
  for (let i = 0; i < n; i++) {
    g.renderer.info.reset();
    const t = performance.now();
    step(1, { render: true });
    const u = performance.now();
    gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
    const v = performance.now();
    cpu.push(u - t);
    gpu.push(v - u);
    calls = g.renderer.info.render.calls;
    tris = g.renderer.info.render.triangles;
  }
  g.renderer.info.autoReset = true;
  const size = g.renderer.domElement;
  return {
    cpu: +median(cpu).toFixed(1),
    gpu: +median(gpu).toFixed(1),
    p95: +[...cpu].sort((a, b) => a - b)[Math.floor(n * 0.95)].toFixed(1),
    calls,
    ktris: Math.round(tris / 1000),
    size: `${size.width}x${size.height}`,
    geo: g.renderer.info.memory.geometries,
    tex: g.renderer.info.memory.textures,
    programs: g.renderer.info.programs.length,
    heapMB: performance.memory ? Math.round(performance.memory.usedJSHeapSize / 1e6) : null,
    err: gl.getError(),
  };
}

/** 坐進車子、放到 (x, z) 附近的車道上，用追車鏡頭開一段路（和玩家看到的一樣） */
export async function driveShot({ car = 'p1', x = -56, z = -80, hour: h = 21, sky = 'rain', kmh = 0, seconds = 2, heading = null } = {}) {
  const a = await import('./autopilot-harness.js');
  const g = game();
  pinned = null;
  const c = await a.board(car, { hour: h });
  a.placeNear(c, x, z, heading ? { heading } : undefined);
  weather(sky);
  const start = performance.now();
  while (performance.now() - start < 9000 && g.world.region && !g.world.region.settledAt(c.position.x, c.position.z, 60)) {
    step(3, { render: true });
    await wait(30);
  }
  if (kmh) a.hold('KeyW', true);
  const frames = Math.round(seconds * 60);
  for (let i = 0; i < frames; i++) {
    if (kmh && c.forwardSpeed * 3.6 > kmh) a.hold('KeyW', false);
    step(1, { render: i % 6 === 0 || i > frames - 4 });
  }
  a.hold('KeyW', false);
  return { x: Math.round(c.position.x), z: Math.round(c.position.z), kmh: Math.round(c.forwardSpeed * 3.6) };
}
