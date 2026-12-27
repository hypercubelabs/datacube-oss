// Bundles (DAT-248, WSP-02) screens, as in the reference: Create › Bundle ("Create a bundle": name and template; Next with model options)
// and the bundle Deployments panel: target of datacube.yml, Bundle resources (jobs and ETL pipelines that Deploy will create,
// update or delete, with YAML Edit of each resource and Run of each deployed), the Add menu (New job definition, New ETL pipeline, Add
// existing job and Add existing pipeline), Deploy with confirmation "Deploy to < target>", Target destroyer and Project output window with
// which each operation did. Only draws; the state and calls stay in actions/bundles.js. All text by t().
import {esc} from '../core/utils.js';
import {ic} from '../core/icons.js';
import {phrase, t, formatDate} from '../core/i18n.js';
import {spinner} from '../shell/skeletons.js';
import {BUNDLE_TEMPLATES, BUNDLE_UPDATES, PIPELINE_LANGUAGES, TEMPLATE_OPTIONS, bundleFileOf} from '../services/bundle-api.js';
import '../styles/components/git.css';

export const ROCKET_ICON = '<span class="icon bundle-icon" aria-hidden="true"><svg viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M9.5 2.5c2-1 4-1 4-1s0 2-1 4L8 10 6 8z"/><path d="M6 8 3.5 7.5 5 5.5h3M8 10l.5 2.5 2-1.5V8"/><path d="M4.5 11.5 2.5 13.5"/></svg></span>';
const PENCIL_ICON = '<span class="icon" aria-hidden="true"><svg viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M10.5 2.5l3 3L5.5 13.5h-3v-3z"/></svg></span>';
const label = key => esc(t(key));
const error = o => o.error ? `<div class="form-error" role="alert">${esc(o.error)}</div>` : '';
const off = flag => flag ? ' disabled aria-disabled="true"' : '';
const frame = (id, title, body, extra = '') => `<div class="modal-wrap" data-modal-root><section class="modal git-dialog bundle-dialog ${extra}" role="dialog" aria-modal="true" aria-labelledby="${id}"><header><h2 id="${id}">${title}</h2><button type="button" class="icon-btn" data-a="bundleClose" aria-label="${label('bundle.close')}">${ic('close')}</button></header>${body}</section></div>`;
const fileHref = id => '#/editor?id=file-' + encodeURIComponent(id);
const jobHref = id => '#/jobs-and-pipelines?id=' + encodeURIComponent(id);
const pipelineHref = id => '#/jobs-and-pipelines?pipeline=' + encodeURIComponent(id);
/** The id of what the resource has implanted (job or pipeline ETL) and the link of its page. */
const resourceLabel = r => label('bundle.resources.' + (r.kind || 'job'));
const resourceSuffix = kind => kind === 'dashboard' ? phrase('Dashboard') : kind === 'pipeline' ? phrase('Pipeline') : '';
const deployedId = r => r.dashboardId || r.pipelineId || r.jobId || null;
const resourceHref = r => r.kind === 'dashboard' ? '#/dashboards?id=' + encodeURIComponent(r.dashboardId) + '&mode=draft' : r.kind === 'pipeline' ? pipelineHref(r.pipelineId) : jobHref(r.jobId);

// Deployments button next to the folder name opened in Workspace when the folder has datacube.yml.
export const bundleButton = (row, items) => row?.kind === 'folder' && bundleFileOf(items) ? `<button type="button" class="btn bundle-button" data-a="bundleOpen" data-id="${esc(row.id)}">${ROCKET_ICON}<span>${label('bundle.deployments')}</span></button>` : '';

/** Create › Bundle: Name (letters, numbers, - and _) and Template; Create and deploy creates the folder with the template files and deploys the
 * default target. Template with options (Default Python, Data Flows pipelines): Next leads to options, as in reference. */
