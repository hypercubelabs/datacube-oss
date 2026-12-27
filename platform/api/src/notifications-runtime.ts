import { Refusal } from '@datacube/contracts-ts';
import { unwrap } from '@datacube/catalog';
import { alertNotificationEvent, createAlertsService } from '@datacube/alerts';
import { createAppsService } from '@datacube/apps';
import { createDashboardsService } from '@datacube/dashboards';
import { createJobsService } from '@datacube/jobs';
import { createPipelinesService } from '@datacube/pipelines';
import { createQueriesService } from '@datacube/queries';
import { createRunsService, executionIdentity } from '@datacube/runs';
import { workspacePrincipalEmail } from '@datacube/identity';
import { createSecrets, keyringFromEnv, platformVault } from '@datacube/secrets';
import { createPlatformConfig, createPlatformReader, installationTenant, workspaceOption } from '@datacube/settings';
import { readSecret } from '@datacube/installation';
import { decideAndAudit } from '@datacube/policy';
import { authorizeNotificationAdmin, createNotificationsService } from '@datacube/notifications';
import type { NotificationSource } from '@datacube/notifications';
import { createNotificationTransport } from '@datacube/notifications/transport';
import { notificationVault } from '@datacube/notifications/vault';
import { createNotificationScanner, createNotificationWorker } from '@datacube/notifications/worker';
import { createQualityService } from './quality/api.ts';
import { budgetEvent } from './modules/budgets.ts';
import { renderDashboardSnapshot } from './dashboard-renderer.ts';
import type { ApiContext } from './module.ts';
import { createOpenRecipientActivationService } from '@datacube/catalog';
import { openRecipientCredentials } from '../../apps/src/open-recipient-credentials.ts';

