// DAT-8: all interface text of the new screens (Ontology, Applications, AI) in one English module.
// Multi-language support comes later: only this file would need translation. No i18n framework yet.
import {phrase} from './i18n.js';
export const T={
 nav:{ontology:phrase('Ontology'),applications:phrase('Applications')},
 c:{
  close:phrase('Close'),cancel:phrase('Cancel'),back:phrase('Back'),next:phrase('Next'),create:phrase('Create'),open:phrase('Open'),save:phrase('Save'),saved:phrase('Saved'),publish:phrase('Publish'),share:phrase('Share'),export:phrase('Export'),refresh:phrase('Refresh'),remove:phrase('Remove'),add:phrase('Add'),
  all:phrase('All'),allF:phrase('All'),none:phrase('None'),normal:phrase('Normal'),trail:phrase('Breadcrumb'),sections:phrase('Sections'),undo:phrase('Undo'),more:phrase('More options'),copy:phrase('Copy'),run:phrase('Run'),skip:phrase('Skip'),delete:phrase('Delete'),
  branchMain:phrase('Branch: Main'),main:phrase('Main'),noResults:phrase('No results.'),objects:phrase('objects'),favorite:phrase('Favorite'),viewAll:phrase('View all'),
  actionsMenu:phrase('Actions ▾'),moreMenu:phrase('More ▾'),explorations:phrase('Explorations ▾'),lists:phrase('Lists ▾'),
  sourceLinkTitle:phrase('Open in Catalog'),
  status:{Open:phrase('Open##state'),Late:phrase('Late'),Delivered:phrase('Delivered'),Rescheduled:phrase('Rescheduled'),Cancelled:phrase('Cancelled'),Active:phrase('Active'),Error:phrase('Error'),Draft:phrase('Draft'),Paused:phrase('Paused'),Published:phrase('Published')}
 },
 ont:{
  title:phrase('Ontology Manager'),sub:phrase('Define the business model: object types, links and actions on top of Catalog tables.'),
  create:phrase('Create object type'),search:phrase('Search by name, description or alias'),
  discover:phrase('Discover'),proposals:phrase('Proposals'),history:phrase('History'),resources:phrase('Resources'),
  res:[phrase('Object types'),phrase('Properties'),'Link types','Action types',phrase('Groups'),'Functions'],healthIssues:phrase('Health issues'),cleanup:phrase('Cleanup'),
  types:phrase('Object types'),groups:phrase('Type groups'),noneFound:phrase('No type found'),noneFoundText:phrase('Adjust the search or create an object type from a Catalog table.'),
  objectsN:n=>phrase`${n} objects`,depsN:n=>phrase`${n} dependents`,newBadge:phrase('New'),
  overview:phrase('Overview'),properties:phrase('Properties'),security:phrase('Security'),dataSources:phrase('Data sources'),capabilities:phrase('Capabilities'),objectViews:'Object views',automations:phrase('Automations'),usage:phrase('Usage'),map:phrase('Map'),
  objectType:phrase('Object type'),pluralName:phrase('Plural name'),description:phrase('Description'),aliases:phrase('Aliases'),contact:phrase('Point of contact'),dataSource:phrase('Data source'),apiName:phrase('API name'),
  statusL:phrase('Status'),visibility:phrase('Visibility'),indexing:phrase('Indexing'),edits:phrase('Edits'),statusActive:phrase('Active'),inProgress:phrase('In progress'),upToDate:phrase('Up to date'),enabled:phrase('Enabled'),
  createdFrom:phrase('Type created from'),indexingNote:'Indexing started; in this demo the Object Explorer opens with the sample Lumina orders.',
  actionsTitle:'Action types',openActions:phrase('Open Actions'),noActions:phrase('No actions yet.'),
  linkTypes:'Link types',graph:phrase('Graph'),list:phrase('List'),createLink:phrase('Create link'),noLinks:phrase('No links yet.'),linkGraphLabel:n=>phrase`Link graph for ${n}`,
  openInExplorer:phrase('Open in Object Explorer'),viewAll:phrase('View all'),
  depsTitle:phrase('Dependencies'),depsText:n=>phrase`${n} applications, functions and actions use this type.`,openMap:phrase('Open Map'),nobodyUses:phrase('Nobody uses this type yet.'),
  dataT:phrase('Data'),syncedFrom:phrase('Synced from'),syncedAgo:'2 hours ago',viewSyncJob:phrase('View sync job'),usage6:phrase('Usage in the last 6 months'),months:[phrase('May'),phrase('Jun'),phrase('Jul'),phrase('Aug'),phrase('Sep'),phrase('Oct')],
  props:phrase('Properties'),mapped:n=>phrase`${n} of ${n} columns mapped`,createProp:phrase('Create property'),propName:phrase('Property'),baseType:phrase('Base type'),column:phrase('Column'),sourceTable:phrase('Source table'),mapAll:phrase('Map all'),preview:phrase('Preview'),
  tabs:[phrase('General'),phrase('Display'),phrase('Interaction'),phrase('Advanced')],name:phrase('Name'),propDesc:n=>phrase`Property of type ${n}`,pk:phrase('Primary key'),titleKey:phrase('Title key'),yes:phrase('Yes'),no:phrase('No'),deleteProp:phrase('Delete property'),
  typeNotFound:phrase('Type not found'),backToList:phrase('Go back to the list of object types.'),
  mapTitle:phrase('Dependency map'),mapSub:phrase('What breaks if I change this type? Selecting a node highlights what is connected to it.'),mapLabel:phrase('Dependency graph of the ontology'),
  mapHint:'Select a node to see what depends on it.',clearSel:phrase('Clear selection'),mapConnected:n=>phrase`${n} connected items`,mapOpen:phrase('Open'),
  legend:{type:'Object type',action:'Action type',function:phrase('Function'),app:phrase('Application'),auto:phrase('Automation')},
  wizard:{title:phrase('Create object type'),steps:[phrase('Data source'),phrase('Metadata'),phrase('Properties'),phrase('Actions##ontology'),phrase('Save location')],
   s1:phrase('Step 1: data source'),s1t:phrase('Pick the Catalog table that becomes this object type.'),table:phrase('Table'),fromCatalog:phrase('Filled from the table you were viewing in the Catalog.'),columns:phrase('Columns found'),
   virtual:phrase('Virtual table (no copy)'),virtualNote:phrase('External source: data stays where it is and is read in place, with no copy.'),
   s2:phrase('Step 2: metadata'),pluralL:phrase('Plural name'),descL:phrase('Description'),descV:phrase('Type created from a Catalog table'),group:phrase('Group'),
   s3:phrase('Step 3: properties'),titleL:phrase('Title'),srcCol:phrase('Source column'),prop:phrase('Property'),
   s4:phrase('Step 4: actions'),s4t:phrase('Generate the basic actions so users can change objects of this type.'),gen:n=>phrase`Create actions to create, edit and delete ${n||phrase('object')}`,
   s5:phrase('Step 5: save location'),project:phrase('Project'),done:phrase('All set. When you create it, the type shows up in the Ontology Manager and can be opened in the Object Explorer.'),
   newName:phrase('New delivery'),newPlural:phrase('New deliveries'),created:n=>phrase`Object type "${n}" created.`,newDesc:n=>phrase('Type created from ')+n,editAction:n=>phrase('Edit ')+n,modify:n=>phrase('Modify ')+n}
 },
 ex:{
  homeTitle:phrase('Explore your data'),homeSub:phrase('Pick an object type to explore or to see the results.'),searchTypes:phrase('Search object types and properties...'),searchLabel:phrase('Search types'),
  saved:phrase('My explorations and lists'),types:phrase('Object types'),preview:phrase('Preview'),
  chartRegion:'Total value by region',chartDays:phrase('Days late'),chartSupplier:'Delays by supplier',chartStatus:'Orders by status',colStatus:phrase('Status'),colOrders:phrase('Orders'),colAvg:'Average value',addChart:phrase('Add chart'),min1:'min. 1',max8:'max. 8',daysRange:(a,b)=>phrase`${a} to ${b} days`,
  results:phrase('Results'),viewAllResults:phrase('View all results'),noResult:phrase('No result.'),
  selectRow:phrase('Select a row to apply actions.'),selectedN:'selected',openRecord:phrase('Open record'),
  colNumber:phrase('Number'),colCustomer:phrase('Customer'),colSupplier:phrase('Supplier'),colValue:phrase('Value'),colDue:'Due',noOrders:'No order with these filters.',selectFor:id=>phrase`Select ${id}`,
  newExploration:phrase('New exploration'),searchOrders:'Search by number, customer or supplier...',filterStatus:phrase('Status'),allStatus:phrase('All'),resultsN:n=>phrase`${n} results`,removeFilter:phrase('Remove filter'),region:phrase('Region'),
  explore:phrase('Explore'),resultsTab:phrase('Results'),openQuiver:phrase('Open in Quiver'),createAuto:phrase('Create automation'),
  savedNote:(k,n)=>phrase`${k} "${n}" saved. It shows up in "My explorations and lists".`,savedToast:phrase('Exploration saved in "My explorations and lists".'),savedKind:phrase('Exploration'),savedName:'Late orders (new)',savedNow:'saved just now',
  autoToast:phrase('Condition filled in from the exploration.'),
  noExplore:n=>`No exploration of ${n} in the demo`,noExploreText:'The demo shows the complete exploration only for Order, the central type of the example.',exploreOrders:'Explore Orders',backHome:phrase('Back to the Object Explorer home.'),
  confirmCond:phrase('Objects added to set')
 },
 obj:{
  crumbs:phrase('Object Explorer'),orders:phrase('Orders'),overview:phrase('Overview'),items:phrase('Items'),deliveries:phrase('Deliveries'),history:phrase('History'),source:phrase('Source'),queueTab:phrase('Queue (in Workshop)'),
  title:phrase('Order 360'),tabsLabel:phrase('Object sections'),openObjects:'Open objects',newExploration:phrase('New exploration'),
  type:'Order',star:phrase('Favorite'),
  aiBanner:phrase('AI Automation'),aiText:phrase('AI agents watch this order and propose actions for you to approve.'),activeAutos:n=>phrase`Active automations ${n}`,reviewQueue:phrase('Review queue'),
  daysLate:'days late',orderValue:'order value',deliveriesN:'deliveries',
  comboTitle:'Late orders + on-time rate',comboLabel:phrase('Bars: late orders per week. Line: supplier on-time rate.'),
  mapTitle:phrase('Delivery location'),imageTitle:phrase('Proof of delivery'),imageNote:phrase('Photo of the delivered pallet, signed by the receiver.'),
  timelineTitle:'Delivery events',eventsCols:[phrase('Event'),phrase('When'),phrase('Place')],
  openQuiver:phrase('Open analysis in Quiver'),
  props:{customer:phrase('Customer'),supplier:phrase('Supplier'),total:phrase('Total value'),status:phrase('Status'),promised:phrase('Promised date'),owner:phrase('Owner'),region:phrase('Region'),priority:phrase('Priority')},
  propsT:phrase('Properties'),linked:phrase('Linked objects'),lastEdits:phrase('Latest edits'),viewHistory:phrase('View history'),
  itemsT:phrase('Order items'),itemCols:[phrase('Product'),phrase('Qty'),phrase('Value')],itemRows:[['Cooler box 20 L',40,4800],['Vacuum bag 1 kg',300,5400],['Industrial tape',120,1560],['PBR pallet',20,2400]],
  deliveriesT:phrase('Deliveries'),delCols:[phrase('Delivery'),phrase('Departure'),phrase('Situation')],held:'Held at warehouse',scheduled:phrase('Scheduled'),
  historyT:phrase('Edit history'),noEdits:phrase('No edits yet.'),
  sourceT:phrase('Data source'),srcTable:phrase('Table'),srcRow:phrase('Row'),srcSynced:phrase('Synced'),srcAgo:'2 hours ago',openCatalog:phrase('Open in Catalog'),openSql:phrase('View original row in the SQL Editor'),
  lineageT:phrase('Source and lineage'),lineageSource:phrase('Source'),lineageTable:phrase('Table'),lineageType:phrase('Object type'),viewLineage:phrase('View lineage in Catalog'),
  queueEmbed:'Late Orders Queue (embedded module)',openApp:phrase('Open full app'),
  cancelOrder:phrase('Cancel order'),reschedule:phrase('Reschedule delivery'),comments:phrase('Comments'),
  panelOverview:phrase('Overview'),panelProps:phrase('Properties'),panelHistory:phrase('History'),summary:phrase('Summary'),openFull:phrase('Open full record'),
  notFound:phrase('Object not found'),notFoundText:'This order does not exist in the demo.',backExplorer:phrase('Back to the Object Explorer'),
  otherNote:'The demo details the full record only for Order.',backToOrders:'Back to orders',otherProps:phrase('Properties'),nameL:phrase('Name'),typeL:phrase('Type'),lateOrders:phrase('Late orders'),
  typeNames:{customer:phrase('Customer'),supplier:phrase('Supplier')},objectWord:phrase('Object'),
  sparkLabel:phrase('Supplier delays over the last 30 days'),recordSingular:phrase('Order')
 },
 act:{
  title:phrase('Actions##ontology'),sub:phrase('Controlled changes to the ontology: what changes, who can do it and under what condition.'),newType:phrase('New action type'),search:phrase('Search action types'),
  cols:[phrase('Name'),phrase('Object type'),phrase('Rule'),phrase('Status'),phrase('Uses'),phrase('Owner')],none:phrase('No action type found.'),
  formTitle:phrase('Reschedule delivery'),fOrder:'Order *',fOrderHint:phrase('Default value: current object'),fDate:'New date *',fReason:phrase('Reason'),fNotes:phrase('Notes'),optional:phrase('Optional'),reasons:[phrase('Weather'),phrase('Vehicle'),phrase('Customer')],
  issue:'1 problem',noIssues:phrase('No problems'),submit:phrase('Submit'),
  newTitle:phrase('Create action type'),stepsNew:[phrase('Action'),phrase('Mapping'),phrase('Metadata'),phrase('Criteria'),phrase('Location')],kinds:[phrase('Object'),phrase('Link'),phrase('Function'),'Webhook',phrase('Notification')],ops:[phrase('Create object'),phrase('Modify objects'),phrase('Modify or create object'),phrase('Delete objects')],
  objType:phrase('Object type'),name:phrase('Action name'),namePh:phrase('E.g.: Approve return'),createDraft:phrase('Create draft'),
  menu:[['overview',phrase('Overview')],['rules',phrase('Rules')],['form',phrase('Form')],['criteria',phrase('Security and submission criteria')],['log',phrase('Log')]],backTo:phrase('Back to Actions'),typeLabel:phrase('Action type'),
  formContent:phrase('Form content'),params:[[phrase('Order'),'object',phrase('Required')],[phrase('New date'),'date',phrase('Required')],[phrase('Reason'),'list',''],[phrase('Notes'),'text','']],used:phrase('Used in rules'),
  addParam:phrase('Add parameter'),addSection:phrase('Add section'),customSubmit:phrase('Customize submit button'),customMsg:phrase('Customize success message'),
  preview:phrase('Preview'),testRun:phrase('Test run'),testNote:phrase('Fill in the form and click Submit to see the proposed changes, without saving.'),
  testCols:[phrase('Property'),phrase('Before'),phrase('After')],testRows:[['promised_date','Oct 17','Oct 22'],['status',phrase('Late'),phrase('Rescheduled')],['Order Event','—','new object']],openForm:phrase('Open real form'),
  selectOption:phrase('Select an option...'),dateHint:'mm/dd/yyyy',
  rulesT:phrase('Rules'),rule1:['Modify Order','promised_date = New date; status = "Rescheduled"'],rule2:['Create object Order Event','order, reason, notes'],addRule:phrase('Add rule'),
  critT:phrase('Submission criteria'),critNote:phrase('All the conditions below must be true.'),crit1:[phrase('Current user'),'belongs to group "Logistics"'],crit2:['Order › Status','is not "Delivered"'],failMsg:phrase('Failure message'),failMsgV:'Only orders that are not delivered can be rescheduled',addCond:phrase('Add condition'),
  logT:phrase('Execution log'),logCols:[phrase('When'),phrase('Who'),phrase('Result')],logOk:phrase('Success'),logNone:phrase('No executions in this session.'),
  summary:phrase('Summary'),kRule:phrase('Rule'),kStatus:phrase('Status'),kUses:phrase('Uses'),kOwner:phrase('Owner'),testWith:phrase('Test with an order'),seeAuto:phrase('View linked automation'),
  usedBy:phrase('Used by'),usedByNone:phrase('Not used anywhere yet.'),
  newDefault:phrase('New action'),draftToast:n=>phrase`Action "${n}" created as a draft.`,doneToast:(id,d)=>phrase`Delivery for order ${id} rescheduled to ${d}.`,
  ordersOpt:(id,c,s)=>`${id} · ${c} (${s})`
 },
 au:{
  title:phrase('Automate'),sub:phrase('When X happens, do Y.'),newAuto:phrase('New automation'),tabs:{overview:phrase('Overview'),list:phrase('Automations')},
  ovTitle:'Create and manage automations',ovText:'Define a condition and what happens when it is true. The history shows every run.',kActive:phrase('Active'),kYou:'Created by you',kError:'With errors',
  recent:phrase('Recently viewed'),failures:'Failures in the last 4 weeks',noFailures:'No failures.',reviewTitle:phrase('Awaiting review'),reviewText:n=>`${n} AI proposals wait for a person to approve.`,viewQueue:'View review queue',
  filters:phrase('Filters'),clear:phrase('Clear'),searchName:phrase('Search by name'),statusH:'STATUS',cols:[phrase('Name'),phrase('Condition'),phrase('Status'),phrase('Creator'),phrase('Awaiting review')],none:phrase('No automation'),noneText:phrase('Adjust the filters or create a new automation.'),
  wiz:{title:phrase('New automation'),all:phrase('All automations'),steps:[phrase('Condition'),phrase('Effects'),phrase('Settings'),phrase('Summary')],pick:phrase('Choose the condition'),noCond:phrase('No condition configured yet.'),addFx:phrase('Add the effects'),noFx:phrase('No effect configured yet.'),settings:phrase('Settings'),summary:phrase('Summary'),
   nameL:phrase('Name'),namePh:phrase('E.g.: Alert on stalled order'),runAs:phrase('Runs on behalf of'),evalFreq:phrase('Evaluation frequency'),every5:'every 5 minutes',effectsL:phrase('Effects'),condL:phrase('Condition'),createBtn:phrase('Create automation'),addBtn:phrase('Add'),removeBtn:phrase('Remove'),newDefault:phrase('New automation'),created:phrase('Automation created and active.')},
  cond:[[phrase('Time'),phrase('Runs at set times (schedule or cron).')],[phrase('Objects added to set'),phrase('When new objects enter a set, such as Late orders.')],[phrase('Objects removed from set'),phrase('When objects leave the set.')],[phrase('Objects modified in set'),phrase('When properties of objects in the set change.')],[phrase('Metric changed'),phrase('When the value of a metric changes.')],[phrase('Threshold crossed'),phrase('When a metric goes past a value.')],[phrase('Automation dependency'),phrase('When another automation finishes.')]],
  fx:[[phrase('Action'),phrase('Runs an action type, such as Escalate order.')],['AI Logic',phrase('Runs an AIP Logic function.')],[phrase('Function'),phrase('Calls a function (beta).')],[phrase('Notification'),phrase('Sends an email or notice to the owner.')]],
  notFound:phrase('Automation not found'),backList:'Go back to the list.',
  menu:[['overview',phrase('Overview')],['history',phrase('History')],['run',phrase('Run##noun')],['telemetry',phrase('Telemetry')]],
  kCond:phrase('Condition'),kEffects:phrase('Effects'),kEval:phrase('Evaluation'),kCreator:phrase('Creator'),kStatus:phrase('Status'),kAwaiting:phrase('Awaiting review'),mute:'Mute notifications for this automation',
  runT:phrase('Manual run'),runText:'Runs the automation now, once, without waiting for the condition.',runBtn:phrase('Run now'),teleT:phrase('Telemetry'),teleNote:'Runs per day in the last week.',days:['M','T','W','T','F','S','S'],
  evLog:phrase('Event log'),statusH2:phrase('Status'),effectsH:phrase('Effects'),retry:phrase('Try again'),tl:['Query for changes',phrase('Evaluation'),'Job sent to the queue','Job execution','Automation finished'],
  fxFailed:'Effect failed',fxDone:phrase('Effect completed'),manual:phrase('Manual run'),noRuns:phrase('No runs yet.'),
  muted:phrase('Notifications muted.'),unmuted:phrase('Notifications turned back on.'),tick:phrase('Log updated.'),retryDone:phrase('New attempt completed.'),ran:phrase('Automation ran. See the history.'),viewReview:phrase('Awaiting review')
 },
 ws:{
  title:phrase('Workshop'),sub:phrase('Build operational applications on top of ontology objects.'),newModule:phrase('New module'),
  cols:[phrase('Module'),phrase('Status'),phrase('Version'),phrase('Owner')],
  editIn:phrase('Edit in Workshop'),publishedV:'Published v1.2',draft:phrase('Draft'),
  pages:{queue:phrase('Queue'),ai:phrase('AI Automation'),proposals:phrase('AI Proposals'),map:phrase('Network Map')},pagesLabel:'Application pages',
  kpiAction:'Action needed',kpiAuto:'Automated alerts',kpiRate:'Automation rate',kpiTime:'Average time to resolve',kpiLate:'Late value',
  noOrder:'No order selected',noOrderText:'Click a row in the table.',
  pickTitle:phrase('Add widget'),pickTabs:[phrase('All'),phrase('Properties and links'),phrase('Visualize'),phrase('Filter'),phrase('Write')],
  widgets:[['table',phrase('Object table'),phrase('Rows of objects with columns and selection.'),phrase('Properties and links')],['metric',phrase('Metric card'),phrase('One big number with a label.'),phrase('Visualize')],['filters',phrase('Filter list'),phrase('Property filters that apply to other widgets.'),phrase('Filter')],['buttons',phrase('Button group'),phrase('Buttons that run actions.'),phrase('Write')],['chart',phrase('XY chart'),phrase('Bars, lines and points.'),phrase('Visualize')],['object','Object view',phrase('Record of the selected object.'),phrase('Properties and links')],['quiver',phrase('Quiver dashboard'),phrase('Published Quiver dashboard.'),phrase('Visualize')],['chat',phrase('AIP chat'),phrase('Chat agent from the Agent Studio.'),phrase('Write')],['map',phrase('Map'),phrase('Objects on a map with legend and layers.'),phrase('Visualize')],['timeline',phrase('Timeline'),phrase('Events of an object over time.'),phrase('Visualize')],['image',phrase('Image'),phrase('Photo or proof attached to an object.'),phrase('Visualize')],['lanes',phrase('Automation lanes'),phrase('AI agents with Processing, Approval and Completed.'),phrase('Visualize')]],
  metricL:phrase('Late'),metricSub:'in late orders',metricUnit:' M',filtersT:phrase('Filters'),fStatus:phrase('Status'),fPrio:phrase('Priority'),addFilter:phrase('Add filter'),
  tableT:phrase('Orders'),colNumber:phrase('Number'),colCustomer:phrase('Customer'),colValue:phrase('Value'),colStatus:phrase('Status'),noOrders:'No orders with these filters.',
  actionsT:phrase('Actions##ontology'),
  selectOrder:'Select an order in the table.',quiverT:'Delays per day',openQuiver:phrase('Open analysis in Quiver'),chartT:'Delays by supplier',chatT:'Orders Assistant',chatText:'Talk to the agent without leaving the application.',openAgent:'Open the agent',
  mapT:'Delivery network',mapLegend:phrase('Legend'),mapObjects:phrase('Objects'),mapLinks:phrase('Links'),mapLayers:phrase('Layers'),mapWarehouses:phrase('Warehouses'),mapCustomers:phrase('Customers'),mapLateDel:'Late deliveries',mapRoutes:phrase('Routes'),mapWeather:phrase('Weather'),mapTools:[phrase('Select'),phrase('Search around'),phrase('Draw'),phrase('Measure')],mapLabel:'Map of warehouses, customers and late deliveries',
  tlT:'Delivery events',lanesT:phrase('Automation lanes'),imageT:phrase('Proof of delivery'),
  editorTitle:'Late Orders Queue',crumb:'Workshop › Lumina',version:'v1.2',preview:phrase('Preview'),saveAndPublish:phrase('Save and publish'),
  overviewH:phrase('Overview'),overviewText:'Queue for logistics to resolve late orders.',typesH:phrase('Object types'),orderSet:'Set: Late orders',emptyTypes:'The app relies on ontology objects.',addVar:'+ Add object set variable',capH:phrase('Capabilities'),capK:[[phrase('Actions##ontology'),'2'],['Functions','1']],historyH:phrase('History'),
  page:phrase('Page'),section1:phrase('Section 1'),section2:'Section 2',addWidget:phrase('Add widget'),defineLayout:'Define layout',tryTemplate:'Try a layout template:',templates:[phrase('Details'),phrase('Grid'),phrase('Inbox'),phrase('Overview')],
  selType:phrase('Type'),selInput:'Input variable',selClick:'Click event',selClickV:'Select object',removeWidget:phrase('Remove widget'),pageName:phrase('Page name'),pageDefault:'Default page',direction:phrase('Direction'),pageK:[['Page name',phrase('Queue')],['Default page',phrase('Yes')],[phrase('Direction'),phrase('Columns')]],
  canvas:phrase('Page'),selVarV:phrase('Late orders'),
  toasts:{widget:'Widget added to the page.',template:'Layout template applied.',publish:'Version published. Opening the application.',},
  laneReview:phrase('Review required'),laneProcessing:'PROCESSING',laneApproval:'APPROVAL',laneCompleted:'COMPLETED',logic:'Logic',review:phrase('Review'),actionRequired:phrase('ACTION REQUIRED'),automated:'AUTOMATED',approved:'APPROVED',aiBadge:'AI',received:'Received',activeAuto:phrase('ACTIVE AUTOMATION'),emptyLane:phrase('Nothing here'),
  reviewDlg:'Review AI proposal',proposes:'The agent proposes',approve:phrase('Approve and apply'),reject:phrase('Reject'),rejected:phrase('Proposal rejected.'),approvedToast:'Proposal approved and applied. See the order history.',
  propsT:'AI proposals',propsText:'Actions that agents proposed and wait for approval.',propsNone:'No proposals waiting',propsNoneText:'When an agent proposes an action, it shows up here for approval.',propCols:[phrase('Proposal'),phrase('Order'),'Received',''],
  mapPageNote:'Select a pin to see the delivery.',orderOverview:phrase('Overview'),
  nameNew:phrase('New module')
 },
 qv:{
  title:phrase('Quiver'),sub:'Analysis of objects and time series on a canvas.',newAnalysis:phrase('New analysis'),cols:[phrase('Analysis'),phrase('Owner'),phrase('Edited')],dashBadge:phrase('Dashboard'),today:'today',
  crumb:'Analytics › Lumina',createDash:phrase('Create dashboard'),dashDone:'Logistics Dashboard created',addData:'ADD DATA',objects:phrase('Objects'),timeSeries:phrase('Time series'),addCard:'ADD CARD',findCards:'Find cards',canvas:'Canvas',graph:phrase('Graph'),
  dashNote:'Dashboard "Logistics Dashboard" created from this analysis.',useInWs:phrase('Use it in Workshop'),
  emptyT:'Visualize, analyze and transform data',emptyText:'Analyze large sets of objects and time series. Start by adding data.',addDataBtn:'Add data to the analysis',cats:[phrase('Filter'),phrase('Visualize'),phrase('Calculate'),phrase('Join'),phrase('Transform'),phrase('Convert')],
  cardA:'Late orders (object set)',cardAText:n=>`Order · filter status = Late · ${n} objects`,cardB:'Value by region',cardC:'Time series: late orders per day',cardD:'Transformation: moving average',
  ma:'7-day moving average',fc:'30-day forecast',tblCols:[phrase('Day'),'Delays','7d average'],day:n=>`Oct ${n}`,
  limit:'Alert limit: 150',seriesLabel:'Late orders per day, with alert limit at 150',startLbl:'Oct 1',endLbl:'Oct 30',endFc:'Nov 30 (forecast)',
  graphNodes:[phrase('Late orders'),'Value by region','Series per day','Moving average'],graphLabel:'Analysis graph: A feeds B and C, C feeds D',floatBar:[phrase('Search'),'Generate with AI',phrase('Visualize'),phrase('Transform'),phrase('Convert')],
  dlgTitle:'Add data to the analysis',dlgText:'Choose where the data comes from.',dlgObj:phrase('Objects'),dlgObjText:'A set of ontology objects, such as Late orders.',dlgTs:phrase('Time series'),dlgTsText:'Values over time, such as orders per day.',
  addedToast:'Data added to the analysis.',dashToast:'Logistics Dashboard created.',saveToast:'Analysis saved.'
 },
 lg:{
  title:phrase('AIP Logic'),sub:'Build functions with a language model, no code, that query objects and apply actions.',
  heroT:'Create your first function',heroText:'Assemble blocks for inputs, language model, object queries and actions. Test in the panel and publish to use in Workshop, Automate and the Agent Studio.',createNew:'Create new logic',pills:['No-code functions','AI in your functions','Use in Workshop and Automate'],
  all:'All functions',open:phrase('Open'),
  newTitle:'Create new logic',nameL:phrase('Name'),namePh:'E.g.: Suggest alternative supplier',folder:phrase('Folder'),folderV:'Lumina / Functions',newDefault:'New logic',
  crumb:'AIP Logic › Lumina',automate:phrase('Automate'),useAgent:'Use in Agent Studio',notFound:phrase('Back'),
  blocks:'Blocks',debugger:phrase('Debugger'),previewRun:'Preview run',
  inputsT:phrase('Inputs'),inputsNone:phrase('No inputs yet.'),outputT:phrase('Output'),outputNote:'Logic functions have a single output.',
  desc:phrase('Description'),inputsLabel:'Inputs:',addBlock:'Add a block',addLabels:['Create variable',phrase('Get property'),'Use LLM',phrase('Apply action'),phrase('Execute'),phrase('Transform')],
  runBlock:'Run block',skipBlock:'Skip block',copyBlock:'Copy block',deleteBlock:'Delete block',
  model:phrase('Model'),temperature:phrase('Temperature'),seed:'Seed',maxTokens:phrase('Max tokens'),strategy:'Prompting strategy',strategyV:'Chain of thought',instructions:'Instructions (system prompt)',tools:phrase('Tools'),toolsText:'Tools let the LLM access your ontology or custom functions.',
  inputData:'Provide input data (task prompt)',slashHint:'Press / to insert a variable',outputType:phrase('Output type'),
  addTool:phrase('Add tool'),toolMenu:[[phrase('Apply actions'),'Let the LLM apply ontology actions.'],['Calculator tool','Exact arithmetic for the LLM.'],['Call function','Call another function.'],['Current date','Gives the model today\'s date and time zone.']],
  queryObjects:'Query objects',propsSel:'26 properties selected',linksSel:'9 links selected',returnLimits:'Configure object return limits',
  inputVar:'Input variable',outputVar:'Output variable',
  blockIn:phrase('Inputs'),blockOut:phrase('Output'),selectBlock:'Select block',outValue:phrase('Value'),outEdits:'Ontology edits',outType:phrase('Output type'),
  editsNote:'Ontology edits are only applied when you publish.',
  modelDlgT:'Select model',filterModels:'Filter models',recommended:'Recommended models',additional:'Additional models',viewGateway:'View in AI Gateway',useModel:'Use this model',
  models:[['system.ai.gpt-oss-120b','Recommended','Open-weight 120B model, good balance of quality and cost.'],['system.ai.llama-4-maverick','Recommended','General model with long context, good for tool use.'],['system.ai.qwen35-122b-a10b','Recommended','Mixture-of-experts model with strong reasoning.'],['system.ai.gpt-oss-20b','Additional','Small and fast model for simple classification.'],['system.ai.gemma-3-12b-it','Additional','Compact instruction-tuned model.'],['system.ai.deepseek-v4-flash-0731','Additional','Fast model for high-volume runs.']],
  modelNote:'Each block can use a different model. You can also bring your own endpoint from the AI Gateway.',
  dbgEmpty:'Use the preview panel on the right. The detailed log shows up here after a run.',dbgBlock:n=>`Block: ${n}`,prompt:'Prompt',generated:'Generated prompt',llmOutput:'LLM Output',tokens:(a,b)=>`${a} of ${b} tokens used`,took:s=>`in ${s}s`,
  configuredTools:'Configured tools',strategyL:'Prompting strategy',taskPrompt:'Task prompt',toolUse:'Tool use',
  outputs:phrase('Output'),objectSet:'Object set',filesL:phrase('Files'),
  funcInputs:phrase('Function inputs'),clear:phrase('Clear'),orderTest:phrase('Order'),funcOutput:phrase('Function output'),result:phrase('Result'),ranOk:'Successfully ran',noEdits:'No ontology edits',proposedEdits:'Proposed ontology edits',
  runPreview:'Preview run',recentPreview:'Recent preview runs',completedN:n=>`${n} completed`,saveCase:'Save test case',
  previewNote:'Do a preview run of this logic to check its output. Ontology edits are not applied when running a preview.',
  runOk:'Ran successfully in 6.4 s.',
  editRows:[['promised_date','Oct 17 → Oct 22'],['status','Late → Rescheduled']],
  publishToast:'Function published. It can now be used in Workshop, Automate and the Agent Studio.',toAgentToast:'Function added as an agent tool.',toolAdded:'Tool added to the block.',
  fnLabel:'Late Order Triage',blkAdded:'Block added.',ok:'OK',failed:phrase('Failed'),recentTitle:'Recent preview runs'
 },
 ag:{
  title:phrase('Agent Studio'),sub:'Configure chat agents with access to the ontology, tools and actions.',newAgent:'New agent',cols:[phrase('Agent'),phrase('Status'),phrase('Version'),phrase('Owner')],
  newTitle:'New agent',nameL:'Name',namePh:'E.g.: Supplier Assistant',modelL:'Model',models:['Datacube default model','Fast model'],tempL:'Temperature',createBtn:'Create agent',newDefault:'New agent',
  crumb:'Agent Studio › Lumina',fastest:phrase('Fastest'),singleStrat:'Single completion strategy',retrieval:'Retrieval context',ctxOpts:[['none',phrase('None')],['ontology','Ontology context'],['docs','Document context']],
  ctxOntology:'100 objects returned',ctxDocs:'Delivery policy',ctxDocsSub:'12 pages',noCtx:'No extra context with each message.',
  toolsH:'Tools',noTools:'No tools.',addTool:'Add tool',toolDlg:'Add tool',
  toolOpts:[['Object query','Fetches objects of a type.'],['Semantic search','Searches text by meaning.'],['Call function','Uses an AIP Logic function, such as Late Order Triage.'],[phrase('Apply action'),'Runs an action, with confirmation.'],[phrase('Commands'),'Lets the agent operate the application.']],
  defaultTools:[['Query orders','Object query · Order (+2 types)'],['Semantic search in supplier messages','Semantic search in the ontology'],[phrase('Reschedule delivery'),'Action · asks for confirmation']],
  toolNew:'New tool · default configuration',logicTool:['Late Order Triage','Function · AIP Logic'],
  reset:phrase('Restart'),restartConv:'Restart conversation',starters:['Which orders from supplier Aurora Packaging are late?','Reschedule LUM-2026-004871 to Oct 22'],startWith:'Start with a question:',
  assistantUpper:'ORDERS ASSISTANT',sources:n=>`Sources (${n})`,confirmBtn:'Confirm reschedule',cancel:phrase('Cancel'),openRecord:'Open the order record',showReasoning:'Show reasoning',copyMsg:phrase('Copy'),copied:'Text copied (simulated).',
  placeholder:'Ask a question...',msgLabel:phrase('Message'),send:phrase('Send'),
  noAnswer:'I did not find that in the data. I can list late orders from a supplier or reschedule a delivery.',noTool:'No tool used',
  doneMsg:'Done: order LUM-2026-004871 was rescheduled to Oct 22 and the object history recorded the change.',actionExec:'Action Reschedule delivery (executed)',denied:'All right, I did not reschedule anything.',
  tabs:[['overview',phrase('Overview')],['tools',phrase('Tools')],['reasoning','Reasoning'],['automations',phrase('Automations')]],
  kDesc:phrase('Description'),kModel:phrase('Model'),kModelV:'Datacube default model',kTemp:phrase('Temperature'),kTempV:'0.2',kVersion:phrase('Version'),kVersionV:'v1.0 · published',
  rUser:'User question',rCtx:'Ontology context',rCtxV:'Type: Order · objects returned: 100',rPrompt:'Prompt',rPromptV:'Help the logistics team resolve delays. Strategy: single completion.',rTool:phrase('Tool'),rOut:'Agent output',rHint:'Click "Show reasoning" on a reply to follow the step by step.',
  activeAutos:'Active automations',reviewQ:'Open the review queue',autoAwaiting:n=>`${n} awaiting review`,
  published:'Agent published. It already shows up as a chat widget in Workshop.',toolAdded:'Tool added.',statusPub:phrase('Published')
 }
};

