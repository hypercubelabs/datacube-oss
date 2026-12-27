// Suggest ontology with Tess: Ontology Manager button, table choice window, follow-up and suggestion review.
// Numbers come only from the server report (real measurements and proof); texts in core/locale-en.js.
import {esc} from '../core/utils.js';
import {intlLocale,t} from '../core/i18n.js';
import {dxi, badge, modal, num} from './dx-kit.js';
import {sgState} from '../actions/ontology-suggest.js';
import {BR} from '../core/ontology-branch-strings.js';
import {typeById} from '../services/dx-data.js';

export const tessMark = (cls = 'sg-tess') => `<svg class="tess-cube ${cls}" aria-hidden="true" focusable="false"></svg>`;
export const suggestButton = () => `<button type="button" class="btn sg-suggest" data-a="sgOpen">${tessMark()}${esc(t('ontology.suggest.button'))}</button>`;

/** The window, when opened (it is on the Ontology Manager home screen). */
export function suggestModal() {
  const m = sgState().modal;
  if (!m) return '';
  const f = m.form, opts = (list, v) => list.map(x => `<option value="${esc(x)}" ${x === v ? 'selected' : ''}>${esc(x)}</option>`).join('');
  const tables = m.tables.status === 'loading' || m.status === 'loading' ? `<p class="dx-mute sg-pad">${esc(t('ontology.suggest.loading'))}</p>`
    : m.tables.status === 'error' ? `<div class="dx-banner bad" role="alert">${dxi('warn')}<span>${esc(m.tables.error)}</span></div>`
    : !m.tables.items.length ? `<p class="dx-mute sg-pad">${esc(t('ontology.suggest.noTables'))}</p>`
    : `<div class="sg-th"><span>${esc(t('ontology.suggest.table'))}</span></div>${m.tables.items.map(name => `<label class="sg-tr"><span><input type="checkbox" data-a="sgTable" data-value="${esc(name)}" ${f.selected.has(name) ? 'checked' : ''}> ${dxi('table')}<code>${esc(name)}</code></span></label>`).join('')}`;
  const body = `<div class="sg-mbody">
   <p class="sg-lead">${esc(t('ontology.suggest.lead'))}</p>
   <div class="sg-row2"><label class="dx-field"><span>${esc(t('ontology.suggest.catalog'))}</span><select class="dx-input" data-in="sgCatalog">${opts(m.catalogs, f.catalog)}</select></label><label class="dx-field"><span>${esc(t('ontology.suggest.schema'))}</span><select class="dx-input" data-in="sgSchema">${opts(m.schemas, f.schema)}</select></label></div>
   <div class="sg-tables" role="group" aria-label="${esc(t('ontology.suggest.tables'))}">${tables}</div>
   <label class="dx-check sg-opt"><input type="checkbox" data-a="sgSamples" ${f.sendSamples ? 'checked' : ''}> <span>${esc(t('ontology.suggest.samples'))}</span></label>
   <label class="dx-check sg-opt"><input type="checkbox" data-a="sgQueries" ${f.useSavedQueries ? 'checked' : ''}> <span>${esc(t('ontology.suggest.queries'))}</span></label>
   <label class="dx-field"><span>${esc(t('ontology.suggest.branchName'))}</span><input class="dx-input" data-in="sgBranch" maxlength="80" value="${esc(f.branchName)}"></label>
   <div class="sg-estimate">${dxi('clock')}<div><strong>${esc(t('ontology.suggest.estimate', {tables: num(f.selected.size)}))}</strong><small>${esc(t('ontology.suggest.estimateNote'))}</small></div></div>
   ${m.error ? `<div class="dx-banner bad" role="alert">${dxi('warn')}<span>${esc(m.error)}</span></div>` : ''}
  </div>`;
  const foot = `<span class="grow"></span><button type="button" class="btn" data-a="sgClose">${esc(t('ontology.suggest.cancel'))}</button><button type="button" class="btn primary" data-a="sgStart" ${m.busy || !f.selected.size ? 'disabled' : ''}>${esc(t('ontology.suggest.start'))}</button>`;
  return modal(t('ontology.suggest.title'), body, foot, {cls: 'sg-modal', close: 'sgClose'});
}

