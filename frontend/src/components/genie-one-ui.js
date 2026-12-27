import {phrase, intlLocale} from '../core/i18n.js';
import art from '../core/genie-one-art.json';
import {markdownSafe} from '../core/markdown-safe.js';
import {branded,tessCube} from '../core/brand.js';
import {esc} from '../core/utils.js';

// Simple icons (16x16, trace) from Tess. The brand lamp comes from the same SVG from the app menu.
const P={
 plus:'M8 2v12M2 8h12',
 folder:'M1.500 3.500h4.500l1.500 1.500h7v8.500h-13z',
 close:'M3.5 3.5l9 9M12.5 3.5l-9 9',
 chevron:'m4 6 4 4 4-4',
 right:'m6 3 5 5-5 5',
 search:'M7 1.8a5.2 5.2 0 1 0 0 10.4A5.2 5.2 0 0 0 7 1.8m3.8 8.6L14.5 14',
 more:'M3 8h.01M8 8h.01M13 8h.01',
 chat:'M2 3h12v8H8l-3 3v-3H2z',
 send:'M8 13V3M3.5 7.5 8 3l4.5 4.5',
 stop:'M4.5 4.5h7v7h-7z',
 up:'M5 7v7H2.5V7zM5 7l2.5-5c1.2 0 1.7.8 1.5 2L8.6 6.5h4a1.2 1.2 0 0 1 1.2 1.5L12.8 12.5A1.5 1.5 0 0 1 11.3 14H5',
 down:'M5 9V2H2.5v7zM5 9l2.5 5c1.2 0 1.7-.8 1.5-2l-.4-2.5h4a1.2 1.2 0 0 0 1.2-1.5L12.800 3.500A1.500 1.500 0 0 0 11.300 2H5',
 copy:'M5.5 5.5h7v8h-7zM3.5 10.5v-8h7',
 download:'M8 2v8M4.5 7 8 10.5 11.500 7M3 13.5h10',
 lock:'M4.500 7h7v6.500h-7zM6 7V5a2 2 0 0 1 4 0v2',
 briefcase:'M2.500 5h11v8h-11zM6 5V3h4v2M2.500 9h11',
 skill:'M3.500 2h9v12L8 11l-4.500 3z',
 plug:'M6 4 4 6l1.500 1.500L3 10l3 3 2.500-2.500L10 12l2-2M9 5l2-2M11 7l2-2',
 sched:'M2.500 3.500h11v10h-11zM2.500 6.500h11M5 2v3M11 2v3',
 bars:'M3 13V6M7 13V3M11 13V8M14 13V5',
 pin:'M9 2l5 5-2 1-2.500 2.500.5 3.500-1 .5-3-3-3 3-.5-.5 3-3-3-3 .5-1 3.500.5L7 4z',
 rename:'M2.500 13.500l.8-3L11 2.800a1.400 1.400 0 0 1 2 0l.2.2a1.400 1.400 0 0 1 0 2L5.500 12.700z',
 trash:'M3 4.500h10M6 4.500V3h4v1.500M4.500 4.500l.5 9h6l.5-9',
 share:'M8 10V2M5 4.500 8 2l3 2.500M3 8v6h10V8',
 doc:'M4 2h5l3 3v9H4zM9 2v3h3M6 8h4M6 10.500h4',
 chart:'M3 13V7M7 13V3M11 13V9M14 13H2',
 grid:'M2.500 2.500h4v4h-4zM9.500 2.500h4v4h-4zM2.500 9.500h4v4h-4zM9.500 9.500h4v4h-4z',
 list:'M2 4h12M2 8h12M2 12h12',
 refresh:'M13 8a5 5 0 1 1-1.600-3.700M13 2.500v3h-3',
 filters:'M3 4h5M11 4h2M3 12h2M8 12h5M8 2v4M5 10v4',
 star:'M8 2l1.800 3.800 4.200.5-3.100 2.900.8 4.100L8 11.200 4.300 13.300l.8-4.100L2 6.300l4.200-.5z',
 image:'M2.500 3h11v10h-11zM2.500 11l3-3 2.500 2.500 2-2 3.500 3.500M10 6.500h.01',
 help:'M8 14A6 6 0 1 0 8 2a6 6 0 0 0 0 12M6.300 6.300A1.800 1.800 0 0 1 8 5a1.700 1.700 0 0 1 .7 3.200C8.200 8.500 8 8.800 8 9.500M8 11.500h.01',
 cloud:'M4.500 12.500a3 3 0 0 1-.4-6A4.200 4.200 0 0 1 12 6a2.800 2.800 0 0 1-.5 6.500z',
 attach:'M11 6 6.500 10.500a1.500 1.500 0 0 0 2.100 2.100L13 8.200a3 3 0 0 0-4.200-4.200L4.500 8.300a4.500 4.500 0 0 0 6.400 6.400',
 menu:'M2 3.500h12M2 8h12M2 12.500h12',
 check:'m3 8.500 3.500 3.500L13 4.500',
 alert:'M8 14A6 6 0 1 0 8 2a6 6 0 0 0 0 12M8 5v4M8 11h.01',
 user:'M8 8a3 3 0 1 0 0-6 3 3 0 0 0 0 6M2.500 14c.4-3 2.600-4.500 5.500-4.500s5.100 1.500 5.500 4.500',
 sparkle:'M8 2l1.200 3.800L13 7l-3.800 1.200L8 12 6.800 8.200 3 7l3.800-1.200z',
 flame:'M8 14a4 4 0 0 0 4-4c0-2.500-2-3.500-2.500-6C7.500 5 4 6.500 4 10a4 4 0 0 0 4 4'
};
export const oi=(name,size=16)=>`<span class="one-icon" aria-hidden="true" style="--s:${size}px"><svg viewBox="0 0 16 16" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="${name==='more'?2.6:1.4}" stroke-linecap="round" stroke-linejoin="round"><path d="${P[name]||P.more}"/></svg></span>`;
// In the Datacube mark, the Tess lamp turns the Tess cube (MARCA.md §7).
export const lamp=(size=40,state='lit')=>`<span class="one-lamp" aria-hidden="true" style="width:${size}px;height:${size}px">${branded()?tessCube(state,'dc-tess-fill'):art.lamp}</span>`;
export const skeleton=(kind,count=4)=>`<div class="one-skeleton one-skeleton-${kind}" role="status" aria-label="${phrase`Loading`}">${Array.from({length:count},()=>'<i></i>').join('')}</div>`;
export const when=value=>{const seconds=Math.max(0,Math.round((Date.now()-new Date(value).getTime())/1000));if(seconds<60)return phrase('Just now');if(seconds<3600)return phrase`${Math.floor(seconds/60)}m ago`;if(seconds<86400)return phrase`${Math.floor(seconds/3600)}h ago`;return new Date(value).toLocaleDateString(intlLocale(),{month:'short',day:'numeric',year:'numeric'});};
export const paragraphs=text=>markdownSafe(text);
