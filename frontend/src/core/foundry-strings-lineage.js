// DAT-10: texts of Data Lineage, Workflow Lineage, the object type graph of the Object Explorer and the "Open in..." menu.
// Extends the main module of strings (core/foundry-strings.js) without touching it; imported by the services and pages of these features.
import {T} from './foundry-strings.js';
import {phrase, intlLocale} from './i18n.js';

const catLabels={source:phrase('Source'),raw:phrase('Raw dataset'),transform:phrase('Transform'),dataset:phrase('Dataset'),model:phrase('Model'),type:'Object type',action:'Action type',fn:phrase('Function'),app:phrase('Application'),analysis:phrase('Analysis'),auto:phrase('Automation')};
const catPlural={source:phrase('Sources'),raw:phrase('Raw datasets'),transform:phrase('Transforms'),dataset:phrase('Datasets'),model:phrase('Models'),type:'Object types',action:'Action types',fn:'Functions',app:phrase('Applications'),analysis:phrase('Analyses'),auto:phrase('Automations')};
const plural=(n,w)=>`${n} ${phrase(n===1?w:w+'s')}`;

Object.assign(T.gr,{
 expandLabel:(dir,n,title)=>phrase`Show ${n} ${dir==='up'?(n===1?phrase('parent'):phrase('parents')):(n===1?phrase('child'):phrase('children'))} of ${title}`
});

