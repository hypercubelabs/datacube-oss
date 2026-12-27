// All callers receive only properties already filtered by the object API.
export function objectLabel(type,properties,fallback=''){
  const key=type?.titleProperty||type?.properties?.find(p=>p.type==='string'&&p.name!==type.identifier)?.name||type?.props?.find(p=>p.title)?.key;
  const scalar=value=>value!==null&&value!==undefined&&typeof value!=='object'&&String(value).trim()!=='';
  const value=properties?.[key],identifier=properties?.[type?.identifier];
  return String(scalar(value)?value:scalar(identifier)?identifier:fallback);
}
