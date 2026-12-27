import {S} from './store.js';
export function searchState(){return S.ui.search||=( {query:'',type:'',mine:false,status:'idle',items:[],error:null,index:-1,position:null,page:{query:'',type:'',mine:false,certification:'',owner:'',after:'',before:'',sort:'relevance',nextCursor:null,more:false,status:'idle',items:[],error:null}} );}

export function searchUi(){return S.ui.searchUi||={panel:false,menu:'',scope:'current',domain:'',view:'detail',allTypes:false,closed:{},moreQuery:''};}
