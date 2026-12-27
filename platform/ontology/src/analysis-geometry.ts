import { Refusal } from '@datacube/contracts-ts';
import { invalid } from './analysis-budget.ts';

/** POINT WKT 2D in WGS84. Other forms require space engine; explicit refusal
 * avoids false envelope positives and inaccurate counts for polygons/lines.
 */
export function geometryBounds(raw: unknown) {
  if (typeof raw !== 'string' || raw.length > 100000) throw invalid('geometry');
  if (!/^POINT\s*\(/i.test(raw)) throw new Refusal(422, 'capability_unsupported');
  const number = '[+-]?(?:\\d+(?:\\.\\d*)?|\\.\\d+)(?:[eE][+-]?\\d+)?';
  const point = new RegExp(`^POINT\\s*\\(\\s*(${number})\\s+(${number})\\s*\\)$`, 'i').exec(raw);
  if (!point) throw invalid('geometry');
  const x = Number(point[1]), y = Number(point[2]);
  if (!Number.isFinite(x) || !Number.isFinite(y) || Math.abs(x) > 180 || Math.abs(y) > 90) throw invalid('geometry');
  return { west: x, east: x, south: y, north: y };
}
