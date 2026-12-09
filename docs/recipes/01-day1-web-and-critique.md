# 01 · Day-1 零外掛實戰：網頁原型迭代 × AI 紅筆評圖

> **Zero-Plugin Day-1 Workflows** — Works immediately with stock **Claude Code**, **Codex**, **pi**, **agy** (official `agy acp`), or any external MCP client (**Antigravity**, **Cursor**, **Claude Desktop**). No image-gen MCP, plugins, or extra API keys required.

剛打開 Sakkan、接上原版 AI 時，可能會好奇：**「為什麼它還沒辦法直接幫我把夕陽改成月夜？」**  
因為 Sakkan 本身**不內建生圖模型、也不綁定任何一家 AI**——它專注把畫布的「看圖、對比、分層、標註、溝通」做到極致。**你開放給 Agent 的工具越多，AI 在這塊畫布上的能力上限就越高**；而在還沒接任何生圖外掛的**第 1 分鐘**，原版 Agent 馬上就能跑完以下兩套零外掛工作流（外加幫忙整理圖層與建立拉桿對比卡）。

---

## Workflow A：本機 HTML / UI 視覺迭代（Interactive HTML/UI Iteration）

把 Sakkan 當成前端與設計工程的視覺工作台，告別在終端機裡純文字盲調 CSS。

### 步驟（Steps）
1. **放入頁面或現場產出**：將本機 `.html`（或含 `index.html` 與相對資源的資料夾）直接拖進畫布；或在空白處右鍵叫 agent 用 `place_item` 直接生成互動式 HTML 卡片（預設於本機離線沙盒執行）。
2. **雙擊原地互動測試**：**雙擊**網頁卡片即可直接點按鈕、捲動、測試狀態與版面（按 `Esc` 退出互動模式）。
3. **右鍵框選 `#1` 精準修稿**：發現排版錯位、間距過窄或層級混亂時，**右鍵拖曳框選**問題區域 `#1` 直接留言——Sakkan 會自動送出標註截圖、`0–1` 歸一化座標與 `page_rect` 上下文。
4. **版本切換與比對**：Agent 修正後會以 `add_version` 推上新版本（同一張卡保留 v1／v2 歷史，隨時切回對照）。若需要像素級拉桿比對，請 agent 順手產出前後版 PNG 截圖並呼叫 `create_compare_card`（拉桿對比卡支援靜態點陣圖與 PSD）。

### 可直接複製的提示詞（Copy-Paste Prompts）

**從零建一張互動原型卡（Create a live prototype card）：**
```text
請幫我做一個簡潔的 SaaS 定價頁（含月繳／年繳切換與暗色卡片高亮），用 place_item 以 HTML 放到畫布上（w: 1280, h: 800）。
Create a clean SaaS pricing section (monthly/annual toggle + highlighted plan) and place it on the canvas via place_item as HTML (w: 1280, h: 800).
```

**右鍵框選 `#1` 視覺修稿（Fix a box-selected glitch `#1`）：**
```text
框選區 #1 的標題與按鈕間距太擠、卡片對齊也偏了，請重排視覺層級並用 add_version 更新為新版。
Spacing and alignment inside selection #1 feel cramped. Refine the hierarchy and push the fix with add_version.
```

---

## Workflow B：AI 美術總監紅筆評圖（AI Art Director Red-Pen Critique）

即使不生成新圖，原版 Claude Code / Codex 也能當你的即時美術總監——**就算將 agent 權限鎖定在最安全的 `view`（僅檢視）模式也完全可用**，`add_note` 與畫在圖上的 `marks` 在任何權限下皆可執行，且絕不更動原檔。

### 步驟（Steps）
1. **拖入原稿並快速自檢**：把任何草圖、插畫或 `.psd` 拖進畫布；可先按 `Alt+G` 檢視黑白明度、`Alt+H` 水平翻轉暖身。
2. **右鍵提問**：在圖片上**右鍵點一下**（或右鍵框選想重點診斷的局部 `#1`），選擇 Claude Code 或 Codex。
3. **原地紅筆標註**：Agent 會透過 `view_image` 細看原圖（可自動局部裁切或檢視 PSD 單層），再用 `add_note` 在作品旁貼上精簡 Markdown 評語，同時把 `arrow`、`ellipse`、`pen`、`text` 紅筆標記直接畫在原圖對應的 `0–1` 座標上。

### 可直接複製的提示詞（Copy-Paste Prompt）

```text
請用 view_image 檢查這張圖的構圖重心、剪影可讀性、黑白明度層次與關鍵人體結構。
用 add_note 附在圖旁寫 3–5 點具體可執行的修改建議，並在 marks 裡直接用 ellipse 圈出問題區域、用 arrow 標出視線動線或調整方向。

Inspect this artwork with view_image for composition, silhouette clarity, value hierarchy, and anatomy.
Attach a concise 3–5 point Markdown critique via add_note, and draw ellipse/arrow marks directly on the key problem areas.
```

---

## 實用小技巧（Quick Tips）

- **沒有裝終端 CLI 也能用（一次性 MCP 設定）**：想用 **Antigravity（`~/.gemini/config/mcp_config.json`）**、**Cursor** 或 **Claude Desktop** 跑這兩套工作流，只要在畫布右鍵點「**接上其他 agent**」→ 維持預設「**跟隨目前畫布**」→ 點「**複製 MCP JSON**」貼入一次，固定入口 `http://127.0.0.1:8800/mcp/active` 就會自動跟隨你目前開啟的畫布（不需每換作品重設）。
- **外連字體或 CDN**：HTML 卡片預設離線沙盒執行；若需載入特定 HTTPS 資源，提示 agent 在 `place_item` / `add_version` 補上 `csp_domains`。
- **一鍵對照與檢索**：評完圖後按 `Alt+G` 配合紅筆標記檢視明度；畫布東西變多時按 `Ctrl+K`（`⌘K`）秒搜筆記、圖卡與對話。
- **下一步**：想接上自己的生圖／修圖工具、把 AI 能力上限推到完整「夕陽 → 月夜」改圖閉環，請接續看 [`02-ai-image-workflow.md`](./02-ai-image-workflow.md)。
