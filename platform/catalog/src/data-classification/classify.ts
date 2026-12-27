// Pure engine for classifying a column: sample of values + name + type -> class of the catalogue (or nothing).
import { hintedClasses, nameOnlyPlausible, valueDetectors } from './detectors.ts';

export interface ColumnInput { name: string; type: string }
export interface ClassifyOptions { threshold?: number; minSamples?: number; allowed?: ReadonlySet<string> }
export interface Hit { classKey: string; confidence: number }
export const defaultThreshold = 0.8;
export const maxSampleValue = 256;

const detectorKeys = new Set(valueDetectors.map(([key]) => key));
const stringLike = new Set(['string', 'varchar', 'text', 'char']);

export function cleanSamples(values: ReadonlyArray<string | null | undefined>): string[] {
  const out: string[] = [];
  for (const raw of values) {
    if (raw === null || raw === undefined) continue;
    const v = String(raw).trim();
    if (v && v.length <= maxSampleValue) out.push(v);
  }
  return out;
}

/** Generalized form of a value (9 = digit, A = capital, a = lowercase): never contains the original data. */
export function shapeOf(value: string): string {
  return value.slice(0, 64).replace(/\d/g, '9').replace(/\p{Lu}/gu, 'A').replace(/\p{Ll}/gu, 'a');
}

export function classifyColumn(column: ColumnInput, samples: ReadonlyArray<string | null | undefined>, options: ClassifyOptions = {}): Hit | null {
  const threshold = options.threshold ?? defaultThreshold, minSamples = options.minSamples ?? 1;
  const values = cleanSamples(samples), n = values.length;
  if (n < minSamples || n === 0) return null;
  const allowed = options.allowed;
  const hints = new Set([...hintedClasses(column.name)].filter(k => !allowed || allowed.has(k)));
  let best: { key: string; score: number; hinted: boolean; order: number } | null = null;
  valueDetectors.forEach(([key, detect], order) => {
    if (allowed && !allowed.has(key)) return;
    const hinted = hints.has(key);
    let matches = 0;
    for (const v of values) if (detect(v, hinted)) matches++;
    const ratio = matches / n;
    if (ratio < threshold && !(hinted && ratio >= 0.5)) return;
    const score = ratio + (hinted ? 0.05 : 0);
    if (!best || score > best.score + 1e-9 || Math.abs(score - best.score) < 1e-9 && (hinted && !best.hinted)) best = { key, score, hinted, order };
  });
  if (best) return { classKey: (best as { key: string }).key, confidence: Math.min(1, Math.round((best as { score: number }).score * 100) / 100) };
  // No proper format: column name and compatible type.
  for (const key of hints) {
    if (detectorKeys.has(key)) continue;
    const plausible = nameOnlyPlausible[key];
    if (plausible) {
      const ratio = values.filter(plausible).length / n;
      if (ratio >= threshold) return { classKey: key, confidence: Math.round((0.6 + 0.3 * ratio) * 100) / 100 };
    } else if (stringLike.has(column.type)) return { classKey: key, confidence: 0.6 };
  }
  return null;
}

/** Columns where IA can help: text with name hint but no confirmation. Only generalized forms go to the model. */
export function isInconclusive(column: ColumnInput, samples: ReadonlyArray<string | null | undefined>): boolean {
  return stringLike.has(column.type) && cleanSamples(samples).length > 0 && hintedClasses(column.name).size > 0;
}
