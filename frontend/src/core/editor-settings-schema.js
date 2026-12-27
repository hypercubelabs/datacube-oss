import {phrase} from './i18n.js';
const toggle=(key,label,description,defaultValue,extra={})=>({key,label,description,type:'boolean',defaultValue,...extra});
const select=(key,label,description,defaultValue,options,extra={})=>({key,label,description,type:'select',defaultValue,options,...extra});
// 10,000 is a local input guard, not a value observed in the source UI.
const number=(key,label,defaultValue,extra={})=>({key,label,description:'',type:'number',defaultValue,min:0,max:10000,...extra});

export const EDITOR_SETTINGS_SECTIONS=[
 {id:'general',label:phrase('General'),fields:[
  toggle('tabsForNotebooksFiles',phrase('Tabs for notebooks and files'),phrase('Allows opening multiple notebooks and files in a new tabs experience. This also allows an improved debugging experience for Python notebooks to support multi-file debugging.'),true,{feedback:true}),
  toggle('separateHomeTabs',phrase('Separate Home space tabs per session'),phrase('Give each browser tab its own set of tabs in the Home space, instead of sharing one set across all browser tabs.'),false),
  toggle('sparkTips',phrase('Spark tips'),phrase('Enrich notebook error stack traces by displaying high-level "error hints" which explain otherwise-confusing errors.'),true),
  toggle('databricksAdvisor','Datacube Advisor',phrase('Datacube Advisor displays context-aware optimization hints in the notebooks. Learn more.'),true),
  toggle('autoCreateSession',phrase('Automatically create session on editor interaction'),phrase('On editor interaction, automatically create a session for code assistance features if your compute resource is available.'),false),
  toggle('commandDeleteConfirmation',phrase('Command delete confirmation'),phrase('Controls whether the Notebook should ask for confirmation when deleting a cell.'),true),
  select('enableDarkMode',phrase('Dark mode'),phrase('Specifies the preferred UI theme. Learn more.'),'Light mode',['Use system default settings','Dark mode','Light mode'],{theme:true}),
  toggle('switchToCommandModeAfterExecution',phrase('Switch to command mode after execution'),phrase('Controls whether the Notebook should automatically switch to command mode after executing a cell.'),false),
  toggle('pythonNotebookInteractiveDebugger',phrase('Python Notebook Interactive Debugger'),phrase('Python Notebook Interactive Debugger allows you to set breakpoints and step through your Python notebook. This feature is currently available on assigned and no-isolation shared clusters with DBR 13.3+, shared clusters with DBR 14.3+, and serverless clusters.'),true,{feedback:true}),
  toggle('lineNumbers',phrase('Show line numbers in cell editor'),phrase('Controls whether line numbers are shown in the notebook cell editor'),false),
  toggle('centeredCellLayout',phrase('Show cells in centered layout'),phrase('Controls whether cells are shown in with margins on the sides'),true),
  toggle('cellExecutionMinimap',phrase('Show cell execution minimap'),phrase('Controls whether the cell execution minimap is shown'),true),
  select('notebookDefaultExportFormat',phrase('Default file format for notebooks'),phrase('IPYNB is a richer format that saves visualizations, environments, widgets and more. Learn more.'),'Jupyter (.ipynb)',['Jupyter (.ipynb)',phrase('Source (.py, .sql, .scala, .r)')]),
  select('markdownEditorDefaultMode',phrase('Default mode for opening markdown and HTML files'),phrase('Controls the mode a markdown or HTML file opens in. Files you switch manually keep their own mode.'),'Side by side',['Side by side','Code','Preview']),
  select('notebookEditorDefaultMode',phrase('Default mode for opening notebooks'),phrase('Controls the mode a notebook opens in. Notebooks you switch manually keep their own mode.'),'Full',['Full','Results']),
  toggle('detailedCommandRunInformation',phrase('Show detailed command run information'),phrase('Shows information such as cluster and user email on the bottom of the cell without needing the tooltip next to the cell run button'),false),
  toggle('promotedCellTitles',phrase('Show promoted cell titles'),phrase('Renders cell title above the cell and aligned to the left with greater font size and weight.'),false),
  toggle('createAssetsInDrafts',phrase('Create new assets in Drafts folder'),phrase('Enables/Disables the creation of new assets in the Drafts folder.'),true),
  toggle('defaultLimit1000',phrase('Default limit 1000 for new queries'),phrase('Controls whether new queries have the "Limit 1000" option enabled by default.'),true)
 ]},
 {id:'codeEditor',label:phrase('Code editor'),fields:[
  select('editorCustomLightTheme',phrase('Editor theme (light)'),phrase('Specifies the preferred editor light theme'),'Datacube default',['Datacube default','Active4D','Atom One Light','Ayu Light','GitHub Light','Tomorrow','Winter is Coming Light']),
  toggle('smartBrackets',phrase('Smart quote and bracket matching'),phrase('Highlight matching brackets and quotes. Learn more.'),true),
  toggle('cursorBlinking',phrase('Cursor blinking'),phrase('Controls whether the cursor blinks.'),true),
  toggle('wordWrap',phrase('Wrap lines'),phrase('Wrap long lines instead of scrolling.'),true),
  select('defaultPythonIndentUnit',phrase('Indentation for cells in new notebooks (in spaces)'),phrase('Number of spaces inserted when pressing Tab in new cells and files. Existing content uses its detected indentation.'),'Default',['Default','2','4']),
  toggle('showDocstring',phrase('Show docstring on hover'),phrase('Show object information when the mouse hovers over a symbol in the editor. Learn more.'),true),
  toggle('autocomplete',phrase('Autocomplete as you type'),phrase('Enable/Disable autocomplete suggestions. Learn more.'),true),
  toggle('genieAutocomplete',phrase('Automatic Tess Code Autocomplete'),phrase('Enable/Disable real time AI-based autocomplete suggestions as you type.'),true,{feedback:true}),
  toggle('acceptSuggestionOnEnter',phrase('Enter key accepts autocomplete suggestions'),phrase('Controls whether suggestions should be accepted on Enter, in addition to Tab. Disabling Helps to avoid ambiguity between inserting new lines or accepting suggestions.'),true),
  select('enableClassicShortcuts',phrase('Notebook editor shortcuts mode'),phrase('Controls whether shortcuts are VSCode-based (Default) or Jupyter Notebook-based (Classic).'),'Default',['Default','Classic (Code Mirror)']),
  select('enableMonacoMultiCursor',phrase('Key modifier for multi-cursor click'),phrase('Controls the modifier key for multi-cursor selection. Learn more.'),'Alt',['Ctrl','Alt']),
  toggle('sqlSyntaxErrorHighlighting',phrase('SQL syntax error highlighting'),phrase('Enable/Disable syntax highlighting for SQL code blocks.'),true),
  toggle('pythonSyntaxErrorHighlighting',phrase('Python syntax error highlighting (requires DBR 12.1 or higher)'),phrase('Enable/Disable syntax highlighting for Python code blocks.'),true,{feedback:true}),
  select('optionArrowShortcutMode',phrase('Alt + arrow keyboard shortcut'),phrase('This shortcut is used to navigate between notebook cells by default when editing a cell. This notebook specific action can be removed to have it move lines instead.'),'Cell navigation',['Cell navigation','Move lines']),
  select('editorFontSize',phrase('Editor font size'),phrase('Controls the font size of the editor.'),'13px',Array.from({length:21},(_,i)=>`${i+10}px`)),
  toggle('serverlessSessionRestoration',phrase('Automated session restoration for serverless notebooks'),phrase('Enables/Disables the restoration of Python variables when reconnecting to a serverless notebook after a period of idleness.'),true),
  number('sqlPrintWidth',phrase('Print Width'),100,{heading:phrase('SQL Format')}),number('sqlIndentationWidth',phrase('Indentation Width'),2),
  select('sqlIndentStyle',phrase('Indentation Style'),'', 'Spaces',['Spaces','Tabs']),number('sqlLineBreaksClauses',phrase('Line breaks between clauses'),0),number('sqlLineBreaksStatements',phrase('Line breaks between statements'),1),
  select('sqlCommaPosition',phrase('Comma placement'),'', 'End',['Beginning','End']),select('sqlKeywordCase',phrase('Keyword casing'),'', 'None',['Lowercase','Uppercase','None']),select('sqlFunctionCase',phrase('Function name casing'),'', 'None',['Lowercase','Uppercase','None']),
  toggle('sqlExpandBooleanExpressions',phrase('Expand boolean expressions'),'',true),toggle('sqlExpandCaseStatements',phrase('Expand CASE statements'),'',true),toggle('sqlExpandInStatements',phrase('Expand IN statements'),'',false),toggle('sqlExpandBetweenConditions',phrase('Expand BETWEEN conditions'),'',false),toggle('sqlBreakJoinConditions',phrase('Break JOIN conditions'),'',true)
 ]},
 {id:'experimental',label:phrase('Experimental features'),fields:[
  toggle('newCharts',phrase('New charts'),phrase('The new charts offer improved layouts, faster rendering, and new color palettes.'),true,{feedback:true}),
  toggle('genieCodeQuickFix',phrase('Tess Code Quick Fix'),phrase('Automatically attempt to fix simple errors inline using suggestions from Tess Code.'),true),
  toggle('autoFixInChat',phrase('Auto-fix in Chat'),phrase('Tess Code will automatically attempt to explain and fix your code errors in the side panel.'),false),
  toggle('pythonFormatErrorHighlighting',phrase('Python format error highlighting (requires DBR 12.1 or higher)'),phrase('Enables/Disables format error highlighting for Python code blocks.'),false),
  toggle('pythonTypeErrorHighlighting',phrase('Python type error highlighting (requires DBR 12.1 or higher)'),phrase('Enables/Disables type error highlighting for Python code blocks.'),false),
  toggle('genieCodeMentionInComments',phrase('Add @Tess Code to new comments'),phrase('Pre-fills new comments with an @Tess Code mention so you can ask the agent without typing it each time. You can delete it before commenting.'),false)
 ]}
];

export const EDITOR_SETTINGS_FIELDS=EDITOR_SETTINGS_SECTIONS.flatMap(section=>section.fields.map(field=>({...field,section:section.id})));
export const EDITOR_SETTINGS_BY_KEY=new Map(EDITOR_SETTINGS_FIELDS.map(field=>[field.key,field]));
export const editorSettingsDefaults=()=>Object.fromEntries(EDITOR_SETTINGS_FIELDS.map(field=>[field.key,field.defaultValue]));
