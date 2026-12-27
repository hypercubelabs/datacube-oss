import {segment,pagePath} from '../real/api.js';
import {marketplaceRead,marketplaceWrite} from './marketplace.js';
const root='/v1/marketplace';
export const marketplaceAccess={
 async page({signal,cursor,manage=false,limit=100,q,status,mode,listingId}={}){const filters=new URLSearchParams();for(const[name,value]of Object.entries({q,status,mode,listingId}))if(value)filters.set(name,value);return marketplaceRead(pagePath(root+'/access',cursor,limit)+'&manage='+manage+'&'+filters,{signal});},
 async list(options={}){const page=await this.page(options),items=page.items.map(row=>({...row,name:row.listingName,provider:row.providerName,deletedAt:row.status==='Removed'?row.updatedAt:null,canManage:true,requestedAt:row.createdAt}));return {requests:items.filter(r=>r.accessMode==='request'||!['Installed','Removed'].includes(r.status)),installed:items.filter(r=>r.status==='Installed'),removed:items.filter(r=>r.status==='Removed'),nextCursor:page.nextCursor};},
 // An instant product depends on approval when the manager has removed the person's access: the answer says the real state.
 submit(item,draft){return marketplaceWrite(root+'/listings/'+segment(item.id)+'/access',{body:{listingRevision:item.revision,acceptedTerms:!!draft.acceptedTerms,company:draft.company||'',intendedUse:draft.intendedUse||'',additionalComments:draft.additionalComments||''}});},
 transition(id,action,revision){return marketplaceWrite(root+'/access/'+segment(id)+'/'+action,{etag:'"'+revision+'"'});},
};