const stateBadge = s => s === 'ready' ? badge(t('ontology.suggest.ready'), 'ok') : s === 'running' ? badge(t('ontology.suggest.running'), 'info') : s === 'failed' ? badge(t('ontology.suggest.failed'), 'bad') : badge(t('ontology.suggest.canceled'), 'gray');
const back = () => `<a class="dx-back" href="#/ontology?view=proposals">${dxi('back')}${BR.back}</a>`;

function header(d, actions = '') {
  return `<header class="dx-head"><div class="dx-head-t"><span class="dx-head-ico">${dxi('branch')}</span><div><h1>${esc(t('ontology.suggest.page', {schema: d.schema}))}</h1><p>${stateBadge(d.state)} ${esc(t('ontology.suggest.from', {source: `${d.catalog}.${d.schema}`}))}</p></div></div><div class="dx-head-a">${actions}</div></header>`;
}

function progress(d, busy) {
  const detail = {measure: t('ontology.suggest.step.measureDetail'), link: t('ontology.suggest.step.linkDetail'), name: t('ontology.suggest.step.nameDetail')};
  // The step in progress shows the Tess thinking (one-quarter wheel); the same knot follows from one step to the other (data-persist), without starting over.
  const dot = s => s.state === 'running' && d.state === 'running' ? `<span class="sg-dot sg-dot-now"><svg class="tess-cube sg-step-cube" data-tess="think" data-persist="sg-step-cube" aria-hidden="true" focusable="false"></svg></span>`
    : `<span class="sg-dot">${s.state === 'done' ? dxi('check') : s.state === 'failed' ? dxi('close') : ''}</span>`;
  const steps = d.steps.map(s => `<li class="${s.state === 'done' ? 'done' : s.state === 'running' ? 'now' : s.state === 'failed' ? 'fail' : ''}">${dot(s)}<div><strong>${esc(t(`ontology.suggest.step.${s.key}`))}</strong><small>${esc(s.detail || detail[s.key] || '')}</small></div></li>`).join('');
  const ready = d.state === 'ready', r = d.result;
  const title = ready ? t('ontology.suggest.readyTitle') : d.state === 'running' ? t('ontology.suggest.workingTitle') : d.state === 'failed' ? t('ontology.suggest.failed') : t('ontology.suggest.canceled');
  const text = ready ? t('ontology.suggest.readyText', {types: num(r.types.length), links: num(r.links.filter(l => !l.excluded).length)}) : d.state === 'running' ? t('ontology.suggest.workingText') : d.error?.message || '';
  const done = d.steps.filter(s => s.state === 'done').length, at = Math.min(d.steps.length, done + 1);
  const started = new Date(d.createdAt).toLocaleTimeString(intlLocale(), {hour: '2-digit', minute: '2-digit'});
  const meter = d.state === 'running' ? `<div class="sg-meter"><span class="sg-meta">${esc(t('ontology.suggest.stepOf', {n: num(at), total: num(d.steps.length)}))} · ${esc(t('ontology.suggest.startedAt', {time: started}))}</span><div class="sg-bar" role="progressbar" aria-valuemin="0" aria-valuemax="${d.steps.length}" aria-valuenow="${done}" aria-label="${esc(t('ontology.suggest.progress'))}"><span style="width:${Math.round(done / d.steps.length * 100)}%"></span></div></div>` : '';
  return `${header(d, d.state === 'running' ? `<button type="button" class="btn" data-a="sgCancelRun" ${busy ? 'disabled' : ''}>${esc(t('ontology.suggest.cancel'))}</button>` : '')}
  <section class="dx-box sg-run"><div class="sg-run-cube">${d.state === 'running' ? `<svg class="tess-cube" data-tess="tesseract" data-persist="sg-run-cube" aria-hidden="true" focusable="false"></svg>` : tessMark('sg-big')}</div>
   <div class="sg-run-text"><h3>${esc(title)}</h3><p class="dx-mute">${esc(text)}</p>${meter}<ol class="sg-steps">${steps}</ol></div></section>`;
}

