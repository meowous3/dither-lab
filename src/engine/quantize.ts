// Color quantization

import type { Color, ColorDistanceMetric, ColorSelectionMode } from './types';

// --- sRGB → CIE Lab conversion ---

function srgbToLinearComp(c: number): number {
  return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

function rgbToLab(r: number, g: number, b: number): [number, number, number] {
  // sRGB → linear → XYZ (D65)
  const lr = srgbToLinearComp(r), lg = srgbToLinearComp(g), lb = srgbToLinearComp(b);
  let x = (0.4124564 * lr + 0.3575761 * lg + 0.1804375 * lb) / 0.95047;
  let y = (0.2126729 * lr + 0.7151522 * lg + 0.0721750 * lb);
  let z = (0.0193339 * lr + 0.1191920 * lg + 0.9503041 * lb) / 1.08883;
  const f = (t: number) => t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116;
  x = f(x); y = f(y); z = f(z);
  return [116 * y - 16, 500 * (x - y), 200 * (y - z)];
}

export type DistanceFn = (r1: number, g1: number, b1: number, r2: number, g2: number, b2: number) => number;

function euclideanRgbDist(r1: number, g1: number, b1: number, r2: number, g2: number, b2: number): number {
  const dr = r1 - r2, dg = g1 - g2, db = b1 - b2;
  return dr * dr + dg * dg + db * db;
}

function redmeanDist(r1: number, g1: number, b1: number, r2: number, g2: number, b2: number): number {
  const rMean = (r1 + r2) * 0.5;
  const dr = r1 - r2, dg = g1 - g2, db = b1 - b2;
  return (2 + rMean) * dr * dr + 4 * dg * dg + (3 - rMean) * db * db;
}

function cie76Dist(r1: number, g1: number, b1: number, r2: number, g2: number, b2: number): number {
  const [l1, a1, b1_] = rgbToLab(r1, g1, b1);
  const [l2, a2, b2_] = rgbToLab(r2, g2, b2);
  const dl = l1 - l2, da = a1 - a2, db = b1_ - b2_;
  return dl * dl + da * da + db * db;
}

export function getDistanceFn(metric: ColorDistanceMetric): DistanceFn {
  switch (metric) {
    case 'redmean': return redmeanDist;
    case 'cie76': return cie76Dist;
    default: return euclideanRgbDist;
  }
}

/**
 * Quantize a single channel value (0-1) to n levels.
 */
export function quantizeChannel(value: number, levels: number): number {
  const n = levels - 1;
  if (n <= 0) return 0;
  return Math.round(value * n) / n;
}

/**
 * Quantize RGB color (0-1 per channel) to n levels per channel.
 */
export function quantizeColor(r: number, g: number, b: number, levels: number): [number, number, number] {
  return [
    quantizeChannel(r, levels),
    quantizeChannel(g, levels),
    quantizeChannel(b, levels),
  ];
}

/**
 * Find the closest color in a palette to the given RGB (0-1).
 */
export function findClosestPaletteColor(
  r: number, g: number, b: number,
  palette: Color[],
  distFn: DistanceFn = euclideanRgbDist
): Color {
  let bestDist = Infinity;
  let best = palette[0];
  for (const c of palette) {
    const dist = distFn(r, g, b, c.r / 255, c.g / 255, c.b / 255);
    if (dist < bestDist) {
      bestDist = dist;
      best = c;
    }
  }
  return best;
}

/**
 * Find the two closest palette colors to the given RGB (0-1).
 * Returns [closest, secondClosest, blendFactor].
 * blendFactor: 0.0 = exactly closest, 1.0 = exactly secondClosest.
 */
export function findTwoClosestPaletteColors(
  r: number, g: number, b: number,
  palette: Color[],
  distFn: DistanceFn = euclideanRgbDist
): [Color, Color, number] {
  let bestDist = Infinity;
  let secondDist = Infinity;
  let best = palette[0];
  let second = palette[Math.min(1, palette.length - 1)];

  for (const c of palette) {
    const dist = distFn(r, g, b, c.r / 255, c.g / 255, c.b / 255);
    if (dist < bestDist) {
      secondDist = bestDist;
      second = best;
      bestDist = dist;
      best = c;
    } else if (dist < secondDist) {
      secondDist = dist;
      second = c;
    }
  }

  const total = bestDist + secondDist;
  const blend = total < 1e-10 ? 0 : bestDist / total;
  return [best, second, blend];
}

/**
 * Deterministic per-pixel hash → 0-1 float.
 */
export function pixelHash(x: number, y: number): number {
  let h = (x * 374761393 + y * 668265263 + 1013904223) | 0;
  h = ((h >> 13) ^ h) | 0;
  h = (h * 1274126177) | 0;
  return ((h >>> 0) & 0xffff) / 0xffff;
}

// --- Strange color selection modes ---

function lum(r: number, g: number, b: number): number {
  return 0.299 * r + 0.587 * g + 0.114 * b;
}

function sat(r: number, g: number, b: number): number {
  const max = Math.max(r, g, b), min = Math.min(r, g, b);
  if (max === 0) return 0;
  return (max - min) / max;
}

function hueAngle(r: number, g: number, b: number): number {
  const max = Math.max(r, g, b), min = Math.min(r, g, b);
  if (max === min) return -1; // achromatic
  const d = max - min;
  let h = 0;
  if (max === r) h = ((g - b) / d + 6) % 6;
  else if (max === g) h = (b - r) / d + 2;
  else h = (r - g) / d + 4;
  return h * 60;
}

function hueDiff(h1: number, h2: number): number {
  if (h1 < 0 || h2 < 0) return 180; // achromatic = max distance
  let d = Math.abs(h1 - h2);
  if (d > 180) d = 360 - d;
  return d;
}

function warmthValue(r: number, g: number, b: number): number {
  // warm = more red/yellow, cool = more blue
  return (r * 2 + g - b * 2);
}

function hueShift(r: number, g: number, b: number, degrees: number): [number, number, number] {
  const max = Math.max(r, g, b), min = Math.min(r, g, b);
  const l = (max + min) / 2;
  if (max === min) return [r, g, b]; // gray → no hue to shift
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h = 0;
  if (max === r) h = ((g - b) / d + 6) % 6;
  else if (max === g) h = (b - r) / d + 2;
  else h = (r - g) / d + 4;
  h = (h + degrees / 60) % 6;
  if (h < 0) h += 6;
  const c = (1 - Math.abs(2 * l - 1)) * s;
  const x = c * (1 - Math.abs(h % 2 - 1));
  const m = l - c / 2;
  let r1 = 0, g1 = 0, b1 = 0;
  if (h < 1) { r1 = c; g1 = x; }
  else if (h < 2) { r1 = x; g1 = c; }
  else if (h < 3) { g1 = c; b1 = x; }
  else if (h < 4) { g1 = x; b1 = c; }
  else if (h < 5) { r1 = x; b1 = c; }
  else { r1 = c; b1 = x; }
  return [r1 + m, g1 + m, b1 + m];
}

function findFarthestPaletteColor(
  r: number, g: number, b: number,
  palette: Color[], distFn: DistanceFn
): Color {
  let worstDist = -1;
  let worst = palette[0];
  for (const c of palette) {
    const dist = distFn(r, g, b, c.r / 255, c.g / 255, c.b / 255);
    if (dist > worstDist) {
      worstDist = dist;
      worst = c;
    }
  }
  return worst;
}

function findNthClosest(
  r: number, g: number, b: number,
  palette: Color[], distFn: DistanceFn, n: number
): Color {
  const sorted = [...palette].sort((a, b_) =>
    distFn(r, g, b, a.r / 255, a.g / 255, a.b / 255) - distFn(r, g, b, b_.r / 255, b_.g / 255, b_.b / 255)
  );
  return sorted[Math.min(n, sorted.length - 1)];
}

/**
 * Apply a strange color selection mode, wrapping findClosestPaletteColor.
 * x, y are pixel coordinates for position-dependent modes.
 */
export function selectPaletteColor(
  r: number, g: number, b: number,
  palette: Color[], distFn: DistanceFn,
  mode: ColorSelectionMode, x: number, y: number,
  param: number = 1
): Color {
  switch (mode) {
    case 'farthest':
      return findFarthestPaletteColor(r, g, b, palette, distFn);
    case 'complement':
      return findClosestPaletteColor(1 - r, 1 - g, 1 - b, palette, distFn);
    case 'split':
      return findNthClosest(r, g, b, palette, distFn, Math.round(param));
    case 'reverse-split': {
      const sorted = [...palette].sort((a, b_) =>
        distFn(r, g, b, b_.r / 255, b_.g / 255, b_.b / 255) - distFn(r, g, b, a.r / 255, a.g / 255, a.b / 255)
      );
      return sorted[Math.min(Math.round(param) - 1, sorted.length - 1)];
    }
    case 'brightness': {
      const l = lum(r, g, b);
      const sorted = [...palette].sort((a, b_) =>
        lum(a.r / 255, a.g / 255, a.b / 255) - lum(b_.r / 255, b_.g / 255, b_.b / 255)
      );
      const idx = Math.round(l * (sorted.length - 1));
      return sorted[idx];
    }
    case 'luminance': {
      const l = lum(r, g, b);
      let bestDiff = Infinity, best = palette[0];
      for (const c of palette) {
        const diff = Math.abs(lum(c.r / 255, c.g / 255, c.b / 255) - l);
        if (diff < bestDiff) { bestDiff = diff; best = c; }
      }
      return best;
    }
    case 'saturation': {
      const s = sat(r, g, b);
      let bestDiff = Infinity, best = palette[0];
      for (const c of palette) {
        const diff = Math.abs(sat(c.r / 255, c.g / 255, c.b / 255) - s);
        if (diff < bestDiff) { bestDiff = diff; best = c; }
      }
      return best;
    }
    case 'hue-match': {
      // Match primarily by hue, with luminance as tiebreaker to preserve tonal structure
      const pixH = hueAngle(r, g, b);
      const pixL = lum(r, g, b);
      const pixS = sat(r, g, b);
      let bestScore = Infinity, best = palette[0];
      for (const c of palette) {
        const cr = c.r / 255, cg = c.g / 255, cb = c.b / 255;
        const cL = lum(cr, cg, cb);
        const cS = sat(cr, cg, cb);
        // Hue component (0-180 range, weighted heavily)
        const hDist = (pixS < 0.05 || cS < 0.05) ? 0 : hueDiff(pixH, hueAngle(cr, cg, cb));
        // Luminance component (0-1 range, keeps tonal structure)
        const lDist = Math.abs(pixL - cL) * 360;
        // Combined: hue dominates but luminance prevents wild brightness jumps
        const score = hDist + lDist * 0.3;
        if (score < bestScore) { bestScore = score; best = c; }
      }
      return best;
    }
    case 'warmth': {
      const w = warmthValue(r, g, b);
      let bestDiff = Infinity, best = palette[0];
      for (const c of palette) {
        const diff = Math.abs(warmthValue(c.r / 255, c.g / 255, c.b / 255) - w);
        if (diff < bestDiff) { bestDiff = diff; best = c; }
      }
      return best;
    }
    case 'hue-shift': {
      const [hr, hg, hb] = hueShift(r, g, b, param);
      return findClosestPaletteColor(hr, hg, hb, palette, distFn);
    }
    case 'contrast': {
      const l = lum(r, g, b);
      let bestContrast = -1, best = palette[0];
      for (const c of palette) {
        const cl = lum(c.r / 255, c.g / 255, c.b / 255);
        const contrast = Math.abs(cl - l);
        if (contrast > bestContrast) { bestContrast = contrast; best = c; }
      }
      return best;
    }
    default:
      return findClosestPaletteColor(r, g, b, palette, distFn);
  }
}

/**
 * Two-color variant for intermediate technique with strange modes.
 */
export function selectTwoPaletteColors(
  r: number, g: number, b: number,
  palette: Color[], distFn: DistanceFn,
  mode: ColorSelectionMode, x: number, y: number,
  param: number = 1
): [Color, Color, number] {
  switch (mode) {
    case 'farthest': {
      const sorted = [...palette].sort((a, b_) =>
        distFn(r, g, b, b_.r / 255, b_.g / 255, b_.b / 255) - distFn(r, g, b, a.r / 255, a.g / 255, a.b / 255)
      );
      return [sorted[0], sorted[Math.min(1, sorted.length - 1)], 0.5];
    }
    case 'complement':
      return findTwoClosestPaletteColors(1 - r, 1 - g, 1 - b, palette, distFn);
    case 'split': {
      const n = Math.round(param);
      const sorted = [...palette].sort((a, b_) =>
        distFn(r, g, b, a.r / 255, a.g / 255, a.b / 255) - distFn(r, g, b, b_.r / 255, b_.g / 255, b_.b / 255)
      );
      return [sorted[Math.min(n, sorted.length - 1)], sorted[Math.min(n + 1, sorted.length - 1)], 0.5];
    }
    case 'reverse-split': {
      const n = Math.round(param) - 1;
      const sorted = [...palette].sort((a, b_) =>
        distFn(r, g, b, b_.r / 255, b_.g / 255, b_.b / 255) - distFn(r, g, b, a.r / 255, a.g / 255, a.b / 255)
      );
      return [sorted[Math.min(n, sorted.length - 1)], sorted[Math.min(n + 1, sorted.length - 1)], 0.5];
    }
    case 'brightness': {
      const l = lum(r, g, b);
      const sorted = [...palette].sort((a, b_) =>
        lum(a.r / 255, a.g / 255, a.b / 255) - lum(b_.r / 255, b_.g / 255, b_.b / 255)
      );
      const idx = Math.round(l * (sorted.length - 1));
      return [sorted[idx], sorted[Math.min(idx + 1, sorted.length - 1)], 0.5];
    }
    case 'luminance': {
      const l = lum(r, g, b);
      const sorted = [...palette].sort((a, b_) =>
        Math.abs(lum(a.r / 255, a.g / 255, a.b / 255) - l) - Math.abs(lum(b_.r / 255, b_.g / 255, b_.b / 255) - l)
      );
      return [sorted[0], sorted[Math.min(1, sorted.length - 1)], 0.5];
    }
    case 'saturation': {
      const s = sat(r, g, b);
      const sorted = [...palette].sort((a, b_) =>
        Math.abs(sat(a.r / 255, a.g / 255, a.b / 255) - s) - Math.abs(sat(b_.r / 255, b_.g / 255, b_.b / 255) - s)
      );
      return [sorted[0], sorted[Math.min(1, sorted.length - 1)], 0.5];
    }
    case 'hue-match': {
      const pixH = hueAngle(r, g, b);
      const pixL = lum(r, g, b);
      const pixS = sat(r, g, b);
      const sorted = [...palette].sort((a, b_) => {
        const score = (c: Color) => {
          const cr = c.r / 255, cg = c.g / 255, cb = c.b / 255;
          const cS = sat(cr, cg, cb);
          const hDist = (pixS < 0.05 || cS < 0.05) ? 0 : hueDiff(pixH, hueAngle(cr, cg, cb));
          const lDist = Math.abs(pixL - lum(cr, cg, cb)) * 360;
          return hDist + lDist * 0.3;
        };
        return score(a) - score(b_);
      });
      return [sorted[0], sorted[Math.min(1, sorted.length - 1)], 0.5];
    }
    case 'warmth': {
      const w = warmthValue(r, g, b);
      const sorted = [...palette].sort((a, b_) =>
        Math.abs(warmthValue(a.r / 255, a.g / 255, a.b / 255) - w) - Math.abs(warmthValue(b_.r / 255, b_.g / 255, b_.b / 255) - w)
      );
      return [sorted[0], sorted[Math.min(1, sorted.length - 1)], 0.5];
    }
    case 'hue-shift': {
      const [hr, hg, hb] = hueShift(r, g, b, param);
      return findTwoClosestPaletteColors(hr, hg, hb, palette, distFn);
    }
    case 'contrast': {
      const l = lum(r, g, b);
      const sorted = [...palette].sort((a, b_) =>
        Math.abs(lum(b_.r / 255, b_.g / 255, b_.b / 255) - l) - Math.abs(lum(a.r / 255, a.g / 255, a.b / 255) - l)
      );
      return [sorted[0], sorted[Math.min(1, sorted.length - 1)], 0.5];
    }
    default:
      return findTwoClosestPaletteColors(r, g, b, palette, distFn);
  }
}
