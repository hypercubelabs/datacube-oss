/* DOM-only helpers. Keeping DOM access inside calls preserves Node imports. */
function contains(editor,node){return !!editor&&!!node&&(editor===node||editor.contains(node));}
function pathFrom(editor,node){
 const path=[];let current=node;
 while(current&&current!==editor){const parent=current.parentNode;if(!parent)return null;path.unshift([...parent.childNodes].indexOf(current));current=parent;}
 return current===editor?path:null;
}
function nodeAtPath(editor,path){
 let current=editor;
 for(const index of path||[]){if(!Number.isInteger(index)||index<0||index>=current.childNodes.length)return null;current=current.childNodes[index];}
 return current;
}
function textNodes(editor){
 const nodes=[];
 const visit=node=>{for(const child of node.childNodes||[]){if(child.nodeType===3)nodes.push(child);else visit(child);}};
 visit(editor);return nodes;
}
function offsetBefore(editor,target,offset){
 let count=0,found=false;
 const visit=node=>{
  if(found)return;
  if(node===target){
   if(node.nodeType===3)count+=Math.min(Math.max(Number(offset)||0,0),node.nodeValue?.length||0);
   else for(let index=0;index<Math.min(Math.max(Number(offset)||0,0),node.childNodes.length);index++)count+=nodeTextLength(node.childNodes[index]);
   found=true;return;
  }
  if(node.nodeType===3){count+=node.nodeValue?.length||0;return;}
  for(const child of node.childNodes||[])visit(child);
 };
 visit(editor);return found?count:null;
}
function nodeTextLength(node){return node.nodeType===3?(node.nodeValue||'').length:[...node.childNodes||[]].reduce((total,child)=>total+nodeTextLength(child),0);}
function pointAt(editor,offset){
 const desired=Math.max(0,Number(offset)||0),nodes=textNodes(editor);let count=0;
 for(const node of nodes){const length=(node.nodeValue||'').length;if(desired<=count+length)return {node,offset:desired-count};count+=length;}
 if(nodes.length){const node=nodes[nodes.length-1];return {node,offset:(node.nodeValue||'').length};}
 return {node:editor,offset:0};
}
function endpoint(editor,node,offset){
 const linear=offsetBefore(editor,node,offset);if(linear==null)return null;
 const element=node.nodeType===1?node:node.parentElement,cell=element?.closest?.('td,th'),table=cell?.closest('table');
 const cellPoint=cell&&contains(editor,cell)?{table:[...editor.querySelectorAll('table')].indexOf(table),row:cell.parentElement.rowIndex,column:cell.cellIndex,path:pathFrom(cell,node)}:null;
 return {path:pathFrom(editor,node),offset:Number(offset)||0,textOffset:linear,nodeType:node.nodeType,nodeName:node.nodeName,...(cellPoint?{cell:cellPoint}:{})};
}
function resolveEndpoint(editor,bookmark){
 // Structural points distinguish empty cells, paragraph boundaries and images.
 // Only use a retained path when its kind and linear position still agree.
 if(!bookmark||typeof bookmark!=='object')return null;
 if(bookmark.cell&&editor.querySelectorAll){const {table,row,column,path}=bookmark.cell,cell=editor.querySelectorAll('table')[table]?.rows[row]?.cells[column],point=cell&&nodeAtPath(cell,path),offset=Number(bookmark.offset)||0;if(point&&point.nodeType===bookmark.nodeType&&offset>=0&&offset<=(point.nodeType===3?(point.nodeValue||'').length:point.childNodes.length))return {node:point,offset};}
 const node=nodeAtPath(editor,bookmark.path),offset=Number(bookmark.offset)||0;
 if(node&&node.nodeType===bookmark.nodeType&&node.nodeName===bookmark.nodeName&&offset>=0&&offset<=(node.nodeType===3?(node.nodeValue||'').length:node.childNodes.length)&&offsetBefore(editor,node,offset)===bookmark.textOffset)return {node,offset};
 if(Number.isFinite(bookmark.textOffset))return pointAt(editor,bookmark.textOffset);
 return null;
}

/** Capture selection as text offsets plus a structural fallback for a future rerender. */
export function captureSelectionBookmark(editor){
 if(!editor||typeof getSelection!=='function')return null;
 const selection=getSelection();if(!selection||selection.rangeCount===0||!contains(editor,selection.anchorNode)||!contains(editor,selection.focusNode))return null;
 const anchor=endpoint(editor,selection.anchorNode,selection.anchorOffset),focus=endpoint(editor,selection.focusNode,selection.focusOffset);
 return anchor&&focus?{version:1,anchor,focus,collapsed:selection.isCollapsed}:null;
}
/** Restore a bookmark after replacing editor descendants. Returns whether selection was restored. */
export function restoreSelectionBookmark(editor,bookmark){
 if(!editor||!bookmark||bookmark.version!==1||typeof getSelection!=='function')return false;
 const anchor=resolveEndpoint(editor,bookmark.anchor),focus=resolveEndpoint(editor,bookmark.focus),selection=getSelection();if(!anchor||!focus||!selection)return false;
 try{selection.removeAllRanges();if(typeof selection.setBaseAndExtent==='function')selection.setBaseAndExtent(anchor.node,anchor.offset,focus.node,focus.offset);else{const range=editor.ownerDocument.createRange();range.setStart(anchor.node,anchor.offset);range.setEnd(focus.node,focus.offset);selection.addRange(range);}return true;}catch{return false;}
}
/** State used to reflect the visible toolbar only; it does not modify the document. */
export function selectionFormatState(editor){
 if(!editor||typeof document==='undefined'||typeof getSelection!=='function'){return {bold:false,italic:false,underline:false,unorderedList:false,orderedList:false,color:'',fontFamily:'',fontSize:'',alignment:'left'};}
 const selection=getSelection();if(!selection||!contains(editor,selection.anchorNode))return {bold:false,italic:false,underline:false,unorderedList:false,orderedList:false,color:'',fontFamily:'',fontSize:'',alignment:'left'};
 const state=command=>{try{return document.queryCommandState(command);}catch{return false;}};
 const value=command=>{try{return document.queryCommandValue(command)||'';}catch{return '';}};
 return {bold:state('bold'),italic:state('italic'),underline:state('underline'),unorderedList:state('insertUnorderedList'),orderedList:state('insertOrderedList'),color:value('foreColor'),fontFamily:value('fontName'),fontSize:value('fontSize'),alignment:state('justifyCenter')?'center':state('justifyRight')?'right':state('justifyFull')?'justify':'left'};
}
