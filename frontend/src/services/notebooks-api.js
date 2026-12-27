// Notebooks through the real API (contract: NotebookCreateRequest, NotebookSaveRequest, NotebookDocument, NotebookExecuteRequest,
// NotebookExecution, NotebookOutputPage). The notebook editor keeps a working copy; the saved document, its versions, executions
// and outputs live on the server. Execution is stateless: every code cell runs on its own and variables are not shared.
import {phrase} from '../core/i18n.js';
import {request, change, pagePath, segment, fetchFile} from '../real/api.js';
import {personLabel} from './people.js';
import {resources} from './resources.js';
import {FINAL_CELL, RESOURCE_PREFIX, CELL_ID, MAX_CELLS, cellsBody, createBody, saveBody, executeBody, rowFrom, signatureOf, resourceId, serverId, stamp, resultFrom, qualified, tableNames} from './notebooks-bodies.js';
import {workspaceApi} from './workspace-api.js';
import {catalogApi} from './catalog-api.js';

export * from './notebooks-bodies.js';
export const notebooksApi = {
  async create({name, parentId, language = 'python', cells}) {
    const first = cells?.length ? cells : [{id: 'cell-1', kind: 'code', language, source: ''}];
    const done = await change('/v1/notebooks', {body: createBody({name, parentId, language, cells: first})});
    return rowFrom(done.body, done.etag, {owner:personLabel(done.body?.asset?.ownerSubjectId)});
  },
  // format: source | html | ipynb | dbc | rmd. Returns {blob, filename} as the server names it.
  exportFile(id, format, signal) {
    if (!['source', 'html', 'ipynb', 'dbc', 'rmd'].includes(format)) throw new Error(phrase('Unknown export format.'));
    return fetchFile(`/v1/notebooks/${segment(id)}/export?format=${format}`, {signal});
  },
  async get(id, signal) {
    const found = await request(`/v1/notebooks/${segment(id)}`, {signal});
    return {doc: found.body, etag: found.etag};
  },
  async save(id, cells, language, etag) {
    const done = await change(`/v1/notebooks/${segment(id)}`, {method: 'PUT', body: saveBody({cells: cellsBody(cells), language}), etag});
    return {doc: done.body, etag: done.etag};
  },
  async versions(id, {cursor, limit = 20, signal} = {}) {
    const body = (await request(pagePath(`/v1/notebooks/${segment(id)}/versions`, cursor, limit), {signal})).body;
    if (!body || !Array.isArray(body.items)) throw new Error(phrase('The server returned an incompatible version page.'));
    return {items: body.items.map(item => ({version: item.version?.ref?.version, publishedAt: item.version?.publishedAt, cellCount: item.cells.length})), nextCursor: body.nextCursor ?? null};
  },
  async version(id, version, signal) { return (await request(`/v1/notebooks/${segment(id)}/versions/${segment(version)}`, {signal})).body; },
  async execute(id, body, etag, signal) {
    const done = await change(`/v1/notebooks/${segment(id)}/executions`, {body: executeBody(body), etag, signal});
    return {execution: done.body, etag: done.etag};
  },
  async observe(id, executionId, signal) {
    const found = await request(`/v1/notebooks/${segment(id)}/executions/${segment(executionId)}`, {signal});
    return {execution: found.body, etag: found.etag};
  },
  async advance(id, executionId, etag, signal) {
    const done = await change(`/v1/notebooks/${segment(id)}/executions/${segment(executionId)}/advance`, {body: {}, etag, signal});
    return {execution: done.body, etag: done.etag};
  },
  async outputs(id, executionId, signal) {
    const items = [];
    let cursor;
    for (let n = 0; n < 10; n++) {
      const body = (await request(pagePath(`/v1/notebooks/${segment(id)}/executions/${segment(executionId)}/outputs`, cursor, 100), {signal})).body;
      if (!body || !Array.isArray(body.items)) throw new Error(phrase('The server returned an incompatible output page.'));
      items.push(...body.items);
      cursor = body.nextCursor || null;
      if (!cursor) break;
    }
    return items;
  },
};

