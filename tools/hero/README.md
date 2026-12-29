# 主角模型（public/models/hero.glb）

寫實的主角：有骨架、有蒙皮、PBR 材質。約 13 萬個三角形（一次不會全部顯示）、3.8 MB。

## 檔案在哪裡
| 檔案 | 做什麼 |
| --- | --- |
| `public/models/hero.glb` | 模型本體：身體、五官、頭髮、衣服、鞋子、51 根骨頭、眨眼和 5 種臉型 |
| `src/player/hero/HeroCharacter.js` | 換上模型、換衣服、換髮型、拿東西 |
| `src/player/hero/HeroMotion.js` | 站、走、跑、衝刺、跳、落下、著地、轉向的動作（腳用 IK 踩在地上） |
| `src/player/hero/HeroMaterials.js` | 皮膚、布料、頭髮的材質 |
| `src/player/hero/HeroWear.js` | 手錶、項鍊、戒指 |
| `src/player/Poses.js`、`src/vehicles/Boarding.js` | 上車、下車、開車、騎車的姿勢 |

## 重做模型
```
node tools/hero/build.mjs                # 只重做頭、頭髮、零件（約 10 秒）
node tools/hero/build.mjs jacket pants tee   # 連衣服的布料模擬一起重做
```
- 臉和身材：`body.mjs` 的 `TARGETS`；頭髮：`head.mjs` 的 `makeHair`；衣服：`clothes.mjs`、`details.mjs`；鞋子：`shoes.mjs`
- 主角預設的顏色和款式：`HeroCharacter.js` 最上面的 `HERO`
- 需要 `data/raw-hero/`：MakeHuman 的人體基礎網格、骨架、權重、臉部變形檔（CC0，可以自由使用；只留在這台電腦，不放上 GitHub）

## 換成別的模型
把 `hero.glb` 換掉就可以，但是零件（材質）名稱和骨頭名稱要一樣，名單在 `build.mjs` 和 `body.mjs`。

## 檢查動作
開發伺服器開著時，打開 `/tools/hero/play.html`（單獨看主角），或在遊戲的測試分頁（`?save=memory`）用 `check.js`。
