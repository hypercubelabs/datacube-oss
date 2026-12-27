// Merge the two local preview origins without mutating either input or losing opaque extensions.
export function mergeLegacyState(prior,current){
 if(prior?.version!==1||!Array.isArray(prior.resources))throw new Error('Unsupported legacy data version');
 const key=item=>item.id!==undefined?`id:${item.id}`:`value:${JSON.stringify(item)}`;
 const merge=(before,after)=>[...before.filter(item=>!after.some(value=>key(value)===key(item))),...after];
 const merged={...prior,...current,resources:merge(prior.resources,current.resources),favorites:[...new Set([...(prior.favorites||[]),...current.favorites])],preferences:{...prior.preferences,...current.preferences,groups:{...prior.preferences?.groups,...current.preferences?.groups}},migrations:{...prior.migrations,...current.migrations,legacyPreviewImportedAt:new Date().toISOString()}};
 for(const name of ['recents','runs','queryHistory','activity','catalogs','tables','folders'])merged[name]=merge(prior[name]||[],current[name]||[]);
 return merged;
}
