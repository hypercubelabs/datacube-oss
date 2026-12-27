import type { TenantSession } from '@datacube/db';
import { digest, isValid, Refusal } from '@datacube/contracts-ts';
import { beginIdempotent, finishIdempotent } from '@datacube/catalog';
import { record } from '@datacube/audit';
import type { AuditInput } from '@datacube/audit';
import type { WorkspaceSettings as ContractWorkspaceSettings, WorkspaceSettingsRequest } from '@datacube/contracts-ts';

export type NotificationPreferences = { dashboardSubscriptions: boolean; modelVersions: boolean };
export type NotificationCategory = keyof NotificationPreferences;
export type Preferences = { subjectId: string; theme: 'light'|'dark'|'system'; locale: string; timezone: string; dateFormat: 'locale'|'yyyy-MM-dd'|'dd/MM/yyyy'|'MM/dd/yyyy'; shortcuts: Record<string,string>; tessPanelView?: 'docked'|'side'; tessApprovalMode?: 'ask'|'auto'; tessReplyLanguage?: 'auto'|'pt'|'en'|'es'; notifications?: NotificationPreferences; revision: number };
export type WorkspaceSettings = ContractWorkspaceSettings;
/** Settings › Workspace admin (DAT-272) screen options and the default of each when it was never saved. */
export type WorkspaceOptions = Pick<WorkspaceSettings,'label'|'dateFormat'|'timeFormat'|'defaultCatalog'|'tokensEnabled'|'tokenUsers'|'verboseAudit'|'restrictSharingGroups'|'dashboardTheme'|'modelRegistryEmails'|'mlAutologging'|'dashboardEmailSubscriptions'|'gitUrlAllowlistPermission'|'gitUrlAllowlist'|'plotlyToolbar'|'ideasPortal'|'helpCenter'|'enforceUnityGateway'|'operationalEmails'>;
export const workspaceOptionDefaults: Readonly<WorkspaceOptions> = Object.freeze({ label:null, dateFormat:'locale', timeFormat:'locale', defaultCatalog:'workspace', tokensEnabled:true, tokenUsers:['users'], verboseAudit:false, restrictSharingGroups:[], dashboardTheme:null, modelRegistryEmails:true, mlAutologging:true, dashboardEmailSubscriptions:true, gitUrlAllowlistPermission:'disabled', gitUrlAllowlist:[], plotlyToolbar:true, ideasPortal:true, helpCenter:true, enforceUnityGateway:false, operationalEmails:[] });
const optionKeys = Object.keys(workspaceOptionDefaults) as (keyof WorkspaceOptions)[];
const optionsOf = (stored: Record<string, unknown> | null | undefined): WorkspaceOptions => { const value = { ...workspaceOptionDefaults } as Record<string, unknown>; for (const key of optionKeys) if (stored && key in stored) value[key] = stored[key]; return structuredClone(value) as WorkspaceOptions; };
const defaultWorkspace = (workspaceId:string): WorkspaceSettings => ({ workspaceId, name: workspaceId, defaultTimezone:'UTC', queryLimits:{timeoutSeconds:300,maxRows:10000}, trashRetentionDays:30, creationPermissions:{}, ...optionsOf({}), revision:1, updatedAt:new Date(0).toISOString() });
const zone = (value:string) => { try { Intl.DateTimeFormat('en',{timeZone:value}); } catch { throw new Refusal(400,'invalid_schema',[{field:'timezone',reason:'invalid'}]); } };
const locale = (value:string) => { try { if (!Intl.getCanonicalLocales(value)[0]) throw new Error(); } catch { throw new Refusal(400,'invalid_schema',[{field:'locale',reason:'invalid'}]); } };
function validatePreferences(value:unknown):asserts value is Omit<Preferences,'subjectId'|'revision'> {
 if(!isValid('PreferencesRequest',value))throw new Refusal(400,'invalid_schema');
 const input=value as Omit<Preferences,'subjectId'|'revision'>;locale(input.locale);zone(input.timezone);
 const used=new Set<string>();
 for(const shortcut of Object.values(input.shortcuts)){
  if(!/^(?:(?:Ctrl|Control|Cmd|Command|Meta|Mod|Alt|Option|Shift)\+){0,4}(?:[A-Z0-9]|F(?:[1-9]|1[0-2])|Enter|Escape|Space|Tab|ArrowUp|ArrowDown|ArrowLeft|ArrowRight)$/i.test(shortcut))throw new Refusal(400,'invalid_schema',[{field:'shortcuts',reason:'invalid'}]);
  const keys=shortcut.toLowerCase().split('+'),modifiers=keys.slice(0,-1);if(new Set(modifiers).size!==modifiers.length)throw new Refusal(400,'invalid_schema');
  const normalized=[...modifiers.sort(),keys.at(-1)].join('+');if(used.has(normalized))throw new Refusal(400,'invalid_schema');used.add(normalized);
 }
}
const rowSettings=(r:any):WorkspaceSettings=>({workspaceId:r.workspace_id,name:r.name,defaultTimezone:r.default_timezone,queryLimits:r.query_limits,trashRetentionDays:r.trash_retention_days,creationPermissions:r.creation_permissions,...optionsOf(r.options),revision:r.revision,updatedAt:new Date(r.updated_at).toISOString()});
export async function readWorkspaceSettings(session:TenantSession, workspaceId:string):Promise<WorkspaceSettings> { const q=await session.query<any>('SELECT * FROM fundacao.workspace_settings WHERE tenant_id=$1 AND workspace_id=$2',[session.tenantId,workspaceId]); return q.rows[0]?rowSettings(q.rows[0]):defaultWorkspace(workspaceId); }
/**
 * * Verbose Audit Logs (DAT-272, SET-24): with the option on, each command executed (SQL query, notebook cell) also enters the audit as in the
 * reference. Only the text digest goes to the track (SEC-11). Offline (default), nothing changes.
 */
