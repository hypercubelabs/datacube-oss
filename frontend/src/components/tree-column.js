// The one side column with a tree, shared by every enabled screen that has it (Catalog, SQL Editor Catalog panel).
// Behaviour in one place: indentation guides with the active group's line dark, row hover with the "all actions" menu
// button, selected row, expand/collapse chevron, drag-to-resize separator and collapse handle (see panel-handle.js and
// data-resizer in actions/events.js). Wrap the tree in an element with class "tree-column".
// The search box is optional: Catalog and the SQL Editor panel pass search, the Workspace page does not (as in the reference product).
import {phrase} from '../core/i18n.js';
import {esc} from '../core/utils.js';
import {ic} from '../core/icons.js';
import {panelHandle} from './panel-handle.js';
const OFF=`aria-disabled="true" disabled title="${phrase`Not available in this installation yet`}"`;
export const treeGuides=(level,highlight=null)=>Array.from({length:Math.max(0,level-1)},(_,index)=>`<span class="tree-item-indent ${index===highlight?'tree-item-indent-highlighted':''}" style="--indent:${index}" aria-hidden="true"></span>`).join('');
// One tree row. toggle = chevron/leaf html, link = the clickable label html; actions is the (disabled until it has a backend) menu button.
export function treeRow({level,highlight=null,selected=false,busy=false,toggle="",link="",name="",cls="",attrs="",actions=null}){
 return `<div class="catalog-tree-row ${selected?'selected':''} ${cls}" style="--level:${level}" ${attrs} ${busy?'aria-busy="true"':''}>${treeGuides(level,highlight)}${toggle}${link}${actions??`<button class="tree-actions icon-btn" ${OFF} aria-label="${phrase`All actions for ${esc(name)} (not available in this installation yet)`}">${ic('more')}</button>`}</div>`;
}
export const treeLeaf='<span class="tree-chevron leaf" aria-hidden="true"></span>';

// Search behaviour shared by every tree: filters rows by name (a parent stays when a loaded child matches) and opens the branches that match.
export function treeFilter(query,childrenOf=()=>[]){
 const q=String(query||'').trim().toLowerCase();
 const matches=item=>!q||String(item.name).toLowerCase().includes(q)||childrenOf(item).some(matches);
 return {active:!!q,matches,opensBranch:item=>!!q&&childrenOf(item).some(matches)};
}
const searchBox=({action,value,filter='',label=phrase('Type to search')})=>`<label class="catalog-tree-filter"><span class="sr-only">${esc(label)}</span><input data-in="${esc(action)}" aria-label="${esc(label)}" placeholder="${esc(label)}" value="${esc(value)}">${filter}</label>`;
// Drag separator (data-resizer, actions/events.js) and the round collapse/reopen button.
export function treeEdge({resize,handle,collapsed=false}){
 const separator=collapsed?'':`<div class="panel-resizer ${esc(resize.cls||'')}" role="separator" aria-label="${phrase`Resize ${esc(handle.label||phrase('side panel'))}`}" aria-orientation="vertical" tabindex="0" data-resizer data-resizer-key="${esc(resize.key)}" ${resize.varName?`data-resizer-var="${esc(resize.varName)}"`:''} ${resize.offset?`data-resizer-offset="${resize.offset}"`:''} data-resizer-min="${resize.min}" data-resizer-max="${resize.max}"></div>`;
 return separator+panelHandle({key:handle.key,collapsed,cls:handle.cls||'',label:handle.label||'side panel'});
}
// The whole column: header (title + actions), optional engine row and intro, search box, the tree, separator and collapse button.
// Per screen only these change: cls/attrs of the aside, title, actions, engine, intro, search, treeLabel/treeCls/treeAttrs, body, resize, handle.
export function treeColumn({cls='',attrs='',title,actions='',engine='',intro='',search=null,treeLabel=phrase('Tree'),treeCls='',treeAttrs='',body='',resize,handle,collapsed=false}){
 if(collapsed)return treeEdge({resize,handle,collapsed:true});
 return `<aside class="${esc(cls)}" ${attrs}><header><strong>${esc(title)}</strong><span class="spacer"></span>${actions}</header>${engine}${intro}${search?searchBox(search):''}<div class="tree-column ${esc(treeCls)}" role="tree" aria-label="${esc(treeLabel)}" ${treeAttrs}>${body}</div></aside>${treeEdge({resize,handle})}`;
}
