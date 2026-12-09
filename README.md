# Sakkan（作鑑）

> **IMAGENATION IS ALL YOU NEED**

[繁體中文](README.md) · [简体中文](README.zh-CN.md) · [English](README.en.md) · [日本語](README.ja.md) · [한국어](README.ko.md)

**別再把圖片丟進聊天視窗裡盲改了。**  
Sakkan 是一個跑在本機電腦上的無限畫布審稿工作台，讓你和多個 AI Agent 站在同一塊畫布前，**直接指著畫面說話**。

**Sakkan 本身不內建生圖模型，也不綁定任何一家 AI**——它把「看圖、比對、分層、標註、溝通」做到極致。**你開放給 Agent 的外部工具、MCP、腳本與技能越多（如 NovelAI、ComfyUI、豆包、Gemini、OpenAI、Photoshop／Python 腳本等），AI 在這塊畫布上的能力上限就越高**，並統一透過內建的 23 個 MCP 工具把成果直接放回你的畫布上。

![Sakkan 無限畫布：在夕陽溫室原稿上右鍵框選 #1，直接開啟 AI 氣泡留言並並排檢視月夜星海成品](docs/images/hero-review.webp)
*右鍵框選局部 `#1` 直接對圖向 AI 留言，選區截圖、座標與原檔路徑自動送達，新版本就擺在身旁。*

---

## 3 分鐘上手 Sakkan

你只需要記住三個動作：

1. **丟素材進來**  
   把圖片、`.psd`/`.psb`、影片、SVG、HTML 網頁或 Markdown 文件直接**拖進畫布**（或 `Ctrl+V` / `⌘V` 貼上）。
2. **指著畫面跟 AI 說話**  
   在任何物件或局部區域上**右鍵點一下**或**右鍵拖曳框選**，選一個 Agent（或點「接上其他 agent」接入外部 MCP 工具），像改稿一樣直接留言。Sakkan 會自動把選區截圖、標註、座標與原檔路徑交給 AI，處理完直接在同一個氣泡裡回覆。
3. **當場疊圖、拉桿、定稿**  
   - 把**兩張圖疊在一起**，自動浮出**活圖層面板**（混合模式、剪裁遮色片、互斥差分組、軟邊遮罩橡皮擦，一鍵無損打包原生 `.psd`）。
   - 用版本切換或**互動式 A/B 拉桿對比卡**比對細節，隨時按 `Alt+G` 查黑白明度、`Alt+H` 水平翻轉、`I` 吸色貼色票卡、`Ctrl+K` 搜尋整張畫布與 PSD 圖層。

### 在這塊畫布上，沒有固定玩法

Sakkan 是一塊開放的工作桌面，怎麼搭配由你決定：

- **視覺審稿與多版迭代**：圈出光影或臉部問題，讓不同 Agent 同時改出多個版本，拉成對比卡挑出定稿。
- **輕量合成與差分管理**：拖進原生 `.psd` 即時切換表情與差分組合，或把零散素材在畫布上重疊合成、擦出軟邊遮罩再打包 `.psd` 帶走。
- **跨媒體原型共創**：插畫、實作中的本機 HTML 網頁、影片定格與 Markdown 筆記擺在同一視口，雙擊就能原地互動。
- **多 Agent 無縫接力**：透過「換 Agent 交接摘要」一鍵整理進度與素材轉交另一位 Agent，Claude Code 與 pi 另支援「交給終端」續聊。

> **為什麼剛接上原版 AI，它還不會直接幫我把夕陽改成月夜？**  
> 因為 Sakkan 刻意不內建也不綁定生圖模型——**你開放給 Agent 的工具越多，AI 在這塊畫布上的能力上限就越高**：
> - **零外掛 Day-1 立刻能用**：還沒接任何生圖工具前，原版 Agent 馬上就能看圖給修改建議、用紅筆箭頭與圈選做視覺批改（`add_note`）、把本機 HTML／UI 原型放上畫布視覺迭代、協助整理圖層與建立拉桿對比卡。
> - **接上生圖／修圖工具解鎖全能力**：只要幫 Agent 接上你慣用的生圖 MCP 或本機腳本（NovelAI、ComfyUI、豆包、Gemini、OpenAI、Photoshop／Python 等），立刻解鎖完整的畫布出圖與迭代閉環。

### 實戰工作流範例（Recipes）

- [Day-1 零外掛工作流：HTML 視覺迭代與 AI 紅筆批改](docs/recipes/01-day1-web-and-critique.md)
- [串接 AI 生圖／修圖工具：復現首圖「夕陽 → 月夜」工作流](docs/recipes/02-ai-image-workflow.md)
- [混合繪畫往返：活圖層與原生 `.psd` ↔ Photoshop / CSP](docs/recipes/03-psd-hybrid-painting.md)

### 實機畫面一覽

| 互動式 A/B 拉桿對比卡 | 重疊活圖層 × 互斥差分與 `.psd` 打包 |
| --- | --- |
| ![Sakkan 畫布內互動式 A/B 拉桿對比卡：夕陽與月夜兩版光影即時切分比對](docs/images/hero-compare.webp)<br>*在畫布內直接拉桿、跟隨滑鼠、局部放大或按 `S` 鍵交換比對夕陽與月夜兩版。* | ![Sakkan 畫布重疊活圖層面板：色彩增值線稿、互斥單選差分資料夾、圖層組合預設與一鍵打包 PSD](docs/images/hero-layers.webp)<br>*色彩增值線稿、互斥單選資料夾（`單選`）與圖層組合預設（膠囊）即時切換，一鍵無損打包 `.psd`。* |

| 11×11 吸色放大鏡與迷你色票卡 | `Alt+G` 黑白明度檢查 × Markdown 筆記 |
| --- | --- |
| ![Sakkan 吸色滴管 11×11 像素放大鏡、色票暫存與畫布迷你色票卡](docs/images/hero-tools.webp)<br>*按 `I` 開啟 11×11 像素放大鏡，快速複製 HEX/RGB 並一鍵貼成畫布色票卡。* | ![Sakkan 黑白明度檢查模式：多張原稿同畫布即時檢視明度層次並排 Markdown 審稿筆記卡](docs/images/hero-inspect.webp)<br>*按 `Alt+G` 跨多張原稿即時檢視黑白明度層次，搭配無限畫布上的 Markdown 審稿筆記卡。* |

---

## 支援的 Agent

- **內建自動偵測**（支援 Windows、macOS、Linux）：
  - **Claude Code**（Anthropic CLI）
  - **Codex**（OpenAI CLI）
  - **pi**（開源終端 coding agent）
  - **agy**（Antigravity CLI，透過官方原版 `agy acp` 介面執行）
- **外部 Agent**：右鍵選單「**接上其他 agent**」預設提供固定入口「**跟隨目前畫布**」（`/mcp/active`），點「**複製 MCP JSON**」貼入 **Antigravity（`~/.gemini/config/mcp_config.json`）**、**Cursor**、**Claude Desktop** 或任何支援 Streamable HTTP 的 MCP 用戶端，**設定一次即可永久通用**（亦支援切換「**只限這個作品**」做單一作品隔離）。內建 `agy acp` 與外部標準 MCP 皆為官方支援的擴充路徑。

## 功能一覽

- **無限畫布與多媒體**
  - 拖放或貼上 **圖片（PNG/JPG/WebP）、PSD/PSB、影片（MP4/WebM）、SVG、動圖、HTML 網頁（單檔或資料夾）、Markdown 文件（`.md`）**
  - 版本切換、刪除復原、逐筆歷史面板、多選（`Ctrl`/`Shift` 點選與 `Shift` 框選）、分組與排整齊、吸附對齊輔助線與點格、自訂背景與底紋
  - 影片原地播放與定格成圖；HTML 網頁與 Markdown 文件卡於本機沙盒原地互動；支援畫布內互動式拉桿**對比卡**
- **PSD／PSB 分層引擎與畫布重疊活圖層**
  - 原生解析 `.psd`/`.psb`（27 種 PS 混合模式、雙遮罩、剪裁遮色片、圖層資料夾、互斥單選差分組、圖層組合預設（膠囊）、五種圖層合併與一鍵還原原檔），由 WebGL2 合成器即時呈現
  - 畫布上任意兩張以上圖片只要重疊即可自動浮出同款**重疊圖層面板**，支援混合模式、剪裁遮色片、原地合併、另存組合與無損打包成原生 `.psd`
- **畫師檢視與精修工具**
  - **黑白明度檢查**（`Alt+G`）與 **水平鏡像翻轉**（`Alt+H`），純檢視不改動原圖與座標
  - **軟邊遮罩橡皮擦**（非破壞性遮罩，貫通畫布即時預覽、截圖、PNG 匯出與 `.psd` 原生遮罩）
  - **局部框選裁切**（`自由`／`1:1`／`3:4`／`16:9`，直接剪出新圖卡）
  - **吸色滴管放大鏡**（`I`，11×11 像素放大、HEX／RGB 複製、一鍵貼成迷你色票卡）
  - **畫布快速搜尋定位**（`Ctrl+K` / `⌘K`，搜尋圖卡、備註、群組、對話與 PSD 圖層）
- **多 Agent 協作**
  - 氣泡即時顯示 Agent 思考／工具呼叫進度，支援 `/` 指令與技能選單、每段對話獨立選擇模型與思考強度
  - 權限與輸入詢問卡（支援工具批准、單選、自由文字、密碼與數值輸入，敏感內容不落盤）
  - **換 Agent 交接摘要**；自訂使用者名稱與圓形裁切頭像、介面縮放（50%～400%）、氣泡大小、新產出方位與完整自訂快捷鍵／滑鼠操作

## 安裝

### 方式一：免安裝懶人包（Portable ZIP，推薦畫師與新手）

前往 [GitHub Releases](https://github.com/1756141021/sakkan/releases) 下載對應系統的最新壓縮檔（`Sakkan-*-win-x64.zip` / `darwin-arm64.zip` / `linux-x64.zip`）——**內建 Node.js 22 執行環境，免裝 Git、免裝 Node、免打終端機指令**：

- **Windows**：解壓後直接**雙擊 `sakkan.cmd`**，自動開啟瀏覽器並登入。
- **macOS**：解壓後直接**雙擊 `Sakkan.command`**（首次開啟若遇到系統未簽章提示，右鍵點「打開」即可）。
- **Linux**：解壓後在資料夾中執行 `./sakkan --open`。

> **設定保存方式**：懶人包預設將資料夾設定儲存在系統設定目錄中，日後下載新版 ZIP 替換時不會遺失原有設定；若希望整包放進隨身碟隨插即用，只要在解壓後的資料夾內放一個 `config.json` 就會改用同目錄設定。

### 方式二：從原始碼建置（開發者）

需要 **Node.js 22.13 以上** 與 **pnpm**（若尚未安裝 pnpm，執行 `corepack enable` 即可自動啟用專案指定版本）。

> **提示**：HTML 網頁與 Markdown 文件卡的靜態縮圖快照會嘗試呼叫本機已安裝的 Chrome 或 Edge；若電腦未安裝瀏覽器引擎，畫布其餘功能仍可正常運作，且雙擊仍可原地互動。

```bash
git clone https://github.com/1756141021/sakkan.git
cd sakkan/app
pnpm install
pnpm build
```

## 啟動與首次設定

伺服器只監聽本機 **`127.0.0.1:8800`**（主服務）與 **`127.0.0.1:8801`**（網頁與 Markdown 文件沙盒）。

### 日常啟動（推薦）

- **Windows**：在檔案總管直接**雙擊 `sakkan.cmd`**（自動開啟瀏覽器並登入），或在終端機執行：
  ```powershell
  .\sakkan.cmd --open
  ```
- **macOS**：懶人包直接**雙擊 `Sakkan.command`**；原始碼版或終端機執行 `./sakkan --open`。
- **Linux**：
  ```bash
  ./sakkan --open
  ```

首次啟動（尚無 `config.json`）時，畫面會開啟「**設定資料夾**」精靈，讓你指定：
1. **agent 的環境資料夾**：Agent 工作與讀取設定／技能（如 `CLAUDE.md`、`AGENTS.md`）的目錄（須為已存在的資料夾；若尚未設定 AI 規則，先任選一個現有工作資料夾即可）
2. **作品資料夾**：所有作品的存放位置（不存在時會自動建立）

原始碼版的設定會儲存在專案根目錄的 `config.json`（懶人包預設存在系統設定目錄，升級新版不遺失），日後皆可在右上角「設定 → 資料夾」隨時調整。

### 進階啟動參數

- 不自動開瀏覽器（只在終端印出一次性登入網址）：省略 `--open` 直接執行 `.\sakkan.cmd` 或 `./sakkan`
- 指定單次環境資料夾（**僅本次覆蓋 `config.json`，不會改寫設定檔**；目標資料夾須已存在，程式會在其中自動建立 `SakkanWorks/`）：
  ```bash
  ./sakkan --env /path/to/workspace --open
  ```
- 除錯模式（逐行印出請求、MCP 工具、Agent 行為與按鍵判斷，並寫入 `<作品資料夾>/.sakkan/logs/debug-<yyyyMMdd-HHmmss>.log`）：
  ```bash
  ./sakkan --debug --open
  ```

## 常用操作

所有快捷鍵與滑鼠手勢皆可在右上角「**設定 → 快捷鍵和滑鼠**」自由修改（畫布上按 `?` 可直接開啟）。

| 操作 | Windows / Linux | macOS |
| --- | --- | --- |
| 平移畫布 | 左鍵拖曳空白處，或 `Space` + 左鍵拖曳 | 同左 |
| 縮放畫布 | 滾輪（`Ctrl` + `=` / `-` / `0`） | 滾輪或雙指（`⌘` + `=` / `-` / `0`） |
| 選取／移動／縮放物件 | 左鍵點選、拖曳、拉四角（`Shift` 自由縮放） | 同左 |
| 多選物件 | `Ctrl` / `Shift` + 左鍵點選，或 `Shift` + 左鍵框選 | `⌘` / `Shift` + 左鍵點選，或 `Shift` + 左鍵框選 |
| 選取並跟 Agent 說話 | 右鍵點一下，或右鍵拖曳畫選區（`Ctrl` + 右鍵加選） | 右鍵（雙指點按）點選或拖曳（`⌘` + 右鍵加選） |
| 建組／解散 | `Ctrl+G` / `Ctrl+Shift+G` | `⌘G` / `⌘⇧G` |
| 復原／重做 | `Ctrl+Z` / `Ctrl+Shift+Z`（或 `Ctrl+Y`） | `⌘Z` / `⌘⇧Z` |
| 刪除 | 中鍵點一下，或選中後按 `Delete` | 選中後按 `Delete` |
| 畫布快速搜尋 | `Ctrl+K` | `⌘K` |
| 黑白明度／水平翻轉 | `Alt+G` / `Alt+H` | `⌥G` / `⌥H` |
| 吸色滴管 | `I` | `I` |
| 操作網頁或 Markdown 卡 | 雙擊物件原地互動，`Esc` 退出 | 同左 |

## 給 AI Agent 的 MCP 接口

內建 Agent 會自動接上目前作品的 MCP（其中 `agy` 透過官方原版 `agy acp` 介面整合）。外部 Agent（如 **Antigravity**、**Cursor**、**Claude Desktop** 或任何支援 Streamable HTTP 的 MCP 用戶端）只需設定一次即可永久通用：

1. 在畫布右鍵點「**接上其他 agent**」→ 維持預設「**跟隨目前畫布**」→ 點「**複製 MCP JSON**」。
2. 貼進 **Antigravity（`~/.gemini/config/mcp_config.json`）**、**Cursor** 或 **Claude Desktop** 的 MCP 設定檔即可——之後每次切換作品，固定入口 `http://127.0.0.1:8800/mcp/active` 會自動跟隨你目前開啟的畫布，不必重複修改設定檔。連上後呼叫 `sakkan_info` 即可取得精簡版完整操作指南。

```json
{
  "mcpServers": {
    "sakkan": {
      "url": "http://127.0.0.1:8800/mcp/active",
      "headers": {
        "Authorization": "Bearer <token>"
      }
    }
  }
}
```

> **單一作品隔離模式**：若希望限制某位外部 Agent 只能存取特定一張畫布，可在同一個彈窗改切「**只限這個作品**」，改用該作品專屬的隔離網址與 Token（`/mcp/works/<work_id>/agents/<agent_id>`）。

畫布本身是開放的——你開放給 Agent 的生圖、修圖、寫網頁或本機腳本工具越多，它的能力上限就越高，並統一透過這 23 個 MCP 工具呈現結果：

| 想做什麼 | 可用工具 |
| --- | --- |
| 了解畫布與看圖 | `sakkan_info`、`list_canvas`、`get_item`、`view_image`（裁切、含標註、PSD 圖層／組合，並回傳原檔路徑） |
| 放素材、出新版與對比 | `place_item`（圖／PSD／影片／SVG／動圖／HTML 網頁或資料夾／Markdown）、`add_version`（保留歷史出新版）、`add_layer`（對齊疊圖／局部測試）、`create_compare_card`（互動 A/B 拉桿對比卡） |
| 寫備註與畫標記 | `add_note`（Markdown 備註，可附於物件旁並加上筆畫、橢圓、箭頭或文字標記，任何權限皆可用） |
| 操作 PSD 與重疊圖層 | `inspect_psd` → `edit_psd`（原生 PSD 圖層／組合／合併／重置）；`update_item`（設定畫布重疊混合模式／不透明度／剪裁／資料夾／組合）＋ `stack_canvas_images`（展平 PNG 或打包 `.psd`） |
| 整理畫布物件 | `arrange`、`update_item`、`group_items`、`ungroup`、`set_layer`（調整畫布物件前後層與顯示／隱藏）、`duplicate_item`、`archive_item` |
| 收發留言與狀態 | `get_feedback`（外部接入用 `claim: true`）、`reply`、`resolve`、`set_status`（內建託管回合結束時會自動回覆並結案） |

## 作品怎麼存

一張畫布就是一個作品，所有改動自動存檔。每個作品在作品資料夾內各自獨立（如 `2026-12-01_1430_k3f9q2/`），內含 SQLite 資料庫 `work.db`、縮圖 `cover.webp`、原檔 `images/` 與留言截圖 `selections/`。資料夾與內部檔名僅使用英數字，作品名稱與中文原檔名記於資料庫中；備份或搬家直接複製作品資料夾即可，手動複製出的副本會自動從複製時刻分岔 Agent 記憶。封存的項目不會自動刪除。

## 開發

程式採 pnpm workspace，分為 `shared`（共用 schema 與契約）、`server`（後端與 MCP）、`web`（畫布前端）三個套件：

```bash
cd app
pnpm dev   # 同時啟動前端（5173）與後端（8800），讀取專案根目錄 config.json（若無則開啟設定精靈）
```

若開發時想隔離測試環境、不動用現有 `config.json`，可分兩個終端啟動並傳入 `--env`（目標資料夾須已存在）：

```bash
# 終端 1：後端（8800）
cd app
pnpm --filter @sakkan/shared build
pnpm --filter @sakkan/server dev -- --env /path/to/test-env

# 終端 2：前端（5173）
cd app
pnpm --filter @sakkan/web dev
```

常用檢查指令（在 `app/` 目錄執行）：

```bash
pnpm format           # Prettier 排版
pnpm format:check     # 檢查排版
pnpm -r typecheck     # 三套件型別檢查
pnpm -r build         # 三套件建置
pnpm -r test          # 執行測試
```

## 技術與授權

- **技術棧**：Node.js 22.13+ + TypeScript；後端 Fastify、`node:sqlite`、sharp、ag-psd；前端 React、Vite、react-konva、WebGL2、Zustand。
- **專案授權**：本專案採用 **GNU AGPL-3.0-or-later** 開源授權，詳見 [LICENSE](LICENSE)；依 AGPL-3.0 第 7 條附帶對 `@anthropic-ai/claude-agent-sdk` 與本機 AI Agent CLI 的連結例外許可，詳見 [LICENSE-EXCEPTION.md](LICENSE-EXCEPTION.md)。
- **素材授權**：預設背景的花草插畫由 [florilegium](https://github.com/kevinraymond/florilegium) 產生（MIT 授權），授權全文見 `app/web/public/backgrounds/LICENSE-florilegium.txt`。
