/**
 * [畫面] 畫質等級：由高到低。每一項都真的有系統在用（改數字就會改變畫面或效能）。
 *
 * maxPixelRatio／scale：繪製解析度（相對於螢幕）
 * shadows／shadowMapSize：陰影
 * shadowDistance：近處陰影的範圍（公尺）；farShadows：遠處建築陰影的貼圖大小（0：沒有）
 * traffic／npcs：車流、行人的數量比例；rain：雨絲數量比例；distance：遠處小東西（路樹、招牌、標線…）多遠開始不畫的倍數
 * detail：玩家附近公寓的立體細節（BuildingDetails 的 RANGE）
 * mirror：水面倒影（scale 0：只反射天空；every：幾格畫面畫一次）
 * post：後製（RenderPipeline）
 *   msaa 邊緣平滑、ao 環境遮蔽的取樣數、ssr 濕地面倒影的步數、bloom 光暈層數、shafts 霧光取樣數、blur 高速動態模糊的取樣數
 */
const LEVELS = [
  {
    id: 'ultra', name: '極致', maxPixelRatio: 2, scale: 1, shadows: true, shadowMapSize: 4096, shadowDistance: 170, farShadows: 4096, detail: '高',
    traffic: 1, npcs: 1, rain: 1, distance: 1.3,
    mirror: { scale: 0.6, every: 1 },
    post: { msaa: 4, ao: 16, ssr: 48, bloom: 6, shafts: 24, blur: 10 },
  },
  {
    id: 'high', name: '高', maxPixelRatio: 1.5, scale: 1, shadows: true, shadowMapSize: 2048, shadowDistance: 130, farShadows: 2048, detail: '高',
    traffic: 1, npcs: 1, rain: 1, distance: 1,
    mirror: { scale: 0.5, every: 1 },
    post: { msaa: 4, ao: 10, ssr: 32, bloom: 6, shafts: 16, blur: 8 },
  },
  {
    id: 'medium', name: '中', maxPixelRatio: 1, scale: 1, shadows: true, shadowMapSize: 1024, shadowDistance: 90, farShadows: 1024, detail: '中',
    traffic: 0.8, npcs: 0.75, rain: 0.7, distance: 0.8,
    mirror: { scale: 0.35, every: 2 },
    post: { msaa: 2, ao: 6, ssr: 20, bloom: 5, shafts: 8, blur: 6 },
  },
  {
    id: 'low', name: '低', maxPixelRatio: 1, scale: 0.8, shadows: false, shadowMapSize: 1024, shadowDistance: 90, farShadows: 0, detail: '低',
    traffic: 0.65, npcs: 0.55, rain: 0.45, distance: 0.6,
    mirror: { scale: 0, every: 1 },
    post: { msaa: 2, ao: 0, ssr: 12, bloom: 4, shafts: 0, blur: 0 },
  },
  {
    id: 'mobile', name: '手機', maxPixelRatio: 1, scale: 0.65, shadows: false, shadowMapSize: 512, shadowDistance: 60, farShadows: 0, detail: '極低',
    traffic: 0.5, npcs: 0.4, rain: 0.3, distance: 0.45,
    mirror: { scale: 0, every: 1 },
    post: { msaa: 2, ao: 0, ssr: 0, bloom: 3, shafts: 0, blur: 0 },
  },
];

const LOW_FPS = 40; // 低於這個值算「太卡」
const HIGH_FPS = 57; // 高於這個值才嘗試提高
const SECONDS_BEFORE_SCALE = 2; // 連續卡幾秒先降解析度
const SECONDS_BEFORE_DOWNGRADE = 3; // 解析度降到底還是卡：降一個等級
const SECONDS_BEFORE_UPGRADE = 8;
const UPGRADE_COOLDOWN = 20;
const MAX_COOLDOWN = 160;
const HITCH = 0.25; // 一格超過這麼久是偶發的停頓（載入地圖、切換分頁），不算進平均
const SCALES = [1, 0.9, 0.8, 0.7]; // 動態解析度

/**
 * 效能管理：測量每秒影格數（FPS）。自動模式先調解析度，不夠再換畫質等級，順暢時慢慢恢復。
 * 剛升級就又變卡的話，下一次升級要等更久（才不會一直來回切換）。
 */
export class QualityManager {
  static LEVELS = LEVELS;

