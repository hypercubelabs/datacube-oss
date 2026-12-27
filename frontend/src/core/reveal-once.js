// DAT-215: The screen is redesigned by HTML every evento/sondagem; the input animation (.tess-reveal) is only valid the first
// time a message appears. Key = text (message id) or the message object itself. Returns the class only in the first call.
const seenKeys = new Set(), seenObjects = new WeakSet();
export function revealOnce(key) {
  if (key == null || key === '') return ' tess-reveal';
  const seen = typeof key === 'object' ? seenObjects : seenKeys;
  if (seen.has(key)) return '';
  seen.add(key);
  return ' tess-reveal';
}
// Shared phase: infinite animations that restart each redesign continue from where they were (negative delay by clock).
export const phaseDelay = period => `animation-delay:-${Date.now() % period}ms`;
