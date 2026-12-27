export const NAV=[['',['Workspace','Recents','Catalog','Jobs & Pipelines','Compute','Discover','Marketplace']],['Ontology',['Ontology Manager','Object Explorer','Lineage','Workflow Lineage','Actions','Automate','Approvals']],['Applications',['Workshop','Quiver','Vertex','Map']],['SQL',['SQL Editor','Queries','Dashboards','Tess Agents','Alerts','Query History']],['Data Engineering',['Runs','Data Ingestion','Visual Data Prep']],['AI/ML',['Playground','Agents','AIP Logic','Agent Studio','AI Gateway','Experiments','Features','Models']]];
export const slugs={'Workspace':'workspace','Recents':'recents','Catalog':'catalog','Jobs & Pipelines':'jobs-and-pipelines','Compute':'compute','Discover':'discover','Marketplace':'marketplace','SQL Editor':'sql-editor','Queries':'queries','Dashboards':'dashboards','Tess Agents':'genie-agents','Alerts':'alerts','Query History':'query-history','SQL Warehouses':'sql-warehouses','Runs':'runs','Data Ingestion':'data-ingestion','Visual Data Prep':'visual-data-prep','Playground':'playground','Agents':'agents','AI Gateway':'ai-gateway','Experiments':'experiments','Features':'features','Models':'models','Serving':'serving','Ontology Manager':'ontology','Lineage':'lineage','Workflow Lineage':'workflow-lineage','Object Explorer':'explorer','Actions':'actions','Automate':'automate','Approvals':'approvals','Workshop':'workshop','Quiver':'quiver','Vertex':'vertex','Map':'map','Developer Console':'developer-console','AIP Logic':'aip-logic','Agent Studio':'agent-studio'};
export const ownRoutes=new Set(['tess','settings','ideas','home','workspace','recents','catalog','governance/data-quality-monitoring','data-classification','search','runs','jobs-and-pipelines','compute','query-history','discover','marketplace','sql-editor','query-snippets','queries','dashboards','genie-agents','alerts','data-ingestion','visual-data-prep','migration-project','lakebase','apps','playground','agents','ai-gateway','experiments','features','models','ontology','explorer','object','actions','automate','approvals','workshop','quiver','vertex','map','aip-logic','agent-studio','lineage','workflow-lineage']);
export function href(name){
 if(name==='Serving')return '#/ai-gateway?tab=endpoints';
 if(name==='Developer Console')return '#/settings?section=developer&view=access-tokens';
 if(name==='SQL Warehouses')return '#/compute?tab=sql-warehouses';
 const route=slugs[name]||name;
 return ownRoutes.has(route)?`#/${route}${route==='workspace'?'?folder=Home':''}`:`/legacy/${route}.html`;
}
export function parseRoute(){const [path='home',query='']=location.hash.replace(/^#\/?/,'').split('?'),params=Object.fromEntries(new URLSearchParams(query));if(path==='tess'||path.startsWith('tess/'))return {route:'tess',params:{...params,sub:path.slice(5)}};if(path==='lakebase'||path.startsWith('lakebase/'))return {route:'lakebase',params:{...params,sub:path.slice(9)}};if(path.startsWith('object/')){const [,t,id]=path.split('/');return {route:'object',params:{...params,t,id}};}if(path==='apps'||path.startsWith('apps/'))return {route:'apps',params:{...params,sub:path.slice(5)}};return {route:path||'home',params};}

// Old addresses of page One: #/one turns #/test and the tools pass to unique Customizations. Returns the new address or null.
const ONE_TABS={skills:'skills',connections:'connectors',connectors:'connectors',mcp:'mcp'};
export function oneRedirect(hash){
 const [path,query='']=String(hash||'').replace(/^#\/?/,'').split('?');
 if(path!=='one'&&!path.startsWith('one/'))return null;
 const rest=path.slice(4).split('/').filter(Boolean),params=new URLSearchParams(query),join=(base,extra)=>{const q=new URLSearchParams(extra).toString();return '#/'+base+(q?'?'+q:'');};
 if(!rest.length)return join('tess',params);
 if(rest[0]==='chat'&&rest[1]==='scheduled-tasks')return '#/tess/schedules';
 if(rest[0]==='chat'&&rest[1])return '#/tess?conversation='+encodeURIComponent(decodeURIComponent(rest[1]));
 if(rest[0]==='tools')return '#/tess/customizations?tab='+(ONE_TABS[rest[1]]||'skills');
 if(rest[0]==='agents')return '#/tess/agents';
 if(rest[0]==='discover')return '#/discover';
 if(rest[0]==='my-stuff')return '#/workspace';
 return '#/tess';
}
