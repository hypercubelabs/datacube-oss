// Date format and Time format of workspace (Settings › Workspace admin › Appearance, DAT-272): are valid for the dates of all screens.
// Screens write toLocaleString/toLocaleDateString/toLocaleTimeString dates in the language of the interface (intlLocale) or without language;
// It is here, in one place, that these calls follow the chosen format. With the two in locale (default), nothing changes.
// You stay out of it which is not a date for a person to read: call with another language (e.g. 'sv-SE' for file stamps), partial date
// (only month and day, only month and year, weekday) and invalid date.
import {intlLocale} from './i18n.js';

const proto = Date.prototype;
const original = {toLocaleString: proto.toLocaleString, toLocaleDateString: proto.toLocaleDateString, toLocaleTimeString: proto.toLocaleTimeString};
let formats = {date: 'locale', time: 'locale'}, installed = false;

const pad = (value, size = 2) => String(value).padStart(size, '0');
// Parts of the instant in the spindle requested by the screen (or browser), in Latin numerals and Gregorian calendar.
function parts(date, timeZone) {
  const list = new Intl.DateTimeFormat(undefined, {timeZone, calendar: 'gregory', numberingSystem: 'latn', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23'}).formatToParts(date);
  const get = type => list.find(part => part.type === type)?.value ?? '';
  return {YYYY: get('year'), MM: get('month'), DD: get('day'), HH: get('hour') === '24' ? '00' : get('hour'), mm: get('minute'), ss: get('second'), SSS: pad(date.getMilliseconds(), 3)};
}
const DATE = {'YYYY-MM-DD': p => `${p.YYYY}-${p.MM}-${p.DD}`, 'DD/MM/YYYY': p => `${p.DD}/${p.MM}/${p.YYYY}`, 'MM/DD/YYYY': p => `${p.MM}/${p.DD}/${p.YYYY}`, 'DD/MM/YY': p => `${p.DD}/${p.MM}/${p.YYYY.slice(-2)}`, 'MM/DD/YY': p => `${p.MM}/${p.DD}/${p.YYYY.slice(-2)}`, 'YY/MM/DD': p => `${p.YYYY.slice(-2)}/${p.MM}/${p.DD}`};
const TIME = {'HH:mm': p => `${p.HH}:${p.mm}`, 'HH:mm:ss': p => `${p.HH}:${p.mm}:${p.ss}`, 'HH:mm:ss.SSS': p => `${p.HH}:${p.mm}:${p.ss}.${p.SSS}`};

// What the screen asked for: the entire date, the time, the two, or something that the workspace format does not replace (null).
function wants(options, method) {
  const o = options ?? {};
  const time = !!(o.timeStyle || o.hour || o.minute || o.second);
  const fullDate = !!(o.dateStyle || (o.year && o.month && o.day));
  const partialDate = !fullDate && !!(o.year || o.month || o.day || o.weekday || o.era);
  if (o.weekday || partialDate) return null;
  if (!options || (!time && !fullDate)) return {date: method !== 'toLocaleTimeString', time: method !== 'toLocaleDateString'};
  return {date: fullDate, time};
}
const timeOnly = options => { const keep = {}; for (const key of ['hour', 'minute', 'second', 'hour12', 'hourCycle', 'timeZone', 'timeStyle']) if (options?.[key] !== undefined) keep[key] = options[key]; return keep; };
const dateOnly = options => { const keep = {}; for (const key of ['year', 'month', 'day', 'timeZone', 'dateStyle']) if (options?.[key] !== undefined) keep[key] = options[key]; return keep; };

function format(date, locales, options, method) {
  const ours = formats.date !== 'locale' || formats.time !== 'locale';
  if (!ours || Number.isNaN(date.getTime()) || (locales !== undefined && locales !== intlLocale())) return null;
  const want = wants(options, method);
  if (!want || (!want.date && !want.time)) return null;
  const p = parts(date, options?.timeZone);
  const out = [];
  if (want.date) out.push(formats.date === 'locale' ? original.toLocaleDateString.call(date, locales, options ? dateOnly(options) : undefined) : DATE[formats.date](p));
  if (want.time) out.push(formats.time === 'locale' ? original.toLocaleTimeString.call(date, locales, options ? timeOnly(options) : undefined) : TIME[formats.time](p));
  return out.join(' ');
}
function install() {
  if (installed) return;
  installed = true;
  for (const method of Object.keys(original)) proto[method] = function (locales, options) { return format(this, locales, options, method) ?? original[method].call(this, locales, options); };
}
/** Apply workspace formats (from GET /v1/session or from recording in Settings). Unknown values return to language. */
export function setDateFormats({dateFormat = 'locale', timeFormat = 'locale'} = {}) {
  formats = {date: DATE[dateFormat] ? dateFormat : 'locale', time: TIME[timeFormat] ? timeFormat : 'locale'};
  if (formats.date !== 'locale' || formats.time !== 'locale') install();
}
