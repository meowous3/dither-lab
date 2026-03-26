import type { MixerConfig, MixerLayer, MixerBlendMode, SequentialColorMode, DitherAlgorithm, DitherTechnique, TechniqueParams } from '../engine/types';
import { MixerLayerCard } from './mixer/MixerLayerCard';
import { CurvesEditor } from './mixer/CurvesEditor';

interface MixerPanelProps {
  mixer: MixerConfig;
  onUpdate: (mixer: MixerConfig) => void;
  currentAlgorithm: DitherAlgorithm;
  currentTechnique: DitherTechnique;
  currentTechniqueParams: TechniqueParams;
  currentDirectionAngle: number;
  currentDitherStrength: number;
  currentDitherScale: number;
  currentPatternScale: number;
}

const BLEND_MODES: { id: MixerBlendMode; label: string; desc: string }[] = [
  { id: 'output-blend', label: 'Output Blend', desc: 'Weighted average of all outputs' },
  { id: 'decision-blend', label: 'Decision Blend', desc: 'Per-pixel random pick' },
  { id: 'sequential', label: 'Sequential', desc: 'Run layers independently, combine by color mode' },
  { id: 'threshold-blend', label: 'Bias Stack', desc: 'Blend threshold patterns into hybrid (ordered best)' },
  { id: 'region-mapped', label: 'Region Map', desc: 'By brightness × saturation' },
  { id: 'feedback', label: 'Feedback', desc: 'Error residual correction' },
  { id: 'channel-split', label: 'Channel Split', desc: 'Per-channel algorithms' },
  { id: 'curves', label: 'Curves', desc: 'Transfer function weights' },
];

function createDefaultLayer(algorithm: DitherAlgorithm, technique: DitherTechnique, techniqueParams: TechniqueParams, directionAngle: number, ditherStrength: number, ditherScale: number, patternScale: number): MixerLayer {
  return {
    id: crypto.randomUUID(),
    algorithm,
    ditherTechnique: technique,
    techniqueParams: { ...techniqueParams },
    directionAngle,
    ditherStrength,
    ditherScale,
    patternScale,
    colorDistanceMetric: 'euclidean-rgb',
    colorSelectionMode: 'nearest',
    colorSelectionParam: 1,
    weight: 1,
    enabled: true,
    channelGroup: 'red',
    hueMin: 0,
    hueMax: 60,
  };
}

export function MixerPanel({ mixer, onUpdate, currentAlgorithm, currentTechnique, currentTechniqueParams, currentDirectionAngle, currentDitherStrength, currentDitherScale, currentPatternScale }: MixerPanelProps) {
  const setMixer = (partial: Partial<MixerConfig>) => {
    onUpdate({ ...mixer, ...partial });
  };

  const updateLayer = (index: number, layer: MixerLayer) => {
    const layers = [...mixer.layers];
    layers[index] = layer;
    setMixer({ layers });
  };

  const removeLayer = (index: number) => {
    setMixer({ layers: mixer.layers.filter((_, i) => i !== index) });
  };

  const addLayer = () => {
    const newLayer = createDefaultLayer(
      currentAlgorithm, currentTechnique, currentTechniqueParams,
      currentDirectionAngle, currentDitherStrength, currentDitherScale, currentPatternScale
    );
    // Vary the algorithm for the new layer
    const algos: DitherAlgorithm[] = ['bayer8x8', 'floyd-steinberg', 'blue-noise', 'atkinson', 'halftone'];
    const used = new Set(mixer.layers.map(l => l.algorithm));
    const unused = algos.find(a => !used.has(a));
    if (unused) newLayer.algorithm = unused;
    // Auto-assign channel for channel-split mode
    const channels: Array<import('../engine/types').ChannelGroup> = ['red', 'green', 'blue', 'cyan', 'magenta', 'yellow'];
    newLayer.channelGroup = channels[mixer.layers.length % channels.length];
    setMixer({ layers: [...mixer.layers, newLayer] });
  };

  const enableMixer = () => {
    const firstLayer = createDefaultLayer(
      currentAlgorithm, currentTechnique, currentTechniqueParams,
      currentDirectionAngle, currentDitherStrength, currentDitherScale, currentPatternScale
    );
    setMixer({ enabled: true, layers: mixer.layers.length > 0 ? mixer.layers : [firstLayer] });
  };

  const disableMixer = () => {
    setMixer({ enabled: false });
  };

  if (!mixer.enabled) {
    return (
      <div className="panel-mixer-collapsed">
        <button className="mixer-toggle-btn" onClick={enableMixer} title="Enable Mixer">
          <span className="mixer-toggle-text">M<br/>I<br/>X<br/>E<br/>R</span>
        </button>
      </div>
    );
  }

  return (
    <div className="panel-mixer">
      <div className="mixer-header">
        <h2 className="mixer-title">Mixer</h2>
        <button onClick={disableMixer} className="toggle-btn active">ON</button>
      </div>

      <label>
        Pixel Scale
        <div className="range-row">
          <input type="range" min={1} max={16} value={mixer.pixelScale}
            onChange={(e) => setMixer({ pixelScale: Number(e.target.value) })} />
          <span className="range-value">{mixer.pixelScale}px</span>
        </div>
      </label>

      <label>
        Blend Mode
        <select value={mixer.blendMode} onChange={(e) => setMixer({ blendMode: e.target.value as MixerBlendMode })}>
          {BLEND_MODES.map(m => (
            <option key={m.id} value={m.id}>{m.label}</option>
          ))}
        </select>
      </label>
      <div className="mixer-mode-desc">
        {BLEND_MODES.find(m => m.id === mixer.blendMode)?.desc}
      </div>

      {mixer.blendMode === 'sequential' && (
        <label>
          Color Mode
          <select value={mixer.sequentialColorMode} onChange={(e) => setMixer({ sequentialColorMode: e.target.value as SequentialColorMode })}>
            <option value="dominant-bias">Dominant Bias</option>
            <option value="weighted-vote">Weighted Vote</option>
            <option value="two-pass">Two-Pass Correction</option>
          </select>
        </label>
      )}

      <div className="mixer-layers">
        {mixer.layers.map((layer, i) => (
          <MixerLayerCard
            key={layer.id}
            layer={layer}
            index={i}
            layerCount={mixer.layers.length}
            showColorSelection={mixer.perLayerColorSelection}
            blendMode={mixer.blendMode}
            onUpdate={(l) => updateLayer(i, l)}
            onRemove={() => removeLayer(i)}
          />
        ))}
      </div>

      <button onClick={addLayer} className="add-color-btn">+ Add Layer</button>

      {mixer.blendMode === 'curves' && (
        <CurvesEditor
          curves={mixer.curves || []}
          layerCount={mixer.layers.length}
          onChange={(curves) => setMixer({ curves })}
        />
      )}
    </div>
  );
}
