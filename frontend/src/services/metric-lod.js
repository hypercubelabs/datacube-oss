// Fine LOD metadata, according to the reference editor's choices.
export const metricLodAggregates=[['SUM','sum'],['AVG','average'],['MIN','minimum'],['MAX','maximum'],['COUNT','count'],['COUNT_DISTINCT','countDistinct'],['MEDIAN','median'],['STDDEV_SAMP','stddev']];
export function metricLodFields(definition){const rows=definition?.fields??definition?.dimensions;return (Array.isArray(rows)?rows:[]).filter(row=>typeof row?.name==='string'&&row.name).map(row=>({value:row.name,label:typeof row.display_name==='string'&&row.display_name?row.display_name:row.name}));}