const kindText = (l, name) => t(`ontology.suggest.kind.${l.kind}`, {from: name(l.from.typeId), to: name(l.to.typeId), via: l.via?.table || ''});
function evidenceText(l) {
  const parts = [t('ontology.suggest.evidence', {pct: num(l.evidence.matchedPct), distinct: num(l.evidence.childDistinct), table: l.to.table.split('.').pop()})];
  if (l.evidence.declared) parts.push(t('ontology.suggest.evDeclared'));
  if (l.evidence.queries) parts.push(t('ontology.suggest.evQueries', {n: num(l.evidence.queries)}));
  parts.push(l.evidence.nameScore >= 0.8 ? t('ontology.suggest.evName') : t('ontology.suggest.evNameDiffer'));
  return parts.join(' · ');
}

// The arrow tip shows the direction (from whom it points to the target); one by line style, in its color.
const arrows = `<defs>${['', '-mid'].map(s => `<marker id="sg-arrow${s}" class="sg-arrow${s}" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0 0 L8 4 L0 8 z"/></marker>`).join('')}</defs>`;
/** Sample of the legend line: the same drawing of the graph, then the color and the dash are the same. */
const key = cls => `<svg class="sg-key" viewBox="0 0 26 8" aria-hidden="true" focusable="false"><g class="sg-edge ${cls}"><line x1="1" y1="4" x2="25" y2="4"/></g></svg>`;

function graph(d, v, name) {
  const types = d.result.types.filter(x => !v.removedTypes[x.typeId]).map(x => x.typeId);
  const links = d.result.links.filter(l => !l.excluded && !v.removedLinks[l.id] && !v.removedTypes[l.from.typeId] && !v.removedTypes[l.to.typeId]);
  const existing = [...new Set(links.flatMap(l => [l.from.typeId, l.to.typeId]).filter(id => !types.includes(id)))];
  const all = [...types, ...existing], W = 150, H = 36, cols = Math.min(4, Math.max(1, all.length)), gapX = 40, gapY = 64;
  const pos = new Map(all.map((id, n) => [id, [20 + (n % cols) * (W + gapX), 24 + Math.floor(n / cols) * (H + gapY)]]));
  // In the same line and without neighborhood, the connection goes under the middle guys instead of crossing them.
  const far = l => { const [ax, ay] = pos.get(l.from.typeId), [bx, by] = pos.get(l.to.typeId); return ay === by && Math.abs(ax - bx) > W + gapX; };
  const dip = 44, width = 40 + cols * W + (cols - 1) * gapX, height = 48 + Math.ceil(all.length / cols) * (H + gapY) - gapY + 16 + (links.some(far) ? dip : 0);
  const edge = l => {
    const [ax, ay] = pos.get(l.from.typeId), [bx, by] = pos.get(l.to.typeId), cls = l.confidence === 'high' ? '' : 'mid';
    const label = l.kind === 'many-to-many' ? 'N:N' : l.kind === 'one-to-one' ? '1:1' : 'N:1';
    if (far(l)) {
      const x1 = ax + W / 2, x2 = bx + W / 2, y = ay + H, mid = (x1 + x2) / 2;
      return `<g class="sg-edge ${cls}"><path d="M${x1} ${y} C${x1} ${y + dip} ${x2} ${y + dip} ${x2} ${y}" marker-end="url(#sg-arrow${cls ? '-mid' : ''})"/><text x="${mid}" y="${y + dip * 0.75 + 12}" text-anchor="middle">${label}</text></g>`;
    }
    let x1 = ax + W / 2, y1 = ay + H / 2, x2 = bx + W / 2, y2 = by + H / 2;
    if (ay === by) { x1 += x1 < x2 ? W / 2 : -W / 2; x2 += x1 < x2 ? -W / 2 : W / 2; } else { y1 += y1 < y2 ? H / 2 : -H / 2; y2 += y1 < y2 ? -H / 2 : H / 2; }
    return `<g class="sg-edge ${cls}"><line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" marker-end="url(#sg-arrow${cls ? '-mid' : ''})"/><text x="${(x1 + x2) / 2}" y="${(y1 + y2) / 2 - 6}" text-anchor="middle">${label}</text></g>`;
  };
  const node = id => { const [x, y] = pos.get(id), old = existing.includes(id); return `<g class="sg-node ${old ? 'existing' : ''}"><rect x="${x}" y="${y}" width="${W}" height="${H}"/><text x="${x + W / 2}" y="${y + H / 2 + 4}" text-anchor="middle">${esc(name(id))}</text>${old ? `<text class="sg-node-sub" x="${x + W / 2}" y="${y - 7}" text-anchor="middle">${esc(t('ontology.suggest.existing'))}</text>` : ''}</g>`; };
  return `<div class="sg-graph"><svg viewBox="0 0 ${width} ${height}" style="min-width:${Math.min(width, 560)}px" role="img" aria-label="${esc(t('ontology.suggest.preview'))}">${arrows}${links.map(edge).join('')}${all.map(node).join('')}</svg></div>`;
}

