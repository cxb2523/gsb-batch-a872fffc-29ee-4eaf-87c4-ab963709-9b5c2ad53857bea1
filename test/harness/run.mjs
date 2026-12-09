// Launches a headless Chromium-based browser, serves the repo, and runs one
// named acceptance scenario. Usage:
//   node test/harness/run.mjs <repoRoot> <scenario> [--browser=<path>]
// Scenarios: accept (behaviour suite), key (real E key), portal, seam.
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { CDP } from "./cdp.mjs";
import { SCENARIOS } from "./scenarios.mjs";

const DEFAULT_BROWSER = process.platform === "win32"
  ? "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe"
  : "chromium";

const sleep = ms => new Promise(r => setTimeout(r, ms));

async function main() {
  const repo = path.resolve(process.argv[2] || ".");
  const scenarioName = process.argv[3] || "accept";
  const scenario = SCENARIOS[scenarioName];
  if (!scenario) throw new Error(`unknown scenario "${scenarioName}"`);

  const browserArg = process.argv.find(a => a.startsWith("--browser="));
  const browserPath = browserArg ? browserArg.slice("--browser=".length) : (process.env.BOXEL_BROWSER || DEFAULT_BROWSER);
  const headless = !process.argv.includes("--headful");

  const stamp = Date.now();
  const outDir = path.resolve("test/harness/out", `run-${stamp}`);
  fs.mkdirSync(outDir, { recursive: true });
  const profile = path.resolve("test/harness/out", `profile-${stamp}`);

  const server = spawn(process.execPath, [path.resolve("test/harness/serve.mjs"), repo], {
    stdio: ["ignore", "pipe", "inherit"]
  });
  const port = await new Promise((resolve, reject) => {
    server.stdout.on("data", d => {
      const m = String(d).match(/PORT (\d+)/);
      if (m) resolve(Number(m[1]));
    });
    setTimeout(() => reject(new Error("server did not start")), 5000);
  });

  const debugPort = 9200 + (stamp % 400);
  const browser = spawn(browserPath, [
    headless ? "--headless=new" : "",
    "--no-first-run",
    "--no-default-browser-check",
    "--disable-extensions",
    "--disable-background-networking",
    "--disable-sync",
    "--use-angle=swiftshader",
    "--enable-unsafe-swiftshader",
    "--remote-debugging-port=" + debugPort,
    "--user-data-dir=" + profile,
    "--window-size=1280,800",
    "--hide-scrollbars",
    "about:blank"
  ].filter(Boolean), { stdio: "ignore" });

  let cdp;
  let failed = false;
  try {
    cdp = await CDP.attach(debugPort);
    await cdp.send("Page.enable");
    await cdp.send("Runtime.enable");
    await cdp.send("Log.enable");
    await cdp.send("Emulation.setDeviceMetricsOverride", {
      width: 1280, height: 800, deviceScaleFactor: 1, mobile: false
    });

    await cdp.send("Page.addScriptToEvaluateOnNewDocument", {
      source: `(function(){
        const counts = window.__glCounts = { create: {}, delete: {}, live: {} };
        const wrap = (proto, names) => {
          for (const n of names) {
            const orig = proto[n];
            if (!orig) continue;
            const kind = n.startsWith("create") ? "create" : "delete";
            const base = n.replace(/^create|^delete/, "");
            proto[n] = function(...a) {
              const r = orig.apply(this, a);
              counts[kind][base] = (counts[kind][base] || 0) + 1;
              counts.live[base] = (counts.live[base] || 0) + (kind === "create" ? 1 : -1);
              return r;
            };
          }
        };
        wrap(WebGL2RenderingContext.prototype, [
          "createBuffer","deleteBuffer","createVertexArray","deleteVertexArray",
          "createTexture","deleteTexture","createProgram","deleteProgram",
          "createFramebuffer","deleteFramebuffer","createRenderbuffer","deleteRenderbuffer"
        ]);
      })();`
    });

    const logs = [];
    cdp.on("Runtime.exceptionThrown", p => {
      const d = p.exceptionDetails;
      logs.push("EXCEPTION: " + ((d.exception && d.exception.description) || d.text));
    });
    cdp.on("Log.entryAdded", p => {
      if (p.entry.level === "error") logs.push("log.error: " + p.entry.text);
    });

    await cdp.send("Page.navigate", { url: `http://127.0.0.1:${port}/index.html` });

    let ready = false;
    for (let i = 0; i < 150; i++) {
      await sleep(200);
      ready = await cdp.eval("!!window.__boxel");
      if (ready) break;
    }
    if (!ready) throw new Error("page never exposed __boxel (boot failed)\n" + logs.join("\n"));

    const ctx = { cdp, outDir, sleep, repo, logs };
    const results = await scenario(ctx);
    console.log(`\nSCENARIO ${scenarioName}: ${results.filter(r => r.ok).length}/${results.length} checks passed`);
    console.log("Screenshots: " + outDir);
    if (logs.length) console.log("Browser errors:\n" + logs.join("\n"));
    failed = results.some(r => !r.ok);
  } finally {
    cdp && cdp.close();
    try { browser.kill(); } catch { /* already gone */ }
    try { server.kill(); } catch { /* already gone */ }
  }
  process.exitCode = failed ? 1 : 0;
}

main().catch(e => {
  console.error(e && e.stack || e);
  process.exitCode = 1;
});
