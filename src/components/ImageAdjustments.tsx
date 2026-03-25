import type { ImageAdjustments } from '../engine/types';
import { CollapsibleGroup } from './CollapsibleGroup';

interface ImageAdjustmentsProps {
  adjustments: ImageAdjustments;
  onUpdate: (adjustments: ImageAdjustments) => void;
}

export function ImageAdjustmentsPanel({ adjustments, onUpdate }: ImageAdjustmentsProps) {
  const set = (key: keyof ImageAdjustments, value: number) => {
    onUpdate({ ...adjustments, [key]: value });
  };

  const isDefault = adjustments.brightness === 0 && adjustments.contrast === 0 &&
    adjustments.saturation === 0 && adjustments.hueRotate === 0 && adjustments.gamma === 1;

  const reset = () => {
    onUpdate({ brightness: 0, contrast: 0, saturation: 0, hueRotate: 0, gamma: 1 });
  };

  const headerControls = !isDefault ? (
    <button onClick={reset} className="toggle-btn" style={{ fontSize: 10 }}>Reset</button>
  ) : null;

  return (
    <CollapsibleGroup title="Adjustments" defaultOpen={false} headerRight={headerControls}>
      <label>
        Brightness
        <div className="range-row">
          <input type="range" min={-100} max={100} value={adjustments.brightness}
            onChange={(e) => set('brightness', Number(e.target.value))} />
          <span className="range-value">{adjustments.brightness}</span>
        </div>
      </label>

      <label>
        Contrast
        <div className="range-row">
          <input type="range" min={-100} max={100} value={adjustments.contrast}
            onChange={(e) => set('contrast', Number(e.target.value))} />
          <span className="range-value">{adjustments.contrast}</span>
        </div>
      </label>

      <label>
        Saturation
        <div className="range-row">
          <input type="range" min={-100} max={100} value={adjustments.saturation}
            onChange={(e) => set('saturation', Number(e.target.value))} />
          <span className="range-value">{adjustments.saturation}</span>
        </div>
      </label>

      <label>
        Hue Rotate
        <div className="range-row">
          <input type="range" min={0} max={360} value={adjustments.hueRotate}
            onChange={(e) => set('hueRotate', Number(e.target.value))} />
          <span className="range-value">{adjustments.hueRotate}°</span>
        </div>
      </label>

      <label>
        Gamma
        <div className="range-row">
          <input type="range" min={10} max={500} value={Math.round(adjustments.gamma * 100)}
            onChange={(e) => set('gamma', Number(e.target.value) / 100)} />
          <span className="range-value">{adjustments.gamma.toFixed(2)}</span>
        </div>
      </label>
    </CollapsibleGroup>
  );
}
