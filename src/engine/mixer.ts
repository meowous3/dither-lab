// Mixer: orchestrates N dithering layers with various blend modes

import type { MixerConfig, MixerLayer, Color, ColorDistanceMetric, ColorSelectionMode, SequentialColorMode } from './types';
import { ditherLayer } from './dither-layer';
import { findClosestPaletteColor, getDistanceFn, pixelHash, quantizeChannel, selectPaletteColor } from './quantize';
import { getBayerMatrix } from './bayer';
import { getPatternMatrix } from './patterns';
import { loadBlueNoise, getBlueNoiseThreshold } from './blue-noise';

export async function applyMixer(
  inputBuf: Float32Array,
  width: number,
  height: number,
  config: MixerConfig,
  colorCount: number,
  palette: Color[] | undefined,
  pixelAspectRatio: number,
  colorDistanceMetric: ColorDistanceMetric = 'euclidean-rgb',
  colorSelectionMode: ColorSelectionMode = 'nearest',
  colorSelectionParam: number = 1,
): Promise<Float32Array> {
  let enabledLayers = config.layers.filter(l => l.enabled);
  if (enabledLayers.length === 0) return inputBuf;

  // When not per-layer, override each layer's color settings with main panel values
  if (!config.perLayerColorSelection) {
    enabledLayers = enabledLayers.map(l => ({
      ...l,
      colorDistanceMetric: colorDistanceMetric,
      colorSelectionMode: colorSelectionMode,
      colorSelectionParam: colorSelectionParam,
    }));
  }

  // Pixel scale: downsample input to block resolution
  const ps = config.pixelScale || 1;
  let buf = inputBuf;
  let w = width, h = height;
  if (ps > 1) {
    w = Math.max(1, Math.ceil(width / ps));
    h = Math.max(1, Math.ceil(height / ps));
    const ds = new Float32Array(w * h * 3);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const sx = Math.min(x * ps, width - 1);
        const sy = Math.min(y * ps, height - 1);
        const si = (sy * width + sx) * 3;
        const di = (y * w + x) * 3;
        ds[di] = inputBuf[si]; ds[di + 1] = inputBuf[si + 1]; ds[di + 2] = inputBuf[si + 2];
      }
    }
    buf = ds;
  }

  let result: Float32Array;
  switch (config.blendMode) {
    case 'output-blend':
      result = await outputBlend(buf, w, h, enabledLayers, colorCount, palette, pixelAspectRatio);
      break;
    case 'decision-blend':
      result = await decisionBlend(buf, w, h, enabledLayers, colorCount, palette, pixelAspectRatio);
      break;
    case 'sequential': {
      const seqColorMode = (config.sequentialColorMode === 'single' || !config.sequentialColorMode) ? 'dominant-bias' : config.sequentialColorMode;
      result = await sequential(buf, w, h, enabledLayers, colorCount, palette, pixelAspectRatio, colorDistanceMetric, colorSelectionMode, colorSelectionParam, seqColorMode);
      break;
    }
    case 'feedback': {
      const fbDist = config.perLayerColorSelection ? enabledLayers[0].colorDistanceMetric : colorDistanceMetric;
      const fbMode = config.perLayerColorSelection ? enabledLayers[0].colorSelectionMode : colorSelectionMode;
      const fbParam = config.perLayerColorSelection ? enabledLayers[0].colorSelectionParam : colorSelectionParam;
      result = await feedback(buf, w, h, enabledLayers, colorCount, palette, pixelAspectRatio, fbDist, fbMode, fbParam);
      break;
    }
    case 'threshold-blend': {
      const tbColorMode = (config.sequentialColorMode === 'single' || !config.sequentialColorMode) ? 'dominant-bias' : config.sequentialColorMode;
      result = await thresholdBlend(buf, w, h, enabledLayers, colorCount, palette, pixelAspectRatio, colorDistanceMetric, colorSelectionMode, colorSelectionParam, tbColorMode);
      break;
    }
    default:
      result = await outputBlend(buf, w, h, enabledLayers, colorCount, palette, pixelAspectRatio);
      break;
  }

  // Upsample back to original resolution
  if (ps > 1) {
    const up = new Float32Array(width * height * 3);
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const sx = Math.min(Math.floor(x * w / width), w - 1);
        const sy = Math.min(Math.floor(y * h / height), h - 1);
        const si = (sy * w + sx) * 3;
        const di = (y * width + x) * 3;
        up[di] = result[si]; up[di + 1] = result[si + 1]; up[di + 2] = result[si + 2];
      }
    }
    return up;
  }

  return result;
}

/** Run each layer, weighted-average the outputs */
async function outputBlend(
  inputBuf: Float32Array, width: number, height: number,
  layers: MixerLayer[], colorCount: number, palette: Color[] | undefined,
  pixelAspectRatio: number,
): Promise<Float32Array> {
  const totalPixels = width * height;
  const layerBufs = await runAllLayers(inputBuf, width, height, layers, colorCount, palette, pixelAspectRatio);

  const totalWeight = layers.reduce((s, l) => s + l.weight, 0) || 1;
  const result = new Float32Array(totalPixels * 3);

  for (let i = 0; i < totalPixels; i++) {
    let r = 0, g = 0, b = 0;
    for (let li = 0; li < layers.length; li++) {
      const w = layers[li].weight / totalWeight;
      const buf = layerBufs[li];
      r += buf[i * 3] * w;
      g += buf[i * 3 + 1] * w;
      b += buf[i * 3 + 2] * w;
    }
    result[i * 3] = r;
    result[i * 3 + 1] = g;
    result[i * 3 + 2] = b;
  }

  return result;
}

