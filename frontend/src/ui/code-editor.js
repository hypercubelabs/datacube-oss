import {phrase} from '../core/i18n.js';
import {registerSqlCompletions} from './sql-completion-provider.js';
import {loadEditorRuntime,editorTokens} from './editor-runtime.js';
const syncingModels=new Set();
import {querySnippets} from '../services/query-snippets.js';
import {S} from '../core/store.js';
import {editorPreferences} from '../services/editor-preferences.js';
import {editorSettingsDefaults} from '../core/editor-settings-schema.js';
import {resources} from '../services/resources.js';
import {queryOptions} from '../services/query-options.js';
import {sqlStatements} from '../services/sql-statements.js';
import {skeleton} from '../shell/skeletons.js';
import {presentRead} from '../shell/loading.js';
let loader,monacoApi;
const readyHooks=new Set();
// Other parts of the editor (comment anchors, remote cursors) are told about every editor that is created.
export function onEditorReady(hook){readyHooks.add(hook);}
const mounted=new Map(),models=new Map(),viewStates=new Map();let inputEpoch=0,inputTracking=false;function trackInput(){if(inputTracking||typeof document==='undefined')return;inputTracking=true;const cancel=()=>{inputEpoch++;for(const entry of mounted.values())entry.focusRequest=null;},trusted=event=>event?.isTrusted===true;document.addEventListener('pointerdown',event=>{if(trusted(event))cancel();},true);document.addEventListener('keydown',event=>{if(trusted(event))cancel();},true);document.addEventListener('click',event=>{if(trusted(event)&&event.detail===0)cancel();},true);}
function preferences(){try{return editorPreferences.get();}catch{return editorSettingsDefaults();}}
function runtimeOptions(key,prefs=preferences()){const id=key.slice(0,key.lastIndexOf(':'));let lineNumbers=prefs.lineNumbers,notebook=false;try{const type=resources.get(id)?.type;if(type==='Query')lineNumbers=queryOptions.get(id).lineNumbers;else if(type==='Notebook'){notebook=true;lineNumbers=false;}else if(type==='File'||type==='Markdown')lineNumbers=true;}catch{lineNumbers=true;}return {...(notebook?{glyphMargin:false,folding:false,padding:{top:0,bottom:0}}:{}),lineDecorationsWidth:notebook?36:32,fontSize:parseInt(prefs.editorFontSize,10)||13,lineHeight:Math.max(20,Math.round((parseInt(prefs.editorFontSize,10)||13)*1.5)),lineNumbers:lineNumbers?'on':'off',wordWrap:prefs.wordWrap?'on':'off',cursorBlinking:prefs.cursorBlinking?'blink':'solid',matchBrackets:prefs.smartBrackets?'always':'never',autoClosingBrackets:prefs.smartBrackets?'languageDefined':'never',autoClosingQuotes:prefs.smartBrackets?'languageDefined':'never',hover:{enabled:prefs.showDocstring},quickSuggestions:{other:prefs.autocomplete,comments:false,strings:false},suggestOnTriggerCharacters:prefs.autocomplete,acceptSuggestionOnEnter:prefs.acceptSuggestionOnEnter?'on':'off',multiCursorModifier:prefs.enableMonacoMultiCursor==='Ctrl'?'ctrlCmd':'alt'};}
function modelIndentation(model,value,prefs){const explicit=prefs.defaultPythonIndentUnit==='2'||prefs.defaultPythonIndentUnit==='4'?Number(prefs.defaultPythonIndentUnit):null;if(String(value||'').length){model.detectIndentation?.(true,explicit||4);return;}if(explicit)model.updateOptions?.({insertSpaces:true,tabSize:explicit,indentSize:explicit});}
// Monaco theme colors come from --editor-* (tokens.css) tokens; read the two themes changing the attribute only during reading.

