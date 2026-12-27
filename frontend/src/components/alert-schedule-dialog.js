// "Edit schedule" dialog of the reference alert editor: Every N Minute/Hour, Day at hh:mm, Week on a weekday, Month on a day,
// or "Show cron syntax" (a Quartz expression), in the chosen time zone (DAT-277, ALR-23). Save creates the alert (new) or edits it.
import {esc} from '../core/utils.js';
import {phrase, t} from '../core/i18n.js';
import {SCHEDULE_UNITS,WEEKDAYS,timeZones} from '../services/alert-bodies.js';
const range=n=>Array.from({length:n},(_,i)=>i);
const two=n=>String(n).padStart(2,'0');
const select=(label,action,items,selected,extra='')=>`<select aria-label="${esc(label)}" data-in="${action}" ${extra}>${items.map(([v,text])=>`<option value="${esc(v)}"${String(v)===String(selected)?' selected':''}>${esc(text)}</option>`).join('')}</select>`;
// "(UTC-03:00) America/Sao_Paulo": the offset the zone has today, as the reference list shows it.
const offset=zone=>{try{const part=new Intl.DateTimeFormat('en',{timeZone:zone,timeZoneName:'longOffset'}).formatToParts(new Date()).find(p=>p.type==='timeZoneName')?.value||'GMT';const m=/GMT([+-]\d{2}):?(\d{2})?/.exec(part);return m?`UTC${m[1]}:${m[2]||'00'}`:'UTC+00:00';}catch{return 'UTC+00:00';}};
let zoneOptions=null;
const zones=()=>zoneOptions??=timeZones().map(zone=>[zone,`(${offset(zone)}) ${zone}`]);
export function scheduleDialog(o){
 const s=o.sched,busy=o.saving?'disabled':'';
 const units=SCHEDULE_UNITS.map(([v,text])=>[v,text]);
 const every=['minute','hour'].includes(s.unit)?`<input type="number" min="1" aria-label="${phrase`Every`}" data-in="alertSchedEvery" value="${esc(s.every)}" ${busy}>`:'';
 const hours=select(phrase('Hours'),'alertSchedHour',range(24).map(h=>[h,two(h)]),s.hour,busy),minutes=select(phrase('Minutes'),'alertSchedMinute',range(60).map(m=>[m,two(m)]),s.minute,busy);
 let when='';
 if(s.unit==='hour')when=`<span>${phrase`at`}</span>${minutes}<span>${phrase`minutes past the hour`}</span>`;
 if(s.unit==='day')when=`<span>${phrase`at`}</span>${hours}<span>:</span>${minutes}`;
 if(s.unit==='week')when=`<span>${phrase`on`}</span>${select(phrase('Weekday'),'alertSchedWeekday',WEEKDAYS.map((d,i)=>[i,d]),s.weekday,busy)}<span>${phrase`at`}</span>${hours}<span>:</span>${minutes}`;
 if(s.unit==='month')when=`<span>${esc(t('alerts.scheduleDialog.onDay'))}</span>${select(t('alerts.scheduleDialog.dayOfMonth'),'alertSchedMonthDay',range(31).map(d=>[d+1,String(d+1)]),s.monthDay??1,busy)}<span>${phrase`at`}</span>${hours}<span>:</span>${minutes}`;
 const fields=s.cron?`<label class="alert-schedule-cron-text"><span>${esc(t('alerts.scheduleDialog.cron'))}</span><input type="text" data-in="alertSchedCronText" data-focus="alert-cron" spellcheck="false" autocomplete="off" aria-label="${esc(t('alerts.scheduleDialog.cron'))}" value="${esc(s.cronText||'')}" ${busy}></label><p class="alert-schedule-hint">${esc(t('alerts.scheduleDialog.cronHint'))}</p>`:`<div class="alert-schedule-row"><span>${phrase`Every`}</span>${every}${select(phrase('Unit'),'alertSchedUnit',units,s.unit,busy)}${when}</div>`;
 return `<div class="modal-wrap" data-modal-root><section class="modal alert-schedule-dialog" role="dialog" aria-modal="true" aria-labelledby="alert-schedule-title"><header><h2 id="alert-schedule-title">${phrase`Edit schedule`}</h2><button class="icon-btn" type="button" data-a="alertSchedCancel" aria-label="${phrase`Close`}">×</button></header><form data-submit="alertSchedSave"><h3>${phrase`Schedule`}</h3>${fields}<label class="alert-schedule-cron"><input type="checkbox" data-in="alertSchedCron" ${s.cron?'checked':''} ${busy}> ${phrase`Show cron syntax`}</label><h3>${phrase`Timezone`}</h3>${select(t('alerts.scheduleDialog.timezone'),'alertSchedZone',zones(),s.timezone,busy)}${o.error?`<p class="form-error" role="alert">${esc(o.error)}</p>`:''}<footer><button class="btn" type="button" data-a="alertSchedCancel">${phrase`Cancel`}</button><button class="btn primary" type="submit" ${busy}>${o.saving?phrase('Saving…'):phrase('Save')}</button></footer></form></section></div>`;
}
