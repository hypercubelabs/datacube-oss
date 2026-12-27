// Editing a bundle feature by the job page (DAT-248, WSP-02), such as the reference "Edit bundle resources": what changes in the job
// deployed in development returns to the resource's YAML. Only what has changed is rewritten: each job key (and each task, by task_key) is
// compared between the generated YAML of what the bundle defines today (base) and the generated YAML of the job as it is now (new). Equal
// key in both gets the text of the file (${...} variables, comments and relative paths continue); different key receives the new text.
// permissions and what the generator does not write stay as they are. The file needs to have the job in YAML block (resources > jobs > key).

const KEY_LINE = /^(\s*)(["']?)([A-Za-z0-9_-]+)\2\s*:(.*)$/;
const quiet = (line: string) => !line.trim() || /^\s*#/.test(line);
const indentOf = (line: string) => line.length - line.trimStart().length;
interface Entry { key: string; lines: string[] }
interface Span { start: number; end: number; indent: number }

/** Lines (start, end) of the body of a block key that starts at line (which comes after with more indentation). */
function bodyEnd(lines: string[], at: number): number {
  const base = indentOf(lines[at]!);
  let end = at + 1;
  for (let k = at + 1; k < lines.length; k++) {
    if (quiet(lines[k]!)) continue;
    if (indentOf(lines[k]!) <= base) break;
    end = k + 1;
  }
  return end;
}
/** The key name is just below the parent line (first child's retreat), with no value on the same line. */
function child(lines: string[], from: number, to: number, name: string): number {
  let level = -1;
  for (let k = from; k < to; k++) {
    if (quiet(lines[k]!)) continue;
    const n = indentOf(lines[k]!);
    if (level < 0) level = n;
    if (n !== level) continue;
    const m = KEY_LINE.exec(lines[k]!);
    if (m && m[3] === name && /^\s*(#.*)?$/.test(m[4]!)) return k;
  }
  return -1;
}
/** The body of the resources.jobs.<key> job in the text, or null when the file does not have it in YAML block. */
export function jobSpan(lines: string[], key: string): Span | null {
  const resources = child(lines, 0, lines.length, 'resources');
  if (resources < 0 || indentOf(lines[resources]!) !== 0) return null;
  const jobs = child(lines, resources + 1, bodyEnd(lines, resources), 'jobs');
  if (jobs < 0) return null;
  const job = child(lines, jobs + 1, bodyEnd(lines, jobs), key);
  if (job < 0) return null;
  const end = bodyEnd(lines, job), first = lines.slice(job + 1, end).find(l => !quiet(l));
  if (!first) return null;
  return { start: job + 1, end, indent: indentOf(first) };
}
/** Body keys (each with the comments and blank lines from before it); null if a line in the indentation is not key. */
function entries(lines: string[], indent: number): { items: Entry[]; tail: string[] } | null {
  const items: Entry[] = [];
  let pending: string[] = [];
  for (const line of lines) {
    if (quiet(line)) { pending.push(line); continue; }
    if (indentOf(line) === indent) {
      const m = KEY_LINE.exec(line);
      if (!m || m[1]!.length !== indent) return null;
      items.push({ key: m[3]!, lines: [...pending, line] }); pending = [];
    } else if (indentOf(line) > indent && items.length) { items.at(-1)!.lines.push(...pending, line); pending = []; }
    else return null;
  }
  return { items, tail: pending };
}
/** Items from the task list (by task_key of each), with lines before the first item. */
function taskItems(entry: Entry): { head: string[]; items: Entry[]; indent: number } | null {
  const at = entry.lines.findIndex(l => !quiet(l));
  if (!/:\s*(#.*)?$/.test(entry.lines[at]!)) return null;
  const head = entry.lines.slice(0, at + 1), items: Entry[] = [];
  let pending: string[] = [], indent = -1;
  for (const line of entry.lines.slice(at + 1)) {
    if (quiet(line)) { pending.push(line); continue; }
    const n = indentOf(line), dash = /^\s*-(\s|$)/.test(line);
    if (indent < 0) { if (!dash) return null; indent = n; }
    if (dash && n === indent) { items.push({ key: '', lines: [...pending, line] }); pending = []; }
    else if (n > indent && items.length) { items.at(-1)!.lines.push(...pending, line); pending = []; }
    else return null;
  }
  if (pending.length && items.length) items.at(-1)!.lines.push(...pending);
  for (const item of items) {
    const found = item.lines.map(l => /^\s*(?:-\s+)?task_key\s*:\s*["']?([A-Za-z0-9_-]+)["']?\s*(#.*)?$/.exec(l)).find(Boolean);
    if (!found) return null;
    item.key = found[1]!;
  }
  return { head, items, indent };
}
const meaning = (lines: string[]) => lines.filter(l => !quiet(l)).map(l => l.replace(/\s+$/, '')).join('\n');
const shift = (lines: string[], by: number) => lines.map(l => !l.trim() ? l : by >= 0 ? ' '.repeat(by) + l : l.slice(Math.min(-by, indentOf(l))));
const generated = (text: string, key: string) => {
  const lines = text.split('\n'), span = jobSpan(lines, key);
  const out = span && entries(lines.slice(span.start, span.end), span.indent);
  if (!span || !out) throw new Error('generated YAML without the job block');
  return { map: new Map(out.items.map(e => [e.key, e.lines.filter(l => !quiet(l))])), order: out.items.map(e => e.key), indent: span.indent };
};

/**
 * * The file with the job <key> updated: base is the YAML generated from what the bundle defines, next the generated job
 * from now on. Returns null when the job is not in YAML block in the file (the person edits YAML by hand).
 */
export function mergeJobYaml(file: string, key: string, base: string, next: string): string | null {
  const lines = file.split('\n'), span = jobSpan(lines, key);
  if (!span) return null;
  const current = entries(lines.slice(span.start, span.end), span.indent);
  if (!current) return null;
  const b = generated(base, key), n = generated(next, key), by = span.indent - n.indent;
  const out: string[] = [];
  const seen = new Set<string>();
  for (const e of current.items) {
    seen.add(e.key);
    const was = b.map.get(e.key), now = n.map.get(e.key), comments = e.lines.slice(0, e.lines.findIndex(l => !quiet(l)));
    // permissions (job permissions do not return to YAML, as in reference) and keys that the generator does not write stay as they are.
    if (e.key === 'permissions' || (!was && !now)) { out.push(...e.lines); continue; }
    if (was && now && meaning(was) === meaning(now)) { out.push(...e.lines); continue; }
    if (!now) continue;
    if (e.key === 'tasks') {
      const raw = taskItems(e), old = taskItems({ key: 'tasks', lines: was ?? [] }), fresh = taskItems({ key: 'tasks', lines: now });
      if (raw && fresh) {
        const before = new Map((old?.items ?? []).map(t => [t.key, meaning(t.lines)])), mine = new Map(raw.items.map(t => [t.key, t.lines]));
        out.push(...raw.head);
        for (const t of fresh.items) {
          const kept = mine.get(t.key);
          out.push(...(kept && before.get(t.key) === meaning(t.lines) ? kept : shift(t.lines, raw.indent - fresh.indent)));
        }
        continue;
      }
    }
    out.push(...comments, ...shift(now, by));
  }
  for (const k of n.order) if (!seen.has(k) && !(b.map.has(k) && meaning(b.map.get(k)!) === meaning(n.map.get(k)!))) out.push(...shift(n.map.get(k)!, by));
  out.push(...current.tail);
  return [...lines.slice(0, span.start), ...out, ...lines.slice(span.end)].join('\n');
}

/** Relative path from the folder from (the two absolutes in workspace). */
export function relativePath(from: string, to: string): string {
  const a = from.split('/').filter(Boolean), b = to.split('/').filter(Boolean);
  let common = 0;
  while (common < a.length && common < b.length && a[common] === b[common]) common++;
  return [...Array(a.length - common).fill('..'), ...b.slice(common)].join('/') || '.';
}
