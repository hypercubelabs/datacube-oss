// Tab title (DAT-248): "<object> · Datacube" on the detail screens and "<section> · Datacube" on the others.
// The detail screens call setPageObject(nome) when drawing; while the name has not arrived, it is worth the section (without technical name flashing).
import {phrase} from './i18n.js';
import {slugs} from './routes.js';
const EXTRA={home:phrase('Home'),tess:phrase('Tess'),settings:phrase('Settings'),ideas:phrase('Ideas'),search:phrase('Search'),'governance/data-quality-monitoring':phrase('Data Quality Monitoring'),'data-classification':'Data Classification',lakebase:'Datacube Database',apps:phrase('Apps'),'query-snippets':phrase('Query snippets'),'migration-project':phrase('Migration project'),object:'Object Explorer','genie-agents':'Tess Agents',editor:'SQL Editor'};
const BY_ROUTE=new Map([...Object.entries(slugs).map(([name,slug])=>[slug,name]),...Object.entries(EXTRA)]);
const DETAIL_KEYS=['id','open','t','run','model','experiment','page','domain','table','schema','catalog','volume'];
let object=null;
export const setPageObject=name=>{const text=String(name??'').replace(/\s+/g,' ').trim();object=text?text.slice(0,120):null;};
export const resetPageObject=()=>{object=null;};
export const currentPageObject=()=>object;
export const sectionName=route=>BY_ROUTE.get(String(route||''))||'';
/** Title text: object (if there is and is different from the section) or section; without known route, only the mark. */
export function pageTitleText(route,brand,name=object){
  const section=sectionName(route),obj=String(name??'').trim();
  const head=obj&&obj.toLowerCase()!==section.toLowerCase()?obj:section;
  return head?`${head} · ${brand}`:brand;
}
// Screens that do not call setPageObject: with an object on the route, the main title of the screen drawn is named.
function headingFallback(route,params){
  const p=params||{};
  const detail=DETAIL_KEYS.some(k=>p[k])||(route==='apps'&&p.sub&&!['create','build','spaces'].includes(String(p.sub).replace(/^\/+|\/+$/g,'')));
  if(!detail||typeof document==='undefined')return null;
  const text=document.querySelector('#app h1')?.textContent?.replace(/\s+/g,' ').trim();
  return text&&text.length<=120?text:null;
}
export function applyPageTitle(route,params,brand){
  if(typeof document==='undefined')return;
  document.title=pageTitleText(route,brand,object??headingFallback(route,params));
}