// ---- DAT-9: text added for persistence, CRUD, branches and the complete Ontology Manager ----
Object.assign(T.c,{confirm:phrase('Confirm'),yes:phrase('Yes'),no:phrase('No'),edit:phrase('Edit'),rename:phrase('Rename'),duplicate:phrase('Duplicate'),required:phrase('Required'),deleteQ:'This cannot be undone.'});
Object.assign(T.ont,{
 noTypes:phrase('No object types yet'),noTypesText:phrase('Create the first object type from a Catalog table.'),typesN:n=>`${n} ${n===1?phrase('type'):phrase('types')}`,noGroups:phrase('No groups yet.'),groupGraphLabel:g=>phrase`Graph of the group ${g}`,
 groupNone:phrase('Group not found'),groupNoneText:phrase('No object type belongs to this group.'),groupSub:(n,l)=>phrase`${n} object types · ${l} links among them`,
 disabled:phrase('Disabled'),editType:phrase('Edit'),deleteType:phrase('Delete'),objectsLabel:phrase('objects'),noProps:phrase('No properties yet.'),noPropsText:phrase('Create a property or map the columns of the source table.'),
 indexingNote:n=>`Indexing started; ${n} simulated objects are already available in the Object Explorer.`,mapped:(a,b)=>phrase`${a} of ${b} columns mapped`,
 editLink:phrase('Edit link type'),deleteLink:phrase('Delete link type'),linkName:phrase('Name'),linkEnds:phrase('From → to'),linkCard:phrase('Cardinality'),linkKeys:phrase('Keys (from = to)'),cards:['N:1','1:N','1:1','N:N'],
 groupOpts:['Sales','Logistics'],defaultView:{full:phrase('Full view'),panel:phrase('Panel view')},
 health:{noPk:n=>phrase`${n} has no primary key`,noTitle:n=>phrase`${n} has no title key`,noProps:n=>phrase`${n} has no properties`,noDs:n=>phrase`${n} has no data source`,noDesc:n=>phrase`${n} has no description`,linkType:n=>phrase`Link "${n}" points to an object type that does not exist`,linkKey:n=>phrase`Link "${n}" uses a property that does not exist anymore`,actionType:n=>phrase`Action "${n}" belongs to an object type that does not exist`},
 cleanupWhy:{type:'No objects, links or actions',action:phrase('Draft that was never used'),link:phrase('No object matches this link')},
 wizard:{...T.ont.wizard,nameTaken:phrase('An object type with this name already exists.')},
 propForm:{general:phrase('General'),display:phrase('Display'),interaction:phrase('Interaction'),advanced:phrase('Advanced'),visOpts:['Normal','Prominent','Hidden'],hint:phrase('Render as'),hints:['Default','Currency','Percent','Link'],editable:phrase('Users can edit through actions'),searchable:phrase('Searchable'),required:phrase('Value required'),sensitive:phrase('Sensitive (restricts display)'),column:phrase('Source column'),api:phrase('API name')},
 branch:{label:phrase('Branch'),main:phrase('Main'),newBranch:phrase('New branch'),viewChanges:n=>phrase`View changes (${n})`,merge:phrase('Merge into Main'),discard:phrase('Discard branch'),banner:n=>phrase`You are working on branch "${n}". Edits stay in this branch until you merge them into Main.`,
  newTitle:phrase('Create branch'),nameHint:phrase('Edits to types, properties, links and actions stay in the branch until you merge them into Main.'),nameL:phrase('Branch name'),namePh:phrase('E.g.: add-priority-rules'),create:phrase('Create branch'),reserved:phrase('"Main" is reserved for production.'),created:n=>phrase`Branch "${n}" created. Your edits now go to this branch.`,
  diffTitle:n=>phrase`Changes in "${n}"`,kind:'Kind',op:phrase('Change'),item:phrase('Item'),kinds:{type:'Object type',prop:phrase('Property'),link:phrase('Link type'),action:'Action type'},ops:{add:phrase('Added'),set:phrase('Changed'),del:phrase('Removed')},diffNote:phrase('Merging applies these changes to Main, item by item.'),noChanges:phrase('No changes yet in this branch.'),
  mergeTitle:phrase('Merge into Main'),mergeText:(n,c)=>phrase`Apply ${c} ${c===1?phrase('change'):phrase('changes')} from "${n}" to Main? The branch is closed afterwards.`,merged:n=>phrase`Branch "${n}" merged into Main.`,discardTitle:phrase('Discard branch'),discardText:n=>phrase`Discard "${n}" and all its changes? This cannot be undone.`,discarded:n=>phrase`Branch "${n}" discarded.`,onMain:phrase('Back on Main.'),switched:n=>phrase`Working on branch "${n}".`},
 sec:{sub:phrase('Who can see and change objects of this type.'),policy:phrase('Access policy'),policies:[['Restricted',phrase('Restricted'),phrase('Only the groups listed below can read or edit objects.')],['Organization',phrase('Whole organization'),phrase('Every signed-in user can read; only listed groups can edit.')],['Open',phrase('Open in the workspace'),phrase('Every workspace member can read and edit.')]],groups:phrase('Groups with access'),pick:phrase('Group'),add:phrase('Add group'),group:phrase('Group'),role:phrase('Role'),remove:phrase('Remove group'),none:phrase('No group has access yet.'),
  effect:p=>p==='Restricted'?phrase('Users outside the listed groups cannot see these objects.'):p==='Organization'?phrase('Everyone can read; the roles above decide who can edit.'):phrase('Access is not limited by group.')},
 dsx:{sub:phrase('Catalog tables that feed this object type.'),add:phrase('Add data source'),table:phrase('Table'),mode:phrase('Mode'),synced:phrase('Last sync'),synced1:phrase('Synced copy'),resync:phrase('Sync now'),remove:phrase('Remove data source'),noneT:phrase('No data source'),noneText:phrase('Without a data source this type has no objects.'),mapped:(a,b)=>phrase`${a} of ${b} columns mapped`,
  addTitle:phrase('Add data source'),addNote:phrase('Pick a Catalog table. External tables are read in place, with no copy.'),noFree:phrase('All the available tables are already in use.'),added:tb=>phrase`Data source ${tb} added.`,syncDone:phrase('Sync finished.'),removeTitle:phrase('Remove data source'),removeText:tb=>phrase`Remove ${tb} from this object type? The objects keep their values in this demo.`,removed:phrase('Data source removed.')},
 capx:{sub:phrase('What this object type can do.'),cap:phrase('Capability'),what:phrase('What it allows'),on:phrase('On'),warn:phrase('Edits or actions are off: the actions of this type are blocked in the Object Explorer.'),
  list:[['search',phrase('Search and indexing'),phrase('Objects can be found by name, alias and property.')],['edits',phrase('User edits'),phrase('People can change property values.')],['actions',phrase('Actions##ontology'),phrase('Action types can run on these objects.')],['views','Object views',phrase('Show the record page and panels.')],['agents',phrase('AI access'),phrase('Agents and AIP Logic can read objects of this type.')],['series',phrase('Time series'),phrase('Properties can hold values over time.')],['geo',phrase('Geospatial'),phrase('Objects can be drawn on a map.')]]},
 ovx:{sub:phrase('How the record of this object type is shown.'),add:phrase('Add object view'),name:phrase('Name'),kind:'Kind',tabs:phrase('Tabs'),def:phrase('Default'),makeDef:phrase('Make default'),edit:phrase('Edit object view'),remove:phrase('Remove object view'),noneT:phrase('No object view'),noneText:phrase('Add a view to show the record of this type.'),note:phrase('The default view decides which tabs the record page shows.'),
  tabNames:{overview:phrase('Overview'),links:phrase('Linked objects'),history:phrase('History'),source:phrase('Source')},newTitle:phrase('Add object view'),editTitle:phrase('Edit object view'),needTab:phrase('Choose at least one tab.'),nameTaken:phrase('A view with this name already exists.'),saved:phrase('Object view saved.'),added:phrase('Object view added.'),removeTitle:phrase('Remove object view'),removeText:n=>phrase`Remove "${n}"?`,removed:phrase('Object view removed.')},
 aux:{sub:phrase('Automations that watch objects of this type.'),add:phrase('New automation'),name:phrase('Name'),cond:phrase('Condition'),resume:phrase('Resume'),pause:phrase('Pause'),noneT:phrase('No automation'),noneText:phrase('Create an automation that reacts to objects of this type.')},
 usex:{sub:phrase('Calculated from what is stored in this workspace.'),link:phrase('Link type'),action:'Action type',auto:phrase('Automation'),module:phrase('Workshop module'),analysis:phrase('Quiver analysis'),refs:phrase('resources use it'),events:'events in 6 months',refsT:phrase('Resources that use this type')},
 resx:{propsSub:phrase('Every property of every object type.'),searchProps:phrase('Search properties'),noProps:phrase('No property matches.'),linksSub:phrase('How object types relate to each other.'),searchLinks:phrase('Search link types'),noLinks:phrase('Create a link to relate two object types.'),fnSub:phrase('AIP Logic functions of the workspace.'),fnNew:phrase('New function'),searchFn:phrase('Search functions'),fnName:phrase('Function'),fnBy:phrase('Owner'),fnWhen:phrase('Edited'),fnNone:phrase('No functions'),fnNoneText:phrase('Create the first function in AIP Logic.'),groupsSub:phrase('Groups organize related object types.'),searchGroups:phrase('Search groups'),noGroupsText:phrase('Add a group to an object type to see it here.')},
 propo:{sub:phrase('Changes proposed on a branch, waiting to be merged into Main.'),create:phrase('Propose merge'),hint:phrase('Create a branch, edit the ontology on it and propose the merge from here.'),title:phrase('Proposal'),branch:phrase('Branch'),when:phrase('Opened'),review:phrase('Review branch'),merge:'Merge',reject:phrase('Reject'),none:'No proposals',noneText:phrase('Proposals appear when someone asks to merge a branch into Main.'),title1:n=>phrase`Merge "${n}" into Main`,created:phrase('Merge proposal created.'),rejected:phrase('Proposal rejected.')},
 hist:{sub:phrase('Every change made to the ontology in this workspace.'),what:phrase('Change'),who:phrase('Who'),branch:phrase('Branch'),when:phrase('When'),none:phrase('No changes yet'),noneText:phrase('Edits to object types, properties, links and actions show up here.')},
 hlt:{sub:phrase('Problems found in the ontology model.'),sev:phrase('Severity'),issue:phrase('Issue'),sevs:{bad:phrase('Error'),warn:phrase('Warning'),info:phrase('Notice')},fix:phrase('Fix'),allGood:phrase('No problems found in the ontology.')},
 cln:{sub:phrase('Items that look unused. Review before removing.'),kind:'Kind',name:phrase('Name'),why:phrase('Why'),kinds:{type:'Object type',action:'Action type',link:phrase('Link type')},remove:phrase('Remove'),allClean:phrase('Nothing to clean up.'),confirmT:phrase('Remove item'),confirmText:n=>phrase`Remove "${n}"? This cannot be undone.`,done:phrase('Item removed.')},
 dlg:{
  editType:phrase('Edit object type'),commaHint:phrase('Separate with commas.'),nameTaken:phrase('An object type with this name already exists.'),typeSaved:n=>phrase`Object type "${n}" saved.`,statuses:['Active','Experimental','Deprecated'],visOpts:['Normal','Prominent','Hidden'],
  deleteType:phrase('Delete object type'),deleteTypeText:n=>phrase`Delete "${n}"? Its links and actions are removed too, and so are its objects.`,dLinks:n=>`${n} link ${n===1?phrase('type'):phrase('types')}`,dActions:n=>`${n} action ${n===1?phrase('type'):phrase('types')}`,dObjects:n=>`${n} ${n===1?phrase('object'):phrase('objects')}`,typeDeleted:n=>phrase`Object type "${n}" deleted.`,
  newProp:phrase('Create property'),propNameHint:phrase('Letters, numbers, underscore or space; starts with a letter.'),propNameBad:phrase('Use letters, numbers, underscore or space, starting with a letter.'),propNameTaken:phrase('A property with this name already exists.'),propCreated:n=>phrase`Property "${n}" created.`,propSaved:n=>phrase`Property "${n}" saved.`,
  deleteProp:phrase('Delete property'),deletePropText:(p,x)=>phrase`Delete "${p}" from ${x}?`,pkWarn:phrase('This is the primary key: the type will have none until you pick another.'),linkWarn:n=>phrase`${n} link ${n===1?'type uses':'types use'} this property.`,propDeleted:n=>phrase`Property "${n}" deleted.`,
  allMapped:phrase('All the columns are already mapped.'),mappedN:n=>phrase`${n} ${n===1?phrase('column'):phrase('columns')} mapped to properties.`,previewTitle:n=>phrase`Preview of ${n}`,previewNote:phrase('First rows of the source table (simulated sample).'),previewNone:phrase('No rows.'),
  deleteLink:phrase('Delete link type'),deleteLinkText:n=>phrase`Delete the link type "${n}"? Objects stay, but they stop being related.`,linkDeleted:n=>phrase`Link type "${n}" deleted.`,needTypes:phrase('Create an object type first.'),needKeys:phrase('Pick the key property on each side.'),
  editLink:phrase('Edit link type'),newLink:phrase('Create link type'),linkNote:phrase('Objects are related when the key property on the left equals the key property on the right.'),linkNamePh:phrase('E.g.: Order to Customer'),linkNameHint:phrase('Leave empty to name it automatically.'),linkFrom:phrase('Source object type'),linkTo:phrase('Target object type'),keyFrom:n=>phrase`Key property in ${n||phrase('source')}`,keyTo:n=>phrase`Key property in ${n||phrase('target')}`,linkSaved:n=>phrase`Link type "${n}" saved.`,linkCreated:n=>phrase`Link type "${n}" created.`
 }
});

