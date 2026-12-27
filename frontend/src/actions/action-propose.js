import {phrase} from '../core/i18n.js';
import {ACTION_VALUE as av} from '../core/action-value-strings.js';
// Propose an action on the real API (POST /v1/action-proposals). The approved run form of an action (Object View, Actions list) is
// built from the published definition: the object is the one the person read (with the revision read) and the other parameters are the
// values to set. Nothing is applied here: the proposal goes to the approval queue and its page opens.
import {realState, knownObjects, upsertRealObject} from '../services/dx-real.js';
import {actionsApi} from '../services/actions-api.js';
import {ontologyApi} from '../services/ontology-api.js';
import {proposalBody, targetColumnOf} from '../services/actions-bodies.js';
import {proposalError} from '../services/action-rules.js';
import {openForm, openInfo} from './dx-dialog.js';
import {toast} from '../ui/toast.js';
import {render} from '../shell/render.js';
import {openRulesAction} from './action-rules-propose.js';
import {S} from '../core/store.js';
import {objectLabel} from '../services/object-label.js';
let proposing = false;

const describe = proposalError;
const zone = () => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'; } catch { return 'UTC'; } };
const typeOf = def => def.writable[0]?.typeId || def.affectedTypes[0];
export const isProposing = () => proposing;
const titleOf = (typeId, row) => objectLabel(realState.types.find(x=>x.id===typeId),row,row.__oid);

function field(column, def) {
  const label = column.name + (column.nullable === false ? '' : ' (optional)');
  const base = {key: 'p_' + column.name, label, req: column.nullable === false && column.type !== 'boolean'};
  if (column.type === 'boolean') return {...base, label: '', type: 'check', text: column.name};
  if (column.type === 'date') return {...base, type: 'date'};
  if (column.type === 'timestamp') return {...base, type: 'datetime-local'};
  return {...base, type: 'text', hint: column.type === 'integer' ? phrase('Whole number') : column.type === 'decimal' ? phrase('Number') : ''};
}

// Objects a person can pick from, read from the server every time the form options (the type needs explicit columns; a refusal is shown,
// never an empty list). The list shows the first page; the search box asks the server, so no object is out of touch.
const asRow = r => ({...r.properties, __oid: r.id, __ref: r.ref});
async function fetchObjects(cache, typeId, q = '') {
  try { const page = await ontologyApi.objects({type: typeId, q, limit: 50}); cache[typeId] = {rows: page.items.map(asRow), more: !!page.nextCursor, q, problem: ''}; }
  catch (error) { cache[typeId] = {rows: [], more: false, q, problem: describe(error)}; }
}

