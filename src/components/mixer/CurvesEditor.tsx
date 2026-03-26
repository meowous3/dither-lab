import { useState, useRef, useCallback } from 'react';
import type { CurveControlPoint, CurveChannel, MixerCurve } from '../../engine/types';
import { evaluateCurve, defaultCurvePoints } from '../../engine/curve-eval';

interface CurvesEditorProps {
  curves: MixerCurve[];
  layerCount: number;
  onChange: (curves: MixerCurve[]) => void;
}

const LAYER_COLORS = ['#6cf', '#f6c', '#cf6', '#fc6', '#c6f', '#6fc', '#f66', '#66f'];
const CHANNEL_COLORS: Record<CurveChannel, string> = {
  master: '#fff',
  red: '#f66',
  green: '#6f6',
  blue: '#66f',
};
const SIZE = 200;
const PAD = 8;

function getCurve(curves: MixerCurve[], layerIndex: number, channel: CurveChannel): CurveControlPoint[] {
  const found = curves.find(c => c.layerIndex === layerIndex && c.channel === channel);
  return found?.points ?? defaultCurvePoints();
}

function setCurve(
  curves: MixerCurve[], layerIndex: number, channel: CurveChannel, points: CurveControlPoint[]
): MixerCurve[] {
  const filtered = curves.filter(c => !(c.layerIndex === layerIndex && c.channel === channel));
  return [...filtered, { layerIndex, channel, points }];
}

function curvePath(points: CurveControlPoint[]): string {
  const steps = 50;
  const parts: string[] = [];
  for (let i = 0; i <= steps; i++) {
    const x = i / steps;
    const y = evaluateCurve(points, x);
    const sx = PAD + x * SIZE;
    const sy = PAD + (1 - y) * SIZE;
    parts.push(i === 0 ? `M${sx},${sy}` : `L${sx},${sy}`);
  }
  return parts.join(' ');
}