function typeCard(x, v, name, d) {
  const removed = !!v.removedTypes[x.typeId], open = !!v.open[x.typeId], editing = v.editing === x.typeId, draft = v.drafts[x.typeId];
  const linksIn = d.result.links.filter(l => !l.excluded && (l.from.typeId === x.typeId || l.to.typeId === x.typeId));
  const conf = linksIn.some(l => l.confidence !== 'high') ? 'medium' : 'high';
  const title = editing ? `<input class="dx-input sg-name" id="sg-name-${esc(x.typeId)}" value="${esc(name(x.typeId))}" aria-label="${esc(t('ontology.suggest.displayName'))}">` : `<h3>${esc(name(x.typeId))}</h3>`;
  const acts = removed ? `<button type="button" class="btn dx-sm" data-a="sgUndoType" data-id="${esc(x.typeId)}" ${v.busy ? 'disabled' : ''}>${esc(t('ontology.suggest.undo'))}</button>`
    : editing ? `<button type="button" class="btn dx-sm primary" data-a="sgSave" data-id="${esc(x.typeId)}" ${v.busy ? 'disabled' : ''}>${esc(t('ontology.suggest.save'))}</button>`
    : `<button type="button" class="btn dx-sm" data-a="sgEdit" data-id="${esc(x.typeId)}" ${v.busy ? 'disabled' : ''}>${dxi('edit')}${esc(t('ontology.suggest.edit'))}</button><button type="button" class="btn dx-sm" data-a="sgRemoveType" data-id="${esc(x.typeId)}" ${v.busy ? 'disabled' : ''}>${dxi('trash')}${esc(t('ontology.suggest.remove'))}</button>`;
  const sens = x.sensitiveColumns.length;
  const props = open ? (draft ? `<div class="sg-scroll"><table class="sg-props"><thead><tr><th>${esc(t('ontology.suggest.property'))}</th><th>${esc(t('ontology.suggest.column'))}</th><th>${esc(t('ontology.suggest.type'))}</th></tr></thead><tbody>${draft.properties.map(p => `<tr class="${p.sensitive ? 'sens' : ''}"><td>${esc(p.displayName || p.column.name)}${p.column.name === x.key ? ' ' + badge(t('ontology.suggest.primaryKey')) : ''}</td><td><code>${esc(p.column.name)}</code></td><td>${p.sensitive ? dxi('shield') + esc(t('ontology.suggest.sensitive')) + ' · ' : ''}${esc(p.column.type)}</td></tr>`).join('')}</tbody></table></div>` : `<p class="dx-mute">${esc(t('ontology.suggest.loading'))}</p>`) : '';
  return `<article class="dx-box br-res sg-card ${removed ? 'removed' : ''}" aria-label="${esc(name(x.typeId))}"><header><div><span>${badge(t('ontology.suggest.objectType'))} ${removed ? badge(t('ontology.suggest.removed'), 'warn') : badge(t('ontology.suggest.create'), 'ok')} ${badge(t(conf === 'high' ? 'ontology.suggest.high' : 'ontology.suggest.medium'), conf === 'high' ? 'ok' : 'warn')}</span>${title}<small class="dx-mute">${esc(t('ontology.suggest.fromTable'))} <code>${esc(x.table)}</code> · ${esc(t('ontology.suggest.rows', {rows: num(x.rows)}))}</small></div><div class="br-res-a">${acts}</div></header>
  ${removed ? '' : `<div class="sg-facts"><div><span class="dx-mute">${esc(t('ontology.suggest.primaryKey'))}</span><strong><code>${esc(x.key)}</code></strong><small class="sg-ev">${esc(t('ontology.suggest.keyEvidence', {distinct: num(x.rows), rows: num(x.rows)}))}</small></div><div><span class="dx-mute">${esc(t('ontology.suggest.titleProp'))}</span><strong><code>${esc(x.titleProperty)}</code></strong><small class="sg-ev">${esc(t(x.titleProperty === x.key ? 'ontology.suggest.titleIsKey' : 'ontology.suggest.titleEvidence'))}</small></div><div><span class="dx-mute">${esc(t('ontology.suggest.properties'))}</span><strong>${num(x.properties)}</strong><small class="sg-ev">${esc(sens ? t('ontology.suggest.sensitiveN', {n: num(sens)}) : t('ontology.suggest.noSensitive'))}</small></div></div>
  ${editing ? `<label class="dx-field"><span>${esc(t('ontology.suggest.description'))}</span><textarea class="dx-input" rows="2" id="sg-desc-${esc(x.typeId)}">${esc(draft?.description || '')}</textarea></label>` : draft?.description ? `<p class="sg-desc">${esc(draft.description)}</p>` : ''}
  <button type="button" class="sg-toggle" data-a="sgProps" data-id="${esc(x.typeId)}" aria-expanded="${open}">${esc(t(open ? 'ontology.suggest.hideProps' : 'ontology.suggest.showProps'))}</button>${props}`}</article>`;
}

