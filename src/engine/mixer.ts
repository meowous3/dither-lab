// Mixer: orchestrates N dithering layers with various blend modes

import type { MixerConfig, MixerLayer, Color, ColorDistanceMetric, ColorSelectionMode, SequentialColorMode, ChannelGroup } from './types';
import { ditherLayer } from './dither-layer';
import { findClosestPaletteColor, getDistanceFn, pixelHash, quantizeChannel, selectPaletteColor } from './quantize';
import { evaluateCurve, defaultCurvePoints } from './curve-eval';
import type { MixerCurve, CurveChannel, CurveControlPoint } from './types';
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
    case 'threshold-blend':
      result = await biasStack(buf, w, h, enabledLayers, colorCount, palette, pixelAspectRatio, colorDistanceMetric, colorSelectionMode, colorSelectionParam);
      break;
    case 'channel-split':
      result = await channelSplit(buf, w, h, enabledLayers, colorCount, palette, pixelAspectRatio);
      break;
    case 'curves':
      result = await curvesBlend(buf, w, h, enabledLayers, colorCount, palette, pixelAspectRatio, config.curves || []);
      break;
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
    case 'two-pass':
      return sequentialTwoPass(inputBuf, width, height, layers, colorCount, palette, pixelAspectRatio);
    default:
      // dominant-bias is the default
      return sequentialDominantBias(inputBuf, width, height, layers, colorCount, palette, pixelAspectRatio);
  }
}

/** Dominant bias: run all layers via ditherLayer, per-pixel pick by strongest layer response */
async function sequentialDominantBias(
  inputBuf: Float32Array, width: number, height: number,
  layers: MixerLayer[], colorCount: number, palette: Color[] | undefined,
  pixelAspectRatio: number,
): Promise<Float32Array> {
  const totalPixels = width * height;
  const layerBufs = await runAllLayers(inputBuf, width, height, layers, colorCount, palette, pixelAspectRatio);

  // For each pixel, pick the layer whose output differs most from the input (strongest response)
  const totalWeight = layers.reduce((s, l) => s + l.weight, 0) || 1;
  const result = new Float32Array(totalPixels * 3);

  for (let i = 0; i < totalPixels; i++) {
    let maxDiff = -1, domIdx = 0;
    for (let li = 0; li < layers.length; li++) {
      const dr = Math.abs(layerBufs[li][i * 3] - inputBuf[i * 3]);
      const dg = Math.abs(layerBufs[li][i * 3 + 1] - inputBuf[i * 3 + 1]);
      const db = Math.abs(layerBufs[li][i * 3 + 2] - inputBuf[i * 3 + 2]);
      const diff = (dr + dg + db) * layers[li].weight;
      if (diff > maxDiff) { maxDiff = diff; domIdx = li; }
    }
    result[i * 3] = layerBufs[domIdx][i * 3];
    result[i * 3 + 1] = layerBufs[domIdx][i * 3 + 1];
    result[i * 3 + 2] = layerBufs[domIdx][i * 3 + 2];
  }
  return result;
}

/** Weighted vote: run all layers via ditherLayer, per-pixel vote picks one palette color */
async function sequentialWeightedVote(
  inputBuf: Float32Array, width: number, height: number,
  layers: MixerLayer[], colorCount: number, palette: Color[] | undefined,
  pixelAspectRatio: number,
): Promise<Float32Array> {
  const totalPixels = width * height;
  const layerBufs = await runAllLayers(inputBuf, width, height, layers, colorCount, palette, pixelAspectRatio);

  const result = new Float32Array(totalPixels * 3);
  for (let i = 0; i < totalPixels; i++) {
    const votes = new Map<number, { r: number; g: number; b: number; weight: number }>();
    for (let li = 0; li < layers.length; li++) {
      const r = Math.round(layerBufs[li][i * 3] * 255);
      const g = Math.round(layerBufs[li][i * 3 + 1] * 255);
      const b = Math.round(layerBufs[li][i * 3 + 2] * 255);
      const key = r * 65536 + g * 256 + b;
      const ex = votes.get(key);
      if (ex) ex.weight += layers[li].weight;
      else votes.set(key, { r, g, b, weight: layers[li].weight });
    }
    let bestW = -1, bestR = 0, bestG = 0, bestB = 0;
    for (const v of votes.values()) {
      if (v.weight > bestW) { bestW = v.weight; bestR = v.r; bestG = v.g; bestB = v.b; }
    }
    result[i * 3] = bestR / 255; result[i * 3 + 1] = bestG / 255; result[i * 3 + 2] = bestB / 255;
  }
  return result;
}