export function bundleCreateDialog(o) {
  const d = o.draft, busy = !!o.busy, template = BUNDLE_TEMPLATES.includes(d.template) ? d.template : 'empty';
  if (o.step === 'options' && TEMPLATE_OPTIONS[template]) return frame('bundle-create-title', label('bundle.create.title'), templateOptionsForm(o, template), 'git-create');
  const templates = BUNDLE_TEMPLATES.map(id => `<option value="${esc(id)}"${id === template ? ' selected' : ''}>${label('bundle.template.' + id)}</option>`).join('');
  const next = !!TEMPLATE_OPTIONS[template];
  const body = `<form class="git-form" data-submit="${next ? 'bundleCreateNext' : 'bundleCreateSubmit'}" novalidate>`
    + `<p class="git-hint">${label('bundle.create.purpose')}</p>`
    + `<label class="form-field">${label('bundle.create.name')}<input name="name" data-in="bundleCreateDraft" data-focus="bundle-name" value="${esc(d.name)}" required maxlength="128" pattern="[A-Za-z0-9_\\-]+" autocomplete="off" spellcheck="false"${off(busy)}></label>`
    + `<p class="git-hint">${label('bundle.create.nameHint')}</p>`
    + `<label class="form-field">${label('bundle.create.template')}<select name="template" data-in="bundleCreateDraft"${off(busy)}>${templates}</select></label>`
    + `<p class="git-hint">${label('bundle.template.' + template + phrase('Hint'))}</p>${next ? `<p class="git-hint">${label('bundle.create.nextHint')}</p>` : ''}${error(o)}`
    + `<footer><button type="button" class="btn" data-a="bundleClose"${off(busy)}>${label('bundle.cancel')}</button><button type="submit" class="btn primary"${off(busy)}>${next ? label('bundle.create.next') : busy ? `${spinner()}${label('bundle.create.creating')}` : label('bundle.create.submit')}</button></footer></form>`;
  return frame('bundle-create-title', label('bundle.create.title'), body, 'git-create');
}
const radio = (name, value, checked, text, input, busy, hint = '') => `<label class="bundle-radio"><input type="radio" name="${name}" value="${value}" data-in="${input}"${checked ? ' checked' : ''}${off(busy)}><span><span class="bundle-radio-label">${label(text)}</span>${hint ? `<span class="git-hint">${label(hint)}</span>` : ''}</span></label>`;
const check = (name, checked, text, input, busy, hint = '', disabled = false) => `<label class="bundle-radio"><input type="checkbox" name="${name}" data-in="${input}"${checked ? ' checked' : ''}${off(busy || disabled)}><span><span class="bundle-radio-label">${label(text)}</span>${hint ? `<span class="git-hint">${label(hint)}</span>` : ''}</span></label>`;
/** Catalog, personal schema (Yes/No) and schema, read from Catalog: where the tables of the ETL pipeline are located. */
function pipelineTargetFields(o, values, input, prefix) {
  const busy = !!o.busy, personal = values.personalSchema !== false;
  const list = (items, loading, failed, name, chosen, focus, text) => items === 'loading' ? `<p class="git-hint" role="status">${spinner()}${label(loading)}</p>`
    : !Array.isArray(items) ? (failed ? `<p class="form-error" role="alert">${esc(failed)}</p>` : '')
    : `<label class="form-field">${label(text)}<select name="${name}" data-in="${input}" data-focus="${prefix}-${name}"${off(busy)}><option value="">${label('bundle.pipeline.choose')}</option>${items.map(n => `<option value="${esc(n)}"${n === chosen ? ' selected' : ''}>${esc(n)}</option>`).join('')}</select></label>`;
  return list(o.catalogs, 'bundle.pipeline.loadingCatalogs', o.catalogsError, 'catalog', values.catalog, prefix, 'bundle.pipeline.catalog')
    + (Array.isArray(o.catalogs) && !o.catalogs.length ? `<p class="git-empty" role="status">${label('bundle.pipeline.noCatalogs')}</p>` : '')
    + `<fieldset class="bundle-updates"><legend class="bundle-radio-label">${label('bundle.pipeline.personalSchema')}</legend>${radio('personalSchema', 'yes', personal, 'bundle.pipeline.yes', input, busy, 'bundle.pipeline.yesHint')}${radio('personalSchema', 'no', !personal, 'bundle.pipeline.no', input, busy, 'bundle.pipeline.noHint')}</fieldset>`
    + (personal ? '' : values.catalog ? list(o.schemas, 'bundle.pipeline.loadingSchemas', o.schemasError, 'schema', values.schema, prefix, 'bundle.pipeline.schema') : '');
}
const languageFields = (values, input, busy) => `<fieldset class="bundle-updates"><legend class="bundle-radio-label">${label('bundle.pipeline.language')}</legend>${PIPELINE_LANGUAGES.map(l => radio('language', l, (values.language || 'sql') === l, 'bundle.pipeline.' + l, input, busy)).join('')}</fieldset>`;
/** The Next step of Create a bundle: the options of the model (the ones of the reference that Datacube has; the others appear disconnected, with the reason). */
function templateOptionsForm(o, template) {
  const busy = !!o.busy, v = o.draft.options || {}, input = 'bundleCreateOption';
  let fields;
  if (template === 'lakeflow-pipelines') fields = pipelineTargetFields(o, v, input, 'bundle-create') + languageFields(v, input, busy);
  else fields = check('notebook', v.notebook !== false, 'bundle.options.notebook', input, busy)
    + check('pipeline', v.pipeline === true, 'bundle.options.pipeline', input, busy)
    + (v.pipeline ? pipelineTargetFields(o, v, input, 'bundle-create') : '')
    + check('package', false, 'bundle.options.package', input, busy, 'bundle.options.packageHint', true)
    + check('serverless', true, 'bundle.options.serverless', input, busy, 'bundle.options.serverlessHint', true);
  return `<form class="git-form" data-submit="bundleCreateSubmit" novalidate><p class="git-hint">${esc(t('bundle.create.optionsText', {template: t('bundle.template.' + template)}))}</p>${fields}${error(o)}`
    + `<footer><button type="button" class="btn" data-a="bundleCreateBack"${off(busy)}>${label('bundle.create.back')}</button><button type="submit" class="btn primary"${off(busy)}>${busy ? `${spinner()}${label('bundle.create.creating')}` : label('bundle.create.submit')}</button></footer></form>`;
}

