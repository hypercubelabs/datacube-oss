import {spinner as loadingSpinner} from '../shell/skeletons.js';
import {esc} from '../core/utils.js';
import {phrase, t} from '../core/i18n.js';

// 16 px line icons of the Datacube Database app (own tracks, same grid 16 of the product).
const P={
 db:'<ellipse cx="8" cy="3.5" rx="5.5" ry="2"/><path d="M2.5 3.5v9c0 1.1 2.5 2 5.5 2s5.5-.9 5.5-2v-9M2.5 8c0 1.1 2.5 2 5.5 2s5.5-.9 5.5-2"/>',
 project:'<rect x="3.6" y="3.6" width="8.8" height="8.8" rx="2.2" transform="rotate(45 8 8)"/><circle cx="8" cy="8" r="1.8"/>',
 dashboard:'<rect x="2" y="2" width="12" height="12" rx="1.5"/><path d="M2 6.5h12M7 6.5V14"/>',
 branch:'<circle cx="4" cy="3.5" r="1.7"/><circle cx="4" cy="12.5" r="1.7"/><circle cx="12" cy="6" r="1.7"/><path d="M4 5.2v5.6M12 7.7c0 2.5-2.5 2.8-5.2 2.8"/>',
 settings:'<circle cx="8" cy="8" r="2.2"/><path d="M8 1.5v2M8 12.5v2M1.5 8h2M12.5 8h2M3.4 3.4l1.4 1.4M11.2 11.2l1.4 1.4M12.6 3.4l-1.4 1.4M4.8 11.2l-1.4 1.4"/>',
 genie:'<path d="M3 13h10M5 13c0-2.5 1-4 3-4s3 1.5 3 4M8 9V5M5.5 3.5l2.5-1.5 2.5 1.5"/>',
 monitoring:'<path d="M2 2v12h12"/><path d="M5 10l2.5-3 2 2L13 4.5"/>',
 sql:'<rect x="2" y="2.5" width="12" height="11" rx="1.5"/><path d="M5 6.5l2 1.8-2 1.8M8.5 10.5H11"/>',
 table:'<rect x="2" y="2.5" width="12" height="11" rx="1.5"/><path d="M2 6.5h12M2 10h12M6.5 6.5v7"/>',
 restore:'<path d="M2.5 8a5.5 5.5 0 1 0 1.7-4"/><path d="M2.5 2.5v3h3M8 5v3.2l2 1.3"/>',
 api:'<rect x="2" y="3" width="12" height="3.5" rx="1.7"/><rect x="2" y="9.5" width="12" height="3.5" rx="1.7"/><path d="M4.5 4.75h.01M4.5 11.25h.01"/>',
 chevUpDown:'<path d="M5 6.5L8 3.5l3 3M5 9.5l3 3 3-3"/>',
 chevDown:'<path d="M4 6l4 4 4-4"/>',
 chevRight:'<path d="M6 4l4 4-4 4"/>',
 chevLeft:'<path d="M10 4L6 8l4 4"/>',
 plus:'<path d="M8 3v10M3 8h10"/>',
 plusCircle:'<circle cx="8" cy="8" r="6"/><path d="M8 5v6M5 8h6"/>',
 search:'<circle cx="7" cy="7" r="4.5"/><path d="M10.5 10.5L14 14"/>',
 kebab:'<circle cx="8" cy="3" r=".9" fill="currentColor"/><circle cx="8" cy="8" r=".9" fill="currentColor"/><circle cx="8" cy="13" r=".9" fill="currentColor"/>',
 copy:'<rect x="5.5" y="5.5" width="8" height="8" rx="1.2"/><path d="M10.5 5.5V3.7c0-.7-.5-1.2-1.2-1.2H3.7c-.7 0-1.2.5-1.2 1.2v5.6c0 .7.5 1.2 1.2 1.2h1.8"/>',
 star:'<path d="M8 1.8l1.8 3.8 4.2.6-3 3 .7 4.2L8 11.4l-3.7 2 .7-4.2-3-3 4.2-.6z"/>',
 link:'<path d="M6.5 9.5l3-3M7 4.5l.9-.9a2.6 2.6 0 0 1 3.7 3.7l-.9.9M9 11.5l-.9.9a2.6 2.6 0 0 1-3.7-3.7l.9-.9"/>',
 globe:'<circle cx="8" cy="8" r="6"/><path d="M2 8h12M8 2c2 2 2.5 4 2.5 6S10 12 8 14c-2-2-2.5-4-2.5-6S6 4 8 2z"/>',
 menu:'<path d="M2.5 4h11M2.5 8h11M2.5 12h11"/>',
 close:'<path d="M3.5 3.5l9 9M12.5 3.5l-9 9"/>',
 check:'<path d="M3 8.5l3 3 7-7"/>',
 camera:'<rect x="1.5" y="4" width="13" height="9" rx="1.5"/><circle cx="8" cy="8.5" r="2.5"/><path d="M5.5 4l.8-1.5h3.4l.8 1.5"/>',
 calendar:'<rect x="2" y="3" width="12" height="11" rx="1.5"/><path d="M2 6.5h12M5 1.8v2.4M11 1.8v2.4"/>',
 shield:'<path d="M8 1.8l5 1.8v4c0 3-2.2 5-5 6.2-2.8-1.2-5-3.2-5-6.2v-4z"/>',
 user:'<circle cx="8" cy="5.5" r="2.5"/><path d="M3 13.5c.5-2.5 2.5-3.8 5-3.8s4.5 1.3 5 3.8"/>',
 doc:'<path d="M4 1.8h5l3 3v9.4H4z"/><path d="M9 1.8v3h3"/>',
 external:'<path d="M7 3H3.5v9.5H13V9M9.5 2.5h4v4M13.5 2.5L7.5 8.5"/>',
 chip:'<rect x="4" y="4" width="8" height="8" rx="1"/><rect x="6.5" y="6.5" width="3" height="3"/><path d="M6 1.5v2.5M10 1.5v2.5M6 12v2.5M10 12v2.5M1.5 6h2.5M1.5 10h2.5M12 6h2.5M12 10h2.5"/>',
 refresh:'<path d="M13 8a5 5 0 1 1-1.5-3.6M13 2.5v3h-3"/>',
 hourglass:'<path d="M4 2h8M4 14h8M5 2c0 3 3 3.5 3 6s-3 3-3 6M11 2c0 3-3 3.5-3 6s3 3 3 6"/>',
 tag:'<path d="M2 2h5.5l6.5 6.5-5.5 5.5L2 7.5z"/><circle cx="5.2" cy="5.2" r=".8"/>',
 trash:'<path d="M3 4.5h10M6 4.5V3h4v1.5M4.5 4.5l.6 9h5.8l.6-9"/>',
 pencil:'<path d="M2.5 13.5l.7-3L11 2.7l2.3 2.3L5.5 12.8z"/>',
 play:'<path d="M4.5 3l8 5-8 5z"/>',
 warning:'<path d="M8 2L14.5 13.5h-13z"/><path d="M8 6.5v3.2M8 11.5h.01"/>',
 info:'<circle cx="8" cy="8" r="6"/><path d="M8 7.2v3.8M8 5h.01"/>',
 lightning:'<path d="M9 1.5L3.5 9H8l-1 5.5L12.5 7H8z"/>',
 people:'<circle cx="5.5" cy="5" r="2"/><circle cx="11" cy="6" r="1.6"/><path d="M1.5 13c.4-2.2 2-3.3 4-3.3s3.6 1.1 4 3.3M10 9.8c2 0 3.8 1 4.2 3.2"/>'
};
const F={branchF:'branch',dbF:'db',closeF:'close',projectF:'project',docF:'doc',externalF:'external',feedbackF:'people',collapseF:'menu',plusCircleF:'plus',appsF:'dashboard'};
export const lbHelp=()=>`<svg xmlns="http://www.w3.org/2000/svg" class="dc-ic lb-help" data-dc="help" viewBox="0 0 16 16" fill="none" width="16" height="16" aria-hidden="true" focusable="false"><path d="M8 1.5L13.63 4.75V11.25L8 14.5L2.37 11.25V4.75ZM6 6.5V5h4v2.5L8 9v1M8 11v1.5" stroke="currentColor" fill="none" stroke-width="1" stroke-linecap="square" stroke-linejoin="miter" vector-effect="non-scaling-stroke"/></svg>`;
export function li(name,size=16,cls=''){return `<svg class="lb-i ${cls}" width="${size}" height="${size}" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">${P[F[name]||name]||P.db}</svg>`;}
export const lbLogo=(size=16)=>`<svg xmlns="http://www.w3.org/2000/svg" class="dc-ic lb-logo" data-dc="lakebase" viewBox="0 0 16 16" fill="none" width="${size}" height="${size}" aria-hidden="true" focusable="false"><path d="M2 4.5L8 1.5l6 3-6 3zM2 4.5v7l6 3 6-3v-7M2 8l6 3 6-3M8 7.5v7" stroke="currentColor" fill="none" stroke-width="1" stroke-linecap="square" stroke-linejoin="miter" vector-effect="non-scaling-stroke"/></svg>`;