T.ln={
 // ----- Data Lineage page
 title:phrase('Data Lineage'),
 sub:phrase('Follow the data from the source to the dataset, the object type, the action and the application that use it. Colors, flow, levels and column search help you read the graph.'),
 label:phrase('Data lineage'),
 crumbTable:phrase('Lineage of this table'),
 branch:phrase('Branch'),main:phrase('Main'),
 builds:'Builds',buildsRunning:n=>phrase`${n} running`,buildsOk:n=>phrase`${n} up to date`,buildsFailed:n=>phrase`${n} failed`,
 focusing:name=>phrase`Showing ${name} and the items around it`,
 colorBy:phrase('Color by'),flow:phrase('Flow'),flowOn:phrase('Hide the flow on the connections'),flowOff:phrase('Show dots running on the connections'),
 undo:phrase('Undo'),remove:phrase('Remove from graph'),showAll:phrase('Show all'),showAllToast:n=>phrase`Showing all ${n} items.`,
 expand:phrase('Expand'),expandDir:{both:phrase('Parents and children'),up:phrase('Parents only'),down:phrase('Children only')},
 expandLevels:n=>plural(n,'level'),addNodes:n=>phrase`Add ${plural(n,'node')}`,nothingToAdd:phrase('Nothing more to add'),
 expandHint:phrase('Pick an item in the graph first; the arrows < and > on a card open one level at a time.'),
 expandOf:name=>phrase`Around ${name}`,
 findColumn:phrase('Find column'),findPh:phrase('Column name, e.g. status'),findNone:phrase('No dataset has a column with this name.'),
 findHits:n=>phrase`${plural(n,'dataset')} with this column`,findShow:phrase('Show'),
 selected:n=>phrase`${plural(n,'node')} in the graph`,
 empty:{title:phrase('Nothing to show yet'),text:phrase('Open an object type, a table or an application and choose View lineage, or pick an item below.'),btn:phrase('Show the whole lineage')},
 notFound:{title:phrase('Item not found'),text:phrase('This item is not in the ontology any more. Show the whole lineage to pick another one.')},
 // ----- categories and criteria
 catLabels,catPlural,
 cols:{src:phrase('Sources'),raw:phrase('Raw data'),trf:phrase('Transforms'),ds:phrase('Datasets'),ty:phrase('Object types'),ac:phrase('Actions and models'),use:phrase('Functions, analyses'),app:phrase('Apps, automations')},
 crit:{category:phrase('Category'),build:phrase('Build status'),health:phrase('Data health'),usage:phrase('Usage'),marking:phrase('Classification')},
 critValues:{
  category:catPlural,
  build:{ok:phrase('Up to date'),running:phrase('Running'),failed:phrase('Failed'),stale:phrase('Out of date'),none:phrase('No builds')},
  health:{healthy:phrase('Passed'),critical:phrase('Quarantined'),unknown:phrase('No quality result'),none:phrase('Not a table')},
  usage:{none:phrase('No dependents'),low:phrase('1 to 3 dependents'),medium:phrase('4 to 8 dependents'),high:phrase('9 or more dependents')},
  marking:{public:phrase('Public'),internal:phrase('Internal'),restricted:phrase('Restricted'),none:phrase('Not a table')}
 },
 legendTitle:crit=>phrase`Legend: ${crit}`,
 // ----- panel of a node
 panelEmpty:phrase('Select a card to see its details. The tabs below the graph show what the item has: preview, history, code, build timeline and data health.'),
 kv:{category:phrase('Category'),path:phrase('Path'),build:phrase('Build'),health:phrase('Health'),marking:phrase('Permissions'),rows:phrase('Rows'),lastBuild:phrase('Last build'),parents:phrase('Parents'),children:phrase('Children'),columns:phrase('Columns'),owner:phrase('Owner'),files:phrase('Files'),lang:phrase('Language'),connector:phrase('Connector'),sync:phrase('Sync')},
 buildNames:{ok:phrase('Up to date'),running:phrase('Running'),failed:phrase('Failed'),stale:phrase('Out of date'),none:phrase('No builds')},
 healthNames:{healthy:phrase('Passed'),critical:phrase('Quarantined'),unknown:phrase('No quality result'),none:phrase('Not a table')},
 markNames:{public:phrase('Public'),internal:phrase('Internal'),restricted:phrase('Restricted'),none:'—'},
 ago:when=>phrase`${when} ago`,agoNow:phrase('just now'),never:'never',
 openItem:phrase('Open'),focusHere:phrase('Center the graph here'),connected:phrase('Connected items'),noneConnected:phrase('Nothing is connected to this item.'),
 virtualSrc:phrase('Virtual table'),virtualKind:phrase('No copy'),noCopy:'virtual',manualSrc:phrase('Manual upload'),manualKind:phrase('Files'),
 modelName:'Delay risk model',catalogSrc:phrase('Catalog source'),catalogKind:'Delta',catalogEdge:'ingest',
 sizeRows:n=>n==null?'—':new Intl.NumberFormat(intlLocale()).format(n),
 // ----- bottom panel
 tabsLabel:phrase('Details of the selected item'),
 tabs:{overview:phrase('Overview'),preview:phrase('Preview'),history:phrase('History'),code:phrase('Code'),builds:phrase('Build timeline'),health:phrase('Data health')},
 previewNote:name=>phrase`First rows of ${name} (simulated).`,
 previewOther:phrase('This item is not a dataset, so there are no rows to preview. Its connections and details are in the panel at the right.'),
 historyCols:[phrase('Version'),phrase('Author'),phrase('Change'),phrase('When')],
 commits:[phrase('Rename columns to the standard names'),phrase('Drop duplicates by key'),phrase('Add the ingestion timestamp'),phrase('Fix the date format'),phrase('Add a null check on the key')],
 codeNote:phrase('Code that builds this item (simulated).'),codeNone:phrase('This item is defined in its own screen, not in code.'),
 lowCode:(from,to)=>`1. Read ${from}\n2. Filter rows without a key\n3. Rename columns\n4. Write ${to}`,
 syncNote:virt=>virt?phrase('Virtual table: reads the source directly, with no copy.'):phrase('Synced table: copied from the transform on every build.'),
 buildCols:[phrase('Build'),phrase('Status'),phrase('Duration'),phrase('When')],
 buildStatus:{ok:phrase('Succeeded'),running:phrase('Running'),failed:phrase('Failed')},
 secs:s=>s>=60?phrase`${Math.floor(s/60)} min ${s%60} s`:`${s} s`,
 buildError:{timeout:phrase('Connection timed out after 30 seconds. The source did not answer; the next build retries on its own.')},
 buildNone:phrase('No builds yet.'),
 checks:[[phrase('Primary key is unique'),phrase('No repeated keys in the last build')],[phrase('Freshness'),phrase('Data arrived in the last 24 hours')],[phrase('Null rate'),phrase('Less than 2% of values are empty in required columns')],[phrase('Schema'),phrase('Columns match the expected schema')],[phrase('Row count'),phrase('Within 20% of the previous build')]],
 checkResult:{pass:phrase('Passed'),warn:phrase('Warning'),fail:phrase('Failed')},
 // ----- "Open in..." menu
 openIn:phrase('Open in…'),openData:phrase('Data Lineage'),openWorkflow:phrase('Workflow Lineage'),
 openInKinds:{table:'table',type:'object type',object:'object',app:'application',action:'action type',fn:'function',analysis:'analysis',auto:'automation'},
 viewLineage:phrase('View lineage'),
 // ----- Workflow Lineage
 wfTitle:phrase('Workflow Lineage'),
 wfSub:phrase('See what depends on what: object types, action types, functions, applications, analyses and automations. Select an item to find out what breaks if you change it.'),
 wfLabel:phrase('Workflow lineage'),
 wfSearch:phrase('Search the graph'),wfSearchPh:phrase('Search types, actions, functions, apps'),wfNoHits:phrase('Nothing matches your search.'),
 wfApp:phrase('Application'),wfChoose:phrase('Choose an application'),wfNoApps:phrase('No application yet'),
 wfCrit:{kind:'Type',usage:phrase('Usage'),status:phrase('Status')},
 wfValues:{
  kind:{type:'Object types',action:'Action types',fn:'Functions',app:phrase('Applications'),analysis:phrase('Analyses'),auto:phrase('Automations')},
  usage:{unused:phrase('Not used'),light:phrase('1 or 2 dependents'),moderate:phrase('3 or 4 dependents'),heavy:phrase('5 or more dependents')},
  status:{Active:phrase('Active'),Published:phrase('Published'),Draft:phrase('Draft'),Paused:phrase('Paused'),Issues:phrase('Has issues')}
 },
 impact:phrase('Impact analysis'),impactOnTip:phrase('Back to the normal view'),impactOffTip:phrase('Select an item and see everything that depends on it'),
 impactBand:(name,n)=>phrase`If you change ${name}, ${plural(n,'item')} may break`,
 impactPick:phrase('Select an item in the graph to see what depends on it.'),
 impactTitle:name=>phrase`What breaks if I change ${name}`,
 impactNone:phrase('Nothing depends on this item, so it is safe to change.'),
 impactTotal:n=>phrase`${plural(n,'item')} depend on it`,
 impactKind:{type:'Object types',action:'Action types',fn:'Functions',app:phrase('Applications'),analysis:phrase('Analyses'),auto:phrase('Automations')},
 impactLevel:n=>n===1?'direct':phrase`${n} steps away`,
 propCheck:phrase('Check a property'),propPick:phrase('Choose a property'),propUses:(prop,n)=>phrase`${prop} is used in ${plural(n,'place')}`,propNone:prop=>phrase`${prop} is not used by any action, link or application.`,
 propWhy:{writes:phrase('is changed by'),checks:phrase('is checked by'),asks:phrase('is asked by'),joins:'joins',shows:phrase('is shown in')},
 propKind:{action:'action type',link:'link to',app:'application'},
 propClear:phrase('Clear'),
 wfCnt:{props:phrase('properties'),links:phrase('links'),actions:'action types',users:phrase('items use it'),params:'parameters',uses:'dependencies'},
 wfTip:(title,kind,extra)=>`${title} · ${kind}${extra?' · '+extra:''}`,
 wfDepActions:n=>`${plural(n,'dependent action')}`,
 wfKv:{kind:'Kind',status:phrase('Status'),owner:phrase('Owner'),usage:phrase('Items that depend on it'),deps:phrase('Depends on'),perm:phrase('Permissions')},
 wfPerm:{Open:'Open to everyone','Group-limited':phrase('Limited to groups'),Restricted:phrase('Restricted')},
 preview:phrase('Preview'),previewOf:name=>phrase`Preview of ${name}`,previewLive:'Live preview, simulated',
 prevKpi:phrase('Late orders'),prevTable:phrase('Orders'),prevOpen:'Open the application',
 prevAnalysis:'Delays by region',prevAuto:'Runs when',prevFn:phrase('Function'),prevCols:[phrase('Order'),phrase('Customer'),phrase('Status')],
 openType:phrase('Open object type'),
 // ----- object type graph (Object Explorer)
 tgTitle:phrase('Object type graph'),
 tgSub:phrase('Object types and the links between them. The label on each link shows its cardinality.'),
 tgLabel:phrase('Object types and links'),
 tgBack:phrase('Back to the Object Explorer'),tgOpen:phrase('Graph'),tgTab:phrase('Graph view of the object types'),
 tgCnt:{props:phrase('properties'),links:phrase('links'),objects:phrase('objects')},
 tgPanelEmpty:phrase('Select an object type to see its links, with their cardinality, and explore its objects.'),
 tgLinks:phrase('Links'),tgNoLinks:phrase('This object type has no links yet.'),
 tgCard:{'1:1':phrase('one to one'),'1:N':phrase('one to many'),'N:1':phrase('many to one'),'N:N':phrase('many to many')},
 tgSentence:(a,b,card)=>{const m={'1:1':phrase`One ${a} has one ${b}`,'1:N':phrase`One ${a} has many ${b}`,'N:1':phrase`Many ${a} belong to one ${b}`,'N:N':phrase`Many ${a} relate to many ${b}`};return m[card]||phrase`${a} to ${b}`;},
 tgExplore:n=>phrase`Explore ${n}`,tgGroups:phrase('Groups'),
 tgEmpty:{title:phrase('No object types yet'),text:phrase('Create an object type in the Ontology Manager to see it here.'),btn:phrase('Open the Ontology Manager')},
 // ----- Catalog tab
 catTitle:phrase('Lineage'),catSub:phrase('Where this table comes from and what is built on it.'),catOpen:phrase('Open in Data Lineage'),
 catSample:phrase('Lineage is not captured for the sample catalog.')
};
