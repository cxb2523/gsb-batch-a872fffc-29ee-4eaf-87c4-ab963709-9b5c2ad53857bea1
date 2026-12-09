// The finest level stays at 22 world units, including when zooming in.
const BASE = 22;
const MIN_SCREEN_GAP = 14;
export function gridLevel(scale: number) {
  return Math.max(0, Math.ceil(Math.log2(MIN_SCREEN_GAP / (BASE * scale))));
}
export function gridSpacing(scale: number, level = gridLevel(scale)) {
  return BASE * 2 ** level * scale;
}
