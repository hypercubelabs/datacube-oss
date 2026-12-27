// Bundles (the reference product Asset Bundles) through the real API (DAT-248, WSP-02; contract: BundleCreateRequest, BundleDeployRequest,
// BundleDestroyRequest, BundleResourceRequest, BundleDeployment). A bundle is a Workspace folder with datacube.yml.
// Create › Bundle asks the server for the folder and the files of the template in one call (POST /v1/bundles). The Deployments dialog
// validates the chosen target and uses the returned ETag to bind Deploy, Destroy and Add to that root file and revision. Every write keeps its Idempotency-Key while it is retried (change), so the server never applies it twice.
import {change, request, segment} from '../real/api.js';
import {t} from '../core/i18n.js';

export const BUNDLE_FILE = 'datacube.yml';
// Templates the server writes (platform/api/src/bundles/templates.ts): the empty bundle, Default Python (sample notebook and, with Next,
// a sample pipeline), a job that runs a SQL notebook and Data Flows pipelines (an ETL pipeline and the job that updates it).
export const BUNDLE_TEMPLATES = ['empty', 'default-python', 'default-sql', 'lakeflow-pipelines'];
// Templates with a Next step (template options, as in the reference product) and the options each one sends.
export const TEMPLATE_OPTIONS = {'default-python': ['notebook', 'pipeline', 'catalog', 'personalSchema', 'schema'], 'lakeflow-pipelines': ['catalog', 'personalSchema', 'schema', 'language']};
// Bundle resources › Add › Add existing job or pipeline: which deployments update the existing resource (as in the reference product).
export const BUNDLE_UPDATES = ['production', 'development', 'none'];
// Languages of the code files of an ETL pipeline (New ETL pipeline, Data Flows pipelines template).
export const PIPELINE_LANGUAGES = ['sql', 'python'];
const SQL_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,62}$/;
const fail = key => { throw new Error(t(key)); };

// Bundle names have only letters, numbers, dashes and underscores (as in the reference product).
export function bundleName(value) {
  const name = String(value ?? '').trim();
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(name)) fail('bundle.error.name');
  return name;
}
export function bundleTarget(value) {
  if (value === undefined || value === null || value === '') return undefined;
  const target = String(value);
  if (!/^[A-Za-z0-9_-]{1,100}$/.test(target)) fail('bundle.error.target');
  return target;
}
export const deployBody = ({target, validateOnly = false} = {}) => { const name = bundleTarget(target); return {...(name ? {target: name} : {}), ...(validateOnly ? {validateOnly: true} : {})}; };
/** Where an ETL pipeline writes: the catalog and the personal schema (your user name) or a schema. */
function pipelineTarget({catalog, personalSchema, schema}) {
  if (!SQL_NAME.test(String(catalog ?? ''))) fail('bundle.error.catalog');
  const personal = personalSchema !== false;
  if (!personal && !SQL_NAME.test(String(schema ?? ''))) fail('bundle.error.schema');
  return {catalog, personalSchema: personal, ...(personal ? {} : {schema})};
}
/** The options of the Next step of a template: only the ones that template has (the server refuses the others). */
export function templateOptionsBody(template, options = {}) {
  if (template === 'lakeflow-pipelines') {
    if (!PIPELINE_LANGUAGES.includes(options.language ?? 'sql')) fail('bundle.error.language');
    return {...pipelineTarget(options), language: options.language ?? 'sql'};
  }
  if (template === 'default-python') {
    const notebook = options.notebook !== false, pipeline = options.pipeline === true;
    return {notebook, pipeline, ...(pipeline ? pipelineTarget(options) : {})};
  }
  return null;
}
export function createBody({name, parentId, template = 'empty', options}) {
  if (!BUNDLE_TEMPLATES.includes(template)) fail('bundle.error.template');
  if (typeof parentId !== 'string' || !parentId) fail('bundle.error.failed');
  const chosen = TEMPLATE_OPTIONS[template] && options ? templateOptionsBody(template, options) : null;
  return {parentId, name: bundleName(name), template, ...(chosen ? {options: chosen} : {})};
}
export const destroyBody = target => { const name = bundleTarget(target); if (!name) fail('bundle.error.target'); return {target: name}; };
/**
 * New job definition ({name}), Add existing job ({jobId, update}), New ETL pipeline ({kind: 'pipeline', name, catalog, personalSchema,
 * schema, language}) or Add existing pipeline ({pipelineId, update}).
 */