/** Per-block stochastic pick */
async function decisionBlend(
  inputBuf: Float32Array, width: number, height: number,
  layers: MixerLayer[], colorCount: number, palette: Color[] | undefined,
  pixelAspectRatio: number,
): Promise<Float32Array> {
  const totalPixels = width * height;
  const layerBufs = await runAllLayers(inputBuf, width, height, layers, colorCount, palette, pixelAspectRatio);

  const totalWeight = layers.reduce((s, l) => s + l.weight, 0) || 1;
  const blockSize = Math.max(1, Math.min(...layers.map(l => l.ditherScale)));
  const result = new Float32Array(totalPixels * 3);

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = y * width + x;
      const bx = Math.floor(x / blockSize);
      const by = Math.floor(y / blockSize);
      const h = pixelHash(bx, by);

      let cumulative = 0;
      let picked = 0;
      for (let li = 0; li < layers.length; li++) {
        cumulative += layers[li].weight / totalWeight;
        if (h < cumulative) { picked = li; break; }
      }

      const buf = layerBufs[picked];
      result[i * 3] = buf[i * 3];
      result[i * 3 + 1] = buf[i * 3 + 1];
      result[i * 3 + 2] = buf[i * 3 + 2];
    }
  }

  return result;
}

/** Bias stacking: each layer contributes a weighted threshold bias without
 *  quantizing. Only the final pass snaps to palette. Creates genuinely
 *  hybrid patterns from accumulated biases of different algorithms. */
async function sequential(
  inputBuf: Float32Array, width: number, height: number,
  layers: MixerLayer[], colorCount: number, palette: Color[] | undefined,
  pixelAspectRatio: number,
  mainDistMetric: ColorDistanceMetric = 'euclidean-rgb',
  mainCsMode: ColorSelectionMode = 'nearest',
  mainCsParam: number = 1,
  seqColorMode: SequentialColorMode = 'single',
): Promise<Float32Array> {
  switch (seqColorMode) {
    case 'weighted-vote':
      return sequentialWeightedVote(inputBuf, width, height, layers, colorCount, palette, pixelAspectRatio);
    case 'dominant-bias':
      return sequentialDominantBias(inputBuf, width, height, layers, colorCount, palette, pixelAspectRatio);
    case 'two-pass':
      return sequentialTwoPass(inputBuf, width, height, layers, colorCount, palette, pixelAspectRatio);
    default:
      return sequentialSingle(inputBuf, width, height, layers, colorCount, palette, pixelAspectRatio, mainDistMetric, mainCsMode, mainCsParam);
  }
}

/** Single color selection: bias stack + one quantize pass */
async function sequentialSingle(
  inputBuf: Float32Array, width: number, height: number,
  layers: MixerLayer[], colorCount: number, palette: Color[] | undefined,
  pixelAspectRatio: number,
  distMetric: ColorDistanceMetric, csMode: ColorSelectionMode, csParam: number,
): Promise<Float32Array> {
  const totalPixels = width * height;
  const { biasR, biasG, biasB } = await accumulateBiases(inputBuf, width, height, layers, colorCount, pixelAspectRatio, false, palette);

  const distFn = getDistanceFn(distMetric);
  const strange = csMode !== 'nearest';
  const result = new Float32Array(inputBuf);

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = y * width + x;
      const r = Math.max(0, Math.min(1, result[i * 3] + biasR[i]));
      const g = Math.max(0, Math.min(1, result[i * 3 + 1] + biasG[i]));
      const b = Math.max(0, Math.min(1, result[i * 3 + 2] + biasB[i]));
      if (palette) {
        const c = strange ? selectPaletteColor(r, g, b, palette, distFn, csMode, x, y, csParam) : findClosestPaletteColor(r, g, b, palette, distFn);
        result[i * 3] = c.r / 255; result[i * 3 + 1] = c.g / 255; result[i * 3 + 2] = c.b / 255;
      } else {
        result[i * 3] = quantizeChannel(r, colorCount); result[i * 3 + 1] = quantizeChannel(g, colorCount); result[i * 3 + 2] = quantizeChannel(b, colorCount);
      }
    }
  }
  return result;
}

