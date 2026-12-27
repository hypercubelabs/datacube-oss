// CodeMirror is packaged by Vite; no editor request for CDN.
import {phrase} from '../core/i18n.js';
import {EditorView, basicSetup} from 'codemirror';
import {javascript} from '@codemirror/lang-javascript';
import {python} from '@codemirror/lang-python';
import {HighlightStyle,syntaxHighlighting} from '@codemirror/language';
import {tags} from '@lezer/highlight';
const palette=EditorView.theme({
 '&':{height:'100%',backgroundColor:'var(--editor-bg)',color:'var(--editor-fg)'},
 '.cm-scroller':{fontFamily:'var(--mono)',overflow:'auto'},
 '.cm-content':{caretColor:'var(--text)',minHeight:'420px'},
 '.cm-gutters':{backgroundColor:'var(--editor-gutter)',color:'var(--editor-line-number)',borderColor:'var(--border)'},
 '.cm-activeLine,.cm-activeLineGutter':{backgroundColor:'var(--surface-2)'},
 '&.cm-focused .cm-selectionBackground,.cm-selectionBackground':{backgroundColor:'var(--editor-selection)'},
 '.cm-cursor':{borderLeftColor:'var(--text)'},
 '.cm-tooltip':{backgroundColor:'var(--surface)',color:'var(--text)',borderColor:'var(--border)'},
});
const syntax=syntaxHighlighting(HighlightStyle.define([{tag:tags.keyword,color:'var(--editor-keyword)'},{tag:tags.string,color:'var(--editor-string)'},{tag:tags.comment,color:'var(--editor-comment)'},{tag:tags.number,color:'var(--editor-fg)'}]));
export function createFunctionEditor({host,source,language,onChange}) {
 return new EditorView({doc:source,parent:host,extensions:[basicSetup,language==='python'?python():javascript({typescript:true}),palette,syntax,EditorView.contentAttributes.of({'aria-label':phrase('Function source code')}),EditorView.updateListener.of(update=>{if(update.docChanged)onChange(update.state.doc.toString());})]});
}
