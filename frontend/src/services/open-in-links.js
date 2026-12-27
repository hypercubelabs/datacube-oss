// Addresses of "Open in Map" and "Open in Vertex" (menu "Open in..." of the object, type and Explorer), pure for testing.
// item id: type = id of type; object = "<type>/<key or object id>". The Map only opens types with latitude and longitude (isGeo).
const query = values => new URLSearchParams(values).toString();
const split = id => { const i = String(id).indexOf('/'); return i < 0 ? null : {type: id.slice(0, i), key: id.slice(i + 1)}; };

export function mapOpenHref(kind, id, isGeo) {
  if (kind === 'type') return isGeo(id) ? '#/map?' + query({t: id}) : null;
  if (kind !== 'object') return null;
  const o = split(id);
  return o && o.key && isGeo(o.type) ? '#/map?' + query({t: o.type, id: o.key}) : null;
}

export function vertexOpenHref(kind, id) {
  if (kind === 'type') return '#/vertex?' + query({t: id});
  if (kind !== 'object') return null;
  const o = split(id);
  return o && o.key ? '#/vertex?' + query({t: o.type, id: o.key}) : null;
}