/** Weighted vote: each layer quantizes independently, per-pixel vote picks one palette color */
async function sequentialWeightedVote(
  inputBuf: Float32Array, width: number, height: number,
  layers: MixerLayer[], colorCount: number, palette: Color[] | undefined,
  pixelAspectRatio: number,
): Promise<Float32Array> {
  if (!palette) return sequentialSingle(inputBuf, width, height, layers, colorCount, palette, pixelAspectRatio, 'euclidean-rgb', 'nearest', 1);

  const totalPixels = width * height;
  const { biasR, biasG, biasB, perLayerBias } = await accumulateBiases(inputBuf, width, height, layers, colorCount, pixelAspectRatio, true, palette);

  // Each layer quantizes with its own color selection using the combined bias pattern
  const layerResults: Color[][] = [];
  for (let li = 0; li < layers.length; li++) {
    const layer = layers[li];
    const distFn = getDistanceFn(layer.colorDistanceMetric);
    const strange = layer.colorSelectionMode !== 'nearest';
    const colors: Color[] = new Array(totalPixels);
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const i = y * width + x;
        const r = Math.max(0, Math.min(1, inputBuf[i * 3] + biasR[i]));
        const g = Math.max(0, Math.min(1, inputBuf[i * 3 + 1] + biasG[i]));
        const b = Math.max(0, Math.min(1, inputBuf[i * 3 + 2] + biasB[i]));
        colors[i] = strange
          ? selectPaletteColor(r, g, b, palette, distFn, layer.colorSelectionMode, x, y, layer.colorSelectionParam)
          : findClosestPaletteColor(r, g, b, palette, distFn);
      }
    }
    layerResults.push(colors);
  }

  // Weighted vote per pixel
  const totalWeight = layers.reduce((s, l) => s + l.weight, 0) || 1;
  const result = new Float32Array(totalPixels * 3);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = y * width + x;
      // Tally votes: accumulate weight for each unique color
      const votes = new Map<number, { color: Color; weight: number }>();
      for (let li = 0; li < layers.length; li++) {
        const c = layerResults[li][i];
        const key = c.r * 65536 + c.g * 256 + c.b;
        const existing = votes.get(key);
        if (existing) existing.weight += layers[li].weight;
        else votes.set(key, { color: c, weight: layers[li].weight });
      }
      // Pick highest-voted color
      let bestWeight = -1, bestColor = layerResults[0][i];
      for (const v of votes.values()) {
        if (v.weight > bestWeight) { bestWeight = v.weight; bestColor = v.color; }
      }
      result[i * 3] = bestColor.r / 255; result[i * 3 + 1] = bestColor.g / 255; result[i * 3 + 2] = bestColor.b / 255;
    }
  }
  return result;
}

/** Dominant bias: quantize each pixel using whichever layer contributed the most bias */
async function sequentialDominantBias(
  inputBuf: Float32Array, width: number, height: number,
  layers: MixerLayer[], colorCount: number, palette: Color[] | undefined,
  pixelAspectRatio: number,
): Promise<Float32Array> {
  if (!palette) return sequentialSingle(inputBuf, width, height, layers, colorCount, palette, pixelAspectRatio, 'euclidean-rgb', 'nearest', 1);

  const totalPixels = width * height;
  const { biasR, biasG, biasB, perLayerBias } = await accumulateBiases(inputBuf, width, height, layers, colorCount, pixelAspectRatio, true, palette);

  const result = new Float32Array(totalPixels * 3);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = y * width + x;
      // Find which layer had the largest absolute bias at this pixel
      let maxBias = -1, dominantIdx = 0;
      for (let li = 0; li < layers.length; li++) {
        const absBias = Math.abs(perLayerBias![li][i]);
        if (absBias > maxBias) { maxBias = absBias; dominantIdx = li; }
      }
      const layer = layers[dominantIdx];
      const distFn = getDistanceFn(layer.colorDistanceMetric);
      const r = Math.max(0, Math.min(1, inputBuf[i * 3] + biasR[i]));
      const g = Math.max(0, Math.min(1, inputBuf[i * 3 + 1] + biasG[i]));
      const b = Math.max(0, Math.min(1, inputBuf[i * 3 + 2] + biasB[i]));
      const c = layer.colorSelectionMode !== 'nearest'
        ? selectPaletteColor(r, g, b, palette, distFn, layer.colorSelectionMode, x, y, layer.colorSelectionParam)
        : findClosestPaletteColor(r, g, b, palette, distFn);
      result[i * 3] = c.r / 255; result[i * 3 + 1] = c.g / 255; result[i * 3 + 2] = c.b / 255;
    }
  }
  return result;
}

