import {phrase} from '../core/i18n.js';
// Datacube news (source: git log --merges --since=2026-10-01). Only features that already exist and are enabled.
// art: Illustration of the brand (ui/brand-art.js); route: navigation name opened by "Learn more".
export const WHATS_NEW=[
 {month:phrase('October 2026'),art:'model',title:phrase('Notebooks in the Workspace'),text:phrase('Create, edit and run notebooks next to your queries and dashboards, with cells saved in the Workspace.'),route:'Workspace'},
 {month:phrase('October 2026'),art:'raw',title:phrase('Trash and Favorites'),text:phrase('Move items to Trash and restore them later, and star what you use often to find it again fast.'),route:'Workspace'},
 {month:phrase('October 2026'),art:'raw',title:phrase('Query parameters'),text:phrase('Add parameters to a SQL query and change their values without rewriting the statement.'),route:'SQL Editor'},
 {month:phrase('October 2026'),art:'act',title:phrase('Alerts'),text:phrase('Watch a query result and get notified when a value crosses the limit you set.'),route:'Alerts'},
 {month:phrase('October 2026'),art:'act',title:phrase('Dashboard schedules and filters'),text:phrase('Refresh dashboards on a schedule and let readers filter every widget from one place.'),route:'Dashboards'},
 {month:phrase('October 2026'),art:'act',title:phrase('Edit Jobs'),text:phrase('Change tasks, schedules and settings of an existing job without recreating it.'),route:'Jobs & Pipelines'},
 {month:phrase('October 2026'),art:'model',title:phrase('Catalog descriptions, history and insights'),text:phrase('Describe tables and columns, review the change history and see how each table is used.'),route:'Catalog'},
 {month:phrase('October 2026'),art:'model',title:phrase('Search across your assets'),text:phrase('Find notebooks, tables, jobs and dashboards from the top bar or from the Home page.'),route:'search'},
 {month:phrase('October 2026'),art:'model',title:phrase('Item permissions'),text:phrase('Share an item and decide who can view, run or edit it from the Share dialog.'),route:'Workspace'}
];
