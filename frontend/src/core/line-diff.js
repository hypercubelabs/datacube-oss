// Line by line comparison for the version history: rows with the old line on the left and the new one on the right.
// type: 'same' | 'del' | 'add' | 'change' (a removed and an added line side by side).
const MAX_CELLS = 4_000_000;
export function diffLines(oldText, newText) {
  const a = String(oldText ?? '').split('\n'), b = String(newText ?? '').split('\n');
  let head = 0;
  while (head < a.length && head < b.length && a[head] === b[head]) head++;
  let tail = 0;
  while (tail < a.length - head && tail < b.length - head && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail++;
  const x = a.slice(head, a.length - tail), y = b.slice(head, b.length - tail);
  const ops = []; // ['s'|'d'|'a', text]
  for (let i = 0; i < head; i++) ops.push(['s', a[i]]);
  if (x.length * y.length > MAX_CELLS) { x.forEach(line => ops.push(['d', line])); y.forEach(line => ops.push(['a', line])); }
  else {
    const table = Array.from({length: x.length + 1}, () => new Uint32Array(y.length + 1));
    for (let i = x.length - 1; i >= 0; i--) for (let j = y.length - 1; j >= 0; j--) table[i][j] = x[i] === y[j] ? table[i + 1][j + 1] + 1 : Math.max(table[i + 1][j], table[i][j + 1]);
    let i = 0, j = 0;
    while (i < x.length && j < y.length) {
      if (x[i] === y[j]) { ops.push(['s', x[i]]); i++; j++; }
      else if (table[i + 1][j] >= table[i][j + 1]) ops.push(['d', x[i++]]);
      else ops.push(['a', y[j++]]);
    }
    while (i < x.length) ops.push(['d', x[i++]]);
    while (j < y.length) ops.push(['a', y[j++]]);
  }
  for (let i = a.length - tail; i < a.length; i++) ops.push(['s', a[i]]);
  const rows = [];
  let left = 0, right = 0, k = 0;
  while (k < ops.length) {
    if (ops[k][0] === 's') { rows.push({type: 'same', left: {n: ++left, text: ops[k][1]}, right: {n: ++right, text: ops[k][1]}}); k++; continue; }
    const removed = [], added = [];
    while (k < ops.length && ops[k][0] !== 's') { (ops[k][0] === 'd' ? removed : added).push(ops[k][1]); k++; }
    for (let n = 0; n < Math.max(removed.length, added.length); n++) {
      const l = n < removed.length ? {n: ++left, text: removed[n]} : null, r = n < added.length ? {n: ++right, text: added[n]} : null;
      rows.push({type: l && r ? 'change' : l ? 'del' : 'add', left: l, right: r});
    }
  }
  return rows;
}
export const changed = rows => rows.some(row => row.type !== 'same');
