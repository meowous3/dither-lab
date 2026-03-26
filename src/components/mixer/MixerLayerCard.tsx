import { useState } from 'react';
import type { MixerLayer, MixerBlendMode, DitherAlgorithm, DitherTechnique, ColorDistanceMetric, ColorSelectionMode, ChannelGroup } from '../../engine/types';

interface MixerLayerCardProps {
  layer: MixerLayer;
  index: number;
  layerCount: number;
  showColorSelection: boolean;
  blendMode: MixerBlendMode;
  onUpdate: (layer: MixerLayer) => void;
  onRemove: () => void;
}

const ALGORITHMS: { id: DitherAlgorithm; label: string }[] = [
  { id: 'none', label: 'Reduce Only' },
  { id: 'bayer2x2', label: 'Bayer 2x2' },
  { id: 'bayer4x4', label: 'Bayer 4x4' },
  { id: 'bayer8x8', label: 'Bayer 8x8' },
  { id: 'halftone', label: 'Halftone' },
  { id: 'crosshatch', label: 'Crosshatch' },
  { id: 'horizontal-line', label: 'Lines' },
  { id: 'floyd-steinberg', label: 'Floyd-Steinberg' },
  { id: 'jarvis-judice-ninke', label: 'JJN' },
  { id: 'stucki', label: 'Stucki' },
  { id: 'atkinson', label: 'Atkinson' },
  { id: 'burkes', label: 'Burkes' },
  { id: 'sierra', label: 'Sierra' },
  { id: 'sierra-two-row', label: 'Sierra 2-Row' },
  { id: 'sierra-lite', label: 'Sierra Lite' },
  { id: 'blue-noise', label: 'Blue Noise' },
];

const TECHNIQUES: { id: DitherTechnique; label: string }[] = [
  { id: 'intermediate', label: 'Intermediate' },
  { id: 'continuous', label: 'Continuous' },
  { id: 'noise-modulated', label: 'Noise-Mod' },
  { id: 'edge-aware', label: 'Edge-Aware' },
  { id: 'directional', label: 'Directional' },
];

const LAYER_COLORS = ['#6cf', '#f6c', '#cf6', '#fc6', '#c6f', '#6fc', '#f66', '#66f'];