/** Two-pass: first layer bias+quantize, then subsequent layers correct the error with their own color selection */
async function sequentialTwoPass(
  inputBuf: Float32Array, width: number, height: number,
  layers: MixerLayer[], colorCount: number, palette: Color[] | undefined,
  pixelAspectRatio: number,
): Promise<Float32Array> {
  if (!palette || layers.length < 2) {
    const l = layers[0];
    return sequentialSingle(inputBuf, width, height, layers, colorCount, palette, pixelAspectRatio, l.colorDistanceMetric, l.colorSelectionMode, l.colorSelectionParam);
  }

  const totalPixels = width * height;

  // First pass: bias from layer 0, quantize with layer 0's color selection
  const bias0 = await extractBiasMap(width, height, layers[0], pixelAspectRatio, inputBuf);
  const distFn0 = getDistanceFn(layers[0].colorDistanceMetric);
  const strange0 = layers[0].colorSelectionMode !== 'nearest';
  const w0 = layers[0].weight;
  const result = new Float32Array(totalPixels * 3);

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = y * width + x;
      const bias = bias0[i] / colorCount * layers[0].ditherStrength * w0;
      const r = Math.max(0, Math.min(1, inputBuf[i * 3] + bias));
      const g = Math.max(0, Math.min(1, inputBuf[i * 3 + 1] + bias));
      const b = Math.max(0, Math.min(1, inputBuf[i * 3 + 2] + bias));
      const c = strange0
        ? selectPaletteColor(r, g, b, palette, distFn0, layers[0].colorSelectionMode, x, y, layers[0].colorSelectionParam)
        : findClosestPaletteColor(r, g, b, palette, distFn0);
      result[i * 3] = c.r / 255; result[i * 3 + 1] = c.g / 255; result[i * 3 + 2] = c.b / 255;
    }
  }

  // Subsequent passes: compute error, apply correction biased by each layer
  for (let li = 1; li < layers.length; li++) {
    const layer = layers[li];
    const biasMap = await extractBiasMap(width, height, layer, pixelAspectRatio, inputBuf);
    const distFn = getDistanceFn(layer.colorDistanceMetric);
    const strange = layer.colorSelectionMode !== 'nearest';
    const wt = layer.weight;

    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const i = y * width + x;
        // Error: what current result got wrong
        const errR = inputBuf[i * 3] - result[i * 3];
        const errG = inputBuf[i * 3 + 1] - result[i * 3 + 1];
        const errB = inputBuf[i * 3 + 2] - result[i * 3 + 2];
        const bias = biasMap[i] / colorCount * layer.ditherStrength;
        // Apply bias to error-corrected pixel
        const r = Math.max(0, Math.min(1, result[i * 3] + errR * wt + bias * wt));
        const g = Math.max(0, Math.min(1, result[i * 3 + 1] + errG * wt + bias * wt));
        const b = Math.max(0, Math.min(1, result[i * 3 + 2] + errB * wt + bias * wt));
        const c = strange
          ? selectPaletteColor(r, g, b, palette, distFn, layer.colorSelectionMode, x, y, layer.colorSelectionParam)
          : findClosestPaletteColor(r, g, b, palette, distFn);
        result[i * 3] = c.r / 255; result[i * 3 + 1] = c.g / 255; result[i * 3 + 2] = c.b / 255;
      }
    }
  }

  return result;
}

/** Threshold blend: extract threshold maps from all layers (including true virtual
 *  thresholds from error diffusion), blend them, then single quantization pass.
 *  Unlike sequential which uses proxy hashes for error diffusion, this actually
 *  runs error diffusion to extract real per-pixel thresholds. */
async function thresholdBlend(
  inputBuf: Float32Array, width: number, height: number,
  layers: MixerLayer[], colorCount: number, palette: Color[] | undefined,
  pixelAspectRatio: number,
  distMetric: ColorDistanceMetric, csMode: ColorSelectionMode, csParam: number,
  colorMode: SequentialColorMode = 'single',
): Promise<Float32Array> {
  const totalPixels = width * height;

  // Accumulate biases with real virtual thresholds for error diffusion
  const biasR = new Float32Array(totalPixels);
  const biasG = new Float32Array(totalPixels);
  const biasB = new Float32Array(totalPixels);
  const perLayerBias: Float32Array[] = [];
  const totalWeight = layers.reduce((s, l) => s + l.weight, 0) || 1;

  const ERROR_DIFFUSION = new Set(['floyd-steinberg', 'jarvis-judice-ninke', 'stucki', 'atkinson', 'burkes', 'sierra', 'sierra-two-row', 'sierra-lite']);

  for (const layer of layers) {
    const w = layer.weight / totalWeight;
    const thresholdMap = ERROR_DIFFUSION.has(layer.algorithm)
      ? await extractVirtualThresholds(inputBuf, width, height, layer, colorCount, palette, pixelAspectRatio)
      : await extractBiasMap(width, height, layer, pixelAspectRatio, inputBuf);

    const layerBias = new Float32Array(totalPixels);
    for (let i = 0; i < totalPixels; i++) {
      const bias = thresholdMap[i] / colorCount * layer.ditherStrength * w;
      biasR[i] += bias; biasG[i] += bias; biasB[i] += bias;
      layerBias[i] = bias;
    }
    perLayerBias.push(layerBias);
  }

  // Dispatch to color mode (reuse sequential implementations)
  switch (colorMode) {
    case 'weighted-vote':
      return thresholdBlendWeightedVote(inputBuf, width, height, layers, colorCount, palette, biasR, biasG, biasB);
    case 'dominant-bias':
      return thresholdBlendDominantBias(inputBuf, width, height, layers, colorCount, palette, biasR, biasG, biasB, perLayerBias);
    case 'two-pass':
      return thresholdBlendTwoPass(inputBuf, width, height, layers, colorCount, palette, pixelAspectRatio, ERROR_DIFFUSION);
    default:
      return thresholdBlendSingle(inputBuf, width, height, colorCount, palette, biasR, biasG, biasB, distMetric, csMode, csParam);
  }
}

