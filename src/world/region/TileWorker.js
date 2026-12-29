/**
 * [北台灣] 和背景執行緒的聯絡：地形、建築、高架道路（RegionWorld）一個，街道（RegionStreets）一個。
 * 執行緒壞掉、或它的程式沒下載成功的時候不會再回話，等著的格子就永遠是空的（高架道路不見，只剩底下的平面道路）。
 * 所以這裡看著：太久沒有回音就重開一個，再叫主人把沒拿到的格子重新要一次。
 */
const SILENT = 90; // 有工作卻這麼久沒有回音：重開（秒；要比 tileFormat.js 全部重試一輪還久）
const LONGEST = 30; // 再試一次之前最久等多久（秒）

/** 第 tries 次失敗之後等幾秒再試：2、4、8、16、30、30… */
const pause = (tries) => Math.min(LONGEST, 2 ** tries);

/** 這一格讀不到：等一下再試 */
export function fail(tile) {
  tile.state = 'failed';
  tile.tries++;
  tile.retry = performance.now() + pause(tile.tries) * 1000;
}

/** 這種狀態的格子馬上再要一次 */
export function again(tiles, state) {
  for (const t of tiles.values()) if (t.state === state) Object.assign(t, { state: 'failed', retry: 0 });
}

/** 這一格現在不用要：已經有了、正在做，或是剛剛才讀不到 */
export const taken = (tile) => Boolean(tile) && !(tile.state === 'failed' && performance.now() >= tile.retry);

export class TileWorker {
  /** open()：開一個新的執行緒；init：開好以後的第一則訊息；receive(訊息)；lost()：重開了，手上的工作都沒了 */
  constructor({ name, open, init, receive, lost }) {
    Object.assign(this, { name, open, init, receive, lost });
    this.restarts = 0; // 連續重開了幾次
    this._start();
  }

  _start() {
    this.worker?.terminate();
    this.pending = 0; // 還有幾件沒回答
    this._quiet = 0; // 多久沒有回音（秒）
    this._broken = false;
    this._last = performance.now();
    const worker = this.open();
    this.worker = worker;
    worker.onmessage = (event) => {
      if (worker !== this.worker) return; // 已經關掉的那一個
      this.pending--;
      this.restarts = 0;
      this._quiet = 0;
      this._broken = false;
      this.receive(event.data);
    };
    worker.onerror = (event) => {
      console.warn(`[${this.name}] 背景執行緒錯誤`, event.message);
      this._broken = true;
    };
    worker.postMessage(this.init);
  }

  /** 交一件工作；每一件都會收到剛好一則訊息 */
  ask(message, transfer = []) {
    if (!this.pending) this._quiet = 0;
    this.pending++;
    this.worker.postMessage(message, transfer);
  }

  /** 說一聲就好，不會有回音 */
  tell(message) {
    this.worker.postMessage(message);
  }

  /** 每一格畫面叫一次。只算畫面有在動的時間：分頁放到背景、電腦睡著的時候不算 */
  watch() {
    const now = performance.now();
    if (this.pending) this._quiet += Math.min(0.25, (now - this._last) / 1000);
    this._last = now;
    if (this._quiet < (this._broken ? pause(this.restarts + 1) : SILENT)) return;
    console.warn(`[${this.name}] 背景執行緒沒有回應，重開一個`);
    this.restarts++;
    this._start();
    this.lost();
  }
}
