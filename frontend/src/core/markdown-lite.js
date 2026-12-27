import {esc} from './utils.js';
// Markdown of a dashboard text widget: headings, lists, bold, italic, code and http(s) links. Everything is escaped first.
const inline = text => esc(text)
  .replace(/`([^`]+)`/g, '<code>$1</code>')
  .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
  .replace(/(^|[^*])\*([^*]+)\*/g, '$1<em>$2</em>')
  .replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>');
export function markdownHtml(source) {
  const out = [];
  let list = null;
  const close = () => { if (list) { out.push('</' + list + '>'); list = null; } };
  for (const line of String(source || '').replace(/\r\n?/g, '\n').split('\n')) {
    const h = /^(#{1,6})\s+(.*)$/.exec(line), ul = /^\s*[-*]\s+(.*)$/.exec(line), ol = /^\s*\d+[.)]\s+(.*)$/.exec(line);
    if (h) { close(); out.push('<h' + h[1].length + '>' + inline(h[2]) + '</h' + h[1].length + '>'); }
    else if (ul || ol) {
      const tag = ul ? 'ul' : 'ol';
      if (list !== tag) { close(); out.push('<' + tag + '>'); list = tag; }
      out.push('<li>' + inline((ul || ol)[1]) + '</li>');
    } else if (line.trim()) { close(); out.push('<p>' + inline(line) + '</p>'); }
    else close();
  }
  close();
  return out.join('');
}
