import {S} from '../core/store.js';
import {sessionInfo} from '../core/session-info.js';
import {t} from '../core/i18n.js';
import {CUSTOM_SOURCE,FHIR_SOURCE,HL7_SOURCE,DICOMWEB_SOURCE,KAFKA_SOURCE,customConnectorsApi as api} from '../services/custom-connectors-api.js';
import {catalogApi} from '../services/catalog-api.js';
import {managedConnectorsApi,isOAuthSpec,oauthAppBody,oauthReturnText,stripOAuthParams} from '../services/managed-connectors-api.js';
import {volumesApi} from '../services/volumes-api.js';
import {friendlyError} from '../real/friendly.js';
import {render} from '../shell/render.js';

const scope=()=>{const {tenantId,workspaceId,subjectId}=sessionInfo.get();return JSON.stringify([tenantId,workspaceId,subjectId]);};
let read;
const state=()=>S.ui.customConnector;
const active=u=>state()===u&&u.scope===scope()&&!u.signal.aborted&&S.ui.route==='data-ingestion';
const paint=u=>{if(active(u))render();};
export function cancelCustomConnector(){read?.abort();read=null;S.ui.customConnector=null;}
// managedSpec (DAT-248, slices 3 and 4): managed connector driven by spec; with auth oauth_u2m the credentials enter only by the consent of admin.
export async function loadCustomConnector(definitionId,source,managedSpec=null){
  cancelCustomConnector();
  const controller=read=new AbortController();
  const fhir=source===FHIR_SOURCE, hl7=source===HL7_SOURCE, dicomweb=source===DICOMWEB_SOURCE, kafka=source===KAFKA_SOURCE, managed=managedSpec||null, oauth=isOAuthSpec(managedSpec);
  const u=S.ui.customConnector={status:'loading',scope:scope(),signal:controller.signal,step:fhir||hl7||dicomweb||kafka||managed||definitionId?'connection':'register',fhir,hl7,dicomweb,kafka,managed,oauth,oauthStatus:null,notice:oauthReturnText(S.ui.params.oauth,S.ui.params.reason),definitionId,definitions:[],connections:[],schedules:[],connection:null,tables:[],operation:null,catalogs:[],schemas:[]};
  // The return of the provider was read: exits the URL (reload does not repeat the message; none of the request is in the history).
  if(S.ui.params.oauth){delete S.ui.params.oauth;delete S.ui.params.reason;history.replaceState(null,'',stripOAuthParams(location.hash));}
  paint(u);
  try{
    if(fhir||hl7||dicomweb||kafka){const preset=await (fhir?api.prepareFhir():hl7?api.prepareHl7():dicomweb?api.prepareDicomweb():api.prepareKafka());if(!active(u))return;u.definitionId=preset.ref.id;}
    if(managed){const preset=await managedConnectorsApi.prepare(managed.id);if(!active(u))return;u.definitionId=preset.ref.id;}
    const [definitions,connections,schedules]=await Promise.all([api.definitions(u.signal),api.connections(u.signal),api.schedules(u.signal)]);
    if(!active(u))return;
    Object.assign(u,{status:'ready',definitions,connections,schedules});
    if(u.definitionId&&!definitions.some(d=>d.ref.id===u.definitionId))throw Error(t('custom.definitionMissing'));
    // Return of provider (or direct link): the connection comes in the query and already appears selected, with the state of OAuth.
    const wanted=connections.find(c=>c.ref.id===S.ui.params.connection&&c.connector.id===u.definitionId);
    if(wanted){selected(u,wanted);await loadOAuthStatus(u);}
  }catch(error){if(active(u)){u.status='error';u.error=friendlyError(error);}}
  paint(u);
}
async function loadOAuthStatus(u){
  if(!u.oauth||!u.connection){u.oauthStatus=null;return;}
  const id=u.connection.ref.id;
  const status=await managedConnectorsApi.oauthStatus(id,u.signal);
  if(active(u)&&u.connection?.ref.id===id)u.oauthStatus=status;
}
const wait=(signal)=>new Promise((resolve,reject)=>{
  const stop=()=>{clearTimeout(timer);reject(signal.reason);};
  const timer=setTimeout(()=>{signal.removeEventListener('abort',stop);resolve();},1000);
  if(signal.aborted)stop();else signal.addEventListener('abort',stop,{once:true});
});
async function follow(u,operation){
  while(active(u)&&!['succeeded','failed'].includes(operation.state)){
    u.operation=operation;paint(u);
    await wait(u.signal);
    operation=await api.operation(operation.ref.id,u.signal);
  }
  if(!active(u))return null;
  u.operation=operation;
  if(operation.state!=='succeeded')throw Error(t('custom.executionFailed'));
  return operation;
}
async function busy(work){
  const u=state();
  if(!u||u.busy||!active(u))return;
  u.busy=true;u.error=null;paint(u);
  try{await work(u);}
  catch(error){if(active(u))u.error=friendlyError(error);}
  finally{if(active(u)){u.busy=false;paint(u);}}
}
const formOf=el=>{const form=el.closest('form');return form?.reportValidity()?new FormData(form):null;};
const text=(form,key)=>String(form.get(key)||'');
async function libraries(raw,signal){
  const paths=raw.split(/\r?\n/).map(line=>line.trim()).filter(Boolean);
  if(paths.length>8||new Set(paths).size!==paths.length)throw Error(t('custom.libraryLimit'));
  return Promise.all(paths.map(async item=>{
    const match=/^\/Volumes\/([^/]+)\/([^/]+)\/([^/]+)\/(.+-none-any\.whl)$/i.exec(item);
    if(!match)throw Error(t('custom.libraryPath'));
    const volume=await volumesApi.find(match.slice(1,4).join('.'),signal);
    if(!volume?.volumeId||volume.external)throw Error(t('custom.libraryPath'));
    return {volume:volume.volumeId,path:match[4]};
  }));
}
function activeDefinition(u){return u.definitions.find(d=>d.ref.id===u.definitionId);}
function selected(u,connection){
  u.connection=connection;u.tables=[];u.operation=null;u.source=null;u.discovery=null;u.oauthStatus=null;
}
async function schemas(u,catalog){
  u.catalog=catalog;u.schemas=[];u.schema='';
  const items=catalog?await catalogApi.listSchemas(catalog,u.signal):[];
  if(active(u)&&u.catalog===catalog){u.schemas=items;u.schema=items.length===1?items[0].name:'';}
}
export const customConnectorActions={
  customRetry(){return loadCustomConnector(S.ui.params.definition,S.ui.params.source);},
  customRegister(el){
    const form=formOf(el);if(!form)return;
    return busy(async u=>{
      const file=form.get('source');
      if(!(file instanceof File)||!file.name.endsWith('.py')||!file.size||file.size>100000)throw Error(t('custom.sourceFile'));
      const body={sourceName:text(form,'sourceName'),connectionSpec:text(form,'connectionSpec'),source:await file.text(),libraries:await libraries(text(form,'libraries'),u.signal)};
      const name=text(form,'displayName').trim();if(name)body.displayName=name;
      const made=await api.register(body);
      if(active(u))location.hash='#/data-ingestion?source='+CUSTOM_SOURCE+'&definition='+encodeURIComponent(made.ref.id);
    });
  },
  customExisting(el){
    const form=formOf(el),u=state();if(!form||!u||u.busy)return;
    const connection=u.connections.find(c=>c.ref.id===text(form,'connection')&&c.connector.id===u.definitionId);
    if(connection){selected(u,connection);u.creating=false;paint(u);if(u.oauth)void busy(loadOAuthStatus);}
  },
  // OAuth U2M (DAT-248, slice 4): admin save the app (secret write-only), get consent on the provider and disconnect (repeat and delete the tokens).
  customOAuthApp(el){
    const form=formOf(el);if(!form)return;
    return busy(async u=>{
      if(!u.connection)return;
      const status=await managedConnectorsApi.oauthApp(u.connection.ref.id,oauthAppBody({clientId:text(form,'clientId'),clientSecret:text(form,'clientSecret')}));
      if(active(u)){u.oauthStatus=status;u.notice=t('custom.oauth.appSaved');}
      form.get('clientSecret')&&el.closest('form')?.reset();
    });
  },
  customOAuthConnect(){return busy(async u=>{
    if(!u.connection)return;
    const started=await managedConnectorsApi.oauthStart(u.connection.ref.id);
    if(!active(u))return;
    const url=new URL(started.authorizationUrl);
    if(url.protocol!=='https:'&&url.protocol!=='http:')throw Error(t('custom.oauth.badUrl'));
    location.assign(url.toString());
  });},
  customOAuthDisconnect(){return busy(async u=>{
    if(!u.connection)return;
    await managedConnectorsApi.oauthDisconnect(u.connection.ref.id);
    if(!active(u))return;
    u.notice=t('custom.oauth.disconnected');
    await loadOAuthStatus(u);
  });},
  customOAuthRefresh(){return busy(loadOAuthStatus);},
  customNoticeClose(){const u=state();if(u){u.notice='';paint(u);}},
  customNewConnection(){const u=state();if(u&&!u.busy){selected(u,null);u.creating=true;paint(u);}},
  customConnect(el){
    const form=formOf(el);if(!form)return;
    return busy(async u=>{
      const definition=activeDefinition(u), options=Object.create(null),secrets=Object.create(null);
      for(const field of definition.spec.parameters){
        const value=text(form,'option:'+field.name);
        if(value)(field.secret?secrets:options)[field.name]=value;
      }
      // Managed (rest/oauth-rest): the destination comes from the spec, never from the form; with OAuth no secret enters here.
      if(u.oauth)for(const name of Object.keys(secrets))delete secrets[name];
      const host=u.managed?'':text(form,'host').trim();
      let destination=host?{host,port:Number(text(form,'port')),tls:form.has('tls')}:null;
      if(u.fhir||u.dicomweb){
        let endpoint;
        try{endpoint=new URL(options.base_url);}catch{throw Error(t(u.dicomweb?'dicomweb.invalidUrl':'fhir.invalidUrl'));}
        if(!['http:','https:'].includes(endpoint.protocol)||endpoint.username||endpoint.password||endpoint.search||endpoint.hash)throw Error(t(u.dicomweb?'dicomweb.invalidUrl':'fhir.invalidUrl'));
        const tls=endpoint.protocol==='https:';
        destination={host:endpoint.hostname,port:Number(endpoint.port||(tls?443:80)),tls};
      }
      if(u.hl7){
        const match=/^\/Volumes\/([^/]+)\/([^/]+)\/([^/]+)(?:\/(.+))?$/.exec(options.volume_id?.trim()||'');
        if(!match)throw Error(t('hl7.invalidVolume'));
        const volume=await volumesApi.find(match.slice(1,4).join('.'),u.signal);
        if(!volume?.volumeId||volume.external)throw Error(t('hl7.invalidVolume'));
        options.volume_id=volume.volumeId;
        if(match[4])options.directory=match[4];
      }
      const connection=await api.connect({connector:definition.ref.id,name:text(form,'name'),destination,options,secrets});
      if(active(u)){u.connections.push(connection);selected(u,connection);u.creating=false;await loadOAuthStatus(u);}
    });
  },
  customTest(){return busy(async u=>{
    if(!u.connection)return;
    const operation=await follow(u,await api.test(u.connection));
    if(operation){u.tables=operation.tables||[];u.step='source';}
  });},
  customDescribe(el){
    const form=formOf(el);if(!form)return;
    return busy(async u=>{
      const table=text(form,'table'),tableOptions=Object.fromEntries(activeDefinition(u).spec.externalOptions.map(name=>[name,text(form,'table:'+name)]).filter(([,value])=>value));
      if(!u.tables.includes(table))throw Error(t('custom.chooseTable'));
      const source={table,tableOptions};
      const operation=await follow(u,await api.describe(u.connection,source));
      if(!operation)return;
      if(!['append','snapshot'].includes(operation.description?.ingestionType))throw Error(t('custom.modeUnavailable'));
      const catalogs=await catalogApi.listCatalogs({signal:u.signal});
      if(!active(u))return;
      u.catalogs=catalogs;u.source=source;u.discovery=operation;u.step='destination';
      if(catalogs.length===1)await schemas(u,catalogs[0].id);
    });
  },
  customReview(el){
    const form=formOf(el);if(!form)return;
    const u=state();if(!u||u.busy)return;
    const schema=text(form,'schema'),table=text(form,'table');
    if(!u.catalog||!u.schemas.some(item=>item.name===schema)||!/^[A-Za-z_][A-Za-z0-9_]{0,62}$/.test(table)){u.error=t('custom.targetInvalid');paint(u);return;}
    u.target={catalog:u.catalog,schema,table};u.step='review';u.error=null;paint(u);
  },
  customRun(el){
    const form=formOf(el);if(!form)return;
    return busy(async u=>{
      const ingestion={source:u.source,discovery:u.discovery.ref.id,target:u.target},every=text(form,'every');
      let operation;
      if(every){
        const schedule=await api.schedule({connection:u.connection.ref.id,name:text(form,'name')||u.target.table,ingestion,every});
        if(!active(u))return;
        u.schedules.push(schedule);
        operation=await api.operation(schedule.lastIngestion.id,u.signal);
      }else operation=await api.ingest(u.connection,ingestion);
      if(!active(u))return;
      u.step='run';
      await follow(u,operation);
    });
  },
  customSchedule(el){return busy(async u=>{
    const schedule=u.schedules.find(item=>item.ref.id===el.dataset.id&&item.connection.id===u.connection?.ref.id);
    if(!schedule)return;
    const updated=await api.scheduleState(schedule,schedule.state==='active'?'pause':'resume');
    if(active(u))u.schedules=u.schedules.map(item=>item.ref.id===updated.ref.id?updated:item);
  });},
  customBack(){const u=state();if(!u||u.busy)return;u.step=({source:'connection',destination:'source',review:'destination',run:'review'})[u.step]||u.step;u.error=null;paint(u);},
};
export const customConnectorInputs={
  customCatalog(el){return busy(u=>schemas(u,el.value));},
};

export const customConnectorSubmits={
  customRegister:customConnectorActions.customRegister,
  customOAuthApp:customConnectorActions.customOAuthApp,
  customExisting:customConnectorActions.customExisting,
  customConnect:customConnectorActions.customConnect,
  customDescribe:customConnectorActions.customDescribe,
  customReview:customConnectorActions.customReview,
  customRun:customConnectorActions.customRun,
};
