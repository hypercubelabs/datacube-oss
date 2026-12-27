import { arr, en, id, int, nullable, obj, ref, str, time, literal } from './common.mjs';
const jobEvent={type:'string',maxLength:112,pattern:'^(onStart|onSuccess|onFailure|onDurationWarning|repair-[1-9][0-9]{0,9}-(onStart|onSuccess|onFailure|onDurationWarning)|task-[a-f0-9]{64}-[1-9][0-9]{0,9}-(onStart|onSuccess|onFailure|onDurationWarning))$'};
// R2A (ALR-14): delivering a guard alert to the evaluation (runId) and its event (triggered or back to ok); the public route continues only with job events.
const deliveryEvent={...jobEvent,pattern:jobEvent.pattern.replace('^(','^(triggered|ok|')};
const email={type:'string',format:'email',maxLength:254};
const url={type:'string',format:'uri',maxLength:4096};
const config={oneOf:[obj({type:literal('email'),host:str(253),port:{type:'integer',enum:[443,465]},username:str(254),password:str(4096),from:email,recipients:arr(email,1,50)}),obj({type:literal('slack'),url}),
 // DAT-248 (SET-29): webhook with "Authentication mode" of the reference: No Auth (only URL) or Basic Auth (user and password, which go to the safe like the rest of the configuration).
 {...obj({type:literal('webhook'),url,username:{type:'string',minLength:1,maxLength:254,pattern:'^[^:\\u0000-\\u001f\\u007f]+$'},password:str(4096)},['username','password']),dependentRequired:{username:['password'],password:['username']}},
 // R3B (ALR-10): Microsoft Teams and PagerDuty, as in the reference, are webhooks below: Teams is the webhook URL of the channel; PagerDuty is
 // the integration key (Events API v2). Deliveries always go to events.pagerduty.com. The vault stores both values.
 obj({type:literal('teams'),url}),obj({type:literal('pagerduty'),integrationKey:{type:'string',pattern:'^[A-Za-z0-9]{32}$'}})]};
const types=en('email','slack','webhook','teams','pagerduty');
const request=obj({name:str(200),type:types,config});
export const notifications={
 NotificationDestinationCreate:request,NotificationDestinationUpdate:request,
 NotificationDestination:obj({id,name:str(200),type:types,revision:int(1),createdAt:time,updatedAt:time}),
 NotificationDestinationPage:obj({items:arr(ref('NotificationDestination'),0,200),nextCursor:nullable(str(512))}),
 NotificationDeliveryRequest:obj({destinationId:id,source:obj({kind:en('alert','job','data_quality'),id,runId:id,event:jobEvent},['runId','event'])}),
 NotificationDelivery:obj({id,destinationId:id,source:obj({kind:en('alert','job','data_quality','action','automation','budget','dashboard','model','open_sharing_activation','test'),id,runId:id,event:deliveryEvent,to:arr(email,1,50)},['runId','event','to']),state:en('queued','sending','delivered','failed'),attempts:int(0,5),attemptLog:arr(ref('NotificationAttempt'),0,5),createdAt:time,updatedAt:time}),
 NotificationAttempt:obj({id,deliveryId:id,number:int(1,5),state:en('sending','delivered','failed','interrupted'),occurredAt:time,finishedAt:nullable(time),errorCode:nullable(en('destination_denied','unavailable','network','rejected','timeout','authorization','interrupted'))}),
};
