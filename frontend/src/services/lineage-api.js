// Lineage of a table through GET /v1/lineage/{id}?direction=&type=&since= -> {items: [{kind, id, name, direction, lastActivityAt, masked?}]}.
// An item the person cannot read comes back masked: the screen shows it as a hidden row that cannot be opened.
import {phrase} from '../core/i18n.js';
import {request, segment} from '../real/api.js';

export const DIRECTIONS = [['both', phrase('Up and Downstream')], ['upstream', phrase('Upstream')], ['downstream', phrase('Downstream')]];
export const TYPES = [['', phrase('All assets')], ['table', phrase('Tables')], ['notebook', phrase('Notebooks')], ['job', 'Jobs'], ['pipeline', 'Pipelines'], ['dashboard', phrase('Dashboards')], ['query', phrase('Queries')]];
export const PERIODS = [['week', phrase('Last week')], ['month', phrase('Last month')], ['year', phrase('Last year')], ['all', phrase('All time')]];
const DAYS = {week: 7, month: 30, year: 365};
export const sinceOf = (period, now = Date.now()) => DAYS[period] ? new Date(now - DAYS[period] * 86400000).toISOString().replace(/\.\d+Z$/, 'Z') : '';

export function lineageParams({direction = 'both', type = '', period = 'year', rootKind = '', catalog = ''} = {}) {
  const params = new URLSearchParams();
  if (DIRECTIONS.some(([value]) => value === direction)) params.set('direction', direction);
  if (type && TYPES.some(([value]) => value === type)) params.set('type', type);
  if(rootKind&&['dataset','query','run','notebook','job','pipeline','dashboard'].includes(rootKind))params.set('rootKind',rootKind);
  if(catalog)params.set('catalog',catalog);
  const since = sinceOf(period);
  if (since) params.set('since', since);
  return params;
}
const row = item => item.masked===true?{masked:true,direction:['upstream','downstream'].includes(item.direction)?item.direction:null}:{kind:String(item.kind??''),id:String(item.id??''),name:String(item.name??''),path:typeof item.path==='string'?item.path:'',direction:['upstream','downstream'].includes(item.direction)?item.direction:null,lastActivityAt:item.lastActivityAt??null,masked:false};
export const lineageApi = {
  async page(id, options = {}, signal) {
    const query = lineageParams(options).toString(), result = await request(`/v1/lineage/${segment(id)}${query ? '?' + query : ''}`, {signal});
    if (!result.body || !Array.isArray(result.body.items)) throw new Error(phrase('The server returned an incompatible lineage answer.'));
    return {items:result.body.items.map(row),truncated:result.body.truncated===true};
  },
  async list(id,options={},signal){return (await this.page(id,options,signal)).items;},
};
