# 背景圖

`garden-7.webp` 是預設背景，用 [florilegium](https://github.com/kevinraymond/florilegium)（MIT 授權，Copyright (c) 2026 Kevin Raymond，授權全文在 `LICENSE-florilegium.txt`）的 `florilegium-svg.lua` 畫出來的。

產生方式：呼叫 `require("florilegium-svg").page`，參數為 `seed=7`、`paper=240x150`（mm）、`left=80mm`、`right=15mm`、`top=15mm`、`bottom=10mm`、`textend=55mm`、`head=false`、`density=0.35`；用 Chrome 以 3840×2400 繪製，套上 `filter: invert(1) hue-rotate(180deg)` 和 `opacity: .32`，透明底截圖後轉成 WebP。執行程式時不需要 Lua。