// ---- DAT-9: text of the Object Explorer, Object View, Actions, Automate, Workshop, Quiver, AIP Logic and Agent Studio (persistence and CRUD) ----
Object.assign(T.ex,{
 countBy:n=>phrase`Objects by ${n}`,summary:phrase('Summary'),matching:phrase('matching objects'),totalOf:n=>phrase`total ${n}`,avgOf:n=>phrase`average ${n}`,noObjects:phrase('No object with these filters.'),searchObjects:n=>phrase`Search ${n.toLowerCase()}...`,
 renameExp:phrase('Rename'),deleteExp:phrase('Delete'),savedNone:phrase('Nothing saved yet. Save an exploration to find it here.'),noTypeMatch:phrase('No object type matches.'),noTypesYet:phrase('There are no object types yet.'),openOntology:phrase('Open the Ontology Manager'),
 blocked:phrase('Edits or actions are turned off for this type (Ontology Manager, Capabilities).'),saveTitle:phrase('Save exploration'),nameL:phrase('Name'),defaultName:n=>phrase`${n} exploration`,renameTitle:phrase('Rename'),renamed:phrase('Renamed.'),
 deleteTitle:phrase('Delete exploration'),deleteText:n=>phrase`Delete "${n}"? This cannot be undone.`,deleted:phrase('Deleted.'),exported:n=>phrase`Exported ${n} ${n===1?phrase('row'):phrase('rows')} to a CSV file.`
});
Object.assign(T.obj,{
 noItems:phrase('No catalog product from this supplier.'),noDeliveries:phrase('No delivery for this order.'),noLinks:phrase('This type has no link types yet.'),noRelated:phrase('No related objects.'),notFoundGeneric:n=>phrase`This ${n.toLowerCase()} does not exist.`,
 openInExplorer:n=>phrase`Open ${n} in the Object Explorer`,openType:phrase('Open object type'),noProps:phrase('No properties.')
});
Object.assign(T.act,{
 emptyT:phrase('No action types yet'),emptyText:phrase('Create the first action type to let people change objects in a controlled way.'),editAction:phrase('Edit action type'),deleteAction:phrase('Delete action type'),editItem:phrase('Edit'),removeItem:phrase('Remove'),noItems:phrase('Nothing here yet.'),noParams:phrase('This form has no parameters.'),required:phrase('Required'),
 notFound:phrase('Action type not found'),notFoundText:phrase('It may have been deleted or live only on another branch.'),needType:phrase('Create an object type first.'),newNote:phrase('The draft starts with the basic parameters of the object type. You can change everything afterwards.'),kindL:phrase('Kind'),opL:phrase('Operation'),nameTaken:phrase('An action type with this name already exists.'),
 editTitle:phrase('Edit action type'),statuses:['Active','Draft'],saved:n=>phrase`Action type "${n}" saved.`,deleteTitle:phrase('Delete action type'),deleteText:n=>phrase`Delete the action type "${n}"? Objects stay as they are.`,usedWarn:n=>`${n} ${n===1?'resource uses':'resources use'} this action.`,deleted:n=>phrase`Action type "${n}" deleted.`,
 removeItemT:phrase('Remove item'),removeItemText:phrase('Remove this item from the action type?'),itemRemoved:phrase('Item removed.'),
 cancelTitle:phrase('Cancel order'),cancelText:id=>phrase`Cancel order ${id}? Its status becomes Cancelled and the change is recorded in the history.`,cancelDone:id=>phrase`Order ${id} cancelled.`,
 items:{
  params:{add:phrase('Add parameter'),edit:phrase('Edit parameter'),added:phrase('Parameter added.'),saved:phrase('Parameter saved.'),idKey:'name',fields:[{key:'name',label:phrase('Name'),req:true},{key:'type',label:phrase('Type'),type:'select',options:['object','date','list','text','number','boolean']},{key:'req',label:'',type:'check',text:phrase('Required')}]},
  rules:{add:phrase('Add rule'),edit:phrase('Edit rule'),added:phrase('Rule added.'),saved:phrase('Rule saved.'),idKey:'title',fields:[{key:'title',label:phrase('Rule'),req:true},{key:'detail',label:phrase('Details')}]},
  criteria:{add:phrase('Add condition'),edit:phrase('Edit condition'),added:phrase('Condition added.'),saved:phrase('Condition saved.'),idKey:'who',fields:[{key:'who',label:phrase('What is checked'),req:true},{key:'cond',label:phrase('Condition'),req:true}]}
 }
});
Object.assign(T.au,{
 editAuto:phrase('Edit automation'),deleteAuto:phrase('Delete automation'),emptyT:phrase('No automations yet'),emptyText:phrase('Create an automation so something happens by itself when a condition is true.'),kType:phrase('Object type'),resume:phrase('Resume'),pause:phrase('Pause'),paused:phrase('Automation paused.'),resumed:phrase('Automation active again.'),
 deleteTitle:phrase('Delete automation'),deleteText:n=>phrase`Delete "${n}" and its run history? This cannot be undone.`,deleted:n=>phrase`Automation "${n}" deleted.`
});
Object.assign(T.au.wiz,{typeL:phrase('Object type'),editTitle:phrase('Edit automation'),saveBtn:phrase('Save changes'),saved:phrase('Automation saved.')});
Object.assign(T.ws,{
 publishedN:v=>`Published ${v}`,noMatch:phrase('No module matches.'),search:phrase('Search modules'),deleteModule:phrase('Delete module'),renameModule:phrase('Rename module'),noModules:phrase('No modules yet'),noModulesText:'Create a module to build an application on top of ontology objects.',
 emptyApp:'This application has no widgets yet',emptyAppText:'Open the editor and add the first widget.',draftNote:'This module is a draft. Publish it from the editor to make it final.',yes:phrase('Yes'),columns:phrase('Columns'),
 newTitle:phrase('New module'),nameL:phrase('Name'),namePh:phrase('E.g.: Delivery Dispatch'),typeL:'Main object type',nameTaken:phrase('A module with this name already exists.'),created:n=>phrase`Module "${n}" created. Add the first widget.`,
 renameTitle:phrase('Rename module'),renamed:phrase('Module renamed.'),deleteTitle:phrase('Delete module'),deleteText:n=>phrase`Delete the module "${n}"? This cannot be undone.`,deletePub:'This module is published; its application stops working.',deleted:n=>phrase`Module "${n}" deleted.`
});
Object.assign(T.qv,{
 fromName:n=>`Analysis of ${n}`,newName:phrase('New analysis'),removeCard:phrase('Remove card'),noCards:'All cards were removed',noCardsText:'Add a card back to keep analyzing.',addCardBtn:phrase('Add card'),unsaved:'Not saved',rename:phrase('Rename'),
 dashNote:n=>`Dashboard created from "${n}".`,deleteAnalysis:'Delete analysis',search:'Search analyses',noMatch:phrase('No analysis matches.'),noAnalyses:phrase('No analyses yet'),noAnalysesText:'Create an analysis to explore objects and time series on a canvas.',notFound:'Analysis not found',notFoundText:phrase('It may have been deleted.'),
 newTitle:phrase('New analysis'),nameL:phrase('Name'),namePh:'E.g.: Delays by supplier',typeL:'Main object type',nameTaken:'An analysis with this name already exists.',created:n=>`Analysis "${n}" created.`,renameTitle:phrase('Rename analysis'),renamed:'Analysis renamed.',
 deleteTitle:'Delete analysis',deleteText:n=>`Delete the analysis "${n}"? This cannot be undone.`,deleted:n=>`Analysis "${n}" deleted.`,dashExists:'The dashboard already exists.',saveFirst:phrase('Save the analysis first.'),dashName:n=>phrase`${n} dashboard`,dashToast:n=>`Dashboard created from "${n}" as a Workshop module.`,
 saveTitle:'Save analysis',addCardTitle:phrase('Add card'),cardL:'Card',cardAdded:'Card added.'
});
Object.assign(T.lg,{
 search:phrase('Search functions'),colName:phrase('Function'),colOwner:phrase('Owner'),colEdited:phrase('Edited'),renameFn:'Rename function',deleteFn:'Delete function',noMatch:'No function matches.',noneT:'No functions yet',noneText:'Create the first function to use a language model on your objects.',
 unskipBlock:'Include block again',editBlock:'Edit block',skipped:phrase('Skipped'),noInstr:'Not filled in yet.',removeTool:'Remove tool',addInput:phrase('Add input'),removeInput:phrase('Remove input'),genericOut:n=>`Output of "${n}" (simulated).`,emptySet:'Empty set',
 cases:'Saved test cases',removeCase:'Remove test case',notFound2:'Function not found',notFoundText:phrase('It may have been deleted.'),addLabels:['Create variable',phrase('Search'),'Use LLM'],
 nameTaken:'A function with this name already exists.',renameTitle:'Rename function',renamed:'Function renamed.',deleteTitle:'Delete function',deleteText:n=>`Delete the function "${n}"? This cannot be undone.`,deleted:n=>`Function "${n}" deleted.`,
 caseExists:'This test case is already saved.',caseSaved:'Test case saved.',newVarTitle:'New variable',newVarDesc:'Create an object set from the inputs.',newSemTitle:'New search',newSemDesc:'Find passages related to the inputs.',copySuffix:'copy',blkCopied:'Block copied.',
 deleteBlockT:'Delete block',deleteBlockText:n=>`Delete the block "${n}"?`,blkDeleted:'Block deleted.',editBlockT:'Edit block',blkSaved:'Block saved.',addInputT:phrase('Add input'),varName:'Variable name',varHint:'Lowercase letters, numbers and underscore.',varType:phrase('Type'),varBad:'Use lowercase letters, numbers and underscore, starting with a letter.',varTaken:'An input with this name already exists.',inputAdded:'Input added.'
});
Object.assign(T.ag,{
 search:phrase('Search agents'),editAgent:'Edit agent',deleteAgent:phrase('Delete agent'),noMatch:'No agent matches.',noAgents:phrase('No agents yet'),noAgentsText:'Create an agent to chat with your ontology.',removeTool:'Remove tool',noAutos:'No active automations.',notFound:'Agent not found',notFoundText:phrase('It may have been deleted.'),
 editTitle:'Edit agent',descL:phrase('Description'),nameTaken:'An agent with this name already exists.',tempBad:'Temperature must be a number from 0 to 2.',saved:n=>`Agent "${n}" saved.`,deleteTitle:phrase('Delete agent'),deleteText:n=>`Delete the agent "${n}"? This cannot be undone.`,deleted:n=>`Agent "${n}" deleted.`
});

