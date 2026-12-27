// Status and stock of bundles (DAT-248, WSP-02). Create › Bundle asks the server for the folder with the template files (with Next step options)
// and deploys the default target; the Deployments panel validates the target (POST /v1/bundles/{id}/deploy with validateOnly: nothing recorded),
// confirms ("Deploy to <alvo>") and deploys with If-Match of the validated root. Destroy erases the jobs and pipelines
// ETL implanted in the target; Bundle resources › Add saves the YAML of a new job (New job definition), from a new ETL pipeline (New ETL pipeline,
// which follows for Deploy) or an existing job or pipeline (Add existing). Each operation writes in the Project output window what
// the server responded. Run of an deployed job is the actual job execution route; of a ETL pipeline, the update (Start) of it.
import {S} from '../core/store.js';
import {renderOverlay} from '../shell/render.js';
import {focus} from '../core/utils.js';
import {t} from '../core/i18n.js';
import {toast} from '../ui/toast.js';
import {openOverlay, closeOverlay} from '../overlays/layer.js';
import {bundleApi, bundleError, bundleName, bundleFileOf, resourceBody, templateOptionsBody, BUNDLE_TEMPLATES, BUNDLE_UPDATES, PIPELINE_LANGUAGES, TEMPLATE_OPTIONS} from '../services/bundle-api.js';
import {deployedResources, deployedPlan, outputOf, writeOutput} from '../components/bundles.js';
import {jobsApi} from '../services/jobs-api.js';
import {catalogApi} from '../services/catalog-api.js';
import {declarativePipelines} from '../services/declarative-pipelines.js';

const overlay = type => S.ui.overlay?.type === type ? S.ui.overlay : null;
const dialog = () => overlay('bundleDialog');
async function refreshWorkspace(folderId) {
  if (S.ui.route !== 'workspace') return;
  const {loadWorkspace} = await import('./workspace.js');
  if (folderId && S.ui.workspace?.real) S.ui.workspace.children[folderId] = undefined;
  await loadWorkspace({refresh: true});
}

// ——— Create › Bundle ———
export function openBundleCreate(el, parent) {
  closeOverlay(); openOverlay('bundleCreate', el);
  Object.assign(S.ui.overlay, {parent, draft: {name: '', template: BUNDLE_TEMPLATES[0], options: {}}, step: 'main', catalogs: null, catalogsError: null, schemas: null, schemasError: null, busy: false, error: null});
  renderOverlay(); focus('[data-focus="bundle-name"]');
}

// —— Catalogues and schemas of the pipeline ETL (New ETL pipeline and Next step of the models), read from Catalog ——
async function loadCatalogs(o, isOpen) {
  if (Array.isArray(o.catalogs) || o.catalogs === 'loading') return;
  o.catalogs = 'loading'; o.catalogsError = null; renderOverlay();
  try { const items = (await catalogApi.listCatalogs()).map(c => c.name).sort(); if (!isOpen()) return; o.catalogs = items; }
  catch (error) { if (!isOpen()) return; Object.assign(o, {catalogs: null, catalogsError: bundleError(error)}); }
  renderOverlay();
}
async function loadSchemas(o, catalog, isOpen) {
  o.schemas = catalog ? 'loading' : null; o.schemasError = null; renderOverlay();
  if (!catalog) return;
  try { const items = (await catalogApi.listSchemas(catalog)).map(c => c.name).sort(); if (!isOpen() || o.schemasFor !== catalog) return; o.schemas = items; }
  catch (error) { if (!isOpen() || o.schemasFor !== catalog) return; Object.assign(o, {schemas: null, schemasError: bundleError(error)}); }
  renderOverlay();
}
/** A field of the ETL pipeline: catalog changes the schema list; personalSchema is Yes/No; language, SQL or Python. */
function pipelineField(o, values, el, isOpen) {
  if (el.name === 'personalSchema') { values.personalSchema = el.value !== 'no'; if (!values.personalSchema) values.schema = ''; renderOverlay(); return; }
  if (el.name === 'language') { if (PIPELINE_LANGUAGES.includes(el.value)) values.language = el.value; renderOverlay(); return; }
  values[el.name] = el.value;
  if (el.name === 'catalog') { values.schema = ''; o.schemasFor = el.value; return loadSchemas(o, el.value, isOpen); }
  renderOverlay();
}

