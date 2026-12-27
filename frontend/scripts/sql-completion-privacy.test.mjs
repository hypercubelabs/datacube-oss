import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFile} from 'node:fs/promises';
import {catalogCompletions,sqlCompletionContext} from '../src/services/sql-completion.js';
import {SQL_COMPLETION} from '../src/core/sql-completion-strings.js';
const context={catalog:'workspace',schema:'default'};
const api={listCatalogs:async()=>[{name:'workspace'}],listSchemas:async()=>[{name:'default'}],listTables:async()=>[{name:'orders'}],completionColumns:async()=>[{name:'id',type:'string'},{name:'amount',type:'decimal'}]};
const complete=(sql,extra={})=>catalogCompletions({sql:sql.replace('|',''),offset:sql.indexOf('|'),context,api,...extra});
test('authorised catalog: context relativo/aliases/aspas, without fixture and hidden columns',async()=>{
 assert.deepEqual((await complete('SELECT * FROM workspace.|')).items.map(x=>x.label),['default']);
 assert.deepEqual((await complete('SELECT * FROM workspace.default.|')).items.map(x=>x.label),['orders']);
 assert.deepEqual((await complete('SELECT default.orders.| FROM default.orders')).items.map(x=>x.label),['id','amount']);
 assert.deepEqual((await complete('SELECT default.orders.|')).items.map(x=>x.label),['id','amount']);
 const seen=[];const result=await complete('SELECT o.| FROM orders AS o',{api:{...api,completionColumns:async(...parts)=>{seen.push(parts.slice(0,3));return [{name:'id',type:'string'}];}}});assert.deepEqual(seen,[['workspace','default','orders']]);assert.deepEqual(result.items.map(x=>x.label),['id']);assert.equal(result.items[0].insertText,'"id"');
 assert.equal((await complete('SELECT * FROM |')).items.some(x=>x.label==='secret_table'),false);
 for(const sql of ['SELECT (SELECT a.| FROM inner_table a) FROM outer_table a','SELECT (SELECT a.| FROM first_table a), (SELECT 1 FROM sibling_table a)']){const seen=[];await complete(sql,{api:{...api,completionColumns:async(...parts)=>{seen.push(parts[2]);return [];}}});assert.equal(seen.length,1);assert.ok(['inner_table','first_table'].includes(seen[0]));}
 for(const operator of ['UNION ALL','INTERSECT','EXCEPT'])for(const [sql,expected] of [[`SELECT a.id FROM first_table a ${operator} SELECT a.| FROM second_table a`,'second_table'],[`SELECT a.| FROM first_table a ${operator} SELECT a.id FROM second_table a`,'first_table']]){const seen=[];await complete(sql,{api:{...api,completionColumns:async(...parts)=>{seen.push(parts[2]);return [];}}});assert.deepEqual(seen,[expected]);}
 const quoted=await complete('SELECT o.| FROM orders o',{api:{...api,completionColumns:async()=>[{name:'odd"name',type:'string'}]}});assert.equal(quoted.items[0].insertText,'"odd""name"');
});
test('current refusal removes nomes/colunas; previous replies did not see fallback',async()=>{
 assert.ok((await complete('SELECT o.| FROM orders o')).items.length);
 const refused=async()=>{throw Object.assign(new Error('hidden'),{status:404});};assert.deepEqual((await complete('SELECT o.| FROM orders o',{api:{...api,completionColumns:refused}})).items,[]);
 assert.deepEqual((await complete('SELECT * FROM |',{api:{...api,listCatalogs:refused,listSchemas:refused,listTables:refused}})).items,[]);
});
test('comments/literal and other status do not provide local names',async()=>{
 for(const sql of ["SELECT 'secret|text'",'SELECT 1 -- secret|','SELECT /* nested /* x */ secret| */ 1','SELECT $$secret|$$'])assert.equal(sqlCompletionContext(sql.replace('|',''),sql.indexOf('|')),null);
 const c=sqlCompletionContext('SELECT x. FROM public x; SELECT y. FROM private y',32);assert.ok(c.sources.every(x=>x.parts[0]!=='public'));
 assert.deepEqual(sqlCompletionContext('SELECT d. FROM orders d',9).qualifiers,['d']);
 const nested='SELECT (SELECT a. FROM orders a), (SELECT x FROM sibling a) FROM outer_table a';const refs=sqlCompletionContext(nested,nested.indexOf('a.')+2).sources;assert.ok(refs.some(s=>s.parts[0]==='orders'));assert.ok(!refs.some(s=>s.parts[0]==='sibling'));
 assert.equal(sqlCompletionContext('SELECT * FROM "workspace".',26).qualifiers[0],'workspace');
});
test('cancellation discards metadata arriving late',async()=>{
 let release;const pending=new Promise(r=>release=r),controller=new AbortController();const result=complete('SELECT o.| FROM orders o',{signal:controller.signal,api:{...api,completionColumns:async()=>{await pending;return [{name:'private',type:'string'}];}}});controller.abort();release();await assert.rejects(result,/abort/i);
});
test('provider does not show previous session/contexto/documento response',async()=>{
 let provider,subject='a',version=1,resource={type:'Query',remote:{context:{...context}}},gate,started;
 const deps={'../services/sql-completion.js':{catalogCompletions,sqlCompletionContext},'../services/catalog-api.js':{catalogApi:api},'../core/session-info.js':{sessionInfo:{get:()=>({tenantId:'t',workspaceId:'w',subjectId:subject,groups:[]})}},'../core/sql-completion-strings.js':{SQL_COMPLETION}};
 const runtime=vm.createContext({console,AbortController,setTimeout,clearTimeout});const mod=new vm.SourceTextModule(await readFile(new URL('../src/ui/sql-completion-provider.js',import.meta.url),'utf8'),{context:runtime});
 await mod.link(async name=>{const values=deps[name];assert.ok(values,name);const child=new vm.SyntheticModule(Object.keys(values),function(){for(const[k,v]of Object.entries(values))this.setExport(k,v);},{context:runtime});await child.link(()=>{});return child;});await mod.evaluate();
 const monaco={languages:{CompletionItemKind:{Field:1,Struct:2,Module:3,Snippet:4,Keyword:5},registerCompletionItemProvider:(_language,p)=>{provider=p;}}};
 mod.namespace.registerSqlCompletions(monaco,{resourceForModel:()=>resource,snippets:()=>[],api:{...api,listCatalogs:async()=>{started();await gate;return [{name:'workspace'}];}}});
 const model={getValue:()=> 'SELECT o. FROM orders o',getOffsetAt:()=>9,getVersionId:()=>version,getPositionAt:n=>({lineNumber:1,column:n+1}),getLineContent:()=> 'SELECT o. FROM orders o',isDisposed:()=>false};
 for(const change of [()=>subject='b',()=>resource={...resource,remote:{context:{catalog:'other',schema:'default'}}},()=>version++]){let release,ready;gate=new Promise(r=>release=r);const wait=new Promise(r=>ready=r);started=ready;const result=provider.provideCompletionItems(model,{lineNumber:1,column:10},{},{});await wait;change();release();assert.equal((await result).suggestions.length,0);}
});

