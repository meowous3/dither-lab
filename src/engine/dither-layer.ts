// Single-layer dithering dispatch — extracted from dither.ts for reuse by the mixer

import type { MixerLayer, Color, DitherTechnique } from './types';
import { orderedDither } from './ordered-dither';
import { errorDiffusionDither, ERROR_DIFFUSION_ALGORITHMS } from './error-diffusion';
import { loadBlueNoise } from './blue-noise';
import { quantizeChannel, findClosestPaletteColor, findTwoClosestPaletteColors, pixelHash, getDistanceFn, selectPaletteColor, selectTwoPaletteColors } from './quantize';
import { computeEdgeMap } from './edge-detect';
import { getPatternMatrix } from './patterns';

// Downsample/upsample (copied from dither.ts to avoid circular imports)
function downsampleBuf(buf: Float32Array, w: number, h: number, scale: number): { buf: Float32Array; w: number; h: number } {
  if (scale <= 1) return { buf, w, h };
  const nw = Math.max(1, Math.ceil(w / scale));
  const nh = Math.max(1, Math.ceil(h / scale));
  const out = new Float32Array(nw * nh * 3);
  for (let y = 0; y < nh; y++) {
    for (let x = 0; x < nw; x++) {
      const sx = Math.min(x * scale, w - 1);
      const sy = Math.min(y * scale, h - 1);
      const si = (sy * w + sx) * 3;
      const di = (y * nw + x) * 3;
      out[di] = buf[si]; out[di + 1] = buf[si + 1]; out[di + 2] = buf[si + 2];
    }
  }
  return { buf: out, w: nw, h: nh };
}

function upsampleBuf(buf: Float32Array, sw: number, sh: number, tw: number, th: number): Float32Array {
  if (sw === tw && sh === th) return buf;
  const out = new Float32Array(tw * th * 3);
  for (let y = 0; y < th; y++) {
    for (let x = 0; x < tw; x++) {
      const sx = Math.min(Math.floor(x * sw / tw), sw - 1);
      const sy = Math.min(Math.floor(y * sh / th), sh - 1);
      const si = (sy * sw + sx) * 3;
      const di = (y * tw + x) * 3;
      out[di] = buf[si]; out[di + 1] = buf[si + 1]; out[di + 2] = buf[si + 2];
    }
  }
  return out;
}

/**
 * Run a single dithering algorithm on a preprocessed buffer.
 * Handles per-layer ditherScale (downsample → dither → upsample).
 * Returns a new buffer at the original dimensions.
 */