// ---- DAT-9 part 2: Object Explorer (filters, charts, search around, folders, sharing), Object View (menus, configurable view, comments), Actions (full editor, write-back) and Automate branches ----
T.m={
 explorations:phrase('Explorations'),lists:phrase('Lists'),noExplorations:phrase('No saved exploration yet.'),saveCurrent:phrase('Save current exploration...'),newExploration:n=>phrase`New exploration of ${n}`,allExplorations:phrase('All explorations and lists'),
 favorites:phrase('Favorites'),favoritesN:n=>`${n} ${n===1?phrase('object'):phrase('objects')}`,noLists:phrase('No saved list yet.'),addToList:phrase('Add this object to a list...'),saveAsList:phrase('Save results as a list...'),allLists:phrase('All lists'),noFavorites:phrase('No favorite objects yet. Use the star on an object to add one.')
};
Object.assign(T.ex,{
 editChart:phrase('Edit chart'),removeChart:phrase('Remove chart'),chartGone:phrase('This property does not exist anymore.'),sumBy:(m,p)=>phrase`${m} by ${p}`,drill:phrase('Click to filter by this value'),
 applyAction:phrase('Apply action'),draftAction:phrase('Draft: not available yet'),noActions:phrase('This object type has no action types yet.'),clearSel:phrase('Clear selection'),selectAll:phrase('Select all results'),
 searchAround:phrase('Search around'),linkedN:n=>phrase`${n} linked`,noLinks:phrase('This object type has no link types.'),clearBase:phrase('Remove this restriction'),backTo:n=>phrase`Back to ${n}`,
 addFilter:phrase('Add filter'),clearFilters:phrase('Clear filters'),newFolder:phrase('New folder'),renameFolder:phrase('Rename folder'),deleteFolder:phrase('Delete folder'),folderEmpty:phrase('This folder is empty. Use the edit button on an exploration to move it here.'),shareExp:phrase('Share'),
 listBase:(n,c)=>phrase`List "${n}": ${c} ${c===1?phrase('object'):phrase('objects')}`,pivotLabel:(target,n,src,link)=>phrase`${target} linked to ${n} ${src.toLowerCase()} (${link})`,
 fProp:phrase('Property'),fOp:phrase('Condition'),fValue:phrase('Value'),fFrom:phrase('From'),fTo:phrase('To'),rangeBad:phrase('The end of the range must not be lower than the start.'),folderL:phrase('Folder'),
 saveListTitle:phrase('Save results as a list'),saveListNote:n=>phrase`The list keeps these ${n} objects, even if the data changes later.`,defaultListName:n=>phrase`${n} list`,listEmpty:phrase('There is nothing to save: the results are empty.'),listSaved:phrase('List saved in "My explorations and lists".'),
 sharedName:n=>phrase`Shared: ${n}`,linkCopied:phrase('Link copied to the clipboard.'),shareTitle:'Share exploration',shareText:n=>phrase`Anyone with access to this workspace can open "${n}" with this link.`,shareLink:phrase('Link'),shareNote:'The exploration was saved so the link keeps working.',
 folderTaken:phrase('A folder with this name already exists.'),folderCreated:phrase('Folder created.'),deleteFolderText:n=>phrase`Delete the folder "${n}"? Its explorations move back to the main list.`,
 compare:phrase('Compare'),compareTitle:phrase('Compare two sets'),compareNote:phrase('Compares the current results with another set of the same object type.'),compareWith:phrase('Compare with'),allOf:n=>phrase`All ${n.toLowerCase()}`,compareRun:phrase('Compare'),compareResult:phrase('Comparison of sets'),currentSet:phrase('Current results'),inBoth:'in both',onlyIn:n=>phrase`Only in ${n}`,
 quiverSet:(p,n)=>phrase`${p} from the Object Explorer (${n})`,metricCount:phrase('Count of objects'),metricSum:n=>phrase`Sum of ${n}`,groupBy:phrase('Group by'),metric:phrase('Measure'),maxCharts:phrase('You can have at most 8 charts.')
});
Object.assign(T.qv,{setText:(n,type)=>phrase`${type} · set carried from the Object Explorer · ${n} objects`});
Object.assign(T.ont.branch.kinds||(T.ont.branch.kinds={}),{auto:phrase('Automation')});
T.ov={
 commentsTab:phrase('Comments'),linkedN:'linked objects',
 kinds:{properties:phrase('Properties'),links:phrase('Linked objects'),history:phrase('Edit history'),timeline:phrase('Timeline'),stack:phrase('Stack'),tabs:phrase('Tabs'),kpis:phrase('Key numbers'),banner:phrase('AI Automation banner'),combo:'Late orders and on-time rate',series:phrase('Time series'),map:phrase('Delivery location'),image:phrase('Image'),source:phrase('Data source and lineage'),comments:phrase('Comments'),items:phrase('Order items'),deliveries:phrase('Deliveries'),queue:'Late Orders Queue (embedded module)'},
 axisLeft:phrase('Late orders'),axisRight:phrase('On time'),legBars:phrase('Late orders per week'),legLine:phrase('On-time rate'),
 cmtPh:'Write a comment...',cmtPost:phrase('Comment'),cmtOpen:n=>phrase`Open (${n})`,cmtResolved:phrase('Resolved'),cmtOpenB:phrase('Open##state'),cmtResolvedB:phrase('Resolved'),cmtReply:phrase('Reply'),cmtResolve:phrase('Resolve'),cmtReopen:phrase('Reopen'),cmtDelete:'Delete comment',cmtNoneHere:'No comment in this filter.',cmtNone:'No comments yet. Start the conversation about this object.',
 cmtReplied:'Reply added.',cmtDeleteText:'Delete this comment and its replies? This cannot be undone.',cmtDeleted:'Comment deleted.',cmtEmpty:'Write something first.',cmtPosted:phrase('Comment added.'),
 timelineNone:phrase('No events recorded for this object yet.'),emptyContainer:phrase('Nothing inside yet. Edit the widget to add items.'),emptyTab:phrase('This tab has no widgets yet. Use "Add widget" while customizing.'),
 moveUp:phrase('Move up'),moveDown:phrase('Move down'),moveLeft:phrase('Move tab left'),moveRight:phrase('Move tab right'),editWidget:phrase('Edit widget'),removeWidget:phrase('Remove widget'),chartSettings:'Chart settings',expand:phrase('Expand'),collapse:phrase('Collapse'),
 draftAction:phrase('Draft: not available yet'),noActions:phrase('This object type has no action types.'),actionsMenu:phrase('Actions'),manageActions:phrase('Manage action types'),moreMenu:phrase('More'),copyLink:phrase('Copy link'),viewHistory:phrase('View history'),openExplorer:n=>phrase`Open ${n} in the Object Explorer`,addToList:phrase('Add to list...'),customize:phrase('Customize this view'),
 editing:n=>phrase`You are customizing the view of ${n}. Changes apply to every ${n.toLowerCase()} and are saved in this workspace.`,addTab:phrase('Add tab'),addWidget:phrase('Add widget'),reset:phrase('Reset to default'),done:phrase('Done'),renameTab:phrase('Rename tab'),removeTab:phrase('Remove tab'),
 unfav:phrase('Remove from favorites'),favAdded:phrase('Added to favorites.'),favRemoved:phrase('Removed from favorites.'),linkCopied:phrase('Link copied to the clipboard.'),historyTitle:phrase('Edit history'),
 addToListT:phrase('Add to list'),listL:phrase('List'),newList:phrase('New list...'),listCreated:n=>phrase`List "${n}" created with this object.`,alreadyInList:phrase('This object is already in the list.'),addedToList:n=>phrase`Added to "${n}".`,
 resetT:phrase('Reset view'),resetText:n=>phrase`Go back to the default view of ${n}? Your tabs and widgets are removed.`,resetDone:phrase('View reset to default.'),tabAdded:phrase('Tab added.'),removeTabText:(n,c)=>phrase`Remove the tab "${n}" with its ${c} ${c===1?'widget':'widgets'}?`,
 kindL:phrase('Widget'),titleL:phrase('Title'),titleHint:phrase('Leave empty to use the default title.'),widthL:phrase('Width'),widthFull:phrase('Full width'),widthHalf:phrase('Half width'),childN:i=>phrase`Item ${i}`,needChild:phrase('Pick at least one item for the stack or tabs.'),widgetAdded:phrase('Widget added.'),removeWidgetText:n=>phrase`Remove the widget "${n}" from this view?`,
 setLabels:'Show values on the bars',setLine:'Show the on-time line (right axis)',setAxes:'Show axes and grid',setSeries:phrase('Series'),serSupplier:'Supplier delays (30 days)',serAvg:'Average delay',serOpen:'Open deliveries'
};
Object.assign(T.act,{
 modify:phrase('Modify'),create:phrase('Create'),noPermission:g=>phrase`Your group (${g}) is not allowed to run this action.`,criteriaFail:phrase('The submission criteria are not met.'),missing:n=>phrase`Fill in "${n}".`,
 webhookOk:'200 OK (simulated)',notifOk:phrase('Sent (simulated)'),noWriteback:phrase('Not written back: stored in the ontology only'),nothingChanged:phrase('No property changed'),noTarget:phrase('The object was not found.'),
 runNote1:(title,g)=>phrase`Runs on ${title} as group ${g}.`,runNoteN:(n,p,g)=>phrase`Runs on ${n} ${p.toLowerCase()} as group ${g}.`,batchTitle:(a,n)=>phrase`${a} (${n} objects)`,
 doneGeneric:(a,title)=>phrase`${a} done for ${title}.`,batchDone:(a,n)=>phrase`${a} applied to ${n} ${n===1?phrase('object'):phrase('objects')}.`,batchPartial:(ok,f)=>phrase`Applied to ${ok}; ${f} failed.`,batchFailT:phrase('Some objects were not changed'),
 moveUp:phrase('Move up'),moveDown:phrase('Move down'),showWhen:(p,v)=>phrase`shown when ${p} = ${v}`,editSection:phrase('Rename section'),removeSection:phrase('Remove section'),emptySection:phrase('No parameter in this section yet.'),currentObject:phrase('Selected object'),defaultMsg:phrase('Default message'),
 rulesNote:phrase('Rules run in order when the action is submitted. A rule modifies the selected object or creates a new one.'),
 permT:phrase('Permissions'),permNote:phrase('Only the groups below can submit this action. With no group selected, everyone can.'),permGroup:phrase('Group'),permCan:phrase('Can submit'),permCanFor:g=>phrase`${g} can submit`,permSome:l=>phrase`Only: ${l}.`,permAll:phrase('No group restriction: everyone can submit.'),permAllShort:phrase('Everyone'),
 asT:phrase('Try it as a group'),asL:phrase('Simulate user group'),asHint:'Used when you run the action in this demo. It decides whether the permission and criteria checks pass.',canRun:g=>phrase`A user of ${g} can submit this action.`,
 fxT:phrase('Side effects'),fxNote:'What happens after a successful run. Notifications and webhooks are simulated and appear in the execution log.',fxWebhook:'Webhook',fxNotification:phrase('Notification'),addEffect:phrase('Add side effect'),
 wbT:phrase('Write-back'),wbL:phrase('Write the change back to the source system'),wbOn:s=>phrase`Changes are written to ${s} (simulated source) and shown in the execution log.`,wbOff:phrase('The change stays in the ontology only; the source table is not updated.'),wbOffShort:phrase('Off'),
 logCols:[phrase('When'),phrase('Who'),phrase('Object'),phrase('Result'),phrase('Write-back and effects')],logFail:phrase('Failed'),writtenTo:s=>phrase`Written to ${s} (simulated source)`,currentUser:phrase('Current user'),
 menu:[['overview',phrase('Overview')],['form',phrase('Form')],['rules',phrase('Rules')],['criteria',phrase('Submission criteria')],['perms',phrase('Permissions')],['effects',phrase('Side effects and write-back')],['log',phrase('Execution log')]]
});
T.act.ed={
 name:phrase('Name'),type:phrase('Type'),objType:phrase('Object type'),options:phrase('Options'),optionsHint:phrase('Separate with commas.'),def:phrase('Default value'),section:phrase('Section'),condParam:phrase('Show only when'),condHint:phrase('Pick another parameter to make this one conditional.'),condValue:phrase('Equals'),paramTaken:phrase('A parameter with this name already exists.'),
 ruleNote:phrase('Use {Parameter name} to take a value typed in the form. Anything else is a fixed value.'),ruleKind:phrase('Rule'),setProp:i=>phrase`Property ${i}`,setValue:i=>phrase`Value ${i}`,valueHint:phrase('E.g.: {New date} or Rescheduled'),needSet:phrase('Set at least one property.'),
 critKind:phrase('Check'),critGroup:phrase('The user belongs to a group'),critProp:phrase('A property of the object'),group:phrase('Group'),property:phrase('Property'),condition:phrase('Condition'),value:phrase('Value'),
 fxEdit:phrase('Edit side effect'),fxAdd:phrase('Add side effect'),fxHint:phrase('Use {Parameter name} or {id} in the message.'),fxKind:phrase('Kind'),url:phrase('Webhook URL'),recipient:phrase('Recipient'),payloadMsg:phrase('Message sent in the payload'),message:phrase('Message'),urlBad:'Enter a URL that starts with http:// or https://.',fxSaved:phrase('Side effect saved.'),fxAdded:phrase('Side effect added.'),
 sectionTaken:phrase('A section with this name already exists.'),sectionDelText:phrase('Remove this section? Its parameters stay in the form without a section.'),targetKeep:phrase('The selected object parameter is required and cannot be removed.'),
 submitNote:phrase('Text of the button people click to submit the form. Leave empty for "Submit".'),msgNote:phrase('Message shown after a successful run. Leave empty for the default message.'),buttonLabel:phrase('Button label'),successMsgL:phrase('Success message'),permSaved:phrase('Permissions saved.')
};