test('server snippets: placeholders and discard after person change or refusal, without fallback',async()=>{
 let provider,subject='ana',release,started,fail=false,typed='where_',trigger='where_amount';
 const resource={type:'Query',remote:{context:{...context}}},code='WHERE amount > ${1:100}';
 const deps={'../services/sql-completion.js':{catalogCompletions,sqlCompletionContext},'../services/catalog-api.js':{catalogApi:api},'../core/session-info.js':{sessionInfo:{get:()=>({tenantId:'t',workspaceId:'w',subjectId:subject,groups:[]})}},'../core/sql-completion-strings.js':{SQL_COMPLETION}};
 const runtime=vm.createContext({AbortController,setTimeout,clearTimeout});const mod=new vm.SourceTextModule(await readFile(new URL('../src/ui/sql-completion-provider.js',import.meta.url),'utf8'),{context:runtime});
 await mod.link(async name=>{const values=deps[name];assert.ok(values,name);const child=new vm.SyntheticModule(Object.keys(values),function(){for(const[k,v]of Object.entries(values))this.setExport(k,v);},{context:runtime});await child.link(()=>{});return child;});await mod.evaluate();
 const monaco={languages:{CompletionItemKind:{Field:1,Struct:2,Module:3,Snippet:4,Keyword:5},CompletionItemInsertTextRule:{InsertAsSnippet:4},registerCompletionItemProvider:(_language,p)=>{provider=p;}}};
 mod.namespace.registerSqlCompletions(monaco,{resourceForModel:()=>resource,snippets:async({signal,prefix})=>{assert.equal(prefix,typed);assert.ok(signal);if(fail)throw Error('permission revoked');if(started){started();await new Promise(resolve=>release=resolve);}return [{trigger,description:'',code}].filter(row=>row.trigger.toLowerCase().startsWith(prefix.toLowerCase()));},api});
 const model={getValue:()=>typed,getOffsetAt:()=>typed.length,getVersionId:()=>1,getPositionAt:n=>({lineNumber:1,column:n+1}),getLineContent:()=>typed,isDisposed:()=>false};
 const complete=()=>provider.provideCompletionItems(model,{lineNumber:1,column:typed.length+1},{},{});
 const first=(await complete()).suggestions.find(x=>x.label==='where_amount');assert.equal(first.insertText,code);assert.equal(first.insertTextRules,4);
 for(const value of ['!where','my-filter','my.filter']){typed=value;trigger=value+'_amount';const item=(await complete()).suggestions.find(x=>x.label===trigger);assert.ok(item,value);assert.equal(item.range.startColumn,1);assert.equal(item.range.endColumn,typed.length+1);}typed='where_';trigger='where_amount';
 const ready=new Promise(resolve=>started=resolve),pending=complete();await ready;subject='bia';release();assert.equal((await pending).suggestions.length,0);
 started=null;fail=true;assert.ok((await complete()).suggestions.every(x=>x.kind!==4));
});
