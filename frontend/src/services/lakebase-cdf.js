// Datacube Database CDF (DAT-248, CMP-05): the feed of one Postgres schema into lb_<table>_history tables of the Catalog. The server decides
// everything (eligibility, snapshot, streaming); this file only asks. Each Start carries its own Idempotency-Key (kept by the dialog).
import {request,segment} from '../real/api.js';
import {t} from '../core/i18n.js';

export const CDF_ACTIVE=['STARTING','SNAPSHOTTING','STREAMING'];
export const CDF_POLL_MS=6000;
const UC_NAME=/^[a-z0-9][a-z0-9_]{0,62}$/;
const bad=()=>{throw new Error(t('lakebase.error.incompatible'));};
const feed=body=>{if(!body||typeof body.id!=='string'||typeof body.state!=='string'||!body.target||!body.source)bad();return body;};
const feeds=body=>{if(!body||!Array.isArray(body.items))bad();body.items.forEach(feed);return body;};
const tables=body=>{if(!body||!Array.isArray(body.items)||body.items.some(i=>typeof i?.sourceTable!=='string'||typeof i.state!=='string'))bad();return body;};
/** The form fields the server refuses first; the rest (missing destination, schema without CDF tables) comes back as 404, 409 or 422. */
export function cdfDraftError(draft){
 if(!String(draft.sourceSchema??'').trim())return t('lakebase.cdf.error.source');
 if(!UC_NAME.test(String(draft.targetCatalog??'')))return t('lakebase.cdf.error.catalog');
 if(!UC_NAME.test(String(draft.targetSchema??'')))return t('lakebase.cdf.error.schema');
 return '';
}
export const lakebaseCdfApi={
 async list(projectId,branch,signal){return feeds((await request(`/v1/lakebase-cdf-feeds?projectId=${segment(projectId)}&branch=${encodeURIComponent(branch)}`,{signal})).body);},
 async tables(feedItem,signal){return tables((await request(`/v1/lakebase-cdf-feeds/${segment(feedItem.id)}/tables`,{signal})).body);},
 async start({projectId,branch,sourceSchema,targetCatalog,targetSchema},key){
  return feed((await request('/v1/lakebase-cdf-feeds',{method:'POST',body:{projectId,branch,sourceSchema:String(sourceSchema).trim(),targetCatalog,targetSchema},key,timeout:120000})).body);
 },
 async disable(feedItem,key=crypto.randomUUID()){return feed((await request(`/v1/lakebase-cdf-feeds/${segment(feedItem.id)}/disable`,{method:'POST',body:{},etag:`"${feedItem.revision}"`,key,timeout:60000})).body);},
 async catalogs(signal){return (await request('/v1/catalogs',{signal})).body?.items?.map(x=>x.name).filter(Boolean)??[];},
 async schemas(catalog,signal){return (await request(`/v1/catalogs/${segment(catalog)}/schemas`,{signal})).body?.items?.map(x=>x.name).filter(Boolean)??[];}
};
