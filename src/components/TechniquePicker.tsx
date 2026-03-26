import type { DitherTechnique, TechniqueParams } from '../engine/types';
import { CollapsibleGroup } from './CollapsibleGroup';
import { LockToggle } from './LockToggle';

interface TechniquePickerProps {
  value: DitherTechnique;
  directionAngle: number;
  techniqueParams: TechniqueParams;
  onChange: (technique: DitherTechnique) => void;
  onAngleChange: (angle: number) => void;
  onParamsChange: (params: TechniqueParams) => void;
  locks: Set<string>;
  toggleLock: (key: string) => void;
  disabled?: boolean;
}

const TECHNIQUES: { id: DitherTechnique; label: string; desc: string }[] = [
  { id: 'reduce-only',     label: 'Reduce Only',     desc: 'Snap to palette, no dithering' },
  { id: 'intermediate',    label: 'Intermediate',    desc: 'Pick between 2 closest colors' },
  { id: 'continuous',      label: 'Continuous',      desc: 'Bias pixel, find closest globally' },
  { id: 'noise-modulated', label: 'Noise-Modulated', desc: 'Per-pixel jitter breaks patterns' },
  { id: 'edge-aware',      label: 'Edge-Aware',      desc: 'Reduce dithering at edges' },
  { id: 'directional',     label: 'Directional',     desc: 'Error follows an angle' },
];

export function TechniquePicker({ value, directionAngle, techniqueParams, onChange, onAngleChange, onParamsChange, locks, toggleLock, disabled }: TechniquePickerProps) {
  const setParam = (key: keyof TechniqueParams, val: number | boolean) => {
    onParamsChange({ ...techniqueParams, [key]: val });
  };

  return (
    <CollapsibleGroup title="Technique" headerRight={<LockToggle locked={locks.has('ditherTechnique')} onToggle={() => toggleLock('ditherTechnique')} />}>
      <div className="algorithm-grid">
        {TECHNIQUES.map((t) => (
          <button
            key={t.id}
            className={`algorithm-btn ${value === t.id ? 'active' : ''}`}
            onClick={() => onChange(t.id)}
            title={t.desc}
          >
            <span className="algorithm-label">{t.label}</span>
            <span className="algorithm-desc">{t.desc}</span>
          </button>
        ))}
      </div>

      {value === 'noise-modulated' && (
        <label>
          Noise Amount
          <div className="range-row">
            <input type="range" min={0} max={200} value={Math.round(techniqueParams.noiseAmount * 100)}
              onChange={(e) => setParam('noiseAmount', Number(e.target.value) / 100)} />
            <span className="range-value">{Math.round(techniqueParams.noiseAmount * 100)}%</span>
          </div>
        </label>
      )}

      {value === 'edge-aware' && (
        <>
          <label>
            Edge Sensitivity
            <div className="range-row">
              <input type="range" min={0} max={100} value={Math.round(techniqueParams.edgeSensitivity * 100)}
                onChange={(e) => setParam('edgeSensitivity', Number(e.target.value) / 100)} />
              <span className="range-value">{Math.round(techniqueParams.edgeSensitivity * 100)}%</span>
            </div>
          </label>
          <label>
            Edge Strength
            <div className="range-row">
              <input type="range" min={0} max={100} value={Math.round(techniqueParams.edgeStrength * 100)}
                onChange={(e) => setParam('edgeStrength', Number(e.target.value) / 100)} />
              <span className="range-value">{Math.round(techniqueParams.edgeStrength * 100)}%</span>
            </div>
          </label>
          <label className="checkbox-row">
            <input type="checkbox" checked={techniqueParams.edgeInvert}
              onChange={(e) => setParam('edgeInvert', e.target.checked)} />
            Invert (more dithering at edges)
          </label>
        </>
      )}

      {value === 'directional' && (
        <>
          <label>
            <span className="label-with-lock">
              Direction Angle
              <LockToggle locked={locks.has('directionAngle')} onToggle={() => toggleLock('directionAngle')} />
            </span>
            <div className="range-row">
              <input type="range" min={0} max={360} step={1} value={directionAngle}
                onChange={(e) => onAngleChange(Number(e.target.value))} />
              <span className="range-value">{directionAngle}&deg;</span>
            </div>
          </label>
          <label>
            Spread
            <div className="range-row">
              <input type="range" min={0} max={100} value={Math.round(techniqueParams.directionalSpread * 100)}
                onChange={(e) => setParam('directionalSpread', Number(e.target.value) / 100)} />
              <span className="range-value">{Math.round(techniqueParams.directionalSpread * 100)}%</span>
            </div>
          </label>
        </>
      )}
    </CollapsibleGroup>
  );
}