export async function datasetsFor(cells, signal) {
  const refs = new Map();
  const pythonIds = new Set();
  for (const cell of cells) {
    if (String(cell.language).toLowerCase() === 'python') {
      for (const match of String(cell.content).matchAll(/\b(?:read|iter)_dataset\(\s*(['"])([A-Za-z0-9][A-Za-z0-9_.:-]{0,127})\1\s*\)/g)) pythonIds.add(match[2]);
    }
    if (cell.language !== 'SQL') continue;
    for (const name of tableNames(cell.content)) {
      try {
        const table = await catalogApi.getTable(qualified(name), {signal});
        if (table.datasetRef) refs.set(table.datasetRef.id, table.datasetRef);
      } catch (error) { if (error?.name === 'AbortError') throw error; /* a name that is not a table (a CTE, for example) is left to the server */ }
    }
  }
  // Tess uses read_dataset("id"). Solve only real references from the visible catalog;
  // execution still revalidates permission and snapshot on server.
  if (pythonIds.size) for (const catalog of await catalogApi.listCatalogs({signal})) {
    for (const schema of await catalogApi.listSchemas(catalog.name, signal)) {
      for (const table of await catalogApi.listTables(catalog.name, schema.name, signal)) if (table.datasetRef && pythonIds.has(table.datasetRef.id)) refs.set(table.datasetRef.id, table.datasetRef);
    }
  }
  return [...refs.values()].slice(0, 16);
}

// Runs the given cells of the saved version: creates the execution, follows it and advances cell by cell.
// onCell(cellId, {state, result?, failureCode?}) is called when a cell starts and when it ends.
export const computeAtCapacity = error => error?.status === 429 && error.code === 'quota_exceeded' &&
  error.details?.some(detail => detail.field === 'compute.capacity');

function executionDelay(ms, signal) {
  signal?.throwIfAborted();
  return new Promise((resolve, reject) => {
    const stop = () => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', stop);
      resolve();
    }, ms);
    signal?.addEventListener('abort', stop, {once: true});
  });
}

export async function runCells(id, {version, cellIds, datasets, signal, onCell, pause = 1000}) {
  // A drainage reserve still counts on capacity until the executor stops.
  async function admit(send) {
    for (let attempt = 0; ; attempt++) {
      signal?.throwIfAborted();
      try { return await send(); }
      catch (error) {
        if (!computeAtCapacity(error) || attempt >= 6) throw error;
        await executionDelay(2500, signal);
      }
    }
  }
  const current = await notebooksApi.get(id, signal);
  const created = await admit(() => notebooksApi.execute(id, {version, cellIds, datasets}, current.etag, signal));
  const executionId = created.execution.ref.id;
  const reported = new Set(), started = new Set();
  let execution = created.execution, etag = created.etag;
  for (let step = 0; step < 600; step++) {
    signal?.throwIfAborted();
    const observed = await notebooksApi.observe(id, executionId, signal);
    execution = observed.execution; etag = observed.etag;
    for (const cell of execution.cells) {
      if (cell.state === 'running' && !started.has(cell.cellId)) { started.add(cell.cellId); onCell?.(cell.cellId, {state: 'running'}); }
      if (FINAL_CELL.includes(cell.state) && !reported.has(cell.cellId)) {
        reported.add(cell.cellId);
        if (cell.state === 'succeeded' || cell.state === 'failed') {
          const outputs = (await notebooksApi.outputs(id, executionId, signal)).filter(item => item.cellId === cell.cellId);
          const result = resultFrom(outputs);
          onCell?.(cell.cellId, cell.state === 'failed' || result.kind === 'error' ? {state: 'failed', message: result.message || phrase`The cell failed${cell.failureCode ? ` (${cell.failureCode})` : ''}.`} : {state: 'succeeded', result});
        } else onCell?.(cell.cellId, {state: 'failed', message: cell.state === 'expired' ? phrase('The cell took too long.') : phrase('The cell was canceled.')});
      }
    }
    if (execution.state !== 'running') break;
    const waiting = execution.cells.find(cell => cell.state === 'pending');
    const busy = execution.cells.some(cell => cell.state === 'running');
    if (waiting && !busy && reported.size) {
      try { const next = await admit(() => notebooksApi.advance(id, executionId, etag, signal)); etag = next.etag; }
      catch (error) { if (error?.status !== 409) throw error; /* the previous run is still ending: look again */ }
    }
    await executionDelay(pause, signal);
  }
  return execution;
}

// ---- the editor's working copy ----
export const notebookRemote = {
  isRemote: id => !!resources.get(id)?.remote?.notebookId,
  async open(id) {
    if (this.isRemote(id)) return id;
    const sid = serverId(id);
    if (!sid) throw new Error(phrase('This notebook is unavailable.'));
    const {doc, etag} = await notebooksApi.get(sid);
    resources.adoptRemote(rowFrom(doc, etag, {owner:personLabel(doc?.asset?.ownerSubjectId)}));
    return id;
  },
  // New notebook in a workspace folder (Home when none): it exists on the server from the start.
  // content: {name, language, cells} when the notebook is already born with code (e.g. Create notebook of a policy code).
  async create(parentId, content = {}) {
    let parent = parentId;
    if (!parent) parent = (await workspaceApi.roots()).home?.id;
    if (!parent) throw new Error(phrase('Your Home folder is unavailable.'));
    const row = await notebooksApi.create({name: content.name || phrase`Untitled Notebook ${stamp()}`, parentId: parent, ...(content.language ? {language: content.language} : {}), ...(content.cells ? {cells: content.cells} : {})});
    resources.adoptRemote(row);
    return row.id;
  },
  // DAT-143: the name is the one of the workspace asset (PATCH /v1/assets/{id}).
  async rename(id, name) {
    const meta = resources.get(id)?.remote;
    if (!meta) throw new Error(phrase('This notebook is unavailable.'));
    const next = String(name ?? '').trim();
    if (!next) throw new Error(phrase('Enter a name.'));
    if (next.length > 128 || /[\\/\0-\x1f]/.test(next)) throw new Error(phrase('Use at most 128 characters, without slashes.'));
    const {doc} = await notebooksApi.get(meta.notebookId);
    const entry = await workspaceApi.renameAsset(doc.asset.ref.id, next);
    resources.update(id, {name: entry.name});
    return entry.name;
  },
  signature: cells => signatureOf(cells),
  dirty: (id, cells) => resources.get(id)?.remote?.savedSignature !== signatureOf(cells),
  // Saves a new version of the notebook (If-Match: the notebook's current revision).
  async save(id, cells) {
    const row = resources.get(id), meta = row?.remote;
    if (!meta) throw new Error(phrase('This notebook is unavailable.'));
    const submitted=structuredClone(cells);
    // CAS uses the revision that this abriu/salvou copy. Seeking a new ETag here would overwrite another session editing.
    const {doc, etag} = await notebooksApi.save(meta.notebookId, submitted, undefined, meta.etag);
    resources.adoptRemote({id, remote: {...meta, version: doc.version?.ref?.version ?? meta.version, etag, savedSignature: signatureOf(submitted)}});
    return doc;
  },
};