// ---- DAT-9 part 3: text of Workshop variables and pages, Quiver cards, AIP Logic blocks and tools, Agent Studio tools, state and sessions ----
Object.assign(T.ws,{
 pages:{queue:phrase('Queue'),ai:phrase('AI Automation'),proposals:phrase('AI Proposals'),map:phrase('Network Map'),alerts:phrase('Alerts'),materials:'Material Orders',mining:'Process Mining'},
 noVar:'— none —',openRecord:phrase('Open the record'),filtersNone:'This filter list writes no page value. Pick values in the editor.',metricCount:n=>phrase`${n} objects`,metricSub2:n=>`in ${n} orders`,noActions:phrase('No actions available for this type.'),
 varsH:phrase('Variables'),addVar:phrase('Add variable'),varKindShort:{set:phrase('Set##noun'),object:phrase('Object'),page:phrase('Page')},varMapNote:'the map writes here',varEdit:'Edit variable',varDel:'Delete variable',varNone:'No variables yet.',
 cfgIn:'Input variable',cfgOut:'On row click, write to',cfgVars:'Page values this filter list writes',cfgAnalysis:phrase('Quiver analysis'),cfgNoDash:'No dashboard yet',cfgAgent:phrase('Agent'),
 cfgMapNote:n=>`The map writes the clicked pin to the variable "${n}". Use it as the input of other widgets.`,
 vsLast:(sign,pct)=>`${sign}${pct}% vs. last year`,vsSame:'Same as last year',working:n=>`${n} ${n===1?phrase('agent'):phrase('agents')} working`,idle:phrase('No agent working now'),
 openApps:'Open applications',openApp:phrase('Open application'),closeTab:phrase('Close'),noOtherApps:'All applications are open.',
 alertsT:phrase('Alerts'),alertsText:'Alerts raised by automations and agents. Acknowledge, resolve or escalate the order.',alertsNone:'No alerts',alertsNoneText:'Alerts from automations and agents show up here.',
 alertCols:[phrase('Severity'),phrase('Alert'),phrase('Object'),'Received',phrase('State'),''],sev:{High:phrase('High'),Medium:phrase('Medium'),Low:phrase('Low')},alertStates:{New:phrase('New'),Acknowledged:'Acknowledged',Resolved:phrase('Resolved')},
 ack:'Acknowledge',resolve:phrase('Resolve'),escalateBtn:'Escalate order',reopen:phrase('Reopen'),alertsNoMatch:'No alerts in this state.',alertToast:s=>`Alert marked as ${String(s).toLowerCase()}.`,
 matT:'Material orders',matText:'Materials ordered from suppliers for the warehouses. Mark them as received or ask the supplier to expedite.',matStates:{Ordered:'Ordered','In transit':'In transit',Delayed:'Delayed',Received:'Received'},
 matCols:[phrase('Order'),'Material',phrase('Supplier'),phrase('Quantity'),phrase('Expected'),phrase('Status')],matNone:'No material orders with this status.',matSite:phrase('Destination'),receive:'Mark as received',expedite:'Expedite',matDone:'Already received.',matPick:'Select a material order to see its details.',
 received:id=>`Material order ${id} marked as received.`,expedited:id=>`Supplier asked to expedite ${id}: arrival moved two days earlier.`,
 mineT:'Order fulfillment process',mineText:'How orders move through the process. The slowest step is the bottleneck. Select a step to see details.',mineLate:'Show only late cases',mineCases:'cases',mineAvg:s=>phrase`average ${s}`,mineStart:'Start of the process',mineBottleneck:'Bottleneck',
 minePick:'Select a step of the process to see details.',mineDetail:(name,n,pct)=>`${name}: ${n} cases; ${pct}% of them end up late.`,mineVariants:'Process variants',mineCols:[phrase('Path'),phrase('Share'),phrase('Cases'),phrase('Avg days'),phrase('Late')],
 varNewT:phrase('Add variable'),varNote:'Variables connect widgets: a table writes the selected object, a filter list writes page values, and a set reads them.',varName:phrase('Name'),varKind:phrase('Kind'),varKinds:[['set','Object set'],['object',phrase('Selected object')],['page','Page value']],
 varType:phrase('Object type'),varSrc:'Start from',varBy:'Filtered by page values',varProp:'Property it filters',varValue:'Start value',varNoSel:'No object selected',varNameTaken:'A variable with this name already exists.',varNeedProp:'Choose the property this page value filters.',
 varSaved:'Variable saved.',varAdded:n=>`Variable "${n}" added.`,varDelT:'Delete variable',varDelText:n=>`Delete the variable "${n}"? Widgets that use it fall back to the default one.`,varUsedBy:s=>`Used by: ${s}`,varDeleted:'Variable deleted.'
});
Object.assign(T.qv,{
 cats:{Data:phrase('Data'),Filter:phrase('Filter'),Visualize:phrase('Visualize'),Calculate:phrase('Calculate'),Join:phrase('Join'),Transform:phrase('Transform'),Convert:phrase('Convert')},catList:[phrase('Filter'),phrase('Visualize'),phrase('Calculate'),phrase('Join'),phrase('Transform'),phrase('Convert')],
 kinds:{objects:phrase('Objects'),series:phrase('Time series'),filter:'Filter objects',around:phrase('Search around'),join:phrase('Join'),chart:phrase('Chart'),ts:'Time series chart',metric:phrase('Aggregate'),formula:'Formula',group:'Group and aggregate',ma:'Moving average',action:'Action',objs2ts:'Objects to time series',ts2num:'Series to number'},
 kindsDesc:{objects:'Objects of a type, with an optional filter.',series:'Values over time.',filter:'Keep only the objects that match a property condition.',around:'Follow a link to the objects on the other side.',join:'Combine two sets into one table, by a link or by matching properties.',
  chart:'Bar, pie, scatter, heat map or waterfall of a set or table.',ts:'Line chart of a series, with average, forecast, limit and anomalies.',metric:'Count, sum, average, minimum or maximum.',formula:'A calculation over other cards and parameters.',group:'Group a set or table and aggregate each group.',
  ma:'Smooth a series with a moving average.',action:'Run an ontology action on the objects of a set.',objs2ts:'Count objects per day to get a series.',ts2num:'Take the last, first, average, minimum, maximum or sum of a series.'},
 findTitle:'Find a card',findPh:'Search card types',findNone:'No card type matches.',floatLabel:'Quiver tools',addToModule:'Add to a Workshop module',sharedN:n=>`Shared with ${n}`,share:phrase('Share'),
 noData:phrase('No data'),pieLabel:'Pie chart',scatterLabel:(x,y)=>`Scatter chart of ${y} by ${x}`,waterLabel:'Waterfall chart',waterTotal:'Total',anomTip:(day,v,exp)=>`Day ${day}: ${v} (expected about ${exp})`,seriesLabel2:n=>`Series: ${n}`,limitN:n=>`Alert limit: ${n}`,
 pinned:'Objects pinned from the Object Explorer',points:'points',anom:'Find anomalies',anomCols:[phrase('Day'),phrase('Value'),phrase('Expected')],noAnom:'No anomalies found in this series.',
 actionText:(name,n)=>`Run "${name}" on the ${n} objects of this set. The change is written to the ontology.`,actionMissing:'Choose an action for this card.',runOn:n=>`Run on ${n} objects`,
 editCard:phrase('Edit card'),searchAround:phrase('Search around'),exportSet:'Export set',paramsH:phrase('Parameters'),paramDel:'Remove parameter',paramAdd:phrase('Add parameter'),
 f:{title:'Card name',type:'Object type',filterProp:'Filter by property',noFilter:phrase('No filter'),op:phrase('Condition'),value:phrase('Value'),paramHint:'Type @name to use a parameter.',series:phrase('Series'),input:'Input card',link:phrase('Link'),left:'Left set',right:'Right set',
  joinBy:'Join by',byLink:'A link between the types',byKeys:'Two matching properties',leftKey:'Left property',rightKey:'Right property',chartKind:'Chart kind',
  chartKinds:{bar:phrase('Bar'),pie:phrase('Pie'),scatter:phrase('Scatter'),heatmap:'Heat map',waterfall:'Waterfall'},groupBy:phrase('Group by'),rows:phrase('Rows'),columns:phrase('Columns'),agg:phrase('Aggregate'),
  aggs:{count:phrase('Count'),sum:phrase('Sum'),avg:phrase('Average'),min:phrase('Minimum'),max:phrase('Maximum'),last:'Last value',first:'First value'},of:'Of property',xAxis:phrase('X axis'),yAxis:'Y axis',limit:'Alert limit (empty for none)',formula:'Formula',
  formulaHint:(cards,ps)=>phrase`Use ${cards} for card values${ps?phrase` and ${ps} for parameters`:''}. Operators: + - * / ^, and round, min, max, abs, sqrt.`,window:'Window (points)',action:'Action',noActions:'This object type has no action yet.',
  dateProp:phrase('Date property'),noDate:'This object type has no date property.',dataSrc:phrase('Data source'),needInput:k=>`Add a card with data first: "${k}" needs an input.`,editTitle:k=>`Edit card: ${k}`,newTitle:k=>`New card: ${k}`,
  cardSaved:'Card saved.',cardAdded:'Card added to the analysis.',who:'Person or group',role:phrase('Access'),exportHow:'Export as',asCsv:'CSV file',inExplorer:'Object Explorer (open this set there)',prompt:'What do you want to see?',module:phrase('Workshop module'),
  paramName:phrase('Parameter name'),paramNameHint:'Letters, numbers and underscore. Use it as @name.',paramType:phrase('Type'),pText:phrase('Text'),pNumber:phrase('Number'),pSelect:phrase('List'),paramOptions:'List values',paramOptionsHint:'Separated by commas.',paramValue:'Start value'},
 shareTitle:'Share analysis',shareList:s=>`Shared with: ${s}.`,shareNone:'Not shared yet. A link to the analysis is copied when you share.',shareRemoved:w=>`${w} no longer has access.`,shareDone:w=>`Analysis shared with ${w}. Link copied.`,
 removeCardT:phrase('Remove card'),removeCardText:t=>`Remove the card "${t}" from the analysis?`,removeDeps:s=>`These cards use it and are removed too: ${s}`,cardRemoved:'Card removed.',
 aroundNeedSet:'Search around needs a card with objects.',aroundNone:'This object type has no links.',aroundTitle:t=>`Search around: ${t}`,aroundNote:'Pick a link to follow. A new card holds the objects on the other side.',aroundCard:(p,c)=>`${p} linked to $${c}`,
 exported:n=>`${n} rows exported to a CSV file.`,exportTitle:t=>`Export: ${t}`,exportedExplorer:n=>`Opening ${n} objects in the Object Explorer.`,
 aiTitle:'Generate with AI',aiNote:'Describe what you want to see. Datacube builds the cards for you (simulated in this demo).',aiPh:'E.g.: late orders by region, and the trend of delays over time',aiGo:'Generate cards',aiNone:'I could not find an object type in the sentence. Mention one, such as orders or suppliers.',aiDone:n=>`${n} cards generated.`,
 toModuleT:'Add to a Workshop module',toModuleNote:'The dashboard shows this analysis as a widget in the module you pick.',toModuleDone:'Analysis added to the module.',
 paramNewT:phrase('Add parameter'),paramNote:'A parameter changes the view: use @name in a filter value or as a chart kind, and the cards update when you change it.',paramBad:'Use letters, numbers and underscore, starting with a letter.',paramTaken:phrase('A parameter with this name already exists.'),paramNeedOpts:'Give at least two list values.',paramAdded:n=>`Parameter @${n} added.`
});
Object.assign(T.lg,{
 migrate:'Change model in all functions',runAsProject:'Runs as the project',removeInputChip:n=>`Remove input ${n}`,addInputChip:phrase('Add input'),slashTitle:'Insert a variable',slashNone:'No variables available before this block.',
 propsSelN:n=>`${n} properties selected`,linksSelN:n=>`${n} links selected`,limitN:n=>`up to ${n} objects`,noneSelected:'None selected',needConfirm:'Asks the user to confirm each action',noConfirm:'Applies actions without asking',noFunction:'No function chosen',
 calcSummary:dp=>`Exact arithmetic, ${dp} decimal places`,dateSummary:(tz,now)=>`Time zone ${tz}: ${now}`,configureTool:'Configure tool',
 kindLabels:{fn:'Create object set',sem:'Semantic search',call:'Call function',cond:phrase('Condition'),loop:'Loop'},
 f:{objType:phrase('Object type'),filterProp:'Filter by property',noFilter:phrase('No filter'),op:phrase('Condition'),value:phrase('Value'),docs:'Documents to search',pages:'pages',query:'Search text',topK:'Passages to return',function:phrase('Function'),condVar:'Variable or property',skipN:'Blocks to skip when false',
  loopOver:'For each object in',loopBody:'Blocks inside the loop',loopMax:'Maximum iterations',objTypes:phrase('Object types'),props:'properties',links:phrase('Links'),noLinks:phrase('This type has no links.'),pickType:'Pick an object type on the left.',
  decimals:phrase('Decimal places'),tz:phrase('Time zone'),dateFmt:phrase('Format'),dt:phrase('Date and time'),dOnly:'Date only',maxObjects:'Maximum objects returned',sortBy:phrase('Order by'),noSort:'No order',dir:phrase('Direction'),desc:'Highest first',asc:'Lowest first',
  runAs:'Run with permissions of',runAsHint:'Who the function acts as when it runs from Workshop, Automate or an agent.',fromModel:'Current model',toModel:'New model',outVar:'Output variable',outVarHint:'Other blocks use it as {{name}}.',url:'Endpoint URL'},
 condText:(v,op,val,n)=>phrase`If ${v} ${op} ${val} is false, the next ${n} block${+n===1?'':'s'} are skipped.`,loopText:(over,n)=>phrase`Runs the next ${n} block${+n===1?'':'s'} once for each object in ${over}.`,
 routeL:phrase('Routing'),routeAuto:'Always AUTOMATED',routeUser:'Always USER ACTION REQUIRED',routeRule:'Depends on the order',routeWhen:'USER ACTION REQUIRED when',
 routeAutoNote:'The result is applied by the automation with no review.',routeUserNote:'The result waits for a person to review it in the Workshop lanes.',routeRuleNote:'When the rule is true the result waits for a person; otherwise it is automated.',
 addBlocks:[['llm','Use LLM','bot'],['fn','Create object set','cube'],['sem','Semantic search','search'],['call','Call function','flow'],['cond',phrase('Condition'),'branch'],['loop','Loop','swap']],
 skippedCond:'Skipped by condition',notRun:phrase('Not run'),iterN:n=>`${n} iterations`,noOutput:'No output because a block failed.',ranIn:s=>`Ran in ${s} s`,noRuns:phrase('No runs yet.'),
 metricsNone:'No runs yet. Run a preview to see metrics.',mRuns:phrase('Runs'),mSuccess:'Success rate',mFailures:phrase('Failures'),mAvg:'Average time',mP95:'Slowest 5%',mTokens:'Tokens used',mLast:'Duration of the last runs',mRouting:phrase('Routing'),mFailList:'Recent failures',
 branchMain:phrase('Main'),changesN:n=>phrase`${n} changed block${n===1?'':'s'}`,current:phrase('Current'),switchTo:'Switch',versions:phrase('Versions'),restore:phrase('Restore'),noHistory:'No changes yet.',
 ownEndpoint:'Bring your own endpoint',queryDlgT:'Query objects',queryDlgText:'Choose which object types the model can query, and which properties and links of each.',selectAll:phrase('All'),selectNone:phrase('None'),
 newBranch:phrase('New branch'),mergeBranch:phrase('Merge into Main'),discardBranch:phrase('Discard branch'),undo:phrase('Undo'),redo:phrase('Redo'),unsavedBranch:'Branch not merged',settings:phrase('Settings'),rtabs:[['preview',phrase('Preview')],['metrics',phrase('Metrics')],['history',phrase('History')]],
 toolCfgT:n=>`Configure: ${n}`,applyNote:'The model can only apply the actions you tick here.',askConfirm:'Ask the user to confirm before applying',pickAction:'Pick at least one action.',toolSaved:'Tool settings saved.',decimalsBad:'Use a whole number from 0 to 10.',
 dateNote:'Gives the model the current date and time in this time zone.',limitsT:'Object return limits',limitsNote:'How many objects the model gets from the query, and in which order.',limitBad:'Use a whole number from 1 to 10000.',limitsHist:'Changed return limits',limitsSaved:n=>`Return limit set to ${n} objects.`,
 newTitles:{llm:'LLM',fn:'Object set',sem:'Semantic search',call:phrase('Function'),cond:phrase('Condition'),loop:'Loop'},
 newDescs:{llm:'Describe what this block should do.',fn:'Create a set of objects to use in the next blocks.',sem:'Find passages in documents that match a text.',call:'Call another function and use its result.'},
 histCfg:'Changed block settings',histAdd:n=>`Added ${n}`,histSkip:'Skipped or restored a block',histDel:n=>phrase`Deleted ${n}`,histEdit:n=>`Edited ${n}`,histInputs:'Changed inputs',histOut:'Changed output',histSlash:n=>`Inserted variable ${n}`,histTool:'Removed a tool',histQuery:'Changed the object query',histModel:'Changed model',histRoute:'Changed routing',histPrompt:'Edited a prompt',
 restored:'Version restored.',onMain:phrase('Back on Main.'),onBranch:n=>phrase`Working on branch "${n}".`,branchNewT:phrase('New branch'),branchNote:'Edits stay in the branch until you merge them into Main.',branchName:phrase('Branch name'),branchPh:'E.g.: stricter-policy',branchCreate:phrase('Create branch'),
 branchReserved:'"Main" is reserved.',branchTaken:'A branch with this name already exists.',branchCreated:n=>`Branch "${n}" created.`,mergeT:phrase('Merge into Main'),mergeText:n=>`Apply the blocks of "${n}" to Main? The branch is closed afterwards.`,merged:n=>phrase`Branch "${n}" merged into Main.`,
 discardT:phrase('Discard branch'),discardText:n=>`Discard "${n}" and its changes? This cannot be undone.`,discarded:'Branch discarded.',settingsT:'Function settings',settingsNote:'These settings apply when the function is published.',runAsUser:'The user who runs it',settingsSaved:phrase('Settings saved.'),
 migrateNone:'No function uses a model yet.',migrateT:'Change model in all functions',migrateNote:'Every LLM block that uses the current model switches to the new one. Each function records the change in its history.',blocksN:n=>phrase`${n} block${n===1?'':'s'}`,migrateSame:'Pick a different model.',migrated:n=>phrase`${n} block${n===1?'':'s'} moved to the new model.`,
 pickType:phrase('Pick at least one object type.'),endpointT:'Bring your own endpoint',endpointNote:'Add a model served on your own endpoint. It joins the list of models of every block.',endpointBad:'Enter a URL that starts with http:// or https://.',endpointTaken:phrase('An endpoint with this name already exists.'),endpointAdded:'Endpoint added to the models.',
 condPass:v=>`${v}: condition true, the next blocks run.`,condFail:(v,n)=>phrase`${v}: condition false, ${n} block${+n===1?'':'s'} skipped.`,loopOut:(it,n,body)=>phrase`${it} of ${n} objects processed; the ${body} block${+body===1?'':'s'} inside run once each time.`,
 errTool:(b,n)=>`Block ${b}: the tool "${n}" has no function chosen.`,errEmpty:b=>`Block ${b}: write instructions or input data.`,errModel:b=>`Block ${b}: the endpoint of the model does not exist anymore.`,errType:b=>`Block ${b}: choose an object type.`,errDocs:b=>`Block ${b}: no documents selected.`,edited:phrase('Edited')
});
Object.assign(T.ag,{
 inMarket:'In Marketplace',kindNames:{objects:'Object query',semantic:'Semantic search',function:phrase('Function'),action:'Action',commands:phrase('Commands')},configureTool:'Configure tool',ctxChip:(n,type)=>`${n} ${type} in context`,goThere:'Go there',
 sessSearch:'Search sessions',msgsN:n=>`${n} messages`,sessOpen:phrase('Open'),sessDelete:'Delete session',sessNoMatch:'No session matches your search.',sessNone:'No sessions yet. Every conversation is registered here.',
 kState:'Application state',ctxOff:'No application state is passed to the agent.',kMarket:phrase('Marketplace'),marketBtn:phrase('Publish to Marketplace'),
 stateH:'Application state',statePass:'Pass the application state as context',stateSrc:phrase('Source'),srcWorkshop:'Workshop application (filtered set)',srcExplorer:'Object Explorer (filtered set)',stateOff:'Off: the agent only sees the question.',
 kindHelp:{objects:'The agent can query these object types.',semantic:'The agent can search these documents by meaning.',function:'The agent can call this AIP Logic function.',action:'The agent can apply this action, asking you first when confirmation is on.',commands:'The agent can operate the application with these commands.'},
 f:{name:'Tool name',limit:'Maximum objects per query',limitHint:'Between 1 and 1000.',pickType:phrase('Pick at least one object type.'),limitBad:'Use a whole number from 1 to 1000.',pages:'pages',topK:'Passages to return',pickDoc:'Pick at least one document.',topKBad:'Use a whole number from 1 to 10.',
  function:phrase('Function'),pickFn:'Pick a function.',action:'Action',confirm:'Ask the user to confirm before applying',pickAction:'Pick an action.',pickCmd:'Pick at least one command.',cfgTitle:k=>`Configure tool: ${k}`,title:phrase('Title'),category:phrase('Category'),visibility:phrase('Visibility')},
 toolSaved:'Tool settings saved.',toolExecuted:n=>`${n} (executed)`,toolAwaiting:n=>`${n} (awaiting confirmation)`,actionWord:phrase('Action'),
 marketT:phrase('Publish to Marketplace'),marketNote:'Other teams can find and use this agent from the Marketplace. Simulated in this demo.',marketCats:[phrase('Operations'),'Support','Analytics'],marketVis:['Organization','Public'],marketGo:phrase('Publish'),marketNeedPub:'Publish the agent first.',marketDone:n=>`"${n}" published to the Marketplace.`,
 sessOpened:'Session opened.',sessDeleteT:'Delete session',sessDeleteText:t=>`Delete the session "${t}"?`,sessDeleted:'Session deleted.',emptySession:'Empty session',
 fnNote:'Function · AIP Logic',sumObjects:(types,limit)=>`${types} · up to ${limit} objects`,none:phrase('none'),sumSemantic:(docs,k)=>`${docs} · ${k} passages`,sumFunction:n=>`Calls ${n}`,sumAction:(n,c)=>`${n} · ${c?phrase('asks for confirmation'):phrase('applies directly')}`,sumCommands:l=>l,
 explorerName:phrase('Object Explorer'),ctxLine:(n,type,filters,sel)=>phrase`${n} ${type} objects · ${filters}${sel?phrase` · selected ${sel}`:''}`,noFilters:'no filters',
 cmdDenied:c=>`I am not allowed to ${c}. Add that command to my tools.`,cmdNavigate:'go to pages',cmdNavigated:p=>`Opening the page "${p}".`,cmdFilter:'filter the table',cmdFilterWhich:'Which status? Late, open, delivered or rescheduled.',cmdFiltered:s=>`Filter applied: status = ${s}. The Workshop table shows it now.`,
 cmdOpen:'open objects',cmdWhichOrder:'Which order? Tell me the number.',cmdOpened:id=>`Opening order ${id}.`,
 pages:{queue:phrase('Queue'),ai:phrase('AI Automation'),proposals:phrase('AI Proposals'),map:phrase('Network Map'),alerts:phrase('Alerts'),materials:'Material Orders',mining:'Process Mining'},
 noActionTool:v=>`I have no action tool to ${v}. Add one in the Tools section.`,actionVerb:{reschedule:'reschedule orders',cancel:'cancel orders',escalate:'escalate orders'},whichOrder:'Which order? Tell me the number, or select one in the application.',
 willResched:(id,d)=>`I can reschedule ${id} to ${d}. The order history will record the change.`,willCancel:id=>`I can cancel order ${id}.`,willEscalate:id=>`I can escalate order ${id} to high priority.`,askConfirm:'Do you confirm?',policySrc:'Delivery policy, section 4',doneAuto:l=>`Done. ${l}`,
 ctxAnswer:(n,type,filters,sel)=>`The application shows ${n} ${type} objects (${filters})${sel?phrase`, with ${sel} selected`:''}.`,ctxTool:s=>`Application state · ${s}`,
 noSemanticTool:'I have no document search tool. Add a semantic search tool to answer about policies.',noPassage:'I did not find a passage about that in the selected documents.',passageAnswer:(doc,p,text)=>`According to ${doc}, page ${p}: ${text}`,
 noFunctionTool:'I have no function tool. Add one to run an AIP Logic function.',fnMissing:'The function of this tool does not exist anymore.',fnFailed:(n,e)=>`The function ${n} failed: ${e}`,fnAnswer:(n,id,out,route)=>`I ran ${n} on ${id}: ${out} Routing: ${route}.`,fnTool:n=>`Function ${n}`,
 noObjectsTool:'I have no object query tool, so I cannot look at the data.',noTypeAccess:t=>`My object query tool does not include ${t}. Add that type in the tool settings.`,listAnswer:(n,t)=>`There are ${n} ${t} in the data I can read.`,
 orderAnswer:(n,sup,id,cust,days)=>`There ${n===1?'is':'are'} ${n} late order${n===1?'':'s'}${sup?phrase` from supplier ${sup}`:''}. The largest delay is ${id}, from ${cust}, ${days} days late.`,noRows:'I found no orders with that condition.',
 doneMsg:id=>`Done: order ${id} was updated and the object history recorded the change.`,
 starters:['Which orders from supplier Aurora Packaging are late?','Reschedule LUM-2026-004871 to Oct 22','What does the Aurora policy say about late deliveries?','Summarize the current view'],
 tabs:[['overview',phrase('Overview')],['tools',phrase('Tools')],['reasoning','Reasoning'],['automations',phrase('Automations')],['sessions','Sessions']]
});
Object.assign(T.qv,{setText:(n,type)=>`${type} · ${n} objects`});
Object.assign(T.lg,{toolMenu:[['Query objects','Let the LLM read objects of the ontology types you choose.'],...T.lg.toolMenu]});
// DAT-9 part 4: reusable graph (Map tab of the Ontology Manager, Graph mode of Quiver; DAT-10 and DAT-11 reuse it).
T.gr={
 legend:phrase('Legend'),tools:phrase('Graph tools'),reset:phrase('Reset view'),zoomIn:phrase('Zoom in'),zoomOut:phrase('Zoom out'),fit:phrase('Fit to screen'),zoomLabel:phrase('Zoom'),
 details:phrase('Details'),clear:phrase('Clear selection'),selectNode:phrase('Select a node to see its details.'),loading:phrase('Loading graph'),
 viewing:phrase('Viewing dependencies'),exit:phrase('Exit'),show:phrase('Click to show'),hide:phrase('Click to hide'),
 emptyTitle:phrase('Nothing to show yet'),emptyText:phrase('Add items to see how they connect.'),
 summary:(label,n,m)=>phrase`${label}: ${n} nodes and ${m} connections. Tab moves between nodes, arrow keys follow the connections, Enter selects and Escape clears the selection.`
};
Object.assign(T.ont,{
 mapCols:{type:'Object types',action:'Action types',fn:phrase('Functions and apps')},
 mapKindOf:{type:'Object type',action:'Action type',function:phrase('Function'),app:phrase('Application'),auto:phrase('Automation')},
 mapCnt:{props:'properties',actions:'action types',users:phrase('items use it'),params:'parameters',uses:'dependencies',issues:'issues'},
 mapPanelEmpty:phrase('Select a node to see what it connects to and open it.'),
 mapUnusedT:phrase('This object type is not used yet'),mapUnusedText:phrase('No action type, function, application or automation depends on it. Create an action type to start using it.'),mapUnusedBtn:phrase('Create action type'),
 mapPreview:phrase('Preview'),mapObjects:phrase('Objects'),mapProps:phrase('Properties'),mapAppliesTo:phrase('Applies to'),mapStatus:phrase('Status'),mapOwner:phrase('Owner'),mapRule:phrase('Rule'),mapConnList:phrase('Connected items'),mapNoConn:phrase('Nothing is connected to this item.')
});
Object.assign(T.qv,{
 gTitle:'Color groups',gNone:'No group',gNew:'New group',gEdit:'Edit group',gDelete:phrase('Delete group'),gName:phrase('Name'),gColor:phrase('Color'),gNamePh:phrase('Group name'),
 gColors:{blue:'Blue',teal:phrase('Teal'),indigo:phrase('Indigo'),purple:phrase('Purple'),lime:phrase('Lime'),brown:phrase('Brown'),charcoal:phrase('Charcoal')},
 gCreated:n=>`Group "${n}" created.`,gSaved:n=>`Group "${n}" saved.`,gDeleted:n=>`Group "${n}" deleted.`,gDeleteText:n=>`Delete the group "${n}"? Its cards stay in the analysis without a group.`,gTaken:'A group with this name already exists.',
 gAssign:'Color group',gAssigned:'Color group changed.',gDepsOf:n=>`Cards ${n} depends on and cards that depend on it`,
 gPanelHint:'Select a card to see only what it depends on and what depends on it.',gInputs:phrase('Inputs'),gOutputs:phrase('Used by'),gNoInputs:'No inputs: this card reads data directly.',gNoOutputs:'No other card uses this card.',gResult:phrase('Result'),gOpenCanvas:'Show in canvas',
 gGraphEmpty:'Add cards to see how they connect.'
});