function linkRow(l, v, name) {
  const withType = v.removedTypes[l.from.typeId] || v.removedTypes[l.to.typeId], removed = !!v.removedLinks[l.id] || !!withType || !!l.excluded;
  const why = l.excluded ? t('ontology.suggest.cycle') : withType || v.removedLinks[l.id]?.withType ? t('ontology.suggest.removedWithType') : '';
  const miss = Math.round((100 - l.evidence.matchedPct) * 10) / 10;
  const warn = !removed && (l.chosen ? miss >= 2 : l.confidence !== 'high') ? `<div class="dx-banner warn sg-warn">${dxi('warn')}<span>${esc(miss > 0 ? t('ontology.suggest.checkWarn', {pct: num(miss), table: l.to.table.split('.').pop()}) : t('ontology.suggest.alternatives', {list: l.alternatives.map(a => a.table.split('.').pop()).join(', ')}))}</span></div>` : '';
  const action = l.excluded || withType || v.removedLinks[l.id]?.withType ? '' : v.removedLinks[l.id] ? (!v.removedLinks[l.id].before ? '' : `<button type="button" class="btn dx-sm" data-a="sgUndoLink" data-id="${esc(l.id)}" ${v.busy ? 'disabled' : ''}>${esc(t('ontology.suggest.undo'))}</button>`) : `<button type="button" class="btn dx-sm" data-a="sgRemoveLink" data-id="${esc(l.id)}" ${v.busy ? 'disabled' : ''}>${dxi('trash')}${esc(t('ontology.suggest.remove'))}</button>`;
  // Point that the person can exchange: the others who passed the test (they already come with the type), and the original when they have already changed.
  const options = !removed && !l.via && l.alternatives.length ? [{...l.to, matchedPct: l.evidence.matchedPct}, ...l.alternatives] : [];
  const target = options.length ? `<label class="sg-target"><span class="dx-mute">${esc(t('ontology.suggest.target'))}</span><select class="dx-input dx-sm" data-in="sgTarget" data-id="${esc(l.id)}" ${v.busy ? 'disabled' : ''}>${options.map((o, n) => `<option value="${n}" ${n === 0 ? 'selected' : ''}>${esc(t('ontology.suggest.targetOption', {name: name(o.typeId), table: o.table.split('.').pop(), pct: num(o.matchedPct)}))}</option>`).join('')}</select></label>` : '';
  const chosen = l.chosen && !removed ? `<small class="sg-ev">${esc(t('ontology.suggest.targetChosen'))}</small>` : '';
  return `<div class="sg-link ${removed ? 'removed' : ''}"><div class="sg-link-main"><div class="sg-link-t">${dxi('link')}<strong>${esc(name(l.from.typeId))}</strong><span class="sg-arrow">→</span><strong>${esc(name(l.to.typeId))}</strong></div><small class="dx-mute">${esc(kindText(l, name))} · <code>${esc(l.from.table.split('.').pop())}.${esc(l.via ? l.via.sourceColumn : l.from.column)}</code> → <code>${esc(l.to.table.split('.').pop())}.${esc(l.to.column)}</code></small><small class="sg-ev">${esc(why || evidenceText(l))}</small>${chosen}${warn}${target}</div>
  <div class="sg-link-a">${badge(t(l.confidence === 'high' ? 'ontology.suggest.high' : 'ontology.suggest.medium'), l.confidence === 'high' ? 'ok' : 'warn')}${action}</div></div>`;
}