function thresholdBlendSingle(
  inputBuf: Float32Array, width: number, height: number,
  colorCount: number, palette: Color[] | undefined,
  biasR: Float32Array, biasG: Float32Array, biasB: Float32Array,
  distMetric: ColorDistanceMetric, csMode: ColorSelectionMode, csParam: number,
): Float32Array {
  const totalPixels = width * height;
  const distFn = getDistanceFn(distMetric);
  const strange = csMode !== 'nearest';
  const result = new Float32Array(inputBuf);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = y * width + x;
      const r = Math.max(0, Math.min(1, result[i * 3] + biasR[i]));
      const g = Math.max(0, Math.min(1, result[i * 3 + 1] + biasG[i]));
      const b = Math.max(0, Math.min(1, result[i * 3 + 2] + biasB[i]));
      if (palette) {
        const c = strange ? selectPaletteColor(r, g, b, palette, distFn, csMode, x, y, csParam) : findClosestPaletteColor(r, g, b, palette, distFn);
        result[i * 3] = c.r / 255; result[i * 3 + 1] = c.g / 255; result[i * 3 + 2] = c.b / 255;
      } else {
        result[i * 3] = quantizeChannel(r, colorCount); result[i * 3 + 1] = quantizeChannel(g, colorCount); result[i * 3 + 2] = quantizeChannel(b, colorCount);
      }
    }
  }
  return result;
}

function thresholdBlendWeightedVote(
  inputBuf: Float32Array, width: number, height: number,
  layers: MixerLayer[], colorCount: number, palette: Color[] | undefined,
  biasR: Float32Array, biasG: Float32Array, biasB: Float32Array,
): Float32Array {
  if (!palette) return thresholdBlendSingle(inputBuf, width, height, colorCount, palette, biasR, biasG, biasB, 'euclidean-rgb', 'nearest', 1);
  const totalPixels = width * height;
  const result = new Float32Array(totalPixels * 3);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = y * width + x;
      const r = Math.max(0, Math.min(1, inputBuf[i * 3] + biasR[i]));
      const g = Math.max(0, Math.min(1, inputBuf[i * 3 + 1] + biasG[i]));
      const b = Math.max(0, Math.min(1, inputBuf[i * 3 + 2] + biasB[i]));
      const votes = new Map<number, { color: Color; weight: number }>();
      for (const layer of layers) {
        const distFn = getDistanceFn(layer.colorDistanceMetric);
        const c = layer.colorSelectionMode !== 'nearest'
          ? selectPaletteColor(r, g, b, palette, distFn, layer.colorSelectionMode, x, y, layer.colorSelectionParam)
          : findClosestPaletteColor(r, g, b, palette, distFn);
        const key = c.r * 65536 + c.g * 256 + c.b;
        const ex = votes.get(key);
        if (ex) ex.weight += layer.weight; else votes.set(key, { color: c, weight: layer.weight });
      }
      let bestW = -1, bestC = palette[0];
      for (const v of votes.values()) { if (v.weight > bestW) { bestW = v.weight; bestC = v.color; } }
      result[i * 3] = bestC.r / 255; result[i * 3 + 1] = bestC.g / 255; result[i * 3 + 2] = bestC.b / 255;
    }
  }
  return result;
}

function thresholdBlendDominantBias(
  inputBuf: Float32Array, width: number, height: number,
  layers: MixerLayer[], colorCount: number, palette: Color[] | undefined,
  biasR: Float32Array, biasG: Float32Array, biasB: Float32Array,
  perLayerBias: Float32Array[],
): Float32Array {
  if (!palette) return thresholdBlendSingle(inputBuf, width, height, colorCount, palette, biasR, biasG, biasB, 'euclidean-rgb', 'nearest', 1);
  const totalPixels = width * height;
  const result = new Float32Array(totalPixels * 3);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = y * width + x;
      let maxBias = -1, domIdx = 0;
      for (let li = 0; li < layers.length; li++) {
        const ab = Math.abs(perLayerBias[li][i]);
        if (ab > maxBias) { maxBias = ab; domIdx = li; }
      }
      const layer = layers[domIdx];
      const distFn = getDistanceFn(layer.colorDistanceMetric);
      const r = Math.max(0, Math.min(1, inputBuf[i * 3] + biasR[i]));
      const g = Math.max(0, Math.min(1, inputBuf[i * 3 + 1] + biasG[i]));
      const b = Math.max(0, Math.min(1, inputBuf[i * 3 + 2] + biasB[i]));
      const c = layer.colorSelectionMode !== 'nearest'
        ? selectPaletteColor(r, g, b, palette, distFn, layer.colorSelectionMode, x, y, layer.colorSelectionParam)
        : findClosestPaletteColor(r, g, b, palette, distFn);
      result[i * 3] = c.r / 255; result[i * 3 + 1] = c.g / 255; result[i * 3 + 2] = c.b / 255;
    }
  }
  return result;
}

