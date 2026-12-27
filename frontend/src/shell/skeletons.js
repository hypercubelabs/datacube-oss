import {esc} from '../core/utils.js';
import {phaseDelay} from '../core/reveal-once.js';
// DAT-215: the screen is redrawn by HTML on every event; the stroke keeps its phase from the clock (negative delay), so it never restarts.
// The only loading indicator of the app: a still, faint hexagon with a short stroke running along its outline. Colour comes from the surrounding text colour.
const HEX_POINTS='8,2.5 12.76,5.25 12.76,10.75 8,13.5 3.24,10.75 3.24,5.25';
const HEXAGON=()=>'<svg viewBox="0 0 16 16" fill="none" focusable="false" aria-hidden="true"><polygon class="loading-track" points="'+HEX_POINTS+'" stroke="currentColor" stroke-width="1" stroke-linejoin="round"/><polygon class="loading-hex" pathLength="24" style="'+phaseDelay(1000)+'" points="'+HEX_POINTS+'" stroke="currentColor" stroke-width="1" stroke-linejoin="round"/><polygon class="loading-still" points="8,5.5 10.17,6.75 10.17,9.25 8,10.5 5.83,9.25 5.83,6.75" fill="currentColor"/></svg>';
export function spinner(size='inline',label=''){return `<span class="loading-spinner loading-spinner-${size}" data-loading-spinner="true" ${label?`role="status" aria-label="${esc(label)}"`:'aria-hidden="true"'}>${HEXAGON()}</span>`;}
export function skeleton(label){return `<div class="loading-state" data-loading="true" role="status" aria-busy="true">${spinner('large')}<span class="sr-only">${esc(label)}</span></div>`;}
