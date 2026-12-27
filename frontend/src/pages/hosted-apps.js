import {esc} from '../core/utils.js';
import {phrase, t} from '../core/i18n.js';
import {hostedAppsIndex} from '../components/hosted-app-index.js';
import {standardModal} from '../components/modal-standard.js';
import {tableBrowser} from '../components/table-browser.js';
import {ic} from '../core/icons.js';
const btn=(action,key,off=false,extra='',primary=false)=>`<button type="button" class="ap-btn${primary?' primary':''}" data-a="${action}" ${extra} ${off?'disabled':''}>${t('hostedApps.'+key)}</button>`;
const status=row=>t(({ACTIVE:'hostedApps.active',STARTING:'hostedApps.starting',STOPPING:'hostedApps.stopping',STOPPED:'hostedApps.stopped',ERROR:'hostedApps.error'})[row.computeState]||'hostedApps.error');
function available(u){return (u.host?.templates||[]).filter(template=>template.available);}
function creation(u){
 const {draft,step,busy}=u;
 return `<h1>${t('hostedApps.create')}</h1><p>${t('hostedApps.step',{step})}</p>${step===1?`<label>${t('hostedApps.name')}<input data-in="hostedField" data-id="name" data-focus="hosted-name" value="${esc(draft.name)}" maxlength="30"></label><label>${t('hostedApps.description')}<textarea data-in="hostedField" data-id="description" maxlength="1000">${esc(draft.description)}</textarea></label>`:
 step===2?`<fieldset><legend>${t('hostedApps.templates')}</legend>${btn('hostedChooseTemplate','empty',busy,'aria-pressed="'+!draft.template+'"')}${(u.host?.templates||[]).map(template=>`<button class="ap-btn" type="button" data-a="hostedChooseTemplate" data-id="${esc(template.id)}" aria-pressed="${template.id===draft.template}" ${busy||!template.available?'disabled':''}>${esc(template.framework)} · ${esc(template.name)}</button>`).join('')}</fieldset>`:
 `<dl><dt>${t('hostedApps.name')}</dt><dd>${esc(draft.name)}</dd><dt>${t('hostedApps.templates')}</dt><dd>${esc(available(u).find(x=>x.id===draft.template)?.framework||t('hostedApps.empty'))}</dd></dl>${resources(u,true)}`}
 <footer>${step===1?`<a href="#/apps">${t('hostedApps.cancel')}</a>`:btn('hostedBack','back',busy)} ${step<3?btn('hostedNext','next',busy,'',true):btn('hostedCreate','create',busy||!u.host.configured,'',true)}</footer>`;
}
function resources(u,creation=false){
 const off=u.busy||!u.resourcesReady;
 const label=key=>t('hostedApps.'+key);
 const volumeWrite=u.host.volumeWriteResources&&u.resources.some(item=>item.kind==='uc_volume'&&item.permission==='read_write');
 const volumeHint=volumeWrite?(u.host.volumeEntryResources?'volumeEntryHint':'volumeWriteHint'):'volumeAccessHint';
 const field=(title,content)=>`<label>${label(title)}${content}</label>`;
 const attrs=(item,name)=>`data-in="hostedResourceField" data-field="${name}" data-id="${item.key}" data-focus="hosted-resource-${item.key}-${name}"`;
 const permission=item=>{
  let choices=[];
  if(item.kind==='sql_warehouse')choices=[['use','resourceUse'],['manage','resourceManage']];
  if(item.kind==='job')choices=[['view','jobView'],['run','jobRun']];
  if(item.kind==='uc_table')choices=[['select','tableSelect'],['modify','tableModify']];
  if(item.kind==='experiment')choices=[['can_read','experimentRead'],['can_edit','experimentEdit']];
  if(item.kind==='uc_volume'&&u.host.volumeWriteResources)choices=[['read','secretRead'],['read_write','volumeReadWrite']];
  if(choices.length)return `<select ${attrs(item,'permission')}>${choices.map(([value,key])=>`<option value="${value}" ${item.permission===value?'selected':''}>${label(key)}</option>`).join('')}</select>`;
  const key=item.kind==='database'?'databaseConnect':item.kind==='vector_search_index'?'vectorQuery':item.kind==='uc_table'?'tableSelect':item.permission==='read_write'?'volumeReadWrite':'secretRead';
  return `<input value="${esc(label(key))}" readonly tabindex="-1">`;
 };
 const options=item=>`${!u.resourcePools.some(pool=>pool.id===item.poolId)&&item.poolId?`<option value="${esc(item.poolId)}" selected>${esc(item.poolId)} · ${label('resourceUnavailable')}</option>`:''}${u.resourcePools.map(pool=>`<option value="${esc(pool.id)}" ${pool.id===item.poolId?'selected':''} ${!pool.capabilities.canManagePermissions&&pool.id!==item.poolId?'disabled':''}>${esc(pool.name)}</option>`).join('')}`;
 const assetPicker=item=>{
  const volume=item.kind==='uc_volume',path=volume?item.volumePath:item.tablePath;
  const input=volume?'readonly tabindex="-1"':`data-in="hostedTablePath" data-id="${item.key}" maxlength="191" spellcheck="false" autocomplete="off" required`;
  return `<div class="ap-hosted-table-target"><label for="hosted-asset-${item.key}">${label(volume?'ucVolume':'ucTable')}</label><div><input id="hosted-asset-${item.key}" ${input} data-focus="hosted-resource-${item.key}-path" value="${esc(path||'')}" placeholder="${esc(t(volume?'tableBrowser.volumePlaceholder':'tableBrowser.placeholder'))}"><button type="button" class="ap-btn" data-a="hostedTableBrowse" data-id="${item.key}" data-focus="hosted-resource-${item.key}-browse" ${volume&&!u.host.volumeResources?'disabled':''}>${ic('folder')}${esc(t('tableBrowser.browse'))}</button></div></div>`;
 };
 const vectorPicker=item=>{
  const indexes=u.vectorIndexes||[],missing=item.indexId&&!indexes.some(index=>index.ref.id===item.indexId);
  return field('vectorIndex',`<select ${attrs(item,'indexId')} required><option value="">${label('vectorChoose')}</option>${missing?`<option value="${esc(item.indexId)}" selected>${esc(item.indexId)} · ${label('resourceUnavailable')}</option>`:''}${indexes.map(index=>`<option value="${esc(index.ref.id)}" ${index.ref.id===item.indexId?'selected':''}>${esc(index.name)}</option>`).join('')}</select>`);
 };
 const jobPicker=item=>{
  const jobs=u.jobs||[],missing=item.jobId&&!jobs.some(job=>job.id===item.jobId);
  return field('jobResource',`<select ${attrs(item,'jobId')} required><option value="">${label('jobChoose')}</option>${missing?`<option value="${esc(item.jobId)}" selected>${esc(item.jobId)} · ${label('resourceUnavailable')}</option>`:''}${jobs.map(job=>`<option value="${esc(job.id)}" ${job.id===item.jobId?'selected':''}>${esc(job.name)}</option>`).join('')}</select>`);
 };
 const experimentPicker=item=>{
  const experiments=u.experiments||[],missing=item.experimentId&&!experiments.some(experiment=>experiment.id===item.experimentId);
  return field('experimentResource',`<select ${attrs(item,'experimentId')} required><option value="">${label('experimentChoose')}</option>${missing?`<option value="${esc(item.experimentId)}" selected>${esc(item.experimentId)} · ${label('resourceUnavailable')}</option>`:''}${experiments.map(experiment=>`<option value="${esc(experiment.id)}" ${experiment.id===item.experimentId?'selected':''}>${esc(experiment.name)}</option>`).join('')}</select>`);
 };
 const databasePicker=item=>{
  const projects=u.lakebaseProjects||[],missing=item.lakebaseProjectId&&!projects.some(project=>project.id===item.lakebaseProjectId);
  return field('databaseResource',`<select ${attrs(item,'lakebaseProjectId')} required><option value="">${label('databaseChoose')}</option>${missing?`<option value="${esc(item.lakebaseProjectId)}" selected>${esc(item.lakebaseProjectId)} · ${label('resourceUnavailable')}</option>`:''}${projects.map(project=>`<option value="${esc(project.id)}" ${project.id===item.lakebaseProjectId?'selected':''}>${esc(project.name)}</option>`).join('')}</select>`);
 };
 const secretPicker=item=>{
  const scopes=u.secretScopes||[],choice=u.secretChoices?.get(item.scopeId),keys=choice?.keys||[];
  const unavailable=value=>`<option value="${esc(value)}" selected>${esc(value)} · ${label('resourceUnavailable')}</option>`;
  const options=(items,selected)=>`${selected&&!items.some(item=>item.id===selected)?unavailable(selected):''}${items.map(item=>`<option value="${esc(item.id)}" ${item.id===selected?'selected':''}>${esc(item.name)}</option>`).join('')}`;
  return `<div class="ap-hosted-secret-target">
   ${field('secretScope',`<select ${attrs(item,'scopeId')} required ${u.host.secretResources?'':'disabled'}><option value="">${label('secretChooseScope')}</option>${options(scopes,item.scopeId)}</select>`)}
   ${field('secretKey',`<select ${attrs(item,'keyId')} required ${choice?.canManage&&keys.length?'':'disabled'}><option value="">${label(choice?.loading?'resourcesLoading':'secretChooseKey')}</option>${options(keys,item.keyId)}</select>`)}
   ${choice?.error||choice&&!choice.loading&&!choice.canManage?`<p role="status" class="ap-muted">${label(choice.error||'secretScopeAccess')}</p>`:
    choice?.canManage&&!keys.length?`<p role="status" class="ap-muted">${label('secretKeysEmpty')}</p>`:''}</div>`;
 };
 return `<section class="ap-hosted-panel" aria-labelledby="hosted-resources-title"><div class="ap-title"><h2 id="hosted-resources-title">${label('resources')}</h2></div><p class="ap-muted">${label('resourcesHint')}</p>
 ${creation?'':`<dl class="ap-hosted-principal"><dt>${label('servicePrincipal')}</dt><dd>${esc(u.row.servicePrincipal.name)}</dd><dt>${label('principalId')}</dt><dd><code>${esc(u.row.servicePrincipal.id)}</code></dd></dl>`}
 ${u.resourcesError?`<p role="alert">${esc(u.resourcesError)}</p>${btn('hostedResourcesReload','reload',u.busy)}`:!u.resourcesReady?`<p role="status">${label('resourcesLoading')}</p>`:
 `<fieldset class="ap-hosted-resources" ${off?'disabled':''}><legend class="sr-only">${label('resources')}</legend>
 <div class="ap-actions">${btn('hostedResourceAdd','resourceAdd',off||u.resources.length>=20||!u.resourcePools.some(pool=>pool.capabilities.canManagePermissions))}${btn('hostedTableAdd','tableAdd',off||u.resources.length>=20||!(u.resourceCatalogs||[]).length)}${u.host.secretResources?btn('hostedSecretAdd','secretAdd',off||u.resources.length>=20||!u.secretScopes?.length):''}${u.host.volumeResources?btn('hostedVolumeAdd','volumeAdd',off||u.resources.length>=20||!u.resourceCatalogs?.length):''}${btn('hostedVectorAdd','vectorAdd',off||!u.host.configured||u.resources.length>=20||!u.vectorIndexes?.length)}${btn('hostedJobAdd','jobAdd',off||!u.host.configured||u.resources.length>=20||!u.jobs?.length)}${btn('hostedDatabaseAdd','databaseAdd',off||!u.host.configured||u.resources.length>=20||!u.lakebaseProjects?.length)}${btn('hostedExperimentAdd','experimentAdd',off||!u.host.configured||u.resources.length>=20||!u.experiments?.length)}</div>
 ${!u.resources.length?`<p class="ap-muted">${label('resourcesEmpty')}</p>`:u.resources.map(item=>`<div class="ap-hosted-resource">
 ${item.kind==='secret'?secretPicker(item):item.kind==='vector_search_index'?vectorPicker(item):item.kind==='job'?jobPicker(item):item.kind==='database'?databasePicker(item):item.kind==='experiment'?experimentPicker(item):item.kind!=='sql_warehouse'?assetPicker(item):field('sqlWarehouse',`<select ${attrs(item,'poolId')} required><option value="">${label('resourceChoose')}</option>${options(item)}</select>`)}
 ${field('resourcePermission',permission(item))}
 ${field('resourceKey',`<input ${attrs(item,'alias')} value="${esc(item.alias)}" maxlength="63" pattern="[a-z][a-z0-9-]{0,62}" required spellcheck="false" autocomplete="off">`)}
 ${btn('hostedResourceRemove','resourceRemove',off,`data-id="${item.key}" aria-label="${esc(t('hostedApps.resourceRemoveNamed',{key:item.alias}))}"`)}</div>`).join('')}
 ${u.resourcePoolsError?`<p role="alert">${esc(u.resourcePoolsError)}</p>${btn('hostedResourcesReload','reload',off||u.resourcesDirty)}`:!u.resourcePools.some(pool=>pool.capabilities.canManagePermissions)?`<p class="ap-muted">${label('resourceNone')}</p>`:''}
 ${u.resourceTablesError?`<p role="alert">${esc(u.resourceTablesError)}</p>${btn('hostedResourcesReload','reload',off||u.resourcesDirty)}`:''}
 ${u.secretScopesError?`<p role="alert">${esc(u.secretScopesError)}</p>${btn('hostedResourcesReload','reload',off||u.resourcesDirty)}`:u.host.secretResources&&!u.secretScopes?.length?`<p class="ap-muted">${label('secretScopesEmpty')}</p>`:''}
 ${u.resources.some(item=>item.kind==='secret')?`<p class="ap-muted">${label('secretAccessHint')}</p>`:''}
 ${u.resources.some(item=>item.kind==='uc_table')?`<p class="ap-muted">${label('tableAccessHint')}</p>`:''}
 ${u.vectorIndexesError?`<p role="alert">${esc(u.vectorIndexesError)}</p>${btn('hostedResourcesReload','reload',off||u.resourcesDirty)}`:!u.vectorIndexes?.length?`<p class="ap-muted">${label('vectorIndexesEmpty')}</p>`:''}
 ${u.jobsError?`<p role="alert">${esc(u.jobsError)}</p>${btn('hostedResourcesReload','reload',off||u.resourcesDirty)}`:!u.jobs?.length?`<p class="ap-muted">${label('jobsEmpty')}</p>`:''}
 ${u.lakebaseProjectsError?`<p role="alert">${esc(u.lakebaseProjectsError)}</p>${btn('hostedResourcesReload','reload',off||u.resourcesDirty)}`:!u.lakebaseProjects?.length?`<p class="ap-muted">${label('databasesEmpty')}</p>`:''}
 ${u.experimentsError?`<p role="alert">${esc(u.experimentsError)}</p>${btn('hostedResourcesReload','reload',off||u.resourcesDirty)}`:!u.experiments?.length?`<p class="ap-muted">${label('experimentsEmpty')}</p>`:''}
 ${u.resources.some(item=>item.kind==='experiment')?`<p class="ap-muted">${label('experimentAccessHint')}</p>`:''}
 ${u.resources.some(item=>item.kind==='database')?`<p class="ap-muted">${label('databaseAccessHint')}</p>`:''}
 ${u.resources.some(item=>item.kind==='job')?`<p class="ap-muted">${label('jobAccessHint')}</p>`:''}
 ${u.resources.some(item=>item.kind==='vector_search_index')?`<p class="ap-muted">${label('vectorAccessHint')}</p>`:''}
 ${u.resources.some(item=>item.kind==='uc_volume')?`<p class="ap-muted">${label(volumeHint)}</p>`:''}
 ${u.resources.some(item=>item.kind==='sql_warehouse'||item.kind==='uc_table')?`<p class="ap-muted">${label('resourceAccessHint')}</p>`:''}${creation?'':`<p class="ap-muted">${label('resourceRestartHint')}</p>
 <div class="ap-actions ap-hosted-form-actions">${btn('hostedResourcesCancel','cancel',off||!u.resourcesDirty)}${btn('hostedResourcesSave','resourceSave',off||!u.resourcesDirty,'',true)}</div>`}</fieldset>`}
 ${u.resourcesSaved?`<p role="status">${label('resourcesSaved')}</p>`:''}</section>`;
}
// Effective Environment (CMP-06): command and env of the deployment in use (or pending), as the server accepted them.
// valueFrom appears only as a reference to the linked resource; the solved value stays on the release and never reaches the screen.
function environment(r){
 const d=r.activeDeployment||r.pendingDeployment,label=key=>t('hostedApps.'+key);
 if(!d)return `<h2>${label('environment')}</h2><p class="ap-muted">${label('environmentNone')}</p>`;
 const env=d.env||[];
 return `<h2>${label('environment')}</h2><p class="ap-muted">${label('environmentHint')}</p>
 <dl class="ap-hosted-principal"><dt>${label('environmentDeployment')}</dt><dd>${esc(phrase(d.state))} · ${esc(d.createdAt)}</dd><dt>${label('environmentRuntime')}</dt><dd>${esc(d.runtime)}</dd><dt>${label('environmentCommand')}</dt><dd><code>${esc(d.command.join(' '))}</code></dd></dl>
 <section class="ap-hosted-panel" aria-labelledby="hosted-env-title"><div class="ap-title"><h3 id="hosted-env-title">${label('environmentVariables')}</h3></div>
 ${env.length?`<dl class="ap-hosted-principal ap-hosted-env">${env.map(entry=>`<dt><code>${esc(entry.name)}</code></dt><dd>${'valueFrom' in entry?`<span class="ap-muted">${label('environmentReference')}</span> <code>${esc(entry.valueFrom)}</code>`:entry.value===''?`<span class="ap-muted">${label('environmentEmptyValue')}</span>`:`<code>${esc(entry.value)}</code>`}</dd>`).join('')}</dl>`:`<p class="ap-muted">${label('environmentEmpty')}</p>`}</section>`;
}
const oboScopes=['sql','catalog.read','files.read'];
// Authorization on behalf of the user: the owner declares the scopes; each person sees and accepts (or revokes) what the App can do on its behalf.
function userAuthorization(u,manage,off){
 const a=u.userAuth;
 if(!a)return '';
 const label=key=>t('hostedApps.'+key),scope=value=>esc(label('oboScope.'+value));
 const draft=u.oboDraft||{enabled:a.enabled,scopes:a.scopes};
 const owner=manage?`<fieldset ${off?'disabled':''}><legend>${label('oboConfigure')}</legend>
 <label><input type="checkbox" data-in="hostedOboEnabled" ${draft.enabled?'checked':''}> ${label('oboEnable')}</label>
 ${oboScopes.map(value=>`<label><input type="checkbox" data-in="hostedOboScope" data-id="${value}" ${draft.scopes.includes(value)?'checked':''} ${draft.enabled?'':'disabled'}> ${scope(value)}</label>`).join('')}
 <p class="ap-muted">${label('oboConfigureHint')}</p>
 <div class="ap-actions">${btn('hostedOboSave','oboSave',off||!(u.oboDirty))}</div></fieldset>`:'';
 const person=!a.enabled?'':a.consent?.current
  ?`<p role="status">${label('oboAccepted')}: ${a.scopes.map(scope).join(', ')}</p><div class="ap-actions">${btn('hostedOboRevoke','oboRevoke',off)}</div>`
  :`<div class="ap-hosted-panel" role="group" aria-labelledby="hosted-obo-title"><h3 id="hosted-obo-title">${label('oboAsk')}</h3><ul>${a.scopes.map(value=>`<li>${scope(value)}</li>`).join('')}</ul><p class="ap-muted">${label('oboAskHint')}</p><div class="ap-actions">${btn('hostedOboAccept','oboAccept',off)}</div></div>`;
 return `<section class="ap-hosted-panel" aria-labelledby="hosted-obo-head"><h2 id="hosted-obo-head">${label('oboTitle')}</h2>${person}${owner}</section>`;
}
function detail(u){
 const r=u.row,manage=r.access.canManage,off=u.busy||!u.host.configured,tab=u.tab||'overview';
 return `<a href="#/apps">${t('hostedApps.title')}</a><h1>${esc(r.name)}</h1><p role="status">${status(r)}${r.computeMessage?' · '+esc(r.computeMessage):''}</p><p>${esc(r.description||'')}</p>
 <div class="ap-actions">${btn('hostedOpen','open',off||r.computeState!=='ACTIVE'||Boolean(u.userAuth?.enabled&&!u.userAuth.consent?.current))}${u.openUrl&&!off&&r.computeState==='ACTIVE'?`<a href="${esc(u.openUrl)}" target="_blank" rel="noopener noreferrer" data-a="hostedOpenTab">${t('hostedApps.openTab')}</a>`:''}
 ${manage?btn('hostedStart','start',off||!(r.canStart??['STOPPED','ERROR'].includes(r.computeState)))+btn('hostedStop','stop',u.busy||!['ACTIVE','STARTING','ERROR'].includes(r.computeState))+btn('hostedPermissions','permissions',u.busy)+btn('hostedDelete','delete',u.busy):''}</div>
 ${u.confirmDelete?standardModal({id:'hosted-delete-title',title:t('hostedApps.delete'),body:`<p>${esc(t('hostedApps.confirmDelete',{name:r.name}))}</p>`,footer:`<button type="button" class="btn" data-a="hostedCancelDelete" data-focus="hosted-delete-cancel" ${u.busy?'disabled':''}>${t('hostedApps.cancel')}</button><button type="button" class="btn danger" data-a="hostedConfirmDelete" ${u.busy?'disabled':''}>${t('hostedApps.delete')}</button>`,closeAction:'hostedCancelDelete',closeDisabled:u.busy,error:u.error||''}):''}
 ${userAuthorization(u,manage,off)}
 <div class="ap-actions ap-hosted-tabs">${btn('hostedTab','overview',u.busy,'data-id="overview" aria-pressed="'+(tab==='overview')+'"')}${btn('hostedTab','deployments',u.busy,'data-id="deployments" aria-pressed="'+(tab==='deployments')+'"')}${manage?btn('hostedTab','environment',u.busy,'data-id="environment" aria-pressed="'+(tab==='environment')+'"')+btn('hostedTab','logs',u.busy,'data-id="logs" aria-pressed="'+(tab==='logs')+'"'):''}</div>
 ${u.tab==='environment'&&manage?environment(r):u.tab==='logs'?`<h2>${t('hostedApps.logs')}</h2><pre>${esc((u.logs||[]).map(log=>log.at+' '+log.stream+' '+log.line).join('\n'))}</pre>`:
 u.tab==='deployments'?`<h2>${t('hostedApps.deployments')}</h2><ul>${(u.deployments||[]).map(d=>`<li>${esc(phrase(d.state))} · ${esc(d.createdAt)} · ${d.source.kind==='workspace'?esc(t('hostedApps.deploySourceWorkspace'))+' <code>'+esc(d.source.folder?.path||'')+'</code>':d.source.kind==='git'?esc(t('hostedApps.deploySourceGit'))+(d.source.git?' <code>'+esc(d.source.git.url)+'</code> @ <code>'+esc(d.source.git.commit.slice(0,7))+'</code>':''):esc(t(d.source.kind==='template'?'hostedApps.deploySourceTemplate':'hostedApps.deploySourceFiles'))}${d.message?' · '+esc(d.message):''}</li>`).join('')}</ul>`:
 manage?`<fieldset ${off?'disabled':''}><legend>${t('hostedApps.deploy')}</legend><label>${t('hostedApps.templates')}<select data-in="hostedTemplate"><option value="">${t('hostedApps.choose')}</option>${available(u).map(x=>`<option value="${esc(x.id)}" ${u.deployTemplate===x.id?'selected':''}>${esc(x.framework)} · ${esc(x.name)}</option>`).join('')}</select></label>
 <label>${t('hostedApps.upload')}<input type="file" data-in="hostedFiles" multiple></label><p>${esc(u.files.map(f=>f.name).join(', '))}</p>
 <label>${t('hostedApps.deployFolder')}<select data-in="hostedDeployFolder" ${u.deployFoldersError||!(u.deployFolders||[]).length?'disabled':''}><option value="">${t('hostedApps.deployFolderChoose')}</option>${(u.deployFolders||[]).map(folder=>`<option value="${esc(folder.id)}" ${u.deployFolder===folder.id?'selected':''}>${esc(folder.path)}</option>`).join('')}</select></label>
 <label><input type="checkbox" data-in="hostedGitUse" ${u.gitUse?'checked':''}> ${t('hostedApps.deployGit')}</label>
 ${u.gitUse?`<fieldset><label>${t('hostedApps.gitProvider')}<select data-in="hostedGitProvider">${['gitHub','gitLab','bitbucketCloud','azureDevOpsServices','gitHubEnterprise','gitLabEnterpriseEdition','bitbucketServer','awsCodeCommit'].map(p=>`<option value="${p}" ${(u.gitProvider||'gitHub')===p?'selected':''}>${esc(p)}</option>`).join('')}</select></label>
 <label>${t('hostedApps.gitUrl')}<input type="url" data-in="hostedGitUrl" value="${esc(u.gitUrl||'')}" placeholder="https://github.com/org/repo.git" autocomplete="off"></label>
 <label>${t('hostedApps.gitRefKind')}<select data-in="hostedGitRefKind">${['branch','tag','commit'].map(k=>`<option value="${k}" ${(u.gitRefKind||'branch')===k?'selected':''}>${t('hostedApps.gitRef.'+k)}</option>`).join('')}</select></label>
 <label>${t('hostedApps.gitRefValue')}<input type="text" data-in="hostedGitRef" value="${esc(u.gitRef||'')}" autocomplete="off"></label>
 <label>${t('hostedApps.gitPath')}<input type="text" data-in="hostedGitPath" value="${esc(u.gitPath||'')}" autocomplete="off"></label>
 <p class="ap-muted">${t('hostedApps.gitHint')}</p></fieldset>`:''}
 ${u.deployFoldersError?`<p role="alert">${esc(u.deployFoldersError)}</p>`:`<p class="ap-muted">${t('hostedApps.deployFolderHint')}</p>`}<div class="ap-actions">${btn('hostedDeploy','deploy',off||!u.deployTemplate&&!u.files.length&&!u.deployFolder&&!u.gitUse,'',true)}</div></fieldset>${resources(u)}`:''}`;
}
export function hostedAppsContent(u){
 if(u.status==='loading')return `<p role="status">${t('hostedApps.loading')}</p>`;
 if(u.status==='error')return `<div class="ap-title"><h1>${t('hostedApps.title')}</h1></div><p role="alert">${esc(u.error)}</p><div class="ap-actions">${btn('hostedReload','tryAgain')}</div>`;
 return `${!u.host.configured?`<p role="status">${t('hostedApps.unavailable')}</p>`:''}${u.error&&!u.confirmDelete?`<p role="alert">${esc(u.error)}</p>`:''}${u.sub==='create'?creation(u):u.row?detail(u):
 hostedAppsIndex(u)}${tableBrowser(u.tableBrowser)}`;
}