  static indexOf(id) {
    return LEVELS.findIndex((level) => level.id === id);
  }

  constructor({ maxPixelRatio = 2, adaptive = true, onChange = null } = {}) {
    this.maxPixelRatio = maxPixelRatio;
    this.adaptive = adaptive;
    this.onChange = onChange;
    this.index = 1; // 「高」
    this.ceiling = 1; // 自動模式最高到哪一級（「極致」要自己選）
    this.fps = 0;
    this.worst = 0; // 這一秒最慢那一格換算的 FPS（起伏）
    this.fpsCap = 0; // [設定] FPS 上限（0：不限制）：判斷「太卡」的標準跟著上限調整
    this.scaleIndex = 0;

    this._frames = 0;
    this._time = 0;
    this._longest = 0;
    this._lowSeconds = 0;
    this._highSeconds = 0;
    this._cooldown = 0;
    this._wait = UPGRADE_COOLDOWN;
    this._sinceUpgrade = Infinity;
  }

  get level() {
    return LEVELS[this.index];
  }

  get pixelRatio() {
    const level = this.level;
    const device = window.devicePixelRatio || 1;
    return Math.min(device, this.maxPixelRatio, level.maxPixelRatio) * level.scale * SCALES[this.scaleIndex];
  }

  /** 手動選的等級：解析度回到 100% */
  setLevel(index) {
    const next = Math.min(LEVELS.length - 1, Math.max(0, index));
    if (next === this.index && this.scaleIndex === 0) return;
    this.index = next;
    this.scaleIndex = 0;
    this.onChange?.(this.level);
  }

  setAuto(on) {
    this.adaptive = on;
    this._lowSeconds = 0;
    this._highSeconds = 0;
    if (on && this.index < this.ceiling) this.setLevel(this.ceiling);
  }

  _setScale(index) {
    this.scaleIndex = index;
    this.onChange?.(this.level);
  }

  /**
   * @param {number} dt 這一格畫面實際經過的時間
   * @param {boolean} active 遊戲進行中才自動調整（暫停畫面不算）
   */
  update(dt, active) {
    if (dt < HITCH) {
      this._frames++;
      this._time += dt;
      this._longest = Math.max(this._longest, dt);
    }
    if (this._time < 1) return;

    this.fps = this._frames / this._time;
    this.worst = 1 / this._longest;
    this._frames = 0;
    this._time = 0;
    this._longest = 0;

    if (!this.adaptive || !active) {
      this._lowSeconds = 0;
      this._highSeconds = 0;
      return;
    }

    this._cooldown = Math.max(0, this._cooldown - 1);
    this._sinceUpgrade++;
    // 有 FPS 上限時（例如 30），用上限的比例判斷，不然會一直以為太卡
    const cap = this.fpsCap > 0 ? this.fpsCap : Infinity;
    const low = Math.min(LOW_FPS, cap * 0.7);
    const high = Math.min(HIGH_FPS, cap * 0.93);
    if (this.fps < low) {
      this._lowSeconds++;
      this._highSeconds = 0;
    } else {
      this._lowSeconds = 0;
      // 平均夠快、而且沒有忽快忽慢，才算很順
      this._highSeconds = this.fps > high && this.worst > high * 0.45 ? this._highSeconds + 1 : 0;
    }

    const canScale = this.scaleIndex < SCALES.length - 1;
    if (this._lowSeconds >= (canScale ? SECONDS_BEFORE_SCALE : SECONDS_BEFORE_DOWNGRADE)) {
      if (!canScale && this.index === LEVELS.length - 1) return;
      this._lowSeconds = 0;
      if (this._sinceUpgrade < 30) this._wait = Math.min(MAX_COOLDOWN, this._wait * 2); // 剛升級就卡：下次等久一點
      this._cooldown = this._wait;
      if (canScale) this._setScale(this.scaleIndex + 1);
      else this.setLevel(this.index + 1);
    } else if (this._highSeconds >= SECONDS_BEFORE_UPGRADE && this._cooldown === 0) {
      if (this.scaleIndex === 0 && this.index <= this.ceiling) return;
      this._highSeconds = 0;
      this._cooldown = this._wait;
      this._sinceUpgrade = 0;
      if (this.scaleIndex > 0) this._setScale(this.scaleIndex - 1);
      else this.setLevel(this.index - 1);
    }
  }
}
