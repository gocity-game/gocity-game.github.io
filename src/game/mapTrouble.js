// [北台灣] 信義區外面的地圖載入不了的時候，跟玩家說為什麼、怎麼辦。
// offline：下載不到。false：下載到了卻讀不懂，是玩到一半網站換了新的地圖。

/** 在自己的電腦上玩（npm run dev）：地圖檔也在這台電腦上，下載不到就是遊戲伺服器的視窗關掉了 */
const LOCAL = /^(localhost|127\.0\.0\.1|\[::1\])$/.test(location.hostname);

const CHANGED = '地圖有新版本，重新整理網頁就會好';
const SERVER = '連不到遊戲伺服器，重新執行 npm.cmd run dev 就會恢復';

/** 玩家附近 */
export const nearbyLost = (offline) => `附近的道路和房子還沒載入：${!offline ? CHANGED : LOCAL ? SERVER : '網路不穩，等一下會自己補回來'}`;

/** 傳送的目的地。missing：'failed' 下載不到、'loading' 等太久了還沒下載完 */
export function teleportLost(missing, offline) {
  if (missing === 'loading') return '傳送失敗，先送你回來：那裡的地圖下載太慢，等一下再試';
  return `傳送失敗，先送你回來：${!offline ? CHANGED : LOCAL ? SERVER : '網路不穩，那裡的地圖下載不到，等一下再試'}`;
}
