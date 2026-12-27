import {esc, mi, mraw, dialogShell} from '../components/ml-kit.js';
import {skeleton} from '../shell/skeletons.js';
import {VENDORS, hostOf, trafficText, servedFoot} from '../services/serving-api.js';
import {phrase, intlLocale, t} from '../core/i18n.js';
import {sessionInfo} from '../core/session-info.js';

const dis = value => value ? 'disabled' : '';
const GRID = 'minmax(45px,200px) minmax(45px,110px) minmax(45px,240px) minmax(45px,80px) minmax(45px,160px) minmax(45px,120px) minmax(45px,130px) minmax(45px,130px) minmax(45px,150px) 40px';
const SORTABLE = ['name', 'state', 'task', 'modified'];
const COLUMNS = [['name', phrase('Name')], ['state', phrase('State')], ['entities', phrase('Served entities##col')], ['version', phrase('Version')], ['traffic', phrase('Traffic (%)')], ['tags', phrase('Tags')], ['task', phrase('Task')], ['createdBy', phrase('Created by')], ['modified', phrase('Last modified')]];
const COLUMN_ICON = '<span class="srv-cols-ico" aria-hidden="true"><svg viewBox="0 0 16 16" width="16" height="16" fill="none"><path fill="currentColor" fill-rule="evenodd" d="M1 2.75A.75.75 0 0 1 1.75 2h12.5a.75.75 0 0 1 .75.75v10.5a.75.75 0 0 1-.75.75H1.75a.75.75 0 0 1-.75-.75zm1.5.75v9H5v-9zm4 0v9h3v-9zm4.5 0v9h2.5v-9z" clip-rule="evenodd"/></svg></span>';
const link = id => `#/ai-gateway?tab=endpoints&amp;id=${encodeURIComponent(id)}`;
const stateCell = row => `<span class="srv-state ${row.state === 'Ready' ? 'ok' : ''}">${row.state === 'Ready' ? mi('checkCircle') : ''}<span>${esc(phrase(row.state))}</span></span>`;
const hostNote = host => host ? `${phrase`Calls to this provider leave the installation through the egress gate, which only passes hosts listed in`} <b>DATACUBE_MODEL_CLOUD_HOSTS</b>${phrase`. Ask an administrator to allow`} <b>${esc(host)}</b>.` : '';
const notice = text => `<div class="srv-alert" role="status"><span class="srv-alert-ico">${mi('alertInfo')}</span><div class="srv-alert-body"><div class="srv-alert-msg">${text}</div></div></div>`;
const errorBox = u => u.error ? `<div class="srv-alert srv-alert-err" role="alert"><span class="srv-alert-ico">${mi('warn')}</span><div class="srv-alert-body"><div class="srv-alert-msg">${esc(u.error)}</div></div><button type="button" class="srv-alert-x" data-a="svErrClose" aria-label="${phrase`Close`}">${mi('alertClose')}</button></div>` : '';
const state = (u, what) => u.status === 'loading' ? skeleton(phrase`Loading ${what}`)
  : u.status === 'unavailable' ? `<div class="mlk-empty"><p role="alert">${phrase`Serving is not available on this server right now. Nothing was loaded and no change was made.`}</p><button type="button" class="btn" data-a="svRetry">${phrase`Try again`}</button></div>`
  : u.status === 'error' ? `<div class="mlk-empty"><p role="alert">${esc(u.error)}</p><button type="button" class="btn" data-a="svRetry">${phrase`Try again`}</button></div>` : '';