export async function ditherLayer(
  inputBuf: Float32Array,
  width: number,
  height: number,
  layer: MixerLayer,
  colorCount: number,
  palette: Color[] | undefined,
  pixelAspectRatio: number,
): Promise<Float32Array> {
  const { algorithm, ditherTechnique, techniqueParams, directionAngle, ditherStrength, ditherScale, patternScale, colorDistanceMetric, colorSelectionMode, colorSelectionParam } = layer;

  // Per-layer downsample
  const ds = downsampleBuf(inputBuf, width, height, ditherScale);
  const buf = ds.buf === inputBuf ? new Float32Array(inputBuf) : ds.buf;
  const technique = ditherTechnique || 'continuous';
  const distFn = getDistanceFn(colorDistanceMetric);

  const dw = ds.w, dh = ds.h;

  if (technique === 'reduce-only') {
    quantizeOnly(buf, dw, dh, colorCount, palette, distFn, colorSelectionMode, colorSelectionParam);
  } else {
    let edgeMap: Float32Array | undefined;
    if (technique === 'edge-aware') {
      edgeMap = computeEdgeMap(buf, dw, dh, techniqueParams.edgeSensitivity);
    }

    switch (algorithm) {
      case 'none':
        quantizeOnly(buf, dw, dh, colorCount, palette, distFn, colorSelectionMode, colorSelectionParam);
        break;
      case 'bayer2x2':
        orderedDither(buf, dw, dh, 2, patternScale, colorCount, ditherStrength, palette, technique, edgeMap, undefined, colorDistanceMetric, pixelAspectRatio, colorSelectionMode, colorSelectionParam, techniqueParams.noiseAmount, techniqueParams.edgeStrength, techniqueParams.edgeInvert, directionAngle, techniqueParams.directionalSpread);
        break;
      case 'bayer4x4':
        orderedDither(buf, dw, dh, 4, patternScale, colorCount, ditherStrength, palette, technique, edgeMap, undefined, colorDistanceMetric, pixelAspectRatio, colorSelectionMode, colorSelectionParam, techniqueParams.noiseAmount, techniqueParams.edgeStrength, techniqueParams.edgeInvert, directionAngle, techniqueParams.directionalSpread);
        break;
      case 'bayer8x8':
        orderedDither(buf, dw, dh, 8, patternScale, colorCount, ditherStrength, palette, technique, edgeMap, undefined, colorDistanceMetric, pixelAspectRatio, colorSelectionMode, colorSelectionParam, techniqueParams.noiseAmount, techniqueParams.edgeStrength, techniqueParams.edgeInvert, directionAngle, techniqueParams.directionalSpread);
        break;
      case 'halftone':
      case 'crosshatch':
      case 'horizontal-line': {
        const patternMatrix = getPatternMatrix(algorithm);
        orderedDither(buf, dw, dh, 8, patternScale, colorCount, ditherStrength, palette, technique, edgeMap, patternMatrix, colorDistanceMetric, pixelAspectRatio, colorSelectionMode, colorSelectionParam, techniqueParams.noiseAmount, techniqueParams.edgeStrength, techniqueParams.edgeInvert, directionAngle, techniqueParams.directionalSpread);
        break;
      }
      case 'blue-noise': {
        const noiseData = await loadBlueNoise();
        applyBlueNoiseDither(buf, dw, dh, noiseData, patternScale, colorCount, ditherStrength, palette, technique, edgeMap, distFn, pixelAspectRatio, colorSelectionMode, colorSelectionParam, techniqueParams.noiseAmount, techniqueParams.edgeStrength, techniqueParams.edgeInvert, directionAngle, techniqueParams.directionalSpread);
        break;
      }
      default:
        if (ERROR_DIFFUSION_ALGORITHMS.includes(algorithm)) {
          errorDiffusionDither(algorithm, buf, dw, dh, colorCount, ditherStrength, palette, technique, edgeMap, directionAngle, colorDistanceMetric, pixelAspectRatio, colorSelectionMode, colorSelectionParam, techniqueParams.noiseAmount, techniqueParams.edgeStrength, techniqueParams.edgeInvert, techniqueParams.directionalSpread);
        }
        break;
    }
  }

  // Upsample back to original dimensions
  return upsampleBuf(buf, dw, dh, width, height);
}

// --- Copied from dither.ts for standalone use ---

import type { ColorSelectionMode } from './types';

function quantizeOnly(
  buf: Float32Array, width: number, height: number,
  colorCount: number, palette?: Color[],
  distFn = getDistanceFn('euclidean-rgb'),
  colorSelectionMode: ColorSelectionMode = 'nearest',
  colorSelectionParam: number = 1
): void {
  const strange = colorSelectionMode !== 'nearest';
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const idx = (y * width + x) * 3;
      if (palette) {
        const c = strange
          ? selectPaletteColor(buf[idx], buf[idx + 1], buf[idx + 2], palette, distFn, colorSelectionMode, x, y, colorSelectionParam)
          : findClosestPaletteColor(buf[idx], buf[idx + 1], buf[idx + 2], palette, distFn);
        buf[idx] = c.r / 255;
        buf[idx + 1] = c.g / 255;
        buf[idx + 2] = c.b / 255;
      } else {
        buf[idx] = quantizeChannel(buf[idx], colorCount);
        buf[idx + 1] = quantizeChannel(buf[idx + 1], colorCount);
        buf[idx + 2] = quantizeChannel(buf[idx + 2], colorCount);
      }
    }
  }
}

// Re-export the blue noise dither for use here (it's a local function in dither.ts)
import { getBlueNoiseThreshold } from './blue-noise';