// ——— Deployments ———
async function validate(o, target, {quiet = false} = {}) {
  Object.assign(o, {busy: true, error: null, addMenu: false}); renderOverlay();
  const name = o.plan?.name || o.title, shown = target || o.plan?.target;
  if (!quiet) writeOutput(o, shown ? t('bundle.output.validating', {name, target: shown}) : t('bundle.output.validatingDefault', {name}));
  try {
    const plan = await bundleApi.validate(o.folderId, target);
    if (dialog() !== o) return;
    Object.assign(o, {status: 'ready', plan, busy: false, view: 'main'});
    if (!quiet) writeOutput(o, t('bundle.output.validated', {count: plan.resources.length, target: plan.target}));
  } catch (error) {
    if (dialog() !== o) return;
    const message = bundleError(error);
    writeOutput(o, t('bundle.output.error', {message}), 'error');
    // No plane yet: error (line or key of datacube.yml) occupies the panel; with plane, appears below it.
    Object.assign(o, o.plan ? {busy: false, error: message} : {status: 'error', busy: false, error: message});
  }
  renderOverlay();
}
/** Opens the Deployments panel of a datacube.yml folder (validates the default target to list targets and features). */
export function openBundleDialog(el, {folderId, title = '', fileHref = null} = {}) {
  closeOverlay(); openOverlay('bundleDialog', el);
  Object.assign(S.ui.overlay, {folderId, title, fileHref, status: 'loading', plan: null, view: 'main', busy: false, running: null, error: null, addMenu: false, draft: {}, jobs: null, jobsError: null, output: []});
  renderOverlay();
  return validate(S.ui.overlay);
}
const ready = () => { const o = dialog(); return o?.plan && !o.busy ? o : null; };
async function loadJobs(o, kind = 'job') {
  o.jobs = 'loading'; renderOverlay();
  try {
    // The jobs and pipelines that this target has already implemented do not enter: they are already bundle resources.
    const mine = new Set(o.plan.resources.map(r => kind === 'pipeline' ? r.pipelineId : r.jobId).filter(Boolean));
    const found = kind === 'pipeline' ? (await declarativePipelines.list()).map(p => ({id: p.id, name: p.definition?.name || p.id})) : await jobsApi.list();
    const jobs = found.filter(job => !mine.has(job.id)).sort((a, b) => String(a.name).localeCompare(String(b.name)));
    if (dialog() !== o) return;
    Object.assign(o, {jobs, jobsError: null});
  } catch (error) {
    if (dialog() !== o) return;
    Object.assign(o, {jobs: null, jobsError: bundleError(error)});
  }
  renderOverlay(); focus('[data-focus="bundle-existing-job"]');
}
async function addResource(o, input, {deploy = false} = {}) {
  Object.assign(o, {busy: true, error: null}); renderOverlay();
  const before = o.plan.fileRevision;
  try {
    const added = await bundleApi.addResource(o.folderId, input, o.plan.rootEtag);
    if (dialog() !== o) return;
    writeOutput(o, t('bundle.output.added', {file: added.resource.file || added.file.name, name: added.resource.name}));
    if (added.bundleFile.revision !== before) writeOutput(o, t('bundle.output.include'));
    if (added.bound.length) writeOutput(o, t(added.resource.kind === 'pipeline' ? 'bundle.output.boundPipeline' : 'bundle.output.bound', {key: added.resource.key, targets: added.bound.join(', ')}));
    Object.assign(o, {busy: false, view: 'main', draft: {}});
    toast(t('bundle.added', {name: added.resource.name}));
    refreshWorkspace(o.folderId).catch(() => {});
    // The plan changes (new resource; new revision of datacube.yml when included in): validates the same target again.
    // Add and deploy (New ETL pipeline): goes for confirmation "Deploy to < target>", as in the reference.
    await validate(o, o.plan.target, {quiet: true});
    if (deploy && dialog() === o && o.plan && !o.error) { o.view = 'confirm'; renderOverlay(); focus('[data-focus="bundle-deploy"]'); }
    return;
  } catch (error) {
    if (dialog() !== o) return;
    const message = bundleError(error);
    writeOutput(o, t('bundle.output.error', {message}), 'error');
    Object.assign(o, {busy: false, error: message});
    renderOverlay();
  }
}

