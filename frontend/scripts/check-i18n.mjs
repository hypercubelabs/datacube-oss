// Check UI localization as part of npm run check. Count hard-coded text between tags,
// literal title/aria-label/placeholder/alt attributes and en-US formatting in each src/ file.
// scripts/i18n-baseline.json records the maximum string count per file. Counts may only
// decrease. New files start at zero. Hard-coded en-US formatting always fails the check.
// Use phrase`Text` for new UI text and add the translation to core/phrases-pt-BR.js.
// See I18N.md. Run node scripts/check-i18n.mjs to verify the counts.
// Pass --shrink to lower the baseline for files with fewer hard-coded strings.
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const src = path.join(here, '..', 'src'), baselineFile = path.join(here, 'i18n-baseline.json');
// Exclude the locale catalogs and the localization module itself.
const skip = new Set(['core/i18n.js', 'core/locale-en.js', 'core/locale-pt-BR.js', 'core/phrases-pt-BR.js']);
const TEXT = />[A-Z][a-z]+(?: [A-Za-z]+){0,6}</g;
const ATTR = /(?:title|aria-label|placeholder|alt)="[A-Z][a-z][^"$<>{}]{2,}"/g;
const PINNED = /(?:toLocale(?:Date|Time)?String|Intl\.(?:NumberFormat|DateTimeFormat))\((['"])en-US\1/g;

export function count(code) {
  return {text: (code.match(TEXT) ?? []).length + (code.match(ATTR) ?? []).length, pinned: (code.match(PINNED) ?? []).length};
}
function walk(dir, out = {}) {
  for (const entry of fs.readdirSync(dir, {withFileTypes: true})) {
    const file = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(file, out);
    else if (file.endsWith('.js')) {
      const rel = path.relative(src, file).split(path.sep).join('/');
      if (!skip.has(rel)) { const c = count(fs.readFileSync(file, 'utf8')); if (c.text || c.pinned) out[rel] = c; }
    }
  }
  return out;
}

// Sort entries and use one line per file to keep diffs focused.
export const write = entries => '{\n' + entries.sort(([a], [b]) => a.localeCompare(b)).map(([file, n]) => ` ${JSON.stringify(file)}: ${n}`).join(',\n') + '\n}\n';

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const now = walk(src), baseline = JSON.parse(fs.readFileSync(baselineFile, 'utf8'));
  const errors = [];
  for (const [file, c] of Object.entries(now)) {
    const allowed = baseline[file] ?? 0;
    if (c.text > allowed) errors.push(`${file}: ${c.text} hard-coded UI strings (limit ${allowed}). Use phrase\`Text\` from core/i18n.js and add a translation to core/phrases-pt-BR.js.`);
    if (c.pinned) errors.push(`${file}: Date or number formatting is hard-coded to en-US. Use intlLocale(), formatDate() or formatNumber() from core/i18n.js.`);
  }
  if (process.argv.includes('--shrink')) {
    const kept = Object.entries(baseline).map(([file, n]) => [file, Math.min(n, now[file]?.text ?? 0)]).filter(([, n]) => n > 0);
    fs.writeFileSync(baselineFile, write(kept));
  }
  const total = Object.values(now).reduce((sum, c) => sum + c.text, 0);
  if (errors.length) { console.error(errors.join('\n')); process.exit(1); }
  console.log(`Localization check passed. ${total} hard-coded UI strings remain in ${Object.keys(now).length} files.`);
}