function openProposal({defs, def0, oid0, cache = {}}) {
  const defOf = id => defs.find(d => d.id === id);
  const rowsOf = d => oid0 ? knownObjects(typeOf(d)) : (cache[typeOf(d)]?.rows ?? []);
  let timer;
  const vals = {def: def0.id, q: '', obj: oid0 || rowsOf(def0)[0]?.__oid || ''};
  for (const d of defs) for (const c of d.inputs) vals['p_' + c.name] = c.type === 'boolean' ? false : '';
  const fields = v => {
    const d = defOf(v.def), target = targetColumnOf(d.inputs), typeId = typeOf(d), rows = rowsOf(d);
    return [
      ...(!oid0 ? [{key: 'def', label: phrase('Action type'), type: 'select', options: defs.map(x => [x.id, x.id])}] : []),
      oid0
        ? {key: 'obj', label: phrase`Object (${typeId})`, type: 'select', options: [[oid0, titleOf(typeId, rows.find(r => r.__oid === oid0) || {__oid: oid0})]], lock: phrase('The object you are viewing')}
        : {key: 'obj', label: phrase`Object (${typeId})`, type: 'select', options: rows.length ? rows.map(r => [r.__oid, titleOf(typeId, r)]) : [['', phrase('No object available')]], hint: rows.length ? (cache[typeId]?.more ? phrase('More objects exist: search to narrow the list. The revision you see now is the one the proposal is based on.') : phrase('The revision you see now is the one the proposal is based on.')) : (cache[typeId]?.problem || phrase('There are no objects of this type that you can read.'))},
        ...(oid0 ? [] : [{key: 'q', label: phrase('Search objects'), ph: phrase('Type to search the server'), hint: ''}]),
      ...d.inputs.filter(c => c !== target).flatMap(c => c.nullable===true?[{key:'clear_'+c.name,type:'check',text:av.clearField(c.name),hint:av.clearHint},...(v['clear_'+c.name]?[]:[field(c,d)])]:[field(c,d)]),
    ];
  };
  openForm({
    title: oid0 ? def0.id : phrase('Propose an action'), wide: true, vals, fields, label: phrase('Propose'), busyLabel: phrase('Proposing…'),
    note: phrase('Nothing changes yet: the proposal shows what would change and waits for a person to approve it.'),
    onChange(v, key) {
      if (key === 'def') { v.q = ''; v.obj = rowsOf(defOf(v.def))[0]?.__oid || ''; }
      if (key === 'q' && !oid0) { clearTimeout(timer); timer = setTimeout(async () => { const d = defOf(v.def); await fetchObjects(cache, typeOf(d), v.q); v.obj = rowsOf(d)[0]?.__oid || ''; render(); }, 300); }
    },
    run(v) {
      const d = defOf(v.def), target = targetColumnOf(d.inputs), typeId = typeOf(d);
      if (!target) return phrase('This action type has no parameter for the object.');
      const row = rowsOf(d).find(r => r.__oid === v.obj);
      if (!row?.__ref) return phrase('Choose the object the action is for.');
      const values = Object.fromEntries(d.inputs.map(c => [c.name, c.nullable===true&&v['clear_'+c.name]?{type:'null',value:null}:v['p_' + c.name]]));
      const made = proposalBody(d, target.name, row.__ref, values, zone());
      if (made.errors) { const [name, why] = Object.entries(made.errors)[0]; return `${name}: ${why}`; }
      return (async () => {
        try {
          const created = await actionsApi.propose(made.body);
          toast(phrase('Proposal created. It waits for approval.'));
          location.hash = '#/actions?p=' + encodeURIComponent(created.id);
        } catch (error) {
          if (error.code === 'revision_conflict') {
            try { upsertRealObject(typeId, await ontologyApi.object(row.__oid)); } catch { /* the next open reads it again */ }
            return phrase('The object changed since you read it, or the action type has a newer version. The data was reloaded: review it and propose again.');
          }
          if (error.status === 403) return phrase('You are not allowed to propose this action or to write this property of the object.');
          return describe(error);
        }
        return undefined;
      })();
    },
  });
}

// Run a published action type on the object being viewed (Object View menu, explorer selection).
export function runRealAction(def, ids) {
  if(def.parameters)return openRulesAction(def,ids,{typeId:S.ui.params?.t||S.ui.params?.type||typeOf(def)});
  if (ids.length !== 1) { openInfo({title: def.id, body: `<p>${phrase`A proposal is made for one object at a time. Select a single object.`}</p>`}); return; }
  const row = knownObjects(typeOf(def)).find(r => String(r[realState.types.find(t => t.id === typeOf(def))?.identifier]) === ids[0] || r.__oid === ids[0]);
  if (!row) { toast(phrase('Open the object again to read it.'), true); return; }
  openProposal({defs: [def], def0: def, oid0: row.__oid});
}

export const APRA = {
  // "Propose an action" of the Actions lists: pick the action type and the object.
  async aqPropose() {
    if (proposing) return;
    const defs = realState.definitions.filter(d => d.parameters || targetColumnOf(d.inputs) && typeOf(d));
    if (!defs.length) { toast(phrase('No action type is published for you yet.'), true); return; }
    const complete=defs.filter(d=>d.parameters);
    if(complete.length)return openForm({title:phrase('Propose an action'),vals:{definition:defs[0].id},fields:[{key:'definition',label:phrase('Action type'),type:'select',options:defs.map(d=>[d.id,d.id])}],label:phrase('Open form'),run(v){const d=defs.find(d=>d.id===v.definition);if(d.parameters)queueMicrotask(()=>openRulesAction(d));else queueMicrotask(()=>APRA.aqProposeLegacy(d));}});
    proposing = true; render();
    const cache = {};
    try { await Promise.all([...new Set(defs.map(typeOf))].map(id => fetchObjects(cache, id))); } finally { proposing = false; }
    openProposal({defs, def0: defs[0], oid0: '', cache});
  },
  async aqProposeLegacy(def){const cache={};await fetchObjects(cache,typeOf(def));openProposal({defs:[def],def0:def,oid0:'',cache});},
};
