import assert from 'node:assert/strict';
let bytes='',writes=0,network=0;
const initial={version:1,preferences:{theme:'dark'},resources:[
 {id:'local-warehouse',type:'SQL warehouse',name:'Local Warehouse',folder:'Home',owner:'Local user',local:true,status:'Stopped',size:'Small'},
 {id:'readonly-warehouse',type:'SQL warehouse',name:'Readonly Warehouse',folder:'Home',owner:'Local user',local:true,canEdit:false},
 {id:'no-connect',type:'SQL warehouse',name:'No Connect',folder:'Home',owner:'Local user',local:true,canUse:false},
 {id:'private-folder',type:'Folder',folder:'Home',owner:'Local user',private:true},
 {id:'private-child',type:'SQL warehouse',name:'Private Child',folder:'private-folder',owner:'Local user',local:true},
 {id:'orphan-child',type:'SQL warehouse',name:'Orphan Child',folder:'gone',owner:'Local user',local:true},
 {id:'cycle-a',type:'Folder',folder:'cycle-b',owner:'Local user'},
 {id:'cycle-b',type:'Folder',folder:'cycle-a',owner:'Local user'},
 {id:'cycle-child',type:'SQL warehouse',name:'Cycle Child',folder:'cycle-a',owner:'Local user',local:true},
 {id:'foreign',type:'SQL warehouse',name:'Foreign',folder:'Home',owner:'Other user',local:true},
 {id:'monitoring',type:'SQL warehouse',name:'Monitoring',folder:'Home',owner:'Local user',local:true,canMonitor:true}
],queryHistory:[],favorites:[],recents:[],runs:[],catalogs:[],tables:[],folders:[],activity:[]};
bytes=JSON.stringify(initial);globalThis.localStorage={getItem:()=>bytes,setItem:(_,next)=>{bytes=next;writes++;}};globalThis.window={addEventListener(){},dispatchEvent(){}};globalThis.CustomEvent=class{constructor(type){this.type=type;}};globalThis.fetch=()=>{network++;throw new Error('network is forbidden');};
const {store}=await import('../src/core/store.js');
const {computeWarehouses:warehouses}=await import('../src/services/compute-warehouses.js');
const {warehouseMonitoringService:monitoring}=await import('../src/services/warehouse-monitoring.js');
const {warehousePermissionService:permissions}=await import('../src/services/warehouse-permissions.js');
const before=bytes,valid=await warehouses.get('local-warehouse');assert.equal(writes,0);assert.deepEqual(valid.capabilities,{canEdit:true,canStart:true,canStop:true,canMonitor:true,canConnect:true,canManagePermissions:true});assert.equal((await warehouses.config('local-warehouse')).capabilities.canEdit,true);assert.equal(warehouses.connection('local-warehouse').workspaceId,'LOCAL');assert.equal(bytes,before);
for(const id of ['private-child','orphan-child','cycle-child','foreign'])await assert.rejects(warehouses.get(id),/unavailable/);
assert.equal(await warehouses.get('missing'),null);assert.equal(warehouses.getCurrent('missing'),null);assert.equal(warehouses.getCurrent('local-starter-warehouse').capabilities.canConnect,true);
const listed=await warehouses.list();assert(!listed.some(row=>['Private Child','Orphan Child','Cycle Child','Foreign'].includes(row.name)));assert.equal(bytes,before);
store.update(data=>data.resources.push({id:'visibility-private',type:'SQL warehouse',name:'Visibility private',folder:'Home',owner:'Local user',local:true,visibility:'private'},{id:'foreign-creator',type:'SQL warehouse',name:'Foreign creator',folder:'Home',creator:'Other user',local:true},{id:'remote-local-flag',type:'SQL warehouse',name:'Remote flag',folder:'Home',owner:'Local user',local:false},{id:'invalid-visibility',type:'SQL warehouse',name:'Invalid visibility',folder:'Home',owner:'Local user',local:true,visibility:{private:true}}));for(const id of ['visibility-private','foreign-creator','remote-local-flag'])await assert.rejects(warehouses.get(id),/unavailable/);await assert.rejects(warehouses.get('invalid-visibility'),/Unsupported warehouse visibility/);
store.update(data=>data.resources=data.resources.filter(row=>row.id!=='invalid-visibility'));const createFields={name:'Created locally',size:'Small',autoStopEnabled:true,autoStopMinutes:10,minClusters:1,maxClusters:1,tags:[],channel:'CHANNEL_NAME_CURRENT'};assert.equal(warehouses.save(createFields).capabilities.canEdit,true);store.update(data=>data.preferences.canEdit=false);assert.throws(()=>warehouses.save({...createFields,name:'Blocked create'}),/read-only/);store.update(data=>delete data.preferences.canEdit);
assert.throws(()=>warehouses.setRunning('readonly-warehouse',true),/read-only/);assert.throws(()=>warehouses.connection('no-connect'),/read-only/);await assert.rejects(permissions.get('private-child'),/unavailable/);
const noWrite=bytes;const noWriteCount=writes;const deniedMonitor=await warehouses.get('monitoring');assert.equal(deniedMonitor.capabilities.canMonitor,true);const pending=monitoring.get('monitoring');setTimeout(()=>store.update(data=>{data.resources.find(row=>row.id==='monitoring').canMonitor=false;}),130);await assert.rejects(pending,/monitoring is unavailable/);assert.equal(network,0);assert(writes===noWriteCount+1);assert.notEqual(bytes,noWrite);
const duplicateBefore=bytes,duplicateWrites=writes;store.update(data=>data.resources.push({id:'local-warehouse',type:'Query',name:'Duplicate'}));await assert.rejects(warehouses.get('local-warehouse'),/ambiguous/);assert.equal(network,0);assert.equal(writes,duplicateWrites+1);assert.notEqual(bytes,duplicateBefore);
// Integration refusals: private flags retain priority over recoverable context errors.
const {queryHistory}=await import('../src/services/query-history.js');
const {executeSQL}=await import('../src/services/sql.js');
store.update(data=>{data.resources=structuredClone(initial.resources);data.preferences={theme:'dark'};data.queryHistory=[];});
const pure=async fn=>{const oldBytes=bytes,oldWrites=writes;try{return await fn();}finally{assert.equal(bytes,oldBytes);assert.equal(writes,oldWrites);}};
const now=new Date().toISOString(),run=(id,warehouseId)=>({id,warehouseId,local:true,owner:'Local user',startedAt:now,status:'Succeeded',sql:'SELECT 1',localPreview:{version:1,kind:'literal',sourceId:null,rowCount:1}});
store.update(data=>{data.resources.push({id:'private-orphan',type:'SQL warehouse',name:'Do not expose',owner:'Local user',private:true,folder:'gone'}, {id:'private-trashed-parent',type:'Folder',private:true,deletedAt:now,folder:'Home'},{id:'private-trashed-child',type:'SQL warehouse',name:'Do not expose either',owner:'Local user',folder:'private-trashed-parent'},{id:'parent-orphan',type:'Folder'},{id:'child-of-parent-orphan',type:'SQL warehouse',owner:'Local user',folder:'parent-orphan'});data.queryHistory.push(run('private-orphan-run','private-orphan'),run('private-trash-run','private-trashed-child'),run('foreign-run','foreign'),run('orphan-run','orphan-child'));});
for(const id of ['private-orphan','private-trashed-child'])await pure(()=>assert.rejects(warehouses.get(id),error=>error.code==='WAREHOUSE_PRIVATE'));
await pure(()=>assert.rejects(warehouses.get('child-of-parent-orphan'),error=>error.code==='WAREHOUSE_ORPHAN'));
for(const id of ['private-orphan-run','private-trash-run','foreign-run'])await pure(()=>assert.rejects(queryHistory.get(id),/unavailable/));
await pure(async()=>{const value=await queryHistory.get('orphan-run');assert.equal(value.statementText,null);assert.equal(value.profileAvailable,false);const list=await queryHistory.list();assert(!list.rows.some(row=>row.name.includes('Do not expose')));assert(!list.rows.some(row=>['private-orphan-run','private-trash-run','foreign-run'].includes(row.id)));});
for(const rootId of ['Home','Workspace']){store.update(data=>data.resources.push({id:rootId,type:'Folder',folder:rootId==='Workspace'?null:'workspace-users',private:true}));await pure(()=>assert.rejects(warehouses.get('local-warehouse'),error=>error.code==='WAREHOUSE_PRIVATE'));await pure(()=>assert.throws(()=>warehouses.save({...createFields,name:'Denied by '+rootId})));store.update(data=>data.resources=data.resources.filter(row=>row.id!==rootId));}
store.update(data=>data.preferences.readOnly=true);await pure(()=>assert.throws(()=>warehouses.save({...createFields,name:'Denied preference readonly'}),/read-only/));store.update(data=>delete data.preferences.readOnly);
store.update(data=>data.resources.push({id:'Home',type:'Query',folder:'workspace-users'}));await pure(()=>assert.throws(()=>warehouses.save({...createFields,name:'Denied wrong destination type'})));store.update(data=>data.resources=data.resources.filter(row=>row.id!=='Home'));
store.update(data=>data.resources.push({id:'Home',type:'Folder',folder:'workspace-users',canMonitor:false,canUse:false}));const limited=warehouses.save({...createFields,name:'Inherited limited create'});assert.equal(limited.capabilities.canMonitor,false);assert.equal(limited.capabilities.canConnect,false);store.update(data=>data.resources=data.resources.filter(row=>row.id!=='Home'));
store.update(data=>data.resources.push({id:'active-private-query',type:'Query',name:'Active private',folder:'Home',owner:'Local user',private:true}));
const active=executeSQL('SELECT 1',{warehouseId:'local-warehouse',resourceId:'active-private-query',delayMs:700});
await pure(async()=>{const result=await monitoring.get('local-warehouse');assert.equal(result.summary.running,0);assert(result.series.every(point=>point.running===0));});await active;
assert.equal(network,0);
console.log('Warehouse access contract passed: local capabilities, inherited privacy, creation denial, identity, metadata-only orphan history, pending activity redaction, read purity and zero network.');
