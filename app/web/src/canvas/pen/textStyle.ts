export const fontRange = { min: 12, max: 72, initial: 14 };
export const textBox = { x: 0.3, y: 0.15, radius: 0.2 };
export const fontPixels = (ratio: number | undefined, height: number) =>
  ratio === undefined ? fontRange.initial : ratio * height;
export const fontRatio = (pixels: number, height: number) => pixels / height;
