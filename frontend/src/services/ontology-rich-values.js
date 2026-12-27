import {phrase} from '../core/i18n.js';
import {RICH as t} from '../core/ontology-rich-strings.js';
import {toTyped, fromTyped} from './typed-values.js';
import {isRich} from './ontology-rich-fields.js';
import {catalogApi} from './catalog-api.js';
import {volumesApi} from './volumes-api.js';
import {request, segment} from '../real/api.js';
import {esc} from '../core/utils.js';

export const mediaFiles = {status: 'idle', items: [], error: ''};
export async function loadMediaFiles(signal) {
  mediaFiles.status = 'loading'; mediaFiles.items = []; mediaFiles.error = '';
  try {
    const result = [];
    for (const catalog of await catalogApi.listCatalogs({signal})) for (const schema of await catalogApi.listSchemas(catalog.id, {signal})) {
      let volumes;
      try { volumes = await volumesApi.list(catalog.id, schema.name, signal); } catch (error) { if ([403,404].includes(error.status)) continue; throw error; }
      for (const volume of volumes) {
        // Read the authorized ref; never manufacture tenant/workspace scope in the client.
        const current = (await request(`/v1/volumes/${segment(volume.volumeId)}`, {signal})).body;
        const folders = ['']; let browsed = 0;
        while (folders.length && browsed++ < 100 && result.length < 1000) {
          const folder = folders.shift(); let cursor;
          do {
            const page = await volumesApi.entries(volume.volumeId, folder, {cursor, signal});
            for (const entry of page.items) {
              if (entry.kind === 'directory' && entry.path.split('/').length < 8) folders.push(entry.path);
              else if (entry.kind === 'file'&&entry.digest) result.push({key: `${volume.volumeId}:${entry.path}:${entry.digest}`, label: `${volume.fullName} / ${entry.path}`, volume: current.ref, revision: current.revision, path: entry.path, contentType: entry.contentType,digest:entry.digest});
            }
            cursor = page.nextCursor;
          } while (cursor && result.length < 1000);
        }
      }
    }
    if (!signal?.aborted) { mediaFiles.items = result; mediaFiles.status = 'ready'; }
  } catch { if (!signal?.aborted) { mediaFiles.items = []; mediaFiles.status = 'error'; mediaFiles.error = t.noAccess; } }
}

export function richInputValues(column, typed, prefix) {
  const out = {};
  if (column.type === 'struct') for (const field of column.fields) Object.assign(out, richInputValues({...field.type, nullable: field.nullable}, typed?.value?.[field.name], `${prefix}${field.name}_`));
  else if (column.type === 'array') {
    out[prefix + 'count'] = String(Array.isArray(typed?.value)?typed.value.length:1);
    (Array.isArray(typed?.value) ? typed.value : []).forEach((item, i) => Object.assign(out, richInputValues(column.elementType, item, `${prefix}${i}_`)));
  } else if (['media','attachment'].includes(column.type)) out[prefix + 'file'] = typed?.value?.volume ? `${typed.value.volume.id}:${typed.value.path}:${typed.value.digest}` : '';
  else out[prefix + 'value'] = fromTyped(typed);
  return out;
}

export function richValueFields(column, values, prefix, label = t.value, required = false) {
  if (column.type === 'struct') return [{type: 'heading', label}, ...column.fields.flatMap(field => richValueFields({...field.type, nullable: field.nullable}, values, `${prefix}${field.name}_`, field.name, !field.nullable))];
  if (column.type === 'array') {
    const count = Math.min(100, Math.max(0, Number(values[prefix + 'count']??1)));
    const total=Number(values[prefix+'count']??1);
    return [{type: 'heading', label}, {key: prefix + 'count', label: t.itemCount, type: 'select', options: [...Array.from({length: 101}, (_, i) => String(i)),...(total>100?[String(total)]:[])],hint:total>100?t.listTooLong:''}, ...Array.from({length: count}, (_, i) => richValueFields(column.elementType, values, `${prefix}${i}_`, t.item(i + 1), true)).flat()];
  }
  if (['media','attachment'].includes(column.type)) {
    const allowed = column.allowedVolumeIds || [], files = mediaFiles.items.filter(file => !allowed.length || allowed.some(ref => ref.id === file.volume.id));
    return [{key: prefix + 'file', label, type: 'select', options: [['', t.chooseFile], ...files.map(file => [file.key, file.label])], req: required, hint: mediaFiles.error || (!files.length ? t.noFiles : '')}];
  }
  return [{key: prefix + 'value', label, req: required, type: column.type === 'boolean' ? 'select' : column.type === 'date' ? 'date' : column.type === 'timestamp' ? 'datetime-local' : 'text', ...(column.type === 'boolean' ? {options: [['','—'],['true',phrase('True')],['false',phrase('False')]]} : {}), ...(column.type === 'geometry' ? {hint: t.geometryHint} : {})}];
}

export function readRichValue(column, values, prefix) {
  if (column.type === 'struct') return {type: 'struct', value: Object.fromEntries(column.fields.map(field => [field.name, readRichValue({...field.type, nullable: field.nullable}, values, `${prefix}${field.name}_`)]))};
  if (column.type === 'array') {const count=Number(values[prefix+'count'])||0;if(count>100)throw new Error(t.listTooLong);return {type:'array',value:Array.from({length:count},(_,i)=>readRichValue({...column.elementType,nullable:false},values,`${prefix}${i}_`))};}
  if (['media','attachment'].includes(column.type)) {
    const file = mediaFiles.items.find(file => file.key === values[prefix + 'file']);
    if (!file) { if(values[prefix+'file'])throw new Error(t.fileChanged); if (column.nullable) return {type:'null',value:null}; throw new Error(t.chooseFile); }
    return {type: column.type, value: {volume: file.volume, path: file.path, revision: file.revision,digest:file.digest}};
  }
  const raw = values[prefix + 'value'];
  if ((raw === '' || raw === undefined) && column.nullable) return {type:'null',value:null};
  if (column.type === 'geometry') return {type:'geometry',encoding:'wkt',crs:column.crs,value:String(raw || '')};
  return toTyped(column.type, raw);
}

export function richValueHtml(value, depth = 0) {
  if (depth > 8 || value == null) return '—';
  if (value && typeof value === 'object' && 'type' in value && 'value' in value) return richValueHtml(value.value, depth + 1);
  if (Array.isArray(value)) return `<ol>${value.slice(0,100).map(item => `<li>${richValueHtml(item, depth + 1)}</li>`).join('')}</ol>${value.length>100?`<small>${t.showingItems(100,value.length)}</small>`:''}`;
  if (typeof value === 'object' && value.volume && value.path) return `<button class="btn dx-sm" data-a="dxRichOpenFile" data-volume="${esc(value.volume.id)}" data-path="${esc(value.path)}">${esc(value.path.split('/').pop())}</button>`;
  if (typeof value === 'object') return `<dl class="dx-kv">${Object.entries(value).slice(0,100).map(([name,item]) => `<dt>${esc(name)}</dt><dd>${richValueHtml(item,depth + 1)}</dd>`).join('')}</dl>`;
  return esc(String(value));
}

export {isRich};
