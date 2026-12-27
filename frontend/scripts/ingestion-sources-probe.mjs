// Screen Test (Node with DOM minimum) from DAT-248 in Data Ingestion: "Search data sources" (ING-01), "Send feedback" (ING-02), "Upload
// files to a volume" card (ING-03) and other formats of Create or modify table (ING-04). Round by ingestion-upload-bodies.test.mjs.
import {installDom} from './loader/dom-stub.mjs';
installDom({hash: '#/data-ingestion'});
globalThis.Element ??= class Element {};
const base = new URL('../src/', import.meta.url).href;
const {S} = await import(base + 'core/store.js');
const {sessionInfo} = await import(base + 'core/session-info.js');
sessionInfo.set({email: 'a@b.co', principal: {workspaceId: 'w', subjectId: 's', tenantId: 't'}, logout() {}});
await import(base + 'product/boot.js');
const settle = () => new Promise(resolve => setTimeout(resolve, 30));
await settle();
const failures = [];
const expect = (ok, text) => { if (!ok) failures.push(text); };
const data = (await import(base + 'core/ingestion-data.json', {with: {type: 'json'}})).default;
const {ingestionIndex, ingestionCards, activeCard, sourceMatches} = await import(base + 'components/ingestion-index.js');
const {ingestionPage} = await import(base + 'components/ingestion.js');
const ingestion = await import(base + 'actions/ingestion.js');
const {A, SUBMIT} = await import(base + 'actions/actions.js');
const {feedbackApi} = await import(base + 'services/feedback-api.js');
const {catalogApi} = await import(base + 'services/catalog-api.js');
const {volumesApi} = await import(base + 'services/volumes-api.js');
const volumes = await import(base + 'actions/volumes.js');
const {IGA, IGI, ingestionState, ingestionComboKey, prepareFiles} = ingestion;
const TABLE = 'files-create-or-modify-table', VOLUME = 'files-upload-files-to-a-volume';
S.ui.route = 'data-ingestion'; S.ui.params = {};

// The active card list lives only in core/ingestion-data.json.
{
  const active = data.cards.filter(c => c.active === true).map(c => c.id).sort();
  expect(JSON.stringify(active) === JSON.stringify([TABLE, VOLUME, 'datacube-amazon-s3', 'datacube-mysql', 'datacube-postgresql', 'datacube-sql-server', 'datacube-oracle-database', 'datacube-amazon-redshift', 'datacube-azure-synapse-analytics', 'datacube-snowflake', 'datacube-google-bigquery', 'community-odata', 'datacube-zerobus-ingest-rest'].sort()), 'active cards are not the ones in ingestion-data.json: ' + active);
  expect(ingestionCards === data.cards || ingestionCards.length === data.cards.length, 'the index does not read the cards from ingestion-data.json');
  expect(ingestionPage({view:'zerobus'}).includes('/zerobus/v1/tables/{catalog}.{schema}.{table}/insert'), 'Streaming Ingestion REST endpoint missing from the source page');
  expect(activeCard(VOLUME) && !activeCard('databricks-salesforce') && !activeCard('nao-existe'), 'activeCard does not follow the data file');
}

