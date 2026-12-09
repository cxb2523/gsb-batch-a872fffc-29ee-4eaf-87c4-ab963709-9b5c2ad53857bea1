import { create } from 'zustand';
import type { Agent } from '@sakkan/shared';

export type CursorPalette = {
  stops: readonly [string, string];
  accent: string;
};

// Official / default brand colors per built-in agent:
// - Claude Code (cc): warm coral-orange
// - Codex: crisp snow-to-silver white
// - agy (Antigravity): vibrant Google/Antigravity blue
// - pi: official @mariozechner/pi-coding-agent dark.json accent (#8abeb7 aqua-mint)
const BUILTIN_CURSOR_PALETTES: Record<Exclude<Agent['kind'], 'external'>, CursorPalette> = {
  'claude-code': { stops: ['#ffb37e', '#df7343'], accent: '#f08c5b' },
  codex: { stops: ['#ffffff', '#dfe6f2'], accent: '#e2e8f0' },
  agy: { stops: ['#82b8ff', '#3b82f6'], accent: '#60a5fa' },
  pi: { stops: ['#aee4dc', '#63aba1'], accent: '#8abeb7' },
};

export function hashedExternalPalette(seed: string): CursorPalette {
  let hash = 2166136261;
  for (let i = 0; i < seed.length; i++) {
    hash ^= seed.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  const hue = Math.round(((hash >>> 0) * 137.508) % 360);
  const hue2 = (hue + 28) % 360;
  return {
    stops: [`hsl(${hue} 84% 76%)`, `hsl(${hue2} 74% 56%)`],
    accent: `hsl(${hue} 80% 68%)`,
  };
}

export function defaultCursorPalette(agent: Pick<Agent, 'id' | 'kind' | 'name'>): CursorPalette {
  if (agent.kind !== 'external') return BUILTIN_CURSOR_PALETTES[agent.kind];
  return hashedExternalPalette(agent.name.trim() || agent.id);
}

function rgbToPleasantHsl(r: number, g: number, b: number) {
  const rn = r / 255,
    gn = g / 255,
    bn = b / 255;
  const max = Math.max(rn, gn, bn),
    min = Math.min(rn, gn, bn);
  const d = max - min;
  let h = 0;
  if (d > 1e-5) {
    if (max === rn) h = ((gn - bn) / d + (gn < bn ? 6 : 0)) * 60;
    else if (max === gn) h = ((bn - rn) / d + 2) * 60;
    else h = ((rn - gn) / d + 4) * 60;
  }
  const lRaw = (max + min) / 2;
  const sRaw = d <= 1e-5 ? 0 : d / (1 - Math.abs(2 * lRaw - 1));
  if (sRaw < 0.08) {
    // Low-chroma avatar (white/silver/grey): keep a bright non-black tone.
    const l = Math.round(Math.max(68, Math.min(96, lRaw * 100)));
    return { h: 215, s: 14, l };
  }
  const s = Math.round(Math.max(52, Math.min(88, sRaw * 100)));
  const l = Math.round(Math.max(48, Math.min(80, lRaw * 100)));
  return { h: Math.round(h), s, l };
}

function extractPaletteFromPixels(data: Uint8ClampedArray, size: number): CursorPalette | null {
  let r1 = 0,
    g1 = 0,
    b1 = 0,
    w1 = 0;
  let r2 = 0,
    g2 = 0,
    b2 = 0,
    w2 = 0;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const idx = (y * size + x) * 4;
      const a = data[idx + 3]! / 255;
      if (a < 0.25) continue;
      const r = data[idx]!,
        g = data[idx + 1]!,
        b = data[idx + 2]!;
      const max = Math.max(r, g, b),
        min = Math.min(r, g, b);
      // Downweight near-black shadow pixels so the cursor stays colorful rather than black.
      const brightness = max / 255;
      if (brightness < 0.14) continue;
      const chroma = (max - min) / 255;
      const weight = a * (0.35 + chroma * 1.6 + brightness * 0.35);
      if (x + y < size) {
        r1 += r * weight;
        g1 += g * weight;
        b1 += b * weight;
        w1 += weight;
      } else {
        r2 += r * weight;
        g2 += g * weight;
        b2 += b * weight;
        w2 += weight;
      }
    }
  }
  if (w1 <= 0 && w2 <= 0) return null;
  const c1 = w1 > 0 ? rgbToPleasantHsl(r1 / w1, g1 / w1, b1 / w1) : rgbToPleasantHsl(r2 / w2, g2 / w2, b2 / w2);
  const c2 = w2 > 0 ? rgbToPleasantHsl(r2 / w2, g2 / w2, b2 / w2) : { ...c1, l: Math.max(42, c1.l - 16) };
  const topL = Math.max(c1.l, c2.l, 64);
  const botL = Math.min(Math.min(c1.l, c2.l), topL - 14);
  const botH = Math.abs(c1.h - c2.h) < 8 ? (c2.h + 18) % 360 : c2.h;
  return {
    stops: [`hsl(${c1.h} ${c1.s}% ${topL}%)`, `hsl(${botH} ${c2.s}% ${Math.max(42, botL)}%)`],
    accent: `hsl(${c1.h} ${c1.s}% ${Math.min(76, Math.max(58, c1.l))}%)`,
  };
}

export const useAvatarPalettes = create<{ palettes: Record<string, CursorPalette> }>(() => ({ palettes: {} }));
const inflight = new Set<string>();

export function ensureAvatarPalette(url: string) {
  if (!url || typeof document === 'undefined' || typeof Image === 'undefined') return;
  if (useAvatarPalettes.getState().palettes[url] || inflight.has(url)) return;
  inflight.add(url);
  const img = new Image();
  img.crossOrigin = 'anonymous';
  img.onload = () => {
    inflight.delete(url);
    try {
      const size = 16;
      const canvas = document.createElement('canvas');
      canvas.width = size;
      canvas.height = size;
      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      ctx.drawImage(img, 0, 0, size, size);
      const palette = extractPaletteFromPixels(ctx.getImageData(0, 0, size, size).data, size);
      if (palette) {
        useAvatarPalettes.setState((s) => ({ palettes: { ...s.palettes, [url]: palette } }));
      }
    } catch {
      /* Fallback to default agent palette if canvas readback fails. */
    }
  };
  img.onerror = () => {
    inflight.delete(url);
  };
  img.src = url;
}
