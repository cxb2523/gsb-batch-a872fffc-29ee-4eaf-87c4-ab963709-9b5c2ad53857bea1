import { bounds } from '@sakkan/shared';
import { uploadFile } from '../../api/client';
import { applyItems, select, toast, useSpace } from '../../api/workspace';
import { world, type Point } from '../geometry';
import { reflect } from './useCanvasInspect';
export const rgbOf = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
export async function pastePalette(work: string, colors: string[], at: Point) {
  if (!colors.length) return;
  const w = 260,
    h = 56 + colors.length * 36,
    c = document.createElement('canvas');
  c.width = w * 2;
  c.height = h * 2;
  const ctx = c.getContext('2d')!;
  ctx.scale(2, 2);
  ctx.beginPath();
  ctx.roundRect(0, 0, w, h, 14);
  ctx.clip();
  ctx.fillStyle = '#1b2026';
  ctx.fillRect(0, 0, w, h);
  colors.forEach((v, i) => {
    ctx.fillStyle = v;
    ctx.fillRect((w * i) / colors.length, 0, w / colors.length + 1, 7);
  });
  ctx.font = '600 13px sans-serif';
  ctx.fillStyle = '#e3e9ed';
  ctx.fillText('畫布色票', 14, 32);
  ctx.textAlign = 'right';
  ctx.fillStyle = '#a7b2bb';
  ctx.font = '11px monospace';
  ctx.fillText(`${colors.length} / 8`, w - 14, 31);
  ctx.textAlign = 'left';
  colors.forEach((v, i) => {
    const y = 44 + i * 36;
    ctx.fillStyle = v;
    ctx.beginPath();
    ctx.roundRect(14, y, 30, 30, 5);
    ctx.fill();
    ctx.fillStyle = '#f7f7f7';
    ctx.font = '600 14px monospace';
    ctx.fillText(v, 55, y + 13);
    ctx.fillStyle = '#b3c1c7';
    ctx.font = '11px monospace';
    ctx.fillText(`RGB  ${rgbOf(v).join(' · ')}`, 55, y + 27);
  });
  const blob = await new Promise<Blob>((ok, no) =>
    c.toBlob((v) => (v ? ok(v) : no(Error('無法建立色票圖卡'))), 'image/png'),
  );
  const scene = useSpace.getState();
  if (scene.scene?.work.id !== work) return;
  const origin = world(reflect(at), scene.view);
  // Sweep in x at a fixed y. Moving past one rotated AABB can never re-enter an earlier one.
  for (const b of scene.scene.items.map(bounds).sort((a, b) => a.x - b.x)) {
    if (b.x < origin.x + w && origin.x < b.x + b.w && b.y < origin.y + h && origin.y < b.y + b.h)
      origin.x = b.x + b.w + 24;
  }
  const { item } = await uploadFile(work, new File([blob], '畫布色票.png', { type: 'image/png' }), false, {
    ...origin,
    w,
  });
  if (useSpace.getState().scene?.work.id === work) {
    applyItems([item]);
    select(item.id);
    toast('已貼成畫布色票卡');
  }
}