const STATE = {create: 'bundle.resource.create', update: 'bundle.resource.update', unchanged: 'bundle.resource.unchanged', delete: 'bundle.resource.delete'};
function resources(o, plan) {
  if (!plan.resources.length) return `<p class="git-empty" role="status">${label('bundle.resources.empty')}</p>`;
  return `<ul class="git-changes bundle-resources">${plan.resources.map(r => {
    const id = deployedId(r), pipeline = r.kind === 'pipeline';
    const name = id ? `<a class="bundle-resource-name" href="${resourceHref(r)}" data-a="bundleClose" title="${esc(r.name)}">${esc(r.name)}</a>` : `<span class="bundle-resource-name" title="${esc(r.name)}">${esc(r.name)}</span>`;
    // Edit: abre o arquivo YAML que define o recurso (datacube.yml ou o arquivo de include), como o lápis do painel da referência.
    const editText = esc(t('bundle.resources.edit', {file: r.file || ''}));
    const edit = r.fileId && r.action !== 'delete' ? `<a class="icon-btn" href="${fileHref(r.fileId)}" data-a="bundleClose" aria-label="${editText}" title="${editText}">${PENCIL_ICON}</a>` : '';
    // Run: o job roda; o pipeline ETL começa uma atualização (Start), como o Run do painel da referência.
    const runText = esc(t(pipeline ? 'bundle.resources.runPipeline' : 'bundle.resources.run', {name: r.name}));
    const run = id && r.kind !== 'dashboard' && r.action !== 'delete' ? `<button type="button" class="icon-btn" data-a="bundleRun" data-id="${esc(id)}" data-kind="${pipeline ? 'pipeline' : 'job'}" aria-label="${runText}" title="${runText}"${off(o.busy || o.running === id)}>${o.running === id ? spinner() : ic('play')}</button>` : '';
    return `<li><span class="bundle-kind">${resourceLabel(r)}</span>${name}<code class="bundle-key">${esc(r.key)}</code><span class="bundle-state bundle-state-${esc(r.action)}">${label(STATE[r.action] || 'bundle.resource.create')}</span>${edit}${run}</li>`;
  }).join('')}</ul>`;
}
// Bundle resources Add Menu. As in the reference with the ETL pipeline editor, New ETL pipeline appears in place of New pipeline
// definition. Dashboards enter through YAML and the exported file.
const ADD_ITEMS = [['bundle.add.newJob', 'bundleAddJobOpen'], ['bundle.add.newEtl', 'bundleAddEtlOpen'], ['bundle.add.newDashboard'], null, ['bundle.add.existingJob', 'bundleAddExistingOpen'], ['bundle.add.existingPipeline', 'bundleAddExistingPipelineOpen'], ['bundle.add.existingDashboard']];
function addMenu(o) {
  const items = ADD_ITEMS.map(item => item === null ? '<hr role="separator">'
    : item[1] ? `<button type="button" class="menu-item" role="menuitem" data-a="${item[1]}">${label(item[0])}</button>`
    : `<button type="button" class="menu-item" role="menuitem" disabled aria-disabled="true" title="${label('bundle.add.unavailable')}">${label(item[0])}</button>`).join('');
  return `<div class="git-kebab bundle-add"><button type="button" class="btn" data-a="bundleAddMenu" aria-haspopup="menu" aria-expanded="${!!o.addMenu}"${off(o.busy)}>${label('bundle.add')}</button>${o.addMenu ? `<div class="git-kebab-menu bundle-add-menu" role="menu">${items}</div>` : ''}</div>`;
}
// Lines of the Project output window (in panel state): time, text and level; save the last 200.
const MAX_LINES = 200;
export function writeOutput(o, text, level = 'info') { o.output = [...(Array.isArray(o.output) ? o.output : []), {at: new Date().toISOString(), text, level}].slice(-MAX_LINES); }
const RESULT = {create: 'bundle.output.created', update: 'bundle.output.updated', unchanged: 'bundle.output.unchanged', delete: 'bundle.output.deleted'};
/** The lines of a Deploy or Destroy: every job and pipeline with what happened to it, and the end ("Deployment complete!", "Destroy complete!"). */
export function outputOf(o, result) {
  for (const r of result.resources) writeOutput(o, t((RESULT[r.action] || RESULT.create) + resourceSuffix(r.kind), {name: r.name, key: r.key}));
  writeOutput(o, t(result.operation === 'destroy' ? 'bundle.output.destroyed' : 'bundle.output.deployed', {target: result.target}));
}
/** After a Deploy, what's on the target is what YAML says: jobs get like Deployed and deleted are off the list. */
export const deployedPlan = plan => ({...plan, validateOnly: false, resources: plan.resources.filter(r => r.action !== 'delete').map(r => ({...r, action: 'unchanged'}))});