// ING-01: the search opens the list by typing, filtering, arrows only go between active sources, Enter opens, Esc closes; unplugged source does not open.
{
  const u = ingestionState();
  Object.assign(u, {view: 'index', query: '', menuOpen: false, activeOption: null, receiptsStatus: 'success', receipts: []});
  let html = ingestionIndex(u);
  expect(/<input role="combobox"[^>]*data-in="ingestionSearch"/.test(html) && !/<input role="combobox"[^>]*disabled/.test(html), 'the search box is not wired or still disabled');
  expect(html.includes('data-a="ingestionMenuToggle"') && !html.includes('ingestion-combo-toggle" disabled'), 'the toggle next to the search is not wired');
  expect(!html.includes('role="listbox"'), 'the list is open before typing');
  IGA.ingestionMenuToggle();
  expect(u.menuOpen === true && ingestionIndex(u).includes('role="listbox"'), 'the toggle does not open the list');
  IGA.ingestionMenuToggle();
  expect(u.menuOpen === false, 'the toggle does not close the list');
  IGI.ingestionSearch({value: 'sql', selectionStart: 3});
  html = ingestionIndex(u);
  const names = sourceMatches('sql').flatMap(g => g.items.map(c => c.name));
  expect(u.menuOpen && names.includes('MySQL') && names.includes('PostgreSQL') && names.every(n => n.toLowerCase().includes('sql')), 'the search does not filter by name: ' + names);
  expect(/<li role="option" id="ingestion-source-datacube-mysql"[^>]*data-a="ingestionChoose"/.test(html), 'an active source is not selectable in the list');
  const off = sourceMatches('sql').flatMap(g => g.items).find(c => c.active !== true);
  if (off) expect(new RegExp(`id="ingestion-source-${off.id}"[^>]*aria-disabled="true"`).test(html), 'an inactive source is not shown disabled in the list');
  // Ready connectors come first in each section; each half stays alphabetical.
  for (const group of sourceMatches('')) {
    const flags = group.items.map(c => c.active === true), firstOff = flags.indexOf(false);
    expect(firstOff === -1 || !flags.slice(firstOff).includes(true), `${group.title}: an unavailable connector comes before a ready one`);
    for (const half of [group.items.filter(c => c.active === true), group.items.filter(c => c.active !== true)]) {
      const names = half.map(c => c.name.toLowerCase());
      expect(JSON.stringify(names) === JSON.stringify([...names].sort((x, y) => x < y ? -1 : x > y ? 1 : 0)), `${group.title}: not alphabetical`);
    }
  }
  {
    const page = ingestionIndex({status: 'ready', menuOpen: false, query: ''}), pos = id => page.indexOf(`aria-label="${id}"`);
    const mysql = pos('MySQL'), snow = sourceMatches('').flatMap(g => g.items).find(c => c.active !== true && c.group === 'datacube');
    expect(mysql > -1 && (!snow || mysql < pos(snow.name)), 'the page lists an unavailable connector before MySQL');
  }
  const target = Object.assign(Object.create(Element.prototype), {matches: sel => sel === '[data-ingestion-combo]'});
  const key = k => ingestionComboKey({key: k, target, preventDefault() {}});
  key('ArrowDown');
  expect(u.activeOption === 'datacube-mysql' && ingestionIndex(u).includes('aria-activedescendant="ingestion-source-datacube-mysql"'), 'ArrowDown does not move to the first active source: ' + u.activeOption);
  key('ArrowDown');
  expect(u.activeOption === 'datacube-postgresql', 'ArrowDown does not skip inactive sources: ' + u.activeOption);
  key('Escape');
  expect(u.menuOpen === false && u.activeOption === null, 'Escape does not close the list');
  key('ArrowDown'); key('ArrowDown'); key('Enter');
  expect(location.hash === '#/data-ingestion?source=datacube-postgresql' && u.menuOpen === false, 'Enter does not open the chosen source: ' + location.hash);
  location.hash = '#/data-ingestion';
  IGA.ingestionChoose({dataset: {id: 'databricks-salesforce'}});
  expect(location.hash === '#/data-ingestion', 'an inactive source opened: ' + location.hash);
}

// ING-02: "Send feedback" opens the usual feedback dialogue and sends it to the server (POST /v1/feedback, feedbackApi).
{
  const html = ingestionIndex(ingestionState());
  expect(/<button class="ingestion-index-feedback" data-a="oneFeedback">/.test(html), 'Send feedback is not wired');
  expect(typeof A.oneFeedback === 'function' && typeof SUBMIT.oneFeedbackSubmit === 'function', 'the feedback dialog is not registered');
  const sent = [];
  feedbackApi.send = async (text, options) => { sent.push([text, options]); return {}; };
  A.oneFeedback({tagName: 'BUTTON', dataset: {a: 'oneFeedback'}});
  expect(S.ui.overlay?.type === 'oneFeedback', 'Send feedback does not open the dialog');
  S.ui.overlay.values.text = 'A busca de fontes ajudou.';
  await SUBMIT.oneFeedbackSubmit();
  expect(sent.length === 1 && sent[0][0] === 'A busca de fontes ajudou.', 'the feedback is not sent: ' + JSON.stringify(sent));
  S.ui.overlay = null;
}

