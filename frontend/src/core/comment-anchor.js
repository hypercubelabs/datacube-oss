// Where a comment thread points in the text. The server keeps the anchor made at the time of the comment
// (cell, start/end offsets, quoted text, version). While the editor is open the live ranges tracked by the
// editor take over; without them the quoted text is searched again. A thread with no text left is "gone".
const live = new Map(); // sessionId -> Map(threadId -> {cellId, start, end})

export const liveRanges = sessionId => { if (!live.has(sessionId)) live.set(sessionId, new Map()); return live.get(sessionId); };
export const forgetLive = sessionId => live.delete(sessionId);
export const isWholeCell = anchor => Boolean(anchor) && anchor.endOffset === anchor.startOffset && !anchor.quote;

// {state: 'none' | 'cell' | 'range' | 'gone', start?, end?}
export function locate(sessionId, thread, cells) {
  const anchor = thread.anchor;
  if (!anchor) return {state: 'none'};
  const cell = cells.find(value => value.id === anchor.cellId);
  if (!cell) return {state: 'gone'};
  if (isWholeCell(anchor)) return {state: 'cell'};
  const ranged = live.get(sessionId)?.get(thread.id);
  if (ranged && ranged.cellId === anchor.cellId) return ranged.end > ranged.start ? {state: 'range', start: ranged.start, end: ranged.end} : {state: 'gone'};
  const text = String(cell.content ?? '');
  const quote = anchor.quote || '';
  if (!quote) return {state: 'gone'};
  if (text.slice(anchor.startOffset, anchor.startOffset + quote.length) === quote) return {state: 'range', start: anchor.startOffset, end: anchor.startOffset + quote.length};
  // The text moved: take the nearest copy of the quote.
  let best = -1, at = text.indexOf(quote);
  while (at >= 0) { if (best < 0 || Math.abs(at - anchor.startOffset) < Math.abs(best - anchor.startOffset)) best = at; at = text.indexOf(quote, at + 1); }
  if (best >= 0) return {state: 'range', start: best, end: best + quote.length};
  // The text was edited inside the range: a piece at either end still tells where it was.
  const piece = Math.min(quote.length, Math.max(4, Math.ceil(quote.length / 2)));
  for (const [needle, fromEnd] of [[quote.slice(0, piece), false], [quote.slice(-piece), true]]) {
    const found = needle.length >= 4 || needle.length === quote.length ? text.indexOf(needle) : -1;
    if (found >= 0) { const start = fromEnd ? Math.max(0, found + needle.length - quote.length) : found; return {state: 'range', start, end: Math.min(text.length, start + quote.length)}; }
  }
  return {state: 'gone'};
}

const versionNumber = value => Math.max(1, Number(String(value ?? '').match(/\d+/)?.[0]) || 1);
// Offsets and quote of a selection inside a cell.
export function anchorOf(cellId, text, start, end, version) {
  const quote = text.slice(start, end).slice(0, 500);
  return {cellId, startOffset: start, endOffset: end, quote, version: versionNumber(version)};
}
export const cellAnchor = (cellId, version) => ({cellId, startOffset: 0, endOffset: 0, quote: '', version: versionNumber(version)});
