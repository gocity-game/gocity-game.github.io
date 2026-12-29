import fs from 'node:fs';
import path from 'node:path';
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import { fileURLToPath } from 'node:url';
import { buildBody } from './body.mjs';
import { decimate } from './decimate.mjs';
import * as clothes from './clothes.mjs';

/** [主角模型] 每件衣服在自己的執行緒裡模擬，結果暫存在 out/（清掉 out/ 就會重算） */
const OUT = path.join(path.dirname(fileURLToPath(import.meta.url)), 'out');
const JOBS = {
  jacket: { make: 'makeJacket', faces: 17000 },
  pants: { make: 'makePants', faces: 14000 },
  tee: { make: 'makeTee', faces: 6000 },
};

export async function cloth(names, force = false) {
  fs.mkdirSync(OUT, { recursive: true });
  const list = await Promise.all(names.map((name) => new Promise((done, fail) => {
    const file = path.join(OUT, `${name}.json`);
    if (!force && fs.existsSync(file)) return done(JSON.parse(fs.readFileSync(file)));
    const t = Date.now();
    const w = new Worker(fileURLToPath(import.meta.url), { workerData: name });
    w.on('message', (m) => {
      fs.writeFileSync(file, JSON.stringify(m));
      console.log(name, m.pos.length, '點', m.idx.length / 3, '面', Date.now() - t, 'ms');
      done(m);
    });
    w.on('error', fail);
  })));
  return Object.fromEntries(names.map((n, i) => [n, list[i]]));
}

if (!isMainThread) {
  const B = buildBody();
  const job = JOBS[workerData];
  const full = clothes[job.make](B, clothes.tights(B, 2), clothes.tights(B, 1));
  parentPort.postMessage(decimate(full, job.faces));
}