export const BNA = {
  bundleCreateBack() { const o = overlay('bundleCreate'); if (!o || o.busy) return; Object.assign(o, {step: 'main', error: null}); renderOverlay(); focus('[data-focus="bundle-name"]'); },
  bundleClose() { const o = S.ui.overlay; if (o?.busy) return; closeOverlay(); renderOverlay(); },
  async bundleOpen(el) {
    const u = S.ui.workspace, row = u?.rows?.get(el.dataset.id), file = bundleFileOf(u?.items);
    const {hashOf} = await import('./workspace.js');
    return openBundleDialog(el, {folderId: el.dataset.id, title: row?.name || '', fileHref: file ? hashOf(file) : null});
  },
  bundleValidate() { const o = dialog(); if (!o || o.busy) return; if (o.status === 'error') Object.assign(o, {status: 'loading', error: null}); return validate(o, o.plan?.target); },
  bundleDeployOpen() {
    const o = ready(); if (!o) return;
    // As in the reference, Deploy validates before: the plan shown in the confirmation is that of this revision of datacube.yml.
    return validate(o, o.plan.target).then(() => { if (dialog() !== o || !o.plan || o.error) return; Object.assign(o, {view: 'confirm'}); renderOverlay(); focus('[data-focus="bundle-deploy"]'); });
  },
  bundleBack() { const o = dialog(); if (!o || o.busy) return; Object.assign(o, {view: 'main', error: null, draft: {}}); renderOverlay(); },
  async bundleDeploy() {
    const o = ready(); if (!o) return;
    const {target, rootEtag, name} = o.plan;
    Object.assign(o, {busy: true, error: null}); writeOutput(o, t('bundle.output.deploying', {name, target})); renderOverlay();
    try {
      const result = await bundleApi.deploy(o.folderId, target, rootEtag);
      if (dialog() !== o) return;
      outputOf(o, result);
      Object.assign(o, {plan: {...deployedPlan(result), rootEtag}, busy: false, view: 'main'});
      toast(t('bundle.deployed', {target}));
    } catch (error) {
      if (dialog() !== o) return;
      const message = bundleError(error);
      writeOutput(o, t('bundle.output.error', {message}), 'error');
      // 409: datacube.yml changed after Validate; back to the panel to re-validate (Deploy never deploys an unseen YAML).
      Object.assign(o, {busy: false, error: message, view: error?.status === 409 ? 'main' : o.view});
    }
    renderOverlay();
  },
  // Destroy: Confirms with the list of jobs deployed to the target and deletes all (bundle destroy). The bundle files stay.
  bundleDestroyOpen() { const o = ready(); if (!o || !deployedResources(o.plan).length) return; Object.assign(o, {view: 'destroy', error: null, addMenu: false}); renderOverlay(); focus('[data-focus="bundle-destroy"]'); },
  async bundleDestroy() {
    const o = ready(); if (!o) return;
    const {target, rootEtag, name} = o.plan;
    Object.assign(o, {busy: true, error: null}); writeOutput(o, t('bundle.output.destroying', {name, target})); renderOverlay();
    try {
      const result = await bundleApi.destroy(o.folderId, target, rootEtag);
      if (dialog() !== o) return;
      outputOf(o, result);
      Object.assign(o, {busy: false, view: 'main'});
      toast(t('bundle.destroyedToast', {target}));
      return validate(o, target, {quiet: true});
    } catch (error) {
      if (dialog() !== o) return;
      const message = bundleError(error);
      writeOutput(o, t('bundle.output.error', {message}), 'error');
      Object.assign(o, {busy: false, error: message, view: error?.status === 409 ? 'main' : o.view});
      renderOverlay();
    }
  },
  // Add menu from Bundle resources.
  bundleAddMenu() { const o = ready(); if (!o) return; o.addMenu = !o.addMenu; renderOverlay(); if (o.addMenu) focus('.bundle-add-menu .menu-item:not([disabled])'); },
  bundleAddJobOpen() { const o = ready(); if (!o) return; Object.assign(o, {view: 'addJob', addMenu: false, error: null, draft: {jobName: ''}}); renderOverlay(); focus('[data-focus="bundle-job-name"]'); },
  bundleAddExistingOpen() { const o = ready(); if (!o) return; Object.assign(o, {view: 'addExisting', addMenu: false, error: null, draft: {jobId: '', update: 'production'}}); return loadJobs(o); },
  bundleAddExistingPipelineOpen() { const o = ready(); if (!o) return; Object.assign(o, {view: 'addExistingPipeline', addMenu: false, error: null, draft: {pipelineId: '', update: 'production'}}); return loadJobs(o, 'pipeline'); },
  bundleAddEtlOpen() {
    const o = ready(); if (!o) return;
    Object.assign(o, {view: 'addEtl', addMenu: false, error: null, draft: {pipelineName: '', catalog: '', personalSchema: true, schema: '', language: 'sql'}, schemas: null, schemasFor: null});
    renderOverlay(); focus('[data-focus="bundle-etl-name"]');
    return loadCatalogs(o, () => dialog() === o);
  },
  async bundleRun(el) {
    const o = dialog(), id = el.dataset.id; if (!o || o.busy || o.running || !id) return;
    o.running = id; renderOverlay();
    try {
      let name;
      // Pipeline ETL: Starts an update (Start), with the revision read now; job: runs by the actual run route.
      if (el.dataset.kind === 'pipeline') { const {pipeline, etag} = await declarativePipelines.get(id); await declarativePipelines.start(id, false, etag); name = pipeline?.definition?.name || id; toast(t('bundle.updateStarted', {name})); writeOutput(o, t('bundle.updateStarted', {name})); }
      else { const job = await jobsApi.get(id); await jobsApi.run(job); name = job.name || id; toast(t('bundle.runStarted', {name})); writeOutput(o, t('bundle.runStarted', {name})); }
    }
    catch (error) { const message = bundleError(error); toast(message, true); writeOutput(o, t('bundle.output.error', {message}), 'error'); }
    if (dialog() === o) { o.running = null; renderOverlay(); }
  },
};