async function thresholdBlendTwoPass(
  inputBuf: Float32Array, width: number, height: number,
  layers: MixerLayer[], colorCount: number, palette: Color[] | undefined,
  pixelAspectRatio: number, ERROR_DIFFUSION: Set<string>,
): Promise<Float32Array> {
  if (!palette || layers.length < 2) {
    const l = layers[0];
    const map = ERROR_DIFFUSION.has(l.algorithm)
      ? await extractVirtualThresholds(inputBuf, width, height, l, colorCount, palette, pixelAspectRatio)
      : await extractBiasMap(width, height, l, pixelAspectRatio, inputBuf);
    const bias = new Float32Array(width * height);
    for (let i = 0; i < bias.length; i++) bias[i] = map[i] / colorCount * l.ditherStrength;
    return thresholdBlendSingle(inputBuf, width, height, colorCount, palette, bias, bias, bias, l.colorDistanceMetric, l.colorSelectionMode, l.colorSelectionParam);
  }

  // First pass with layer 0
  const map0 = ERROR_DIFFUSION.has(layers[0].algorithm)
    ? await extractVirtualThresholds(inputBuf, width, height, layers[0], colorCount, palette, pixelAspectRatio)
    : await extractBiasMap(width, height, layers[0], pixelAspectRatio, inputBuf);
  const distFn0 = getDistanceFn(layers[0].colorDistanceMetric);
  const strange0 = layers[0].colorSelectionMode !== 'nearest';
  const totalPixels = width * height;
  const result = new Float32Array(totalPixels * 3);

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = y * width + x;
      const bias = map0[i] / colorCount * layers[0].ditherStrength * layers[0].weight;
      const r = Math.max(0, Math.min(1, inputBuf[i * 3] + bias));
      const g = Math.max(0, Math.min(1, inputBuf[i * 3 + 1] + bias));
      const b = Math.max(0, Math.min(1, inputBuf[i * 3 + 2] + bias));
      const c = strange0
        ? selectPaletteColor(r, g, b, palette, distFn0, layers[0].colorSelectionMode, x, y, layers[0].colorSelectionParam)
        : findClosestPaletteColor(r, g, b, palette, distFn0);
      result[i * 3] = c.r / 255; result[i * 3 + 1] = c.g / 255; result[i * 3 + 2] = c.b / 255;
    }
  }

  // Subsequent passes correct the error
  for (let li = 1; li < layers.length; li++) {
    const layer = layers[li];
    const mapN = ERROR_DIFFUSION.has(layer.algorithm)
      ? await extractVirtualThresholds(inputBuf, width, height, layer, colorCount, palette, pixelAspectRatio)
      : await extractBiasMap(width, height, layer, pixelAspectRatio, inputBuf);
    const distFn = getDistanceFn(layer.colorDistanceMetric);
    const strange = layer.colorSelectionMode !== 'nearest';

    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const i = y * width + x;
        const errR = inputBuf[i * 3] - result[i * 3];
        const errG = inputBuf[i * 3 + 1] - result[i * 3 + 1];
        const errB = inputBuf[i * 3 + 2] - result[i * 3 + 2];
        const bias = mapN[i] / colorCount * layer.ditherStrength;
        const r = Math.max(0, Math.min(1, result[i * 3] + errR * layer.weight + bias * layer.weight));
        const g = Math.max(0, Math.min(1, result[i * 3 + 1] + errG * layer.weight + bias * layer.weight));
        const b = Math.max(0, Math.min(1, result[i * 3 + 2] + errB * layer.weight + bias * layer.weight));
        const c = strange
          ? selectPaletteColor(r, g, b, palette, distFn, layer.colorSelectionMode, x, y, layer.colorSelectionParam)
          : findClosestPaletteColor(r, g, b, palette, distFn);
        result[i * 3] = c.r / 255; result[i * 3 + 1] = c.g / 255; result[i * 3 + 2] = c.b / 255;
      }
    }
  }
  return result;
}

/** Extract virtual thresholds from error diffusion by running the algorithm
 *  and comparing input vs output. Returns a threshold map where each value
 *  represents the effective per-pixel decision the algorithm made. */
async function extractVirtualThresholds(
  inputBuf: Float32Array, width: number, height: number,
  layer: MixerLayer, colorCount: number, palette: Color[] | undefined,
  pixelAspectRatio: number,
): Promise<Float32Array> {
  const totalPixels = width * height;

  // Run the full error diffusion algorithm on a clone
  const dithered = await ditherLayer(new Float32Array(inputBuf), width, height, layer, colorCount, palette, pixelAspectRatio);

  // Extract virtual threshold: compare input luminance to output luminance
  // If the algorithm rounded UP (output brighter than expected), threshold was low
  // If it rounded DOWN (output darker), threshold was high
  const thresholds = new Float32Array(totalPixels);
  for (let i = 0; i < totalPixels; i++) {
    const inR = inputBuf[i * 3], inG = inputBuf[i * 3 + 1], inB = inputBuf[i * 3 + 2];
    const outR = dithered[i * 3], outG = dithered[i * 3 + 1], outB = dithered[i * 3 + 2];

    const inLum = 0.299 * inR + 0.587 * inG + 0.114 * inB;
    const outLum = 0.299 * outR + 0.587 * outG + 0.114 * outB;

    // Find the two quantization levels this pixel sits between
    const n = colorCount - 1;
    if (n <= 0) {
      thresholds[i] = 0;
      continue;
    }
    const lo = Math.floor(inLum * n) / n;
    const hi = Math.min(Math.ceil(inLum * n) / n, 1);
    const range = hi - lo;

    if (range < 1e-6) {
      thresholds[i] = 0; // pixel is exactly on a quantization level
    } else {
      // Where the output fell relative to the two levels
      // outLum closer to hi → threshold was low (pixel got pushed up) → negative bias
      // outLum closer to lo → threshold was high (pixel stayed down) → positive bias
      const fraction = (inLum - lo) / range; // how far input is between lo and hi (0-1)
      const picked = outLum >= (lo + hi) / 2 ? 1 : 0; // did it pick hi or lo?

      // Convert to bias: if picked=1 (hi), the threshold was below fraction → bias should be negative-ish
      // if picked=0 (lo), threshold was above fraction → bias should be positive-ish
      thresholds[i] = picked === 1 ? (fraction - 0.5) : -(fraction - 0.5);
    }
  }

  return thresholds;
}

