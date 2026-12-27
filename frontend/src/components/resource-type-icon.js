import jobsIcons from '../core/jobs-icons.json';
import catalogTreeIcons from '../core/catalog-tree-icons.json';
import icons from '../core/recents-type-icons.json';
import workspaceIcons from '../core/workspace-type-icons.json';
import createIcons from '../core/workspace-create-icons.json';
import globalNewIcons from '../core/global-new-icons.json';
import {ic} from '../core/icons.js';
import {glyph} from '../core/dc-icons.js';
import {RECENT_TYPES} from '../services/recents.js';

export function resourceTypeIcon(type,variant='item',name=''){
  // App and View have their own glyph in all contexts (before: App used Tess and View fell on Marketplace or ellipsis).
  if(type==='App'||type==='View')return `<span class="icon" aria-hidden="true">${glyph(type==='App'?'apps':'eye')}</span>`;
  const jobsKey={Job:'job','ETL pipeline':'etlPipeline','ETL Pipeline':'etlPipeline','Ingestion pipeline':'ingestionPipeline'}[type];
  if(variant==='jobs'&&jobsKey)return `<span class="icon" aria-hidden="true">${jobsIcons[jobsKey]}</span>`;
  if(variant==='catalog-tree'&&Object.hasOwn(catalogTreeIcons,type.toLowerCase()))return `<span class="icon" aria-hidden="true">${catalogTreeIcons[type.toLowerCase()].svg}</span>`;
  if(variant==='workspace-root'&&workspaceIcons['Root '+type])return `<span class="icon" aria-hidden="true">${workspaceIcons['Root '+type]}</span>`;
  if(variant==='create'&&createIcons[type])return `<span class="icon" aria-hidden="true">${createIcons[type]}</span>`;
  if(type==='Metric view'&&globalNewIcons[type])return `<span class="icon" aria-hidden="true">${globalNewIcons[type]}</span>`;
  const newKey={Pipeline:'ETL pipeline','ETL Pipeline':'ETL pipeline'}[type]||type;
  if(variant==='new'&&globalNewIcons[newKey])return `<span class="icon" aria-hidden="true">${globalNewIcons[newKey]}</span>`;
  const treeKey=type==='Catalog'?String(name).toLowerCase():type.toLowerCase();
  if(variant==='item'&&['Table','View','Schema','Catalog'].includes(type)&&Object.hasOwn(catalogTreeIcons,treeKey))return `<span class="icon" aria-hidden="true">${catalogTreeIcons[treeKey].svg}</span>`;
  const canonical={Markdown:'File',Experiment:'MLflow experiment',Pipeline:'ETL Pipeline'}[type]||type;
  const label=RECENT_TYPES.find(([,value])=>value===canonical)?.[0];
  const workspaceLabel={Notebook:'Notebooks',Query:'Queries',Dashboard:'Dashboards','Tess Agent':'Tess Agents',Folder:'Folders','Git folder':'Git folders','Serving endpoint':'Endpoints',File:'Files',Library:'Libraries',Alert:'Alerts','Legacy Alert':'Legacy Alerts','Visual data prep':'Visual data prep','Migration Project':'Migration Projects'}[type];
  if(type==='Folder'&&variant!=='menu')return ic('folder');
  if(icons[label])return `<span class="icon" aria-hidden="true">${icons[label]}</span>`;
  if(workspaceLabel&&workspaceIcons[workspaceLabel])return `<span class="icon" aria-hidden="true">${workspaceIcons[workspaceLabel]}</span>`;
  // Object and type of object use the cube of ontology; without this the search showed ellipsis.
  if(type==='Object'||type==='Object type')return ic('Ontology Manager');
  return ic(type);
}