export async function recordVerbose(session:TenantSession, input:AuditInput):Promise<void> { if(await workspaceOption(session,input.principal.workspaceId,'verboseAudit'))await record(session,input); }
/** A workspace option, for those who need it outside this screen (tokens, detailed audit, standard catalog of queries). */
export async function workspaceOption<K extends keyof WorkspaceOptions>(session:TenantSession, workspaceId:string, key:K):Promise<WorkspaceOptions[K]> { const q=await session.query<{options:Record<string,unknown>}>('SELECT options FROM fundacao.workspace_settings WHERE tenant_id=$1 AND workspace_id=$2',[session.tenantId,workspaceId]); return optionsOf(q.rows[0]?.options)[key]; }
export async function readPreferences(session:TenantSession, workspaceId:string, subjectId:string):Promise<Preferences> { const q=await session.query<any>('SELECT * FROM fundacao.preferences WHERE tenant_id=$1 AND workspace_id=$2 AND subject_id=$3',[session.tenantId,workspaceId,subjectId]); if(q.rows[0]) {const r=q.rows[0]; return {subjectId,theme:r.theme,locale:r.locale,timezone:r.timezone,dateFormat:r.date_format,shortcuts:r.shortcuts,...(r.tess_panel_view?{tessPanelView:r.tess_panel_view}:{}),...(r.tess_approval_mode?{tessApprovalMode:r.tess_approval_mode}:{}),...(r.tess_reply_language?{tessReplyLanguage:r.tess_reply_language}:{}),...(r.notifications?{notifications:{dashboardSubscriptions:r.notifications.dashboardSubscriptions!==false,modelVersions:r.notifications.modelVersions!==false}}:{}),revision:r.revision};} const ws=await readWorkspaceSettings(session,workspaceId);return {subjectId,theme:'system',locale:'en',timezone:ws.defaultTimezone,dateFormat:'locale',shortcuts:{},revision:1}; }
export async function writePreferences(session:TenantSession, workspaceId:string, subjectId:string, value:Omit<Preferences,'subjectId'|'revision'>, expected:number, key:string):Promise<Preferences>{ validatePreferences(value); const operation=`settings.preferences.${digest(workspaceId).slice(7,39)}`;const payload=digest({value,expected});const replay=await beginIdempotent<Preferences>(session,subjectId,operation,key,payload);if(replay.replay)return replay.replay;await session.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[`settings\n${session.tenantId}\n${workspaceId}\n${subjectId}`]);const current=await readPreferences(session,workspaceId,subjectId);if(current.revision!==expected)throw new Refusal(409,'revision_conflict');const next={...value,...(value.tessPanelView===undefined&&current.tessPanelView?{tessPanelView:current.tessPanelView}:{}),...(value.tessApprovalMode===undefined&&current.tessApprovalMode?{tessApprovalMode:current.tessApprovalMode}:{}),...(value.tessReplyLanguage===undefined&&current.tessReplyLanguage?{tessReplyLanguage:current.tessReplyLanguage}:{}),...(value.notifications===undefined&&current.notifications?{notifications:current.notifications}:{}),subjectId,revision:current.revision+1};await session.query(`INSERT INTO fundacao.preferences(tenant_id,workspace_id,subject_id,theme,locale,timezone,date_format,shortcuts,tess_panel_view,tess_approval_mode,tess_reply_language,notifications,revision) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) ON CONFLICT(tenant_id,workspace_id,subject_id) DO UPDATE SET theme=excluded.theme,locale=excluded.locale,timezone=excluded.timezone,date_format=excluded.date_format,shortcuts=excluded.shortcuts,tess_panel_view=excluded.tess_panel_view,tess_approval_mode=excluded.tess_approval_mode,tess_reply_language=excluded.tess_reply_language,notifications=excluded.notifications,revision=excluded.revision,updated_at=clock_timestamp()`,[session.tenantId,workspaceId,subjectId,value.theme,value.locale,value.timezone,value.dateFormat,JSON.stringify(value.shortcuts),next.tessPanelView??null,next.tessApprovalMode??null,next.tessReplyLanguage??null,next.notifications?JSON.stringify(next.notifications):null,next.revision]);await finishIdempotent(session,subjectId,operation,key,payload,next);return next;}
export async function writeWorkspaceSettings(session:TenantSession, workspaceId:string, subjectId:string, value:WorkspaceSettingsRequest, expected:number,key:string,check:(next:WorkspaceSettings,current:WorkspaceSettings)=>Promise<void>=async()=>{}):Promise<WorkspaceSettings>{
  if(!isValid('WorkspaceSettingsRequest',value))throw new Refusal(400,'invalid_schema'); zone(value.defaultTimezone); const operation=`settings.workspace.${digest(workspaceId).slice(7,39)}`; const payload=digest({value,expected});
  const replay=await beginIdempotent<WorkspaceSettings>(session,subjectId,operation,key,payload); if(replay.replay)return replay.replay;
  await session.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[`settings-workspace\n${session.tenantId}\n${workspaceId}`]);
  const current=await readWorkspaceSettings(session,workspaceId); if(current.revision!==expected)throw new Refusal(409,'revision_conflict');
  // Option missing in the order stays as it is: old client (without DAT-272 options) does not delete what you do not know.
  const options=optionsOf(Object.fromEntries(optionKeys.map(k=>[k,(value as Record<string,unknown>)[k]!==undefined?(value as Record<string,unknown>)[k]:current[k]])));
  options.operationalEmails=[...new Set(options.operationalEmails.map(e=>e.trim().toLowerCase()))];
  if(options.label)options.label={...options.label,text:options.label.text.trim()};if(options.label&&!options.label.text)throw new Refusal(400,'invalid_schema',[{field:'label',reason:'invalid'}]);
  await check({...current,...value,...options},current);
  const revision=current.revision+1; const q=await session.query<any>(`INSERT INTO fundacao.workspace_settings(tenant_id,workspace_id,name,default_timezone,query_limits,trash_retention_days,creation_permissions,options,revision) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9) ON CONFLICT(tenant_id,workspace_id) DO UPDATE SET name=excluded.name,default_timezone=excluded.default_timezone,query_limits=excluded.query_limits,trash_retention_days=excluded.trash_retention_days,creation_permissions=excluded.creation_permissions,options=excluded.options,revision=excluded.revision,updated_at=clock_timestamp() RETURNING *`,[session.tenantId,workspaceId,value.name,value.defaultTimezone,JSON.stringify(value.queryLimits),value.trashRetentionDays,JSON.stringify(value.creationPermissions),JSON.stringify(options),revision]);
  const next=rowSettings(q.rows[0]); await finishIdempotent(session,subjectId,operation,key,payload,next); return next;
}


/**
 * * DAT-248 (SET-05): The person wants to receive this e-mail? Read only her line (RLS per tenant and workspace); without preferably recorded is
 * worth the pattern (connected). The senders consult before lining up and, if not, do not line up or pretend to upload.
 */
export async function notificationEnabled(session:TenantSession, workspaceId:string, subjectId:string, category:NotificationCategory):Promise<boolean> {
 const q=await session.query<any>('SELECT notifications FROM fundacao.preferences WHERE tenant_id=$1 AND workspace_id=$2 AND subject_id=$3',[session.tenantId,workspaceId,subjectId]);
 return q.rows[0]?.notifications?.[category]!==false;
}