const ERROR_DIFFUSION_SET = new Set(['floyd-steinberg', 'jarvis-judice-ninke', 'stucki', 'atkinson', 'burkes', 'sierra', 'sierra-two-row', 'sierra-lite']);

/** Shared bias accumulation helper — uses real virtual thresholds for error diffusion */
async function accumulateBiases(
  inputBuf: Float32Array, width: number, height: number,
  layers: MixerLayer[], colorCount: number, pixelAspectRatio: number,
  trackPerLayer: boolean = false,
  palette?: Color[],
): Promise<{ biasR: Float32Array; biasG: Float32Array; biasB: Float32Array; perLayerBias?: Float32Array[] }> {
  const totalPixels = width * height;
  const biasR = new Float32Array(totalPixels);
  const biasG = new Float32Array(totalPixels);
  const biasB = new Float32Array(totalPixels);
  const perLayerBias: Float32Array[] | undefined = trackPerLayer ? [] : undefined;

  const totalWeight = layers.reduce((s, l) => s + l.weight, 0) || 1;
  for (const layer of layers) {
    // Use real virtual thresholds for error diffusion, proxy bias for ordered/blue-noise
    const biasMap = ERROR_DIFFUSION_SET.has(layer.algorithm)
      ? await extractVirtualThresholds(inputBuf, width, height, layer, colorCount, palette, pixelAspectRatio)
      : await extractBiasMap(width, height, layer, pixelAspectRatio, inputBuf);
    const w = layer.weight / totalWeight;
    if (trackPerLayer) {
      const layerBias = new Float32Array(totalPixels);
      for (let i = 0; i < totalPixels; i++) {
        const bias = biasMap[i] / colorCount * layer.ditherStrength * w;
        biasR[i] += bias; biasG[i] += bias; biasB[i] += bias;
        layerBias[i] = bias;
      }
      perLayerBias!.push(layerBias);
    } else {
      for (let i = 0; i < totalPixels; i++) {
        const bias = biasMap[i] / colorCount * layer.ditherStrength * w;
        biasR[i] += bias; biasG[i] += bias; biasB[i] += bias;
      }
    }
  }
  return { biasR, biasG, biasB, perLayerBias };
}

/** Error residual chain: Layer A dithers the original. Compute the error
 *  (original - A output). Layer B dithers the error. Add B's correction
 *  back. Each subsequent layer corrects what previous layers got wrong. */
async function feedback(
  inputBuf: Float32Array, width: number, height: number,
  layers: MixerLayer[], colorCount: number, palette: Color[] | undefined,
  pixelAspectRatio: number,
  mainDistMetric: ColorDistanceMetric = 'euclidean-rgb',
  mainCsMode: ColorSelectionMode = 'nearest',
  mainCsParam: number = 1,
): Promise<Float32Array> {
  const totalPixels = width * height;

  // Layer 0 dithers the original
  let result = await ditherLayer(new Float32Array(inputBuf), width, height, layers[0], colorCount, palette, pixelAspectRatio);

  // Each subsequent layer corrects the residual error
  for (let li = 1; li < layers.length; li++) {
    const layer = layers[li];

    // Compute residual: what the current result got wrong
    const residual = new Float32Array(totalPixels * 3);
    for (let i = 0; i < totalPixels * 3; i++) {
      // Shift to 0-1 range: 0.5 = no error, >0.5 = result too dark, <0.5 = result too bright
      residual[i] = (inputBuf[i] - result[i]) * 0.5 + 0.5;
    }

    // Dither the residual
    const correctionDithered = await ditherLayer(residual, width, height, layer, colorCount, palette, pixelAspectRatio);

    // Unshift and apply correction
    const w = layer.weight;
    for (let i = 0; i < totalPixels * 3; i++) {
      const correction = (correctionDithered[i] - 0.5) * 2;
      result[i] = Math.max(0, Math.min(1, result[i] + correction * w));
    }
  }

  // Final quantize to palette using main panel color selection
  if (palette) {
    const distFn = getDistanceFn(mainDistMetric);
    const strange = mainCsMode !== 'nearest';
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const i = y * width + x;
        const c = strange
          ? selectPaletteColor(result[i * 3], result[i * 3 + 1], result[i * 3 + 2], palette, distFn, mainCsMode, x, y, mainCsParam)
          : findClosestPaletteColor(result[i * 3], result[i * 3 + 1], result[i * 3 + 2], palette, distFn);
        result[i * 3] = c.r / 255;
        result[i * 3 + 1] = c.g / 255;
        result[i * 3 + 2] = c.b / 255;
      }
    }
  }

  return result;
}

// --- Bias extraction for sequential mode ---

/** Extract per-pixel threshold bias (0-centered) from a layer's algorithm,
 *  with technique modifications applied (noise, edge, directional). */
