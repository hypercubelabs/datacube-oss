import {esc} from '../core/utils.js';
import {RICH as t} from '../core/ontology-rich-strings.js';
import {richDefinitions} from '../services/ontology-rich-api.js';
import {richLabel,sameRichShape} from '../services/ontology-rich-fields.js';
import {head, field, empty, searchBox, badge} from './dx-kit.js';
import {skeleton} from '../shell/skeletons.js';
import {intlLocale} from '../core/i18n.js';

export function columnSummary(column) {
  if (!column) return '—';
  if (column.type === 'array') return `${t.array} · ${richLabel(column.elementType.type)}`;
  if (column.type === 'struct') return `${t.struct} · ${column.fields.map(field => field.name).join(', ')}`;
  return richLabel(column.type);
}
const sameShape = sameRichShape;
function referenceSelect(kind, ref, column) {
  const items=richDefinitions[kind].filter(item=>sameShape(item.column,column));
  const list=items.map(item=>({ref:item.ref,label:`${item.name||item.displayName||item.ref.id} · ${item.ref.version}`}));
  if(ref&&!list.some(item=>JSON.stringify(item.ref)===JSON.stringify(ref)))list.unshift({ref,label:`${ref.id} · ${ref.version}`});
  return `<select class="dx-input" name="${kind==='shared'?'sharedProperty':'valueType'}"><option value="">${t.noDefinition}</option>${list.map(item=>`<option value="${esc(JSON.stringify(item.ref))}" ${JSON.stringify(ref)===JSON.stringify(item.ref)?'selected':''}>${esc(item.label)}</option>`).join('')}</select>`;
}
export function propertyDefinitionFields(property) {
  const column=property.column;
  const shared=richDefinitions.shared.find(item=>item.ref.id===property.sharedProperty?.id&&item.ref.version===property.sharedProperty?.version);
  return `<p class="dx-mute">${t.exclusiveDefinitions}</p>${field(t.sharedProperty,referenceSelect('shared',property.sharedProperty,column))}${property.sharedProperty?`<p class="dx-mute">${t.sharedMetadataHint}</p>${shared?.valueType?`<p class="dx-mute">${esc(t.inheritedValueType(shared.valueType))}</p>`:''}`:''}${field(t.valueType,referenceSelect('values',property.valueType,column))}${column?.type==='struct'?`<h4>${t.fields}</h4><dl class="dx-kv">${column.fields.map(entry=>`<dt>${esc(entry.name)}</dt><dd>${esc(columnSummary(entry.type))}${entry.nullable?'':` · ${t.nullable}: false`}</dd>`).join('')}</dl>`:column?.type==='array'?`<p>${t.elementType}: ${esc(columnSummary(column.elementType))}</p>`:''}`;
}
export function definitionPage(kind) {
  const shared=kind==='shared',title=shared?t.shared:t.valueTypes;
  const actions=`<button class="btn" data-a="dxRichRefresh">${t.refresh}</button><button class="btn primary" data-a="dxRichNew" data-kind="${shared?'shared':'values'}">${shared?t.sharedNew:t.valueTypeNew}</button>`;
  const header=head(title,{icon:shared?'globe':'list',actions});
  if(richDefinitions.status==='loading')return header+skeleton('list');
  if(richDefinitions.status==='error')return header+empty(title,richDefinitions.error);
  const query=richDefinitions.query.toLowerCase(),items=richDefinitions[shared?'shared':'values'].filter(item=>`${item.name||item.displayName} ${item.ref.id} ${item.description||''}`.toLowerCase().includes(query));
  return `${header}${searchBox(richDefinitions.query,t.search,'dxRichQuery','rich-q')}${items.length?`<div class="dx-table" style="--cols:minmax(180px,2fr) minmax(140px,1.4fr) 90px minmax(140px,1fr) 80px"><div class="dx-tr h"><span>${t.name}</span><span>${t.baseType}</span><span>${t.version}</span><span>${t.updated}</span><span></span></div>${items.map(item=>`<div class="dx-tr"><span><strong>${esc(item.name||item.displayName)}</strong><small>${esc(item.description||item.ref.id)}</small></span><span>${esc(columnSummary(item.column))}</span><span>${badge(item.ref.version,'gray')}</span><span>${esc(new Date(item.updatedAt).toLocaleString(intlLocale()))}</span><span><button class="btn dx-sm" data-a="dxRichEdit" data-kind="${shared?'shared':'values'}" data-id="${esc(item.ref.id)}">${t.edit}</button></span></div>`).join('')}</div>`:empty(title,t.empty)}`;
}
