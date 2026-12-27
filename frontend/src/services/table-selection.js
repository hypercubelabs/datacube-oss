import {catalogApi, TABLE_NAME} from './catalog-api.js';
import {sessionInfo} from '../core/session-info.js';

export const tablePathParts = path => {
 const parts=String(path||'').trim().split('.');
 return parts.length===3&&parts.every(part=>TABLE_NAME.test(part))?parts:null;
};
// Selecting metadata does not open the table or request access to physical data.
export async function resolveTableChoice(path,signal){
 const parts=tablePathParts(path);if(!parts)return null;
 const [catalog,schema,table]=parts;
 const row=await catalogApi.selectionTable(catalog,schema,table,signal);
 if(!row||row.name!==table||!row.datasetId||row.datasetRef?.workspaceId!==sessionInfo.get().workspaceId)return null;
 return row?{datasetId:row.datasetId,catalog,schema,table,tablePath:parts.join('.')}:null;
}