/** Two-pass: first layer dithers, subsequent layers correct the error */
async function sequentialTwoPass(
  inputBuf: Float32Array, width: number, height: number,
  layers: MixerLayer[], colorCount: number, palette: Color[] | undefined,
  pixelAspectRatio: number,
): Promise<Float32Array> {
  // First layer dithers the original (works for both ordered and ED)
  let result = await ditherLayer(new Float32Array(inputBuf), width, height, layers[0], colorCount, palette, pixelAspectRatio);

  if (layers.length < 2) return result;

  const totalPixels = width * height;

  // Subsequent layers correct the error
  for (let li = 1; li < layers.length; li++) {
    const layer = layers[li];

    // Compute error-corrected input
    const corrected = new Float32Array(totalPixels * 3);
    for (let i = 0; i < totalPixels * 3; i++) {
      const err = inputBuf[i] - result[i];
      corrected[i] = Math.max(0, Math.min(1, result[i] + err * layer.weight));
    }

    // Dither the corrected input
    result = await ditherLayer(corrected, width, height, layer, colorCount, palette, pixelAspectRatio);
  }

  return result;
}

/** Channel-split: each layer processes the full image, but only contributes
 *  its assigned channel(s) to the output. */
async function channelSplit(
  inputBuf: Float32Array, width: number, height: number,
  layers: MixerLayer[], colorCount: number, palette: Color[] | undefined,
  pixelAspectRatio: number,
): Promise<Float32Array> {
  const totalPixels = width * height;
  const layerBufs = await runAllLayers(inputBuf, width, height, layers, colorCount, palette, pixelAspectRatio);

  // For each pixel, accumulate channel contributions from each layer
  const result = new Float32Array(totalPixels * 3);
  const rWeights = new Float32Array(totalPixels);
  const gWeights = new Float32Array(totalPixels);
  const bWeights = new Float32Array(totalPixels);

  for (let li = 0; li < layers.length; li++) {
    const layer = layers[li];
    const buf = layerBufs[li];
    const w = layer.weight;

    for (let i = 0; i < totalPixels; i++) {
      const lr = buf[i * 3], lg = buf[i * 3 + 1], lb = buf[i * 3 + 2];

      // Determine channel mask based on channelGroup
      let mr = 0, mg = 0, mb = 0;
      switch (layer.channelGroup) {
        case 'red': mr = 1; break;
        case 'green': mg = 1; break;
        case 'blue': mb = 1; break;
        case 'cyan': mg = 1; mb = 1; break;
        case 'magenta': mr = 1; mb = 1; break;
        case 'yellow': mr = 1; mg = 1; break;
        case 'luminance': {
          // Use this layer's luminance for all channels
          const lum = 0.299 * lr + 0.587 * lg + 0.114 * lb;
          result[i * 3] += lum * w;
          result[i * 3 + 1] += lum * w;
          result[i * 3 + 2] += lum * w;
          rWeights[i] += w; gWeights[i] += w; bWeights[i] += w;
          continue;
        }
        case 'hue-range': {
          // Only apply if pixel's hue falls within range
          const pr = inputBuf[i * 3], pg = inputBuf[i * 3 + 1], pb = inputBuf[i * 3 + 2];
          const max = Math.max(pr, pg, pb), min = Math.min(pr, pg, pb);
          if (max - min < 0.01) continue; // achromatic, skip
          let h = 0;
          const d = max - min;
          if (max === pr) h = ((pg - pb) / d + 6) % 6;
          else if (max === pg) h = (pb - pr) / d + 2;
          else h = (pr - pg) / d + 4;
          h *= 60;
          const inRange = layer.hueMin <= layer.hueMax
            ? (h >= layer.hueMin && h <= layer.hueMax)
            : (h >= layer.hueMin || h <= layer.hueMax); // wraps around 360
          if (!inRange) continue;
          mr = 1; mg = 1; mb = 1;
          break;
        }
      }

      result[i * 3] += lr * mr * w;
      result[i * 3 + 1] += lg * mg * w;
      result[i * 3 + 2] += lb * mb * w;
      rWeights[i] += mr * w;
      gWeights[i] += mg * w;
      bWeights[i] += mb * w;
    }
  }

  // Normalize by total weight per channel, fall back to input for unassigned channels
  for (let i = 0; i < totalPixels; i++) {
    result[i * 3] = rWeights[i] > 0 ? result[i * 3] / rWeights[i] : inputBuf[i * 3];
    result[i * 3 + 1] = gWeights[i] > 0 ? result[i * 3 + 1] / gWeights[i] : inputBuf[i * 3 + 1];
    result[i * 3 + 2] = bWeights[i] > 0 ? result[i * 3 + 2] / bWeights[i] : inputBuf[i * 3 + 2];
  }

  return result;
}

