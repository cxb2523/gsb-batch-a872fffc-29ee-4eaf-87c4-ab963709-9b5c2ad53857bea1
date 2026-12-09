// An SVG loaded as an image cannot access the document's @font-face resources.
// Copy only the font subsets used by this note, reusing the browser's loaded assets.
type Face = { url: string; family: string; range: string; covers: (c: number) => boolean };
let faces: Face[] | undefined;
const data = new Map<string, Promise<string>>();

function fontFaces() {
  return Array.from(document.styleSheets).flatMap((sheet) => {
    try {
      return Array.from(sheet.cssRules).flatMap((rule) => {
        if (rule.type !== CSSRule.FONT_FACE_RULE) return [];
        const style = (rule as CSSFontFaceRule).style;
        const family = style.getPropertyValue('font-family').replace(/['"]/g, '');
        const range = style.getPropertyValue('unicode-range');
        const src = style.getPropertyValue('src').match(/url\(["']?([^"')]+)["']?\)\s*format\(["']?woff2["']?\)/i)?.[1];
        if (!src || style.getPropertyValue('font-weight') !== '400') return [];
        const bounds = range.split(',').flatMap((part) => {
          const match = /^U\+([0-9a-f]+)(?:-([0-9a-f]+))?$/i.exec(part.trim());
          return match ? [[parseInt(match[1], 16), parseInt(match[2] ?? match[1], 16)]] : [];
        });
        return [
          {
            url: new URL(src, sheet.href ?? document.baseURI).href,
            family,
            range,
            covers: (c: number) => !bounds.length || bounds.some(([a, b]) => c >= a && c <= b),
          },
        ];
      });
    } catch {
      return []; // Stylesheets from other origins need not be accessible.
    }
  });
}

function fontData(url: string) {
  let pending = data.get(url);
  if (!pending) {
    pending = fetch(url)
      .then(async (r) => {
        if (!r.ok) throw Error('Could not load canvas note font');
        const blob = await r.blob();
        return new Promise<string>((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve(String(reader.result));
          reader.onerror = reject;
          reader.readAsDataURL(blob);
        });
      })
      .catch(() => {
        data.delete(url);
        return ''; // Keep the same fallback stack if a font file is unavailable.
      });
    data.set(url, pending);
  }
  return pending;
}

export async function embedNoteFonts(font: string, text: string) {
  const families = font.split(',').map((name) => name.replace(/['"]/g, '').trim());
  const points = [...new Set(Array.from(text, (c) => c.codePointAt(0)!))];
  const used = (faces ??= fontFaces()).filter((f) => families.includes(f.family) && points.some(f.covers));
  const rules = await Promise.all(
    used.map(async (f) => {
      const src = await fontData(f.url);
      return src
        ? `@font-face{font-family:${JSON.stringify(f.family)};font-weight:400;src:url(${src}) format('woff2');${f.range ? `unicode-range:${f.range};` : ''}}`
        : '';
    }),
  );
  return rules.join('');
}
