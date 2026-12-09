// Tiny static file server for running the page in a browser. Zero deps.
// Usage: node test/harness/serve.mjs <repoRoot> [port]
import http from "node:http";
import fs from "node:fs";
import path from "node:path";

const root = path.resolve(process.argv[2] || ".");
const wantPort = Number(process.argv[3] || 0);

const mime = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".png": "image/png",
  ".json": "application/json"
};

const server = http.createServer((req, res) => {
  const url = decodeURIComponent((req.url || "/").split("?")[0]);
  const file = url === "/" ? "index.html" : url.replace(/^\/+/, "");
  const full = path.resolve(root, file);
  if (!full.startsWith(root)) { res.writeHead(403); res.end("forbidden"); return; }
  fs.readFile(full, (err, data) => {
    if (err) { res.writeHead(404, { "content-type": "text/plain" }); res.end("not found"); return; }
    res.writeHead(200, {
      "content-type": mime[path.extname(full).toLowerCase()] || "application/octet-stream",
      "cache-control": "no-store"
    });
    res.end(data);
  });
});

server.listen(wantPort, "127.0.0.1", () => {
  console.log("PORT " + server.address().port);
});
