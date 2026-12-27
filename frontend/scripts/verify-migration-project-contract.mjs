import {phrase} from '../src/core/i18n.js';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFile} from 'node:fs/promises';
// The actual controller uses the API and protects cross-routing reviews and responses.
const actionSource=await readFile(new URL('../src/actions/migration-project.js',import.meta.url),'utf8');
const id='server-project',parentId='folder-home';
const row={id,parentId,name:'Saved project',sourceDialect:'T-SQL',targetFramework:'SQL',revision:1,sources:[],analyses:[{id:'queued',state:'queued'}]};
const ui={ui:{route:'migration-project',params:{project:id}}},timers=new Map(),writes=[];
let next=0,server=row,session='ana',deferred;
const context=vm.createContext({AbortController,location:{hash:'#/migration-project?project='+id},setTimeout:fn=>{timers.set(++next,fn);return next;},clearTimeout:n=>timers.delete(n)});
const deps={
 '../core/store.js':{S:ui},
 '../core/session-info.js':{sessionInfo:{get:()=>({tenantId:'a',workspaceId:'ws',subjectId:session,groups:[]})}},
 '../core/i18n.js':{phrase,t:k=>k},
 '../services/migration-api.js':{migrationApi:{
  get:async()=>deferred??server,report:async()=>({id:'queued',state:'succeeded'}),
  edit:async(project,body,revision)=>{writes.push({project,body,revision});if(server.revision!==revision)throw Object.assign(new Error('stale'),{status:409});return {...server,...body,revision:revision+1};},
 }},
 '../services/workspace-api.js':{workspaceApi:{roots:async()=>({home:{id:parentId}}),list:async()=>[]}},
 '../shell/render.js':{render(){}},
};
const subject=new vm.SourceTextModule(actionSource,{context});
await subject.link(async name=>{assert.ok(deps[name],name);const values=deps[name],mod=new vm.SyntheticModule(Object.keys(values),function(){for(const [k,v]of Object.entries(values))this.setExport(k,v);},{context});await mod.link(()=>{});return mod;});
await subject.evaluate();
const api=subject.namespace;
await api.loadMigrationProject();
assert.equal(ui.ui.migrationProject.status,'ready');
api.MGI.mgField({dataset:{field:'name'},value:'Unsaved'});
server={...row,revision:2,name:'Changed in another session'};
await [...timers.values()].at(-1)();
await api.MGA.mgSave();
assert.equal(writes[0].revision,1);
assert.equal(ui.ui.migrationProject.error,'migration.conflict');
assert.equal(ui.ui.migrationProject.draft.name,'Unsaved');
let resolve;
deferred=new Promise(done=>{resolve=done;});
const loading=api.loadMigrationProject();
api.cancelMigrationProject();session='bob';resolve(row);await loading;
assert.equal(ui.ui.migrationProject,null);

console.log('Migration controller: revisions and isolation between checked routes.');