export function MixerLayerCard({ layer, index, layerCount, showColorSelection, blendMode, onUpdate, onRemove }: MixerLayerCardProps) {
  const [expanded, setExpanded] = useState(false);
  const color = LAYER_COLORS[index % LAYER_COLORS.length];

  const set = <K extends keyof MixerLayer>(key: K, val: MixerLayer[K]) => {
    onUpdate({ ...layer, [key]: val });
  };

  return (
    <div className={`mixer-layer-card ${layer.enabled ? '' : 'disabled'}`} style={{ borderLeftColor: color }}>
      <div className="mixer-layer-header">
        <span className="mixer-layer-color" style={{ backgroundColor: color }} />
        <span className="mixer-layer-title">Layer {index + 1}</span>
        <label className="mixer-layer-toggle">
          <input type="checkbox" checked={layer.enabled} onChange={(e) => set('enabled', e.target.checked)} />
        </label>
        <button className="mixer-layer-expand" onClick={() => setExpanded(!expanded)}>
          {expanded ? '\u25B4' : '\u25BE'}
        </button>
        {layerCount > 1 && (
          <button className="stop-remove" onClick={onRemove}>&times;</button>
        )}
      </div>

      <div className="mixer-layer-compact">
        <select value={layer.algorithm} onChange={(e) => set('algorithm', e.target.value as DitherAlgorithm)}>
          {ALGORITHMS.map(a => <option key={a.id} value={a.id}>{a.label}</option>)}
        </select>
        <select value={layer.ditherTechnique} onChange={(e) => set('ditherTechnique', e.target.value as DitherTechnique)}>
          {TECHNIQUES.map(t => <option key={t.id} value={t.id}>{t.label}</option>)}
        </select>
      </div>

      <div className="mixer-layer-weight">
        <span>Weight</span>
        <input type="range" min={0} max={100} value={Math.round(layer.weight * 100)}
          onChange={(e) => set('weight', Number(e.target.value) / 100)} />
        <span className="range-value">{Math.round(layer.weight * 100)}%</span>
      </div>

      {blendMode === 'channel-split' && (
        <div className="mixer-layer-channel">
          <span>Channel</span>
          <select value={layer.channelGroup} onChange={(e) => set('channelGroup', e.target.value as ChannelGroup)}>
            <option value="red">Red</option>
            <option value="green">Green</option>
            <option value="blue">Blue</option>
            <option value="cyan">Cyan</option>
            <option value="magenta">Magenta</option>
            <option value="yellow">Yellow</option>
            <option value="luminance">Luminance</option>
            <option value="hue-range">Hue Range</option>
          </select>
          {layer.channelGroup === 'hue-range' && (
            <div className="range-row" style={{ marginTop: 4 }}>
              <input type="range" min={0} max={360} value={layer.hueMin} onChange={(e) => set('hueMin', Number(e.target.value))} />
              <span className="range-value">{layer.hueMin}°</span>
              <input type="range" min={0} max={360} value={layer.hueMax} onChange={(e) => set('hueMax', Number(e.target.value))} />
              <span className="range-value">{layer.hueMax}°</span>
            </div>
          )}
        </div>
      )}

      {expanded && (
        <div className="mixer-layer-details">
          <label>
            Transition
            <div className="range-row">
              <input type="range" min={0} max={200} value={Math.round(layer.ditherStrength * 100)}
                onChange={(e) => set('ditherStrength', Number(e.target.value) / 100)} />
              <span className="range-value">{Math.round(layer.ditherStrength * 100)}%</span>
            </div>
          </label>
          <label>
            Dither Scale
            <div className="range-row">
              <input type="range" min={1} max={16} value={layer.ditherScale}
                onChange={(e) => set('ditherScale', Number(e.target.value))} />
              <span className="range-value">{layer.ditherScale}px</span>
            </div>
          </label>
          <label>
            Pattern Scale
            <div className="range-row">
              <input type="range" min={1} max={16} value={layer.patternScale}
                onChange={(e) => set('patternScale', Number(e.target.value))} />
              <span className="range-value">{layer.patternScale}x</span>
            </div>
          </label>
          {layer.ditherTechnique === 'directional' && (
            <label>
              Direction
              <div className="range-row">
                <input type="range" min={0} max={360} value={layer.directionAngle}
                  onChange={(e) => set('directionAngle', Number(e.target.value))} />
                <span className="range-value">{layer.directionAngle}&deg;</span>
              </div>
            </label>
          )}
          {layer.ditherTechnique === 'noise-modulated' && (
            <label>
              Noise Amount
              <div className="range-row">
                <input type="range" min={0} max={200} value={Math.round(layer.techniqueParams.noiseAmount * 100)}
                  onChange={(e) => set('techniqueParams', { ...layer.techniqueParams, noiseAmount: Number(e.target.value) / 100 })} />
                <span className="range-value">{Math.round(layer.techniqueParams.noiseAmount * 100)}%</span>
              </div>
            </label>
          )}
          {layer.ditherTechnique === 'edge-aware' && (
            <>
              <label>
                Sensitivity
                <div className="range-row">
                  <input type="range" min={0} max={100} value={Math.round(layer.techniqueParams.edgeSensitivity * 100)}
                    onChange={(e) => set('techniqueParams', { ...layer.techniqueParams, edgeSensitivity: Number(e.target.value) / 100 })} />
                  <span className="range-value">{Math.round(layer.techniqueParams.edgeSensitivity * 100)}%</span>
                </div>
              </label>
              <label>
                Edge Strength
                <div className="range-row">
                  <input type="range" min={0} max={100} value={Math.round(layer.techniqueParams.edgeStrength * 100)}
                    onChange={(e) => set('techniqueParams', { ...layer.techniqueParams, edgeStrength: Number(e.target.value) / 100 })} />
                  <span className="range-value">{Math.round(layer.techniqueParams.edgeStrength * 100)}%</span>
                </div>
              </label>
              <label className="checkbox-row">
                <input type="checkbox" checked={layer.techniqueParams.edgeInvert}
                  onChange={(e) => set('techniqueParams', { ...layer.techniqueParams, edgeInvert: e.target.checked })} />
                Invert (more dithering at edges)
              </label>
            </>
          )}
          {layer.ditherTechnique === 'directional' && (
            <label>
              Spread
              <div className="range-row">
                <input type="range" min={0} max={100} value={Math.round(layer.techniqueParams.directionalSpread * 100)}
                  onChange={(e) => set('techniqueParams', { ...layer.techniqueParams, directionalSpread: Number(e.target.value) / 100 })} />
                <span className="range-value">{Math.round(layer.techniqueParams.directionalSpread * 100)}%</span>
              </div>
            </label>
          )}
          {showColorSelection && (
            <>
              <label>
                Color Distance
                <select value={layer.colorDistanceMetric} onChange={(e) => set('colorDistanceMetric', e.target.value as ColorDistanceMetric)}>
                  <option value="euclidean-rgb">Euclidean RGB</option>
                  <option value="redmean">Redmean</option>
                  <option value="cie76">CIE76 (Lab)</option>
                </select>
              </label>
              <label>
                Color Selection
                <select value={layer.colorSelectionMode} onChange={(e) => set('colorSelectionMode', e.target.value as ColorSelectionMode)}>
                  <option value="nearest">Nearest</option>
                  <option value="split">Split (Nth closest)</option>
                  <option value="reverse-split">Reverse Split</option>
                  <option value="brightness">Brightness Rank</option>
                  <option value="complement">Complement</option>
                  <option value="luminance">Luminance</option>
                  <option value="saturation">Saturation</option>
                  <option value="hue-match">Hue Match</option>
                  <option value="warmth">Warmth</option>
                  <option value="hue-shift">Hue Shift</option>
                  <option value="farthest">Farthest</option>
                  <option value="contrast">Contrast</option>
                </select>
              </label>
              {(layer.colorSelectionMode === 'split' || layer.colorSelectionMode === 'reverse-split') && (
                <label>
                  Rank
                  <div className="range-row">
                    <input type="range" min={1} max={16} value={layer.colorSelectionParam}
                      onChange={(e) => set('colorSelectionParam', Number(e.target.value))} />
                    <span className="range-value">{layer.colorSelectionParam}</span>
                  </div>
                </label>
              )}
              {layer.colorSelectionMode === 'hue-shift' && (
                <label>
                  Hue Angle
                  <div className="range-row">
                    <input type="range" min={0} max={360} value={layer.colorSelectionParam}
                      onChange={(e) => set('colorSelectionParam', Number(e.target.value))} />
                    <span className="range-value">{layer.colorSelectionParam}&deg;</span>
                  </div>
                </label>
              )}
            </>
          )}
        </div>
      )}
    </div>
  );
}
