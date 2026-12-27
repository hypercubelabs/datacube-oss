import {phrase} from './i18n.js';
export const DISCOVER_SECTIONS=[['localDomains',phrase('Browse by domain'),phrase('Explore data and insights organized by business area.')],['domains',phrase('Domains suggested by Tess'),phrase('Find assets by business area or by the work they support')],['certified',phrase('Certified'),phrase('Assets reviewed and certified within your organization')],['pages',phrase('Pages'),phrase('Business terms with standardized definitions.')],['popular',phrase('Popular across your organization'),phrase('Most frequently used assets')],['assets',phrase('Suggested assets'),phrase('Explore assets relevant to you.')]];
export const defaultDiscoverSections=()=>DISCOVER_SECTIONS.map(([id])=>({id,hidden:false}));
export function normalizeDiscoverSections(value){
 if(value===undefined)return defaultDiscoverSections();
 if(!Array.isArray(value)||value.length!==DISCOVER_SECTIONS.length)throw new Error(phrase('Unsupported Discover section configuration.'));
 const ids=new Set();return value.map(item=>{if(!item||typeof item!=='object'||Array.isArray(item)||!DISCOVER_SECTIONS.some(([id])=>id===item.id)||ids.has(item.id)||typeof item.hidden!=='boolean'||Object.keys(item).some(key=>!['id','hidden'].includes(key))||(item.id==='localDomains'&&item.hidden))throw new Error(phrase('Unsupported Discover section configuration.'));ids.add(item.id);return {id:item.id,hidden:item.hidden};});
}
