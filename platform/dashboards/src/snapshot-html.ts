import type { DashboardVersion, DashboardWidgetPage, TypedValue } from '@datacube/contracts-ts';

const escape = (value: unknown) => String(value).replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]!);
const cell = (value: TypedValue | undefined) => !value || value.value === null ? '—' : escape(String(value.value).slice(0, 48));
const colors = ['#2468c7', '#147c72', '#a75516', '#873e9f', '#b14554'];
const numeric = (value: TypedValue | undefined) => value && ['integer', 'decimal', 'double'].includes(value.type) ? Number(value.value) : NaN;

function table(page: Extract<DashboardWidgetPage, { columns: unknown }>) {
  const columns = page.columns.slice(0, 6);
  return `<table><thead><tr>${columns.map(column => `<th>${escape(column.name.slice(0, 48))}</th>`).join('')}</tr></thead><tbody>${page.items.slice(0, 5).map(row =>
    `<tr>${columns.map((_, index) => `<td>${cell(row[index])}</td>`).join('')}</tr>`).join('')}</tbody></table>`;
}

function chart(page: Extract<DashboardWidgetPage, { columns: unknown }>) {
  const rows = page.items.slice(0, 24), series = Math.min(page.columns.length - 1, 5);
  if (!rows.length || series < 1) return table(page);
  const values = rows.map(row => row.slice(1, series + 1).map(value => {
    const number = numeric(value);
    return Number.isFinite(number) ? number : null;
  }));
  const magnitude = Math.max(1, ...values.flat().map(value => Math.abs(value ?? 0)));
  const x = (index: number) => 12 + index * 276 / rows.length;
  const y = (value: number) => 74 - value / magnitude * 58;
  const plots = Array.from({ length: series }, (_, index) => {
    const color = colors[index]!, points = values.flatMap((row, n) => row[index] == null ? [] : [{ n, value: row[index]! }]);
    if (page.kind === 'line' || page.kind === 'area') {
      const path = points.map(point => `${x(point.n)},${y(point.value)}`).join(' ');
      return page.kind === 'area' && points.length ? `<polygon fill="${color}" fill-opacity=".32" points="${x(points[0]!.n)},74 ${path} ${x(points.at(-1)!.n)},74"/>` : `<polyline fill="none" stroke="${color}" stroke-width="2" points="${path}"/>`;
    }
    if (page.kind === 'scatter') {
      const horizontal = rows.map(row => numeric(row[0])).filter(Number.isFinite);
      if (!horizontal.length) return '';
      const low = Math.min(...horizontal), spread = Math.max(...horizontal) - low;
      if (!Number.isFinite(spread)) return '';
      return points.filter(point => Number.isFinite(numeric(rows[point.n]?.[0])))
        .map(point => `<circle fill="${color}" cx="${12 + 276 * (spread ? (numeric(rows[point.n]?.[0]) - low) / spread : .5)}" cy="${y(point.value)}" r="3"/>`).join('');
    }
    const width = 270 / rows.length / series;
    return points.map(point => `<rect fill="${color}" x="${x(point.n) + width * index}" y="${Math.min(74, y(point.value))}" width="${Math.max(1, width - 1)}" height="${Math.abs(y(point.value) - 74)}"/>`).join('');
  }).join('');
  return `<svg role="img" aria-label="${escape(page.kind)}" viewBox="0 0 300 148"><path d="M10 74H290" stroke="#d3dce7"/>${plots}</svg><small>${page.columns.slice(1, series + 1).map(column => escape(column.name)).join(' · ')}</small>`;
}