// ING-03: The card opens the upload to a volume, starting with the workspace catalog and default scheme; the upload only releases with the chosen volume.
{
  const html = ingestionIndex(ingestionState());
  expect(new RegExp(`data-a="ingestionChoose" data-id="${VOLUME}"`).test(html) || html.includes(`data-id="${VOLUME}"`) && !new RegExp(`data-id="${VOLUME}"[^>]*aria-disabled`).test(html), 'the volume card is not active');
  catalogApi.listCatalogs = async () => [{name: 'main'}, {name: 'workspace'}];
  catalogApi.listSchemas = async catalog => catalog === 'workspace' ? [{name: 'bruto'}, {name: 'default'}] : [{name: 'outro'}];
  const rows = {'workspace.default': [{catalog: 'workspace', schema: 'default', name: 'arquivos'}], 'workspace.bruto': []};
  volumesApi.list = async (catalog, schema) => rows[catalog + '.' + schema] ?? [];
  await IGA.ingestionChoose({tagName: 'BUTTON', dataset: {a: 'ingestionChoose', id: VOLUME}});
  const o = S.ui.overlay;
  expect(o?.type === 'volumeUpload' && o.pick.catalog === 'workspace' && o.pick.schema === 'default' && o.pick.rows.length === 1, 'the volume upload does not start at workspace.default: ' + JSON.stringify(o?.pick));
  let dialog = volumes.volumesOverlay(o);
  expect(dialog.includes('Upload files to a volume') && dialog.includes('data-in="volumeUploadPick"') && dialog.includes('Choose a volume'), 'the volume upload has no destination picker');
  expect(/<button class="btn primary" type="submit" disabled/.test(dialog), 'the upload is enabled before a volume is chosen');
  await volumes.VI.volumeUploadPick({name: 'volume', value: 'arquivos'});
  dialog = volumes.volumesOverlay(o);
  expect(o.volume?.name === 'arquivos' && dialog.includes('/Volumes/workspace/default/arquivos'), 'choosing the volume does not set the destination');
  await volumes.VI.volumeUploadPick({name: 'schema', value: 'bruto'});
  expect(o.volume === null && o.pick.volume === '' && o.pick.rows.length === 0 && volumes.volumesOverlay(o).includes('This schema has no volume'), 'changing the schema keeps the old volume');
  S.ui.overlay = null;
}

