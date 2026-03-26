export type DitherAlgorithm =
  | 'none'
  | 'bayer2x2'
  | 'bayer4x4'
  | 'bayer8x8'
  | 'halftone'
  | 'crosshatch'
  | 'horizontal-line'
  | 'floyd-steinberg'
  | 'jarvis-judice-ninke'
  | 'stucki'
  | 'atkinson'
  | 'burkes'
  | 'sierra'
  | 'sierra-two-row'
  | 'sierra-lite'
  | 'blue-noise';

export type ColorDistanceMetric = 'euclidean-rgb' | 'redmean' | 'cie76';

export type ColorSelectionMode =
  | 'nearest'        // standard: closest palette color
  | 'split'          // Nth closest (param = rank, 1 = 2nd closest)
  | 'reverse-split'  // Nth farthest (param = rank from far end)
  | 'brightness'     // sort palette by brightness, pick by pixel brightness rank
  | 'complement'     // invert pixel, then find nearest
  | 'luminance'      // match by brightness only, ignore hue
  | 'saturation'     // match by color intensity only
  | 'hue-match'      // match by hue angle only
  | 'warmth'         // match by color temperature (warm vs cool)
  | 'hue-shift'      // rotate hue by param degrees then match
  | 'farthest'       // most distant palette color
  | 'contrast';      // max luminance contrast

export type DitherTechnique =
  | 'reduce-only'
  | 'intermediate'
  | 'continuous'
  | 'noise-modulated'
  | 'edge-aware'
  | 'directional';

export interface Color {
  r: number; // 0-255
  g: number;
  b: number;
}

export interface GradientStop {
  position: number; // 0-1
  color: Color;
}

export type ColorSpace = 'rgb' | 'hsl' | 'oklab' | 'oklch';

export interface GradientConfig {
  type: 'linear' | 'radial' | 'conic' | 'diamond' | 'square' | 'spiral';
  angle: number; // degrees (for linear/conic/spiral)
  stops: GradientStop[];
  colorSpace: ColorSpace;
}

export type ImagePaletteMode =
  | 'median-cut'
  | 'k-means'
  | 'octree'
  | 'popularity'
  | 'uniform'
  | 'grayscale'
  | 'monochrome'
  | 'cga'
  | 'gameboy'
  | 'commodore64'
  | 'nes'
  | 'pico8'
  | 'pc9801'
  | 'websafe'
  | 'sepia';

export type DitherSource =
  | { type: 'gradient'; gradient: GradientConfig }
  | { type: 'image'; imageBuffer: Float32Array; alphaBuffer?: Float32Array | null };

export interface TechniqueParams {
  noiseAmount: number;        // 0-2, jitter amplitude for noise-modulated (default 0.5)
  edgeSensitivity: number;    // 0-1, edge detection threshold (default 0.5)
  edgeStrength: number;       // 0-1, how much to reduce dithering at edges (default 1)
  edgeInvert: boolean;        // increase dithering at edges instead (default false)
  directionalSpread: number;  // 0-1, how strongly direction biases kernel (default 0.5)
}

export interface ImageAdjustments {
  brightness: number;   // -100 to 100, default 0
  contrast: number;     // -100 to 100, default 0
  saturation: number;   // -100 to 100, default 0
  hueRotate: number;    // 0 to 360, default 0
  gamma: number;        // 0.1 to 5, default 1
}

export interface DitherParams {
  width: number;
  height: number;
  source: DitherSource;
  adjustments: ImageAdjustments;
  algorithm: DitherAlgorithm;
  ditherScale: number;   // pixel block size 1-16 (downsamples resolution)
  patternScale: number;  // pattern tile size 1-16 (scales pattern without reducing resolution)
  colorCount: number;    // quantization levels per channel
  ditherStrength: number; // transition width multiplier (0 = hard bands, 1 = normal)
  gammaCorrection: boolean; // linearize before dithering for perceptual accuracy
  imagePaletteMode: ImagePaletteMode; // palette generation mode for images
  palette?: Color[];     // optional fixed palette
  ditherTechnique: DitherTechnique; // how the algorithm applies dithering
  techniqueParams: TechniqueParams;
  directionAngle: number; // 0-360, for directional technique
  alphaThreshold: number; // 0-255, pixels below this alpha become transparent
  colorDistanceMetric: ColorDistanceMetric;
  colorSelectionMode: ColorSelectionMode;
  colorSelectionParam: number; // mode-specific: split=rank(1-16), hue-shift=degrees(0-360)
  pixelAspectRatio: number; // pixel width/height, <1 = tall pixels (e.g. CGA), >1 = wide
  mixer?: MixerConfig;
}

// --- Mixer types ---

export type MixerBlendMode =
  | 'output-blend'
  | 'decision-blend'
  | 'sequential'
  | 'threshold-blend'
  | 'region-mapped'
  | 'feedback'
  | 'channel-split'
  | 'curves';

export interface MixerLayer {
  id: string;
  algorithm: DitherAlgorithm;
  ditherTechnique: DitherTechnique;
  techniqueParams: TechniqueParams;
  directionAngle: number;
  ditherStrength: number;
  ditherScale: number;
  patternScale: number;
  colorDistanceMetric: ColorDistanceMetric;
  colorSelectionMode: ColorSelectionMode;
  colorSelectionParam: number;
  weight: number;
  enabled: boolean;
  channelGroup: ChannelGroup; // for channel-split mode
  hueMin: number; // for 'hue-range' channel group
  hueMax: number;
}

export type ChannelGroup =
  | 'red' | 'green' | 'blue'
  | 'cyan' | 'magenta' | 'yellow'
  | 'luminance'
  | 'hue-range';

export interface ChannelAssignment {
  layerIndex: number;
  channel: ChannelGroup;
  hueMin?: number;
  hueMax?: number;
}

export interface CurveControlPoint {
  x: number;
  y: number;
}

export type CurveChannel = 'master' | 'red' | 'green' | 'blue';

export interface MixerCurve {
  layerIndex: number;
  channel: CurveChannel;
  points: CurveControlPoint[];
}

export type SequentialColorMode = 'single' | 'weighted-vote' | 'dominant-bias' | 'two-pass';

export interface MixerConfig {
  enabled: boolean;
  blendMode: MixerBlendMode;
  pixelScale: number; // output block resolution 1-16
  perLayerColorSelection: boolean; // when true, each layer uses its own color settings
  sequentialColorMode: SequentialColorMode;
  layers: MixerLayer[];
  regionMapCanvas?: Float32Array;
  channelAssignments?: ChannelAssignment[];
  curves?: MixerCurve[];
}

export interface DitherResult {
  imageData: ImageData;
  sourceImageData?: ImageData; // original (pre-dither) for before/after
  palette: Color[]; // the palette used for dithering (auto-generated or custom)
  width: number;
  height: number;
}
