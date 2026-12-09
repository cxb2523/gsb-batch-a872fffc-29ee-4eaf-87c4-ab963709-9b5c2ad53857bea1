# Sakkan（作鉴）

> **IMAGENATION IS ALL YOU NEED**

[繁體中文](README.md) · [简体中文](README.zh-CN.md) · [English](README.en.md) · [日本語](README.ja.md) · [한국어](README.ko.md)

**别再把图片丢进聊天窗口里盲改了。**  
Sakkan 是一个运行在本地电脑上的无限画布审稿工作台，让你和多个 AI Agent 站在同一块画布前，**直接指着画面说话**。

**Sakkan 本身不内置生图模型，也不绑定任何一家 AI**——它把“看图、比对、分层、标注、沟通”做到极致。**开放给 Agent 的外部工具、MCP、脚本与技能越多（如 NovelAI、ComfyUI、豆包、Gemini、OpenAI、Photoshop／Python 脚本等），AI 在这块画布上的能力上限就越高**，并统一通过内置的 23 个 MCP 工具把成果直接放回你的画布上。

![Sakkan 无限画布：在夕阳温室原稿上右键框选 #1，直接打开 AI 气泡留言并并排查看月夜星海成品](docs/images/hero-review.webp)
*右键框选局部 `#1` 直接对着画面向 AI 留言，选区截图、坐标与原文件路径自动送达，新版本就摆在身旁。*

---

## 3 分钟上手 Sakkan

你只需要记住三个动作：

1. **丢素材进来**  
   把图片、`.psd`/`.psb`、视频、SVG、HTML 网页或 Markdown 文档直接**拖进画布**（或 `Ctrl+V` / `⌘V` 粘贴）。
2. **指着画面跟 AI 说话**  
   在任意对象或局部区域上**右键点击**或**右键拖拽框选**，选一个 Agent（或点“接上其他 agent”接入外部 MCP 工具），像改稿一样直接留言。Sakkan 会自动把选区截图、标注、坐标和原文件路径交给 AI，处理完直接在同一个气泡里回复。
3. **当场叠图、拉杆、定稿**  
   - 把**两张图叠在一起**，自动浮出**活图层面板**（混合模式、剪贴蒙版、互斥差分分组、软边蒙版橡皮擦，一键无损打包原生 `.psd`）。
   - 用版本切换或**交互式 A/B 拉杆对比卡**比对细节，随时按 `Alt+G` 查黑白明度、`Alt+H` 水平翻转、`I` 吸色贴色卡、`Ctrl+K` 搜索整张画布和 PSD 图层。

### 在这块画布上，没有固定玩法

Sakkan 是一块开放的工作桌面，怎么组合由你决定：

- **视觉审稿与多版迭代**：圈出光影或五官问题，让不同 Agent 同时改出多个版本，拉成对比卡挑出定稿。
- **轻量合成与差分管理**：拖进原生 `.psd` 实时切换表情与差分组合，或把零散素材在画布上重叠合成、擦出软边蒙版再打包 `.psd` 带走。
- **跨媒体原型共创**：插画、开发中的本地 HTML 网页、视频定格和 Markdown 笔记摆在同一视口，双击即可原地交互。
- **多 Agent 无缝接力**：通过“换 Agent 交接摘要”一键整理进度与素材转交另一位 Agent，Claude Code 和 pi 还支持“交给终端”继续对话。

> **为什么刚接上原版 AI，它还不会直接帮我把夕阳改成月夜？**  
> 因为 Sakkan 刻意不内置也不绑定生图模型——**开放给 Agent 的工具越多，AI 在这块画布上的能力上限就越高**：
> - **零插件 Day-1 立刻能用**：还没接任何生图工具前，原版 Agent 马上就能看图提修改建议、用红笔箭头与圈选做视觉批改（`add_note`）、把本地 HTML／UI 原型放上画布视觉迭代、协助管理图层与建立 A/B 拉杆对比卡。
> - **接上生图／修图工具解锁全能力**：只要为 Agent 配上你常用的生图 MCP 或本地脚本（NovelAI、ComfyUI、豆包、Gemini、OpenAI、Photoshop／Python 等），立刻打通完整的画布出图与迭代闭环。

### 实战工作流示例（Recipes）

- [Day-1 零插件工作流：HTML 视觉迭代与 AI 红笔批改](docs/recipes/01-day1-web-and-critique.md)
- [接入 AI 生图／修图工具：复现首图“夕阳 → 月夜”工作流](docs/recipes/02-ai-image-workflow.md)
- [混合绘画往返：活图层与原生 `.psd` ↔ Photoshop / CSP](docs/recipes/03-psd-hybrid-painting.md)

### 实机画面一览

| 交互式 A/B 拉杆对比卡 | 重叠活图层 × 互斥差分与 `.psd` 打包 |
| --- | --- |
| ![Sakkan 画布内交互式 A/B 拉杆对比卡：夕阳与月夜两版光影实时切分比对](docs/images/hero-compare.webp)<br>*在画布内直接拉杆、跟随鼠标、局部放大或按 `S` 键交换比对夕阳与月夜两版。* | ![Sakkan 画布重叠活图层面板：正片叠底线稿、互斥单选差分文件夹、图层复合预设与一键打包 PSD](docs/images/hero-layers.webp)<br>*正片叠底线稿、互斥单选文件夹与图层复合预设实时切换，一键无损打包 `.psd`。* |

| 11×11 吸色放大镜与迷你色卡 | `Alt+G` 黑白明度检查 × Markdown 笔记 |
| --- | --- |
| ![Sakkan 吸色滴管 11×11 像素放大镜、色卡暂存与画布迷你色卡](docs/images/hero-tools.webp)<br>*按 `I` 开启 11×11 像素放大镜，快速复制 HEX/RGB 并一键贴成画布色卡。* | ![Sakkan 黑白明度检查模式：多张原稿同画布实时检视明度层次并排 Markdown 审稿笔记卡](docs/images/hero-inspect.webp)<br>*按 `Alt+G` 跨多张原稿实时检视黑白明度层次，搭配无限画布上的 Markdown 审稿笔记卡。* |

---

## 支持的 Agent

- **内置自动检测**（支持 Windows、macOS、Linux）：
  - **Claude Code**（Anthropic CLI）
  - **Codex**（OpenAI CLI）
  - **pi**（开源终端 coding agent）
  - **agy**（Antigravity CLI，通过官方原版 `agy acp` 接口运行）
- **外部 Agent**：右键菜单“**接上其他 agent**”默认提供固定入口“**跟隨目前畫布**”（跟随当前画布，`/mcp/active`），点击“**複製 MCP JSON**”贴入 **Antigravity（`~/.gemini/config/mcp_config.json`）**、**Cursor**、**Claude Desktop** 或任意支持 Streamable HTTP 的 MCP 客户端，**一次配置即可长期通用**（也支持切到“**只限這個作品**”做单作品隔离）。内置 `agy acp` 与外部标准 MCP 均为官方支持的扩展路径。

## 功能一览

- **无限画布与多媒体**
  - 拖放或粘贴 **图片（PNG/JPG/WebP）、PSD/PSB、视频（MP4/WebM）、SVG、动图、HTML 网页（单文件或文件夹）、Markdown 文档（`.md`）**
  - 版本切换、删除撤销、逐条历史面板、多选（`Ctrl`/`Shift` 点选与 `Shift` 框选）、分组与排整齐、吸附对齐参考线与点阵、自定义背景与底纹
  - 视频原地播放与抽帧成图；HTML 网页与 Markdown 文档卡在本地沙盒原地交互；支持画布内交互式拉杆**对比卡**
- **PSD／PSB 分层引擎与画布重叠活图层**
  - 原生解析 `.psd`/`.psb`（27 种 PS 混合模式、双蒙版、剪贴蒙版、图层文件夹、互斥单选差分分组、图层复合预设、五种图层合并与一键还原原文件），由 WebGL2 合成器实时渲染
  - 画布上任意两张及以上图片只要重叠就会自动浮出同款**重叠图层面板**，支持混合模式、剪贴蒙版、原地合并、另存组合以及无损打包为原生 `.psd`
- **画师检视与精修工具**
  - **黑白明度检查**（`Alt+G`）与 **水平镜像翻转**（`Alt+H`），纯视图检查不改动原图与坐标
  - **软边蒙版橡皮擦**（非破坏性蒙版，贯通画布实时预览、截图、PNG 导出与 `.psd` 原生蒙版）
  - **局部框选裁剪**（`自由`／`1:1`／`3:4`／`16:9`，直接裁出新图卡）
  - **吸色滴管放大镜**（`I`，11×11 像素放大、HEX／RGB 复制、一键贴成迷你色卡）
  - **画布快速搜索定位**（`Ctrl+K` / `⌘K`，搜索图卡、备注、分组、对话与 PSD 图层）
- **多 Agent 协作**
  - 气泡实时显示 Agent 思考与工具调用进度，支持 `/` 命令与技能菜单、每段对话独立选择模型与思考强度
  - 权限与输入询问卡（支持工具审批、单选、自由文本、密码与数值输入，敏感内容不落盘）
  - **换 Agent 交接摘要**；自定义用户名与圆形裁剪头像、界面缩放（50%～400%）、气泡大小、新产出方位与完整自定义快捷键／鼠标操作

## 安装

### 方式一：免安装懒人包（Portable ZIP，推荐画师与新手）

前往 [GitHub Releases](https://github.com/1756141021/sakkan/releases) 下载对应系统的最新压缩包（`Sakkan-*-win-x64.zip` / `darwin-arm64.zip` / `linux-x64.zip`）——**内置 Node.js 22 运行环境，免装 Git、免装 Node、免敲终端命令**：

- **Windows**：解压后直接**双击 `sakkan.cmd`**，自动打开浏览器并登录。
- **macOS**：解压后直接**双击 `Sakkan.command`**（首次打开若遇到系统未签名提示，右键点击“打开”即可）。
- **Linux**：解压后在目录中运行 `./sakkan --open`。

> **配置保存方式**：懒人包默认将文件夹配置保存在系统配置目录中，日后下载新版 ZIP 替换时不会丢失原有配置；如果希望整包放进 U 盘随身携带，只需在解压后的目录中放入 `config.json` 就会改用同目录配置。

### 方式二：从源码构建（开发者）

需要 **Node.js 22.13 及以上** 与 **pnpm**（若尚未安装 pnpm，运行 `corepack enable` 即可自动启用项目指定版本）。

> **提示**：HTML 网页和 Markdown 文档卡的静态缩略图快照会尝试调用本机已安装的 Chrome 或 Edge；如果未安装浏览器引擎，画布其余功能仍可正常使用，双击卡片依旧可以原地交互。  
> **国内镜像加速**：若安装依赖缓慢，可先执行 `pnpm config set registry https://registry.npmmirror.com` 再运行 `pnpm install`。

```bash
git clone https://github.com/1756141021/sakkan.git
cd sakkan/app
pnpm install
pnpm build
```

## 启动与首次设置

服务器仅监听本机 **`127.0.0.1:8800`**（主服务）与 **`127.0.0.1:8801`**（网页与 Markdown 文档沙盒）。

### 日常启动（推荐）

- **Windows**：在文件资源管理器中直接**双击 `sakkan.cmd`**（自动打开浏览器并登录），或在终端运行：
  ```powershell
  .\sakkan.cmd --open
  ```
- **macOS**：懒人包直接**双击 `Sakkan.command`**；源码版或终端运行 `./sakkan --open`。
- **Linux**：
  ```bash
  ./sakkan --open
  ```

首次启动（尚无 `config.json`）时，页面会打开“**设置文件夹**”（`設定資料夾`）向导，让你指定：
1. **agent 的环境文件夹**：Agent 工作及读取配置／技能（如 `CLAUDE.md`、`AGENTS.md`）的目录（须为已存在的文件夹；若还没配置 AI 规则，先任选一个现有工作目录即可）
2. **作品文件夹**：所有作品的存放位置（不存在时会自动创建）

源码版配置保存在项目根目录的 `config.json`（懒人包默认保存在系统配置目录，升级新版不丢失），之后均可在右上角“设置 → 文件夹”随时调整。

### 进阶启动参数

- 不自动打开浏览器（仅在终端打印一次性登录链接）：省略 `--open` 直接执行 `.\sakkan.cmd` 或 `./sakkan`
- 指定单次环境文件夹（**仅本次覆盖 `config.json`，不会改写配置文件**；目标文件夹须已存在，程序会在其中自动创建 `SakkanWorks/`）：
  ```bash
  ./sakkan --env /path/to/workspace --open
  ```
- 调试模式（逐行打印请求、MCP 工具、Agent 行为与按键判断，并写入 `<作品文件夹>/.sakkan/logs/debug-<yyyyMMdd-HHmmss>.log`）：
  ```bash
  ./sakkan --debug --open
  ```

## 常用操作

所有快捷键与鼠标手势都可在右上角“**设置 → 快捷键和鼠标**”自由修改（画布上按 `?` 可直接打开）。

| 操作 | Windows / Linux | macOS |
| --- | --- | --- |
| 平移画布 | 左键拖拽空白处，或 `Space` + 左键拖拽 | 同左 |
| 缩放画布 | 滚轮（`Ctrl` + `=` / `-` / `0`） | 滚轮或双指（`⌘` + `=` / `-` / `0`） |
| 选中／移动／缩放对象 | 左键点击、拖拽、拉四角（`Shift` 自由缩放） | 同左 |
| 多选对象 | `Ctrl` / `Shift` + 左键点选，或 `Shift` + 左键框选 | `⌘` / `Shift` + 左键点选，或 `Shift` + 左键框选 |
| 选中并跟 Agent 说话 | 右键点一下，或右键拖拽画选区（`Ctrl` + 右键加选） | 右键（双指轻点）点选或拖拽（`⌘` + 右键加选） |
| 建组／解散 | `Ctrl+G` / `Ctrl+Shift+G` | `⌘G` / `⌘⇧G` |
| 撤销／重做 | `Ctrl+Z` / `Ctrl+Shift+Z`（或 `Ctrl+Y`） | `⌘Z` / `⌘⇧Z` |
| 删除 | 中键点一下，或选中后按 `Delete` | 选中后按 `Delete` |
| 画布快速搜索 | `Ctrl+K` | `⌘K` |
| 黑白明度／水平翻转 | `Alt+G` / `Alt+H` | `⌥G` / `⌥H` |
| 吸色滴管 | `I` | `I` |
| 操作网页或 Markdown 卡 | 双击对象原地交互，`Esc` 退出 | 同左 |

## 给 AI Agent 的 MCP 接口

内置 Agent 会自动连上当前作品的 MCP（其中 `agy` 通过官方原版 `agy acp` 接口运行）。外部 Agent（如 **Antigravity**、**Cursor**、**Claude Desktop** 或任意支持 Streamable HTTP 的 MCP 客户端）只需配置一次即可长期通用：

1. 在画布右键点击“**接上其他 agent**”→ 保持默认“**跟隨目前畫布**”（跟随当前画布）→ 点击“**複製 MCP JSON**”。
2. 粘贴到 **Antigravity（`~/.gemini/config/mcp_config.json`）**、**Cursor** 或 **Claude Desktop** 的 MCP 配置文件即可——之后你在 Sakkan 里切换作品，固定入口 `http://127.0.0.1:8800/mcp/active` 会自动跟随当前打开的画布，无需重复改配置。连上后调用 `sakkan_info` 即可获取精简版完整操作指南。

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

> **单作品隔离模式**：如果你希望某个外部 Agent 只能访问特定一张画布，可在同一弹窗中切换为“**只限這個作品**”，使用该作品独立的隔离地址与 Token（`/mcp/works/<work_id>/agents/<agent_id>`）。

画布本身是开放的——开放给 Agent 的生图、修图、写网页或本地脚本工具越多，它的能力上限就越高，并统一通过这 23 个 MCP 工具将成果呈现回画布：

| 想做什么 | 可用工具 |
| --- | --- |
| 了解画布与看图 | `sakkan_info`、`list_canvas`、`get_item`、`view_image`（裁剪、含标注、PSD 图层／组合，并返回原文件路径） |
| 放素材、出新版与对比 | `place_item`（图／PSD／视频／SVG／动图／HTML 网页或文件夹／Markdown）、`add_version`（保留历史出新版）、`add_layer`（对齐叠图／局部测试）、`create_compare_card`（交互 A/B 拉杆对比卡） |
| 写备注与画标记 | `add_note`（Markdown 备注，可附在对象旁并加上笔画、椭圆、箭头或文字标记，任何权限皆可用） |
| 操作 PSD 与重叠图层 | `inspect_psd` → `edit_psd`（原生 PSD 图层／组合／合并／重置）；`update_item`（设置画布重叠混合模式／不透明度／剪贴／文件夹／组合）＋ `stack_canvas_images`（拼合 PNG 或打包 `.psd`） |
| 整理画布对象 | `arrange`、`update_item`、`group_items`、`ungroup`、`set_layer`（调整画布对象前后层级与显示／隐藏）、`duplicate_item`、`archive_item` |
| 收发留言与状态 | `get_feedback`（外部接入用 `claim: true`）、`reply`、`resolve`、`set_status`（内置托管回合结束时会自动回复并标记完成） |

## 作品如何存储

一张画布就是一个作品，所有改动自动保存。每个作品在作品文件夹内各自独立（如 `2026-12-01_1430_k3f9q2/`），包含 SQLite 数据库 `work.db`、缩略图 `cover.webp`、原文件 `images/` 与留言截图 `selections/`。文件夹与内部文件名仅使用英文字母与数字，作品名称与中文原文件名记录在数据库中；备份或迁移直接复制作品文件夹即可，手动复制出的副本会自动从复制时刻分叉 Agent 记忆。归档的项目不会自动删除。

## 开发

代码采用 pnpm workspace，分为 `shared`（共享 schema 与协议）、`server`（后端与 MCP）、`web`（画布前端）三个包：

```bash
cd app
pnpm dev   # 同时启动前端（5173）与后端（8800），读取项目根目录 config.json（若无则打开设置向导）
```

如果开发时想隔离测试环境、不影响现有 `config.json`，可分两个终端启动并传入 `--env`（目标文件夹须已存在）：

```bash
# 终端 1：后端（8800）
cd app
pnpm --filter @sakkan/shared build
pnpm --filter @sakkan/server dev -- --env /path/to/test-env

# 终端 2：前端（5173）
cd app
pnpm --filter @sakkan/web dev
```

常用检查命令（在 `app/` 目录运行）：

```bash
pnpm format           # Prettier 格式化
pnpm format:check     # 检查格式
pnpm -r typecheck     # 三包类型检查
pnpm -r build         # 三包构建
pnpm -r test          # 运行测试
```

## 技术栈与开源协议

- **技术栈**：Node.js 22.13+ + TypeScript；后端 Fastify、`node:sqlite`、sharp、ag-psd；前端 React、Vite、react-konva、WebGL2、Zustand。
- **项目协议**：本项目采用 **GNU AGPL-3.0-or-later** 开源协议，详见 [LICENSE](LICENSE)；依 AGPL-3.0 第 7 条附带对 `@anthropic-ai/claude-agent-sdk` 与本地 AI Agent CLI 的链接例外许可，详见 [LICENSE-EXCEPTION.md](LICENSE-EXCEPTION.md)。
- **素材协议**：默认背景的花草插画由 [florilegium](https://github.com/kevinraymond/florilegium) 生成（MIT 协议），全文见 `app/web/public/backgrounds/LICENSE-florilegium.txt`。
