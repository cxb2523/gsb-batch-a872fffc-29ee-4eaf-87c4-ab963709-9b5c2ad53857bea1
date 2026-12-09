# 03 · 混合作畫回流：重疊活圖層 × 原生 `.psd` ↔ Photoshop / CSP

> **Hybrid Painting Round-Trip** — Overlap loose PNGs on the canvas to trigger the Live Layer Panel (`Multiply` / `Screen`, clipping `↳`, exclusive `單選` folders, soft-edge mask eraser, Layer Comps), then pack a lossless `.psd` that opens cleanly in Photoshop or Clip Studio Paint.

AI 生成與拆層常吐出一堆零散 PNG（底色、線稿、光影、表情差分）。在 Sakkan 畫布上不必先開 Photoshop，**把圖片疊在一起就是活圖層**，試完合成與遮罩後一鍵打包原生 `.psd` 帶走精修。

---

## 五步完成：零散 PNG → 原生 `.psd`（5-Step Canvas-to-PSD Pipeline）

### 1. 拖入素材，重疊 1px 喚醒「重疊圖層面板」
把底圖、線稿、光影與表情 PNG 拖進畫布並對齊疊放——**一般圖片只要互相重疊 1px**，畫布旁就會自動浮出**重疊圖層面板**（點右上角圖釘可釘選常駐；按住眼睛滑掃可批次開關，`Alt+點眼睛` 可獨顯單層）。

### 2. 設定混合模式與剪裁遮色片（`↳`）
- 選中線稿層，在面板上方切為 **色彩增值（`Multiply`）**；選中發光／光影層切為 **濾色（`Screen`）** 並微調不透明度。
- 若光影或局部修補只需顯示在下方圖層的輪廓內，右鍵該列選「**建立剪裁遮色片**」——圖層左側會出現 **`↳`** 縮排標記並即時合成預覽。

### 3. 建立互斥「單選」差分資料夾（Exclusive Variant Folders）
- 在面板中按 `Ctrl` / `Shift` 多選多個表情、服裝或配色層 → 右鍵選「**建立單選差分組**」（既有資料夾亦可右鍵選「**設為互斥單選資料夾**」）。
- 資料夾旁會標上 **`單選`** 標籤：之後點開任一子層的眼睛，同組其餘差分會自動隱藏，輕鬆試遍各種表情組合。

### 4. 非破壞性「軟邊遮罩」橡皮擦修接縫
- 需要把 AI 補丁邊緣柔和融入底圖時，在圖層列右鍵「**編輯軟邊遮罩**」（或點選圖卡上方工具列的「**軟邊遮罩**」圖示）。
- 調整筆刷大小與柔邊直接擦除或還原——**完全不改動原圖**，可隨時停用或清除；這組軟邊遮罩會同步貫通畫布即時預覽、審稿截圖、PNG 匯出，以及打包後的 `.psd` 原生圖層遮罩。

### 5. 保存圖層組合，一鍵無損打包 `.psd`
- 調出滿意的狀態後，點面板上方 **`+`（新增自訂組合）** 存成組合膠囊（雙擊改名，右鍵可「**批次平鋪所有組合到畫布**」一次展開比稿）。
- 最後點面板底部「**打包為 PSD 圖層檔**」圖示（或右鍵面板選「**打包為 PSD 圖層檔**」），畫布旁就會長出一張完整保留圖層順序、混合模式、資料夾、`單選` 結構、剪裁、軟邊遮罩與圖層組合的原生 `.psd` 圖卡。

---

## 帶進 Photoshop / CSP 精修並回流（Round-Trip）

- **帶出精修**：點選打包好的 `.psd` 圖卡，用工具列「**另存**」或「**在資料夾中顯示**」，直接以 **Photoshop** 或 **Clip Studio Paint** 開啟繼續手繪精修。
- **拖回續審**：在 PS / CSP 存檔後拖回 Sakkan 畫布，內建 WebGL2 引擎原生解析 **27 種混合模式、雙遮罩、剪裁、資料夾與組合**，不需轉檔就能繼續切差分或請 AI 審稿。

---

## 讓 Agent 透過 MCP 自動整理與打包（Optional Agent Prompt）

如果畫布上已有疊好的圖片或匯入的 `.psd`，無論是內建 Agent（含官方原版 `agy acp`），或是透過右鍵「**接上其他 agent**」→「**跟隨目前畫布（預設）**」→「**複製 MCP JSON**」（`http://127.0.0.1:8800/mcp/active`）一次接好的 **Antigravity / Cursor / Claude Desktop**，都能直接批次設定與打包——若你還開放了去背、拆層或 Photoshop／Python 腳本給 Agent，更能把前處理到打包 `.psd` 串成一條龍：

```text
請用 update_item 把線稿設為 multiply、光影層設為 screen 並開啟 clipping，
再呼叫 stack_canvas_images（mode: "psd"）打包成原生 .psd 放到旁邊；
若目標已是 .psd，請先用 inspect_psd 檢查結構再用 edit_psd 整理差分組合。

Use update_item to set lineart to multiply and lighting to screen with clipping=true,
then call stack_canvas_images (mode: "psd") to pack a native .psd beside the stack
(or use inspect_psd + edit_psd when working directly on an imported .psd).
```