function cell(row, key) {
  const text = value => `<div class="gwk-td" role="cell"><span>${esc(value)}</span></div>`;
  if (key === 'name') return `<div class="gwk-td" role="cell"><span><a href="${link(row.id)}">${esc(row.id)}</a></span></div>`;
  if (key === 'state') return `<div class="gwk-td" role="cell">${stateCell(row)}</div>`;
  if (key === 'entities') return text(row.model ? (row.served.entities.length > 1 ? phrase`${row.served.entities.length} served entities` : `${row.modelName} (${VENDORS[row.vendor].label})`) : '—');
  if (key === 'version') return text(row.model ? String(row.served.version) : '—');
  if (key === 'traffic') return text(row.model ? trafficText(row.served.entities) : '—');
  if (key === 'task') return text(row.model ? phrase('Chat (llm/v1/chat)') : '—');
  if (key === 'tags') return '<div class="gwk-td" role="cell"><span></span></div>';
  // The creator is the person who saved the first version of the model (recorded by the server); the last change is not recorded yet.
  if (key === 'createdBy') return text(row.owner || '—');
  return text('—');
}
function table(u) {
  const q = u.query.trim().toLowerCase(), key0 = u.sort || 'modified', dir0 = u.dir || -1;
  const sortValue = row => key0 === 'name' ? row.id : key0 === 'state' ? row.state : key0 === 'task' ? (row.model ? phrase('Chat') : '') : '';
  const me = sessionInfo.get().subjectId;
  const rows = u.items.filter(row => (!q || row.id.toLowerCase().includes(q)) && (!u.mine || (!!row.createdBy && row.createdBy === me))).sort((x, y) => dir0 * sortValue(x).localeCompare(sortValue(y)) || x.id.localeCompare(y.id));
  const sortKey = u.sort || 'modified', dir = u.dir || -1;
  const th = ([key, label]) => SORTABLE.includes(key)
    ? `<div class="gwk-th" role="columnheader" aria-sort="${sortKey === key ? (dir < 0 ? 'descending' : 'ascending') : 'none'}"><button type="button" class="gwk-th-btn" data-a="svSort" data-key="${key}" aria-label="${phrase`Sort by ${label}`}">${label}${sortKey === key ? mi('sort') : ''}</button></div>`
    : `<div class="gwk-th" role="columnheader"><span>${label}</span></div>`;
  const head = `<div class="gwk-tr" role="row">${COLUMNS.map(th).join('')}<div class="gwk-th srv-cols-th" role="columnheader">${COLUMN_ICON}</div></div>`;
  if (!rows.length) return `<div class="gwk-table srv-table" style="--cols:${GRID}" role="table" aria-label="Serving endpoints">${head}<div class="srv-empty"><span class="srv-empty-ico" aria-hidden="true">${mraw('srvPlus')}</span><h3>${phrase`No endpoints found`}</h3><div class="srv-empty-text">${q || u.mine ? phrase('No endpoint matches this filter.') : `There are no endpoints created yet. <a class="text-link" href="https://datacube.hypercubelabs.xyz/docs/features/models-and-ai-gateway/" target="_blank" rel="noreferrer">${phrase`Learn more about Model Serving.`}</a>`}</div>${q ? `<button type="button" class="btn" data-a="svClear">${phrase`Clear filter`}</button>` : `<a class="btn" href="#/ai-gateway?create=model">${esc(t('serving.createInGateway'))}</a>`}</div></div>`;
  return `<div class="gwk-table srv-table" style="--cols:${GRID}" role="table" aria-label="Serving endpoints" tabindex="0">${head}${rows.map(row => `<div class="gwk-tr" role="row">${COLUMNS.map(([key]) => cell(row, key)).join('')}<div class="gwk-td" role="cell"></div></div>`).join('')}</div>`;
}
function listPage(u, gatewayHeader) {
  const controls = `<div class="srv-controls"><label class="srv-search"><span class="srv-search-ico">${mi('search')}</span><input type="text" placeholder="${phrase`Filter serving endpoints by name`}" aria-label="${phrase`Filter serving endpoints by name`}" value="${esc(u.query)}" data-in="svQuery" data-focus="sv-search"><span class="srv-search-clear">${u.query ? `<button type="button" data-a="svClear" aria-label="${phrase`Clear`}">${mraw('clearX')}</button>` : ''}</span></label><button type="button" class="btn srv-mine${u.mine ? ' on' : ''}" aria-pressed="${!!u.mine}" data-a="svMine">${phrase`Owned by me`}</button><a class="btn primary" href="#/ai-gateway?create=model">${esc(t('serving.createInGateway'))}</a></div>`;
  return `<section class="gwk srv" aria-label="Endpoints">${gatewayHeader}<p class="srv-hint">${esc(t('serving.policyList'))}</p>${errorBox(u)}${controls}${state(u, 'serving endpoints') || table(u)}</section>`;
}

