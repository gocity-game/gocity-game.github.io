import { defineConfig } from 'vite';

// GitHub Pages 會把網站放在 https://帳號.github.io/儲存庫名稱/ 這個資料夾底下。
// 打包（npm run build）時用相對路徑「./」，網站放在哪個資料夾底下都能正確載入；
// 開發（npm run dev）時照舊用「/」，網址還是 http://localhost:5173/?map=xinyi。
export default defineConfig(({ command }) => ({
  base: command === 'build' ? './' : '/',
  // [北台灣] 不要監看地圖檔（9 千多個）。Windows 讀一個檔案也會通知「資料夾有變動」，
  // 開發伺服器就把整個資料夾重新檢查一遍，下載一格要好幾秒，信義區外面會一片空白。
  // 重做地圖檔以後要重新執行 npm run dev。
  server: { watch: { ignored: ['**/public/data/**'] } },
}));
