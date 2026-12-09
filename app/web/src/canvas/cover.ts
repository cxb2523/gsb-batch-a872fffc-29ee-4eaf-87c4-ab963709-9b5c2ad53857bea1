import type Konva from 'konva';

// The DOM background and grid are intentionally outside the exported artwork.
export function captureCover(stage: Konva.Stage) {
  const overlays = stage.find('Transformer,.selection-outline,.snap-guides,.selection-marquee');
  const visible = overlays.filter((n) => n.visible());
  visible.forEach((n) => n.hide());
  try {
    return stage.toDataURL({ pixelRatio: 480 / stage.width(), mimeType: 'image/png' });
  } finally {
    visible.forEach((n) => n.show());
    stage.batchDraw();
  }
}
