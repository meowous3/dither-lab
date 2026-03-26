// Ordered (Bayer) dithering

import { getBayerMatrix } from './bayer';
import { quantizeChannel, getDistanceFn } from './quantize';
import { findClosestPaletteColor, findTwoClosestPaletteColors, pixelHash, selectPaletteColor, selectTwoPaletteColors } from './quantize';
import type { Color, DitherTechnique, ColorDistanceMetric, ColorSelectionMode } from './types';

export function orderedDither(
  buf: Float32Array,
  width: number,
  height: number,
  matrixSize: 2 | 4 | 8,
  ditherScale: number,
  colorCount: number,
  ditherStrength: number = 1,
  palette?: Color[],
  technique: DitherTechnique = 'continuous',
  edgeMap?: Float32Array,
  customMatrix?: number[][],
  colorDistanceMetric: ColorDistanceMetric = 'euclidean-rgb',
  pixelAspectRatio: number = 1,
  colorSelectionMode: ColorSelectionMode = 'nearest',
  colorSelectionParam: number = 1,
  noiseAmount: number = 0.5,
  edgeStrength: number = 1,
  edgeInvert: boolean = false,
  directionAngle: number = 0,
  directionalSpread: number = 0.5
): void {
  const matrix = customMatrix ?? getBayerMatrix(matrixSize);
  const distFn = getDistanceFn(colorDistanceMetric);
  const size = matrix.length;
  const par = pixelAspectRatio || 1;
  const strange = colorSelectionMode !== 'nearest';

  // Pre-sort palette by luminance for intermediate technique (smooth transitions)
  const paletteSorted = palette ? [...palette]
    .map(c => ({ color: c, lum: 0.299 * c.r / 255 + 0.587 * c.g / 255 + 0.114 * c.b / 255 }))
    .sort((a, b) => a.lum - b.lum) : null;

  // Directional: rotate pattern lookup coordinates
  const isDirectional = technique === 'directional';
  const rad = directionAngle * Math.PI / 180;
  const cosA = Math.cos(rad), sinA = Math.sin(rad);
  // spread controls how much the pattern stretches along the direction
  // 0 = no stretch (same as non-directional), 1 = max stretch
  const stretchFactor = 1 + directionalSpread * 3; // 1x to 4x stretch

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const idx = (y * width + x) * 3;
      let mx: number, my: number;
      if (isDirectional) {
        // Rotate coordinates, then stretch along the direction
        const rx = x * cosA + y * sinA;
        const ry = -x * sinA + y * cosA;
        mx = (Math.floor(rx * par / ditherScale) % size + size) % size;
        my = (Math.floor(ry / (ditherScale * stretchFactor)) % size + size) % size;
      } else {
        mx = (Math.floor(x * par / ditherScale) % size + size) % size;
        my = Math.floor(y / ditherScale) % size;
      }
      let threshold = matrix[my][mx];

      const r = buf[idx];
      const g = buf[idx + 1];
      const b = buf[idx + 2];

      let localStrength = ditherStrength;
      if (technique === 'edge-aware' && edgeMap) {
        const edge = edgeMap[y * width + x];
        const factor = edgeInvert ? edge : (1 - edge);
        localStrength = ditherStrength * (1 - edgeStrength + edgeStrength * factor);
      }

      if (technique === 'noise-modulated') {
        threshold += (pixelHash(x, y) - 0.5) * noiseAmount;
        threshold = Math.max(0, Math.min(1, threshold));
      }

      if (technique === 'intermediate' && palette) {
        // Find two bracketing palette colors by luminance (smooth transitions like per-channel)
        const pixLum = 0.299 * r + 0.587 * g + 0.114 * b;
        const sorted = paletteSorted!;
        let loIdx = 0, hiIdx = sorted.length - 1;
        for (let pi = 0; pi < sorted.length - 1; pi++) {
          if (pixLum >= sorted[pi].lum && pixLum <= sorted[pi + 1].lum) {
            loIdx = pi; hiIdx = pi + 1; break;
          }
        }
        if (pixLum <= sorted[0].lum) { loIdx = 0; hiIdx = Math.min(1, sorted.length - 1); }
        if (pixLum >= sorted[sorted.length - 1].lum) { loIdx = Math.max(0, sorted.length - 2); hiIdx = sorted.length - 1; }
        const a = sorted[loIdx].color, bCol = sorted[hiIdx].color;
        const range = sorted[hiIdx].lum - sorted[loIdx].lum;
        const blend = range < 1e-6 ? 0.5 : (pixLum - sorted[loIdx].lum) / range;
        const pick = blend > threshold * localStrength ? bCol : a;
        buf[idx] = pick.r / 255; buf[idx + 1] = pick.g / 255; buf[idx + 2] = pick.b / 255;
      } else if (palette) {
        // Continuous: scalar bias + find nearest palette color (can pick any color)
        const bias = (threshold - 0.5) / colorCount * localStrength;
        const br = Math.max(0, Math.min(1, r + bias));
        const bg = Math.max(0, Math.min(1, g + bias));
        const bb = Math.max(0, Math.min(1, b + bias));
        const c = strange
          ? selectPaletteColor(br, bg, bb, palette, distFn, colorSelectionMode, x, y, colorSelectionParam)
          : findClosestPaletteColor(br, bg, bb, palette, distFn);
        buf[idx] = c.r / 255; buf[idx + 1] = c.g / 255; buf[idx + 2] = c.b / 255;
      } else if (technique === 'intermediate') {
        const n = colorCount - 1;
        if (n <= 0) {
          buf[idx] = buf[idx + 1] = buf[idx + 2] = 0;
          continue;
        }
        buf[idx]     = intermediateChannel(r, n, threshold, localStrength);
        buf[idx + 1] = intermediateChannel(g, n, threshold, localStrength);
        buf[idx + 2] = intermediateChannel(b, n, threshold, localStrength);
      } else {
        const bias = (threshold - 0.5) / colorCount * localStrength;
        buf[idx]     = Math.max(0, Math.min(1, quantizeChannel(r + bias, colorCount)));
        buf[idx + 1] = Math.max(0, Math.min(1, quantizeChannel(g + bias, colorCount)));
        buf[idx + 2] = Math.max(0, Math.min(1, quantizeChannel(b + bias, colorCount)));
      }
    }
  }
}

function intermediateChannel(v: number, n: number, threshold: number, strength: number): number {
  const scaled = v * n;
  const lo = Math.floor(scaled) / n;
  const hi = Math.min(Math.ceil(scaled) / n, 1);
  const blend = scaled - Math.floor(scaled);
  return blend > threshold * strength ? hi : lo;
}