/** Project output window: what Validate, Deploy, Destroy and Add did in this panel session, line by line, like CLI output. */
export function projectOutput(lines) {
  if (!Array.isArray(lines) || !lines.length) return '';
  return `<section class="bundle-output" aria-labelledby="bundle-output-title"><h3 class="git-section-title" id="bundle-output-title">${label('bundle.output.title')}</h3>`
    + `<div class="bundle-log" role="log" aria-live="polite">${lines.map(line => `<div class="bundle-log-line${line.level === 'error' ? ' bundle-log-error' : ''}"><time datetime="${esc(line.at)}">${esc(formatDate(line.at, {timeStyle: 'medium'}))}</time><span>${esc(line.text)}</span></div>`).join('')}</div></section>`;
}
function targetPicker(o, plan) {
  const options = plan.targets.map(name => `<option value="${esc(name)}"${name === plan.target ? ' selected' : ''}>${esc(name)}</option>`).join('');
  return `<label class="git-branch bundle-target">${label('bundle.target')}<select data-in="bundleTarget" aria-label="${label('bundle.target')}"${off(o.busy)}>${options}</select></label>`;
}
/** Jobs and ETL pipelines that this target has implanted (what Destroy erases). */
export const deployedResources = plan => (plan?.resources || []).filter(r => deployedId(r) && r.action !== 'create');
function mainView(o) {
  const plan = o.plan, busy = !!o.busy, mode = t(plan.mode === 'production' ? 'bundle.mode.production' : 'bundle.mode.development');
  const deployed = plan.deployedAt && Number.isFinite(Date.parse(plan.deployedAt)) ? `<p class="git-hint" role="status">${esc(t('bundle.deployedAt', {target: plan.target, date: formatDate(plan.deployedAt, {dateStyle: 'medium', timeStyle: 'short'})}))}</p>` : '';
  const runAs = plan.runAs?.name ? `<p class="git-hint">${esc(t('bundle.runAs', {name: plan.runAs.name}))}</p>` : '';
  const pending = plan.resources.filter(r => r.action !== 'unchanged').length, nothing = !deployedResources(plan).length;
  const destroyTitle = nothing ? ` title="${esc(t('bundle.destroy.nothing', {target: plan.target}))}"` : '';
  return `<div class="git-body"><div class="git-toolbar">${targetPicker(o, plan)}<span class="bundle-mode">${esc(mode)}</span><span class="spacer"></span>${o.fileHref ? `<a class="btn" href="${esc(o.fileHref)}" data-a="bundleClose">${label('bundle.openFile')}</a>` : ''}</div>`
    + `<p class="git-hint">${label(plan.mode === 'production' ? 'bundle.mode.productionHint' : 'bundle.mode.developmentHint')}</p>${runAs}${deployed}`
    + `<div class="bundle-section-head"><h3 class="git-section-title">${label('bundle.resources.title')}</h3>${addMenu(o)}</div>${resources(o, plan)}`
    + `<p class="git-hint">${esc(pending ? t('bundle.pending', {count: pending}) : t('bundle.upToDate'))}</p>${error(o)}${projectOutput(o.output)}`
    + `<footer class="git-actions">${busy ? `<span class="git-working" role="status">${spinner()}${label('bundle.working')}</span>` : ''}<button type="button" class="btn" data-a="bundleClose"${off(busy)}>${label('bundle.close')}</button>`
    + `<button type="button" class="btn" data-a="bundleDestroyOpen"${off(busy || nothing)}${destroyTitle}>${label('bundle.destroy')}</button>`
    + `<button type="button" class="btn" data-a="bundleValidate"${off(busy)}>${label('bundle.validate')}</button><button type="button" class="btn primary" data-a="bundleDeployOpen"${off(busy)}>${label('bundle.deploy')}</button></footer></div>`;
}
function confirmView(o) {
  const plan = o.plan, busy = !!o.busy;
  // As the "Deploy to <alvo>" reference: how many jobs and how many pipelines ETL creates, updates, erases or leaves it as they are.
  const counts = ['job', 'pipeline', 'dashboard'].flatMap(kind => ['create', 'update', 'delete', 'unchanged'].map(action => [action + resourceSuffix(kind), plan.resources.filter(r => (r.kind || 'job') === kind && r.action === action).length])).filter(([, n]) => n);
  return `<div class="git-body"><h3 class="git-section-title">${esc(t('bundle.confirm.title', {target: plan.target}))}</h3>`
    + `<p class="git-hint">${esc(t('bundle.confirm.text', {name: plan.name, target: plan.target}))}</p>`
    + `<ul class="bundle-summary">${counts.length ? counts.map(([action, n]) => `<li>${esc(t('bundle.confirm.' + action, {count: n}))}</li>`).join('') : `<li>${label('bundle.confirm.nothing')}</li>`}</ul>`
    + (plan.shared ? `<p class="git-hint">${esc(t('bundle.confirm.shared', {target: plan.target}))}</p>` : '')
    + `<p class="git-notice" role="note">${label('bundle.confirm.warning')}</p>${error(o)}`
    + `<footer class="git-actions"><button type="button" class="btn" data-a="bundleBack"${off(busy)}>${label('bundle.cancel')}</button><button type="button" class="btn primary" data-a="bundleDeploy" data-focus="bundle-deploy"${off(busy)}>${busy ? spinner() : ''}${label('bundle.deploy')}</button></footer></div>`;
}
function destroyView(o) {
  const plan = o.plan, busy = !!o.busy, items = deployedResources(plan);
  return `<div class="git-body"><h3 class="git-section-title">${esc(t('bundle.destroy.title', {target: plan.target}))}</h3>`
    + `<p class="git-hint">${esc(t(plan.shared ? 'bundle.destroy.sharedText' : 'bundle.destroy.text', {target: plan.target, count: items.length}))}</p>`
    + `<ul class="bundle-summary">${items.map(r => `<li><span class="bundle-kind">${resourceLabel(r)}</span>${esc(r.name)}</li>`).join('')}</ul>`
    + `<p class="git-hint">${label('bundle.destroy.files')}</p>${error(o)}`
    + `<footer class="git-actions"><button type="button" class="btn" data-a="bundleBack"${off(busy)}>${label('bundle.cancel')}</button><button type="button" class="btn danger" data-a="bundleDestroy" data-focus="bundle-destroy"${off(busy)}>${busy ? spinner() : ''}${label('bundle.destroy')}</button></footer></div>`;
}
/** Add › New job definition: the "Create job definition" reference dialogue (Job name, Create). */
function addJobView(o) {
  const busy = !!o.busy, d = o.draft || {};
  return `<form class="git-body git-form" data-submit="bundleAddJobSubmit" novalidate><h3 class="git-section-title">${label('bundle.addJob.title')}</h3>`
    + `<label class="form-field">${label('bundle.addJob.name')}<input name="jobName" data-in="bundleDraft" data-focus="bundle-job-name" value="${esc(d.jobName || '')}" required maxlength="4096" autocomplete="off"${off(busy)}></label>`
    + `<p class="git-hint">${label('bundle.addJob.hint')}</p>${error(o)}`
    + `<footer class="git-actions"><button type="button" class="btn" data-a="bundleBack"${off(busy)}>${label('bundle.cancel')}</button><button type="submit" class="btn primary"${off(busy)}>${busy ? spinner() : ''}${label('bundle.addJob.submit')}</button></footer></form>`;
}
/** Add › New ETL pipeline, as in the reference: Name, Use personal schema, catalog and standard schema and code language; Add and deploy. */
function addEtlView(o) {
  const busy = !!o.busy, d = o.draft || {}, personal = d.personalSchema !== false;
  const ready = d.catalog && (personal || d.schema);
  return `<form class="git-body git-form" data-submit="bundleAddEtlSubmit" novalidate><h3 class="git-section-title">${label('bundle.addEtl.title')}</h3>`
    + `<label class="form-field">${label('bundle.addEtl.name')}<input name="pipelineName" data-in="bundleDraft" data-focus="bundle-etl-name" value="${esc(d.pipelineName || '')}" required maxlength="200" autocomplete="off"${off(busy)}></label>`
    + pipelineTargetFields(o, d, 'bundleDraft', 'bundle-etl') + languageFields(d, 'bundleDraft', busy)
    + `<p class="git-hint">${label('bundle.addEtl.hint')}</p>${error(o)}`
    + `<footer class="git-actions"><button type="button" class="btn" data-a="bundleBack"${off(busy)}>${label('bundle.cancel')}</button><button type="submit" class="btn primary"${off(busy || !ready)}>${busy ? spinner() : ''}${label('bundle.addEtl.submit')}</button></footer></form>`;
}
/** Add › Add existing job or Add existing pipeline: the feature, and in which deployments it becomes updated (Update on production/development deploys, Don't update). */
function addExistingView(o) {
  const busy = !!o.busy, d = o.draft || {}, update = BUNDLE_UPDATES.includes(d.update) ? d.update : 'production';
  const pipeline = o.view === 'addExistingPipeline', k = pipeline ? 'bundle.addExistingPipeline.' : 'bundle.addExisting.', field = pipeline ? 'pipelineId' : 'jobId';
  const items = Array.isArray(o.jobs) ? o.jobs : null;
  const picker = o.jobs === 'loading' ? `<p class="git-hint" role="status">${spinner()}${label(k + 'loading')}</p>`
    : !items ? `<p class="form-error" role="alert">${esc(o.jobsError || t('bundle.error.failed'))}</p>`
    : !items.length ? `<p class="git-empty" role="status">${label(k + 'empty')}</p>`
    : `<label class="form-field">${label(k + 'item')}<select name="${field}" data-in="bundleDraft" data-focus="bundle-existing-job"${off(busy)}><option value="">${label(k + 'choose')}</option>${items.map(item => `<option value="${esc(item.id)}"${item.id === d[field] ? ' selected' : ''}>${esc(item.name)}</option>`).join('')}</select></label>`;
  const modes = BUNDLE_UPDATES.map(mode => `<label class="bundle-radio"><input type="radio" name="update" value="${mode}" data-in="bundleDraft"${mode === update ? ' checked' : ''}${off(busy)}><span><span class="bundle-radio-label">${label('bundle.addExisting.' + mode)}</span><span class="git-hint">${label(k + mode + phrase('Hint'))}</span></span></label>`).join('');
  return `<form class="git-body git-form" data-submit="bundleAddExistingSubmit" novalidate><h3 class="git-section-title">${label(k + 'title')}</h3>${picker}`
    + `<fieldset class="bundle-updates"><legend class="sr-only">${label(k + 'updates')}</legend>${modes}</fieldset>${error(o)}`
    + `<footer class="git-actions"><button type="button" class="btn" data-a="bundleBack"${off(busy)}>${label('bundle.cancel')}</button><button type="submit" class="btn primary"${off(busy || !items?.length || !d[field])}>${busy ? spinner() : ''}${label(k + 'submit')}</button></footer></form>`;
}
const VIEWS = {confirm: confirmView, destroy: destroyView, addJob: addJobView, addEtl: addEtlView, addExisting: addExistingView, addExistingPipeline: addExistingView};
/** The Deployments panel of a bundle (datacube.yml paste), opened by Workspace Deployments button. */
export function bundleDialog(o) {
  const title = `${ROCKET_ICON}<span>${esc(o.plan?.name || o.title || '')}</span>`;
  if (o.status === 'loading') return frame('bundle-dialog-title', title, `<div class="git-body git-loading">${spinner('inline', t('bundle.loading'))}<span>${label('bundle.loading')}</span></div>`);
  if (o.status === 'error') return frame('bundle-dialog-title', title, `<div class="git-body">${error(o)}${projectOutput(o.output)}<footer class="git-actions">${o.fileHref ? `<a class="btn" href="${esc(o.fileHref)}" data-a="bundleClose">${label('bundle.openFile')}</a>` : ''}<button type="button" class="btn" data-a="bundleClose">${label('bundle.close')}</button><button type="button" class="btn primary" data-a="bundleValidate">${label('bundle.retry')}</button></footer></div>`);
  return frame('bundle-dialog-title', title, (VIEWS[o.view] || mainView)(o), 'git-main');
}
