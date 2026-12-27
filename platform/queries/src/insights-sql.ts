// Conservative analysis of the definition performed. Do not confuse co-leitura/UNION with JOIN.
import { findTableReferences, tokenize } from './sqlnames.ts';

export function analyzeInsightsSql(sql:string,rootId?:string):{references:string[];joinPairs:Array<[string,string]>;joinsComplete:boolean} {
  const refs=findTableReferences(sql),tokens=tokenize(sql);
  // Executable SQL already uses internal ids in quotes. Unresolved font does not become user-given.
  const references=[...new Set(refs.filter(r=>r.quotedSingle).map(r=>r.parts[0]!))];
  const words=tokens.filter(t=>t.type==='word').map(t=>t.value.toUpperCase());
  const simple=refs.every(r=>r.quotedSingle)&&words.filter(w=>w==='SELECT').length===1&&!words.some(w=>['WITH','UNION','INTERSECT','EXCEPT','LATERAL','PIVOT','UNPIVOT'].includes(w));
  // A single SELECT block with physical sources: FROM a,b and JOIN are real produtos/joins.
  // Subconsultas/CTEs are explicitly outside the coverage of pairs, never inferred.
  const joinPairs:Array<[string,string]>=[];
  if(simple&&rootId!==undefined){if(references.includes(rootId))for(const other of references)if(other!==rootId)joinPairs.push([rootId,other]);}
  else if(simple&&references.length<=32)for(let a=0;a<references.length;a++)for(let b=a+1;b<references.length;b++)joinPairs.push([references[a]!,references[b]!]);
  return {references,joinPairs,joinsComplete:simple};
}