function pie(page: Extract<DashboardWidgetPage, { columns: unknown }>) {
  const rows = page.items.map(row => ({ label: cell(row[0]), count: numeric(row[1]) }));
  if (rows.some(row => !Number.isFinite(row.count) || row.count < 0)) return table(page);
  const values = rows.length <= 5 ? rows : [...rows.slice(0, 4), { label: 'Outros', count: rows.slice(4).reduce((sum, row) => sum + row.count, 0) }];
  const total = values.reduce((sum, row) => sum + row.count, 0);
  if (!Number.isFinite(total) || total <= 0 || values.some(row => row.count < 0)) return table(page);
  let start = 0;
  const stops = values.map((row, index) => {
    const end = start + row.count / total * 100, stop = `${colors[index]} ${start}% ${end}%`;
    start = end;
    return stop;
  });
  return `<div class="pie" style="background:conic-gradient(${stops.join(',')})"></div><small>${values.map(row => row.label).join(' · ')}</small>`;
}

function histogram(page: Extract<DashboardWidgetPage, { columns: unknown }>, bins: number) {
  const values = page.items.map(row => numeric(row[0])).filter(Number.isFinite);
  if (!values.length) return table(page);
  const low = Math.min(...values), high = Math.max(...values), span = high - low;
  if (!Number.isFinite(span)) return table(page);
  const counts = Array<number>(bins).fill(0);
  for (const value of values) {
    const index = span ? Math.min(bins - 1, Math.floor((value - low) / span * bins)) : 0;
    counts[index] = counts[index]! + 1;
  }
  const max = Math.max(...counts), width = 276 / bins;
  return `<svg role="img" aria-label="histograma" viewBox="0 0 300 148">${counts.map((count, index) => `<rect fill="#2468c7" x="${12 + width * index}" y="${132 - count / max * 114}" width="${width - 1}" height="${count / max * 114}"/>`).join('')}</svg><small>${escape(low)} – ${escape(high)}</small>`;
}

/** Local document without scripts, remote fonts, links or HTML provided by the user. */
export function snapshotHtml(doc: DashboardVersion, results: ReadonlyMap<string, DashboardWidgetPage>): string {
  const page = doc.pages[0];
  const panels = page?.widgets.map(widget => {
    const data = results.get(widget.id);
    const content = widget.kind === 'text' ? `<p>${escape(widget.markdown.slice(0, 800))}</p>` : !data ? '<small>Dados indisponíveis</small>'
      : data.kind === 'counter' ? `<strong>${cell(data.value)}</strong>`
      : data.kind === 'table' ? table(data) : data.kind === 'pie' ? pie(data)
      : data.kind === 'histogram' && widget.kind === 'histogram' ? histogram(data, widget.mapping.bins) : chart(data);
    const sample = data && 'items' in data && (data.nextCursor || data.kind === 'table' && data.items.length > 5);
    return `<section><h3>${escape(widget.title)}</h3>${content}${sample ? '<small>Prévia dos resultados</small>' : ''}</section>`;
  }).join('') ?? '';
  return `<!doctype html><html lang="pt-BR"><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
<title>${escape(doc.application.title)}</title><style>
*{box-sizing:border-box}body{margin:0;padding:28px;background:#eef3f8;color:#142337;font:15px system-ui,sans-serif}
h1{margin:0 0 6px;font-size:28px}h2{margin:0 0 18px;font-size:17px;font-weight:500}
main{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:12px}
section{background:#fff;border:1px solid #cfdbe8;border-radius:8px;padding:12px;height:248px;overflow:hidden}
h3{margin:0 0 10px;font-size:15px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
p{margin:0;white-space:pre-wrap;overflow-wrap:anywhere}strong{display:block;font-size:38px}
table{width:100%;border-collapse:collapse;table-layout:fixed;font-size:12px}td,th{padding:5px;border-bottom:1px solid #e2e9f0;text-align:left;overflow:hidden;white-space:nowrap;text-overflow:ellipsis}
svg{display:block;width:100%;max-height:158px}.pie{width:140px;height:140px;border-radius:50%;margin:0 auto 8px}small{color:#40526b}footer{margin-top:12px}
</style><h1>${escape(doc.application.title)}</h1><h2>${escape(page?.title ?? '')}</h2><main>${panels}</main>
${doc.pages.length > 1 ? `<footer>1 de ${doc.pages.length} páginas</footer>` : ''}</html>`;
}
