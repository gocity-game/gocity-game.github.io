/**
 * [經緯度] 遊戲座標（公尺，x 往東、z 往南）←→ 真實世界的經緯度（WGS84，和 Google 地圖、OpenStreetMap 一樣）。
 *
 * 原點和公式要和做地圖的工具一樣（tools/build-map.mjs、tools/north/build-tiles.mjs、extract.mjs），
 * 這樣換算回來就是地圖資料原本的經緯度，沒有另外的誤差。遊戲裡面照樣用公尺計算，只有顯示給人看的時候才換算。
 * 只有真實地圖（信義區＋北台灣）可以用；棋盤城市（?map=grid）沒有經緯度。
 */
export const ORIGIN = { lat: 25.0345, lon: 121.566 };
const phi = (ORIGIN.lat * Math.PI) / 180;
const M_LAT = 111132.92 - 559.82 * Math.cos(2 * phi) + 1.175 * Math.cos(4 * phi) - 0.0023 * Math.cos(6 * phi);
const M_LON = 111412.84 * Math.cos(phi) - 93.5 * Math.cos(3 * phi) + 0.118 * Math.cos(5 * phi);

export function toLatLon(x, z) {
  return { lat: ORIGIN.lat - z / M_LAT, lon: ORIGIN.lon + x / M_LON };
}

export function toXZ(lat, lon) {
  return { x: (lon - ORIGIN.lon) * M_LON, z: -(lat - ORIGIN.lat) * M_LAT };
}

/** 畫面右上角用：北緯 25.03396° 東經 121.56447°（小數 5 位 ≈ 1 公尺） */
export function latLonLabel(x, z) {
  const { lat, lon } = toLatLon(x, z);
  return `北緯 ${lat.toFixed(5)}° 東經 ${lon.toFixed(5)}°`;
}

/** 可以直接貼到 Google 地圖搜尋的寫法：25.033964, 121.564468（小數 6 位 ≈ 0.1 公尺） */
export function latLonText(x, z) {
  const { lat, lon } = toLatLon(x, z);
  return `${lat.toFixed(6)}, ${lon.toFixed(6)}`;
}