export const BNI = {
  bundleCreateDraft(el) { const o = overlay('bundleCreate'); if (!o || o.busy) return; o.draft[el.name] = el.value; if (el.name === 'template') { o.draft.options = {}; renderOverlay(); } },
  // Next Step: notebook and example pipeline (Default Python), catalog, personal schema or schema, and language (Data Flows pipelines).
  bundleCreateOption(el) {
    const o = overlay('bundleCreate'); if (!o || o.busy || o.step !== 'options') return;
    const options = o.draft.options || (o.draft.options = {}), isOpen = () => overlay('bundleCreate') === o;
    if (el.name === 'notebook' || el.name === 'pipeline') { options[el.name] = el.checked; renderOverlay(); if (el.name === 'pipeline' && el.checked) loadCatalogs(o, isOpen); return; }
    if (['catalog', 'schema', 'personalSchema', 'language'].includes(el.name)) return pipelineField(o, options, el, isOpen);
  },
  bundleTarget(el) { const o = ready(); if (!o || el.value === o.plan.target) return; return validate(o, el.value); },
  bundleDraft(el) {
    const o = dialog(); if (!o || o.busy || !['jobName', 'jobId', 'pipelineId', 'update', 'pipelineName', 'catalog', 'schema', 'personalSchema', 'language'].includes(el.name)) return;
    if (el.name === 'update' && !BUNDLE_UPDATES.includes(el.value)) return;
    if (['catalog', 'schema', 'personalSchema', 'language'].includes(el.name)) { o.draft = {...o.draft}; return pipelineField(o, o.draft, el, () => dialog() === o); }
    o.draft = {...o.draft, [el.name]: el.value};
    // Names typed do not redesign the screen (the cursor stays where it is); choices, yes.
    if (el.name !== 'jobName' && el.name !== 'pipelineName') renderOverlay();
  },
};