export function resourceBody({kind, name, jobId, pipelineId, update, catalog, personalSchema, schema, language} = {}) {
  if (pipelineId !== undefined) {
    if (typeof pipelineId !== 'string' || !pipelineId) fail('bundle.error.pipeline');
    if (!BUNDLE_UPDATES.includes(update)) fail('bundle.error.update');
    return {kind: 'pipeline', pipelineId, update};
  }
  if (kind === 'pipeline') {
    const title = String(name ?? '').trim();
    if (!title || title.length > 200) fail('bundle.error.pipelineName');
    if (!PIPELINE_LANGUAGES.includes(language)) fail('bundle.error.language');
    return {kind: 'pipeline', name: title, ...pipelineTarget({catalog, personalSchema, schema}), language};
  }
  if (jobId !== undefined) {
    if (typeof jobId !== 'string' || !jobId) fail('bundle.error.job');
    if (!BUNDLE_UPDATES.includes(update)) fail('bundle.error.update');
    return {kind: 'job', jobId, update};
  }
  const title = String(name ?? '').trim();
  if (!title || title.length > 4096) fail('bundle.error.jobName');
  return {kind: 'job', name: title};
}
const revision = value => { if (!Number.isInteger(value) || value < 1) fail('bundle.error.changed'); return `"${value}"`; };
// The folder holds datacube.yml: the folder is a bundle and gets the Deployments button.
export const bundleFileOf = items => {
  const files = (Array.isArray(items) ? items : []).filter(row => row?.kind === 'file');
  return files.find(row => row.name === BUNDLE_FILE) ?? files.find(row => row.name === 'databricks.yml') ?? null;
};
// What the screen says when the server refused: the sentence of the server when there is one (it names the line or key of datacube.yml).
export function bundleError(error) {
  if (error?.serverMessage) return error.serverMessage;
  if (error?.status === 401) return t('bundle.error.session');
  if (error?.status === 403) return t('bundle.error.forbidden');
  if (error?.status === 404) return t('bundle.error.notFound');
  if (error?.status === 409) return t('bundle.error.changed');
  return error?.message || t('bundle.error.failed');
}

function rootTag(etag) {
  if (typeof etag !== 'string' || !/^"[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}\/[1-9][0-9]{0,8}"$/.test(etag)) fail('bundle.error.changed');
  return etag;
}

const path = (id, action) => `/v1/bundles/${segment(id)}/${action}`;
export const bundleApi = {
  /** Create › Bundle: the folder with datacube.yml and the files of the template, in one transaction on the server. */
  async create({name, parent, template = 'empty', options}) {
    return (await change('/v1/bundles', {body: createBody({name, parentId: parent?.ref?.id || parent?.id, template, options}), timeout: 60000})).body;
  },
  /** Validate: the plan of a target (each job and ETL pipeline: create, update, unchanged or delete); nothing is written. */
  async validate(folderId, target, signal) {
    const {body, etag} = await request(path(folderId, 'deploy'), {method: 'POST', body: deployBody({target, validateOnly: true}), etag: '*', signal, timeout: 120000});
    return {...body, rootEtag: rootTag(etag)};
  },
  /** Deploy the target with the validated root ETag. */
  async deploy(folderId, target, etag) {
    return (await change(path(folderId, 'deploy'), {body: deployBody({target}), etag: rootTag(etag), timeout: 180000})).body;
  },
  /** Destroy: deletes the jobs and ETL pipelines this bundle deployed to the target (yours in development, the shared ones in production). */
  async destroy(folderId, target, etag) {
    return (await change(path(folderId, 'destroy'), {body: destroyBody(target), etag: rootTag(etag), timeout: 180000})).body;
  },
  /** The bundle that deployed a job ({jobId, bundle: null} when none): target, mode, YAML file and edit mode (UI_LOCKED or EDITABLE). */
  async jobLink(jobId, signal) { return (await request(`/v1/bundles/jobs/${segment(jobId)}`, {signal})).body; },
  /** Disconnect from source: the job page edits the job again until the next deploy of the bundle (needs Can Manage; If-Match = job revision). */
  async disconnect(jobId, jobRevision) { return (await change(`/v1/bundles/jobs/${segment(jobId)}/disconnect`, {etag: revision(jobRevision), timeout: 60000})).body; },
  /** Development deployment of your own: writes what changed in the job back to the YAML of its resource (If-Match = job revision saved). */
  async writeJobYaml(jobId, jobRevision) { return (await change(`/v1/bundles/jobs/${segment(jobId)}/yaml`, {etag: revision(jobRevision), timeout: 120000})).body; },
  /** Bundle resources › Add: writes resources/<key>.job.yml or <key>.pipeline.yml (and the include of datacube.yml when it is missing). */
  async addResource(folderId, input, etag) {
    return (await change(path(folderId, 'resources'), {body: resourceBody(input), etag: rootTag(etag), timeout: 60000})).body;
  },
};