const field = (label, hint, control) => `<div class="srv-f"><label class="srv-label">${label}</label>${hint ? `<span class="srv-hint">${hint}</span>` : ''}${control}</div>`;
const aboutRow = (label, value) => `<div class="srv-about-row"><span class="srv-about-k">${esc(label)}</span><span>${value}</span></div>`;
function activeConfiguration(r) {
  const p = r.provider, m = r.model, price = m.price;
  const head = [phrase('Status'), phrase('Served entity'), phrase('Provider'), phrase('Pricing model'), phrase('Price')].map(h => `<div class="gwk-th" role="columnheader"><span>${h}</span></div>`).join('');
  const ok = r.state === 'Ready';
  return `<div class="srv-card"><h3 class="srv-card-h">${phrase`Active configuration`}</h3><div class="gwk-table srv-table srv-cfg-table" style="--cols:minmax(60px,90px) minmax(100px,1.2fr) minmax(80px,1fr) minmax(80px,1fr) minmax(120px,1.6fr)" role="table" aria-label="${phrase`Active configuration`}"><div class="gwk-tr" role="row">${head}</div><div class="gwk-tr" role="row"><div class="gwk-td" role="cell"><span class="srv-state ${ok ? 'ok' : ''}" title="${esc(r.state)}">${ok ? mi('checkCircle') : esc(r.state)}</span></div><div class="gwk-td" role="cell"><span>${esc(m.providerModelId)}</span></div><div class="gwk-td" role="cell"><span>${esc(VENDORS[r.vendor].label)}</span></div><div class="gwk-td" role="cell"><span>${phrase`Pay-per-token`}</span></div><div class="gwk-td" role="cell"><span>${phrase`Input: ${esc(price.inputPerMillion)} USD per 1M tokens`}<br>${phrase`Output: ${esc(price.outputPerMillion)} USD per 1M tokens`}</span></div></div></div></div>`;
}
function entityRows(u) {
  const e = u.ents, rows = e || u.item.served.entities, used = new Set(rows.map(row => row.model));
  const modelName = id => id;
  const rowHtml = (row, i) => e
    ? `<div class="gwk-tr" role="row"><div class="gwk-td" role="cell"><input class="srv-input" maxlength="128" aria-label="${phrase`Served entity name`}" value="${esc(row.name)}" data-in="svEnt" data-i="${i}" data-key="name"></div><div class="gwk-td" role="cell"><select class="srv-input" aria-label="${phrase`Model`}" data-in="svEnt" data-i="${i}" data-key="model">${u.policy.allowedModels.filter(ref => ref.id === row.model || !used.has(ref.id)).map(ref => `<option value="${esc(ref.id)}" ${ref.id === row.model ? 'selected' : ''}>${esc(modelName(ref.id))}</option>`).join('')}</select></div><div class="gwk-td" role="cell"><span>${esc(u.policy.allowedModels.find(ref => ref.id === row.model)?.version ?? '')}</span></div><div class="gwk-td" role="cell"><input class="srv-input" type="number" min="0" max="100" step="1" aria-label="${phrase`Traffic percentage`}" value="${Number.isNaN(row.trafficPercentage) ? '' : row.trafficPercentage}" data-in="svEnt" data-i="${i}" data-key="trafficPercentage"></div><div class="gwk-td" role="cell">${e.length > 1 ? `<button type="button" class="btn" data-a="svEntRemove" data-i="${i}" aria-label="${phrase`Remove served entity`}">${phrase`Remove`}</button>` : ''}</div></div>`
    : `<div class="gwk-tr" role="row"><div class="gwk-td" role="cell"><span>${esc(row.name)}</span></div><div class="gwk-td" role="cell"><span>${esc(row.model)}</span></div><div class="gwk-td" role="cell"><span>${esc(u.policy.allowedModels.find(ref => ref.id === row.model)?.version ?? '')}</span></div><div class="gwk-td" role="cell"><span>${row.trafficPercentage}%</span></div><div class="gwk-td" role="cell"></div></div>`;
  return rows.map(rowHtml).join('');
}
function servedCard(u) {
  const e = u.ents, canAdd = u.policy.allowedModels.some(ref => !(e || u.item.served.entities).some(row => row.model === ref.id));
  const {sum, problem} = e ? servedFoot(e) : {sum: 100, problem: ''};
  const head = [phrase('Served entity'), phrase('Model'), phrase('Model version'), phrase('Traffic (%)'), ''].map(h => `<div class="gwk-th" role="columnheader"><span>${h}</span></div>`).join('');
  const buttons = e ? `<div class="srv-cfg-foot"><span class="srv-hint" data-served-total role="status">Total: ${sum}%${problem ? ` · ${esc(problem)}` : ''}</span><button type="button" class="btn" data-a="svEntToggle">${phrase`Cancel`}</button><button type="button" class="btn primary" data-a="svEntSave" data-served-save ${dis(u.busy || !!problem)}>${phrase`Save`}</button></div>` : '';
  return `<div class="srv-card"><div class="srv-card-head"><h3 class="srv-card-h">${phrase`Served entities`} <span class="srv-hint">${phrase`Version ${esc(u.item.served.version)}`}</span></h3><div class="srv-head-act">${e ? '' : `<button type="button" class="btn" data-a="svEntToggle" ${dis(u.busy)}>${phrase`Edit traffic`}</button>`}<button type="button" class="btn" data-a="svEntAdd" ${dis(u.busy || !canAdd)} ${canAdd ? '' : `title="${phrase`Every model of the serving policy is already served by this endpoint`}"`}>${phrase`Add served entity`}</button></div></div><div class="gwk-table srv-table srv-cfg-table" style="--cols:minmax(100px,1.2fr) minmax(100px,1.2fr) minmax(70px,0.6fr) minmax(90px,0.8fr) minmax(70px,0.6fr)" role="table" aria-label="${phrase`Served entities`}"><div class="gwk-tr" role="row">${head}</div>${entityRows(u)}</div>${buttons}</div>`;
}
function configuration(u) {
  const r = u.item, e = u.edit;
  const model = field(phrase('Provider model'), phrase('Saving a new model name makes a new version of the model.'), `<input class="srv-input" maxlength="256" aria-label="${phrase`Provider model`}" value="${esc(e.model)}" data-in="svEdit" data-key="model">`);
  const key = r.provider.kind === 'hosted' ? field(phrase('API key secret'), phrase`Current key: ${r.provider.credential ? '••••••••' : phrase('not set')}. Paste a new key to replace it; the old one stops working.`, `<input class="srv-input" type="password" maxlength="4096" aria-label="${phrase`New API key`}" placeholder="${phrase`Plaintext API Key`}" autocomplete="off" spellcheck="false" value="${esc(e.apiKey)}" data-in="svEdit" data-key="apiKey">`) : '';
  return `<div class="srv-card"><h3 class="srv-card-h">${phrase`Edit endpoint`}</h3><div class="srv-cfg-form">${model}${key}</div><div class="srv-cfg-foot"><button type="button" class="btn" data-a="svEditToggle">${phrase`Cancel`}</button><button type="button" class="btn primary" data-a="svSave" ${dis(u.busy)}>${phrase`Save`}</button></div></div>`;
}
function detail(u) {
  const loaded = state(u, 'serving endpoint');
  const back = `<nav class="srv-crumb" aria-label="${phrase`Breadcrumb`}"><a href="#/ai-gateway">${phrase`Datacube AI Gateway`}</a><span class="srv-crumb-sep">${mi('srvChevR')}</span><a href="#/ai-gateway?tab=endpoints">Endpoints</a><span class="srv-crumb-sep">${mi('srvChevR')}</span></nav>`;
  if (loaded || !u.item) return `<section class="gwk srv"><div class="srv-top">${back}</div>${loaded}</section>`;
  const r = u.item, host = hostOf(r.provider.endpoint);
  const actions = `<div class="srv-head-act"><button type="button" class="btn" data-a="svEditToggle" ${dis(u.busy)}>${phrase`Edit endpoint`}</button><button type="button" class="btn" data-a="svToggle" ${dis(u.busy)}>${r.provider.allowed ? phrase('Disable') : phrase('Enable')}</button><button type="button" class="btn primary" data-a="svTest" ${dis(u.busy)}>${phrase`Test routing`}</button></div>`;
  const status = `<div class="srv-urlcard"><span class="srv-state ${r.state === 'Ready' ? 'ok' : ''}">${r.state === 'Ready' ? mi('checkCircle') : ''}<span>${esc(phrase(r.state))}</span></span><a class="srv-link" href="#/playground?model=${encodeURIComponent(r.id)}&amp;policy=serving">${esc(t('serving.openPlayground'))}</a></div>`;
  const governed = `<div class="srv-card"><div class="srv-gwgrid"><span class="srv-about-k">${esc(t('serving.governance'))}</span><span>${esc(t('serving.governedIn'))} · <a class="srv-link" href="#/ai-gateway?tab=models&amp;id=${encodeURIComponent(r.id)}&amp;panel=governance">${esc(t('serving.openGovernance'))}</a></span></div></div>`;
  const about = `<aside class="srv-about"><h3 class="srv-about-h">${phrase`About this endpoint`}</h3>${aboutRow(phrase('Task'), phrase('Chat'))}${aboutRow(phrase('Provider'), esc(VENDORS[r.vendor].label))}${aboutRow(phrase('API address'), esc(r.provider.endpoint))}${aboutRow(phrase('API key'), r.provider.credential ? '••••••••' : phrase('Not set'))}${aboutRow(phrase('Region label'), esc(r.provider.regions.join(', ')))}${aboutRow(phrase('Context size'), `${esc(r.model.contextTokens.toLocaleString(intlLocale()))} tokens`)}</aside>`;
  return `<section class="gwk srv srv-create srv-detail"><div class="srv-detail-head"><div class="srv-top">${back}<h1 class="srv-h1">${esc(r.id)}</h1></div>${actions}</div>${errorBox(u)}<div class="srv-detail-cols"><div class="srv-detail-main">${status}${r.provider.kind === 'hosted' ? notice(hostNote(host)) : ''}${governed}${servedCard(u)}${u.editing ? configuration(u) : ''}${activeConfiguration(r)}</div>${about}</div></section>`;
}

function dialog(u) {
  const d = u.dialog; if (!d) return '';
  const body = d.status === 'loading' ? skeleton(phrase('Testing routing')) : d.status === 'error' ? `<p class="mlk-error" role="alert">${esc(d.error)}</p>`
    : `<p>${phrase`With the policy "serving", a request would go to`} <b>${esc(d.result.selected)}</b> (${esc(d.result.reason)}${d.result.entity ? phrase`, served entity ${esc(d.result.entity)}` : ''})${phrase`. Candidates: ${esc(d.result.candidates.join(', '))}. Estimated cost USD ${esc(d.result.cost)}.`}</p><p class="srv-hint">${phrase`This only asks the router what it would pick; no model is called and no key is used.`}</p>`;
  return dialogShell({title: phrase('Test routing'), cls: 'srv-dlg', close: 'svDialogClose', body, foot: `<button type="button" class="btn primary" data-a="svDialogClose">${phrase`Close`}</button>`});
}
export function pageServing(u = {}, gatewayHeader = '') {
  if (u.mode === 'detail') return detail(u) + dialog(u);
  return listPage({query: '', items: [], status: 'loading', ...u}, gatewayHeader) + dialog(u);
}