function themeName(prefs=preferences()){const name=prefs.editorCustomLightTheme;return name==='Datacube default'?'datacube-'+document.documentElement.dataset.theme:'local-editor-'+name.replaceAll(' ','-');}
export function loadMonaco(){
 if(!loader){loader=loadEditorRuntime().then(monaco=>{  for(const mode of ['dark','light']){const t=editorTokens(mode);monaco.editor.defineTheme('datacube-'+mode,{base:mode==='dark'?'vs-dark':'vs',inherit:true,rules:mode==='dark'?[{token:'keyword',foreground:t.keyword.slice(1)},{token:'string',foreground:t.string.slice(1)},{token:'comment',foreground:t.comment.slice(1)}]:[],colors:{'editor.background':t.bg,'editor.foreground':t.fg,'editorLineNumber.foreground':t.lineNumber,'editorLineNumber.activeForeground':t.lineNumberActive,'editor.lineHighlightBackground':t.lineHighlight,...(mode==='dark'?{'editorCursor.foreground':t.cursor,'editor.selectionBackground':t.selection}:{}),'editorGutter.background':t.gutter}});}
  // These alternate palettes are local previews; native token palettes were not read.
  for(const [name,bg,fg,keyword] of [['Active4D','#ffffff','#111111','#0000a0'],['Atom One Light','#fafafa','#383a42','#a626a4'],['Ayu Light','#fafafa','#575f66','#fa8d3e'],['GitHub Light','#ffffff','#24292e','#d73a49'],['Tomorrow','#ffffff','#4d4d4c','#8959a8'],['Winter is Coming Light','#ffffff','#1f1f1f','#008000']])monaco.editor.defineTheme('local-editor-'+name.replaceAll(' ','-'),{base:'vs',inherit:true,rules:[{token:'keyword',foreground:keyword.slice(1)}],colors:{'editor.background':bg,'editor.foreground':fg,'editorGutter.background':bg}});
  registerSqlCompletions(monaco,{resourceForModel:model=>{const key=[...models].find(([,value])=>value===model)?.[0],entry=key&&mounted.get(key);return entry?.host.isConnected?resources.get(key.slice(0,key.lastIndexOf(':'))):null;},snippets:options=>querySnippets.suggestions(options)});
  monacoApi=monaco;return monaco;
 });}return loader;
}
export function preserveEditors(){return {hosts:[...document.querySelectorAll('[data-editor-key]')].map(host=>[host.dataset.editorKey,host]),focused:[...mounted].find(([,value])=>value.editor?.hasTextFocus())?.[0]};}
export function restoreEditorHosts(snapshot){for(const [key,host]of snapshot.hosts){const placeholder=document.querySelector(`[data-editor-key="${CSS.escape(key)}"]`);if(placeholder&&placeholder!==host){host.dataset.editorLabel=placeholder.dataset.editorLabel;mounted.get(key)?.editor?.updateOptions({ariaLabel:host.dataset.editorLabel});placeholder.replaceWith(host);}}return snapshot.focused;}
export async function mountEditor(host,{key,value,language,onChange,onRun,onSave,onFocus,onTess,notebook=false,editorOptions={}}){
 const previous=mounted.get(key);if(previous?.host===host){const prefs=editorPreferences.get(),options=runtimeOptions(key,prefs);if(mounted.get(key)!==previous||!host.isConnected)return previous.pending||previous.editor;Object.assign(previous,{value,language,editorOptions});previous.editor?.updateOptions({...options,...previous.editorOptions});return previous.pending||previous.editor;}
 previous?.controller?.abort();if(previous)previous.focusRequest=null;previous?.editor?.dispose();const entry={host,editor:null,pending:null,value,language,editorOptions,controller:new AbortController(),focusRequest:null};mounted.set(key,entry);
 const current=()=>host.isConnected&&mounted.get(key)===entry;
 const container=document.createElement('div');container.innerHTML=skeleton(phrase('Loading editor'));
 const loading=container.firstElementChild;loading.style.minHeight='100%';loading.style.height='100%';
 if(current()){host.setAttribute('aria-busy','true');if(!notebook)host.append(loading);}
 entry.pending=(async()=>{try{const monaco=await presentRead(()=>loadMonaco(),{signal:entry.controller.signal,isCurrent:current});if(!current())return;let model=models.get(key);const prefs=editorPreferences.get(),options=runtimeOptions(key,prefs),theme=themeName(prefs);if(!current())return;let newModel=false;if(!model){model=monaco.editor.createModel(entry.value||'',entry.language.toLowerCase(),monaco.Uri.parse('inmemory://databricks/'+encodeURIComponent(key)));models.set(key,model);newModel=true;}else if(model.getLanguageId()!==entry.language.toLowerCase())monaco.editor.setModelLanguage(model,entry.language.toLowerCase());if(newModel)modelIndentation(model,entry.value,prefs);if(!current())return;
  host.replaceChildren();const editor=entry.editor=monaco.editor.create(host,{model,editContext:false,theme,automaticLayout:true,fontFamily:'Menlo, Monaco, Consolas, "Ubuntu Mono", "Source Code Pro", monospace',fontSize:13,lineHeight:20,lineNumbers:'on',lineNumbersMinChars:3,minimap:{enabled:false},scrollBeyondLastLine:false,wordWrap:'on',glyphMargin:false,folding:!notebook,padding:notebook?{top:0,bottom:0}:{top:4,bottom:4},overviewRulerLanes:0,renderLineHighlight:'none',ariaLabel:host.dataset.editorLabel||phrase('Editor content'),...options,...entry.editorOptions});
  if(viewStates.has(key))editor.restoreViewState(viewStates.get(key));
  for(const hook of readyHooks)try{hook(key,editor,monaco);}catch{}
  editor.onDidChangeModelContent(()=>{if(!syncingModels.has(key))onChange(editor.getValue());});editor.onDidChangeCursorSelection(()=>syncRunLabel(key,host));if(onFocus)editor.onDidFocusEditorText(onFocus);const bind=(name,key,run)=>editor.addAction({id:'datacube.'+name,label:name,keybindings:[monaco.KeyMod.CtrlCmd|key],run:()=>run()});if(onRun)bind('run',monaco.KeyCode.Enter,onRun);if(onSave)bind('save',monaco.KeyCode.KeyS,onSave);if(onTess)bind('tess',monaco.KeyCode.KeyI,onTess);
  if(notebook){const resize=()=>{host.style.height=Math.max(20,Math.min(600,editor.getContentHeight()))+'px';editor.layout();};resize();editor.onDidContentSizeChange(resize);}
  return editor;
 }catch(error){entry.focusRequest=null;if(error.name==='AbortError'||!current())return;const message=document.createElement('div');message.className='form-error';message.setAttribute('role','alert');message.textContent=phrase('Unable to load the editor. Reload the page to try again. Saved content is unchanged.');host.append(message);throw error;}
 finally{if(current()){loading.remove();host.setAttribute('aria-busy','false');}}
 })();return entry.pending;
}
export function editorFor(key){return mounted.get(key)?.editor;}
export function sqlEditorSnapshot(key){const entry=mounted.get(key),editor=entry?.editor,model=editor?.getModel();if(!entry||!editor||entry.editorOptions.readOnly||!model||entry.language?.toLowerCase()!=='sql')return null;const selection=editor.getSelection();if(!selection||!Number.isInteger(selection.selectionStartLineNumber)||!Number.isInteger(selection.selectionStartColumn)||!Number.isInteger(selection.positionLineNumber)||!Number.isInteger(selection.positionColumn))return null;return {entry,editor,model,version:model.getVersionId(),value:model.getValue(),selection:{anchor:model.getOffsetAt({lineNumber:selection.selectionStartLineNumber,column:selection.selectionStartColumn}),active:model.getOffsetAt({lineNumber:selection.positionLineNumber,column:selection.positionColumn})}};}
const formattedPosition=(text,offset)=>{let line=1,column=1;for(let i=0;i<Math.min(offset,text.length);i++)if(text[i]==='\n'){line++;column=1;}else column++;return {lineNumber:line,column};};
export function applySqlFormat(key,snapshot,result,mapOffset){const current=sqlEditorSnapshot(key);if(!current||current.entry!==snapshot.entry||current.model!==snapshot.model||current.version!==snapshot.version||current.value!==snapshot.value)return false;const start=formattedPosition(result.text,mapOffset(result,snapshot.selection.anchor)),end=formattedPosition(result.text,mapOffset(result,snapshot.selection.active));current.editor.pushUndoStop();current.editor.executeEdits('local-sql-format',[{range:current.model.getFullModelRange(),text:result.text,forceMoveMarkers:true}],()=>[{selectionStartLineNumber:start.lineNumber,selectionStartColumn:start.column,positionLineNumber:end.lineNumber,positionColumn:end.column}]);current.editor.pushUndoStop();current.editor.focus();return true;}
export function hasSelection(key){const editor=editorFor(key),range=editor?.getSelection();return Boolean(range&&!range.isEmpty()&&editor.getModel().getValueInRange(range).trim());}
export const runLabel=(all,limit,selected)=>(selected?phrase('Run selected'):all?phrase('Run all'):phrase('Run'))+(limit?' (1000)':'');
// Only the text of the Run button changes with the selection: no re-render.
function syncRunLabel(key,host){const button=host?.closest('.authoring-pane')?.querySelector('[data-a="editorRun"]'),label=button?.querySelector('[data-run-label]');if(label&&!button.disabled)label.textContent=runLabel(button.dataset.all==='1',button.dataset.limit==='1',hasSelection(key));}
export function selectedText(key){const editor=editorFor(key);return editor?.getModel().getValueInRange(editor.getSelection())||editor?.getValue()||'';}
export async function insertEditorText(key,text){const entry=mounted.get(key),editor=entry?.editor;if(!editor||entry.editorOptions.readOnly)return false;editor.pushUndoStop();editor.executeEdits('local-authoring',[{range:editor.getSelection(),text,forceMoveMarkers:true}]);editor.pushUndoStop();editor.focus();return true;}
export function replaceEditorText(key,text){const entry=mounted.get(key),editor=entry?.editor;if(!editor||entry.editorOptions.readOnly)return false;editor.pushUndoStop();editor.executeEdits('tess',[{range:editor.getModel().getFullModelRange(),text,forceMoveMarkers:true}]);editor.pushUndoStop();editor.focus();return true;}
export function synchronizeResourceModels(id,cells){for(const cell of cells){const key=id+':'+cell.id,entry=mounted.get(key),model=models.get(key);if(entry){entry.value=cell.content;entry.language=cell.language||entry.language;}if(model){syncingModels.add(key);try{if(model.getValue()!==(cell.content||''))model.setValue(cell.content||'');if(cell.language&&model.getLanguageId()!==cell.language.toLowerCase())monacoApi?.editor.setModelLanguage(model,cell.language.toLowerCase());}finally{syncingModels.delete(key);}}}}
export function reconcileEditors(){for(const [key,entry]of mounted)if(!entry.host.isConnected){entry.focusRequest=null;entry.controller?.abort();if(entry.editor){viewStates.set(key,entry.editor.saveViewState());entry.editor.dispose();}mounted.delete(key);}}
export function focusEditor(key,{predicate}={}){trackInput();const entry=mounted.get(key),allows=()=>{try{return typeof predicate!=='function'||predicate();}catch{return false;}};if(!entry||!entry.host?.isConnected||!allows()||mounted.get(key)!==entry||!entry.host.isConnected)return false;if(entry.editor){if(mounted.get(key)!==entry||!entry.host.isConnected)return false;entry.editor.focus();return true;}const request={entry,epoch:inputEpoch,predicate};entry.focusRequest=request;Promise.resolve(entry.pending).then(()=>{let allowed=mounted.get(key)===entry&&entry.focusRequest===request&&entry.host.isConnected&&inputEpoch===request.epoch;if(allowed)allowed=allows();if(allowed)allowed=mounted.get(key)===entry&&entry.focusRequest===request&&entry.host.isConnected&&inputEpoch===request.epoch;if(allowed)entry.editor?.focus();if(entry.focusRequest===request)entry.focusRequest=null;}).catch(()=>{if(entry.focusRequest===request)entry.focusRequest=null;});return true;}
export function updateEditorTheme(){if(loader)loader.then(monaco=>{monaco.editor.setTheme(themeName());for(const [key,{editor,editorOptions}] of mounted)editor?.updateOptions({...runtimeOptions(key),...editorOptions});});}
export async function setLanguage(key,language){const entry=mounted.get(key);if(entry)entry.language=language;const monaco=await loadMonaco(),model=models.get(key);if(model)monaco.editor.setModelLanguage(model,(mounted.get(key)?.language||language).toLowerCase());}
export function disposeCellEditor(id,cellId){const key=id+':'+cellId,entry=mounted.get(key),model=models.get(key);if(entry)entry.focusRequest=null;entry?.controller?.abort();entry?.editor?.dispose();mounted.delete(key);model?.dispose();models.delete(key);viewStates.delete(key);}
export function disposeResourceEditors(id){for(const [key,entry]of mounted)if(key.startsWith(id+':')){entry.focusRequest=null;entry.controller?.abort();entry.editor?.dispose();mounted.delete(key);}for(const [key,model]of models)if(key.startsWith(id+':')){model.dispose();models.delete(key);viewStates.delete(key);}}