function applyBlueNoiseDither(
  buf: Float32Array, width: number, height: number,
  noiseData: Float32Array, ditherScale: number, colorCount: number,
  ditherStrength: number, palette?: Color[],
  technique: DitherTechnique = 'continuous', edgeMap?: Float32Array,
  distFn = getDistanceFn('euclidean-rgb'),
  pixelAspectRatio: number = 1,
  colorSelectionMode: ColorSelectionMode = 'nearest',
  colorSelectionParam: number = 1,
  noiseAmount: number = 0.5, edgeStrength: number = 1, edgeInvert: boolean = false,
  directionAngle: number = 0, directionalSpread: number = 0.5
): void {
  const par = pixelAspectRatio || 1;
  const strange = colorSelectionMode !== 'nearest';
  const isDirectional = technique === 'directional';
  const rad = directionAngle * Math.PI / 180;
  const cosA = Math.cos(rad), sinA = Math.sin(rad);
  const stretchFactor = 1 + directionalSpread * 3;

  const paletteSorted = palette ? [...palette]
    .map(c => ({ color: c, lum: 0.299 * c.r / 255 + 0.587 * c.g / 255 + 0.114 * c.b / 255 }))
    .sort((a, b) => a.lum - b.lum) : null;

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const idx = (y * width + x) * 3;
      let lx: number, ly: number;
      if (isDirectional) {
        lx = Math.floor((x * cosA + y * sinA) * par);
        ly = Math.floor((-x * sinA + y * cosA) / stretchFactor);
      } else {
        lx = Math.floor(x * par);
        ly = y;
      }
      let threshold = getBlueNoiseThreshold(noiseData, lx, ly, ditherScale);

      const r = buf[idx], g = buf[idx + 1], b = buf[idx + 2];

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
        const pixLum = 0.299 * r + 0.587 * g + 0.114 * b;
        const sorted = paletteSorted!;
        let loIdx = 0, hiIdx = sorted.length - 1;
        for (let pi = 0; pi < sorted.length - 1; pi++) {
          if (pixLum >= sorted[pi].lum && pixLum <= sorted[pi + 1].lum) { loIdx = pi; hiIdx = pi + 1; break; }
        }
        if (pixLum <= sorted[0].lum) { loIdx = 0; hiIdx = Math.min(1, sorted.length - 1); }
        if (pixLum >= sorted[sorted.length - 1].lum) { loIdx = Math.max(0, sorted.length - 2); hiIdx = sorted.length - 1; }
        const a = sorted[loIdx].color, bCol = sorted[hiIdx].color;
        const range = sorted[hiIdx].lum - sorted[loIdx].lum;
        const blend = range < 1e-6 ? 0.5 : (pixLum - sorted[loIdx].lum) / range;
        const pick = blend > threshold * localStrength ? bCol : a;
        buf[idx] = pick.r / 255; buf[idx + 1] = pick.g / 255; buf[idx + 2] = pick.b / 255;
      } else if (palette) {
        const bias = (threshold - 0.5) * 0.2 * localStrength;
        const br = Math.max(0, Math.min(1, r + bias));
        const bg = Math.max(0, Math.min(1, g + bias));
        const bb = Math.max(0, Math.min(1, b + bias));
        const c = strange
          ? selectPaletteColor(br, bg, bb, palette, distFn, colorSelectionMode, x, y, colorSelectionParam)
          : findClosestPaletteColor(br, bg, bb, palette, distFn);
        buf[idx] = c.r / 255; buf[idx + 1] = c.g / 255; buf[idx + 2] = c.b / 255;
      } else if (technique === 'intermediate') {
        const n = colorCount - 1;
        if (n <= 0) { buf[idx] = buf[idx + 1] = buf[idx + 2] = 0; continue; }
        const intCh = (v: number) => {
          const scaled = v * n;
          const lo = Math.floor(scaled) / n;
          const hi = Math.min(Math.ceil(scaled) / n, 1);
          const bl = scaled - Math.floor(scaled);
          return bl > threshold * localStrength ? hi : lo;
        };
        buf[idx] = intCh(r); buf[idx + 1] = intCh(g); buf[idx + 2] = intCh(b);
      } else {
        const bias = (threshold - 0.5) / colorCount * localStrength;
        buf[idx] = Math.max(0, Math.min(1, quantizeChannel(r + bias, colorCount)));
        buf[idx + 1] = Math.max(0, Math.min(1, quantizeChannel(g + bias, colorCount)));
        buf[idx + 2] = Math.max(0, Math.min(1, quantizeChannel(b + bias, colorCount)));
      }
    }
  }
}
