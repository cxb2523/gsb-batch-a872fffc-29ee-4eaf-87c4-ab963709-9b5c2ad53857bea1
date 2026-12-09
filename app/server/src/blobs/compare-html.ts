// Only text and attribute values are interpolated. User-controlled strings never enter the script.
export function escapeHtml(text: string) {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}
export const toolbarHeight = 38;
export const backdrop = '#0d1222';
const styles = `
:root{color-scheme:dark;--accent:#7fb2ff;--bg:${backdrop};font:12px/1.2 system-ui,sans-serif;color:#edf1fa}
*{box-sizing:border-box}body{margin:0;background:var(--bg);overflow:hidden}
canvas{display:block;width:100vw;height:100vh;touch-action:none;outline:none}
canvas:focus-visible{outline:2px solid var(--accent);outline-offset:-2px}
header{position:absolute;inset:0 0 auto;height:${toolbarHeight}px;display:flex;align-items:center;gap:5px;padding:0 8px;
 background:rgba(22,27,39,.96);backdrop-filter:blur(8px);border-bottom:1px solid #ffffff26;user-select:none;white-space:nowrap;overflow-x:auto;scrollbar-width:none}
.side{min-width:32px;flex:1;display:flex;gap:5px;align-items:center;color:#dce2ed}.side span{overflow:hidden;text-overflow:ellipsis}
.side b{font-size:10px;background:#253959;border:1px solid #486793;color:#cce0ff;border-radius:99px;padding:2px 5px}
.side.b b{background:#42334d;color:#f3dffa;border-color:#675073}button{flex:none;color:inherit;font:inherit;border:1px solid transparent;
 background:#ffffff0d;border-radius:6px;padding:3px 7px;height:25px;cursor:pointer}button:hover{background:#ffffff19}
button:focus-visible{outline:2px solid var(--accent);outline-offset:-1px}button[aria-pressed=true],button[aria-checked=true]{background:#203451;color:#d3e4ff;border-color:#455f84}
#follow{display:flex;align-items:center;gap:4px}#follow i{display:inline-block;width:19px;height:11px;border-radius:10px;background:#535a68;padding:2px}
#follow i::before{content:'';display:block;width:7px;height:7px;background:#fff;border-radius:50%}#follow[aria-checked=true] i{background:var(--accent)}
#follow[aria-checked=true] i::before{transform:translateX(8px)}.zoom{display:flex;align-items:center;background:#ffffff09;border-radius:6px}
.zoom button{background:transparent;font-size:15px;line-height:16px}.zoom output{text-align:center;width:4ch;font-variant-numeric:tabular-nums}
#alert{position:absolute;top:50%;width:100%;text-align:center;pointer-events:none}
@media(max-width:560px){header{gap:3px;padding:0 5px}.side{gap:2px}button{padding-inline:4px}}
`;
// Plain JavaScript travels with the work. It imports no Sakkan modules and knows no host, work ID or token.
const script = `
'use strict';
const el = id => document.getElementById(id), canvas = el('compare'), ctx = canvas.getContext('2d');
const images = [el('left'), el('right')], names = [el('a'), el('b')];
const clamp = (n, lo, hi) => Math.max(lo, Math.min(hi, n));
let scale = null, dx = 0, dy = 0, split = .5, follow = false, drag, raf = 0, base;
const bar = () => el('tools').offsetHeight;
function area() {
  const w = canvas.clientWidth, h = canvas.clientHeight, t = bar(), height = Math.max(1, h - t);
  const bw = base?.naturalWidth || 1, bh = base?.naturalHeight || 1;
  const fit = Math.min(w / bw, height / bh), s = scale ?? fit;
  return {w,h,t,bw,bh,fit,s, cx:w/2, cy:t+height/2};
}
function drawSide(image, x, width, v) {
  if (!base || !width) return;
  const k = Math.min(v.bw/image.naturalWidth, v.bh/image.naturalHeight) * v.s;
  const w = image.naturalWidth*k, h = image.naturalHeight*k;
  ctx.save(); ctx.beginPath(); ctx.rect(x,v.t,width,v.h-v.t); ctx.clip();
  ctx.drawImage(image, v.cx+dx-w/2, v.cy+dy-h/2, w, h); ctx.restore();
}
function draw() {
  raf = 0;
  const v = area(), dpr = window.devicePixelRatio || 1;
  const w = Math.max(1,Math.round(v.w*dpr)), h = Math.max(1,Math.round(v.h*dpr));
  if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
  ctx.setTransform(w/v.w,0,0,h/v.h,0,0); ctx.fillStyle='${backdrop}'; ctx.fillRect(0,0,v.w,v.h);
  const x = split*v.w;
  drawSide(images[0],0,x,v); drawSide(images[1],x,v.w-x,v);
  ctx.fillStyle='#f2f5fc'; ctx.fillRect(x-1,v.t,2,v.h-v.t);
  ctx.beginPath(); ctx.arc(x,v.cy,13,0,2*Math.PI); ctx.fillStyle='#171e2e'; ctx.fill();
  ctx.strokeStyle='#d8e2f6'; ctx.lineWidth=1; ctx.stroke(); ctx.fillStyle='#fff'; ctx.textAlign='center';
  ctx.font='17px system-ui,sans-serif'; ctx.textBaseline='middle'; ctx.fillText('↔',x,v.cy);
  // The live controls are DOM; their space becomes a compact A/B legend on a bridge capture.
  ctx.textAlign='left'; ctx.font='12px system-ui,sans-serif'; ctx.fillStyle='#d1def2';
  images.forEach((img,i) => {
    ctx.save(); ctx.beginPath(); ctx.rect(i*v.cx,0,v.cx-4,v.t); ctx.clip();
    ctx.fillText((i?'B   ':'A   ')+img.alt,8+i*v.cx,v.t/2); ctx.restore();
  });
  canvas.setAttribute('aria-valuenow',String(Math.round(split*100)));
  el('percent').textContent=Math.round(v.s*100)+'%';
  el('fit').setAttribute('aria-pressed',String(scale === null));
  el('actual').setAttribute('aria-pressed',String(scale === 1));
}
function paint() { if (!raf) raf=requestAnimationFrame(draw); }
function reset(s) { scale=s; dx=dy=0; paint(); }
function zoom(factor,x,y) {
  const v=area(), next=clamp(v.s*factor,Math.min(.25,v.fit,v.s),Math.max(8,v.fit,v.s)), k=next/v.s;
  const px=(x ?? v.cx)-v.cx, py=(y ?? v.cy)-v.cy;
  dx=px-(px-dx)*k; dy=py-(py-dy)*k; scale=next; paint();
}
function moveSplit(n) { split=clamp(n,0,1); paint(); }
function toggle() { follow=!follow; el('follow').setAttribute('aria-checked',String(follow)); }
function labels() { images.forEach((img,i) => { names[i].textContent=img.alt; names[i].title=img.alt; }); }
function swap() { images.reverse(); labels(); paint(); }
el('follow').onclick=toggle; el('swap').onclick=swap;
el('out').onclick=()=>zoom(1/1.25); el('in').onclick=()=>zoom(1.25);
el('fit').onclick=()=>reset(null); el('actual').onclick=()=>reset(1);
canvas.onpointerdown=e=>{
  if (drag || !e.isPrimary || e.button!==0) return;
  const v=area();
  const sliding=!follow && (Math.abs(e.clientX-split*v.w)<=16 || v.s<=v.fit);
  drag={id:e.pointerId, sliding, x:e.clientX, y:e.clientY, dx, dy};
  canvas.setPointerCapture(e.pointerId); canvas.focus({preventScroll:true});
  if (sliding) moveSplit(e.clientX/v.w);
};
canvas.onpointermove=e=>{
  if (!e.isPrimary) return;
  const v=area();
  if (drag?.id===e.pointerId) {
    if (drag.sliding) moveSplit(e.clientX/v.w);
    else if (v.s>v.fit) {
      const mx=Math.max(0,(v.bw*v.s-v.w)/2), my=Math.max(0,(v.bh*v.s-(v.h-v.t))/2);
      dx=clamp(drag.dx+e.clientX-drag.x,-mx,mx); dy=clamp(drag.dy+e.clientY-drag.y,-my,my); paint();
    }
  } else if (!drag && follow) moveSplit(e.clientX/v.w);
  canvas.style.cursor=drag && !drag.sliding && v.s>v.fit?'grabbing':Math.abs(e.clientX-split*v.w)<=16?'ew-resize':v.s>v.fit?'grab':'crosshair';
};
canvas.onlostpointercapture=e=>{ if (drag?.id===e.pointerId) drag=null; };
canvas.ondblclick=()=>reset(scale===null?1:null);
canvas.addEventListener('wheel',e=>{
  e.preventDefault(); const delta=e.deltaY*(e.deltaMode===1?16:e.deltaMode===2?canvas.clientHeight:1);
  zoom(Math.exp(-delta*.0015),e.clientX,e.clientY);
},{passive:false});
addEventListener('keydown',e=>{
  if (e.ctrlKey || e.metaKey || e.altKey || e.isComposing) return;
  switch(e.key.toLowerCase()) {
    case 'arrowleft': moveSplit(split - (e.shiftKey ? .10 : .02)); break;
    case 'arrowright': moveSplit(split + (e.shiftKey ? .10 : .02)); break;
    case 'f': toggle(); break; case 's': swap(); break; case '0': reset(null); break; case '1': reset(1); break;
    default: return;
  }
  e.preventDefault();
});
labels(); new ResizeObserver(paint).observe(canvas); addEventListener('resize',paint);
const [a,b] = images;
Promise.all(images.map(img => img.decode())).then(() => {
  base = a.naturalWidth*a.naturalHeight >= b.naturalWidth*b.naturalHeight ? a : b;
  paint();
}, () => { el('alert').textContent='無法讀取對比圖片'; });
`;
export function buildCompareHtml(left: { src: string; label: string }, right: { src: string; label: string }) {
  const image = (id: string, side: typeof left) =>
    `<img hidden id="${id}" src="${escapeHtml(side.src)}" alt="${escapeHtml(side.label)}">`;
  return `<!doctype html><html lang="zh-Hant"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>圖片對比</title><style>${styles}</style></head>
<body><canvas id="compare" tabindex="0" role="slider" aria-label="對比分割線" aria-valuemin="0" aria-valuemax="100" aria-valuenow="50"></canvas>
<header id="tools" role="toolbar" aria-label="對比工具"><div class="side"><b>A</b><span id="a"></span></div><div class="side b"><b>B</b><span id="b"></span></div>
<button id="follow" role="switch" aria-checked="false" title="跟隨滑鼠（F）"><i aria-hidden="true"></i>跟隨滑鼠</button>
<div class="zoom"><button id="out" aria-label="縮小">−</button><output id="percent" aria-label="目前縮放"></output><button id="in" aria-label="放大">+</button></div>
<button id="actual" title="原尺寸（1）">100%</button><button id="fit" title="適配（0）">適配</button><button id="swap" title="交換 A / B（S）">交換</button></header>
${image('left', left)}${image('right', right)}<span id="alert" role="alert"></span><script>${script}</script></body></html>`;
}
