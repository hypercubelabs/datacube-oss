// DAT-12: texts of the Developer Console (API and SDK) and of the evaluations (Evals) of AIP Logic and Agent Studio.
// Extends the main module of strings (core/foundry-strings.js) without touching it; imported by the services of these two features.
import {phrase} from './i18n.js';
import {T} from './foundry-strings.js';

Object.assign(T,{
 dc:{
  title:phrase('Developer Console'),edit:phrase('Edit'),sub:phrase('Build applications on top of your ontology. The API and the SDK are generated from the object types and actions you pick.'),
  crumb:phrase('Developer Console'),newApp:phrase('New application'),apps:phrase('Applications'),appsN:n=>phrase`${n} application${n===1?'':'s'}`,
  cols:[phrase('Application'),phrase('Object types'),phrase('Actions##ontology'),phrase('Tokens'),phrase('Updated'),phrase('Actions')],
  none:phrase('No applications yet'),noneText:phrase('Create an application to choose the object types and actions it uses and get its API, SDK and tokens.'),
  seedName:'Late orders board',seedDesc:'Web board that lists late orders and lets a planner reschedule or escalate them.',
  search:phrase('Search applications'),noMatch:phrase('No application matches.'),
  typesN:n=>phrase`${n} type${n===1?'':'s'}`,actionsN:n=>phrase`${n} action${n===1?'':'s'}`,tokensN:n=>phrase`${n} active`,
  newTitle:phrase('New application'),editTitle:phrase('Edit application'),name:phrase('Name'),namePh:phrase('E.g.: Supplier portal'),desc:phrase('Description'),descPh:phrase('What the application does'),
  pickTypes:phrase('Object types the application uses'),pickActions:phrase('Actions the application can apply'),needType:phrase('Pick at least one object type.'),needName:phrase('Enter a name.'),
  nameTaken:phrase('An application with this name already exists.'),created:n=>phrase`Application "${n}" created.`,saved:n=>phrase`Application "${n}" saved.`,deleted:n=>phrase`Application "${n}" deleted.`,
  deleteTitle:phrase('Delete application'),deleteText:n=>phrase`Delete "${n}"? Its tokens stop working and its SDK is removed.`,deleteList:n=>phrase`${n} active token${n===1?'':'s'} will be revoked.`,
  notFound:phrase('Application not found'),notFoundText:phrase('It may have been deleted.'),back:phrase('All applications'),
  tabs:[['api',phrase('API reference')],['sdk',phrase('Application SDK')],['tok',phrase('Tokens & scopes')],['set',phrase('Settings')]],
  tabApi:phrase('API & SDK'),
  // api reference
  endpoints:'Endpoints',objTypes:phrase('Object types'),actionsH:phrase('Actions##ontology'),agentsH:phrase('Agents'),noTypes:phrase('This application has no object types. Add some in Settings.'),
  verb:phrase('Method'),route:'Route',version:phrase('API version'),fields:phrase('Fields'),fieldsSub:n=>phrase`${n} fields, generated from the properties of the type. New properties show up here.`,
  fName:phrase('Name'),fType:phrase('Type'),fKey:phrase('Key'),fDesc:phrase('Description'),pk:phrase('Primary key'),titleKey:phrase('Title'),required:phrase('Required'),optional:phrase('Optional'),
  params:phrase('Parameters'),paramsSub:phrase('Sent in the request body.'),queryParams:phrase('Query parameters'),
  lang:phrase('Language'),langs:[['ts','TypeScript'],['py',phrase('Python')],['java','Java'],['curl','cURL']],
  example:phrase('Example request'),copy:phrase('Copy'),copied:phrase('Copied to the clipboard.'),copyFail:phrase('Could not copy. Select the text and copy it by hand.'),
  respH:phrase('Example API response'),respSub:phrase('Built with objects from this workspace.'),showResp:phrase('Show response'),hideResp:phrase('Hide response'),
  ops:{
   list:[phrase('List objects'),phrase('Returns a page of objects of this type.')],
   get:[phrase('Get an object'),phrase('Returns one object by its primary key.')],
   search:[phrase('Search objects'),phrase('Returns the objects that match a filter.')],
   aggregate:[phrase('Aggregate objects'),phrase('Counts and sums objects, grouped by a property.')],
   link:n=>[phrase`Get linked ${n}`,phrase`Returns the objects linked by "${n}".`],
   action:[phrase('Apply action'),phrase('Validates and applies the action to an object.')]
  },
  guides:phrase('Guides'),guidesList:[[phrase('Get started'),phrase('Install the SDK, create a client with a token and read your first object.')],[phrase('Filters and aggregations'),phrase('Combine filters with and, or and not; group and count objects.')],[phrase('Apply actions'),phrase('Send the parameters of an action and read the edits it makes.')],[phrase('Deploy'),phrase('Keep the token in an environment variable and rotate it on a schedule.')]],
  // sdk
  sdkH:phrase('Application SDK'),sdkSub:phrase('A client generated for the object types and actions of this application.'),pkg:phrase('Package'),pkgVer:phrase('Version'),
  genBtn:phrase('Generate SDK'),regenBtn:phrase('Generate again'),genning:phrase('Generating the SDK'),generated:n=>phrase`SDK ${n} generated.`,sdkAt:w=>phrase`Last generated ${w}`,sdkNever:phrase('Not generated yet.'),
  sdkStale:phrase('The object types changed after the last SDK was generated. Generate it again to include the new properties.'),
  install:phrase('Installation'),contents:phrase('What is inside'),contentsN:(t,f)=>phrase`${t} type${t===1?'':'s'} · ${f} fields`,
  files:{ts:phrase('Typed interfaces'),py:phrase('Typed dataclasses'),java:phrase('Typed records'),curl:phrase('Plain HTTP routes')},
  baseUrl:phrase('Base URL'),curlInstall:phrase('No installation needed. Send the requests with any HTTP client.'),
  // tokens
  tokH:phrase('Tokens & scopes'),tokSub:'Tokens are simulated in this demo: nothing here opens a real connection.',
  newToken:phrase('Generate token'),tokName:phrase('Token name'),tokNamePh:phrase('E.g.: ci-pipeline'),tokExpiry:phrase('Expires'),expiries:[['30',phrase('In 30 days')],['90',phrase('In 90 days')],['never',phrase('Never')]],
  scopesH:phrase('Scopes'),scopesHint:phrase('The token can only do what its scopes allow.'),needScope:phrase('Pick at least one scope.'),
  tokCols:[phrase('Name'),phrase('Token'),phrase('Scopes'),phrase('Created'),phrase('Status'),''],active:phrase('Active'),revoked:phrase('Revoked'),expired:phrase('Expired'),expires:w=>phrase`Expires ${w}`,noExpiry:phrase('No expiry'),
  noTokens:phrase('No tokens yet. Generate one to call the API.'),tokenTitle:phrase('Your new token'),tokenWarn:phrase('Copy this token now. It is shown only once and cannot be read again.'),
  tokenFake:phrase('Simulated token: it does not give access to anything.'),tokenMade:n=>phrase`Token "${n}" generated.`,
  revoke:phrase('Revoke'),revokeTitle:phrase('Revoke token'),revokeText:n=>phrase`Revoke "${n}"? Calls that use it start to fail.`,revokedToast:n=>phrase`Token "${n}" revoked.`,
  deleteTok:phrase('Remove from list'),tokRemoved:phrase('Token removed.'),
  scopeRead:n=>phrase`Read ${n} objects`,scopeWrite:n=>phrase`Edit ${n} objects`,scopeAction:n=>phrase`Apply "${n}"`,scopesN:n=>phrase`${n} scope${n===1?'':'s'}`,
  oauthH:phrase('OAuth client'),oauthSub:phrase('How a user-facing application signs people in.'),clientId:phrase('Client ID'),redirect:phrase('Redirect URL'),grant:phrase('Grant type'),grantV:phrase('Authorization code with PKCE'),
  editRedirect:phrase('Edit redirect URL'),redirectSaved:phrase('Redirect URL saved.'),redirectBad:'Use a URL that starts with https:// or http://localhost.',noRedirect:phrase('Not set'),
  // settings
  setSub:phrase('Choose what the application uses. The API, the SDK and the scopes follow this choice.'),saveSet:phrase('Save changes'),setSaved:phrase('Settings saved.'),
  // type tab
  typeSub:phrase('API generated for this object type. It follows the properties you define.'),usedBy:phrase('Applications that use this type'),addToApp:phrase('Add to an application'),pickApp:phrase('Application'),
  addedToApp:a=>phrase`Type added to "${a}".`,alreadyIn:a=>phrase`"${a}" already uses this type.`,openConsole:phrase('Open Developer Console'),noAppsYet:phrase('No application yet. Create one first.'),
  // agent api
  agentApi:{h:phrase('Call this agent from code'),sub:phrase('Send a message to a published agent with the SDK or the API.'),route:'Route',notPub:phrase('Publish the agent to call it from outside the workspace.'),open:phrase('Open Developer Console'),
   resp:phrase('Example response')}
 },
 ev:{
  tab:{build:phrase('Build'),evals:phrase('Evals')},evals:phrase('Evals'),
  casesH:phrase('Test cases'),casesSub:{fn:phrase('Each case runs the function on one order and checks the result.'),ag:phrase('Each case sends one message to the agent and checks the answer.')},
  newCase:phrase('New test case'),editCase:phrase('Edit test case'),name:phrase('Case name'),namePh:phrase('E.g.: Long delay needs review'),input:phrase('Input'),inputOrder:phrase('Test order'),inputMsg:phrase('Message to the agent'),
  criterion:phrase('Criterion'),expected:phrase('Expected'),expectedPh:{fn:'AUTOMATED',ag:'Aurora'},
  crit:{fn:[['route',phrase('Route is')],['contains',phrase('Output contains')],['notcontains',phrase('Output does not contain')]],ag:[['contains',phrase('Answer contains')],['tool',phrase('Uses tool')],['notcontains',phrase('Answer does not contain')]]},
  critText:(c,e)=>({route:phrase`Route is "${e}"`,contains:phrase`Contains "${e}"`,notcontains:phrase`Does not contain "${e}"`,tool:phrase`Uses tool "${e}"`}[c]||e),
  noCases:phrase('No test cases yet'),noCasesText:phrase('Add a case with an input and the expected result, then run it.'),
  saved:n=>phrase`Test case "${n}" saved.`,added:n=>phrase`Test case "${n}" added.`,exists:phrase('A case with this name already exists.'),needExpected:phrase('Enter what you expect.'),
  deleteTitle:phrase('Delete test case'),deleteText:n=>phrase`Delete "${n}"? Its results stay in the run history.`,deleted:n=>phrase`Test case "${n}" deleted.`,
  run:phrase('Run'),runAll:phrase('Run all'),runWith:phrase('Model'),running:phrase('Running'),ranToast:(p,n)=>phrase`${p} of ${n} cases passed.`,noRun:phrase('Add a test case first.'),
  passed:phrase('Passed'),failed:phrase('Failed'),notRun:phrase('Not run'),
  resultsH:phrase('Latest results'),resultsNone:phrase('Run the cases to see which pass and which fail.'),rate:phrase('Pass rate'),latency:phrase('Average latency'),cost:phrase('Simulated cost'),casesN:phrase('Cases'),
  runInfo:(m,w)=>`${m} · ${w}`,got:phrase('Result'),why:phrase('Why'),
  whyRoute:(g,w)=>phrase`The route was "${g}", expected "${w}".`,whyContains:w=>phrase`The result does not contain "${w}".`,whyNot:w=>phrase`The result contains "${w}".`,whyTool:(g,w)=>phrase`The tool used was "${g}", expected "${w}".`,
  whyModel:phrase('This model gave a different answer from the one expected (simulated).'),whyErr:e=>phrase`The run failed: ${e}`,noFn:phrase('The function was not found.'),
  cmpH:phrase('Compare models'),cmpSub:phrase('Run every case on several models of the AI Gateway and compare accuracy, speed and cost.'),cmpBtn:phrase('Compare models'),cmpTitle:phrase('Compare models'),cmpNote:phrase('Pick at least two models. Results are simulated and always the same for the same case and model.'),
  cmpNeed:phrase('Pick at least two models.'),cmpDone:n=>phrase`${n} models compared.`,cmpEmpty:phrase('No comparison yet. Use "Compare models" to run the cases on more than one model.'),
  model:phrase('Model'),best:phrase('Best accuracy'),fastest:phrase('Fastest'),cheapest:phrase('Cheapest'),current:phrase('Current'),
  histH:phrase('Run history'),histNone:phrase('No runs yet.'),clearHist:phrase('Clear history'),clearTitle:phrase('Clear run history'),clearText:phrase('Remove every saved run of this item? Test cases are kept.'),cleared:phrase('Run history cleared.'),
  casesPassed:(p,n)=>`${p}/${n} passed`,
  simNote:phrase('Runs are simulated: the same case on the same model always gives the same result.'),
  saveCase:phrase('Save as test case'),saveCaseTip:phrase('Save the last question as a test case'),saveNone:phrase('Send a message to the agent first.'),
  seedFn:{a:'Long delay needs a review',b:'Short delay is handled automatically',c:'Proposes the new status'},seedAg:{a:'Lists late orders',b:'Knows the Aurora policy',c:'Proposes a new date'},
  apiTab:'API'
 }
});
T.ag.tabs=[...T.ag.tabs,['api',T.ev.apiTab]];
export {T};
