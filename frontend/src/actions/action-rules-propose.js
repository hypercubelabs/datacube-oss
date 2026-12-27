import {ACTION_VALUE as av} from '../core/action-value-strings.js';
import {actionsApi} from '../services/actions-api.js';
import {ontologyApi} from '../services/ontology-api.js';
import {rulesProposalBody, proposalError, selectionParameters, actionReadRequirements, readableActionRecord, optionText, optionIndex, optionValue, visibleParameters, isInterfaceParameter, parameterTypes, formGroups, sectionOpens} from '../services/action-rules.js';
import {DX} from '../data/dx-lumina.js';
import {realState, knownObjects} from '../services/dx-real.js';
import {render} from '../shell/render.js';
import {openForm} from './dx-dialog.js';
import {toast} from '../ui/toast.js';
import {isRich,richValueFields,readRichValue,richInputValues,loadMediaFiles} from '../services/ontology-rich-values.js';
import {RICH} from '../core/ontology-rich-strings.js';
import {objectLabel} from '../services/object-label.js';
import {parameterLabel as label,typeLabel} from '../services/action-labels.js';
import {phrase, t as tr} from '../core/i18n.js';
import {localInput} from '../services/lakebase.js';

let generation = 0;
const title=row=>objectLabel(realState.types.find(t=>t.id===row.typeId),row.properties,row.id);
const zone = () => Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
/** Value of a property like the form field writes it (position in the list of options; date and time in the person's spindle). */
export function formValue(p, value) {
  if (value === null || value === undefined || typeof value === 'object') return '';
  if (p.allowedValues?.length) return optionIndex(p, value);
  if (p.column.type === 'timestamp') { const at = new Date(value); return Number.isNaN(+at) ? '' : localInput(at); }
  return String(value);
}
export async function openRulesAction(definition, ids = [], {typeId, binding, values = {}} = {}) {
  const gen = ++generation;
  try {
    // Re-read definition and every selected object; previous route caches never authorize this form.
    const d = await actionsApi.definition(definition.id);
    if (gen !== generation) return;
    if (d.version !== definition.version || !d.parameters) throw new Error(phrase('The action type changed. Reload the page before using it.'));
    if(d.parameters.some(p=>p.kind==='value'&&['media','attachment'].includes(p.column.type)))await loadMediaFiles();
    // Actions on interfaces: the interface parameter accepts objects of all types that implement it (definition list, affectedTypes).
    const typesOf = p => parameterTypes(p, d, realState.types || []);
    const keyOf = p => isInterfaceParameter(p) ? `interface:${p.interfaceId}@${p.interfaceVersion}` : p.typeId;
    const selectionType = typeId || typesOf(selectionParameters(d)[0])[0];
    const matches = selectionParameters(d, selectionType, realState.types || []);
    const selectedParameter = matches.find(p => p.name === binding) || matches.find(p => p.kind === 'objectList') || matches[0];
    const requirements=actionReadRequirements(d);
    if (ids.length && !selectedParameter) throw new Error(phrase('This action does not accept the selected object type.'));
    if (ids.length > 1000) throw new Error(phrase('A proposal accepts at most 1,000 objects.'));
    if (ids.length > 100 && selectedParameter?.kind === 'object') throw new Error(phrase('A batch accepts at most 100 entries.'));
    // One page per type. In the interface, the type that the person does not read is left out of the list; it only fails when no type responds.
    const fetchPage = async (p, query = '', cursors) => {
      const wanted = cursors ? Object.keys(cursors).filter(t => cursors[t]) : typesOf(p);
      const settled = await Promise.allSettled(wanted.map(t => ontologyApi.objects({type: t, q: query, ...(cursors ? {cursor: cursors[t]} : {}), limit: 50})));
      if (settled.length && settled.every(r => r.status === 'rejected')) throw settled[0].reason;
      const next = {...cursors}, rows = [];
      settled.forEach((r, i) => { next[wanted[i]] = r.status === 'fulfilled' ? r.value.nextCursor || null : null; if (r.status === 'fulfilled') rows.push(...r.value.items); });
      return {rows, cursors: next};
    };
    const more = entry => Object.values(entry?.cursors || {}).some(Boolean);
    const cache = {}, selected = [], accepted = new Set(selectedParameter ? typesOf(selectedParameter) : [selectionType]);
    for (const p of selectionParameters(d)) {
      if (cache[keyOf(p)]) continue;
      const page = await fetchPage(p);
      cache[keyOf(p)] = {rows: page.rows, cursors: page.cursors, error: '', query: ''};
    }
    for (const id of ids) {
      const old = knownObjects(selectionType).find(r => r.__oid === id || String(r[realState.types.find(t => t.id === selectionType)?.identifier]) === id);
      const row = await ontologyApi.object(old?.__oid || id);
      if (!accepted.has(row.typeId)) throw new Error(phrase('Select objects of the same type.'));
      if(!readableActionRecord(requirements,selectedParameter.name,row))throw new Error(phrase('This action or its objects are not available to you.'));
      if (!selected.some(r => r.id === row.id)) selected.push(row);
      const rows = cache[keyOf(selectedParameter)].rows;
      if (!rows.some(r => r.id === row.id)) rows.push(row); else rows[rows.findIndex(r => r.id === row.id)] = row;
    }
    if (gen !== generation) return;
    const vals = {binding: selectedParameter?.name || ''};
    for (const p of d.parameters) {
      vals['p_' + p.name] = p.kind === 'objectList' ? [] : p.kind === 'value' && p.column.type === 'boolean' ? '' : '';
      if (p.name in values && p.kind === 'value') vals['p_' + p.name] = values[p.name]?.value ?? values[p.name];
      // List of options: the selector saves the position; the proposal takes the exact value of the definition.
      if (p.kind === 'value' && p.allowedValues?.length) vals['p_' + p.name] = p.name in values ? optionIndex(p, values[p.name]) : '';
      if(p.kind==='value'&&isRich(p.column.type))Object.assign(vals,richInputValues(p.column,values[p.name], 'p_'+p.name+'_rich_'));
      if(p.kind==='value'&&isRich(p.column.type))vals['p_'+p.name+'_mode']=values[p.name]!==undefined?(values[p.name]?.type==='null'?'empty':'value'):p.default?'default':p.required?'value':'empty';
      if(p.kind==='value'&&p.column.nullable===true)vals['clear_'+p.name]=values[p.name]?.type==='null';
      vals['q_' + p.name] = '';
    }
    if (selected.length) vals['p_' + selectedParameter.name] = selectedParameter.kind === 'objectList' ? selected.map(r => r.id) : selected[0].id;
    const timers = new Map(), searches = new Map();
    const failedObjects = ids => {
      const rows = [...selected, ...Object.values(cache).flatMap(entry => entry.rows || [])], names = ids.slice(0, 10).map(id => { const row = rows.find(r => r.id === id); return row ? title(row) : id; });
      return tr('actionForm.failedObjects', {names: names.join('; ') + (ids.length > 10 ? ' ' + tr('actionForm.failedMore', {count: ids.length - 10}) : '')});
    };
    const records = (p, v) => {
      const raw = v['p_' + p.name], chosen = Array.isArray(raw) ? raw : raw ? [raw] : [];
      return chosen.map(id => cache[keyOf(p)]?.rows.find(r => r.id === id)).filter(r=>readableActionRecord(requirements,p.name,r));
    };
    // Current value: The parameter with "property of a chosen object" pattern shows what the object has today. Field that the person has not changed follows empty in
    // the proposal and the server resolves the pattern, with the permission of each property. In batch each object has its value and the field is empty.
    const shownDefaults = {};
    const isBatch = v => selected.length > 1 && d.parameters.find(p => p.name === v.binding)?.kind === 'object';
    const prefill = v => {
      for (const p of d.parameters) {
        if (p.kind !== 'value' || !p.default?.parameter || !p.default.property || isRich(p.column.type)) continue;
        const key = 'p_' + p.name, source = d.parameters.find(x => x.name === p.default.parameter), untouched = (v[key] ?? '') === '' || v[key] === shownDefaults[p.name];
        if (!untouched || p.name in values) continue;
        const record = source?.kind === 'object' && !isBatch(v) ? records(source, v)[0] : null;
        v[key] = shownDefaults[p.name] = formValue(p, record?.properties?.[p.default.property]);
      }
    };
    const unchanged = (p, v) => !!shownDefaults[p.name] && v['p_' + p.name] === shownDefaults[p.name];
    const refreshSelected=async(v,key)=>{
      const ids=new Set(d.parameters.filter(p=>p.kind!=='value'&&keyOf(p)===key).flatMap(p=>{const raw=v['p_'+p.name];return Array.isArray(raw)?raw:raw?[raw]:[];}));
      const rows=[];for(const id of ids)rows.push(await ontologyApi.object(id));return rows;
    };
    // "Show when": the field appears according to the value of a previous parameter (the filled or fixed pattern), as the server checks.
    const controlling = new Set(d.parameters.flatMap(p => p.visibleWhen ? [p.visibleWhen.parameter] : []));
    const controlValues = v => Object.fromEntries(d.parameters.filter(p => controlling.has(p.name)).map(p => [p.name, p.column.nullable === true && v['clear_' + p.name] ? {type: 'null', value: null} : unchanged(p, v) ? undefined : p.allowedValues?.length ? optionValue(p, v['p_' + p.name]) : v['p_' + p.name]]));
    // Sections (DAT-248, Foundry "form sections"): title and description; the section collected opens and closes by a button, and never hides mandatory field without pattern.
    const sectionFields = (g, v, inner) => {
      if (!g.section) return inner;
      if (!inner.length) return [];
      const s = g.section, collapsible = !sectionOpens(s, g.parameters), open = !collapsible || v['open_' + s.id] === true;
      return [{type: 'heading', label: s.displayName}, ...(s.description ? [{type: 'note', label: s.description}] : []), ...(collapsible ? [{key: 'open_' + s.id, label: '', type: 'button', text: tr(open ? 'actionForm.sectionCollapse' : 'actionForm.sectionExpand', {section: s.displayName}), onClick(vals) { vals['open_' + s.id] = !open; }}] : []), ...(open ? inner : [])];
    };
    const fields = v => {
      const bound = d.parameters.find(p => p.name === v.binding), batch = selected.length > 1 && bound?.kind === 'object', shown = visibleParameters(d, controlValues(v), zone());
      return [
        ...(selected.length && matches.length > 1 ? [{key: 'binding', label: phrase('Parameter receiving the selection'), type: 'select', options: matches.map(p => [p.name, label(p)])}] : []),
        ...(batch ? [{type: 'heading', label: phrase`Batch · ${selected.length} entries · one proposal, one approval, one atomic apply`}] : []),
        ...formGroups(d, shown).flatMap(g => sectionFields(g, v, g.parameters.flatMap(p => {
          const key = 'p_' + p.name;
          if (p.kind !== 'value') {
            const entry = cache[keyOf(p)], rows = (entry?.rows || []).filter(r=>readableActionRecord(requirements,p.name,r)), face = isInterfaceParameter(p);
            // Interface: Each object shows its concrete type next to the title.
            const kinds = face ? tr('actionForm.interfaceTypes', {types: typesOf(p).map(typeLabel).join(', ') || p.interfaceId}) : typeLabel(p.typeId);
            return [
              {key, label: `${label(p)} (${kinds})`, type: p.kind === 'objectList' ? 'multiselect' : 'select', req: p.required, options: [...(p.kind === 'object' ? [['', '—']] : []), ...rows.map(r => [r.id, face ? `${title(r)} · ${typeLabel(r.typeId)}` : title(r)])], ...(selected.length && p.name === v.binding ? {lock: batch ? phrase`${selected.length} objects selected; each becomes one batch entry` : phrase('Default from the selected objects')} : {}), hint: entry?.error || (p.kind === 'objectList' ? phrase('Select one or more objects (Ctrl/⌘ or Shift). ') : '') + (more(entry) ? phrase('More objects exist: search to narrow the list.') : phrase('Only objects returned for your session appear here.'))},
              ...(selected.length && p.name === v.binding ? [] : [{key: 'q_' + p.name, label: phrase`Search ${label(p)}`, hint: phrase('Searches the server; selected objects are kept.')}]),
              ...(more(entry) ? [{key: 'more_' + p.name, label: '', type: 'button', text: phrase`Load more ${label(p)}`, async onClick() {
                const k = keyOf(p), now = cache[k];
                try {
                  const page = await fetchPage(p, now.query || '', now.cursors),selectedNow=await refreshSelected(v,k);
                  if (DX.ui.dlg?.vals !== v) return;
                  cache[k].rows = [...new Map([...cache[k].rows, ...page.rows,...selectedNow].map(r => [r.id, r])).values()]; cache[k].cursors = page.cursors;
                } catch (e) { cache[k] = {rows: [], error: proposalError(e)}; }
              }}] : []),
            ];
          }
          const clearing=p.column.nullable===true?[{key:'clear_'+p.name,type:'check',text:av.clearField(label(p)),hint:av.clearHint}]:[];
          if(clearing.length&&v['clear_'+p.name])return clearing;
          if(isRich(p.column.type)){
            const modes=[...(p.default?[['default',RICH.useDefault]]:[]),...(!p.required?[['empty',RICH.leaveEmpty]]:[]),['value',RICH.setValue]],mode=v[key+'_mode']||modes[0][0];
            return [...clearing,...(modes.length>1?[{key:key+'_mode',label:label(p),type:'select',options:modes}]:[]),...(mode==='value'?richValueFields(p.column,v,key+'_rich_',label(p),true):[])];
          }
          const base = {key, label: label(p), req: p.required && !p.default, hint: p.default ? p.default.parameter ? tr(shownDefaults[p.name] ? 'actionForm.currentValue' : 'actionForm.objectDefault') : phrase('Default supplied by the action. Leave blank to use it.') : p.column.type};
          if (p.allowedValues?.length) return [...clearing,{...base, hint: p.default ? base.hint : '', type: 'select', options: [['', p.default ? phrase('Use default') : '—'], ...p.allowedValues.map((o, i) => [String(i), optionText(o)])]}];
          if (p.column.type === 'boolean') return [...clearing,{...base, type: 'select', options: [['', p.default ? phrase('Use default') : '—'], ['true', phrase('True')], ['false', phrase('False')]]}];
          return [...clearing,{...base, type: p.column.type === 'date' ? 'date' : p.column.type === 'timestamp' ? 'datetime-local' : 'text'}];
        }))),
      ];
    };
    prefill(vals);
    openForm({title: d.displayName || d.id, wide: true, pinError: true, vals, fields, label: phrase('Submit proposal'), note: phrase('Nothing is written yet. One proposal, preview, human approval and atomic apply. Limit: 100 entries, 1,000 edits and 1 MiB expanded. A failed entry prevents the whole batch.'),
      onChange(v, key) {
        if (key.startsWith('p_') && controlling.has(key.slice(2))) render();
        if (key === 'binding') {
          const p = d.parameters.find(p => p.name === v.binding);
          v['p_' + p.name] = p.kind === 'objectList' ? selected.map(r => r.id) : selected[0]?.id || '';
        }
        if (key === 'binding' || key.startsWith('p_') && d.parameters.some(p => p.kind === 'object' && 'p_' + p.name === key)) { prefill(v); render(); }
        if (!key.startsWith('q_')) return;
        const name = key.slice(2), p = d.parameters.find(p => p.name === name), query = v[key], k = keyOf(p);
        clearTimeout(timers.get(name)); const seq = (searches.get(name) || 0) + 1; searches.set(name, seq);
        timers.set(name, setTimeout(async () => {
          try {
            const page = await fetchPage(p, query),keep=await refreshSelected(v,k);
            if (gen !== generation || searches.get(name) !== seq || DX.ui.dlg?.vals !== v) return;
            cache[k] = {rows: [...new Map([...keep, ...page.rows].map(r => [r.id, r])).values()], cursors: page.cursors, error: '', query};
          } catch (e) {
            if (gen !== generation || searches.get(name) !== seq || DX.ui.dlg?.vals !== v) return;
            cache[k] = {rows: [], error: proposalError(e)};
            for (const x of d.parameters.filter(x => x.kind !== 'value' && keyOf(x) === k)) v['p_' + x.name] = x.kind === 'objectList' ? [] : '';
          }
          render();
        }, 300));
      },
      async run(v) {
        const bound = d.parameters.find(p => p.name === v.binding), batch = selected.length > 1 && bound?.kind === 'object';
        const valuesOf = () => Object.fromEntries(d.parameters.map(p => [p.name, p.kind === 'value' ? p.column.nullable===true&&v['clear_'+p.name]?{type:'null',value:null}:unchanged(p,v)?undefined:isRich(p.column.type)?v['p_'+p.name+'_mode']==='default'?undefined:v['p_'+p.name+'_mode']==='empty'?{type:'null',value:null}:readRichValue({...p.column,nullable:false},v,'p_'+p.name+'_rich_'):p.allowedValues?.length?optionValue(p,v['p_'+p.name]):v['p_' + p.name] : p.kind === 'objectList' ? records(p, v) : records(p, v)[0]]));
        const base = valuesOf(), entries = batch ? selected.map(row => ({...base, [bound.name]: row})) : [base];
        const made = rulesProposalBody(d, entries, zone()); if (made.error) return made.error;
        try {
          const p = await actionsApi.propose(made.body);
          toast(phrase('Proposal created. It waits for approval.'));
          location.hash = '#/actions?p=' + encodeURIComponent(p.id);
        } catch (e) {
          if (e.status === 404 || e.status === 403) {
            for (const entry of Object.values(cache)) entry.rows = [];
            for (const p of d.parameters.filter(p => p.kind !== 'value')) v['p_' + p.name] = p.kind === 'objectList' ? [] : '';
          }
          // Send criteria: the message of the person who modeled it and, by title, the objects that do not meet it (Problem.objects).
          if (e.status === 422 && e.objects?.length) return `${proposalError(e)} ${failedObjects(e.objects)}`;
          return proposalError(e);
        }
      },
    });
  } catch (e) { if (gen === generation) toast(proposalError(e), true); }
}