export const BNS = {
  // Next: the model has options (reference template options); the name is checked before.
  bundleCreateNext() {
    const o = overlay('bundleCreate'); if (!o || o.busy || !TEMPLATE_OPTIONS[o.draft.template]) return;
    try { bundleName(o.draft.name); } catch (error) { o.error = error.message; renderOverlay(); focus('[data-focus="bundle-name"]'); return; }
    Object.assign(o, {step: 'options', error: null}); renderOverlay();
    if (o.draft.template === 'lakeflow-pipelines' || o.draft.options?.pipeline) return loadCatalogs(o, () => overlay('bundleCreate') === o);
  },
  async bundleCreateSubmit() {
    const o = overlay('bundleCreate'); if (!o || o.busy) return;
    try { bundleName(o.draft.name); } catch (error) { o.error = error.message; o.step = 'main'; renderOverlay(); focus('[data-focus="bundle-name"]'); return; }
    const withOptions = TEMPLATE_OPTIONS[o.draft.template];
    if (withOptions && o.step !== 'options') return BNS.bundleCreateNext();
    try { if (withOptions) templateOptionsBody(o.draft.template, o.draft.options); } catch (error) { o.error = error.message; renderOverlay(); return; }
    Object.assign(o, {busy: true, error: null}); renderOverlay();
    let created;
    try { created = await bundleApi.create({name: o.draft.name, parent: o.parent, template: o.draft.template, ...(withOptions ? {options: o.draft.options || {}} : {})}); }
    catch (error) { if (overlay('bundleCreate') === o) { Object.assign(o, {busy: false, error: bundleError(error)}); renderOverlay(); } return; }
    const folderId = created.folder.ref.id;
    // Create and deploy: the standard target of the model is implanted soon after it is created (the job of the model, when there is, is created in it).
    try {
      const rootEtag = `"${created.file.ref.id}/${created.file.revision}"`;
      await bundleApi.deploy(folderId, undefined, rootEtag);
      toast(t('bundle.create.done'));
    }
    catch (error) { toast(t('bundle.create.notDeployed', {reason: bundleError(error)}), true); }
    if (overlay('bundleCreate') === o) closeOverlay();
    renderOverlay();
    if (S.ui.route === 'workspace') { await refreshWorkspace(o.parent.id); location.hash = '#/workspace?folder=' + encodeURIComponent(folderId); }
  },
  bundleAddJobSubmit() {
    const o = ready(); if (!o || o.view !== 'addJob') return;
    let input;
    try { input = resourceBody({name: o.draft?.jobName}); } catch (error) { o.error = error.message; renderOverlay(); focus('[data-focus="bundle-job-name"]'); return; }
    return addResource(o, {name: input.name});
  },
  bundleAddExistingSubmit() {
    const o = ready(); if (!o || !['addExisting', 'addExistingPipeline'].includes(o.view)) return;
    const update = o.draft?.update || 'production', input = o.view === 'addExistingPipeline' ? {pipelineId: o.draft?.pipelineId, update} : {jobId: o.draft?.jobId, update};
    try { resourceBody(input); } catch (error) { o.error = error.message; renderOverlay(); return; }
    return addResource(o, input);
  },
  // Add › New ETL pipeline: save the resource and example file and proceed to Deploy (Add and deploy).
  bundleAddEtlSubmit() {
    const o = ready(); if (!o || o.view !== 'addEtl') return;
    const d = o.draft || {}, input = {kind: 'pipeline', name: d.pipelineName, catalog: d.catalog, personalSchema: d.personalSchema !== false, schema: d.schema, language: d.language || 'sql'};
    try { resourceBody(input); } catch (error) { o.error = error.message; renderOverlay(); return; }
    return addResource(o, input, {deploy: true});
  },
};
