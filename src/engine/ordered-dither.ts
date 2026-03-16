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
  colorSelectionParam: number = 1
): void {
  const matrix = customMatrix ?? getBayerMatrix(matrixSize);
  const distFn = getDistanceFn(colorDistanceMetric);
  const size = matrix.length;
  const par = pixelAspectRatio || 1;
  const strange = colorSelectionMode !== 'nearest';

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const idx = (y * width + x) * 3;
      const mx = (Math.floor(x * par / ditherScale) % size + size) % size;
      const my = Math.floor(y / ditherScale) % size;
      let threshold = matrix[my][mx];

      const r = buf[idx];
      const g = buf[idx + 1];
      const b = buf[idx + 2];

      let localStrength = ditherStrength;
      if (technique === 'edge-aware' && edgeMap) {
        localStrength = ditherStrength * (1 - edgeMap[y * width + x]);
      }

      if (technique === 'noise-modulated') {
        threshold += (pixelHash(x, y) - 0.5) * 0.5;
        threshold = Math.max(0, Math.min(1, threshold));
      }

      if (technique === 'intermediate') {
        if (palette) {
          const [a, bCol, blend] = strange
            ? selectTwoPaletteColors(r, g, b, palette, distFn, colorSelectionMode, x, y, colorSelectionParam)
            : findTwoClosestPaletteColors(r, g, b, palette, distFn);
          const pick = blend > threshold * localStrength ? bCol : a;
          buf[idx]     = pick.r / 255;
          buf[idx + 1] = pick.g / 255;
          buf[idx + 2] = pick.b / 255;
        } else {
          const n = colorCount - 1;
          if (n <= 0) {
            buf[idx] = buf[idx + 1] = buf[idx + 2] = 0;
            continue;
          }
          buf[idx]     = intermediateChannel(r, n, threshold, localStrength);
          buf[idx + 1] = intermediateChannel(g, n, threshold, localStrength);
          buf[idx + 2] = intermediateChannel(b, n, threshold, localStrength);
        }
      } else {
        if (palette) {
          const bias = (threshold - 0.5) / colorCount * localStrength;
          const br = Math.max(0, Math.min(1, r + bias));
          const bg = Math.max(0, Math.min(1, g + bias));
          const bb = Math.max(0, Math.min(1, b + bias));
          const c = strange
            ? selectPaletteColor(br, bg, bb, palette, distFn, colorSelectionMode, x, y, colorSelectionParam)
            : findClosestPaletteColor(br, bg, bb, palette, distFn);
          buf[idx]     = c.r / 255;
          buf[idx + 1] = c.g / 255;
          buf[idx + 2] = c.b / 255;
        } else {
          const bias = (threshold - 0.5) / colorCount * localStrength;
          buf[idx]     = Math.max(0, Math.min(1, quantizeChannel(r + bias, colorCount)));
          buf[idx + 1] = Math.max(0, Math.min(1, quantizeChannel(g + bias, colorCount)));
          buf[idx + 2] = Math.max(0, Math.min(1, quantizeChannel(b + bias, colorCount)));
        }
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
