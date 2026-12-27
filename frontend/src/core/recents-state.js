import {S} from './store.js';
export function recentsState(){return S.ui.recents??={query:'',types:[],period:'',status:'idle',items:[],error:null};}