async function extractBiasMap(
  width: number, height: number,
  layer: MixerLayer, pixelAspectRatio: number,
  inputBuf?: Float32Array,
): Promise<Float32Array> {
  const totalPixels = width * height;
  const biasMap = new Float32Array(totalPixels);
  const { algorithm, patternScale, ditherScale, ditherTechnique, techniqueParams, directionAngle } = layer;

  // No bias for reduce-only technique or none algorithm
  if (ditherTechnique === 'reduce-only' || algorithm === 'none') return biasMap;

  const par = pixelAspectRatio || 1;

  // Directional rotation
  const isDirectional = ditherTechnique === 'directional';
  const rad = directionAngle * Math.PI / 180;
  const cosA = Math.cos(rad), sinA = Math.sin(rad);
  const stretchFactor = 1 + techniqueParams.directionalSpread * 3;

  // Edge map for edge-aware technique
  let edgeMap: Float32Array | undefined;
  if (ditherTechnique === 'edge-aware' && inputBuf) {
    const { computeEdgeMap } = await import('./edge-detect');
    edgeMap = computeEdgeMap(inputBuf, width, height, techniqueParams.edgeSensitivity);
  }

  const getRawThreshold = (matrix: number[][], x: number, y: number): number => {
    const size = matrix.length;
    let mx: number, my: number;
    if (isDirectional) {
      const rx = x * cosA + y * sinA;
      const ry = -x * sinA + y * cosA;
      mx = (Math.floor(rx * par / patternScale) % size + size) % size;
      my = (Math.floor(ry / (patternScale * stretchFactor)) % size + size) % size;
    } else {
      mx = (Math.floor(x * par / patternScale) % size + size) % size;
      my = (Math.floor(y / patternScale) % size + size) % size;
    }
    return matrix[my][mx];
  };

  const applyTechnique = (threshold: number, x: number, y: number): number => {
    let t = threshold;

    // Noise modulation
    if (ditherTechnique === 'noise-modulated') {
      t += (pixelHash(x, y) - 0.5) * techniqueParams.noiseAmount;
      t = Math.max(0, Math.min(1, t));
    }

    let bias = t - 0.5;

    // Edge-aware: reduce bias at edges
    if (ditherTechnique === 'edge-aware' && edgeMap) {
      const edge = edgeMap[y * width + x];
      const factor = techniqueParams.edgeInvert ? edge : (1 - edge);
      bias *= (1 - techniqueParams.edgeStrength + techniqueParams.edgeStrength * factor);
    }

    return bias;
  };

  let matrix: number[][] | null = null;
  switch (algorithm) {
    case 'bayer2x2': matrix = getBayerMatrix(2); break;
    case 'bayer4x4': matrix = getBayerMatrix(4); break;
    case 'bayer8x8': matrix = getBayerMatrix(8); break;
    case 'halftone':
    case 'crosshatch':
    case 'horizontal-line': matrix = getPatternMatrix(algorithm); break;
  }

  if (matrix) {
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const sx = Math.floor(x / ditherScale);
        const sy = Math.floor(y / ditherScale);
        const t = getRawThreshold(matrix, sx, sy);
        biasMap[y * width + x] = applyTechnique(t, x, y);
      }
    }
  } else if (algorithm === 'blue-noise') {
    const noiseData = await loadBlueNoise();
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const sx = Math.floor(x / ditherScale);
        const sy = Math.floor(y / ditherScale);
        let lx: number, ly: number;
        if (isDirectional) {
          lx = Math.floor((sx * cosA + sy * sinA) * par);
          ly = Math.floor((-sx * sinA + sy * cosA) / stretchFactor);
        } else {
          lx = Math.floor(sx * par);
          ly = sy;
        }
        const t = getBlueNoiseThreshold(noiseData, lx, ly, patternScale);
        biasMap[y * width + x] = applyTechnique(t, x, y);
      }
    }
  } else {
    // Error diffusion: use position hash as proxy, with technique and scale applied
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        // Hash at block coordinates so ditherScale creates visible blocks
        const bx = Math.floor(x / ditherScale);
        const by = Math.floor(y / ditherScale);
        let lx = bx, ly = by;
        if (isDirectional) {
          lx = Math.floor(bx * cosA + by * sinA);
          ly = Math.floor(-bx * sinA + by * cosA);
        }
        // patternScale tiles the hash pattern
        const px = (Math.floor(lx / patternScale) * 7919) & 0xffff;
        const py = (Math.floor(ly / patternScale) * 104729) & 0xffff;
        const t = pixelHash(px, py);
        biasMap[y * width + x] = applyTechnique(t, x, y);
      }
    }
  }

  return biasMap;
}

// --- Helpers ---

async function runAllLayers(
  inputBuf: Float32Array, width: number, height: number,
  layers: MixerLayer[], colorCount: number, palette: Color[] | undefined,
  pixelAspectRatio: number,
): Promise<Float32Array[]> {
  const bufs: Float32Array[] = [];
  for (const layer of layers) {
    const result = await ditherLayer(new Float32Array(inputBuf), width, height, layer, colorCount, palette, pixelAspectRatio);
    bufs.push(result);
  }
  return bufs;
}