/** Composition by APIs of the owners. Do not consult alert tables or jobs. */
const runtimes=new WeakMap<ApiContext,ReturnType<typeof buildRuntime>>();
export function notificationsRuntime(context:ApiContext){let runtime=runtimes.get(context);if(!runtime){runtime=buildRuntime(context);runtimes.set(context,runtime);}return runtime;}
function buildRuntime(context:ApiContext) {
 const security=context.security,db=context.db;if(!security||!db)throw new Refusal(503,'dependency_unavailable');
 const runs=context.runs??createRunsService({policy:security.policy});
 const dashboardService=()=>{
  const {catalog,ontology,policy,actions}=security;
  if(!catalog||!ontology)throw new Refusal(503,'dependency_unavailable');
  const queries=createQueriesService({policy,catalog,runs});
  return createDashboardsService({policy,catalog,queries,apps:createAppsService({policy,catalog,queries,ontology,actions})});
 };
 const link=(path:string)=>{let origin:URL;try{origin=new URL(process.env.DATACUBE_NOTIFICATION_BASE_URL??'');}catch{throw new Refusal(503,'dependency_unavailable');}if(!['http:','https:'].includes(origin.protocol)||origin.username||origin.password||origin.pathname!=='/'||origin.search||origin.hash)throw new Refusal(503,'dependency_unavailable');return new URL(path,origin).href;};
 const source:NotificationSource=context.notificationSource??{async read(s,i,ref,ctx){
  if(ref.kind==='budget'){
   const found=await budgetEvent(s,i,ref.id,ref.runId);
   if(!found)throw new Refusal(404,'not_found');
   return {...found,link:link('/#/home?account=budgets&budget='+encodeURIComponent(ref.id))};
  }
  // DAT-272 (SET-26): New version of a registered template. Whoever registered it needs to read the template; the message bears the name, version and link.
  if(ref.kind==='model'){
   if(!context.registeredModels||!ref.runId||!/^[1-9][0-9]{0,8}$/.test(ref.runId))throw new Refusal(404,'not_found');
   const model=unwrap(await context.registeredModels.getMetadata(s,i,ref.id,ctx));
   return {name:(model.registry==='catalog'?`${model.location}.${model.name}`:model.name).replace(/[\u0000-\u001f\u007f]/g,' ').slice(0,200),state:`version ${ref.runId} registered`,link:link('/#/models?id='+encodeURIComponent(ref.id))};
  }
  // CAT-07: e-mail Open recipient activation. The link is the signed capacity mounted AGORA by the owner (Catalog), for those who can manage the
  // recipient; it is never saved in the queue. consumida/vencida/revogada activation has no link: the failed delivery closed (404).
  if(ref.kind==='open_sharing_activation'){
   const origin=context.sqlGateway?.origin;if(!origin)throw new Refusal(503,'dependency_unavailable');
   const activation=createOpenRecipientActivationService({key:security.policy.versionKey,origin,credentials:openRecipientCredentials(security.identity)});
   const found=await activation.describe({session:s,identity:i,policy:security.policy,requestId:ctx.requestId},ref.id);
   if(!found.activationLink||ref.runId!==undefined&&found.activationId!==ref.runId)throw new Refusal(404,'not_found');
   const name='Datacube OpenSharing',state='activation';
   return {name,state,link:found.activationLink,subject:'Datacube OpenSharing: ativação da credencial de compartilhamento',body:`Sua credencial de acesso aos dados compartilhados está pronta.\nAbra o link abaixo uma única vez para baixá-la; ele vence em ${found.expiresAt}.\n${found.activationLink}`};
  }
  if(!security.catalog)throw new Refusal(503,'dependency_unavailable');
  const queries=createQueriesService({policy:security.policy,catalog:security.catalog,runs});
  if(ref.kind==='data_quality'){
   const found=await createQualityService({catalog:security.catalog,runs,queries,policy:security.policy}).alertEvent(s,i,ref.id,ctx);
   if(!found)throw new Refusal(404,'not_found');
   return {name:found.name,state:found.state,link:link('/#/governance/data-quality-monitoring')};
  }
  if(ref.kind==='action'){
   if(!security.actions)throw new Refusal(503,'dependency_unavailable');
   const found=await security.actions.invocationEvent(s,i,ref.id,ctx);
   if(!found)throw new Refusal(404,'not_found');
   return {name:found.name,state:found.state,link:link(`/#/actions/${encodeURIComponent(found.actionId)}`)};
  }
  if(ref.kind==='automation'){
   if(!context.automate)throw new Refusal(503,'dependency_unavailable');
   const found=await context.automate.runEvent(s,i,ref.id,ctx);
   if(!found)throw new Refusal(404,'not_found');
   return {name:found.name,state:found.state,link:link('/#/automate')};
  }
  // R3B (DSH-18): Dashboard signature. The agenda owner needs to read the published version; the message only takes the title, status and link.
  // R4A: With Custom email subject in the agenda, e-mail uses this subject (the body continues title, status and link).
  if(ref.kind==='dashboard'){
   const found=unwrap(await dashboardService().notificationEvent(s,i,ref.id,ctx));
   const name=found.title.replace(/[\u0000-\u001f\u007f]/g,' ').trim().slice(0,200)||'Dashboard',state='refreshed',href=link(`/#/dashboards?id=${encodeURIComponent(ref.id)}`);
   return found.subject?{name,state,link:href,subject:found.subject,body:`${name}\n${state}\n${href}`}:{name,state,link:href};
  }
  if(ref.kind==='alert'){
   const alerts=context.alerts??createAlertsService({policy:security.policy,catalog:security.catalog,runs,queries});
   const alert=unwrap(await alerts.get(s,i,ref.id,ctx));
   if(alert.ownerSubjectId!==i.principal.subjectId){const {decision}=await decideAndAudit(s,i,{resource:alert.ref,operation:'execute',purpose:i.principal.purpose},ctx,security.policy);if(!decision.allow||decision.rowFilterDigest!==null)throw new Refusal(404,'not_found');}
   // Customize alert template: subject and body filled with variables; without template, the default message.
   // Delivery of a review (R2A ALR-14): her event and the QUERY_RESULT_* variables read from the result of the evaluation run.
   if(ref.runId&&ref.event){
    if(ref.event!=='triggered'&&ref.event!=='ok')throw new Refusal(400,'invalid_schema');
    const found=await alerts.notificationEvent(s,i,ref.id,ref.runId,ref.event,link(`/#/alerts?id=${encodeURIComponent(ref.id)}`),ctx);
    if(!found)throw new Refusal(404,'not_found');
    return found;
   }
   return alertNotificationEvent(alert,link(`/#/alerts?id=${encodeURIComponent(ref.id)}`));
  }
  const jobs=context.jobs??createJobsService({policy:security.policy,runs,queries,pipelines:context.pipelines??createPipelinesService({policy:security.policy,catalog:security.catalog,runs})});
  const job=await jobs.get(s,i,ref.id,ctx);if(!job.ok)throw job.refusal;
  if(ref.runId&&ref.event){const captured=await jobs.notificationEvent(s,i,ref.id,ref.runId,ref.event,ctx);if(!captured)throw new Refusal(404,'not_found');return {name:captured.name,state:captured.state,link:link('/#/jobs/'+encodeURIComponent(ref.id)+'?run='+encodeURIComponent(ref.runId))};}
  const history=await jobs.listRuns(s,i,ref.id,{limit:1},ctx);if(!history.ok)throw history.refusal;
  return {name:job.value.name.replace(/[\u0000-\u001f\u007f]/g,' ').trim().slice(0,200)||'Job',state:history.value.items[0]?.state??'not_run',link:link(`/#/jobs/${encodeURIComponent(ref.id)}`)};
 }};
 const env={...process.env};for(const name of ['DATACUBE_SECRET_KEY','DATACUBE_SECRET_KEY_PREVIOUS'])env[name]=readSecret(process.env,name);
 const secretsService=createSecrets({keyring:keyringFromEnv(env)});
 const vault=notificationVault(secretsService);
 // DAT-179 T7: e-mail internal platform (data quality) uses the SMTP of the platform configuration when complete (.env, then record); e-mail fields only change with restart.
 const platformConfig=createPlatformConfig({vault:platformVault(secretsService)});const platformReader=createPlatformReader({config:platformConfig});
 const transport=createNotificationTransport({proxy:process.env.DATACUBE_NOTIFICATION_EGRESS_PROXY??'',hosts:(process.env.DATACUBE_NOTIFICATION_HOSTS??'').split(',').map(s=>s.trim()).filter(Boolean)});
 const service=context.notifications??createNotificationsService({policy:security.policy,source,vault,transport});
 const systemUrl=readSecret(process.env,'DATACUBE_NOTIFICATIONS_SYSTEM_DATABASE_URL');
 const scanner=systemUrl?createNotificationScanner({connectionString:systemUrl}):undefined;
 const renderer=process.env.DATACUBE_DASHBOARD_RENDERER_SOCKET;
 const worker=scanner?createNotificationWorker({db,scanner,transport,enabled:async()=>{
  if(context.gate&&!(await context.gate.check()).open)return false;for(const check of context.readiness)await check.check();return true;
 },...(renderer ? { renderSnapshot: (html: string) => renderDashboardSnapshot(renderer, html) } : {}),prepare:async(s,claim,ctx)=>{
  const identity=await executionIdentity(s,{tenantId:s.tenantId,workspaceId:claim.workspaceId,subjectId:claim.createdBy,subjectKind:claim.createdKind,groups:[],purpose:claim.purpose,sessionExpiresAt:new Date(Date.now()+60_000).toISOString()},{refreshPrincipal:true});
  if(!identity)throw new Refusal(404,'not_found');
  let event;
  if(claim.source.kind==='test'){await authorizeNotificationAdmin(s,identity,'write',ctx,security.policy);event={name:'Datacube',state:'notification_test',link:link('/')};}
  else event=await source.read(s,identity,{...claim.source,kind:claim.source.kind},ctx);
  if(!event)throw new Refusal(404,'not_found');
  await service.checkUse(s,identity,claim.destinationId,ctx);
  let config=await vault.open(s,identity.principal,ctx.requestId,claim.secretRef);
  // Custom email subject (R4A) is only valid for e-mail, as in reference; Slack, Teams, PagerDuty and webhook get the default message.
  if(claim.source.kind==='dashboard'&&config.type!=='email'&&event.subject!==undefined)event={name:event.name,state:event.state,link:event.link};
  // Internal E-mail (data quality): the SMTP is the destination, the recipients are the source.
  if(claim.source.to&&config.type==='email'){
   config={...config,recipients:claim.source.to};
   const {mail,key}=await db.withTenant(installationTenant,async is=>{const m=await platformReader.email(is);return {mail:m,key:await platformReader.openSecret(is,{...identity.principal,tenantId:installationTenant,workspaceId:'default'},ctx.requestId,m.password)};});const port=Number(mail.port.value);
   if(mail.host.value&&mail.username.value&&mail.from.value&&key&&(port===443||port===465))config={...config,host:mail.host.value,port,username:mail.username.value,from:mail.from.value,password:key};
  }
  transport.validate(config);
  const snapshot=claim.source.kind==='dashboard' ? claim.source.dashboardSnapshot : undefined;
  if(!snapshot||config.type!=='email'||!renderer)return {config,event};
  if(!await workspaceOption(s,claim.workspaceId,'dashboardEmailSubscriptions'))throw new Refusal(404,'not_found');
  const recipient=await executionIdentity(s,{...identity.principal,subjectId:snapshot.subjectId,subjectKind:'human',groups:[],purpose:'dashboard_subscription'},{refreshPrincipal:true});
  const address=recipient ? await workspacePrincipalEmail(s,claim.workspaceId,recipient.principal.subjectId) : null;
  if(!recipient||!address||config.recipients.length!==1||config.recipients[0]!==address)throw new Refusal(404,'not_found');
  const image=await dashboardService().snapshotForSubscriber(s,recipient,claim.source.id,snapshot.version,claim.deliveryId,async runId=>{
   const found=await runs.getRun(s,recipient,runId,ctx);
   if(!found.ok)throw found.refusal;
   return found.value.state;
  },ctx);
  return {config,event,...image};
 }}):undefined;
 return {service,worker,close:async()=>{await worker?.close();await scanner?.close();}};
}
