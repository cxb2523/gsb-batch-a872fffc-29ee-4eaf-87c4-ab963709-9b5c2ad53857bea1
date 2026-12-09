# Sakkan (作鑑)

> **IMAGE**NATION IS ALL YOU NEED

[繁體中文](README.md) · [简体中文](README.zh-CN.md) · [English](README.en.md) · [日本語](README.ja.md) · [한국어](README.ko.md)

> **UI Language**: The app interface is currently in Traditional Chinese (繁體中文). Icons, shortcuts, and all 23 MCP tools are language-agnostic—you can prompt agents in English or any language.

**Stop tossing images into a chat box and hoping for the best.**  
Sakkan is a local-first infinite canvas for visual review and co-creation where you and multiple AI agents share the same visual workspace and **talk directly on the artwork**.

**Sakkan ships with no built-in image generator and locks you into no single AI vendor**—it focuses purely on perfecting viewing, comparing, layering, annotating, and communicating. **The more tools you open up to your agent—image generators, editors, MCP servers, scripts, or skills (NovelAI, ComfyUI, Seedream, Gemini, OpenAI, Photoshop/Python scripts, etc.)—the higher the AI's capability ceiling on this canvas**, while all 23 built-in MCP tools place every result straight back onto your workspace.

![Sakkan infinite canvas: right-click region #1 selection on the sunset conservatory artwork with AI comment bubble and moonlit starry sea result](docs/images/hero-review.webp)
*Right-drag region `#1` to talk directly on the artwork—crops, coordinates, and file paths are sent automatically, with the new render placed right beside the original.*

---

## 3-Minute Quick Start

You only need three moves:

1. **Drop your assets in**  
   Drag images, `.psd`/`.psb` files, videos, SVGs, HTML pages, or Markdown docs onto the canvas—or paste directly with `Ctrl+V` / `⌘V`.
2. **Point at the canvas and talk to an AI**  
   **Right-click** any item or **right-drag** a region, pick an agent (or choose **Connect another agent** (`接上其他 agent`) for any external MCP client), and leave feedback just like marking up a draft. Sakkan automatically sends the cropped region, annotations, coordinates, and original file path—and the agent replies right inside the same bubble.
3. **Composite, compare, and ship on the spot**  
   - **Overlap any two images** to automatically bring up the **live layer panel** (blend modes, clipping masks, exclusive variant groups, soft-edge mask eraser, and one-click lossless `.psd` export).
   - Flip through versions or drag an **interactive A/B compare card**, check grayscale values (`Alt+G`), flip horizontally (`Alt+H`), pick colors (`I`), or jump anywhere—including nested PSD layers—with `Ctrl+K` / `⌘K`.

### An Open Workbench, Not a Rigid Workflow

- **Visual review & rapid iteration**: Circle lighting or anatomy tweaks, let multiple agents produce variants in parallel, and compare them side by side.
- **Lightweight compositing & variants**: Drop in native `.psd` files to toggle expressions and layer comps in real time, or stack loose images on the canvas and export a clean `.psd`.
- **Cross-media prototyping**: Place concept art, live local HTML pages, video frames, and Markdown notes side by side—double-click to interact in place.
- **Seamless multi-agent handoff**: Summarize progress and relevant assets instantly to switch agents mid-canvas; Claude Code and pi also support handing off directly to your terminal.

> **Why doesn't a stock AI turn the sunset into moonlight out of the box?**  
> Because Sakkan intentionally ships without a built-in image generator—**the more tools you open up to your agent, the higher its capability ceiling on this canvas**:
> - **Zero-plugin Day-1 ready**: Even before connecting any image generator, a stock agent can immediately critique artwork, draw red-pen arrows and circles directly on the canvas (`add_note`), iterate live on local HTML/UI prototypes, organize layers, and build interactive A/B slider compare cards.
> - **Plug in any generator or editor to unlock the full loop**: Give your agent access to any image-gen/editing MCP server or local script (NovelAI, ComfyUI, Seedream, Gemini, OpenAI, Photoshop/Python scripts, etc.) to unlock full select → render → compare workflows right on the canvas.

### Starter Workflow Recipes

- [Zero-Plugin Day-1 Workflows: Live HTML Iteration & AI Red-Pen Critique](docs/recipes/01-day1-web-and-critique.md)
- [Connecting AI Image Generation & Editing Tools (Sunset → Moonlight Workflow)](docs/recipes/02-ai-image-workflow.md)
- [Hybrid Painting Round-Trip: Live Overlap Layers & Native `.psd` ↔ Photoshop / CSP](docs/recipes/03-psd-hybrid-painting.md)

### Visual Highlights

| Interactive A/B Slider Compare Card | Live Overlap Layers, Exclusive Variant Groups & `.psd` Pack |
| --- | --- |
| ![Sakkan interactive A/B slider compare card on canvas: golden sunset vs pixel-aligned moonlight](docs/images/hero-compare.webp)<br>*Drag the split bar, follow cursor, zoom into details, or press `S` to swap right on the canvas.* | ![Sakkan live overlap layer panel with Multiply lineart, exclusive variant folder, layer comps, and one-click PSD pack](docs/images/hero-layers.webp)<br>*Multiply lineart, exclusive variant groups, and layer comps—switch variants live and pack to `.psd` in one click.* |

| 11×11 Eyedropper Loupe & Swatch Card | `Alt+G` Grayscale Value Check × Markdown Notes |
| --- | --- |
| ![Sakkan 11×11 pixel eyedropper loupe, swatch tray, and mini canvas swatch card](docs/images/hero-tools.webp)<br>*Press `I` for an 11×11 pixel loupe, copy HEX/RGB, and pin mini swatch cards onto the canvas.* | ![Sakkan Alt+G grayscale value check across multiple illustrations side by side with a live Markdown review note card](docs/images/hero-inspect.webp)<br>*Toggle `Alt+G` to inspect tonal values across multiple artworks alongside live Markdown review notes.* |

---

## Supported Agents

- **Built-in auto-detection** (Windows, macOS, Linux):
  - **Claude Code** (Anthropic CLI)
  - **Codex** (OpenAI CLI)
  - **pi** (open-source terminal coding agent)
  - **agy** (Antigravity CLI, running the official unmodified `agy acp`)
- **External agents**: Right-click → **Connect another agent** (`接上其他 agent`) defaults to **Follow active canvas** (`跟隨目前畫布`, `/mcp/active`)—click **Copy MCP JSON** (`複製 MCP JSON`) and paste once into **Antigravity (`~/.gemini/config/mcp_config.json`)**, **Cursor**, **Claude Desktop**, or any Streamable HTTP MCP client (with an optional **This work only** (`只限這個作品`) toggle for single-work isolation). Built-in `agy acp` and external standard MCP are both officially supported extension paths.

## Key Features

- **Infinite Canvas & Multi-Media**: Drag/paste PNG/JPG/WebP, PSD/PSB, MP4/WebM, SVG, animated images, HTML (single file or folder), and Markdown (`.md`). Includes version switching, undo/redo, step-by-step history, multi-select, grouping & auto-arrange, snap guides, custom backgrounds, in-place video playback/frame capture, local sandboxed HTML/Markdown, and interactive A/B slider **compare cards**.
- **Native PSD/PSB Engine & Live Overlap Layers**: WebGL2 compositor supporting 27 Photoshop blend modes, dual masks, clipping masks, layer folders, exclusive variant groups, layer comps, five merge modes, and one-click reset. Overlapping any 2+ canvas images opens the same live layer panel with lossless `.psd` export.
- **Artist Inspection & Retouching Tools**:
  - **Grayscale value check** (`Alt+G`) & **horizontal flip** (`Alt+H`) — view-only, never mutates files or coordinates
  - **Soft-edge mask eraser** — non-destructive masks carried through live canvas preview, screenshots, PNG export, and native `.psd` masks
  - **Region crop** (`Free` / `1:1` / `3:4` / `16:9`, outputs a new image card)
  - **Eyedropper loupe** (`I`, 11×11 pixel zoom, `HEX` / `RGB` copy, one-click canvas swatch card)
  - **Spotlight search** (`Ctrl+K` / `⌘K` across items, notes, groups, threads, and PSD layers)
- **Multi-Agent Collaboration**: Live thinking/tool-call bubbles, `/` commands & skills, per-session model & effort selection, interactive permission/input cards (secrets never persisted), one-click agent handoff summary, custom display name/avatar, 50%–400% UI scale, and fully customizable keyboard/mouse bindings.

## Installation

### Option A: Portable ZIP (Recommended for Artists & Non-Developers)

Download the latest archive for your OS from [GitHub Releases](https://github.com/1756141021/sakkan/releases) (`Sakkan-*-win-x64.zip`, `darwin-arm64.zip`, or `linux-x64.zip`)—**Node.js 22 is bundled inside, so there is no Git, no Node, and no terminal setup**:

- **Windows**: Unzip and double-click **`sakkan.cmd`** to launch and open your browser automatically.
- **macOS**: Unzip and double-click **`Sakkan.command`** (on first launch, if macOS warns about an unsigned launcher, right-click → **Open**).
- **Linux**: Unzip and run `./sakkan --open`.

> **Settings & upgrades**: The Portable ZIP saves folder settings in your OS config directory by default, so upgrading to a newer ZIP keeps your setup intact. For full USB portability, drop a `config.json` directly inside the unzipped folder.

### Option B: Build from Source (Developers)

Requires **Node.js 22.13+** and **pnpm** (if `pnpm` isn't installed yet, run `corepack enable` to activate the workspace version).

> **Note**: Static thumbnail snapshots for HTML pages and Markdown cards use a locally installed Chrome or Edge if available. Without one, all other canvas features work normally and double-clicking still opens cards interactively.

```bash
git clone https://github.com/1756141021/sakkan.git
cd sakkan/app
pnpm install
pnpm build
```

## Launch & First-Time Setup

Sakkan binds strictly to localhost: **`127.0.0.1:8800`** (main app) and **`127.0.0.1:8801`** (HTML & Markdown sandbox).

- **Windows**: Double-click **`sakkan.cmd`** in Explorer (opens your browser and signs in automatically), or run:
  ```powershell
  .\sakkan.cmd --open
  ```
- **macOS**: Double-click **`Sakkan.command`** in the Portable ZIP, or run `./sakkan --open` in Terminal.
- **Linux**:
  ```bash
  ./sakkan --open
  ```

On first launch (no `config.json` yet), the **Folder Setup** (`設定資料夾`) screen asks for:
1. **Agent environment folder**: Where agents run and load configs/skills (e.g. `CLAUDE.md`, `AGENTS.md`). Must already exist; if you haven't set up agent configs yet, pick any existing working directory.
2. **Works folder**: Where your canvases and assets live (created automatically if it doesn't exist).

Source checkouts store settings in `config.json` at the repo root (Portable ZIP defaults to your OS config directory so updates preserve settings); both can be changed anytime in **Settings → Folders** (`設定 → 資料夾`).

### Launch Flags

- Print the one-time login URL without opening a browser: omit `--open` (`.\sakkan.cmd` or `./sakkan`)
- Override the environment folder for a single run (**does not modify `config.json`**; target folder must already exist and `SakkanWorks/` is created inside automatically):
  ```bash
  ./sakkan --env /path/to/workspace --open
  ```
- Debug logging (logs requests, MCP calls, agent activity, and input matching to `<works>/.sakkan/logs/debug-<timestamp>.log`):
  ```bash
  ./sakkan --debug --open
  ```

## Default Controls

All bindings can be customized in **Settings → Shortcuts & Mouse** (`設定 → 快捷鍵和滑鼠`, or press `?` on the canvas).

| Action | Windows / Linux | macOS |
| --- | --- | --- |
| Pan canvas | Left-drag blank area, or `Space` + left-drag | Same |
| Zoom | Mouse wheel (`Ctrl` + `=` / `-` / `0`) | Wheel or pinch (`⌘` + `=` / `-` / `0`) |
| Select / move / resize | Left-click, drag, drag corners (`Shift` free resize) | Same |
| Multi-select | `Ctrl` / `Shift` + click, or `Shift` + drag marquee | `⌘` / `Shift` + click, or `Shift` + drag marquee |
| Select & talk to agent | Right-click, or right-drag region (`Ctrl` + right-click to add) | Secondary-click or drag (`⌘` + secondary-click to add) |
| Group / Ungroup | `Ctrl+G` / `Ctrl+Shift+G` | `⌘G` / `⌘⇧G` |
| Undo / Redo | `Ctrl+Z` / `Ctrl+Shift+Z` (or `Ctrl+Y`) | `⌘Z` / `⌘⇧Z` |
| Delete | Middle-click, or select + `Delete` | Select + `Delete` |
| Quick search | `Ctrl+K` | `⌘K` |
| Grayscale / Flip horizontal | `Alt+G` / `Alt+H` | `⌥G` / `⌥H` |
| Eyedropper | `I` | `I` |
| Interact with HTML / Markdown | Double-click item, `Esc` to exit | Same |

## MCP Interface for AI Agents

Built-in agents connect automatically to the active work (`agy` integrates via the official unmodified `agy acp`). For external agents (**Antigravity**, **Cursor**, **Claude Desktop**, or any Streamable HTTP MCP client), set it up once and use it across every canvas:

1. Right-click the canvas → **Connect another agent** (`接上其他 agent`) → keep the default **Follow active canvas** (`跟隨目前畫布`) → click **Copy MCP JSON** (`複製 MCP JSON`).
2. Paste once into **Antigravity (`~/.gemini/config/mcp_config.json`)**, **Cursor**, or **Claude Desktop**. The fixed workspace endpoint `http://127.0.0.1:8800/mcp/active` automatically follows whichever work you currently have open—no re-editing config when switching canvases. Call `sakkan_info` after connecting for a compact full guide.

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

> **Single-work isolation**: Prefer restricting an external agent to one specific canvas? Switch the toggle in the same popover to **This work only** (`只限這個作品`) for a dedicated per-work URL and scoped token (`/mcp/works/<work_id>/agents/<agent_id>`).

All **23 MCP tools** at a glance—the more generation, editing, or scripting tools you give your agent, the further these canvas primitives take it:

| Goal | Tools |
| --- | --- |
| Inspect canvas & images | `sakkan_info`, `list_canvas`, `get_item`, `view_image` (crops, annotations, PSD layers/comps, original file paths) |
| Place assets, versions & compare | `place_item` (image/PSD/video/SVG/HTML/Markdown), `add_version`, `add_layer`, `create_compare_card` |
| Notes & visual marks | `add_note` (Markdown note with pen, ellipse, arrow, or text marks—available under all permission levels) |
| PSD & overlap layers | `inspect_psd`, `edit_psd`; `update_item` (overlap blend mode/opacity/clipping/folders/comps) + `stack_canvas_images` (flatten PNG or export `.psd`) |
| Organize canvas | `arrange`, `update_item`, `group_items`, `ungroup`, `set_layer`, `duplicate_item`, `archive_item` |
| Feedback & status | `get_feedback` (`claim: true` for external agents), `reply`, `resolve`, `set_status` |

## Storage

One canvas = one self-contained work folder (e.g. `2026-12-01_1430_k3f9q2/`) with `work.db` (SQLite), `cover.webp`, original files in `images/`, and selection captures in `selections/`. Changes auto-save. Back up or move a work simply by copying its folder—copied works automatically fork agent memory from that point. Archived items are never auto-deleted.

## Development

Monorepo using pnpm workspaces (`shared`, `server`, `web`):

```bash
cd app
pnpm dev   # Starts web (5173) and server (8800) using root config.json (or Setup Wizard if absent)
```

To develop against an isolated environment without touching `config.json`, start server and web in two terminals with `--env` (target folder must already exist):

```bash
# Terminal 1: backend (8800)
cd app
pnpm --filter @sakkan/shared build
pnpm --filter @sakkan/server dev -- --env /path/to/test-env

# Terminal 2: frontend (5173)
cd app
pnpm --filter @sakkan/web dev
```

Checks (run inside `app/`):

```bash
pnpm format           # Format with Prettier
pnpm format:check     # Verify formatting
pnpm -r typecheck     # Typecheck all packages
pnpm -r build         # Build all packages
pnpm -r test          # Run test suites
```

## Tech Stack & License

- **Stack**: Node.js 22.13+ + TypeScript; Fastify, `node:sqlite`, sharp, ag-psd; React, Vite, react-konva, WebGL2, Zustand.
- **License**: **GNU AGPL-3.0-or-later** — see [LICENSE](LICENSE), with an AGPL-3.0 Section 7 linking exception for `@anthropic-ai/claude-agent-sdk` and local AI agent CLIs in [LICENSE-EXCEPTION.md](LICENSE-EXCEPTION.md).
- **Asset Attribution**: Default botanical background illustrations are generated by [florilegium](https://github.com/kevinraymond/florilegium) (MIT License; see `app/web/public/backgrounds/LICENSE-florilegium.txt`).
