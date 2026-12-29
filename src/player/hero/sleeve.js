import { Color } from 'three';

/** [主角模型] 第一人稱開車時看到的袖子顏色：跟著身上的衣服（駕駛艙的材質直接共用這兩個顏色） */
export const sleeve = new Color('#1b1c20');
export const sleeveDark = new Color('#1b1c20'); // 超跑車廂比較暗的版本

const DEFAULT = '#1b1c20';

/** look：Outfits.lookColors 的結果（null = 主角原本的衣服）；短袖就是皮膚的顏色 */
export function setSleeve(look) {
  sleeve.set(look?.sleeves === 'short' ? (look.skin ?? '#e2b48d') : (look?.arms ?? look?.jacket ?? DEFAULT));
  sleeveDark.copy(sleeve).multiplyScalar(0.7);
}

/** 材質改用共用的顏色 */
export function useSleeve(material, dark = false) {
  material.color = dark ? sleeveDark : sleeve;
  return material;
}
