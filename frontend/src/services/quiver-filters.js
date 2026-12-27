// Filters of a Quiver card in the form: a set of fields per filter (fprop0, fop0, fval0, ...) and an empty line at the
// end to add another. The guard card all filters (Object Explorer's Open in Quiver brings several); edit the title or a
// filter cannot lose the others. Pure, for testing.

/** Filters saved on the card -> form values. */
export function filterVals(query) {
  const filters = query?.filters ?? [], vals = {filterCount: filters.length};
  filters.forEach((f, i) => Object.assign(vals, {['fprop' + i]: f.property, ['fop' + i]: f.operator, ['fval' + i]: String(f.value?.value ?? '')}));
  return vals;
}

/** Form fields for the properties of the type. Switching the type releases filters whose property does not exist in it. */
export function filterFields(v, type, {operators, max, text}) {
  const props = type?.properties ?? [], fields = [];
  v.filterCount = Math.max(0, v.filterCount || 0);
  for (let i = 0; i < v.filterCount; i++) if (v['fprop' + i] && !props.some(p => p.name === v['fprop' + i])) v['fprop' + i] = '';
  if (v['fprop' + v.filterCount]) v.filterCount++;
  const used = filtersOf(v).length;
  for (let i = 0; i <= v.filterCount; i++) {
    const chosen = !!v['fprop' + i];
    if (!chosen && (i < v.filterCount || used >= max)) continue;
    fields.push({key: 'fprop' + i, label: fields.length ? text.and : text.on, type: 'select', options: [['', text.none], ...props.map(p => [p.name, p.displayName || p.name])]});
    if (!chosen) continue;
    v['fop' + i] ||= 'eq';
    fields.push({key: 'fop' + i, label: text.operator, type: 'select', options: operators}, {key: 'fval' + i, label: text.value, req: true});
  }
  return fields;
}

/** Form values -> card filters, in the order they appear. */
export function filtersOf(v) {
  const out = [];
  for (let i = 0; i <= (v.filterCount || 0); i++) if (v['fprop' + i]) out.push({property: v['fprop' + i], operator: v['fop' + i] || 'eq', value: v['fval' + i]});
  return out;
}
