// Shared helpers: screenshots, stats, frames, regeneration.
import fs from "node:fs";
import path from "node:path";

export const sleep = ms => new Promise(r => setTimeout(r, ms));

export async function shot(cdp, outDir, name) {
  const res = await cdp.send("Page.captureScreenshot", { format: "png" });
  const file = path.join(outDir, name + ".png");
  fs.writeFileSync(file, Buffer.from(res.data, "base64"));
  return file;
}

export async function stats(cdp) {
  return cdp.eval(`(function(){
    const b = window.__boxel;
    const gl = b.gl;
    const c = window.__glCounts || { create: {}, delete: {}, live: {} };
    return {
      glLive: c.live,
      generation: b.world.generation,
      chunks: b.world.chunks.length,
      heap: performance.memory ? performance.memory.usedJSHeapSize : null,
      contextLost: gl.isContextLost(),
      glError: gl.getError()
    };
  })()`);
}

export async function regen(cdp) {
  return cdp.eval("window.__boxel.regen()");
}

export async function frames(cdp, n) {
  return cdp.eval(`new Promise(res => (function(){
    let i = 0;
    const tick = () => { if (++i >= ${n}) res(i); else requestAnimationFrame(tick); };
    requestAnimationFrame(tick);
  })())`);
}

export async function frameTimes(cdp, n) {
  return cdp.eval(`new Promise(res => (function(){
    const times = [];
    let last = performance.now();
    let i = 0;
    const tick = t => {
      times.push(t - last); last = t;
      if (++i >= ${n}) res(times); else requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  })())`);
}

export function percentile(times, q) {
  const s = times.slice().sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor(s.length * q))];
}