// ING-04: Create or modify table accepts the reference formats; text, XML and Avro have previous; TSV uses tab; the footer leads to volume.
{
  S.ui.params = {source: TABLE};
  const u = ingestionState();
  Object.assign(u, {view: 'table', fileSource: 'upload', files: [], preview: null, error: null, catalogs: [], catalogsStatus: 'success'});
  let html = ingestionPage(u);
  expect(html.includes('Supported file formats: CSV, TSV, JSON, Avro, Parquet, text, XML, or Excel'), 'the supported formats text is not the reference one');
  expect(/accept="\.csv,\.tsv,\.tab,\.json,\.jsonl,\.ndjson,\.avro,\.parquet,\.txt,\.xml,\.xlsx,\.xls,\.xlsm,/.test(html), 'the file picker does not accept the reference formats');
  expect(!html.includes('Other file formats and files that are not tabular') && html.includes('upload to a Volume in Datacube Catalog') && new RegExp(`data-a="ingestionChoose" data-id="${VOLUME}"`).test(html), 'the other formats note does not lead to the volume upload');
  await prepareFiles([new File(['primeira linha\n\nsegunda linha\n'], 'notas.txt')]);
  expect(u.format === 'text' && u.previewStatus === 'success' && JSON.stringify(u.columns.map(c => [c.name, c.type])) === '[["value","string"]]' && u.preview.rows.length === 2, 'a text file has no preview: ' + JSON.stringify([u.format, u.previewStatus, u.previewError, u.columns]));
  await prepareFiles([new File(['<pedidos><pedido id="P-1"><valor>10.50</valor></pedido><pedido id="P-2"><valor>3</valor></pedido></pedidos>'], 'pedidos.xml')]);
  expect(u.format === 'xml' && JSON.stringify(u.columns.map(c => [c.name, c.source, c.type])) === '[["id","_id","string"],["valor","valor","decimal"]]', 'an XML file has no preview: ' + JSON.stringify([u.format, u.previewError, u.columns]));
  u.advancedOpen = true;
  expect(ingestionPage(u).includes('XML (detected)'), 'Advanced attributes does not show the XML file type');
  u.advancedOpen = false;
  await prepareFiles([new File(['<!DOCTYPE r><r><p>1</p></r>'], 'ruim.xml')]);
  expect(u.previewStatus === 'error' && /XML file could not be read/.test(u.previewError), 'an XML file with DOCTYPE is previewed: ' + u.previewError);
  await prepareFiles([new File(['id\tnome\n1\tAna\n2\tBia\n'], 'pessoas.tsv')]);
  expect(u.format === 'csv' && u.options.delimiter === '\t' && JSON.stringify(u.columns.map(c => c.name)) === '["id","nome"]', 'a TSV file is not read with tabs: ' + JSON.stringify([u.format, u.options.delimiter, u.columns]));
  u.advancedOpen = true;
  expect(ingestionPage(u).includes('TSV (detected)') && /<option value="\t" selected>Tab<\/option>/.test(ingestionPage(u)), 'Advanced attributes does not show the TSV delimiter');
  u.advancedOpen = false;
  await prepareFiles([new File(['id,nome\n1,Ana\n'], 'pessoas.csv')]);
  expect(u.options.delimiter === ',' && u.columns.length === 2, 'a CSV after a TSV keeps the tab delimiter');
  await prepareFiles([new File(['%PDF-1.4'], 'manual.pdf')]);
  expect(u.error === 'Choose a CSV, TSV, JSON, Avro, Parquet, text, XML or Excel file.', 'an unsupported file has no clear message: ' + u.error);
}

// DAT-265 (ING-04, round 2): Volume and S3 tabs accept the upload formats. The volume file follows the sending path; the bucket comes only the beginning:
// Avro is cut into the last whole block, XML gets the records that closed and Excel cut asks for the columns (the server reads the entire file).
{
  const {volumeSource} = await import(base + 'components/ingestion-volume.js');
  const {objectStorage} = await import(base + 'services/object-storage.js');
  const {IOSA} = await import(base + 'actions/ingestion-object-storage.js');
  const u = ingestionState();
  const names = ['a.csv', 'a.tsv', 'a.json', 'a.jsonl', 'a.avro', 'a.parquet', 'notas.txt', 'a.xml', 'a.xlsx', 'a.xls', 'a.pdf'];
  const html = volumeSource({vol: {status: 'idle', catalogs: [], schemas: [], volumes: ['v'], volume: 'v', path: '', entries: names.map(name => ({kind: 'file', name, path: name, sizeBytes: 10}))}});
  const disabled = names.filter(name => html.includes(`data-path="${name}" disabled`));
  expect(JSON.stringify(disabled) === '["a.xls","a.pdf"]', 'the Volume tab does not offer the upload formats: ' + disabled);
  expect(html.includes('CSV, TSV, JSON, Avro, Parquet, text, XML and Excel files up to'), 'the Volume tab still names only CSV and Parquet');
  // Choose XML in volume lowers the file and gives preview as upload.
  Object.assign(u, {view: 'table', fileSource: 'volume', files: [], preview: null, error: null, vol: {status: 'idle', catalogs: [], schemas: [], volumes: ['v'], volume: 'v', path: '', entries: [], rows: [{name: 'v', volumeId: 'vol-1'}]}});
  volumesApi.fileUrl = (id, path) => `/v1/volumes/${id}/files/${path}`;
  const realFetch = globalThis.fetch;
  globalThis.fetch = async url => { expect(String(url) === '/v1/volumes/vol-1/files/dir/pedidos.xml', 'the Volume tab read another path: ' + url); return new Response('<pedidos><pedido id="P-1"><valor>10.50</valor></pedido></pedidos>'); };
  await volumes.VA.ingestionVolumePick({dataset: {path: 'dir/pedidos.xml'}});
  globalThis.fetch = realFetch;
  expect(u.format === 'xml' && JSON.stringify(u.columns.map(c => [c.name, c.source])) === '[["id","_id"],["valor","valor"]]', 'an XML file from the volume has no preview: ' + JSON.stringify([u.format, u.error, u.vol.error, u.columns]));

  // Minimum Avro: record {id: string}, two blocks of an object; the beginning of the file cuts the second block.
  const zz = n => { const out = []; let v = (n << 1) ^ (n >> 31); while (v >= 0x80) { out.push(v & 0x7f | 0x80); v >>>= 7; } out.push(v); return out; };
  const str = text => { const b = [...new TextEncoder().encode(text)]; return [...zz(b.length), ...b]; };
  const sync = Array(16).fill(83), schema = JSON.stringify({type: 'record', name: 'R', fields: [{name: 'id', type: 'string'}]});
  const block = id => { const data = str(id); return [...zz(1), ...zz(data.length), ...data, ...sync]; };
  const avro = new Uint8Array([0x4f, 0x62, 0x6a, 1, ...zz(1), ...str('avro.schema'), ...str(schema), 0, ...sync, ...block('P-1'), ...block('P-2')]);
  const bucket = {'dir/pedidos.avro': [avro.subarray(0, avro.length - 6), true], 'dir/livro.xlsx': [new Uint8Array([0x50, 0x4b, 3, 4, 0, 0]), true], 'dir/pedidos.xml': [new TextEncoder().encode('<pedidos><pedido id="P-1"><valor>1</valor></pedido><pedido id="P-2"><va'), true]};
  objectStorage.fetch = async (connection, key) => ({ref: {id: 'op-' + key}, state: 'succeeded', fetched: {key, truncated: bucket[key][1]}});
  objectStorage.finish = async op => op;
  objectStorage.content = async (op, name) => new File([bucket[op.fetched.key][0]], name);
  const pick = async key => { Object.assign(u, {fileSource: 'object', files: [], preview: null, columns: [], error: null}); u.os = {status: 'idle', connections: [], connection: {id: 'c'}, mode: 'pick', form: {}, prefix: 'dir/', listing: {files: []}, error: null, busy: false, note: '', sel: {prefix: null, keys: [key]}, schedule: '', batch: null}; await IOSA.ingestionOsUse(); };
  await pick('dir/pedidos.avro');
  expect(u.format === 'avro' && u.previewStatus === 'success' && u.preview.rows.length === 1 && JSON.stringify(u.columns.map(c => c.name)) === '["id"]', 'a cut Avro from the bucket has no preview: ' + JSON.stringify([u.format, u.previewStatus, u.previewError, u.os.error, u.columns]));
  await pick('dir/pedidos.xml');
  expect(u.format === 'xml' && u.preview.rows.length === 1 && JSON.stringify(u.columns.map(c => c.name)) === '["id","valor"]', 'a cut XML from the bucket has no preview: ' + JSON.stringify([u.format, u.previewError, u.os.error, u.columns]));
  await pick('dir/livro.xlsx');
  expect(u.format === 'xlsx' && u.preview?.manual === true && ingestionPage(u).includes('Only the start of this Excel file was read'), 'a cut Excel file from the bucket does not ask for the columns: ' + JSON.stringify([u.format, u.previewStatus, u.previewError, u.os.error]));
  // A csv and a .tsv together would be two separators: refuse with clear text.
  u.os.sel = {prefix: null, keys: ['dir/a.csv', 'dir/b.tsv']};
  await IOSA.ingestionOsUse();
  expect(/Choose files of one type/.test(u.os.error ?? ''), 'a CSV and a TSV were accepted as one table: ' + u.os.error);
}

// CON-01: An old picket selection never replaces the local file from another entry.
{
  const {objectStorage} = await import(base + 'services/object-storage.js');
  const {hasObjectSelection} = await import(base + 'actions/ingestion-object-storage.js');
  const {ingestionApi} = await import(base + 'services/ingestion-api.js');
  ingestionApi.connectors = async () => ({items: [], nextCursor: null});
  catalogApi.listCatalogs = async () => [];
  let lists = 0;
  objectStorage.list = async () => { lists++; return [{id: 'fresh'}]; };
  S.ui.params = {source: 'datacube-amazon-s3'};
  IGA.ingestionChoose({dataset: {id: 'datacube-amazon-s3'}});
  expect(location.hash === '#/data-ingestion?source=datacube-amazon-s3', 'S3 card does not navigate');
  await ingestion.loadIngestion({enter: true});
  let u = ingestionState();
  expect(u.view === 'table' && u.fileSource === 'object' && lists === 1 && u.os.connections[0]?.id === 'fresh', 'S3 does not load the real object storage flow');
  u.os.connection = {id: 'old'}; u.os.sel = {prefix: null, keys: ['old.csv']}; u.os.form.secretAccessKey = 'transient';
  expect(hasObjectSelection(), 'a current bucket selection was lost');
  u.fileSource = 'upload';
  expect(!hasObjectSelection(), 'a bucket selection overrides a local upload');
  S.ui.params = {source: TABLE};
  await ingestion.loadIngestion({enter: true});
  u = ingestionState();
  expect(u.fileSource === 'upload' && !u.os && !hasObjectSelection(), 'another entry kept the old bucket or its secret');
  // A read started in the bucket cannot replace the file after changing the tab either.
  const {IOSA, IOSI} = await import(base + 'actions/ingestion-object-storage.js');
  let release;
  objectStorage.fetch = () => new Promise(resolve => { release = resolve; });
  objectStorage.content = async () => new File(['OLD BUCKET TEXT'], 'old.txt');
  u.fileSource = 'object';
  u.os = {status: 'idle', connections: [], connection: {id: 'old'}, mode: 'pick', form: {}, prefix: '', listing: {files: []}, error: null, busy: false, note: '', sel: {prefix: null, keys: ['old.txt']}, schedule: '', batch: null};
  const pending = IOSA.ingestionOsUse();
  IGA.ingestionFileSource({dataset: {value: 'upload'}});
  await prepareFiles([new File(['NEW LOCAL TEXT'], 'new.txt')]);
  release({state: 'succeeded', fetched: {truncated: false}});
  await pending;
  expect(u.files[0]?.name === 'new.txt' && u.fileSource === 'upload', 'a late bucket read replaced the local file');
  // Switching links closes the indicator of the previous attempt and ignores its result.
  u.fileSource = 'object';
  u.os = {status: 'idle', connection: {id: 'a'}, connections: [{id: 'a'}, {id: 'b'}], mode: 'pick', form: {}, prefix: '', listing: null, error: null, busy: false, note: '', sel: null, schedule: '', batch: null};
  objectStorage.test = () => new Promise(resolve => { release = resolve; });
  objectStorage.browse = async () => ({state: 'succeeded', listing: {files: [], folders: []}});
  const testing = IOSA.ingestionOsTest();
  await IOSI.ingestionOsConnection({value: 'b'});
  release({state: 'succeeded'});
  await testing;
  expect(u.os.connection.id === 'b' && u.os.testing === false && u.os.tested === null, 'the old connection left the new one testing or marked it tested');
  const currentTesting = IOSA.ingestionOsTest();
  await IOSA.ingestionOsDir({dataset: {prefix: 'another/'}});
  release({state: 'succeeded'});
  await currentTesting;
  expect(u.os.testing === false && u.os.tested?.ok === true, 'folder navigation left the current connection testing');
  const {startObjectIngestion} = await import(base + 'actions/ingestion-object-storage.js');
  const batch = {ref: {id: 'batch'}, state: 'reading', progress: {bytesTotal: 1, bytesRead: 0, filesTotal: 1, filesRead: 0, filesSkipped: 0}, files: [], refusal: null};
  objectStorage.ingest = async () => batch;
  objectStorage.ingestion = async () => ({...batch, state: 'done'});
  u.os.sel = {prefix: null, keys: ['one.csv']};
  await startObjectIngestion({ref: {id: 'connector'}});
  await IOSA.ingestionOsDir({dataset: {prefix: 'sub/'}});
  await new Promise(resolve => setTimeout(resolve, 1350));
  expect(u.os.batch.state === 'done', 'folder navigation stopped following the ingestion');
}

// CON-02: an updated response does not reverse the Pause intention that the person saw.
{
  const {DBC} = await import(base + 'actions/db-connector.js');
  const {databaseConnections} = await import(base + 'services/database-connections.js');
  const shown = {ref: {id: 's'}, connection: {id: 'c'}, state: 'active', revision: 1};
  const calls = [];
  S.ui.ingestion.view = 'database';
  S.ui.dbc = {driver: 'sqlserver', status: 'ready', step: 1, connections: [], connection: null, test: {}, schedules: [shown]};
  databaseConnections.getSchedule = async () => ({...shown, state: 'paused', revision: 2});
  databaseConnections.setSchedule = async (current, action) => { calls.push([current.revision, action]); return {...current, state: 'paused', revision: 3}; };
  await DBC.dbcScheduleState({dataset: {id: 's', action: 'pause'}});
  expect(JSON.stringify(calls) === '[[2,"pause"]]' && S.ui.dbc.schedules[0].state === 'paused', 'an outdated Pause button resumed the schedule');
}

// CON (slice 1): The card connects with spec in the log and module on; disabled with the motive without the module; no spec remains disabled as in ingestion-data.json.
{
  const {managedState, MANAGED_OFF_TEXT} = await import(base + 'services/managed-connectors-api.js');
  const specIds = ['community-custom-connector', 'community-fhir-r4', 'community-hl7-v2', 'community-dicomweb-vna-pacs', 'databricks-apache-kafka'];
  const body = enabled => ({enabled, items: specIds.map(id => ({spec: {id}, enabled, reason: enabled ? null : 'module_disabled'}))});
  const u = ingestionState();
  const cardHtml = (html, id) => { const name = data.cards.find(c => c.id === id).name; const at = html.indexOf('aria-label="' + name.replace(/&/g, '&amp;') + '"'); const start = html.lastIndexOf('<button', at); return html.slice(start, html.indexOf('</button>', at)); };
  Object.assign(u, {view: 'index', query: '', menuOpen: false, receiptsStatus: 'success', receipts: [], customAvailable: false, customDefinitions: []});
  // No log (still loading or server without module): all like in data file.
  u.managed = undefined;
  for (const id of specIds) expect(!activeCard(id, u) && cardHtml(ingestionIndex(u), id).includes('aria-disabled="true"'), 'the card ' + id + ' lit up without the registry');
  // Module on + spec: card on.
  u.managed = managedState(body(true));
  for (const id of specIds) { const html = cardHtml(ingestionIndex(u), id); expect(activeCard(id, u) && html.includes('data-a="ingestionChoose"') && !html.includes('aria-disabled'), 'the card ' + id + ' did not light up with spec and module on'); }
  expect(!activeCard('databricks-salesforce', u) && cardHtml(ingestionIndex(u), 'databricks-salesforce').includes('aria-disabled="true"'), 'a card without spec lit up');
  // Module off (8470): card with spec disabled, with clear message.
  u.managed = managedState(body(false));
  for (const id of specIds) { const html = cardHtml(ingestionIndex(u), id); expect(!activeCard(id, u) && html.includes('aria-disabled="true"') && !html.includes('data-a="ingestionChoose"') && html.includes('title="' + MANAGED_OFF_TEXT + '"'), 'the card ' + id + ' is not disabled with the reason when the module is off'); }
  expect(MANAGED_OFF_TEXT === 'Custom connectors are turned off in this installation. An administrator can enable them.', 'the reason text changed');
  // Card without spec with module off keeps the default text, not the module.
  expect(cardHtml(ingestionIndex(u), 'databricks-salesforce').includes('title="Not available in this installation yet"'), 'a card without spec shows the module reason');
  // The search also shows the reason for the disabled item.
  IGI.ingestionSearch({value: 'fhir', selectionStart: 4});
  expect(ingestionIndex(u).includes('title="' + MANAGED_OFF_TEXT + '"'), 'the search list hides the reason');
  IGI.ingestionSearch({value: '', selectionStart: 0});
  u.managed = undefined;
}

if (failures.length) { console.error(failures.join('\n')); process.exit(1); }
console.log('ingestion-sources-probe: ok');
process.exit(0);
