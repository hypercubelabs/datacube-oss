import {phrase, intlLocale} from '../core/i18n.js';
const pad=value=>String(value).padStart(2,'0');
const weekdays=[phrase('Su'),phrase('Mo'),phrase('Tu'),phrase('We'),phrase('Th'),phrase('Fr'),phrase('Sa')];
const esc=value=>String(value??'').replace(/[&<>"']/g,char=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]));
const arrow='<svg xmlns="http://www.w3.org/2000/svg" class="dc-ic" data-dc="chev-right" viewBox="0 0 16 16" fill="none" aria-hidden="true" focusable="false"><path d="M6 4l4 4-4 4" stroke="currentColor" fill="none" stroke-width="1" stroke-linecap="square" stroke-linejoin="miter" vector-effect="non-scaling-stroke"/></svg>';
const check='<svg xmlns="http://www.w3.org/2000/svg" class="dc-ic" data-dc="check" viewBox="0 0 16 16" fill="none" aria-hidden="true" focusable="false"><path d="M2.5 8.5l3.5 3.5 7.5-7.5" stroke="currentColor" fill="none" stroke-width="1" stroke-linecap="square" stroke-linejoin="miter" vector-effect="non-scaling-stroke"/></svg>';

const monthStart=value=>/^\d{4}-\d{2}-01$/.test(value)?value:'';
const dayValue=date=>`${date.getFullYear()}-${pad(date.getMonth()+1)}-${pad(date.getDate())}`;
const timeButton=(field,value,selected)=>`<button type="button" role="option" aria-selected="${value===selected}" data-a="computeMonitorDateTime" data-field="${field}" data-value="${value}">${value}</button>`;

export function monitorCalendar({field='from',value='',viewMonth='',error}={}){
  const selected=value.slice(0,10);
  const time=value.slice(11,16);
  const [hour='',minute='']=time.split(':');
  const month=monthStart(viewMonth)||monthStart(selected?`${selected.slice(0,7)}-01`:'')||dayValue(new Date()).slice(0,7)+'-01';
  const base=new Date(`${month}T00:00:00`);
  const first=new Date(base);
  first.setDate(1-first.getDay());
  const title=base.toLocaleDateString(intlLocale(),{month:'short',year:'numeric'});
  const cell=index=>{
    const day=new Date(first.getFullYear(),first.getMonth(),first.getDate()+index);
    const iso=dayValue(day);
    const outside=day.getMonth()!==base.getMonth();
    return `<button type="button" role="gridcell" aria-selected="${iso===selected}" class="${outside?'outside':''}" data-a="computeMonitorDateDay" data-value="${iso}">${day.getDate()}</button>`;
  };
  const label=field==='from'?phrase('Start##date'):phrase('End');
  return `<div class="popover monitor-calendar" data-pop-root role="dialog" aria-label="${phrase`${label} date`}"><header class="monitor-calendar-header"><button type="button" aria-label="${phrase`Previous year`}" data-a="computeMonitorDateMonth" data-focus="monitor-month-prev-year" data-value="-12">${arrow}</button><button type="button" aria-label="${phrase`Previous month`}" data-a="computeMonitorDateMonth" data-focus="monitor-month-prev" data-value="-1">${arrow}</button><strong>${title}</strong><button type="button" aria-label="${phrase`Next month`}" data-a="computeMonitorDateMonth" data-focus="monitor-month-next" data-value="1">${arrow}</button><button type="button" aria-label="${phrase`Next year`}" data-a="computeMonitorDateMonth" data-focus="monitor-month-next-year" data-value="12">${arrow}</button></header><div class="monitor-calendar-body"><div class="monitor-calendar-grid" role="grid">${weekdays.map(day=>`<span>${day}</span>`).join('')}${Array.from({length:42},(_,index)=>cell(index)).join('')}</div><div class="monitor-calendar-time" aria-label="${phrase`Time`}"><div><span>${phrase`Hour`}</span><div class="monitor-calendar-time-list" role="listbox" aria-label="${phrase`Hour`}">${Array.from({length:24},(_,index)=>timeButton('hour',pad(index),hour)).join('')}</div></div><div><span>${phrase`Minute`}</span><div class="monitor-calendar-time-list" role="listbox" aria-label="${phrase`Minute`}">${Array.from({length:60},(_,index)=>timeButton('minute',pad(index),minute)).join('')}</div></div></div></div>${error?`<p class="monitor-calendar-error" role="alert">${esc(error)}</p>`:''}<footer><button type="button" class="btn primary" data-a="computeMonitorDateOk" ${selected?'':'disabled'}>Ok</button></footer></div>`;
}

const presetSecondary=(hours,now)=>{
  const date=new Date(now-hours*3600000);
  if(hours===1||hours===8) return phrase`from ${date.toLocaleTimeString(intlLocale(),{hour:'2-digit',minute:'2-digit',hour12:false})}`;
  return phrase`from ${date.toLocaleDateString(intlLocale(),{month:'short',day:'numeric'}).replace(',','')}`;
};

export function monitorPresetMenu({hours=8,now=Date.now()}={}){
  const options=[[1,phrase('Last hour')],[8,phrase('Last 8 hours')],[24,phrase('Last 24 hours')],[168,phrase('Last 7 days')],[336,phrase('Last 14 days')]];
  return `<div class="popover monitor-preset-menu" data-pop-root role="menu">${options.map(([optionHours,label])=>`<button type="button" role="menuitemradio" aria-checked="${hours===optionHours}" data-a="computeMonitorPreset" data-hours="${optionHours}"><span>${label}<small>${presetSecondary(optionHours,now)}</small></span>${hours===optionHours?check:''}</button>`).join('')}<hr/><button type="button" role="menuitem" data-a="computeMonitorStatic">${phrase`Back to static value`}</button></div>`;
}

export function monitorChartMenu({visible=[0,1,2]}={}){
  const labels=[phrase('Peak query count'),phrase('Completed query count'),phrase('Running clusters')];
  return `<div class="popover monitor-chart-menu" data-pop-root role="menu" aria-label="${phrase`Charts`}"><header>${phrase`Charts`}</header>${labels.map((label,index)=>`<button type="button" role="menuitemcheckbox" aria-checked="${visible.includes(index)}" data-a="computeMonitorOption" data-focus="monitor-chart-${index}" data-value="${index}"><span>${label}</span>${visible.includes(index)?check:''}</button>`).join('')}</div>`;
}
