// DAT-9 part 2: "Explorations" and "Lists" menus of the Object Explorer and the Object View (saved explorations, saved lists and favorites).
import {esc} from '../core/utils.js';
import {T} from '../core/foundry-strings.js';
import {D,typeById,favorites} from '../services/dx-data.js';
import {menuBtn,menuItem,menuLink,menuSep} from './dx-kit.js';

const m=T.m;
const link=s=>menuLink(s.name,`#/explorer?t=${esc(s.type)}&exp=${esc(s.id)}`,typeById(s.type)?.name||'');
export function explorationsMenu(typeId,saveAction){
 const items=D().explorations.filter(s=>s.kind!=='List');
 const body=`${items.length?items.slice(0,8).map(link).join(''):`<span class="dx-mute pad">${m.noExplorations}</span>`}${menuSep}${saveAction?menuItem(m.saveCurrent,'dxExSave',`data-type="${esc(typeId)}"`):menuLink(m.newExploration(typeById(typeId)?.name||''),`#/explorer?t=${esc(typeId)}`)}${menuLink(m.allExplorations,'#/explorer')}`;
 return menuBtn('explorations',m.explorations,body);
}
export function listsMenu(typeId,withAdd){
 const items=D().explorations.filter(s=>s.kind==='List'),favs=favorites();
 const body=`${menuItem(m.favorites,'dxFavs','',{sub:m.favoritesN(favs.length)})}${items.length?items.slice(0,8).map(link).join(''):`<span class="dx-mute pad">${m.noLists}</span>`}${menuSep}${withAdd?menuItem(m.addToList,'dxOvAddToList'):menuItem(m.saveAsList,'dxExSaveList',`data-type="${esc(typeId)}"`)}${menuLink(m.allLists,'#/explorer')}`;
 return menuBtn('lists',m.lists,body);
}