/** The link as it is in branch: with the tip that the person chose, changed (the choice of it takes the conference connection away). */
function effective(l, v) {
  const to = v.targets[l.id];
  if (!to) return l;
  return {...l, to: {typeId: to.typeId, table: to.table, column: to.column}, confidence: 'high', chosen: true, evidence: {...l.evidence, matchedPct: to.matchedPct},
    alternatives: [{...l.to, matchedPct: l.evidence.matchedPct}, ...l.alternatives.filter(a => a.table !== to.table || a.column !== to.column)]};
}

function review(source, v) {
  const d = {...source, result: {...source.result, links: source.result.links.map(l => effective(l, v))}};
  const r = d.result, name = id => v.drafts[id]?.displayName || r.types.find(x => x.typeId === id)?.displayName || typeById(id)?.name || id.split(/[_-]/).map(w => w.charAt(0).toUpperCase() + w.slice(1)).join(' ');
  const types = r.types.filter(x => !v.removedTypes[x.typeId]);
  const links = r.links.filter(l => !l.excluded && !v.removedLinks[l.id] && !v.removedTypes[l.from.typeId] && !v.removedTypes[l.to.typeId]);
  const check = links.filter(l => l.confidence !== 'high').length;
  return `${header(d, `<a class="btn dx-sm" href="#/ontology?view=proposal&b=${encodeURIComponent(d.branchId)}">${esc(t('ontology.suggest.openProposal'))}</a>`)}
  <p class="dx-mute br-meta">${esc(t('ontology.suggest.branch'))}: <strong>${esc(d.branchName)}</strong></p>
  <div class="dx-banner info sg-info">${tessMark()}<span>${esc(t('ontology.suggest.info'))}</span></div>
  <div class="sg-kpis"><div class="dx-box"><span class="dx-mute">${esc(t('ontology.suggest.kpiTypes'))}</span><strong>${num(types.length)}</strong></div><div class="dx-box"><span class="dx-mute">${esc(t('ontology.suggest.kpiLinks'))}</span><strong>${num(links.length)}</strong></div><div class="dx-box"><span class="dx-mute">${esc(t('ontology.suggest.kpiCheck'))}</span><strong class="${check ? 'sg-w' : ''}">${num(check)}</strong></div><div class="dx-box"><span class="dx-mute">${esc(t('ontology.suggest.kpiLeft'))}</span><strong>${num(r.skipped.length)}</strong></div></div>
  <section><div class="dx-sec-h"><h2>${esc(t('ontology.suggest.preview'))}</h2></div>${graph(d, v, name)}<p class="dx-mute sg-legend"><span>${key('')}${esc(t('ontology.suggest.legendHigh'))}</span><span>${key('mid')}${esc(t('ontology.suggest.legendCheck'))}</span><span><i class="sg-l-exist"></i>${esc(t('ontology.suggest.legendExisting'))}</span></p></section>
  <section><div class="dx-sec-h"><h2>${esc(t('ontology.suggest.kpiTypes'))}</h2><span class="dx-count">${num(types.length)}</span></div><div class="sg-list">${r.types.map(x => typeCard(x, v, name, d)).join('')}</div></section>
  ${r.links.length ? `<section><div class="dx-sec-h"><h2>${esc(t('ontology.suggest.links'))}</h2><span class="dx-count">${num(links.length)}</span></div><div class="dx-box sg-links">${r.links.map(l => linkRow(l, v, name)).join('')}</div></section>`
    : r.types.length > 1 ? `<section><div class="dx-sec-h"><h2>${esc(t('ontology.suggest.links'))}</h2><span class="dx-count">0</span></div><p class="dx-mute">${esc(t('ontology.suggest.noLinks'))}</p></section>` : ''}
  ${r.skipped.length ? `<section><div class="dx-sec-h"><h2>${esc(t('ontology.suggest.leftOut'))}</h2><span class="dx-count">${num(r.skipped.length)}</span></div><div class="dx-box">${r.skipped.map(s => `<div class="sg-skip">${dxi('table')}<div><strong><code>${esc(s.table)}</code></strong><p class="dx-mute">${esc(t(`ontology.suggest.reason.${s.reason}`))}</p></div>${['no_key', 'technical_name'].includes(s.reason) ? `<a class="btn dx-sm" href="#/ontology?view=wizard&table=${encodeURIComponent(s.table)}">${esc(t('ontology.suggest.createType'))}</a>` : ''}</div>`).join('')}</div></section>` : ''}
  <section class="dx-box"><header><h3>${esc(t('ontology.suggest.nextTitle'))}</h3></header><p class="dx-mute">${esc(t('ontology.suggest.nextText'))}</p><div class="dx-btnrow"><a class="btn primary" href="#/ontology?view=proposal&b=${encodeURIComponent(d.branchId)}">${esc(t('ontology.suggest.openProposal'))}</a></div></section>`;
}

/** The order screen: progress while running, review when ready. */
export function suggestionPage() {
  const v = sgState().view;
  if (!v || v.status === 'loading' && !v.data) return `${back()}<p class="dx-mute">${esc(t('ontology.suggest.loading'))}</p>`;
  if (v.status === 'error' && !v.data) return `${back()}<div class="dx-banner bad" role="alert">${dxi('warn')}<span>${esc(v.error)}</span></div>`;
  const d = v.data;
  return `${back()}${d.state === 'ready' && d.branchId && d.result ? review(d, v) : progress(d, v.busy)}`;
}
