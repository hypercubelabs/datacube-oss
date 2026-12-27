// Which query does the SQL Editor open when the route does not say which one (#/sql-editor). As in the reference, the last query
// opened returns (the active tab, the saved preference or another query tab); only when there is no new query is born.
export function sqlEditorTarget({activeId,saved,tabs=[],isQuery}){
 const query=id=>typeof id==='string'&&!!id&&isQuery(id);
 if(query(activeId))return {open:activeId};
 if(query(saved))return {open:saved};
 const tab=[...tabs].reverse().find(query);if(tab)return {open:tab};
 if(typeof saved==='string'&&saved&&saved.length<=200)return {fetch:saved};
 return {fresh:true};
}
// The last query is not loaded: search on the server. Whether it is missing or no longer visible (404/403), opens a new one;
// any other failure goes up to the screen show the error without creating anything.
export async function reopenSaved(id,open){
 try{await open(id);return 'open';}
 catch(error){if(error?.status===404||error?.status===403)return 'fresh';throw error;}
}
