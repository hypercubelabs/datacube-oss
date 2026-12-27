// DAT-270 (front ANL, ANL-03): the process of Actions (GET /v1/action-process) in graph and table form for the Vertex Process tab.
// Pure: gets ActionProcess from the server and doesn't invent step, time or case. Start and end are read nodes (how many objects start
// or end in each Action); the repetition of the same Action then stays on the step panel, not as arrow for yourself.
export const PROCESS_START = '@start';
export const PROCESS_END = '@end';

export function processGraph(p) {
  const steps = p?.steps ?? [], transitions = p?.transitions ?? [], total = p?.cases ?? 0;
  const names = new Map(steps.map(s => [s.action, s.name || s.action]));
  const edges = [
    ...steps.filter(s => s.starts).map(s => ({from: PROCESS_START, to: s.action, count: s.starts, cases: s.starts, avgSeconds: null})),
    ...transitions.filter(t => t.from !== t.to).map(t => ({from: t.from, to: t.to, count: t.count, cases: t.cases, avgSeconds: t.avgSeconds})),
    ...steps.filter(s => s.ends).map(s => ({from: s.action, to: PROCESS_END, count: s.ends, cases: s.ends, avgSeconds: null})),
  ];
  const repeats = Object.fromEntries(transitions.filter(t => t.from === t.to).map(t => [t.from, t.count]));
  const variants = (p?.variants ?? []).map(v => ({path: v.path, names: v.path.map(a => names.get(a) ?? a), cases: v.cases, share: total ? v.cases / total : 0, avgSeconds: v.avgSeconds}));
  return {steps, edges, repeats, variants, names, more: Math.max(0, (p?.variantCount ?? 0) - variants.length)};
}
export const variantsThrough = (variants, action) => variants.filter(v => v.path.includes(action));
// Time in seconds in the unit that fits on the arrow: s, min, h or days (a decimal house above one hour).
export function durationUnit(seconds) {
  const s = Math.max(0, Number(seconds) || 0), one = n => Math.round(n * 10) / 10;
  return s < 60 ? {unit: 'seconds', value: s} : s < 3600 ? {unit: 'minutes', value: Math.round(s / 60)} : s < 86400 ? {unit: 'hours', value: one(s / 3600)} : {unit: 'days', value: one(s / 86400)};
}
