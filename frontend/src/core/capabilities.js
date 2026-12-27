import {phrase} from './i18n.js';
import {tessStatus} from '../services/tess-status.js';
export const ENABLED_NAV=Object.freeze(['Apps','Agents','Features','Experiments','Models','AI Gateway','Playground','Alerts','Query History','Actions','Automate','Approvals','Ontology Manager','Object Explorer','Dashboards','Tess Agents','AIP Logic','Agent Studio','Lineage','Workflow Lineage','Workspace','Recents','Catalog','Discover','Data Ingestion','Visual Data Prep','SQL Editor','Queries','Runs','Jobs & Pipelines','Compute','Quiver','Workshop','Vertex','Map','Marketplace']);
export const ENABLED_ROUTES=Object.freeze(['agents','features','experiments','models','ai-gateway','playground','home','alerts','query-history','actions','automate','aip-logic','agent-studio','lineage','workflow-lineage','approvals','ontology','explorer','object','dashboards','genie-agents','workspace','recents','catalog','discover','governance/data-quality-monitoring','data-classification','data-ingestion','visual-data-prep','sql-editor','editor','query-snippets','queries','runs','jobs-and-pipelines','compute','search','settings','ideas','quiver','workshop','vertex','map','lakebase','marketplace','migration-project','apps']);
export const enabledNav=name=>ENABLED_NAV.includes(name);
// The page Tess (#/tess, old One) is Tess: enabled while Tess is on (anything but 'off'); with Tess off the route shows the unavailable page.
export const enabledRoute=route=>ENABLED_ROUTES.includes(route)||(route==='tess'&&!tessStatus.isOff());
export const UNAVAILABLE_TEXT=phrase('Not available in this installation yet');
// Unique source of what can be created today: The New (lateral) menu and the Workspace Create menu ask here, by type.
export const CREATABLE_TYPES=Object.freeze(['Add or upload data','Folder','Git folder','Bundle','Notebook','Query','Metric view','Dashboard','Alert','Tess Agent','ETL pipeline','Job','Visual data prep','MLflow experiment','Datacube Database','Migration Project','App']);
// Datacube Database (New › Datacube Database, DAT-279) opens Create project of the real Datacube Database Postgres app. Alert, Tess Agent (Tess Agent in the code), ETL pipeline, Job, Visual data prep and MLflow experiment (Workspace › Create; opens the Experiments screen) have real screens and servers; the Legacy Alert was retired (DAT-248 E6-22) and left the New menu. Names compare without case (the Workspace says 'ETL Pipeline', New says 'ETL pipeline').
export const isCreatable=type=>CREATABLE_TYPES.some(t=>t.toLowerCase()===String(type).toLowerCase());
export const ENABLED_NEW=CREATABLE_TYPES;
