import {phrase} from '../src/core/i18n.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFile} from 'node:fs/promises';
async function moduleAt(file,deps,globals={}){
 const context=vm.createContext({console,Map,Set,structuredClone,AbortController,URLSearchParams,Date,setTimeout,clearTimeout,queueMicrotask(){},...globals});
 const mod=new vm.SourceTextModule(await readFile(new URL(file,import.meta.url),'utf8'),{context});
 await mod.link(async name=>{const values=deps[name]??(name.endsWith('core/i18n.js')?{phrase}:undefined);assert.ok(values,name);const child=new vm.SyntheticModule(Object.keys(values),function(){for(const [k,v]of Object.entries(values))this.setExport(k,v);},{context});await child.link(()=>{});return child;});await mod.evaluate();return mod.namespace;
}
async function cacheWorld(){let principal={tenantId:'t',workspaceId:'w',subjectId:'a',groups:['reader']},expire;const cache=await moduleAt('../src/core/catalog-cache.js',{'./session-info.js':{sessionInfo:{get:()=>principal}}},{window:{addEventListener:(_name,fn)=>expire=fn}});return {cache,change:p=>principal={...principal,...p},expire:()=>expire()};}
test('metadata cache does not cross sujeito/workspace/tenant or expiration',async()=>{
 const w=await cacheWorld(),cache=w.cache.catalogCache();cache.set('table',{name:'private'});assert.equal(cache.get('table').name,'private');
 for(const p of [{subjectId:'b'},{workspaceId:'other'},{tenantId:'other'}]){w.change(p);assert.equal(cache.get('table'),undefined);cache.set('table',{name:'fresh'});}
 w.expire();assert.equal(cache.get('table'),undefined);
});
test('lineage reads graph (an asset per line), discards old responses and distinguishes vazio/truncamento error',async()=>{
 const w=await cacheWorld(),pending=[];
 const {lineageRows}=await import('../src/services/lineage-assets.js'),{hrefOf}=await import('../src/services/dx-lineage.js');
 const words={'lineage.kind.table':'Table','lineage.seeGraph':'See lineage graph','lineage.kind.pipeline':'Pipeline','lineage.kind.type':'Object type','lineage.kind.app':'Application','lineage.kind.query':'Query'};
 const lineage=await moduleAt('../src/components/lineage-section.js',{'../core/catalog-cache.js':w.cache,'../core/catalog-panel-strings.js':{CATALOG_PANEL_TEXT:{lineageError:'Unable to load lineage',lineageRetry:'Try again',lineageLoading:'Loading',lineageTruncated:'Result truncated'}},'../shell/skeletons.js':{skeleton:()=>'<p>Loading</p>'},'../core/utils.js':{esc:v=>String(v??'')},'./data-quality-views.js':{healthIndicator:()=>''},'../shell/render.js':{render(){}},'../services/lineage-api.js':{DIRECTIONS:[],TYPES:[],PERIODS:[]},'../services/lineage-graph-api.js':{lineageGraph:()=>new Promise((resolve,reject)=>pending.push({resolve,reject}))},'../services/lineage-assets.js':{lineageRows},'../services/dx-lineage.js':{hrefOf},'../core/i18n.js':{phrase,intlLocale:()=>'en',t:k=>words[k]||k}});
 const node=(kind,id,name,extra={})=>({id:`${kind}:${id}`,kind,resourceId:id,workspaceId:'w',name,...extra}),dep=(from,to,relation='dependency')=>({from,to,relation});
 const old=lineage.loadLineage('dataset','same','shared_catalog'),fresh=lineage.loadLineage('dataset','same','shared_catalog');
 pending[1].resolve({nodes:[node('dataset','same','c.s.t'),node('pipeline','p','Fresh pipeline'),node('type','T','Pedido'),{...node('type','T','Pedido'),id:'type:T@v1'},node('app','a','App pedidos')],edges:[dep('pipeline:p','dataset:same'),dep('dataset:same','type:T'),dep('dataset:same','type:T@v1'),dep('type:T','app:a')],truncated:true});await fresh;
 pending[0].resolve({nodes:[node('dataset','same','c.s.t'),node('query','x','stale-private-sentinel')],edges:[dep('dataset:same','query:x','activity')],truncated:false});await old;
 let html=lineage.lineageSection({kind:'dataset',id:'same',catalog:'shared_catalog'});assert.match(html,/Fresh pipeline/);assert.match(html,/pipeline=p/);assert.match(html,/Result truncated/);assert.ok(!html.includes('stale-private'));
 // The object type and the Workshop app that the graph connects to the table appear, each one, below the table.
 assert.match(html,/Object type/);assert.match(html,/App pedidos/);assert.equal(html.match(/>Pedido</g).length,1);assert.ok(!html.includes('Hidden asset'));
 // E6-10: "See lineage graph" opens the Data Lineage focused on the table (by full name when the screen knows it).
 assert.match(html,/<a class="btn" href="#\/lineage\?focus=tbl%3Asame">See lineage graph<\/a>/);assert.match(lineage.lineageSection({kind:'dataset',id:'same',catalog:'shared_catalog',name:'c.s.t'}),/href="#\/lineage\?focus=tbl%3Ac.s.t"/);
 const refused=lineage.loadLineage('dataset','same','shared_catalog');assert.ok(!lineage.lineageSection({kind:'dataset',id:'same',catalog:'shared_catalog'}).includes('Fresh pipeline'));pending[2].reject(Error('Access denied'));await refused;
 html=lineage.lineageSection({kind:'dataset',id:'same',catalog:'shared_catalog'});assert.match(html,/Unable to load lineage/);assert.ok(!html.includes('No lineage data'));assert.match(lineage.lineageSection({kind:'dataset',id:'same',catalog:'shared_catalog',retryAction:'catalogRefresh'}),/data-a="catalogRefresh"/);
 const retry=lineage.loadLineage('dataset','same','shared_catalog');pending[3].resolve({nodes:[node('dataset','same','c.s.t'),node('dataset','up','Recovered table')],edges:[dep('dataset:up','dataset:same')],truncated:false});await retry;html=lineage.lineageSection({kind:'dataset',id:'same',catalog:'shared_catalog'});assert.match(html,/Recovered table/);assert.match(html,/>Table</);assert.match(html,/Upstream/);
 w.change({subjectId:'b'});assert.equal(lineage.lineageCache.get('dataset','same','shared_catalog'),undefined);
});
test('column tags accept long and stable identity; lineage masks do not leave ids/nomes in DTO',async()=>{
 const paths=[];const tags=await moduleAt('../src/services/tags-api.js',{'../core/catalog-panel-strings.js':{CATALOG_PANEL_TEXT:{tagId:'Invalid object'}},'../real/api.js':{segment:encodeURIComponent,pagePath:(path,cursor,limit=20)=>`${path}?${new URLSearchParams({limit:String(limit),...(cursor?{cursor}:{})})}`,request:async path=>{paths.push(path);return {body:{tags:[{key:'domain',value:'Finance'}],revision:1},etag:'"1"'};},change:async()=>({body:{tags:[],revision:2}})}});
 const id='dataset#'+('column'.repeat(30));await tags.tagsApi.get('column',id);assert.equal(paths[0],'/v1/tags/column/'+encodeURIComponent(id));await assert.rejects(tags.tagsApi.get('column','x'.repeat(513)),/Invalid object/);
 const lineage=await moduleAt('../src/services/lineage-api.js',{'../real/api.js':{segment:encodeURIComponent,request:async path=>{paths.push(path);return {body:{items:[{masked:true,id:'private-id',name:'private-name',direction:'upstream'}],truncated:true}};}}});
 const page=await lineage.lineageApi.page('root',{rootKind:'dataset',catalog:'shared',period:'all'});assert.equal(page.truncated,true);assert.ok(!JSON.stringify(page).includes('private-'));assert.match(paths.at(-1),/rootKind=dataset/);assert.match(paths.at(-1),/catalog=shared/);
});
test('quality ignores late result and does not reuse the table among users',async()=>{
 const w=await cacheWorld(),pending=[];
 const quality=await moduleAt('../src/components/data-quality-views.js',{'../core/catalog-panel-strings.js':{CATALOG_PANEL_TEXT:{qualityStatus:'Data quality scan'}},'../core/catalog-cache.js':w.cache,'../core/utils.js':{esc:v=>String(v??'')},'../shell/render.js':{render(){}},'../shell/skeletons.js':{skeleton:()=>'<p>Loading</p>'},'../services/compute-api.js':{computeInfo:{}},'../core/icons.js':{ic:()=>''},'../services/data-quality-api.js':{dataQualityApi:{table:async()=>new Promise((resolve,reject)=>pending.push({resolve,reject}))},STATUS_LABEL:{},REFRESH_RUNNING:[]},'../core/i18n.js':{phrase,intlLocale:()=>'en'}});
 const a=quality.loadQuality('workspace.default.t'),b=quality.loadQuality('workspace.default.t');pending[1].resolve({status:'healthy',privateMarker:'fresh'});await b;pending[0].resolve({status:'unhealthy',privateMarker:'stale'});await a;assert.equal(quality.qualityFor('workspace.default.t').data.privateMarker,'fresh');
 const failed=quality.loadQuality('workspace.default.t');pending[2].reject(Error('Access denied'));await failed;assert.equal(quality.qualityFor('workspace.default.t').data,null);assert.equal(quality.qualityFor('workspace.default.t').status,'error');
 w.change({workspaceId:'other'});assert.equal(quality.qualityFor('workspace.default.t').data,undefined);
});