export function CurvesEditor({ curves, layerCount, onChange }: CurvesEditorProps) {
  const [activeLayer, setActiveLayer] = useState(0);
  const [activeChannel, setActiveChannel] = useState<CurveChannel>('master');
  const [dragging, setDragging] = useState<number | null>(null);
  const svgRef = useRef<SVGSVGElement>(null);

  const points = getCurve(curves, activeLayer, activeChannel);

  const toSvg = (p: CurveControlPoint) => ({
    x: PAD + p.x * SIZE,
    y: PAD + (1 - p.y) * SIZE,
  });

  const fromSvg = useCallback((clientX: number, clientY: number): CurveControlPoint => {
    const svg = svgRef.current!;
    const rect = svg.getBoundingClientRect();
    const x = Math.max(0, Math.min(1, (clientX - rect.left - PAD) / SIZE));
    const y = Math.max(0, Math.min(1, 1 - (clientY - rect.top - PAD) / SIZE));
    return { x, y };
  }, []);

  const updatePoints = useCallback((newPoints: CurveControlPoint[]) => {
    const sorted = [...newPoints].sort((a, b) => a.x - b.x);
    onChange(setCurve(curves, activeLayer, activeChannel, sorted));
  }, [curves, activeLayer, activeChannel, onChange]);

  const handleMouseDown = (idx: number) => (e: React.MouseEvent) => {
    e.preventDefault();
    setDragging(idx);
  };

  const handleMouseMove = useCallback((e: React.MouseEvent) => {
    if (dragging === null) return;
    const p = fromSvg(e.clientX, e.clientY);
    // Don't let endpoints cross or move first/last past 0/1
    const newPoints = [...points];
    if (dragging === 0) {
      newPoints[0] = { x: 0, y: p.y };
    } else if (dragging === points.length - 1) {
      newPoints[dragging] = { x: 1, y: p.y };
    } else {
      newPoints[dragging] = p;
    }
    updatePoints(newPoints);
  }, [dragging, points, fromSvg, updatePoints]);

  const handleMouseUp = () => setDragging(null);

  const handleCanvasRightClick = useCallback((e: React.MouseEvent) => {
    e.preventDefault();
    const p = fromSvg(e.clientX, e.clientY);
    // Check if near an existing non-endpoint point — remove it
    for (let i = 1; i < points.length - 1; i++) {
      const dx = (points[i].x - p.x) * SIZE;
      const dy = (points[i].y - p.y) * SIZE;
      if (Math.sqrt(dx * dx + dy * dy) < 12) {
        updatePoints(points.filter((_, j) => j !== i));
        return;
      }
    }
    // Otherwise add a new point
    updatePoints([...points, p]);
  }, [points, fromSvg, updatePoints]);

  const resetCurve = () => {
    updatePoints(defaultCurvePoints());
  };

  const channels: CurveChannel[] = ['master', 'red', 'green', 'blue'];

  return (
    <div className="curves-editor">
      {/* Layer selector */}
      <div className="curves-layer-tabs">
        {Array.from({ length: layerCount }, (_, i) => (
          <button
            key={i}
            className={`curves-tab ${activeLayer === i ? 'active' : ''}`}
            style={{ borderBottomColor: activeLayer === i ? LAYER_COLORS[i % LAYER_COLORS.length] : 'transparent' }}
            onClick={() => setActiveLayer(i)}
          >
            L{i + 1}
          </button>
        ))}
      </div>

      {/* Channel selector */}
      <div className="curves-channel-tabs">
        {channels.map(ch => (
          <button
            key={ch}
            className={`curves-tab ${activeChannel === ch ? 'active' : ''}`}
            style={{ color: activeChannel === ch ? CHANNEL_COLORS[ch] : undefined }}
            onClick={() => setActiveChannel(ch)}
          >
            {ch === 'master' ? 'M' : ch[0].toUpperCase()}
          </button>
        ))}
        <button className="curves-tab curves-reset" onClick={resetCurve}>Reset</button>
      </div>

      {/* SVG curve editor */}
      <svg
        ref={svgRef}
        className="curves-svg"
        width={SIZE + PAD * 2}
        height={SIZE + PAD * 2}
        onMouseMove={handleMouseMove}
        onMouseUp={handleMouseUp}
        onMouseLeave={handleMouseUp}
        onContextMenu={handleCanvasRightClick}
      >
        {/* Background grid */}
        <rect x={PAD} y={PAD} width={SIZE} height={SIZE} fill="var(--bg)" stroke="var(--border)" strokeWidth="1" />
        {[0.25, 0.5, 0.75].map(t => (
          <g key={t}>
            <line x1={PAD + t * SIZE} y1={PAD} x2={PAD + t * SIZE} y2={PAD + SIZE} stroke="var(--border)" strokeWidth="0.5" />
            <line x1={PAD} y1={PAD + t * SIZE} x2={PAD + SIZE} y2={PAD + t * SIZE} stroke="var(--border)" strokeWidth="0.5" />
          </g>
        ))}
        {/* Identity line */}
        <line x1={PAD} y1={PAD + SIZE} x2={PAD + SIZE} y2={PAD} stroke="var(--fg2)" strokeWidth="0.5" strokeDasharray="4,4" />

        {/* Show all layers' curves faintly */}
        {Array.from({ length: layerCount }, (_, li) => {
          if (li === activeLayer) return null;
          const lPoints = getCurve(curves, li, activeChannel);
          return (
            <path
              key={li}
              d={curvePath(lPoints)}
              fill="none"
              stroke={LAYER_COLORS[li % LAYER_COLORS.length]}
              strokeWidth="1"
              opacity="0.3"
            />
          );
        })}

        {/* Active curve */}
        <path
          d={curvePath(points)}
          fill="none"
          stroke={CHANNEL_COLORS[activeChannel]}
          strokeWidth="2"
        />

        {/* Control points */}
        {points.map((p, i) => {
          const sp = toSvg(p);
          return (
            <circle
              key={i}
              cx={sp.x}
              cy={sp.y}
              r={5}
              fill={dragging === i ? CHANNEL_COLORS[activeChannel] : 'var(--bg)'}
              stroke={CHANNEL_COLORS[activeChannel]}
              strokeWidth="2"
              cursor="pointer"
              onMouseDown={handleMouseDown(i)}
            />
          );
        })}
      </svg>

      <div className="curves-hint">Click to add, right-click to remove</div>
    </div>
  );
}
