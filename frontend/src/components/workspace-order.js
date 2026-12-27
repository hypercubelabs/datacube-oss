// Order of the Workspace root, shared by the tree and the list: Users, Repos, Shared. Repos is the real system folder (role repos, DAT-248 WSP-01);
// the disabled row only stands in for it when the server has not created it yet.
const REPOS={id:'virtual-repos',virtual:'repos',kind:'folder',type:'Folder',name:'Repos',role:null,disabled:true,canEdit:false,canCreate:false};
const ROOT_ORDER={users:0,virtual:1,shared:2};
export function withRepos(items,parent){
 if(parent.role!=='root')return items;
 const all=items.some(row=>row.virtual==='repos'||row.role==='repos')?items:[...items,REPOS],rank=row=>row.virtual||row.role==='repos'?ROOT_ORDER.virtual:ROOT_ORDER[row.role]??3;
 return all.map((row,index)=>[row,index]).sort((a,b)=>rank(a[0])-rank(b[0])||a[1]-b[1]).map(pair=>pair[0]);
}