const ERROR_DIFFUSION_SET = new Set(['floyd-steinberg', 'jarvis-judice-ninke', 'stucki', 'atkinson', 'burkes', 'sierra', 'sierra-two-row', 'sierra-lite']);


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

/** Bias Stack: blend threshold patterns from ordered/blue-noise layers into a
 *  hybrid pattern, single quantize pass. Error diffusion layers run via
 *  ditherLayer() and blend in by weight. Best with ordered algorithms. */
async function biasStack(
  inputBuf: Float32Array, width: number, height: number,
  layers: MixerLayer[], colorCount: number, palette: Color[] | undefined,
  pixelAspectRatio: number,
  distMetric: ColorDistanceMetric, csMode: ColorSelectionMode, csParam: number,
): Promise<Float32Array> {
  const totalPixels = width * height;
  const biasR = new Float32Array(totalPixels);
  const biasG = new Float32Array(totalPixels);
  const biasB = new Float32Array(totalPixels);
  const edBufs: { buf: Float32Array; weight: number }[] = [];
  let orderedWeight = 0;

  const totalWeight = layers.reduce((s, l) => s + l.weight, 0) || 1;

  for (const layer of layers) {
    const w = layer.weight / totalWeight;

    if (ERROR_DIFFUSION_SET.has(layer.algorithm)) {
      // Error diffusion can't be bias-stacked — run directly
      const result = await ditherLayer(new Float32Array(inputBuf), width, height, layer, colorCount, palette, pixelAspectRatio);
      edBufs.push({ buf: result, weight: layer.weight });
    } else {
      // Ordered/blue-noise: extract and accumulate bias
      const biasMap = await extractBiasMap(width, height, layer, pixelAspectRatio, inputBuf);
      orderedWeight += layer.weight;
      for (let i = 0; i < totalPixels; i++) {
        const bias = biasMap[i] / colorCount * layer.ditherStrength * w;
        biasR[i] += bias; biasG[i] += bias; biasB[i] += bias;
      }
    }
  }

  // If only ED layers, blend their outputs
  if (orderedWeight === 0 && edBufs.length > 0) {
    const totalEdW = edBufs.reduce((s, e) => s + e.weight, 0) || 1;
    const result = new Float32Array(totalPixels * 3);
    for (const ed of edBufs) {
      const w = ed.weight / totalEdW;
      for (let i = 0; i < totalPixels * 3; i++) result[i] += ed.buf[i] * w;
    }
    return result;
  }

  // Quantize ordered bias result
  const distFn = getDistanceFn(distMetric);
  const strange = csMode !== 'nearest';
  const orderedResult = new Float32Array(inputBuf);

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = y * width + x;
      const r = Math.max(0, Math.min(1, orderedResult[i * 3] + biasR[i]));
      const g = Math.max(0, Math.min(1, orderedResult[i * 3 + 1] + biasG[i]));
      const b = Math.max(0, Math.min(1, orderedResult[i * 3 + 2] + biasB[i]));
      if (palette) {
        const c = strange ? selectPaletteColor(r, g, b, palette, distFn, csMode, x, y, csParam) : findClosestPaletteColor(r, g, b, palette, distFn);
        orderedResult[i * 3] = c.r / 255; orderedResult[i * 3 + 1] = c.g / 255; orderedResult[i * 3 + 2] = c.b / 255;
      } else {
        orderedResult[i * 3] = quantizeChannel(r, colorCount); orderedResult[i * 3 + 1] = quantizeChannel(g, colorCount); orderedResult[i * 3 + 2] = quantizeChannel(b, colorCount);
      }
    }
  }

  // If no ED layers, done
  if (edBufs.length === 0) return orderedResult;

  // Blend ordered + ED by weight
  const edWeight = edBufs.reduce((s, e) => s + e.weight, 0);
  const totalW = orderedWeight + edWeight;
  const result = new Float32Array(totalPixels * 3);
  for (let i = 0; i < totalPixels * 3; i++) {
    let val = orderedResult[i] * (orderedWeight / totalW);
    for (const ed of edBufs) val += ed.buf[i] * (ed.weight / totalW);
    result[i] = val;
  }
  return result;
}

/** Extract per-pixel threshold bias from an ordered/blue-noise algorithm.
 *  Applies technique modifications (noise, edge, directional). */
