// Monotonic cubic interpolation for curves mode
// Based on Fritsch-Carlson method

import type { CurveControlPoint } from './types';

/**
 * Evaluate a curve at a given x position (0-1).
 * Points must be sorted by x. Returns y value (0-1).
 * Uses monotone cubic Hermite interpolation for smooth, overshoot-free curves.
 */
export function evaluateCurve(points: CurveControlPoint[], x: number): number {
  if (points.length === 0) return x; // identity
  if (points.length === 1) return points[0].y;
  if (x <= points[0].x) return points[0].y;
  if (x >= points[points.length - 1].x) return points[points.length - 1].y;

  // Find the segment
  let i = 0;
  for (; i < points.length - 1; i++) {
    if (x >= points[i].x && x <= points[i + 1].x) break;
  }

  const p0 = points[i];
  const p1 = points[i + 1];
  const dx = p1.x - p0.x;
  if (dx < 1e-10) return p0.y;

  // Simple case: 2 points = linear
  if (points.length === 2) {
    const t = (x - p0.x) / dx;
    return p0.y + (p1.y - p0.y) * t;
  }

  // Compute tangents using Fritsch-Carlson monotone method
  const n = points.length;
  const deltas: number[] = [];
  const m: number[] = new Array(n);

  for (let k = 0; k < n - 1; k++) {
    const d = points[k + 1].x - points[k].x;
    deltas.push(d < 1e-10 ? 0 : (points[k + 1].y - points[k].y) / d);
  }

  // Initial tangents
  m[0] = deltas[0];
  m[n - 1] = deltas[n - 2];
  for (let k = 1; k < n - 1; k++) {
    if (deltas[k - 1] * deltas[k] <= 0) {
      m[k] = 0;
    } else {
      m[k] = (deltas[k - 1] + deltas[k]) / 2;
    }
  }

  // Monotonicity adjustment
  for (let k = 0; k < n - 1; k++) {
    if (Math.abs(deltas[k]) < 1e-10) {
      m[k] = 0;
      m[k + 1] = 0;
    } else {
      const alpha = m[k] / deltas[k];
      const beta = m[k + 1] / deltas[k];
      const s = alpha * alpha + beta * beta;
      if (s > 9) {
        const tau = 3 / Math.sqrt(s);
        m[k] = tau * alpha * deltas[k];
        m[k + 1] = tau * beta * deltas[k];
      }
    }
  }

  // Hermite interpolation on segment i
  const h = p1.x - p0.x;
  const t = (x - p0.x) / h;
  const t2 = t * t;
  const t3 = t2 * t;

  const h00 = 2 * t3 - 3 * t2 + 1;
  const h10 = t3 - 2 * t2 + t;
  const h01 = -2 * t3 + 3 * t2;
  const h11 = t3 - t2;

  const y = h00 * p0.y + h10 * h * m[i] + h01 * p1.y + h11 * h * m[i + 1];
  return Math.max(0, Math.min(1, y));
}

/** Default curve: flat at full weight */
export function defaultCurvePoints(): CurveControlPoint[] {
  return [{ x: 0, y: 1 }, { x: 1, y: 1 }];
}

/** Flat curve at a fixed value */
export function flatCurvePoints(y: number): CurveControlPoint[] {
  return [{ x: 0, y }, { x: 1, y }];
}