// SQL Editor Run (DAT-275, SQL-04): the text snippets of the editor that the server runs, in order and with each comment.
// null is the whole text (one instruction only), which runs the query saved; the selection, the cursor instruction and each Run all states instruction are excerpts.
export function queryStatements(key,{allStatements=true,selected=false}={},fallback=''){
 const editor=editorFor(key),source=editor?.getValue()??fallback,statements=sqlStatements(source),raw=statement=>source.slice(statement.start,statement.end).trim();
 const whole=text=>text.trim()===source.trim()||(statements.length===1&&text.trim()===raw(statements[0]));
 const chosen=editor&&(selected||!allStatements)?editor.getModel().getValueInRange(editor.getSelection()):'';
 if(chosen.trim())return [whole(chosen)?null:chosen.trim()];
 if(statements.length<=1)return [null];
 if(allStatements||!editor)return statements.map(raw);
 const offset=editor.getModel().getOffsetAt(editor.getPosition());
 return [raw(statements.find(statement=>offset>=statement.start&&offset<=statement.end)||statements.at(-1))];
}
export function querySource(key,allStatements,fallback=''){
 const editor=editorFor(key),source=editor?.getValue()??fallback;if(allStatements||!editor)return source;
 const selected=editor.getModel().getValueInRange(editor.getSelection());if(selected.trim())return selected;
 const offset=editor.getModel().getOffsetAt(editor.getPosition()),statements=sqlStatements(source);
 return (statements.find(statement=>offset>=statement.start&&offset<=statement.end)||statements.at(-1))?.text||source;
}
