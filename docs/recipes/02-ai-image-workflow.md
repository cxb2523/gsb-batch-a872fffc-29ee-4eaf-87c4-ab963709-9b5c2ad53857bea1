# 02 · 接上 AI 生圖與修圖工具（復現夕陽 → 月夜閉環）

> **Connecting AI Image Generation & Editing Tools** — Recreate the hero *Sunset → Moonlight* workflow by pairing your own image MCP server or local script with Sakkan's 23 canvas MCP tools.

## Sakkan 的開放哲學（Open Architecture）

> **為什麼接上原版 AI 後，它不會直接幫我把夕陽改成月夜？**  
> 因為 Sakkan **刻意不內建生圖模型、也不綁定任何一家 AI 或雲端額度**——**你開放給 Agent 的外部工具、MCP、腳本與技能越多，AI 在這塊畫布上的能力上限就越高！**

- **Sakkan 負責把畫布與審稿做到極致**：看圖（`view_image`）、空間圈選（截圖＋`0–1` 座標＋本機原檔路徑）、紅筆批改（`add_note`）、分層合成、版本史（`add_version`）、對齊疊圖（`add_layer`）與互動式 A/B 拉桿（`create_compare_card`）。
- **你的 Agent 負責呼叫無限擴充的創作工具**：自由接上你手邊慣用的 **MCP Server、本機腳本或技能**——例如 **NovelAI**、**ComfyUI**、**豆包（Doubao Seedream）**、**Gemini Image**、**OpenAI `gpt-image-1`**、**fal.ai**，或是 **Photoshop／Python 影像處理腳本**。

只要你的 Agent 能在終端或透過 MCP 產出本機圖片檔，Sakkan 就能在同一個氣泡裡把成果直接擺回畫布（若還沒接生圖工具，也可先用 [`01-day1-web-and-critique.md`](./01-day1-web-and-critique.md) 的零外掛紅筆批改與 HTML 迭代工作流）。

---

## 三步閉環：夕陽溫室 → 月夜星海（The 3-Step Loop）

1. **放入底圖（Drop Base Image）**  
   把原稿、線稿或概念圖直接拖進畫布（或 `Ctrl+V` / `⌘V` 貼上）。
2. **右鍵框選 `#1` 並下達指令（Right-Drag `#1` + Prompt）**  
   在目標局部或整張圖上**右鍵拖曳框選 `#1`**，選擇已配好生修圖工具的 agent，直接像改稿一樣留言：
   ```text
   保留 #1 的構圖與人物姿態，把整體光影從夕陽暖光改繪為星夜滿月冷色調。
   改完後用 place_item 放到旁邊（或 add_version 存為新版），並用 create_compare_card 建立前後對比拉桿。

   Keep the composition and pose in #1, and relight the scene from golden sunset to moonlit starry night.
   Place the result beside the original via place_item (or add_version) and build an interactive slider with create_compare_card.
   ```
3. **Agent 本機出圖並回放畫布（Generate Locally → Return to Canvas）**  
   - Agent 從選區 payload 直接拿到**本機原檔路徑**與選區截圖（需要看細節時可再呼叫 `view_image`）。
   - 呼叫你設定好的本機生修圖 MCP 或 CLI 腳本進行改圖並存成輸出圖檔。
   - 用本機檔案路徑把成品交回 Sakkan：
     - 並排比較：`place_item`（在託管回合省略 `x`/`y` 就會自動順著你的設定擺在留言旁）。
     - 收進同張圖卡版本史：`add_version`（可順手記錄 `source_tool` 與生成參數 `gen_meta`）。
     - 局部精修試疊：`add_layer`（像素對齊疊加，可帶 `0–1` `region` 只露出修改區域）。
     - 一鍵拉桿驗收：`create_compare_card`（把原版與新版做成畫布內互動 A/B 對比卡）。

---

## 即貼即用的 `CLAUDE.md` / `AGENTS.md` 規則片段

把下方精簡規則放進你在 Sakkan「**設定 → 資料夾**」指定的 **agent 環境資料夾**裡的 `CLAUDE.md`（Claude Code）或 `AGENTS.md`（Codex / pi / agy），把 `<your-image-tool>` 換成你的生圖 MCP 或腳本指令即可：

```markdown
## Sakkan Canvas × Local Image Tool
- Read the local original file path from the Sakkan selection payload (call `view_image` first if you need a closer crop or PSD layer preview).
- Generate or edit images with `<your-image-tool>` (e.g. ComfyUI / NovelAI / Seedream / gpt-image-1 / Gemini Image / fal.ai) and write outputs to a local folder.
- Return outputs to Sakkan using an absolute local file path (`{ path: "<absolute-local-path>" }`; avoid base64 for large images):
  - Side-by-side variant: `place_item` (omit `x` and `y` when `place_here` is present).
  - New iteration on the same card: `add_version` (set `source_tool` and optional `gen_meta`).
  - Aligned local patch overlay: `add_layer` (optional normalized `region`).
  - Interactive A/B wipe review: `create_compare_card` with the original and new item/version IDs.
```

---

## 進階玩法（Pro Tips）

- **多模型橫評**：在同一張底圖上開兩個氣泡分派給不同模型／agent 各自改圖，跑完直接用 `create_compare_card` 拉桿挑定稿。
- **外部 MCP 用戶端一次設定永久通用（Antigravity / Cursor / Claude Desktop）**：在畫布右鍵點「**接上其他 agent**」→ 維持預設「**跟隨目前畫布**」→ 點「**複製 MCP JSON**」，貼入 **Antigravity（`~/.gemini/config/mcp_config.json`）**、**Cursor** 或 **Claude Desktop** 一次即可；固定網址 `http://127.0.0.1:8800/mcp/active` 會自動跟隨你目前開啟的畫布（需要單作品嚴格隔離時，可切到「**只限這個作品**」改用 `/mcp/works/<work_id>/agents/<agent_id>`）。內建 `agy` 走官方原版 `agy acp`，外部 Antigravity 走標準 MCP，兩者皆為官方支援路徑，且上述 `place_item`／`add_version`／`create_compare_card` 流程完全一致：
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
- **下一步**：把 AI 產出的零散素材在畫布直接疊層、做差分並打包成原生 `.psd` 帶進 PS / CSP，請看 [`03-psd-hybrid-painting.md`](./03-psd-hybrid-painting.md)。