export const spinner=(label=phrase('Loading'))=>loadingSpinner('large',label);
export const badge=text=>`<span class="lb-badge">${esc(text)}</span>`;
export const status=state=>`<span class="lb-status ${state==='ACTIVE'?'on':state==='SUSPENDED'?'off':'wait'}"><i></i>${esc(t(state==='ACTIVE'?'lakebase.state.active':state==='SUSPENDED'?'lakebase.state.suspended':'lakebase.state.starting'))}</span>`;

export function select({name,value,options,label,cls='',disabled=false,action='lbField',extra=''}){
 const opts=options.map(o=>Array.isArray(o)?o:[o,o]); // [value, text, disabled?]
 return `<span class="lb-select ${cls}"><select name="${esc(name)}" data-in="${action}" ${extra} aria-label="${esc(label||name)}" ${disabled?'disabled':''}>${opts.map(([v,t,off])=>`<option value="${esc(v)}"${String(v)===String(value)?' selected':''}${off?' disabled':''}>${esc(t)}</option>`).join('')}</select>${li('chevDown',14,'lb-select-chev')}</span>`;
}
export function toggle({name,checked,label,action='lbField',disabled=false}){
 return `<label class="lb-switch"><input type="checkbox" name="${esc(name)}" data-in="${action}" ${checked?'checked':''} ${disabled?'disabled':''} role="switch"><i aria-hidden="true"></i><span>${label}</span></label>`;
}
