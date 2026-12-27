import assets from '../data/catalog-icons.json' with {type:'json'};
import {ic} from '../core/icons.js';
export function catalogIcon(name,index=0){return assets[name]?.[index]?`<span class="icon" aria-hidden="true">${assets[name][index]}</span>`:ic(name==='Refresh catalog'?'chevron':name);}
