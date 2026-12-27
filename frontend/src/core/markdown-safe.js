// DAT-203: Markdown of Tess response, as the reference shows: titles, bold, italic, scratched, lists (numbered and with
// marker, with a nesting level), citation, line, inline code, code block, tables and links.
// Secure by construction: Every text passes through esc() before turning HTML, and only the tags generated here reach DOM. No HTML of the
// template runs. Links only accept http, https and mailto; any other schema (javasscript:, date:, verbscript:) turns text.
import {phrase} from './i18n.js';
import {esc} from './utils.js';

const SAFE_HREF = /^(https?:\/\/|mailto:)[^\s<>"'`]+$/i;
const PLACE = '\u0000';

// Inline: code first (what is inside does not receive formatting), then the rest on the already escaped text.
export function inlineHtml(text) {
  const codes = [];
  let work = String(text ?? '').replace(/`([^`\n]+)`/g, (_, code) => { codes.push(`<code>${esc(code)}</code>`); return `${PLACE}${codes.length - 1}${PLACE}`; });
  work = esc(work);
  work = work.replace(/\[([^\]\n]+)\]\(([^)\s]+)\)/g, (whole, label, href) => {
    const url = href.replace(/&amp;/g, '&');
    return SAFE_HREF.test(url) ? `<a href="${esc(url)}" target="_blank" rel="noopener noreferrer">${label}</a>` : whole;
  });
  work = work
    .replace(/\*\*([^*\n]+?)\*\*/g, '<strong>$1</strong>')
    .replace(/__([^_\n]+?)__/g, '<strong>$1</strong>')
    .replace(/~~([^~\n]+?)~~/g, '<del>$1</del>')
    .replace(/(^|[^*\w])\*([^*\s][^*\n]*?)\*(?!\*)/g, '$1<em>$2</em>')
    .replace(/(^|[^_\w])_([^_\s][^_\n]*?)_(?![_\w])/g, '$1<em>$2</em>');
  return work.replace(new RegExp(`${PLACE}(\\d+)${PLACE}`, 'g'), (_, i) => codes[Number(i)] ?? '');
}

const splitRow = line => {
  let row = line.trim();
  if (row.startsWith('|')) row = row.slice(1);
  if (row.endsWith('|') && !row.endsWith('\\|')) row = row.slice(0, -1);
  return row.split(/(?<!\\)\|/).map(cell => cell.replace(/\\\|/g, '|').trim());
};
const isDivider = line => /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/.test(line) && line.includes('-');
const alignOf = cell => (/^:-+:$/.test(cell) ? 'center' : /^-+:$/.test(cell) ? 'right' : /^:-+$/.test(cell) ? 'left' : '');

const LIST = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/;

export function markdownSafe(source) {
  const lines = String(source ?? '').replace(/\r\n?/g, '\n').split('\n');
  const out = [];
  let i = 0;
  const startsBlock = line => /^\s*(#{1,6}\s|```|>\s?|([-*_])(\s*\2){2,}\s*$)/.test(line) || LIST.test(line);
  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) { i++; continue; }
    const fence = /^\s*```\s*([A-Za-z0-9_+-]*)\s*$/.exec(line);
    if (fence) {
      const code = [];
      i++;
      while (i < lines.length && !/^\s*```\s*$/.test(lines[i])) code.push(lines[i++]);
      i++;
      out.push(`<pre class="tc-code"><code${fence[1] ? ` data-lang="${esc(fence[1])}"` : ''}>${esc(code.join('\n'))}</code></pre>`);
      continue;
    }
    const heading = /^(#{1,6})\s+(.*?)\s*#*\s*$/.exec(line);
    if (heading) { out.push(`<h${heading[1].length}>${inlineHtml(heading[2])}</h${heading[1].length}>`); i++; continue; }
    if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) { out.push('<hr>'); i++; continue; }
    if (/^\s*>/.test(line)) {
      const quote = [];
      while (i < lines.length && /^\s*>/.test(lines[i])) quote.push(lines[i++].replace(/^\s*>\s?/, ''));
      out.push(`<blockquote>${markdownSafe(quote.join('\n'))}</blockquote>`);
      continue;
    }
    if (line.includes('|') && i + 1 < lines.length && isDivider(lines[i + 1])) {
      const head = splitRow(line), aligns = splitRow(lines[i + 1]).map(alignOf);
      i += 2;
      const rows = [];
      while (i < lines.length && lines[i].trim() && lines[i].includes('|')) rows.push(splitRow(lines[i++]));
      const cell = (tag, value, n) => `<${tag}${aligns[n] ? ` style="text-align:${aligns[n]}"` : ''}>${inlineHtml(value)}</${tag}>`;
      out.push(`<div class="tc-answer-table" role="region" aria-label="${phrase`Table`}" tabindex="0"><table><thead><tr>${head.map((v, n) => cell('th', v, n)).join('')}</tr></thead><tbody>${rows.map(r => `<tr>${head.map((_, n) => cell('td', r[n] ?? '', n)).join('')}</tr>`).join('')}</tbody></table></div>`);
      continue;
    }
    if (LIST.test(line)) {
      const items = [];
      while (i < lines.length) {
        const match = LIST.exec(lines[i]);
        if (match) { items.push({indent: match[1].replace(/\t/g, '    ').length, ordered: /\d/.test(match[2]), text: match[3]}); i++; continue; }
        // Blank line between items in the same list, or backlined continuation of the previous item.
        if (!lines[i].trim() && i + 1 < lines.length && LIST.test(lines[i + 1])) { i++; continue; }
        break;
      }
      out.push(listHtml(items));
      continue;
    }
    const para = [line];
    i++;
    while (i < lines.length && lines[i].trim() && !startsBlock(lines[i]) && !(lines[i].includes('|') && i + 1 < lines.length && isDivider(lines[i + 1]))) para.push(lines[i++]);
    out.push(`<p>${para.map(inlineHtml).join('<br>')}</p>`);
  }
  return out.join('');
}

// List with a nesting level: an item more backward than the previous one opens a sublist inside it.
function listHtml(items) {
  const base = Math.min(...items.map(item => item.indent));
  const build = (from, to, level) => {
    let html = '', k = from;
    const tag = items[from].ordered ? 'ol' : 'ul';
    while (k < to) {
      let end = k + 1;
      while (end < to && items[end].indent > items[k].indent && level < 3) end++;
      const nested = end > k + 1 ? build(k + 1, end, level + 1) : '';
      html += `<li>${inlineHtml(items[k].text)}${nested}</li>`;
      k = end;
    }
    return `<${tag}>${html}</${tag}>`;
  };
  void base;
  return build(0, items.length, 0);
}