async function extractBiasMap(
  width: number, height: number,
  layer: MixerLayer, pixelAspectRatio: number,
  inputBuf?: Float32Array,
): Promise<Float32Array> {
  const totalPixels = width * height;
  const biasMap = new Float32Array(totalPixels);
  const { algorithm, patternScale, ditherScale, ditherTechnique, techniqueParams, directionAngle } = layer;

  if (ditherTechnique === 'reduce-only' || algorithm === 'none') return biasMap;

  const par = pixelAspectRatio || 1;
  const isDirectional = ditherTechnique === 'directional';
  const rad = directionAngle * Math.PI / 180;
  const cosA = Math.cos(rad), sinA = Math.sin(rad);
  const stretchFactor = 1 + techniqueParams.directionalSpread * 3;

  let edgeMap: Float32Array | undefined;
  if (ditherTechnique === 'edge-aware' && inputBuf) {
    const { computeEdgeMap } = await import('./edge-detect');
    edgeMap = computeEdgeMap(inputBuf, width, height, techniqueParams.edgeSensitivity);
  }

  const getThreshold = (matrix: number[][], x: number, y: number): number => {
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
    if (ditherTechnique === 'noise-modulated') {
      t += (pixelHash(x, y) - 0.5) * techniqueParams.noiseAmount;
      t = Math.max(0, Math.min(1, t));
    }
    let bias = t - 0.5;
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
        biasMap[y * width + x] = applyTechnique(getThreshold(matrix, sx, sy), x, y);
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
          lx = Math.floor(sx * par); ly = sy;
        }
        biasMap[y * width + x] = applyTechnique(getBlueNoiseThreshold(noiseData, lx, ly, patternScale), x, y);
      }
    }
  }

  return biasMap;
}

/** Curves blend: per-pixel blend weights controlled by transfer function curves.
 *  Each layer has curves (master + R/G/B) that map pixel brightness/channel
 *  values to blend weights. */
async function curvesBlend(
  inputBuf: Float32Array, width: number, height: number,
  layers: MixerLayer[], colorCount: number, palette: Color[] | undefined,
  pixelAspectRatio: number,
  curves: MixerCurve[],
): Promise<Float32Array> {
  const totalPixels = width * height;
  const layerBufs = await runAllLayers(inputBuf, width, height, layers, colorCount, palette, pixelAspectRatio);

  // Pre-lookup curves per layer — check which channels have explicit curves
  const getCurvePoints = (layerIdx: number, channel: CurveChannel): CurveControlPoint[] | null => {
    const found = curves.find(c => c.layerIndex === layerIdx && c.channel === channel);
    return found?.points ?? null;
  };

  const layerCurves = layers.map((_, li) => ({
    master: getCurvePoints(li, 'master') ?? defaultCurvePoints(),
    red: getCurvePoints(li, 'red'),
    green: getCurvePoints(li, 'green'),
    blue: getCurvePoints(li, 'blue'),
  }));

  const result = new Float32Array(totalPixels * 3);

  for (let i = 0; i < totalPixels; i++) {
    const inR = inputBuf[i * 3], inG = inputBuf[i * 3 + 1], inB = inputBuf[i * 3 + 2];
    const brightness = 0.299 * inR + 0.587 * inG + 0.114 * inB;

    let totalWR = 0, totalWG = 0, totalWB = 0;
    let outR = 0, outG = 0, outB = 0;

    for (let li = 0; li < layers.length; li++) {
      const lc = layerCurves[li];

      // Master curve: maps brightness → blend weight
      const masterW = evaluateCurve(lc.master, brightness) * layers[li].weight;

      // Per-channel: only override if explicitly set, otherwise use master
      const wR = lc.red ? evaluateCurve(lc.red, inR) * layers[li].weight : masterW;
      const wG = lc.green ? evaluateCurve(lc.green, inG) * layers[li].weight : masterW;
      const wB = lc.blue ? evaluateCurve(lc.blue, inB) * layers[li].weight : masterW;

      const buf = layerBufs[li];
      outR += buf[i * 3] * wR;
      outG += buf[i * 3 + 1] * wG;
      outB += buf[i * 3 + 2] * wB;
      totalWR += wR;
      totalWG += wG;
      totalWB += wB;
    }

    result[i * 3] = totalWR > 0 ? outR / totalWR : inR;
    result[i * 3 + 1] = totalWG > 0 ? outG / totalWG : inG;
    result[i * 3 + 2] = totalWB > 0 ? outB / totalWB : inB;
  }

  return result;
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
