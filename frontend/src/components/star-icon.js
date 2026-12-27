// Favorite star: outline when off, solid when on (the shared outline icon cannot be filled with CSS).
import {queriesIcon} from './queries-icons.js';
const SOLID='<svg viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><polygon points="8,0.6 10.1,5.6 15.4,6 11.3,9.5 12.6,14.7 8,11.9 3.4,14.7 4.7,9.5 0.6,6 5.9,5.6"/></svg>';
export const starIcon=on=>on?SOLID:queriesIcon('star');
