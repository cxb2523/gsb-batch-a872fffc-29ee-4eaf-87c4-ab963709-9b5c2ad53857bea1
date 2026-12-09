// Document card styles live inside the sandboxed page.
export function markdownPage(body: string) {
  return `<!doctype html>
<html lang="zh-Hant"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><base target="_blank"><style>
html { background: #16171a; }
body { margin: 0; padding: 32px 40px; color: #e4e5e8; font: 16px/1.75 "Noto Sans TC", "Microsoft JhengHei", "PingFang TC", sans-serif; overflow-wrap: anywhere; }
p { margin: 0 0 .8em; }
h1, h2, h3, h4, h5, h6 { margin: 1.4em 0 .5em; color: #f4f5f7; font-weight: bold; font-size: 16px; }
h1 { font-size: 28px; }
h2 { font-size: 22px; }
h3 { font-size: 18px; }
h1, h2 { border-bottom: 1px solid #2c2f36; padding-bottom: .3em; }
a { color: #8ab4ff; text-decoration: none; }
a:hover { text-decoration: underline; }
code { font: .9em monospace; background: rgba(255,255,255,.08); border-radius: 4px; padding: 0 .3em; }
pre { background: #0e0f11; border: 1px solid #2c2f36; border-radius: 8px; padding: 12px 16px; overflow-x: auto; font: 13px/1.6 monospace; }
pre code { background: none; padding: 0; font: inherit; }
blockquote { margin: .8em 0; border-left: 3px solid #3a3d45; padding-left: 14px; color: #a9adb6; }
ul, ol { padding-left: 1.5em; }
li + li { margin-top: .25em; }
hr { border: 0; border-top: 1px solid #2c2f36; margin: 1.5em 0; }
.table-scroll { max-width: 100%; overflow-x: auto; }
table { border-collapse: collapse; }
th, td { border: 1px solid #2c2f36; padding: 6px 10px; overflow-wrap: normal; }
th { font-weight: bold; background: rgba(255,255,255,.04); }
img { max-width: 100%; border-radius: 6px; }
</style></head><body>${body}</body></html>`;
}
